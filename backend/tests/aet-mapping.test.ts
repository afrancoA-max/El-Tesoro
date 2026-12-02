import { describe, expect, it } from "vitest";
import { aetCatalogRowSchema, aetProductSchema } from "../src/integrations/aet/schemas";
import { matchExcelProducts } from "../src/services/catalogSync/adoption";
import { fotoDuplicadaDelErp } from "../src/services/catalogSync/catalogSync.service";
import { parseAtributosTecnicos } from "../src/services/catalogSync/attributes";
import { CategoryTree } from "../src/services/catalogSync/categoryTree";
import { mapProduct, mergeEspecificaciones, pickOwned, presentacion } from "../src/services/catalogSync/mapper";
import { decideEstado, evaluatePublication } from "../src/services/catalogSync/publicationRule";
import { catalogRows, imageUrl, rawProduct, rawProductFullCategory } from "./fixtures/aet";

// Pruebas puras del mapeo API del ERP → modelo de la tienda.

const tree = () => CategoryTree.fromCatalogRows(catalogRows.map((r) => aetCatalogRowSchema.parse(r)));
const parse = (raw: unknown) => aetProductSchema.parse(raw);

describe("Árbol de categorías", () => {
  it("producto con categoría completa → Línea > Grupo > Categoría; la subcategoría no es nodo", () => {
    const t = tree();
    const res = t.resolveForProduct(parse(rawProductFullCategory(24596)));
    expect(res).toEqual({ key: "L12-G1-C1", detallada: true });
    expect(t.pathTo(res.key).map((n) => n.nombre)).toEqual(["HIELERAS", "TELA", "CHILLER"]);
    expect([...t.nodes.keys()].some((k) => k.includes("S"))).toBe(false);
  });

  it("producto sin grupo (0 / \"\") cuelga de su línea", () => {
    const res = tree().resolveForProduct(parse(rawProduct({ id: 1 })));
    expect(res).toEqual({ key: "L15", detallada: false });
  });

  it("producto con grupo pero sin categoría cuelga del grupo", () => {
    const res = tree().resolveForProduct(parse(rawProduct({ id: 2, id_grupo: 1, ngrupo: "OLLAS" })));
    expect(res).toEqual({ key: "L15-G1", detallada: true });
  });

  it("los ids de grupo son relativos al padre: id_grupo 1 en CHINA y en ALUMINIO son nodos distintos", () => {
    const t = tree();
    expect(t.nodes.get("L1-G1")?.nombre).toBe("PLATOS");
    expect(t.nodes.get("L15-G1")?.nombre).toBe("OLLAS");
  });

  it("línea que no existe en /catalogs se crea con category.code/name", () => {
    const t = tree();
    const res = t.resolveForProduct(parse(rawProduct({ id: 3, id_linea: 25, nlinea: "", category: { code: "25", name: "BARISTA" } })));
    expect(res.key).toBe("L25");
    expect(t.nodes.get("L25")).toMatchObject({ nombre: "BARISTA", nivel: "linea", parentKey: null, origen: "producto" });
  });

  it("solo se crean los nodos que usa algún producto (y sus ancestros), padres primero", () => {
    const t = tree();
    t.resolveForProduct(parse(rawProductFullCategory(24596)));
    const needed = t.nodesNeededFor(["L12-G1-C1", "L15"]).map((n) => n.key);
    expect(needed).toEqual(["L12", "L15", "L12-G1", "L12-G1-C1"]);
  });
});

describe("Atributos técnicos", () => {
  it("parsea CLAVE: valor con CRLF, sin espacio tras los dos puntos y valores vacíos", () => {
    const parsed = parseAtributosTecnicos("MEDIDA: 16 CMS\r\nCAPACIDAD:3 LITROS\r\nUNI. EMPAQUE: \r\nMATERIAL:  PELTRE  \r\nnota suelta");
    expect(parsed?.valores).toEqual({ MEDIDA: "16 CMS", CAPACIDAD: "3 LITROS", MATERIAL: "PELTRE" });
    expect(parsed?.lineasSinClave).toEqual(["nota suelta"]);
    expect(parsed?.texto).toContain("\r\n");
  });

  it("texto vacío o null → null", () => {
    expect(parseAtributosTecnicos("")).toBeNull();
    expect(parseAtributosTecnicos(null)).toBeNull();
  });

  it("especificaciones visibles + _origen con texto original y mapa; no inventa peso ni dimensiones", () => {
    const mapped = mapProduct(parse(rawProductFullCategory(24596)), [], tree());
    expect(mapped.especificaciones).toEqual({
      Código: "HT-16",
      Presentación: "Unidad",
      Subcategoría: "Chiller",
      Medida: "20.07x31.75c30.48 cm",
      Capacidad: "16 latas",
      Material: "tela",
    });
    expect(mapped.origen.atributosTecnicos?.valores).toEqual({ MEDIDA: "20.07x31.75c30.48 cm", CAPACIDAD: "16 latas", MATERIAL: "tela" });
    expect(mapped.origen.atributosTecnicos?.texto).toContain("UNI. EMPAQUE");
    expect(mapped).not.toHaveProperty("pesoKg");
    expect(mapped.nombre).toBe("Hielera flexible de tela 16 latas coleman gris");
  });
});

