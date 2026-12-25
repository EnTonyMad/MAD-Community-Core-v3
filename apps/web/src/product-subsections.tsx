import React from 'react';
import { PRODUCT_SUBSECTIONS, type ProductNestedView, type ProductParent } from './navigation';

type Locale = 'ru' | 'uk' | 'en';

const copy = {
  ru: {
    navigation: { roster: 'Разделы ростера', history: 'Разделы хроники', assembly: 'Разделы MAD Assembly' },
    roster: 'Профили', history: 'Хроника', assembly: 'Обсуждения',
    junior: 'MAD Junior', wrapped: 'MAD Wrapped', media: 'Медиа', charter: 'Хартия MAD',
    unavailable: {
      junior: 'Данные MAD Junior недоступны в этой сборке.',
      media: 'Галерея недоступна в этой сборке.',
      charter: 'Действующий текст Хартии и история редакций недоступны в этой сборке.',
    },
  },
  uk: {
    navigation: { roster: 'Розділи ростеру', history: 'Розділи хроніки', assembly: 'Розділи MAD Assembly' },
    roster: 'Профілі', history: 'Хроніка', assembly: 'Обговорення',
    junior: 'MAD Junior', wrapped: 'MAD Wrapped', media: 'Медіа', charter: 'Хартія MAD',
    unavailable: {
      junior: 'Дані MAD Junior недоступні в цій збірці.',
      media: 'Галерея недоступна в цій збірці.',
      charter: 'Чинний текст Хартії та історія редакцій недоступні в цій збірці.',
    },
  },
  en: {
    navigation: { roster: 'Roster sections', history: 'Chronicle sections', assembly: 'MAD Assembly sections' },
    roster: 'Profiles', history: 'Chronicle', assembly: 'Discussions',
    junior: 'MAD Junior', wrapped: 'MAD Wrapped', media: 'Media', charter: 'MAD Charter',
    unavailable: {
      junior: 'MAD Junior data is unavailable in this build.',
      media: 'The gallery is unavailable in this build.',
      charter: 'The current Charter and its revision history are unavailable in this build.',
    },
  },
};

export function ProductSubnavigation({ parent, nestedView, locale }: {
  parent: ProductParent; nestedView: ProductNestedView | null; locale: Locale;
}) {
  const t = copy[locale];
  const { nestedViews } = PRODUCT_SUBSECTIONS[parent];
  return <div className="cs2-section">
    <nav className="section-tabs" aria-label={t.navigation[parent]}>
      <a href={`#${parent}`} className="section-tab" aria-current={!nestedView ? 'page' : undefined}>{t[parent]}</a>
      {nestedViews.map(child => <a key={child} href={`#${parent}/${child}`} className="section-tab" aria-current={nestedView === child ? 'page' : undefined}>{t[child]}</a>)}
    </nav>
  </div>;
}

export function ProductUnavailable({ view, locale }: { view: Exclude<ProductNestedView, 'wrapped'>; locale: Locale }) {
  const t = copy[locale];
  return <>
    <header className="page-heading"><h1 id="product-subsection-heading">{t[view]}</h1></header>
    <section className="matches-panel" aria-labelledby="product-subsection-heading">
      <div className="home-panel-body"><p role="status" className="home-muted">{t.unavailable[view]}</p></div>
    </section>
  </>;
}
