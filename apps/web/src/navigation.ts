export type AppSection = 'home' | 'roster' | 'matches' | 'analytics' | 'achievements' | 'history' | 'calendar' | 'assembly';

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
  switch (hash) {
    case '#roster': return 'roster';
    case '#matches': return 'matches';
    case '#analytics': return 'analytics';
    case '#achievements': return 'achievements';
    case '#history': return 'history';
    case '#calendar': return 'calendar';
    case '#assembly': return 'assembly';
    default: return 'home';
  }
}

export function isCs2Section(section: AppSection): boolean {
  return section === 'matches' || section === 'analytics';
}
