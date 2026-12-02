import { createHash } from "node:crypto";
import { Storage } from "@google-cloud/storage";

// Copia las fotos del servidor del proveedor a nuestro bucket de Cloud
// Storage (mismo bucket y forma de URL que el importador de Excel y el
// panel). La ruta es determinística por URL de origen, así que reintentar
// una subida no duplica archivos y una URL ya subida no se vuelve a bajar.

export interface ImageStore {
  /// Devuelve la URL pública en nuestro bucket.
  upload(sourceUrl: string, destPath: string): Promise<string>;
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

export function imageDestPath(aetId: number, sourceUrl: string): string {
  const hash = createHash("sha1").update(sourceUrl).digest("hex").slice(0, 16);
  const ext = /\.(jpe?g|png|webp|gif)(?:\?|#|$)/i.exec(sourceUrl)?.[1]?.toLowerCase().replace("jpeg", "jpg") ?? "jpg";
  return `productos/aet/${aetId}/${hash}.${ext}`;
}

export function isAllowedImageHost(sourceUrl: string, allowedHosts: string[]): boolean {
  let host: string;
  try {
    const url = new URL(sourceUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    host = url.hostname.toLowerCase();
  } catch {
    return false;
  }
  return allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

export function createGcsImageStore(bucketName: string, allowedHosts: string[], fetchImpl: typeof fetch = fetch): ImageStore {
  const storage = new Storage();
  const bucket = storage.bucket(bucketName);

  return {
    async upload(sourceUrl, destPath) {
      if (!isAllowedImageHost(sourceUrl, allowedHosts)) {
        throw new Error(`host no permitido (${new URL(sourceUrl).hostname}); revisa AET_IMAGE_HOSTS`);
      }
      const publicUrl = `https://storage.googleapis.com/${bucketName}/${destPath}`;
      const file = bucket.file(destPath);
      const [exists] = await file.exists();
      if (exists) return publicUrl;

      let lastError: Error | null = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30_000);
        try {
          const response = await fetchImpl(sourceUrl, { signal: controller.signal });
          if (!response.ok) {
            lastError = new Error(`HTTP ${response.status} al descargar`);
            if (response.status < 500 && response.status !== 429) break;
          } else {
            const contentType = response.headers.get("content-type") ?? "image/jpeg";
            if (!contentType.startsWith("image/")) throw new Error(`no es una imagen (${contentType})`);
            const buffer = Buffer.from(await response.arrayBuffer());
            if (buffer.length === 0) throw new Error("imagen vacía");
            if (buffer.length > MAX_IMAGE_BYTES) throw new Error(`imagen demasiado grande (${buffer.length} bytes)`);
            await file.save(buffer, { contentType, resumable: false });
            return publicUrl;
          }
        } catch (error) {
          lastError = (error as Error).name === "AbortError" ? new Error("timeout al descargar") : (error as Error);
          if (/no es una imagen|vacía|demasiado grande/.test(lastError.message)) break;
        } finally {
          clearTimeout(timer);
        }
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
      throw lastError ?? new Error("no se pudo descargar");
    },
  };
}

/// Ejecuta `fn` sobre `items` con a lo sumo `limit` en paralelo.
export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}