describe("Mapeo de producto", () => {
  it("SKU = AET-{id}, externalId = id, sourceCode como código interno", () => {
    const mapped = mapProduct(parse(rawProduct({ id: 42, sourceCode: "1001" })), [], tree());
    expect(mapped).toMatchObject({ sku: "AET-42", externalId: "42", codigoInterno: "1001", precio: 84.75, marca: "MAYA" });
  });

  it("sourceCode repetido entre productos no choca: cada uno tiene su propio SKU", () => {
    const a = mapProduct(parse(rawProduct({ id: 1, sourceCode: "3" })), [], tree());
    const b = mapProduct(parse(rawProduct({ id: 2, sourceCode: "3" })), [], tree());
    expect(a.codigoInterno).toBe(b.codigoInterno);
    expect(a.sku).not.toBe(b.sku);
  });

  it("presentación: Caja de N unidades, Caja sola si unitsPerBox <= 1, Unidad, nada si es inválida", () => {
    expect(presentacion("2", 16)).toBe("Caja de 16 unidades");
    expect(presentacion("2", null)).toBe("Caja");
    expect(presentacion("1", 12)).toBe("Unidad");
    expect(presentacion("0", 12)).toBeNull();
    // unitsPerBox 0 del API se normaliza a null.
    expect(parse(rawProduct({ id: 1, unitsPerBox: 0 })).unitsPerBox).toBeNull();
  });

  it("el hash cambia si cambia el payload o las imágenes, y no si es idéntico", () => {
    const raw = rawProduct({ id: 9 });
    const imgs = [{ url: imageUrl(9), primary: true, order: 1 }];
    const h1 = mapProduct(parse(raw), imgs, tree(), { product: raw, images: imgs }).hash;
    const h2 = mapProduct(parse(raw), imgs, tree(), { product: { ...raw }, images: [...imgs] }).hash;
    const h3 = mapProduct(parse(raw), imgs, tree(), { product: { ...raw, publicPrice: 90 }, images: imgs }).hash;
    const h4 = mapProduct(parse(raw), imgs, tree(), { product: raw, images: [{ url: imageUrl(9, 2), primary: true, order: 1 }] }).hash;
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1).not.toBe(h4);
  });
});

describe("Precio temporal (ERP con precio 0)", () => {
  it("usa el precio temporal solo si el ERP trae 0, y lo marca", () => {
    const sinPrecio = mapProduct(parse(rawProduct({ id: 1, publicPrice: 0 })), [], tree(), undefined, { precioTemporal: 150 });
    expect(sinPrecio).toMatchObject({ precio: 150, precioTemporal: true });
    const conPrecio = mapProduct(parse(rawProduct({ id: 2, publicPrice: 84.75 })), [], tree(), undefined, { precioTemporal: 150 });
    expect(conPrecio).toMatchObject({ precio: 84.75, precioTemporal: false });
  });

  it("el hash cambia al activar/apagar el precio temporal solo en los productos afectados", () => {
    const raw0 = rawProduct({ id: 1, publicPrice: 0 });
    const rawP = rawProduct({ id: 2 });
    const h = (raw: ReturnType<typeof rawProduct>, precioTemporal: number | null) =>
      mapProduct(parse(raw), [], tree(), { product: raw, images: null }, { precioTemporal }).hash;
    expect(h(raw0, 150)).not.toBe(h(raw0, null));
    expect(h(raw0, 150)).not.toBe(h(raw0, 175));
    expect(h(rawP, 150)).toBe(h(rawP, null));
  });

  it("con precio temporal se publica, con el pendiente informativo precio_temporal", () => {
    expect(evaluatePublication({ erpActivo: true, precio: 150, precioTemporal: true, unidadVentaCodigo: "2", tieneFoto: true, categoriaDetallada: true })).toEqual({
      publicable: true,
      motivos: ["precio_temporal"],
    });
  });
});

