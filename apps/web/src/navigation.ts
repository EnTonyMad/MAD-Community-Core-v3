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
    case '#roster/junior':
    case '#roster': return 'roster';
    case '#matches': return 'matches';
    case '#analytics': return 'analytics';
    case '#achievements': return 'achievements';
    case '#history/media':
    case '#history': return 'history';
    case '#calendar': return 'calendar';
    case '#assembly/charter':
    case '#assembly': return 'assembly';
    default: return 'home';
  }
}

export function isCs2Section(section: AppSection): boolean {
  return section === 'matches' || section === 'analytics';
}

export const PRODUCT_SUBSECTIONS = {
  roster: { nestedView: 'junior' },
  history: { nestedView: 'media' },
  assembly: { nestedView: 'charter' },
} as const;

export type ProductParent = keyof typeof PRODUCT_SUBSECTIONS;
export type ProductNestedView = typeof PRODUCT_SUBSECTIONS[ProductParent]['nestedView'];

export function productNestedView(hash: string, parent: AppSection): ProductNestedView | null {
  if (!Object.hasOwn(PRODUCT_SUBSECTIONS, parent)) return null;
  const { nestedView } = PRODUCT_SUBSECTIONS[parent as ProductParent];
  return hash === `#${parent}/${nestedView}` ? nestedView : null;
}
