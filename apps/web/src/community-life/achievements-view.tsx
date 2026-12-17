import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Locale } from './community-life-model.mjs';
import type {
  AchievementCategoryDto,
  AchievementDatePrecisionDto,
  AchievementHolderOptionDto,
  CommunityAchievementDto,
} from '../../../../packages/contracts/src/community-achievements-http.ts';
import { isCommunityAchievementsListResponse } from '../../../../modules/community/src/community-achievements.ts';
import { ArchiveSummaryPanel } from '../archive-summary.tsx';
import { InfoCell, InfoGrid } from '../info-cell.tsx';
import './community-life.css';

const ACHIEVEMENTS_PATH = '/api/community-life/achievements';

const copy = {
  ru: {
    eyebrow: 'ДОСТИЖЕНИЯ И РЕКОРДЫ · F06',
    title: 'Реестр подтверждённых достижений MAD',
    subtitle: 'Официально подтверждённые рекорды, вехи и награды сообщества (IF-02). Неподтверждённые рекорды и вымышленные награды не публикуются.',
    refresh: 'Обновить',
    addButton: 'Зафиксировать достижение',
    closeForm: 'Скрыть форму',
    loading: 'Загружаем достижения…',
    restricted: 'Доступ ограничен',
    restrictedBody: 'Раздел достижений доступен только подтверждённым участникам сообщества.',
    unavailable: 'Реестр достижений временно недоступен',
    error: 'Не удалось загрузить реестр достижений',
    emptyTitle: 'Подтверждённых записей в реестре пока нет',
    emptyBody: 'Достижения и рекорды сообщества появятся здесь после фиксации подтверждённого основания руководством (MAD DAD или President). Вымышленные награды не создаются.',
    totalLabel: 'Всего записей',
    verifiedLabel: 'Подтверждено',
    filterCategory: 'Категория',
    allCategories: 'Все категории',
    categories: {
      record: 'Рекорд',
      milestone: 'Веха сообщества',
      community_award: 'Награда MAD',
    },
    holderLabel: 'Участник / обладатель',
    communityWide: 'Сообщество MAD',
    metricLabel: 'Показатель',
    dateLabel: 'Дата',
    evidenceLabel: 'Подтверждённое основание',
    noData: 'Нет данных',
    statusVerified: 'Подтверждено',
    statusArchived: 'В архиве',
    archiveAction: 'В архив',
    restoreAction: 'Вернуть',
    createHeading: 'Новая подтверждённая запись достижения (IF-02)',
    titleRu: 'Название (RU)',
    titleUk: 'Название (UA)',
    titleEn: 'Название (EN)',
    descRu: 'Описание (RU)',
    descUk: 'Описание (UA)',
    descEn: 'Описание (EN)',
    holderInput: 'Участник (необязательно)',
    metricInput: 'Подтверждённый показатель (необязательно)',
    evidenceInput: 'Подтверждённое основание (обязательно)',
    precisionLabel: 'Точность даты',
    precisionUnknown: 'Дата неизвестна',
    precisionDay: 'День (YYYY-MM-DD)',
    precisionMonth: 'Месяц (YYYY-MM)',
    precisionYear: 'Год (YYYY)',
    saveButton: 'Сохранить запись',
    saving: 'Сохраняем…',
    cancel: 'Отмена',
    savedOk: 'Подтверждённое достижение сохранено и записано в аудит.',
    updatedOk: 'Запись достижения обновлена.',
    validationErr: 'Проверьте обязательное основание, дату и заполнение RU/UA/EN.',
    genericErr: 'Не удалось выполнить операцию.',
    noFiltered: 'В выбранной категории записей пока нет.',
  },
  uk: {
    eyebrow: 'ДОСЯГНЕННЯ ТА РЕКОРДИ · F06',
    title: 'Реєстр підтверджених досягнень MAD',
    subtitle: 'Офіційно підтверджені рекорди, віхи та відзнаки спільноти (IF-02). Непідтверджені рекорди й вигадані нагороди не публікуються.',
    refresh: 'Оновити',
    addButton: 'Зафіксувати досягнення',
    closeForm: 'Сховати форму',
    loading: 'Завантажуємо досягнення…',
    restricted: 'Доступ обмежено',
    restrictedBody: 'Розділ досягнень доступний лише підтвердженим учасникам спільноти.',
    unavailable: 'Реєстр досягнень тимчасово недоступний',
    error: 'Не вдалося завантажити реєстр досягнень',
    emptyTitle: 'Підтверджених записів у реєстрі поки немає',
    emptyBody: 'Досягнення та рекорди спільноти з’являться тут після фіксації підтвердженої підстави керівництвом (MAD DAD або President). Вигадані нагороди не створюються.',
    totalLabel: 'Усього записів',
    verifiedLabel: 'Підтверджено',
    filterCategory: 'Категорія',
    allCategories: 'Усі категорії',
    categories: {
      record: 'Рекорд',
      milestone: 'Віха спільноти',
      community_award: 'Відзнака MAD',
    },
    holderLabel: 'Учасник / володар',
    communityWide: 'Спільнота MAD',
    metricLabel: 'Показник',
    dateLabel: 'Дата',
    evidenceLabel: 'Підтверджена підстава',
    noData: 'Немає даних',
    statusVerified: 'Підтверджено',
    statusArchived: 'В архіві',
    archiveAction: 'В архів',
    restoreAction: 'Повернути',
    createHeading: 'Новий підтверджений запис досягнення (IF-02)',
    titleRu: 'Назва (RU)',
    titleUk: 'Назва (UA)',
    titleEn: 'Назва (EN)',
    descRu: 'Опис (RU)',
    descUk: 'Опис (UA)',
    descEn: 'Опис (EN)',
    holderInput: 'Учасник (необов’язково)',
    metricInput: 'Підтверджений показник (необов’язково)',
    evidenceInput: 'Підтверджена підстава (обов’язково)',
    precisionLabel: 'Точність дати',
    precisionUnknown: 'Дата невідома',
    precisionDay: 'День (YYYY-MM-DD)',
    precisionMonth: 'Місяць (YYYY-MM)',
    precisionYear: 'Рік (YYYY)',
    saveButton: 'Зберегти запис',
    saving: 'Зберігаємо…',
    cancel: 'Скасувати',
    savedOk: 'Підтверджене досягнення збережено та записано в аудит.',
    updatedOk: 'Запис досягнення оновлено.',
    validationErr: 'Перевірте обов’язкову підставу, дату та заповнення RU/UA/EN.',
    genericErr: 'Не вдалося виконати операцію.',
    noFiltered: 'У вибраній категорії записів поки немає.',
  },
  en: {
    eyebrow: 'ACHIEVEMENTS & RECORDS · F06',
    title: 'Verified MAD Achievements Registry',
    subtitle: 'Officially verified records, milestones, and community awards (IF-02). Unverified records and fabricated awards are never published.',
    refresh: 'Refresh',
    addButton: 'Record achievement',
    closeForm: 'Hide form',
    loading: 'Loading achievements…',
    restricted: 'Access restricted',
    restrictedBody: 'Achievements are available only to confirmed community members.',
    unavailable: 'Achievements registry temporarily unavailable',
    error: 'Could not load achievements registry',
    emptyTitle: 'No verified registry entries yet',
    emptyBody: 'Community records and milestones will appear here once recorded with verified evidence by leadership (MAD DAD or President). No synthetic awards are generated.',
    totalLabel: 'Total records',
    verifiedLabel: 'Verified',
    filterCategory: 'Category',
    allCategories: 'All categories',
    categories: {
      record: 'Record',
      milestone: 'Milestone',
      community_award: 'Community Award',
    },
    holderLabel: 'Member / holder',
    communityWide: 'MAD Community',
    metricLabel: 'Metric',
    dateLabel: 'Date',
    evidenceLabel: 'Verified basis',
    noData: 'No data',
    statusVerified: 'Verified',
    statusArchived: 'Archived',
    archiveAction: 'Archive',
    restoreAction: 'Restore',
    createHeading: 'New verified achievement entry (IF-02)',
    titleRu: 'Title (RU)',
    titleUk: 'Title (UA)',
    titleEn: 'Title (EN)',
    descRu: 'Description (RU)',
    descUk: 'Description (UA)',
    descEn: 'Description (EN)',
    holderInput: 'Member (optional)',
    metricInput: 'Confirmed metric (optional)',
    evidenceInput: 'Confirmed basis / evidence (required)',
    precisionLabel: 'Date precision',
    precisionUnknown: 'Date unknown',
    precisionDay: 'Day (YYYY-MM-DD)',
    precisionMonth: 'Month (YYYY-MM)',
    precisionYear: 'Year (YYYY)',
    saveButton: 'Save record',
    saving: 'Saving…',
    cancel: 'Cancel',
    savedOk: 'Verified achievement saved and recorded in the audit log.',
    updatedOk: 'Achievement record updated.',
    validationErr: 'Check required basis, date format, and RU/UA/EN fields.',
    genericErr: 'Could not complete the operation.',
    noFiltered: 'No entries in this category yet.',
  },
} as const;

