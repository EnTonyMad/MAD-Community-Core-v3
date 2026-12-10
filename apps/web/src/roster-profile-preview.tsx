import React, { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ParticipantProfile, ParticipantRoster, type PreviewMember } from "./roster-profile";
import "./style.css";

const members: readonly PreviewMember[] = [
  { displayName: "Синтетический участник A", role: "Пример записи ростера" },
  { displayName: "Синтетический участник B", role: "Пример записи ростера" },
];

function Preview() {
  const [selected, setSelected] = useState<number | null>(null);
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
      <ParticipantProfile member={members[selected]!} onBack={returnToRoster} headingRef={profileHeading} />
    </section>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<Preview />);
