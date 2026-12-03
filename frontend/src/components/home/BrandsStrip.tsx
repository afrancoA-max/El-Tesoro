import Image from "next/image";
import { brandLogo } from "@/lib/brandLogos";
import styles from "./BrandsStrip.module.css";

export interface BrandsStripProps {
  brands: string[];
}

// Logos oficiales tomados del sitio actual de la tienda (ver lib/brandLogos).
// Una marca que todavía no tiene logo se muestra con su nombre en una placa
// neutra — nunca un logo inventado — para no mostrar algo que parezca
// oficial sin serlo.
export function BrandsStrip({ brands }: BrandsStripProps) {
  if (brands.length === 0) return null;

  return (
    <section className={styles.section} aria-label="Nuestras marcas">
      <h2 className={styles.title}>Nuestras marcas</h2>
      <ul className={styles.row}>
        {brands.map((brand) => {
          const logo = brandLogo(brand);
          return (
            <li key={brand} className={logo ? styles.logoTile : styles.tile}>
              {logo ? (
                <Image src={logo} alt={brand} width={320} height={320} sizes="112px" className={styles.logo} />
              ) : (
                brand
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
