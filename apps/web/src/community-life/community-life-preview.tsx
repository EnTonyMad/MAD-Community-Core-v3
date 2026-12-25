import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Locale } from "./community-life-model.mjs";
import { CommunityLifePreview } from "./community-life";
import "../style.css";
import "./community-life.css";

const labels: Record<Locale, { title: string; intro: string; locale: string; language: Record<Locale, string> }> = {
  ru: { title: "Community Life · локальный preview", intro: "Изолированная синтетическая проверка. Создание календарных событий проходит через локальный авторизованный API.", locale: "Язык", language: { ru: "Русский", uk: "Українська", en: "English" } },
  uk: { title: "Community Life · локальний preview", intro: "Ізольована синтетична перевірка. Створення подій календаря проходить через локальний авторизований API.", locale: "Мова", language: { ru: "Русский", uk: "Українська", en: "English" } },
  en: { title: "Community Life · local preview", intro: "An isolated synthetic test. Calendar event creation uses the local authorized API.", locale: "Language", language: { ru: "Русский", uk: "Українська", en: "English" } },
};

function PreviewApp() {
  const [locale, setLocale] = useState<Locale>("ru");
  const t = labels[locale];
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  return <main className="content community-life-preview">
    <header className="page-heading community-life-preview__heading"><div><p className="eyebrow">MAD COMMUNITY · SYNTHETIC</p><h1>{t.title}</h1><p className="subtitle">{t.intro}</p></div>
      <div className="community-life-preview__locale" role="group" aria-label={t.locale}>{(["ru", "uk", "en"] as Locale[]).map(language => <button key={language} className={`locale-button ${locale === language ? "is-selected" : ""}`} type="button" aria-pressed={locale === language} aria-label={t.language[language]} onClick={() => setLocale(language)}>{language.toUpperCase()}</button>)}</div>
    </header>
    <CommunityLifePreview locale={locale} />
  </main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><PreviewApp /></React.StrictMode>);