describe("Regla de publicación", () => {
  const base = { erpActivo: true, precio: 84.75, unidadVentaCodigo: "2", tieneFoto: true, categoriaDetallada: true };

  it("activo + precio + unidad válida + foto → publicable", () => {
    expect(evaluatePublication(base)).toEqual({ publicable: true, motivos: [] });
  });

  it("precio 0 → borrador con sin_precio", () => {
    expect(evaluatePublication({ ...base, precio: 0 })).toEqual({ publicable: false, motivos: ["sin_precio"] });
  });

  it('salesUnit "0" → unidad_venta_invalida', () => {
    const mapped = mapProduct(parse(rawProduct({ id: 1, salesUnit: { code: "0", name: null } })), [], tree());
    expect(mapped.unidadVentaCodigo).toBe("0");
    expect(evaluatePublication({ ...base, unidadVentaCodigo: mapped.unidadVentaCodigo }).motivos).toEqual(["unidad_venta_invalida"]);
  });

  it("sin foto → sin_foto; sin_categoria_detallada es informativo y no bloquea", () => {
    expect(evaluatePublication({ ...base, tieneFoto: false })).toEqual({ publicable: false, motivos: ["sin_foto"] });
    expect(evaluatePublication({ ...base, categoriaDetallada: false })).toEqual({ publicable: true, motivos: ["sin_categoria_detallada"] });
  });

  it("varios motivos se acumulan", () => {
    expect(evaluatePublication({ erpActivo: false, precio: 0, unidadVentaCodigo: null, tieneFoto: false, categoriaDetallada: false }).motivos).toEqual([
      "inactivo_en_erp",
      "sin_precio",
      "unidad_venta_invalida",
      "sin_foto",
      "sin_categoria_detallada",
    ]);
  });

  it("estado: inactivo → descontinuado; pausa manual se respeta; si no, manda la regla", () => {
    expect(decideEstado({ erpActivo: false, publicable: true, actual: "activo", ultimoDelSync: "activo" })).toBe("descontinuado");
    expect(decideEstado({ erpActivo: true, publicable: true, actual: "borrador", ultimoDelSync: "activo" })).toBe("borrador");
    expect(decideEstado({ erpActivo: true, publicable: true, actual: "descontinuado", ultimoDelSync: "descontinuado" })).toBe("activo");
    expect(decideEstado({ erpActivo: true, publicable: false, actual: "activo", ultimoDelSync: "activo" })).toBe("borrador");
  });
});

describe("No pisar ediciones del admin", () => {
  it("pickOwned: toma el ERP salvo que el valor actual difiera de lo último que escribió el sync", () => {
    expect(pickOwned("Nombre ERP", undefined, "Nombre nuevo").value).toBe("Nombre nuevo");
    expect(pickOwned("Nombre ERP", "Nombre ERP", "Nombre nuevo").value).toBe("Nombre nuevo");
    expect(pickOwned("Editado a mano", "Nombre ERP", "Nombre nuevo")).toEqual({ value: "Editado a mano", conservadoManual: true });
  });

  it("especificaciones: conserva claves y valores del admin, reemplaza las del sync y reescribe _origen", () => {
    const origen = { atributosTecnicos: null, unidadVenta: null, unidadesPorCaja: null, subcategoria: null, linea: { id: 1, nombre: "X" } };
    const { especificaciones, conservadasManual } = mergeEspecificaciones(
      { Código: "1001", Medida: "16 cms (corregido)", Garantía: "1 año", Capacidad: "3 litros", _origen: { viejo: true } },
      { Código: "1001", Medida: "16 cms", Capacidad: "3 litros" },
      { Código: "1001", Medida: "18 cms", Material: "Peltre" },
      origen,
    );
    expect(especificaciones).toEqual({ Código: "1001", Medida: "16 cms (corregido)", Garantía: "1 año", Material: "Peltre", _origen: origen });
    expect(conservadasManual).toEqual(["Medida"]);
  });
});

