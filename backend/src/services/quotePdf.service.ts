import fs from "fs";
import path from "path";
import PDFDocument from "pdfkit";
import type { BankAccount, QuoteDeliveryAddress } from "@el-tesoro/shared";

// Módulo 10 — PDF de la cotización (detalle de productos, precios, envío,
// vigencia y datos bancarios). Helvetica estándar de PDF: cubre tildes y ñ
// (WinAnsi) sin embeber fuentes. El logo es opcional: si el archivo no está
// (p. ej. en una imagen de contenedor vieja), el PDF sale igual sin él.
const LOGO_PATH = path.resolve(__dirname, "../../assets/eltesoro-logo-horizontal.png");
const NAVY = "#16305a";
const GOLD = "#e3a723";
const GRAY = "#5b6472";
const LIGHT = "#f3f5f8";

export interface QuotePdfData {
  numero: string;
  fechaEmision: Date;
  vigenteHasta: Date;
  vigenciaDias: number;
  cliente: { nombre: string; empresa: string | null; nit: string | null; telefono: string; email: string };
  recogerEnTienda: boolean;
  direccion: QuoteDeliveryAddress | null;
  items: { nombreProducto: string; sku: string; cantidad: number; precioCatalogo: string; precioUnitario: string; subtotal: string }[];
  subtotal: string;
  costoEnvio: string;
  total: string;
  cuentasBancarias: BankAccount[];
  instruccionesPago: string;
  linkPagoUrl: string | null;
  publicUrl: string;
}

function q(value: string): string {
  const [entero, dec = "00"] = value.split(".");
  return `Q${entero.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${dec.padEnd(2, "0")}`;
}

function fecha(d: Date): string {
  return d.toLocaleDateString("es-GT", { day: "2-digit", month: "long", year: "numeric", timeZone: "America/Guatemala" });
}

