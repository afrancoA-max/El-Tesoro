#!/usr/bin/env bash
# Sincronización con el API del ERP (AET Corp) en GCP:
#
#   - Secreto eltesoro-aet-api-read-key (la llave de LECTURA del API).
#   - Cloud Run Job eltesoro-sync-${ENV}: misma imagen del backend, otro
#     comando (`node dist/jobs/syncAet.cli.js <catalogo|existencias>`). Un Job
#     y no un endpoint del servicio web porque el catálogo tarda varios
#     minutos y Cloud Run limita la CPU de una solicitud ya respondida.
#   - Cloud Scheduler: catálogo completo 1 vez al día (02:00 Guatemala) y
#     existencias cada 10 minutos. Llaman al API de Cloud Run
#     (jobs/<job>:run) con argumentos distintos para cada tipo.
#   - Permiso al runtime del backend para lanzar el Job desde el panel
#     ("Sincronizar ahora") y las variables SYNC_TRIGGER/SYNC_JOB_NAME.
#
# Idempotente: crea lo que falta y actualiza el Job/los schedulers.
#
# Uso (desde la raíz del repo, con la imagen del backend ya publicada por
# 07-desplegar-manual.sh o por el workflow de deploy):
#
#   ENV=stg BILLING_ACCOUNT=... \
#   AET_API_BASE_URL=https://api.almaceneltesoro-aetcorp.com/integraciones/eltesoro \
#   AET_API_READ_KEY_FILE=/ruta/segura/llave.txt \
#   ./infra/gcp/08-sync-jobs.sh
#
# AET_API_READ_KEY_FILE solo hace falta la primera vez (o para rotar la
# llave). Se lee de un archivo para que la llave no quede en el historial de
# la terminal; borra el archivo después.

cd "$(dirname "${BASH_SOURCE[0]}")"
source ./00-lib.sh

: "${AET_API_BASE_URL:?Define AET_API_BASE_URL (URL base del API del ERP, ambiente de pruebas por ahora)}"

SYNC_JOB="eltesoro-sync-${ENV}"
SCHEDULER_SA_NAME="eltesoro-scheduler"
SCHEDULER_SA="${SCHEDULER_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
# Nombres reales de los secretos en staging (los que usa
# .github/workflows/deploy-staging.yml). OJO: 04-secretos.sh/07 usan el
# patrón eltesoro-${ENV}-..., que NO es el que existe hoy en staging; por eso
# aquí son configurables, con el valor real de staging por defecto.
DATABASE_URL_SECRET="${DATABASE_URL_SECRET:-eltesoro-$([ "$ENV" = stg ] && echo staging || echo production)-database-url}"
JWT_SECRET_NAME="${JWT_SECRET_NAME:-eltesoro-jwt-access-secret}"
AET_SECRET="${AET_SECRET:-eltesoro-aet-api-read-key}"
IMAGE="${IMAGE:-${REGION}-docker.pkg.dev/${PROJECT_ID}/${ARTIFACT_REPO}/api:manual}"
TIMEZONE="America/Guatemala"
CATALOG_CRON="${CATALOG_CRON:-0 2 * * *}"
STOCK_CRON="${STOCK_CRON:-*/10 * * * *}"

print_config
log "SYNC_JOB  = $SYNC_JOB"
log "IMAGE     = $IMAGE"

gcloud services enable run.googleapis.com cloudscheduler.googleapis.com --project="$PROJECT_ID"

# --- 1. Secreto con la llave del API --------------------------------------
if gcloud secrets describe "$AET_SECRET" --project="$PROJECT_ID" >/dev/null 2>&1; then
  if [[ -n "${AET_API_READ_KEY_FILE:-}" ]]; then
    log "Agregando versión nueva de $AET_SECRET (rotación)..."
    gcloud secrets versions add "$AET_SECRET" --project="$PROJECT_ID" --data-file="$AET_API_READ_KEY_FILE"
  else
    log "$AET_SECRET ya existe — no lo toco."
  fi
else
  : "${AET_API_READ_KEY_FILE:?$AET_SECRET no existe: define AET_API_READ_KEY_FILE con la ruta a un archivo que contenga solo la llave}"
  log "Creando $AET_SECRET..."
  gcloud secrets create "$AET_SECRET" --project="$PROJECT_ID" --replication-policy=automatic --labels="$LABELS"
  gcloud secrets versions add "$AET_SECRET" --project="$PROJECT_ID" --data-file="$AET_API_READ_KEY_FILE"
fi
gcloud secrets add-iam-policy-binding "$AET_SECRET" --project="$PROJECT_ID" \
  --member="serviceAccount:${RUNTIME_SA}" --role="roles/secretmanager.secretAccessor" >/dev/null

# --- 2. Cloud Run Job -------------------------------------------------------
CONNECTION_NAME="$(gcloud sql instances describe "$SQL_INSTANCE" --project="$PROJECT_ID" --format="value(connectionName)")"
SITE_URL="https://${SERVICE_FRONTEND}-$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)').${REGION}.run.app"

