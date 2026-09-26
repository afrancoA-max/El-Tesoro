# Módulo 10 — Cotizaciones: único canal de venta en el lanzamiento (sin pago en línea)

> **Cambio de alcance — 2026-09-26 (decisión del cliente):** la tienda lanza sin pasarela de pago ni FEL automática. Todo pedido entra como solicitud de cotización; el personal contacta al cliente y cobra fuera de la plataforma (link de pago externo, transferencia o depósito con boleta). No hay afiliación con NeoNet ni FEL en la plataforma por ahora. Este módulo deja de ser un canal adicional post-lanzamiento (como decía la versión anterior de este documento) y pasa a ser **bloqueante para el Módulo 09** — es el único mecanismo de venta en fase 1. Ver la entrada correspondiente en `00-resumen-y-roadmap.md`.

## 1. Nombre y objetivo

**Cotizaciones.** Reemplazar el cobro en línea del checkout: el cliente arma su carrito, ve los precios, y en vez de pagar **solicita una cotización**. El negocio la revisa, agrega el costo de envío (determinado manualmente, no calculado en el sitio), la envía, y el cobro ocurre fuera de la plataforma (link de pago externo, transferencia o depósito con boleta). Es además la mecánica de pedido que heredará el portal mayorista (11).

## 2. Alcance funcional

**Incluye:**

