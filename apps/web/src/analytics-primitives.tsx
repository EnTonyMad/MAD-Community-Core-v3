import React from 'react';
import { InfoCell, InfoGrid } from './info-cell';

/** Shared passive metric presentation for authorized analytics projections. */
export type AnalyticsMetricValue = {
  value: string;
  unknown: boolean;
  unknownLabel: string;
};

export type AnalyticsMetricRow = {
  label: string;
  leftLabel: string;
  left: AnalyticsMetricValue;
  rightLabel: string;
  right: AnalyticsMetricValue;
};

export function AnalyticsMetricGrid({ rows, className = '' }: { rows: readonly AnalyticsMetricRow[]; className?: string }) {
  return <InfoGrid columns={2} className={`analytics-metric-grid ${className}`.trim()}>
    {rows.flatMap(row => [
      <InfoCell key={`${row.label}-left`} label={`${row.label} · ${row.leftLabel}`} value={row.left.value} unknown={row.left.unknown} unknownLabel={row.left.unknownLabel} numeric />,
      <InfoCell key={`${row.label}-right`} label={`${row.label} · ${row.rightLabel}`} value={row.right.value} unknown={row.right.unknown} unknownLabel={row.right.unknownLabel} numeric />,
    ])}
  </InfoGrid>;
}
