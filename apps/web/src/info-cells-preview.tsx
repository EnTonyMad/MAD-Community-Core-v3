import React from "react";
import { createRoot } from "react-dom/client";
import { InfoCell, InfoGrid } from "./info-cell";
import "./style.css";

function Preview() {
  return <main className="info-preview">
    <header className="info-preview__header">
      <p className="info-preview__eyebrow">MAD Design Standard 1.1</p>
      <h1>Info Cell · Stat Cell</h1>
      <p>Локальная витрина компонентов · не экран продукта · все показатели ниже синтетические.</p>
    </header>
    <section className="info-preview__section" aria-labelledby="synthetic-stats">
      <h2 id="synthetic-stats">Синтетический пример статистики</h2>
      <p>Не реализовано в Connected Build и не получено через API.</p>
      <InfoGrid columns={5} className="preview-info-grid">
        <InfoCell label="K / D / A" value="18 / 12 / 4" numeric unknownLabel="Нет данных" />
        <InfoCell label="ADR" value="82.4" numeric unknownLabel="Нет данных" />
        <InfoCell label="HS%" value="41.7%" numeric unknownLabel="Нет данных" />
        <InfoCell label="WIN%" value="62%" numeric unknownLabel="Нет данных" />
        <InfoCell label="Рейтинг" value="1.14" numeric unknownLabel="Нет данных" />
      </InfoGrid>
    </section>
    <section className="info-preview__section" aria-labelledby="edge-values">
      <h2 id="edge-values">Ноль и неизвестное</h2>
      <p>Ноль остаётся видимым числовым значением; тире означает неизвестное.</p>
      <InfoGrid columns={2} className="preview-info-grid preview-info-grid--small">
        <InfoCell label="Раунды (синтетический пример)" value="0" numeric unknownLabel="Нет данных" />
        <InfoCell label="Исход" value="—" unknown unknownLabel="Нет данных" />
      </InfoGrid>
    </section>
    <section className="info-preview__section" aria-labelledby="if02-record-fields">
      <h2 id="if02-record-fields">IF-02 · поля записи или достижения</h2>
      <p>Только синтетическая витрина структуры: правило рекорда, порог и расчёт не определены; данные не поступают из API.</p>
      <InfoGrid columns={2} className="preview-info-grid preview-info-grid--small">
        <InfoCell label="Название · synthetic" value="Синтетическая запись" unknownLabel="Нет данных" />
        <InfoCell label="Участник · synthetic" value="Игрок A" unknownLabel="Нет данных" />
        <InfoCell label="Показатель · synthetic" value="18" numeric unknownLabel="Нет данных" />
        <InfoCell label="Основание" value="Подтверждено в fixture" status="positive" unknownLabel="Нет данных" />
      </InfoGrid>
    </section>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Preview />);
