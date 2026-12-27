export type AppSection = 'home' | 'roster' | 'matches' | 'analytics' | 'server' | 'chemistry' | 'achievements' | 'history' | 'calendar' | 'assembly';
export type AnalyticsPeriod = 'all' | 'current-month' | 'current-year' | 'custom';
export type AnalyticsPeriodState = Readonly<{ period: AnalyticsPeriod; from: string; to: string }>;
export const DEFAULT_ANALYTICS_PERIOD: AnalyticsPeriodState = Object.freeze({ period: 'all', from: '', to: '' });

function isValidDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function analyticsPeriodFromHash(hash: string): AnalyticsPeriodState {
  const [route, rawQuery] = hash.split('?', 2);
  if (route !== '#analytics' || rawQuery === undefined) return DEFAULT_ANALYTICS_PERIOD;
  const query = new URLSearchParams(rawQuery);
  if ([...query.keys()].some(key => !['period', 'from', 'to'].includes(key))) return DEFAULT_ANALYTICS_PERIOD;
  for (const key of ['period', 'from', 'to']) if (query.getAll(key).length > 1) return DEFAULT_ANALYTICS_PERIOD;
  const period = query.get('period');
  if (period === 'all' && query.size === 1) return DEFAULT_ANALYTICS_PERIOD;
  if ((period === 'current-month' || period === 'current-year') && query.size === 1) return { period, from: '', to: '' };
  if (period === 'custom' && query.size === 3) {
    const from = query.get('from') ?? '';
    const to = query.get('to') ?? '';
    if (isValidDay(from) && isValidDay(to) && from < to) return { period, from, to };
  }
  return DEFAULT_ANALYTICS_PERIOD;
}

export function analyticsPeriodHash(state: AnalyticsPeriodState): string {
  if (state.period === 'all') return '#analytics';
  if (state.period === 'current-month' || state.period === 'current-year') return `#analytics?period=${state.period}`;
  if (!isValidDay(state.from) || !isValidDay(state.to) || state.from >= state.to) return '#analytics';
  const query = new URLSearchParams({ period: 'custom', from: state.from, to: state.to });
  return `#analytics?${query.toString()}`;
}

export const PRIMARY_NAVIGATION = [
  ['home', 'home'],
  ['roster', 'roster'],
  ['cs2', 'cs2'],
  ['achievements', 'achievements'],
  ['history', 'chronicle'],
  ['calendar', 'calendar'],
  ['assembly', 'assembly'],
] as const;

export function sectionFromHash(hash: string): AppSection {
  switch (hash.split('?', 1)[0]) {
    case '#roster/junior':
    case '#roster': return 'roster';
    case '#matches': return 'matches';
    case '#analytics': return 'analytics';
    case '#server': return 'server';
    case '#chemistry': return 'chemistry';
    case '#achievements': return 'achievements';
    case '#history/media':
    case '#history/wrapped':
    case '#history': return 'history';
    case '#calendar': return 'calendar';
    case '#assembly/charter':
    case '#assembly': return 'assembly';
    default: return 'home';
  }
}

export function isCs2Section(section: AppSection): boolean {
  return section === 'matches' || section === 'analytics' || section === 'server' || section === 'chemistry';
}

export const PRODUCT_SUBSECTIONS = {
  roster: { nestedViews: ['junior'] },
  history: { nestedViews: ['wrapped', 'media'] },
  assembly: { nestedViews: ['charter'] },
} as const;

export type ProductParent = keyof typeof PRODUCT_SUBSECTIONS;
export type ProductNestedView = typeof PRODUCT_SUBSECTIONS[ProductParent]['nestedViews'][number];

export function productNestedView(hash: string, parent: AppSection): ProductNestedView | null {
  if (!Object.hasOwn(PRODUCT_SUBSECTIONS, parent)) return null;
  const route = hash.split('?', 1)[0];
  const { nestedViews } = PRODUCT_SUBSECTIONS[parent as ProductParent];
  return nestedViews.find(nestedView => route === `#${parent}/${nestedView}`) ?? null;
}

export type WrappedPeriod = 'current-month' | 'current-year' | 'previous-month' | 'previous-year';

export function wrappedPeriodFromHash(hash: string): WrappedPeriod {
  const [route, rawQuery] = hash.split('?', 2);
  if (route !== '#history/wrapped' || rawQuery === undefined) return 'current-month';
  const query = new URLSearchParams(rawQuery);
  if ([...query.keys()].some(key => key !== 'period') || query.getAll('period').length !== 1) return 'current-month';
  const value = query.get('period');
  return value === 'current-month' || value === 'current-year' || value === 'previous-month' || value === 'previous-year' ? value : 'current-month';
}

export function wrappedPeriodHash(period: WrappedPeriod): string {
  return `#history/wrapped?period=${period}`;
}

/** Resolve the completed Kyiv calendar period as a half-open date range. */
export function completedWrappedRange(period: 'previous-month' | 'previous-year', now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit' }).formatToParts(now);
  const year = Number(parts.find(part => part.type === 'year')?.value);
  const month = Number(parts.find(part => part.type === 'month')?.value);
  if (period === 'previous-year') return { from: `${year - 1}-01-01`, to: `${year}-01-01`, year: year - 1, month: null as number | null };
  const start = new Date(Date.UTC(year, month - 2, 1));
  const end = new Date(Date.UTC(year, month - 1, 1));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10), year: start.getUTCFullYear(), month: start.getUTCMonth() + 1 };
}
