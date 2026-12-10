import type { RefObject } from "react";
import { InfoCell, InfoGrid } from "./info-cell";

export type CompositionSide = { participantCount: number };

export function MatchComposition({ sides, labels }: { sides: readonly CompositionSide[]; labels: { composition: string; side: string; participants: string; noData: string } }) {
  return <InfoGrid columns={sides.length} className="composition-info-grid">
    {sides.map((side, index) => <InfoCell key={index} label={`${labels.composition} · ${labels.side} ${index + 1}`} value={<>{side.participantCount} {labels.participants}</>} numeric unknownLabel={labels.noData} />)}
  </InfoGrid>;
}

export type PreviewMember = { displayName: string; role: string };

export function ParticipantRoster({ members, onSelect }: { members: readonly PreviewMember[]; onSelect: (index: number) => void }) {
  return <div className="match-list" aria-label="Синтетический список участников">
    {members.map((member, index) => <article className="match-card" key={index}>
      <div className="match-main"><div><strong className="match-title">{member.displayName}</strong><p className="panel-note">{member.role}</p></div>
        <button className="button quiet" type="button" data-member-trigger={index} onClick={() => onSelect(index)}>Открыть профиль</button>
      </div>
    </article>)}
  </div>;
}

export function ParticipantProfile({ member, onBack, headingRef }: { member: PreviewMember; onBack: () => void; headingRef: RefObject<HTMLHeadingElement | null> }) {
  const noData = "Нет данных";
  return <section className="matches-panel" aria-labelledby="synthetic-member-profile">
    <div className="panel-head"><div><h2 ref={headingRef} id="synthetic-member-profile" tabIndex={-1}>{member.displayName}</h2><span className="panel-note">{member.role}</span></div></div>
    <div className="match-main"><p>Синтетическая карточка. Профильные данные не подключены.</p></div>
    <InfoGrid columns={4} className="preview-info-grid">
      <InfoCell label="K / D / A" value="—" unknown unknownLabel={noData} numeric />
      <InfoCell label="ADR" value="—" unknown unknownLabel={noData} numeric />
      <InfoCell label="HS%" value="—" unknown unknownLabel={noData} numeric />
      <InfoCell label="WIN%" value="—" unknown unknownLabel={noData} numeric />
    </InfoGrid>
    <div className="match-main"><button className="button quiet" type="button" onClick={onBack}>Вернуться к ростеру</button></div>
  </section>;
}