export function renderQuotePdf(data: QuotePdfData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margin: 48, info: { Title: `Cotización ${data.numero}`, Author: "Almacén El Tesoro" } });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const right = left + width;

    // Encabezado.
    if (fs.existsSync(LOGO_PATH)) {
      doc.image(LOGO_PATH, left, 40, { height: 54 });
    } else {
      doc.font("Helvetica-Bold").fontSize(20).fillColor(NAVY).text("Almacén El Tesoro", left, 52);
    }
    doc.font("Helvetica-Bold").fontSize(18).fillColor(NAVY).text("COTIZACIÓN", left, 44, { width, align: "right" });
    doc.font("Helvetica").fontSize(10).fillColor(GRAY);
    doc.text(data.numero, left, 66, { width, align: "right" });
    doc.text(`Emitida: ${fecha(data.fechaEmision)}`, { width, align: "right" });
    doc.moveTo(left, 104).lineTo(right, 104).lineWidth(2).strokeColor(GOLD).stroke();

    // Cliente y entrega.
    let y = 116;
    const colW = width / 2 - 8;
    doc.font("Helvetica-Bold").fontSize(10).fillColor(NAVY).text("CLIENTE", left, y);
    doc.text("ENTREGA", left + colW + 16, y);
    y += 14;
    doc.font("Helvetica").fontSize(10).fillColor("#111");
    const clienteLineas = [
      data.cliente.nombre,
      data.cliente.empresa,
      `NIT: ${data.cliente.nit ?? "CF"}`,
      `Tel.: ${data.cliente.telefono}`,
      data.cliente.email,
    ].filter(Boolean) as string[];
    doc.text(clienteLineas.join("\n"), left, y, { width: colW });
    const yCliente = doc.y;
    const entrega = data.recogerEnTienda || !data.direccion
      ? "Recoge en tienda"
      : [data.direccion.direccion, `${data.direccion.municipio}, ${data.direccion.departamento}`, data.direccion.referencia ? `Ref.: ${data.direccion.referencia}` : null]
          .filter(Boolean)
          .join("\n");
    doc.text(entrega, left + colW + 16, y, { width: colW });
    y = Math.max(yCliente, doc.y) + 16;

    // Tabla de productos.
    const cols = [
      { label: "Producto", w: width - 70 - 50 - 80 - 85, align: "left" as const },
      { label: "SKU", w: 70, align: "left" as const },
      { label: "Cant.", w: 50, align: "right" as const },
      { label: "Precio unit.", w: 80, align: "right" as const },
      { label: "Subtotal", w: 85, align: "right" as const },
    ];
    const drawHeader = () => {
      doc.rect(left, y, width, 20).fill(NAVY);
      let x = left;
      doc.font("Helvetica-Bold").fontSize(9).fillColor("#fff");
      for (const c of cols) {
        doc.text(c.label, x + 6, y + 6, { width: c.w - 12, align: c.align });
        x += c.w;
      }
      y += 20;
    };
    drawHeader();

    doc.font("Helvetica").fontSize(9);
    data.items.forEach((item, index) => {
      const descuento = item.precioUnitario !== item.precioCatalogo;
      const nombre = descuento ? `${item.nombreProducto}\nPrecio de lista ${q(item.precioCatalogo)}` : item.nombreProducto;
      const h = Math.max(doc.heightOfString(nombre, { width: cols[0].w - 12 }), 11) + 10;
      if (y + h > doc.page.height - doc.page.margins.bottom - 160) {
        doc.addPage();
        y = doc.page.margins.top;
        drawHeader();
        doc.font("Helvetica").fontSize(9);
      }
      if (index % 2 === 1) doc.rect(left, y, width, h).fill(LIGHT);
      doc.fillColor("#111");
      const valores = [nombre, item.sku, String(item.cantidad), q(item.precioUnitario), q(item.subtotal)];
      let x = left;
      cols.forEach((c, i) => {
        doc.text(valores[i], x + 6, y + 5, { width: c.w - 12, align: c.align });
        x += c.w;
      });
      y += h;
    });

    // Totales.
    y += 8;
    const totW = 220;
    const totX = right - totW;
    const filaTotal = (label: string, value: string, bold = false) => {
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 12 : 10).fillColor(bold ? NAVY : "#111");
      doc.text(label, totX, y, { width: 120 });
      doc.text(value, totX + 120, y, { width: totW - 120, align: "right" });
      y += bold ? 18 : 15;
    };
    filaTotal("Subtotal", q(data.subtotal));
    filaTotal(data.recogerEnTienda ? "Envío (recoge en tienda)" : "Envío", q(data.costoEnvio));
    doc.moveTo(totX, y).lineTo(right, y).lineWidth(1).strokeColor(GOLD).stroke();
    y += 5;
    filaTotal("Total", q(data.total), true);
    doc.font("Helvetica").fontSize(8).fillColor(GRAY).text("Precios en quetzales, IVA incluido.", totX, y, { width: totW, align: "right" });
    y += 22;

    // Vigencia y pago.
    if (y > doc.page.height - doc.page.margins.bottom - 170) {
      doc.addPage();
      y = doc.page.margins.top;
    }
    doc.rect(left, y, width, 30).fill("#fff7e3");
    doc.font("Helvetica-Bold").fontSize(10).fillColor(NAVY)
      .text(`Válida por ${data.vigenciaDias} días, hasta el ${fecha(data.vigenteHasta)}.`, left + 10, y + 6, { width: width - 20 });
    doc.font("Helvetica").fontSize(8.5).fillColor(GRAY)
      .text("Esta cotización no aparta productos: el inventario se descuenta al confirmar el pago, así que la disponibilidad puede cambiar mientras tanto.", left + 10, y + 18, { width: width - 20 });
    y += 42;

    doc.font("Helvetica-Bold").fontSize(11).fillColor(NAVY).text("Formas de pago", left, y);
    y = doc.y + 4;
    doc.font("Helvetica").fontSize(9.5).fillColor("#111");
    if (data.cuentasBancarias.length === 0) {
      doc.text("Nuestro equipo te compartirá los datos para transferencia o depósito.", left, y, { width });
    } else {
      doc.text("Transferencia o depósito a cualquiera de estas cuentas, indicando el número de cotización:", left, y, { width });
      for (const c of data.cuentasBancarias) {
        doc.font("Helvetica-Bold").text(`${c.banco} — ${c.tipoCuenta} No. ${c.numeroCuenta}`, left + 10, doc.y + 4, { width: width - 10 });
        doc.font("Helvetica").text(`A nombre de: ${c.nombreCuenta}`, left + 10, doc.y, { width: width - 10 });
      }
    }
    if (data.instruccionesPago.trim()) {
      doc.text(data.instruccionesPago.trim(), left, doc.y + 6, { width });
    }
    if (data.linkPagoUrl) {
      doc.font("Helvetica-Bold").text("Pago con tarjeta: ", left, doc.y + 6, { continued: true })
        .font("Helvetica").fillColor("#1f5fbf").text(data.linkPagoUrl, { link: data.linkPagoUrl, underline: true });
      doc.fillColor("#111");
    }
    doc.font("Helvetica").fontSize(9).fillColor(GRAY)
      .text("Consulta o acepta esta cotización en línea: ", left, doc.y + 10, { continued: true, width })
      .fillColor("#1f5fbf").text("ver mi cotización", { link: data.publicUrl, underline: true });

    doc.end();
  });
}