describe("Fotos viejas duplicadas de la del ERP", () => {
  const base = "https://storage.googleapis.com/diginet-eltesoro-stg-media";
  it("si el ERP trae foto, se quitan todas las del mapa viejo de ese producto (y solo de ese)", () => {
    expect(fotoDuplicadaDelErp(`${base}/productos-aet/30_1.jpg`, 30, false, true)).toBe(true);
    expect(fotoDuplicadaDelErp(`${base}/productos-aet/30.png`, 30, false, true)).toBe(true);
    expect(fotoDuplicadaDelErp(`${base}/productos-aet/30_2.png`, 30, false, true)).toBe(true);
    expect(fotoDuplicadaDelErp(`${base}/productos-aet/301_1.jpg`, 30, false, true)).toBe(false);
  });
  it("si el ERP no trae foto, se deja solo la primera del mapa viejo; las del Excel solo se quitan al adoptar", () => {
    expect(fotoDuplicadaDelErp(`${base}/productos-aet/30_1.jpg`, 30, false, false)).toBe(false);
    expect(fotoDuplicadaDelErp(`${base}/productos-aet/30.jpg`, 30, false, false)).toBe(false);
    expect(fotoDuplicadaDelErp(`${base}/productos-aet/30_2.png`, 30, false, false)).toBe(true);
    expect(fotoDuplicadaDelErp(`${base}/productos/1242-0.jpg`, 30, true, false)).toBe(false);
    expect(fotoDuplicadaDelErp(`${base}/productos/1242-0.jpg`, 30, true, true)).toBe(true);
    expect(fotoDuplicadaDelErp(`${base}/productos/1242-0.jpg`, 30, false, true)).toBe(false);
  });
});

describe("Adopción de productos del Excel", () => {
  it("empareja por sourceCode; si se repite, por el único activo; si no, por nombre; si no, ambiguo", () => {
    const aet = [
      rawProduct({ id: 1, sourceCode: "100" }),
      rawProduct({ id: 2, sourceCode: "200", status: "inactive" }),
      rawProduct({ id: 3, sourceCode: "200", status: "active" }),
      rawProduct({ id: 4, sourceCode: "300", name: "Olla A" }),
      rawProduct({ id: 5, sourceCode: "300", name: "Olla B" }),
      rawProduct({ id: 6, sourceCode: "400", name: "Igual" }),
      rawProduct({ id: 7, sourceCode: "400", name: "Igual" }),
    ].map(parse);
    const result = matchExcelProducts(
      [
        { productId: "e1", codigo: "100", nombre: "x" },
        { productId: "e2", codigo: "200", nombre: "x" },
        { productId: "e3", codigo: "300", nombre: "olla  b" },
        { productId: "e4", codigo: "400", nombre: "Igual" },
        { productId: "e5", codigo: "999", nombre: "x" },
      ],
      aet,
      new Set(),
    );
    expect(Object.fromEntries(result.matches)).toEqual({ e1: 1, e2: 3, e3: 5 });
    expect(result.ambiguous.map((a) => [a.productId, a.candidatos])).toEqual([["e4", [6, 7]]]);
    expect(result.sinCandidato.map((a) => a.productId)).toEqual(["e5"]);
  });

  it("nunca adopta por eliminación: si los demás candidatos ya existen en la tienda, el que queda no se elige (incidente 2026-12-02)", () => {
    // Datos reales: código 1027 lo comparten 11 ollas de distintas medidas.
    // La de 20 cms (2794) ya se había creado en la tienda; quedaba solo la
    // de 10 cms inactiva (1821), que antes se adoptaba por eliminación.
    const aet = [
      rawProduct({ id: 2794, sourceCode: "1027", name: "Olla con oreja alta maya 20 cms 4 litros (20 x caja)" }),
      rawProduct({ id: 2632, sourceCode: "1027", name: "Olla con oreja alta maya 16 cms 2 litros (32 x caja)" }),
      rawProduct({ id: 1821, sourceCode: "1027", name: "Olla con oreja alta maya 10 cms (48 x caja)", status: "inactive" }),
    ].map(parse);
    const result = matchExcelProducts(
      [{ productId: "e1", codigo: "1027", nombre: "Olla con oreja alta maya 20 cms 4 litros (24 x caja)" }],
      aet,
      new Set([2794, 2632]),
    );
    expect(result.matches.size).toBe(0);
    expect(result.ambiguous).toEqual([expect.objectContaining({ productId: "e1", motivo: "varios_candidatos", candidatos: [2794, 2632, 1821] })]);
  });

  it("si el candidato elegido ya existe en la tienda, lo marca como posible duplicado y no lo adopta", () => {
    const aet = [rawProduct({ id: 10, sourceCode: "500", name: "Comal 30" })].map(parse);
    const result = matchExcelProducts([{ productId: "e1", codigo: "500", nombre: "Comal 30" }], aet, new Set([10]));
    expect(result.matches.size).toBe(0);
    expect(result.ambiguous).toEqual([expect.objectContaining({ productId: "e1", motivo: "ya_existe", candidatos: [10] })]);
  });
});
