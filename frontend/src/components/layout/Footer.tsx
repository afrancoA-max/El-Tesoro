import Image from "next/image";
import { CategoryNode } from "@/lib/api-types";
import { SocialLinks } from "./SocialLinks";
import styles from "./Footer.module.css";

export interface FooterProps {
  categoryTree: CategoryNode[];
}

export function Footer({ categoryTree }: FooterProps) {
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        <div className={styles.brand}>
          <Image
            src="/eltesoro-logo-horizontal.png"
            alt="Almacén El Tesoro"
            width={960}
            height={368}
            sizes="200px"
            className={styles.logo}
          />
          <p className={styles.tagline}>
            Productos para el hogar y la cocina en Guatemala: ollas, sartenes, electrodomésticos,
            cristalería y más.
          </p>
          <SocialLinks />
        </div>

        <nav className={styles.columns} aria-label="Pie de página">
          <div className={styles.categories}>
            <p className={styles.columnTitle}>Categorías</p>
            {categoryTree.map((department) => (
              <a key={department.slug} className={styles.link} href={`/categoria/${department.slug}`}>
                {department.nombre}
              </a>
            ))}
          </div>
          <div>
            <p className={styles.columnTitle}>Ayuda</p>
            <a className={styles.link} href="/envios">
              Envíos
            </a>
            <a className={styles.link} href="/devoluciones">
              Devoluciones
            </a>
            <a className={styles.link} href="/contacto">
              Contacto
            </a>
          </div>
          <div>
            <p className={styles.columnTitle}>Nosotros</p>
            <a className={styles.link} href="/sobre-nosotros">
              Sobre El Tesoro
            </a>
            <a className={styles.link} href="/mayorista">
              Portal mayorista
            </a>
            <a className={styles.link} href="/privacidad">
              Política de privacidad
            </a>
          </div>
        </nav>
      </div>
      <div className={styles.bottom}>
        <p className={styles.bottomInner}>© {new Date().getFullYear()} Almacén El Tesoro. Guatemala.</p>
      </div>
    </footer>
  );
}
