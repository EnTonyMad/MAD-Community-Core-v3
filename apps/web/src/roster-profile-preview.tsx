import React, { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ParticipantProfile, ParticipantRoster, type PreviewMember } from "./roster-profile";
import "./style.css";

const members: readonly PreviewMember[] = [
  { displayName: "Синтетический участник A", role: "Пример записи ростера", statisticsByPeriod: {
    all: { matches: 12, wdl: "7 / 2 / 3", kda: "84 / 61 / 30", adr: "76.4", hs: "42.9%", winRate: "58.3%" },
    "current-month": { matches: 2, wdl: "1 / 1 / 0", kda: "13 / 9 / 7", adr: "71.2", hs: "38.5%", winRate: "50.0%" },
    "current-year": { matches: 10, wdl: "6 / 1 / 3", kda: "71 / 52 / 23", adr: "77.4", hs: "43.7%", winRate: "60.0%" },
  }, history: [{ period: "current-month", result: "Победа · синтетика", map: "Synthetic Map A" }, { period: "current-month", result: "Ничья · синтетика", map: "—" }, { period: "current-year", result: "Поражение · синтетика", map: "Synthetic Map B" }] },
  { displayName: "Синтетический участник B", role: "Пример записи ростера", statisticsByPeriod: { all: { matches: 0, wdl: "0 / 0 / 0", kda: "0 / 0 / 0", adr: "—", hs: "—", winRate: "—" }, "current-month": { matches: 0, wdl: "0 / 0 / 0", kda: "0 / 0 / 0", adr: "—", hs: "—", winRate: "—" }, "current-year": { matches: 0, wdl: "0 / 0 / 0", kda: "0 / 0 / 0", adr: "—", hs: "—", winRate: "—" } }, history: [] },
];

function Preview() {
  const [selected, setSelected] = useState<number | null>(null);
  const [period, setPeriod] = useState("all");
  const profileHeading = useRef<HTMLHeadingElement | null>(null);
  const pendingFocusIndex = useRef<number | null>(null);
  const returnToRoster = () => {
    pendingFocusIndex.current = selected;
    setSelected(null);
  };
  const openProfile = (index: number) => {
    setSelected(index);
    requestAnimationFrame(() => profileHeading.current?.focus());
  };
  useLayoutEffect(() => {
    const index = pendingFocusIndex.current;
    if (selected !== null || index === null) return;
    pendingFocusIndex.current = null;
    document.querySelector<HTMLButtonElement>(`[data-member-trigger="${index}"]`)?.focus();
  }, [selected]);

  return <main className="info-preview">
    <header className="info-preview__header">
      <p className="info-preview__eyebrow">MAD Design Standard 1.1 · компонентная витрина</p>
      <h1>Ростер и профиль</h1>
      <p>Изолированный интерактивный preview. Только синтетические записи; это не продуктовый экран и не API-интеграция.</p>
    </header>
    {selected === null && <section className="info-preview__section" aria-labelledby="preview-roster-heading">
      <h2 id="preview-roster-heading">Ростер · синтетические примеры</h2>
      <ParticipantRoster members={members} onSelect={openProfile} />
    </section>}
    {selected !== null && <section className="info-preview__section">
      <ParticipantProfile member={members[selected]!} onBack={returnToRoster} headingRef={profileHeading} period={period} onPeriodChange={setPeriod} />
    </section>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<Preview />);
