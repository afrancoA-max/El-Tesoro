import styles from "./PaymentMethods.module.css";

// Formas de pago que muestra el pie de página. Tarjetas: las que cobra la
// pasarela (Neonet/Cybersource). Transferencia y depósito: los métodos con
// los que se pagan hoy las cotizaciones (QuotePaymentMethod en el esquema).
// Para quitar o agregar una, basta con editar esta lista.
const METHODS = ["visa", "mastercard", "transferencia", "deposito"] as const;
type Method = (typeof METHODS)[number];

const LABELS: Record<Method, string> = {
  visa: "Visa",
  mastercard: "Mastercard",
  transferencia: "Transferencia bancaria",
  deposito: "Depósito bancario",
};

const BADGES: Record<Method, React.ReactNode> = {
  visa: (
    <svg viewBox="0 0 48 16" className={styles.brand} aria-hidden="true">
      <text
        x="24"
        y="13.5"
        textAnchor="middle"
        fontFamily="Arial Black, Arial, Helvetica, sans-serif"
        fontWeight="900"
        fontStyle="italic"
        fontSize="16"
        letterSpacing="-0.5"
        fill="#1a1f71"
      >
        VISA
      </text>
    </svg>
  ),
  mastercard: (
    <svg viewBox="0 0 40 24" className={styles.brand} aria-hidden="true">
      <circle cx="14" cy="12" r="10" fill="#eb001b" />
      <circle cx="26" cy="12" r="10" fill="#f79e1b" />
      <path d="M20 4a10 10 0 0 1 0 16 10 10 0 0 1 0-16z" fill="#ff5f00" />
    </svg>
  ),
  transferencia: (
    <>
      <svg viewBox="0 0 24 24" className={styles.icon} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 10h18L12 4 3 10z" />
        <path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18" />
      </svg>
      <span className={styles.text} aria-hidden="true">Transferencia</span>
    </>
  ),
  deposito: (
    <>
      <svg viewBox="0 0 24 24" className={styles.icon} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2.5" y="6" width="19" height="12" rx="2" />
        <circle cx="12" cy="12" r="2.6" />
        <path d="M6 9.5v5M18 9.5v5" />
      </svg>
      <span className={styles.text} aria-hidden="true">Depósito</span>
    </>
  ),
};

export function PaymentMethods({ className }: { className?: string }) {
  return (
    <div className={`${styles.wrap} ${className ?? ""}`}>
      <p className={styles.title}>Formas de pago</p>
      <ul className={styles.list}>
        {METHODS.map((method) => (
          <li key={method} className={styles.badge} title={LABELS[method]}>
            {BADGES[method]}
            <span className={styles.srOnly}>{LABELS[method]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
