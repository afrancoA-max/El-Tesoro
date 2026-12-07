import Image from "next/image";
import { CategoryNode } from "@/lib/api-types";
import { SocialLinks } from "./SocialLinks";
import { PaymentMethods } from "./PaymentMethods";
import styles from "./Footer.module.css";

export interface FooterProps {
  categoryTree: CategoryNode[];
}

const LINK_GROUPS = [
  {
    title: "Ayuda",
    links: [
      { href: "/envios", label: "Envíos" },
      { href: "/devoluciones", label: "Devoluciones" },
      { href: "/contacto", label: "Contacto" },
    ],
  },
  {
    title: "Nosotros",
    links: [
      { href: "/sobre-nosotros", label: "Sobre El Tesoro" },
      { href: "/mayorista", label: "Portal mayorista" },
      { href: "/privacidad", label: "Política de privacidad" },
    ],
  },
];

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

          {/* En celular, "Ayuda" y "Nosotros" son filas que se despliegan
              (<details>, sin JavaScript); desde tableta son columnas normales.
              Cada versión se oculta con display:none en el tamaño que no le
              toca, así que el lector de pantalla solo encuentra una. */}
          {LINK_GROUPS.map((group) => (
            <div key={group.title} className={styles.group}>
              <div className={styles.column}>
                <p className={styles.columnTitle}>{group.title}</p>
                {group.links.map((link) => (
                  <a key={link.href} className={styles.link} href={link.href}>
                    {link.label}
                  </a>
                ))}
              </div>
              <details className={styles.accordion}>
                <summary className={styles.summary}>
                  {group.title}
                  <svg className={styles.chevron} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                </summary>
                <div className={styles.panel}>
                  {group.links.map((link) => (
                    <a key={link.href} className={styles.panelLink} href={link.href}>
                      {link.label}
                    </a>
                  ))}
                </div>
              </details>
            </div>
          ))}
        </nav>
      </div>
      <div className={styles.bottom}>
        <div className={styles.bottomInner}>
          <PaymentMethods />
          <p className={styles.copyright}>© {new Date().getFullYear()} Almacén El Tesoro. Guatemala.</p>
        </div>
      </div>
    </footer>
  );
}
