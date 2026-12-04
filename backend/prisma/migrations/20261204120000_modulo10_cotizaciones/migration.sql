-- CreateEnum
CREATE TYPE "QuoteStatus" AS ENUM ('recibida', 'en_revision', 'cotizada', 'aceptada', 'pago_pendiente', 'pagada', 'despachada', 'cerrada', 'vencida', 'rechazada');

-- CreateEnum
CREATE TYPE "QuotePaymentMethod" AS ENUM ('transferencia', 'deposito', 'link_pago');

-- CreateTable
CREATE TABLE "quote_counters" (
    "anio" INTEGER NOT NULL,
    "ultimo" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "quote_counters_pkey" PRIMARY KEY ("anio")
);

-- CreateTable
CREATE TABLE "quotes" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "userId" TEXT,
    "estado" "QuoteStatus" NOT NULL DEFAULT 'recibida',
    "contactoNombre" TEXT NOT NULL,
    "contactoEmpresa" TEXT,
    "contactoNit" TEXT,
    "contactoTelefono" TEXT NOT NULL,
    "contactoEmail" TEXT NOT NULL,
    "recogerEnTienda" BOOLEAN NOT NULL DEFAULT false,
    "direccionEntrega" JSONB,
    "comentarios" TEXT,
    "subtotal" DECIMAL(10,2) NOT NULL,
    "costoEnvio" DECIMAL(10,2),
    "total" DECIMAL(10,2) NOT NULL,
    "vigenciaDias" INTEGER NOT NULL,
    "vigenteHasta" TIMESTAMP(3),
    "enviadaEn" TIMESTAMP(3),
    "publicToken" TEXT NOT NULL,
    "linkPagoUrl" TEXT,
    "motivoRechazo" TEXT,
    "pagoMetodo" "QuotePaymentMethod",
    "pagoReferencia" TEXT,
    "pagoMonto" DECIMAL(10,2),
    "pagoFecha" TIMESTAMP(3),
    "pagoRegistradoEn" TIMESTAMP(3),
    "orderId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "quotes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quote_items" (
    "id" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "variantId" TEXT,
    "nombreProducto" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "imagenUrl" TEXT,
    "atributos" JSONB,
    "cantidad" INTEGER NOT NULL,
    "precioCatalogo" DECIMAL(10,2) NOT NULL,
    "precioUnitario" DECIMAL(10,2) NOT NULL,
    "subtotal" DECIMAL(10,2) NOT NULL,
    "orden" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "quote_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quote_audit_logs" (
    "id" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "estadoAnterior" "QuoteStatus",
    "estadoNuevo" "QuoteStatus",
    "nota" TEXT,
    "adminUserId" TEXT,
    "actor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quote_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quote_attachments" (
    "id" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "nombreArchivo" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "tamanoBytes" INTEGER NOT NULL,
    "datos" BYTEA NOT NULL,
    "subidoPorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quote_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "quotes_numero_key" ON "quotes"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "quotes_publicToken_key" ON "quotes"("publicToken");

-- CreateIndex
CREATE UNIQUE INDEX "quotes_orderId_key" ON "quotes"("orderId");

-- CreateIndex
CREATE INDEX "quotes_estado_createdAt_idx" ON "quotes"("estado", "createdAt");

-- CreateIndex
CREATE INDEX "quotes_estado_vigenteHasta_idx" ON "quotes"("estado", "vigenteHasta");

-- CreateIndex
CREATE INDEX "quote_items_quoteId_idx" ON "quote_items"("quoteId");

-- CreateIndex
CREATE INDEX "quote_audit_logs_quoteId_createdAt_idx" ON "quote_audit_logs"("quoteId", "createdAt");

-- CreateIndex
CREATE INDEX "quote_attachments_quoteId_idx" ON "quote_attachments"("quoteId");

-- AddForeignKey
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "quotes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "product_variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote_audit_logs" ADD CONSTRAINT "quote_audit_logs_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "quotes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote_audit_logs" ADD CONSTRAINT "quote_audit_logs_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote_attachments" ADD CONSTRAINT "quote_attachments_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "quotes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote_attachments" ADD CONSTRAINT "quote_attachments_subidoPorId_fkey" FOREIGN KEY ("subidoPorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

