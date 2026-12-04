import { z } from "zod";
import { isDepartamentoValido, isMunicipioValido, QUOTE_STATUSES } from "@el-tesoro/shared";
import { isNitValido, normalizeNit } from "../utils/nit";
import { checkoutContactoSchema } from "./checkout.validator";

// Módulo 10 — Cotizaciones.

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value ? value : undefined));

const moneySchema = z
  .string()
  .trim()
  .regex(/^\d{1,8}(\.\d{1,2})?$/, "Monto inválido. Usa un número con hasta 2 decimales, ej. 125.50.")
  .transform((value) => Number(value).toFixed(2));

export const createQuoteSchema = z
  .object({
    contacto: checkoutContactoSchema.extend({
      nombre: z.string().trim().min(2, "Indica tu nombre.").max(120),
      empresa: optionalText(160),
      nit: z
        .string()
        .trim()
        .max(20)
        .optional()
        .transform((value) => (value ? value : undefined))
        .refine((value) => value === undefined || isNitValido(value), "NIT inválido. Usa el formato guatemalteco o déjalo vacío.")
        .transform((value) => (value ? normalizeNit(value) : undefined)),
    }),
    recogerEnTienda: z.boolean().default(false),
    entrega: z
      .object({
        departamento: z.string().trim().refine(isDepartamentoValido, "Departamento no válido."),
        municipio: z.string().trim(),
        direccion: z.string().trim().min(5, "La dirección debe tener al menos 5 caracteres.").max(300),
        referencia: optionalText(300),
      })
      .refine((data) => isMunicipioValido(data.departamento, data.municipio), {
        message: "El municipio no pertenece al departamento seleccionado.",
        path: ["municipio"],
      })
      .optional(),
    comentarios: optionalText(1000),
    turnstileToken: z.string().max(4096).optional(),
  })
  .refine((data) => data.recogerEnTienda || data.entrega, {
    message: "Indica la dirección de entrega o elige recoger en tienda.",
    path: ["entrega"],
  });

export type CreateQuoteInput = z.infer<typeof createQuoteSchema>;

export const quoteListQuerySchema = z.object({
  estado: z.enum(QUOTE_STATUSES as [string, ...string[]]).optional(),
  desde: z.string().trim().optional(),
  hasta: z.string().trim().optional(),
  q: z.string().trim().optional(),
  page: z.string().optional(),
  limit: z.string().optional(),
});

/// Edición de la cotización (solo en `recibida`/`en_revision`). Todas las
/// líneas se mandan completas: las que no vienen se eliminan.
export const updateQuoteSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().uuid().optional(),
        /// Para agregar una línea nueva por SKU (sin `id`).
        sku: z.string().trim().min(1).max(80).optional(),
        cantidad: z.number().int().min(1, "La cantidad mínima es 1.").max(100000),
        precioUnitario: moneySchema,
      }),
    )
    .min(1, "La cotización debe tener al menos una línea."),
  costoEnvio: moneySchema.nullable(),
  vigenciaDias: z.number().int().min(1, "La vigencia mínima es 1 día.").max(90, "La vigencia máxima es 90 días."),
  linkPagoUrl: z
    .string()
    .trim()
    .max(500)
    .url("El link de pago debe ser una URL válida.")
    .refine((value) => value.startsWith("https://"), "El link de pago debe empezar con https://")
    .nullable()
    .optional(),
  nota: optionalText(500),
});

export type UpdateQuoteInput = z.infer<typeof updateQuoteSchema>;

export const quoteNoteSchema = z.object({ nota: optionalText(500) });

export const rejectQuoteSchema = z.object({
  motivo: z.string().trim().min(3, "Indica el motivo del rechazo.").max(500),
});

export const reactivateQuoteSchema = z.object({
  vigenciaDias: z.number().int().min(1).max(90),
  nota: z.string().trim().min(3, "Indica por qué se reactiva.").max(500),
});

export const paymentLinkSchema = z.object({
  linkPagoUrl: z
    .string()
    .trim()
    .max(500)
    .url("El link de pago debe ser una URL válida.")
    .refine((value) => value.startsWith("https://"), "El link de pago debe empezar con https://")
    .nullable(),
  nota: optionalText(500),
});

/// Registro manual del pago. Llega como multipart (la boleta es un archivo)
/// así que todo viene como texto.
export const registerPaymentSchema = z.object({
  metodo: z.enum(["transferencia", "deposito", "link_pago"]),
  referencia: z.string().trim().min(3, "Indica la referencia o número de boleta.").max(120),
  monto: moneySchema,
  fechaPago: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha de pago inválida (AAAA-MM-DD)."),
  nota: optionalText(500),
  /// Segunda confirmación explícita (riesgo #10 del plan): el cliente del
  /// panel la manda solo después de que la persona confirma el diálogo
  /// "¿Confirmas que recibiste Q X por ... ref. Y?".
  confirmacion: z.literal("true", { errorMap: () => ({ message: "Falta confirmar que el pago fue recibido." }) }),
  /// Lo que la persona confirmó ver en el diálogo; debe coincidir con el
  /// total vigente (si alguien editó la cotización en otra pestaña, falla).
  totalConfirmado: moneySchema,
});

export type RegisterPaymentInput = z.infer<typeof registerPaymentSchema>;

export const quoteSettingsSchema = z.object({
  vigenciaDiasPorDefecto: z.number().int().min(1).max(90),
  cuentasBancarias: z
    .array(
      z.object({
        banco: z.string().trim().min(2).max(80),
        tipoCuenta: z.string().trim().min(2).max(40),
        numeroCuenta: z.string().trim().min(3).max(40),
        nombreCuenta: z.string().trim().min(2).max(160),
      }),
    )
    .max(6),
  instruccionesPago: z.string().trim().max(1000),
});
