import type { CSSProperties, ReactNode } from "react";

type InfoGridProps = {
  children: ReactNode;
  columns: number;
  className?: string;
};

type InfoCellProps = {
  label: string;
  value: ReactNode;
  numeric?: boolean;
  unknown?: boolean;
  unknownLabel: string;
  status?: "positive" | "partial" | "neutral";
  compact?: boolean;
};

export function InfoGrid({ children, columns, className = "" }: InfoGridProps) {
  return <dl className={`info-grid ${className}`} style={{ "--info-columns": columns } as CSSProperties}>
    {children}
  </dl>;
}

export function InfoCell({ label, value, numeric = false, unknown = false, unknownLabel, status = "neutral", compact = false }: InfoCellProps) {
  return <div className={`info-cell info-cell--${status}${compact ? " info-cell--compact" : ""}`}>
    <dt className="info-cell__label">{label}</dt>
    <dd className={`info-cell__value${numeric ? " info-cell__value--numeric" : ""}`}>
      {unknown ? <><span aria-hidden="true">—</span><span className="sr-only">{unknownLabel}</span></> : value}
    </dd>
  </div>;
}
