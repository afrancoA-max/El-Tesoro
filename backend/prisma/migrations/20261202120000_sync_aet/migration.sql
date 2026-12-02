-- CreateEnum
CREATE TYPE "SyncType" AS ENUM ('catalogo', 'existencias');

-- CreateEnum
CREATE TYPE "SyncRunStatus" AS ENUM ('en_curso', 'completada', 'abortada', 'fallida');

-- CreateEnum
CREATE TYPE "SyncTrigger" AS ENUM ('programada', 'manual', 'cli');

-- AlterTable
ALTER TABLE "categories" ADD COLUMN     "externalKey" TEXT,
ADD COLUMN     "externalSource" TEXT,
ADD COLUMN     "nombreOrigen" TEXT;

-- AlterTable
ALTER TABLE "product_images" ADD COLUMN     "urlOrigen" TEXT;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "cantidadMinimaVenta" INTEGER,
ADD COLUMN     "codigoInterno" TEXT,
ADD COLUMN     "hashOrigen" TEXT,
ADD COLUMN     "motivosPendientes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "valoresOrigen" JSONB;

-- CreateTable
CREATE TABLE "sync_runs" (
    "id" TEXT NOT NULL,
    "tipo" "SyncType" NOT NULL,
    "origen" "SyncTrigger" NOT NULL,
    "estado" "SyncRunStatus" NOT NULL DEFAULT 'en_curso',
    "dryRun" BOOLEAN NOT NULL DEFAULT false,
    "forzada" BOOLEAN NOT NULL DEFAULT false,
    "descargaCompleta" BOOLEAN NOT NULL DEFAULT false,
    "creados" INTEGER NOT NULL DEFAULT 0,
    "actualizados" INTEGER NOT NULL DEFAULT 0,
    "sinCambios" INTEGER NOT NULL DEFAULT 0,
    "desactivados" INTEGER NOT NULL DEFAULT 0,
    "despublicados" INTEGER NOT NULL DEFAULT 0,
    "pendientesPorMotivo" JSONB,
    "errores" JSONB,
    "alertas" JSONB,
    "resumen" JSONB,
    "iniciadaPorUserId" TEXT,
    "iniciadaEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "terminadaEn" TIMESTAMP(3),

    CONSTRAINT "sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sync_runs_tipo_iniciadaEn_idx" ON "sync_runs"("tipo", "iniciadaEn");

-- CreateIndex
CREATE UNIQUE INDEX "categories_externalSource_externalKey_key" ON "categories"("externalSource", "externalKey");

-- CreateIndex
CREATE INDEX "products_codigoInterno_idx" ON "products"("codigoInterno");

-- AddForeignKey
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_iniciadaPorUserId_fkey" FOREIGN KEY ("iniciadaPorUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Una sola corrida REAL (no vista previa) en curso a la vez, sea de
-- catálogo o de existencias: el catálogo crea inventario de productos
-- nuevos y existencias lo actualiza, no deben pisarse. Índice único parcial
-- en vez de pg_advisory_lock porque el pool de Prisma no garantiza que el
-- lock y el unlock vayan por la misma conexión.
CREATE UNIQUE INDEX "sync_runs_una_en_curso" ON "sync_runs" ((true)) WHERE "estado" = 'en_curso' AND "dryRun" = false;

-- Venta mínima por defecto (editable desde el panel). El código cae a 1 si
-- la fila no existe, así que esto es solo para que el valor sea visible.
INSERT INTO "settings" ("clave", "valor", "updatedAt") VALUES ('venta_minima_default', '1', CURRENT_TIMESTAMP)
ON CONFLICT ("clave") DO NOTHING;
