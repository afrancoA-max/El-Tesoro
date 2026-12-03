import Image from "next/image";
import Link from "next/link";
import buttonStyles from "@/components/ui/Button.module.css";
import styles from "./Hero.module.css";

export interface HeroProps {
  images: string[];
  primaryCategorySlug?: string;
}

// Sin fotografía de marca definitiva todavía (ver docs/plan/03-catalogo-navegable.md
// sección 6, riesgo "contenido visual real"): en vez de banco de imágenes
// genérico, el hero arma un mosaico con fotos reales de producto ya
// cargadas en el catálogo — se reemplaza por fotografía de ambiente cuando
// el negocio la produzca, sin cambiar la estructura.
export function Hero({ images, primaryCategorySlug }: HeroProps) {
  return (
    <section className={styles.hero}>
      <div className={styles.glow} aria-hidden="true" />
      <div className={styles.copy}>
        {/* Logo horizontal con fondo transparente (sale del PNG de 3000 px que
            entregó el negocio, sin el fondo azul) para que se lea sobre el
            navy de la sección. */}
        <Image
          src="/eltesoro-logo-horizontal.png"
          alt="Almacén El Tesoro"
          width={960}
          height={368}
          priority
          sizes="(min-width: 1024px) 340px, 240px"
          className={styles.logo}
        />
        <h1 className={styles.title}>
          Todo para tu <span className={styles.accent}>cocina</span> y tu hogar
        </h1>
        <p className={styles.subtitle}>
          Ollas, sartenes, electrodomésticos, cristalería y más — calidad confiable para el día a
          día de tu cocina, en un solo lugar.
        </p>
        <Link
          href={primaryCategorySlug ? `/categoria/${primaryCategorySlug}` : "/buscar"}
          className={`${buttonStyles.button} ${buttonStyles.primary} ${styles.cta}`}
        >
          Explorar catálogo
        </Link>
      </div>
      <div className={styles.mosaic}>
        {images.slice(0, 6).map((src, index) => (
          <div key={src + index} className={styles.mosaicTile} style={{ "--i": index } as React.CSSProperties}>
            <Image src={src} alt="" fill sizes="(min-width: 1024px) 14vw, 30vw" priority={index === 0} />
          </div>
        ))}
      </div>
    </section>
  );
}