type LoadState =
  | { status: 'loading' }
  | {
      status: 'ready' | 'empty';
      items: readonly CommunityAchievementDto[];
      canManage: boolean;
      holders: readonly AchievementHolderOptionDto[];
    }
  | { status: 'restricted' }
  | { status: 'unavailable' }
  | { status: 'error' };

function createIdempotencyKey(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `ach-${Date.now()}-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

export function AchievementsView({ locale }: { locale: Locale }) {
  const t = copy[locale];
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [categoryFilter, setCategoryFilter] = useState<'all' | AchievementCategoryDto>('all');
  const [showCreate, setShowCreate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; message: string } | null>(null);

  const [category, setCategory] = useState<AchievementCategoryDto>('record');
  const [titleRu, setTitleRu] = useState('');
  const [titleUk, setTitleUk] = useState('');
  const [titleEn, setTitleEn] = useState('');
  const [descRu, setDescRu] = useState('');
  const [descUk, setDescUk] = useState('');
  const [descEn, setDescEn] = useState('');
  const [holderMemberRef, setHolderMemberRef] = useState('');
  const [metricValue, setMetricValue] = useState('');
  const [evidenceNote, setEvidenceNote] = useState('');
  const [datePrecision, setDatePrecision] = useState<AchievementDatePrecisionDto>('unknown');
  const [achievedDate, setAchievedDate] = useState('');
  const seqRef = useRef(0);

  useEffect(() => {
    const seq = ++seqRef.current;
    const controller = new AbortController();
    setState(curr => (curr.status === 'ready' || curr.status === 'empty' ? curr : { status: 'loading' }));
    void (async () => {
      try {
        const res = await fetch(ACHIEVEMENTS_PATH, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (controller.signal.aborted || seq !== seqRef.current) return;
        if (res.status === 401 || res.status === 403) { setState({ status: 'restricted' }); return; }
        if (res.status === 503) { setState({ status: 'unavailable' }); return; }
        if (!res.ok) { setState({ status: 'error' }); return; }
        const body: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted || seq !== seqRef.current) return;
        if (!isCommunityAchievementsListResponse(body)) { setState({ status: 'error' }); return; }
        setState({
          status: body.status,
          items: body.items,
          canManage: body.permissions.canManage,
          holders: body.holders ?? [],
        });
      } catch {
        if (!controller.signal.aborted && seq === seqRef.current) setState({ status: 'error' });
      }
    })();
    return () => controller.abort();
  }, [attempt]);

  const items = state.status === 'ready' || state.status === 'empty' ? state.items : [];
  const canManage = (state.status === 'ready' || state.status === 'empty') && state.canManage;
  const holders = state.status === 'ready' || state.status === 'empty' ? state.holders : [];

  const visibleItems = useMemo(() => {
    if (categoryFilter === 'all') return items;
    return items.filter(i => i.category === categoryFilter);
  }, [items, categoryFilter]);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !canManage) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(ACHIEVEMENTS_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Idempotency-Key': createIdempotencyKey(),
        },
        body: JSON.stringify({
          category,
          title: { ru: titleRu.trim(), uk: titleUk.trim(), en: titleEn.trim() },
          description: { ru: descRu.trim(), uk: descUk.trim(), en: descEn.trim() },
          holderMemberRef: holderMemberRef || null,
          metricValue: metricValue.trim() || null,
          evidenceNote: evidenceNote.trim(),
          datePrecision,
          achievedDate: datePrecision === 'unknown' ? null : achievedDate.trim(),
        }),
      });
      if (res.status === 400) {
        setFeedback({ kind: 'error', message: t.validationErr });
      } else if (res.status === 401 || res.status === 403) {
        setState({ status: 'restricted' });
      } else if (!res.ok) {
        setFeedback({ kind: 'error', message: t.genericErr });
      } else {
        setShowCreate(false);
        setTitleRu(''); setTitleUk(''); setTitleEn('');
        setDescRu(''); setDescUk(''); setDescEn('');
        setHolderMemberRef(''); setMetricValue(''); setEvidenceNote('');
        setDatePrecision('unknown'); setAchievedDate('');
        setFeedback({ kind: 'ok', message: t.savedOk });
        setAttempt(n => n + 1);
      }
    } catch {
      setFeedback({ kind: 'error', message: t.genericErr });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleArchive = async (item: CommunityAchievementDto) => {
    if (busy || !canManage) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`${ACHIEVEMENTS_PATH}/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          expectedRevision: item.revision,
          status: item.status === 'verified' ? 'archived' : 'verified',
        }),
      });
      if (!res.ok) {
        setFeedback({ kind: 'error', message: t.genericErr });
      } else {
        setFeedback({ kind: 'ok', message: t.updatedOk });
        setAttempt(n => n + 1);
      }
    } catch {
      setFeedback({ kind: 'error', message: t.genericErr });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cl-achievements-stack">
      <ArchiveSummaryPanel locale={locale} mode="records" />

      <section className="cl-page" aria-labelledby="achievements-registry-heading">
        <div className="cl-page-head">
          <div>
            <span className="cl-eyebrow">{t.eyebrow}</span>
            <h2 id="achievements-registry-heading">{t.title}</h2>
            <p className="cl-subtitle">{t.subtitle}</p>
          </div>
          <div className="cl-head-actions">
            {canManage && (
              <button type="button" className="button primary" onClick={() => setShowCreate(v => !v)}>
                {showCreate ? t.closeForm : t.addButton}
              </button>
            )}
            <button type="button" className="button quiet" onClick={() => setAttempt(n => n + 1)}>
              {t.refresh}
            </button>
          </div>
        </div>

        {feedback && (
          <div className={`cl-feedback ${feedback.kind === 'error' ? 'is-error' : 'is-ok'}`} role={feedback.kind === 'error' ? 'alert' : 'status'}>
            {feedback.message}
          </div>
        )}

        {state.status === 'loading' && <p className="cl-state" role="status">{t.loading}</p>}
        {state.status === 'restricted' && (
          <div className="cl-empty-card"><h3>{t.restricted}</h3><p>{t.restrictedBody}</p></div>
        )}
        {state.status === 'unavailable' && (
          <div className="cl-empty-card"><h3>{t.unavailable}</h3></div>
        )}
        {state.status === 'error' && (
          <div className="cl-empty-card" role="alert"><h3>{t.error}</h3></div>
        )}

        {(state.status === 'ready' || state.status === 'empty') && (
          <>
            <InfoGrid columns={2}>
              <InfoCell label={t.totalLabel} value={String(items.length)} numeric unknownLabel={t.noData} />
              <InfoCell label={t.verifiedLabel} value={String(items.filter(i => i.status === 'verified').length)} numeric unknownLabel={t.noData} />
            </InfoGrid>

            {canManage && showCreate && (
              <form className="cl-form-card" onSubmit={handleCreate}>
                <h3>{t.createHeading}</h3>
                <div className="cl-form-row">
                  <label className="cl-field">
                    <span>{t.filterCategory}</span>
                    <select value={category} onChange={e => setCategory(e.target.value as AchievementCategoryDto)}>
                      <option value="record">{t.categories.record}</option>
                      <option value="milestone">{t.categories.milestone}</option>
                      <option value="community_award">{t.categories.community_award}</option>
                    </select>
                  </label>
                  <label className="cl-field">
                    <span>{t.holderInput}</span>
                    <select value={holderMemberRef} onChange={e => setHolderMemberRef(e.target.value)}>
                      <option value="">{t.communityWide}</option>
                      {holders.map(h => (
                        <option key={h.memberRef} value={h.memberRef}>{h.nickname} ({h.role})</option>
                      ))}
                    </select>
                  </label>
                  <label className="cl-field">
                    <span>{t.metricInput}</span>
                    <input type="text" maxLength={80} value={metricValue} onChange={e => setMetricValue(e.target.value)} />
                  </label>
                </div>
                <div className="cl-form-grid-3">
                  <label className="cl-field"><span>{t.titleRu}</span><input type="text" required maxLength={120} value={titleRu} onChange={e => setTitleRu(e.target.value)} /></label>
                  <label className="cl-field"><span>{t.titleUk}</span><input type="text" required maxLength={120} value={titleUk} onChange={e => setTitleUk(e.target.value)} /></label>
                  <label className="cl-field"><span>{t.titleEn}</span><input type="text" required maxLength={120} value={titleEn} onChange={e => setTitleEn(e.target.value)} /></label>
                </div>
                <div className="cl-form-grid-3">
                  <label className="cl-field"><span>{t.descRu}</span><textarea rows={2} required maxLength={1000} value={descRu} onChange={e => setDescRu(e.target.value)} /></label>
                  <label className="cl-field"><span>{t.descUk}</span><textarea rows={2} required maxLength={1000} value={descUk} onChange={e => setDescUk(e.target.value)} /></label>
                  <label className="cl-field"><span>{t.descEn}</span><textarea rows={2} required maxLength={1000} value={descEn} onChange={e => setDescEn(e.target.value)} /></label>
                </div>
                <div className="cl-form-row">
                  <label className="cl-field">
                    <span>{t.precisionLabel}</span>
                    <select value={datePrecision} onChange={e => setDatePrecision(e.target.value as AchievementDatePrecisionDto)}>
                      <option value="unknown">{t.precisionUnknown}</option>
                      <option value="day">{t.precisionDay}</option>
                      <option value="month">{t.precisionMonth}</option>
                      <option value="year">{t.precisionYear}</option>
                    </select>
                  </label>
                  {datePrecision !== 'unknown' && (
                    <label className="cl-field">
                      <span>{t.dateLabel}</span>
                      <input type="text" required value={achievedDate} onChange={e => setAchievedDate(e.target.value)} />
                    </label>
                  )}
                  <label className="cl-field cl-field-grow">
                    <span>{t.evidenceInput}</span>
                    <input type="text" required maxLength={240} value={evidenceNote} onChange={e => setEvidenceNote(e.target.value)} />
                  </label>
                </div>
                <div className="cl-form-actions">
                  <button type="submit" className="button primary" disabled={busy}>{busy ? t.saving : t.saveButton}</button>
                  <button type="button" className="button quiet" onClick={() => setShowCreate(false)}>{t.cancel}</button>
                </div>
              </form>
            )}

            {items.length === 0 ? (
              <div className="cl-empty-card">
                <h3>{t.emptyTitle}</h3>
                <p>{t.emptyBody}</p>
              </div>
            ) : (
              <>
                <div className="cl-toolbar">
                  <label className="cl-field">
                    <span>{t.filterCategory}</span>
                    <select value={categoryFilter} onChange={e => setCategoryFilter(e.target.value as 'all' | AchievementCategoryDto)}>
                      <option value="all">{t.allCategories}</option>
                      <option value="record">{t.categories.record}</option>
                      <option value="milestone">{t.categories.milestone}</option>
                      <option value="community_award">{t.categories.community_award}</option>
                    </select>
                  </label>
                </div>

                {visibleItems.length === 0 ? (
                  <p className="cl-state">{t.noFiltered}</p>
                ) : (
                  <div className="cl-card-list">
                    {visibleItems.map(item => (
                      <article key={item.id} className={`cl-item-card ${item.status === 'archived' ? 'is-archived' : ''}`}>
                        <div className="cl-item-head">
                          <div>
                            <span className="cl-meta-line">
                              {t.categories[item.category]} · {item.status === 'verified' ? t.statusVerified : t.statusArchived} · #{item.revision}
                            </span>
                            <h3>{item.title[locale]}</h3>
                          </div>
                          {canManage && (
                            <button type="button" className="button quiet" disabled={busy} onClick={() => void handleToggleArchive(item)}>
                              {item.status === 'verified' ? t.archiveAction : t.restoreAction}
                            </button>
                          )}
                        </div>
                        <p className="cl-item-body">{item.description[locale]}</p>
                        <dl className="cl-inline-facts">
                          <div><dt>{t.holderLabel}</dt><dd>{item.holderNickname ?? t.communityWide}</dd></div>
                          <div><dt>{t.metricLabel}</dt><dd>{item.metricValue ?? `— · ${t.noData}`}</dd></div>
                          <div><dt>{t.dateLabel}</dt><dd>{item.achievedDate ?? `— · ${t.noData}`}</dd></div>
                          <div><dt>{t.evidenceLabel}</dt><dd>{item.evidenceNote}</dd></div>
                        </dl>
                      </article>
                    ))}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}