JOB_FLAGS=(
  --image="$IMAGE"
  --project="$PROJECT_ID" --region="$REGION"
  --command=node
  --args="dist/jobs/syncAet.cli.js,catalogo,--origen=programada"
  --set-cloudsql-instances="$CONNECTION_NAME"
  # env.ts exige JWT_ACCESS_SECRET y CORS_ORIGINS en producción aunque el
  # job no los use: es el mismo arranque de configuración que el servicio.
  --set-secrets="DATABASE_URL=${DATABASE_URL_SECRET}:latest,JWT_ACCESS_SECRET=${JWT_SECRET_NAME}:latest,AET_API_READ_KEY=${AET_SECRET}:latest"
  --set-env-vars="NODE_ENV=production,CORS_ORIGINS=${SITE_URL},AET_API_BASE_URL=${AET_API_BASE_URL},PRODUCT_IMAGES_BUCKET=${BUCKET_MEDIA}"
  --service-account="$RUNTIME_SA"
  --task-timeout=3600s
  # Sin reintento automático: una corrida que falla queda registrada en
  # sync_runs y la siguiente programada la corrige; reintentar en caliente
  # podría chocar con el candado de "una corrida a la vez".
  --max-retries=0
  --memory=1Gi
  --labels="$LABELS"
)
if gcloud run jobs describe "$SYNC_JOB" --project="$PROJECT_ID" --region="$REGION" >/dev/null 2>&1; then
  log "Actualizando Cloud Run Job $SYNC_JOB..."
  gcloud run jobs update "$SYNC_JOB" "${JOB_FLAGS[@]}"
else
  log "Creando Cloud Run Job $SYNC_JOB..."
  gcloud run jobs create "$SYNC_JOB" "${JOB_FLAGS[@]}"
fi

# --- 3. Cuenta de servicio de Cloud Scheduler -------------------------------
if ! gcloud iam service-accounts describe "$SCHEDULER_SA" --project="$PROJECT_ID" >/dev/null 2>&1; then
  log "Creando cuenta de servicio $SCHEDULER_SA..."
  gcloud iam service-accounts create "$SCHEDULER_SA_NAME" --project="$PROJECT_ID" --display-name="Cloud Scheduler — sync ERP"
fi
# El scheduler pasa argumentos distintos (catalogo / existencias): necesita
# ejecutar el job CON overrides.
for SA in "$SCHEDULER_SA" "$RUNTIME_SA"; do
  gcloud run jobs add-iam-policy-binding "$SYNC_JOB" --project="$PROJECT_ID" --region="$REGION" \
    --member="serviceAccount:${SA}" --role="roles/run.jobsExecutorWithOverrides" >/dev/null
done

# --- 4. Schedulers ------------------------------------------------------------
RUN_URI="https://run.googleapis.com/v2/projects/${PROJECT_ID}/locations/${REGION}/jobs/${SYNC_JOB}:run"

upsert_scheduler() {
  local name="$1" schedule="$2" tipo="$3"
  local body="{\"overrides\":{\"containerOverrides\":[{\"args\":[\"dist/jobs/syncAet.cli.js\",\"${tipo}\",\"--origen=programada\"]}]}}"
  local flags=(
    --project="$PROJECT_ID" --location="$REGION"
    --schedule="$schedule" --time-zone="$TIMEZONE"
    --uri="$RUN_URI" --http-method=POST
    --headers="Content-Type=application/json"
    --message-body="$body"
    --oauth-service-account-email="$SCHEDULER_SA"
  )
  if gcloud scheduler jobs describe "$name" --project="$PROJECT_ID" --location="$REGION" >/dev/null 2>&1; then
    log "Actualizando scheduler $name ($schedule)..."
    gcloud scheduler jobs update http "$name" "${flags[@]}"
  else
    log "Creando scheduler $name ($schedule)..."
    gcloud scheduler jobs create http "$name" "${flags[@]}"
  fi
}

upsert_scheduler "eltesoro-sync-catalogo-${ENV}" "$CATALOG_CRON" catalogo
upsert_scheduler "eltesoro-sync-existencias-${ENV}" "$STOCK_CRON" existencias

# --- 5. Botón "Sincronizar ahora" del panel -----------------------------------
if confirm "¿Configurar el servicio $SERVICE_BACKEND para lanzar el job desde el panel (SYNC_TRIGGER=cloudrun_job)?"; then
  gcloud run services update "$SERVICE_BACKEND" --project="$PROJECT_ID" --region="$REGION" \
    --update-env-vars="SYNC_TRIGGER=cloudrun_job,SYNC_JOB_NAME=${SYNC_JOB},GCP_PROJECT_ID=${PROJECT_ID},GCP_REGION=${REGION}"
fi

log "Listo. Para probar sin esperar al horario:"
log "  gcloud run jobs execute $SYNC_JOB --project=$PROJECT_ID --region=$REGION --args=dist/jobs/syncAet.cli.js,catalogo,--dry-run"
log "Primera carga real (pasa el freno del 10%): usa 'Aplicar de todos modos' en el panel o --forzar."