- **Carrito sin cambios.** Los precios siempre se muestran; el cliente arma su cotización basándose en el precio mostrado.
- **"Solicitar cotización" reemplaza "Proceder al pago"** en el checkout — invitado permitido, sin exigir cuenta. Captura: nombre, empresa (opcional), NIT (opcional), teléfono/WhatsApp, correo, dirección de entrega, departamento y municipio, comentarios.
- **El costo de envío NO se cotiza en el sitio.** No hay selector de método/tarifa de envío en este formulario (a diferencia del checkout con pago, módulo 06). El personal lo determina al contactar al cliente y lo agrega como línea de la cotización antes de enviarla.
- **Ciclo de vida con estados** (reemplaza la lista de la versión anterior de este doc):
  `recibida → en_revisión → cotizada → aceptada → pago_pendiente → pagada → despachada → cerrada`, más `vencida` y `rechazada` como terminales alternos. Cada cambio de estado queda registrado en bitácora (quién, cuándo, nota). *(Decisión pendiente #6 abajo: confirmar mapeo/definición exacta de cada estado con el cliente antes de construir la máquina de estados.)*
- **Vigencia configurable** por cotización (propuesta: 15 días por defecto — confirmar).
- **Gestión en el panel admin (extiende el módulo 08):**
  - Listado y detalle de cotizaciones, con filtros por estado/fecha.
  - Editar líneas, precios y cantidades (descuentos negociados) y agregar/editar el costo de envío.
  - Enviar la cotización al cliente por correo con PDF adjunto (detalle de productos, precios, envío, vigencia y datos bancarios para transferencia).
  - Registrar el pago: link de pago externo generado manualmente, o pago por transferencia/depósito **con adjunto de la boleta**.
  - Cambiar estados manualmente.
  - Bitácora de auditoría por usuario para cada cambio.
- **Notificaciones:**
  - Acuse de recibo al cliente al enviar la solicitud.
  - Alerta al personal por cada nueva solicitud.
  - Remitente de correo saliente y lista de destinatarios internos configurados **como variables de entorno** (no hardcodeados).
- **Anti-spam:** captcha invisible (Cloudflare Turnstile) y rate limit por IP en el formulario de solicitud. *(Nuevo respecto al doc original — no estaba contemplado.)*
- **Analítica:** evento `generate_lead` al enviar la solicitud. *(Nuevo respecto al doc original.)*
- Página pública de consulta de la cotización vía enlace con token (el cliente ve estado, vigencia y detalle sin necesidad de cuenta).
- **Pagos en línea (Módulo 07) permanecen detrás del feature flag `pagos_en_linea_habilitado` — APAGADO.** No se borra el código existente (adaptador CyberSource/NeoNet, `PaymentEvent`, campos `fel*`); simplemente no se activa. Si en el futuro se activa, este módulo no debe romperse — el link de pago externo seguirá siendo válido como alternativa manual.

**Queda fuera (por ahora):** precios mayoristas automáticos y cuentas B2B (11), pagos en línea directos (código existe pero apagado, 07), y facturación FEL automática — ver decisión pendiente #4 sobre si se factura manualmente o no.

## 3. Estado actual del código (relevante para no repetir trabajo)

- El checkout actual (`frontend/src/app/checkout/CheckoutPageView.tsx`, `backend/src/controllers/checkout.controller.ts`) ya tiene un interruptor `pagosEnLineaHabilitado` (default `false` desde el 14-sep, sin credenciales de NeoNet) que cambia la etiqueta del botón de "Pagar" a "Cotizar" — pero **por debajo sigue creando una `Order` real con reserva de stock y expiración corta** (diseño del módulo 06).
- Eso **no sirve tal cual** para este módulo: una cotización, por decisión explícita, **no reserva stock** (puede quedar abierta semanas — ver "Listo cuando…" más abajo). Hace falta una entidad de Cotización distinta de `Order` (o una reforma seria del flujo de creación de orden) que no dispare la reserva de inventario ni la expiración de 60 minutos pensada para pago en línea.
- Esto se resuelve en la implementación (pasos 2 en adelante), no en este documento — se deja anotado para que el próximo paso de construcción no reutilice por accidente `orderService.createOrder` tal como está.

## 4. Dependencias

- **05 Carrito** — la cotización nace de un carrito válido (igual que la orden en 06).
- **08 Panel de administración** — la gestión vive dentro del admin.
- **06 Checkout** — reutiliza la estructura de snapshot de precios y datos de contacto/envío, pero NO la reserva de stock ni el flujo de pago.

*(No depende de 07: la vía transferencia + confirmación manual es autónoma; el link de pago es un dato que el admin registra a mano, no una integración.)*

## 5. Skills involucradas

- `retail-cart-checkout` — reutilización del modelo de carrito→documento; la cotización es una variante de orden con ciclo propio y sin reserva de stock.
- `retail-backend-api-admin` — endpoints y pantallas admin de cotizaciones, auditoría de cambios de estado.
- `retail-payments-integration` — solo la parte de registrar link de pago externo/transferencia (sin integración real) y la frontera con FEL manual.
- `retail-ux-design-system` — formulario de solicitud y página pública de consulta con los componentes existentes.

## 6. Listo cuando…

- [ ] En staging: un visitante con carrito solicita cotización (sin pasar por captcha ni rate limit si su IP es normal), el admin la recibe (correo + panel), agrega costo de envío, edita un precio, fija vigencia de 15 días y la envía; el cliente recibe correo con PDF y datos bancarios, y su enlace público muestra el detalle.
- [ ] El admin registra un pago (transferencia con referencia + boleta adjunta, o link de pago externo) → la cotización pasa a `pagada`, se convierte en pedido operativo (entra al flujo de despacho del 08), y el stock se descuenta en ese momento (no antes).
- [ ] Una cotización vencida pasa a `vencida` automáticamente y su enlace público lo indica; no puede marcarse pagada sin reactivarla explícitamente.
- [ ] Todo cambio de estado muestra en el detalle quién lo hizo, cuándo y la nota/referencia.
- [ ] Intentar convertir a pedido una cotización cuyos productos ya no tienen stock alerta al admin y no deja la venta en estado inconsistente.
- [ ] El stock NO se reserva al solicitar cotización — verificable: cotizar no altera la disponibilidad pública.
- [ ] El envío de más de N solicitudes por IP en poco tiempo es bloqueado por el rate limit; un envío automatizado sin resolver el captcha es rechazado.
- [ ] El evento `generate_lead` aparece en la herramienta de analítica configurada al enviar una solicitud de prueba.
- [ ] Activar `pagos_en_linea_habilitado` en `Setting` no rompe el flujo de cotizaciones (conviven ambos caminos).

## 7. Riesgos y decisiones pendientes (preguntar al cliente antes de construir)

1. **Datos bancarios para transferencia:** cuentas y nombre exactos a incluir en el PDF — proporcionados por el dueño.
2. **Vigencia por defecto de la cotización:** propuesta 15 días; confirmar.
3. **Remitente y destinatarios de correo:** dirección de envío y lista de correos internos que reciben la alerta de nueva solicitud (van como variables de entorno).
4. **FEL sobre cotizaciones pagadas:** ¿se factura al marcar "pagada" (aunque el cobro sea manual/transferencia), o el negocio factura por fuera del sistema por ahora? Afecta si `fel.service.ts` se activa parcialmente o queda en `pendiente` indefinidamente.
5. **¿Quién gestiona cotizaciones?** ¿Rol "operador" separado del admin, o todos los admins pueden todo?
6. **Reconciliación de estados:** confirmar que la lista `recibida/en_revisión/cotizada/aceptada/pago_pendiente/pagada/despachada/cerrada/vencida/rechazada` es definitiva (reemplaza la lista de la versión anterior de este doc).
7. **Turnstile:** ¿ya existe cuenta/site-key de Cloudflare del negocio, o hay que crear una?
8. **Analítica:** ¿ya hay GA4/Meta Pixel u otra herramienta instalada en el sitio para engancharle `generate_lead`, o falta instalarla?
9. **Futuro del pago en línea:** ¿se mantiene NeoNet como pasarela objetivo cuando se reactive, o se reevaluará proveedor más adelante? Afecta si vale la pena conservar el adaptador CyberSource/NeoNet tal cual o solo como referencia.
10. **Riesgo operativo del cobro manual:** un pago marcado por error no tiene vuelta automática — por eso el criterio de auditoría es obligatorio y conviene doble confirmación en la UI ("¿Confirmas que recibiste Q X por transferencia ref. Y?").
