import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Locale } from './community-life-model.mjs';
import type {
  ChronicleDatePrecisionDto,
  ChronicleEntryDto,
  ChronicleEntryStatusDto,
} from '../../../../packages/contracts/src/community-chronicle-http.ts';
import { isCommunityChronicleListResponse } from '../../../../modules/community/src/community-chronicle.ts';
import { InfoCell, InfoGrid } from '../info-cell.tsx';
import './community-life.css';

const CHRONICLE_PATH = '/api/community-life/chronicle';

const copy = {
  ru: {
    eyebrow: 'ХРОНИКА · F07',
    title: 'Хроника MAD',
    subtitle: 'Подтверждённые исторические события сообщества MAD Core.',
    refresh: 'Обновить',
    loading: 'Загружаем хронику…',
    restricted: 'Доступ ограничен',
    restrictedBody: 'Хроника MAD доступна только подтверждённым участникам сообщества.',
    unavailable: 'Хроника временно недоступна',
    unavailableBody: 'Не удалось получить подтверждённый ответ от сервера. Повторите попытку позже.',
    error: 'Не удалось загрузить хронику',
    emptyTitle: 'Подтверждённых записей хроники пока нет',
    emptyBody: 'Официальные исторические вехи сообщества появятся здесь после внесения уполномоченным руководством (MAD DAD, President или Site Administrator). Синтетические события не подставляются.',
    yearFilter: 'Год',
    allYears: 'Все годы',
    searchLabel: 'Поиск по хронике',
    searchPlaceholder: 'Событие, веха или источник',
    noMatches: 'По выбранному фильтру записей хроники не найдено.',
    selectedOutsideFilter: 'Выбранное событие открыто с Главной и не входит в текущий фильтр; оно показано отдельно.',
    selectedUnavailable: 'Выбранное событие больше недоступно. Открыта актуальная Хроника.',
    totalLabel: 'Записей',
    publishedLabel: 'Опубликовано',
    archivedLabel: 'В архиве',
    precisionLabel: 'Точность даты',
    precisionDay: 'День',
    precisionMonth: 'Месяц',
    precisionYear: 'Год',
    sourceLabel: 'Основание / источник',
    noData: 'Нет данных',
    revisionLabel: 'Ревизия',
    statusPublished: 'Опубликована',
    statusArchived: 'В архиве',
    addButton: 'Добавить запись',
    closeForm: 'Скрыть форму',
    createHeading: 'Новая запись хроники',
    editHeading: 'Редактирование записи хроники',
    dateLabel: 'Дата события',
    dateHintDay: 'Формат YYYY-MM-DD',
    dateHintMonth: 'Формат YYYY-MM',
    dateHintYear: 'Формат YYYY',
    titleRu: 'Заголовок (RU)',
    titleUk: 'Заголовок (UA)',
    titleEn: 'Заголовок (EN)',
    summaryRu: 'Описание (RU)',
    summaryUk: 'Описание (UA)',
    summaryEn: 'Описание (EN)',
    sourceInput: 'Основание / ссылка на протокол (необязательно)',
    reasonInput: 'Причина правки для журнала аудита (необязательно)',
    saveCreate: 'Сохранить запись',
    saveEdit: 'Сохранить изменения',
    saving: 'Сохраняем…',
    editAction: 'Редактировать',
    archiveAction: 'В архив',
    restoreAction: 'Вернуть в хронику',
    createdNotice: 'Запись хроники сохранена и зафиксирована в журнале аудита.',
    updatedNotice: 'Изменения хроники сохранены с новой ревизией.',
    conflictError: 'Запись изменилась параллельно. Проверьте текущую версию перед продолжением.',
    currentVersion: 'Текущая версия на сервере', conflictLoading: 'Получаем актуальную версию…',
    conflictMissing: 'Запись больше недоступна в текущей хронике. Продолжение невозможно.',
    continueEdit: 'Продолжить с текущей ревизией', confirmStatus: 'Применить действие к текущей версии',
    statusAlreadyCurrent: 'Этот статус уже установлен. Повторное изменение не отправлялось.', statusLabel: 'Текущий статус',
    validationError: 'Проверьте дату, точность и тексты на RU, UA и EN.',
    actionError: 'Не удалось выполнить операцию.',
    cancel: 'Отмена',
  },
  uk: {
    eyebrow: 'ХРОНІКА · F07',
    title: 'Хроніка MAD',
    subtitle: 'Підтверджені історичні події спільноти MAD Core.',
    refresh: 'Оновити',
    loading: 'Завантажуємо хроніку…',
    restricted: 'Доступ обмежено',
    restrictedBody: 'Хроніка MAD доступна лише підтвердженим учасникам спільноти.',
    unavailable: 'Хроніка тимчасово недоступна',
    unavailableBody: 'Не вдалося отримати підтверджену відповідь від сервера. Спробуйте пізніше.',
    error: 'Не вдалося завантажити хроніку',
    emptyTitle: 'Підтверджених записів хроніки поки немає',
    emptyBody: 'Офіційні історичні віхи спільноти з’являться тут після внесення уповноваженим керівництвом (MAD DAD, President або Site Administrator). Синтетичні події не підставляються.',
    yearFilter: 'Рік',
    allYears: 'Усі роки',
    searchLabel: 'Пошук у хроніці',
    searchPlaceholder: 'Подія, віха або джерело',
    noMatches: 'За вибраним фільтром записів хроніки не знайдено.',
    selectedOutsideFilter: 'Вибрану подію відкрито з Головної; вона не входить до поточного фільтра й показана окремо.',
    selectedUnavailable: 'Вибрана подія більше недоступна. Відкрито актуальну Хроніку.',
    totalLabel: 'Записів',
    publishedLabel: 'Опубліковано',
    archivedLabel: 'В архіві',
    precisionLabel: 'Точність дати',
    precisionDay: 'День',
    precisionMonth: 'Місяць',
    precisionYear: 'Рік',
    sourceLabel: 'Підстава / джерело',
    noData: 'Немає даних',
    revisionLabel: 'Ревізія',
    statusPublished: 'Опубліковано',
    statusArchived: 'В архіві',
    addButton: 'Додати запис',
    closeForm: 'Сховати форму',
    createHeading: 'Новий запис хроніки',
    editHeading: 'Редагування запису хроніки',
    dateLabel: 'Дата події',
    dateHintDay: 'Формат YYYY-MM-DD',
    dateHintMonth: 'Формат YYYY-MM',
    dateHintYear: 'Формат YYYY',
    titleRu: 'Заголовок (RU)',
    titleUk: 'Заголовок (UA)',
    titleEn: 'Заголовок (EN)',
    summaryRu: 'Опис (RU)',
    summaryUk: 'Опис (UA)',
    summaryEn: 'Опис (EN)',
    sourceInput: 'Підстава / посилання на протокол (необов’язково)',
    reasonInput: 'Причина правки для журналу аудиту (необов’язково)',
    saveCreate: 'Зберегти запис',
    saveEdit: 'Зберегти зміни',
    saving: 'Зберігаємо…',
    editAction: 'Редагувати',
    archiveAction: 'В архів',
    restoreAction: 'Повернути в хроніку',
    createdNotice: 'Запис хроніки збережено та зафіксовано в журналі аудиту.',
    updatedNotice: 'Зміни хроніки збережено з новою ревізією.',
    conflictError: 'Запис змінився паралельно. Перевірте поточну версію перед продовженням.',
    currentVersion: 'Поточна версія на сервері', conflictLoading: 'Отримуємо актуальну версію…',
    conflictMissing: 'Запис більше недоступний у поточній хроніці. Продовження неможливе.',
    continueEdit: 'Продовжити з поточною ревізією', confirmStatus: 'Застосувати дію до поточної версії',
    statusAlreadyCurrent: 'Цей статус уже встановлено. Повторну зміну не надсилали.', statusLabel: 'Поточний статус',
    validationError: 'Перевірте дату, точність і тексти RU, UA та EN.',
    actionError: 'Не вдалося виконати операцію.',
    cancel: 'Скасувати',
  },
  en: {
    eyebrow: 'CHRONICLE · F07',
    title: 'MAD Chronicle',
    subtitle: 'Confirmed historical milestones of the MAD Core community.',
    refresh: 'Refresh',
    loading: 'Loading chronicle…',
    restricted: 'Access restricted',
    restrictedBody: 'The MAD Chronicle is available only to confirmed community members.',
    unavailable: 'Chronicle temporarily unavailable',
    unavailableBody: 'Could not receive a confirmed response from the server. Try again later.',
    error: 'Could not load chronicle',
    emptyTitle: 'No confirmed chronicle entries yet',
    emptyBody: 'Official community milestones will appear here once recorded by authorized leadership (MAD DAD, President, or Site Administrator). Synthetic events are never substituted.',
    yearFilter: 'Year',
    allYears: 'All years',
    searchLabel: 'Search chronicle',
    searchPlaceholder: 'Event, milestone, or source',
    noMatches: 'No chronicle entries match the selected filter.',
    selectedOutsideFilter: 'The event opened from Home is outside the current filter and is shown separately.',
    selectedUnavailable: 'The selected event is no longer available. The current Chronicle is open.',
    totalLabel: 'Entries',
    publishedLabel: 'Published',
    archivedLabel: 'Archived',
    precisionLabel: 'Date precision',
    precisionDay: 'Day',
    precisionMonth: 'Month',
    precisionYear: 'Year',
    sourceLabel: 'Basis / source',
    noData: 'No data',
    revisionLabel: 'Revision',
    statusPublished: 'Published',
    statusArchived: 'Archived',
    addButton: 'Add entry',
    closeForm: 'Hide form',
    createHeading: 'New chronicle entry',
    editHeading: 'Edit chronicle entry',
    dateLabel: 'Event date',
    dateHintDay: 'Format YYYY-MM-DD',
    dateHintMonth: 'Format YYYY-MM',
    dateHintYear: 'Format YYYY',
    titleRu: 'Title (RU)',
    titleUk: 'Title (UA)',
    titleEn: 'Title (EN)',
    summaryRu: 'Description (RU)',
    summaryUk: 'Description (UA)',
    summaryEn: 'Description (EN)',
    sourceInput: 'Basis / protocol reference (optional)',
    reasonInput: 'Edit reason for audit log (optional)',
    saveCreate: 'Save entry',
    saveEdit: 'Save changes',
    saving: 'Saving…',
    editAction: 'Edit',
    archiveAction: 'Archive',
    restoreAction: 'Restore',
    createdNotice: 'Chronicle entry saved and recorded in the audit log.',
    updatedNotice: 'Chronicle changes saved with a new revision.',
    conflictError: 'This entry changed concurrently. Review the current version before continuing.',
    currentVersion: 'Current server version', conflictLoading: 'Loading the latest version…',
    conflictMissing: 'This entry is no longer available in the current Chronicle. It cannot be continued.',
    continueEdit: 'Continue with current revision', confirmStatus: 'Apply this action to the current version',
    statusAlreadyCurrent: 'This status is already current. No repeat update was sent.', statusLabel: 'Current status',
    validationError: 'Check date, precision, and RU/UA/EN fields.',
    actionError: 'Could not complete the operation.',
    cancel: 'Cancel',
  },
} as const;

type LoadState =
  | { status: 'loading' }
  | { status: 'ready' | 'empty'; items: readonly ChronicleEntryDto[]; canEdit: boolean }
  | { status: 'restricted' }
  | { status: 'unavailable' }
  | { status: 'error' };

type FormDraft = {
  eventDate: string;
  datePrecision: ChronicleDatePrecisionDto;
  titleRu: string;
  titleUk: string;
  titleEn: string;
  summaryRu: string;
  summaryUk: string;
  summaryEn: string;
  sourceNote: string;
  reason: string;
};

type ChronicleConflict = {
  entryId: string;
  action: 'edit' | 'status' | 'missing';
  targetStatus?: ChronicleEntryStatusDto;
  refreshed: boolean;
};

const EMPTY_DRAFT: FormDraft = {
  eventDate: '',
  datePrecision: 'day',
  titleRu: '',
  titleUk: '',
  titleEn: '',
  summaryRu: '',
  summaryUk: '',
  summaryEn: '',
  sourceNote: '',
  reason: '',
};

function createIdempotencyKey(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `chronicle-${Date.now()}-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

export function ChronicleView({
  locale,
  homeTargetEntryId,
  onClearHomeTarget,
  yearFilter,
  onYearFilterChange,
  search,
  onSearchChange,
}: {
  locale: Locale;
  homeTargetEntryId: string | null;
  onClearHomeTarget: () => void;
  yearFilter: string;
  onYearFilterChange: (value: string) => void;
  search: string;
  onSearchChange: (value: string) => void;
}) {
  const t = copy[locale];
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<ChronicleEntryDto | null>(null);
  const [draft, setDraft] = useState<FormDraft>(EMPTY_DRAFT);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; message: string } | null>(null);
  const seqRef = useRef(0);
  const accessEpochRef = useRef(0);
  const canEditRef = useRef(false);
  const [conflict, setConflict] = useState<ChronicleConflict | null>(null);
  const homeTargetHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const focusedHomeTargetRef = useRef<string | null>(null);

  const clearEditorDraft = React.useCallback(() => {
    accessEpochRef.current++;
    seqRef.current++;
    canEditRef.current = false;
    setShowCreate(false);
    setEditing(null);
    setDraft(EMPTY_DRAFT);
    setConflict(null);
    setFeedback(null);
    setSubmitting(false);
  }, []);

  const clearProtectedContext = React.useCallback((status: 'restricted' | 'unavailable' | 'error' | 'loading', refresh: boolean) => {
    accessEpochRef.current++;
    seqRef.current++;
    canEditRef.current = false;
    setState({ status });
    setShowCreate(false);
    setEditing(null);
    setDraft(EMPTY_DRAFT);
    setConflict(null);
    setFeedback(null);
    setSubmitting(false);
    onClearHomeTarget();
    if (refresh) setAttempt(value => value + 1);
  }, [onClearHomeTarget]);

  useEffect(() => {
    if (document.querySelector('.public-preview-banner') !== null) {
      clearProtectedContext('restricted', false);
      return;
    }
    const seq = ++seqRef.current;
    const controller = new AbortController();
    setState(current => (current.status === 'ready' || current.status === 'empty' ? current : { status: 'loading' }));

    void (async () => {
      try {
        const response = await fetch(CHRONICLE_PATH, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (controller.signal.aborted || seq !== seqRef.current) return;
        if (response.status === 401 || response.status === 403) {
          clearProtectedContext('restricted', false);
          return;
        }
        if (response.status === 503) {
          clearProtectedContext('unavailable', false);
          return;
        }
        if (!response.ok) {
          clearProtectedContext('error', false);
          return;
        }
        const body: unknown = await response.json().catch(() => null);
        if (controller.signal.aborted || seq !== seqRef.current) return;
        if (!isCommunityChronicleListResponse(body)) {
          clearProtectedContext('error', false);
          return;
        }
        if (canEditRef.current && !body.permissions.canEdit) clearEditorDraft();
        canEditRef.current = body.permissions.canEdit;
        setConflict(current => current ? { ...current, refreshed: true } : current);
        setState({
          status: body.status,
          items: body.items,
          canEdit: body.permissions.canEdit,
        });
      } catch {
        if (!controller.signal.aborted && seq === seqRef.current) {
          clearProtectedContext('error', false);
        }
      }
    })();

    return () => controller.abort();
  }, [attempt, clearEditorDraft, clearProtectedContext]);

  useEffect(() => {
    let active = document.visibilityState === 'visible';
    let queued = false;
    let timer: number | undefined;
    const revalidate = () => {
      const nowVisible = document.visibilityState === 'visible';
      if (!nowVisible) { active = false; return; }
      if (active) return;
      active = true;
      if (queued) return;
      queued = true;
      timer = window.setTimeout(() => { queued = false; if (active) setAttempt(value => value + 1); }, 0);
    };
    const onBlur = () => { active = false; };
    const onFocus = () => revalidate();
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', revalidate);
    return () => { if (timer !== undefined) window.clearTimeout(timer); window.removeEventListener('blur', onBlur); window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', revalidate); };
  }, []);

  const items = state.status === 'ready' || state.status === 'empty' ? state.items : [];
  const canEdit = (state.status === 'ready' || state.status === 'empty') && state.canEdit;
  const currentConflictEntry = conflict?.refreshed ? items.find(item => item.id === conflict.entryId) ?? null : null;

  const years = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) set.add(item.eventDate.slice(0, 4));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [items]);

  const visibleItems = useMemo(() => {
    const q = search.trim().toLocaleLowerCase(locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-GB');
    return items.filter(item => {
      if (yearFilter !== 'all' && !item.eventDate.startsWith(yearFilter)) return false;
      if (!q) return true;
      return item.title[locale].toLocaleLowerCase().includes(q)
        || item.summary[locale].toLocaleLowerCase().includes(q)
        || (item.sourceNote ?? '').toLocaleLowerCase().includes(q)
        || item.eventDate.includes(q);
    });
  }, [items, yearFilter, search, locale]);

  const selectedHomeEntry = homeTargetEntryId
    ? items.find(item => item.id === homeTargetEntryId && item.status === 'published') ?? null
    : null;
  const homeTargetMissing = Boolean(homeTargetEntryId && (state.status === 'ready' || state.status === 'empty') && !selectedHomeEntry);
  const selectedHomeOutsideFilter = Boolean(selectedHomeEntry && !visibleItems.some(item => item.id === selectedHomeEntry.id));
  const displayItems = selectedHomeEntry && selectedHomeOutsideFilter
    ? [selectedHomeEntry, ...visibleItems]
    : visibleItems;

  useEffect(() => {
    if (!selectedHomeEntry || focusedHomeTargetRef.current === selectedHomeEntry.id) return;
    const frame = window.requestAnimationFrame(() => {
      homeTargetHeadingRef.current?.scrollIntoView({ block: 'center' });
      homeTargetHeadingRef.current?.focus({ preventScroll: true });
      focusedHomeTargetRef.current = selectedHomeEntry.id;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selectedHomeEntry?.id]);

  const publishedCount = items.filter(i => i.status === 'published').length;
  const archivedCount = items.filter(i => i.status === 'archived').length;

  const openCreateForm = () => {
    setEditing(null);
    setDraft(EMPTY_DRAFT);
    setConflict(null);
    setFeedback(null);
    setShowCreate(open => !open);
  };

  const openEditForm = (entry: ChronicleEntryDto) => {
    setShowCreate(false);
    setConflict(null);
    setFeedback(null);
    setEditing(entry);
    setDraft({
      eventDate: entry.eventDate,
      datePrecision: entry.datePrecision,
      titleRu: entry.title.ru,
      titleUk: entry.title.uk,
      titleEn: entry.title.en,
      summaryRu: entry.summary.ru,
      summaryUk: entry.summary.uk,
      summaryEn: entry.summary.en,
      sourceNote: entry.sourceNote ?? '',
      reason: '',
    });
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting || !canEdit || conflict?.action === 'edit' || conflict?.action === 'missing') return;
    const requestAccessEpoch = accessEpochRef.current;
    setSubmitting(true);
    setFeedback(null);
    try {
      const payload = {
        eventDate: draft.eventDate.trim(),
        datePrecision: draft.datePrecision,
        title: { ru: draft.titleRu.trim(), uk: draft.titleUk.trim(), en: draft.titleEn.trim() },
        summary: { ru: draft.summaryRu.trim(), uk: draft.summaryUk.trim(), en: draft.summaryEn.trim() },
        sourceNote: draft.sourceNote.trim() || null,
      };
      const response = editing
        ? await fetch(`${CHRONICLE_PATH}/${encodeURIComponent(editing.id)}`, {
            method: 'PATCH',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              expectedRevision: editing.revision,
              ...payload,
              ...(draft.reason.trim() ? { reason: draft.reason.trim() } : {}),
            }),
          })
        : await fetch(CHRONICLE_PATH, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              'Idempotency-Key': createIdempotencyKey(),
            },
            body: JSON.stringify(payload),
          });
      if (requestAccessEpoch !== accessEpochRef.current) return;
      if (response.status === 409 && editing) {
        setConflict({ entryId: editing.id, action: 'edit', refreshed: false });
        setFeedback({ kind: 'error', message: t.conflictError });
        setAttempt(n => n + 1);
      } else if (response.status === 409) {
        setFeedback({ kind: 'error', message: t.actionError });
      } else if (response.status === 404 && editing) {
        setConflict({ entryId: editing.id, action: 'missing', refreshed: false });
        setFeedback({ kind: 'error', message: t.conflictError });
        setAttempt(n => n + 1);
      } else if (response.status === 400) {
        setFeedback({ kind: 'error', message: t.validationError });
      } else if (response.status === 401 || response.status === 403) {
        clearProtectedContext('loading', true);
      } else if (!response.ok) {
        setFeedback({ kind: 'error', message: t.actionError });
      } else {
        setShowCreate(false);
        setEditing(null);
        setDraft(EMPTY_DRAFT);
        setConflict(null);
        setFeedback({ kind: 'ok', message: editing ? t.updatedNotice : t.createdNotice });
        setAttempt(n => n + 1);
      }
    } catch {
      if (requestAccessEpoch === accessEpochRef.current) setFeedback({ kind: 'error', message: t.actionError });
    } finally {
      if (requestAccessEpoch === accessEpochRef.current) setSubmitting(false);
    }
  };

  const handleToggleArchive = async (entry: ChronicleEntryDto, targetStatus?: ChronicleEntryStatusDto) => {
    if (submitting || !canEdit) return;
    const requestAccessEpoch = accessEpochRef.current;
    setSubmitting(true);
    setFeedback(null);
    try {
      const nextStatus = targetStatus ?? (entry.status === 'published' ? 'archived' : 'published');
      const response = await fetch(`${CHRONICLE_PATH}/${encodeURIComponent(entry.id)}`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          expectedRevision: entry.revision,
          status: nextStatus,
        }),
      });
      if (requestAccessEpoch !== accessEpochRef.current) return;
      if (response.status === 409) {
        setConflict({ entryId: entry.id, action: 'status', targetStatus: nextStatus, refreshed: false });
        setFeedback({ kind: 'error', message: t.conflictError });
        setAttempt(n => n + 1);
      } else if (response.status === 404) {
        setConflict({ entryId: entry.id, action: 'missing', targetStatus: nextStatus, refreshed: false });
        setFeedback({ kind: 'error', message: t.conflictError });
        setAttempt(n => n + 1);
      } else if (response.status === 401 || response.status === 403) {
        clearProtectedContext('loading', true);
      } else if (!response.ok) {
        setFeedback({ kind: 'error', message: t.actionError });
      } else {
        setConflict(null);
        setFeedback({ kind: 'ok', message: t.updatedNotice });
        setAttempt(n => n + 1);
      }
    } catch {
      if (requestAccessEpoch === accessEpochRef.current) setFeedback({ kind: 'error', message: t.actionError });
    } finally {
      if (requestAccessEpoch === accessEpochRef.current) setSubmitting(false);
    }
  };

  const precisionLabel = (precision: ChronicleDatePrecisionDto) =>
    precision === 'day' ? t.precisionDay : precision === 'month' ? t.precisionMonth : t.precisionYear;

  const dateHint = draft.datePrecision === 'day' ? t.dateHintDay : draft.datePrecision === 'month' ? t.dateHintMonth : t.dateHintYear;

  return (
    <section className="cl-page" aria-labelledby="chronicle-heading">
      <div className="cl-page-head">
        <div>
          <span className="cl-eyebrow">{t.eyebrow}</span>
          <h1 id="chronicle-heading">{t.title}</h1>
          <p className="cl-subtitle">{t.subtitle}</p>
        </div>
        <div className="cl-head-actions">
          {canEdit && (
            <button type="button" className="button primary" onClick={openCreateForm}>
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

      {conflict && (
        <section className="cl-empty-card" aria-labelledby="chronicle-conflict-heading" role="status">
          <h2 id="chronicle-conflict-heading">{t.currentVersion}</h2>
          {!conflict.refreshed ? <p>{t.conflictLoading}</p> : !currentConflictEntry ? <p>{t.conflictMissing}</p> : <>
            <p><strong>{currentConflictEntry.eventDate}</strong> · {precisionLabel(currentConflictEntry.datePrecision)} · {t.revisionLabel} #{currentConflictEntry.revision}</p>
            <p>{t.statusLabel}: {currentConflictEntry.status === 'published' ? t.statusPublished : t.statusArchived}</p>
            <p><strong>RU:</strong> {currentConflictEntry.title.ru} — {currentConflictEntry.summary.ru}</p>
            <p><strong>UA:</strong> {currentConflictEntry.title.uk} — {currentConflictEntry.summary.uk}</p>
            <p><strong>EN:</strong> {currentConflictEntry.title.en} — {currentConflictEntry.summary.en}</p>
            {currentConflictEntry.sourceNote && <p>{t.sourceLabel}: {currentConflictEntry.sourceNote}</p>}
            {conflict.action === 'edit' && editing?.id === currentConflictEntry.id && (
              <button type="button" className="button quiet" disabled={submitting} onClick={() => {
                setEditing(currentConflictEntry);
                setConflict(null);
                setFeedback(null);
              }}>{t.continueEdit}</button>
            )}
            {conflict.action === 'status' && conflict.targetStatus && (
              currentConflictEntry.status === conflict.targetStatus
                ? <p>{t.statusAlreadyCurrent}</p>
                : <button type="button" className="button quiet" disabled={submitting} onClick={() => void handleToggleArchive(currentConflictEntry, conflict.targetStatus)}>{t.confirmStatus}</button>
            )}
          </>}
        </section>
      )}

      {state.status === 'loading' && <p className="cl-state" role="status">{t.loading}</p>}

      {state.status === 'restricted' && (
        <div className="cl-empty-card">
          <h2>{t.restricted}</h2>
          <p>{t.restrictedBody}</p>
        </div>
      )}

      {state.status === 'unavailable' && (
        <div className="cl-empty-card">
          <h2>{t.unavailable}</h2>
          <p>{t.unavailableBody}</p>
        </div>
      )}

      {state.status === 'error' && (
        <div className="cl-empty-card" role="alert">
          <h2>{t.error}</h2>
        </div>
      )}

      {homeTargetMissing && <p className="cl-state" role="status">{t.selectedUnavailable}</p>}

      {(state.status === 'ready' || state.status === 'empty') && (
        <>
          <InfoGrid columns={canEdit ? 3 : 2}>
            <InfoCell label={t.totalLabel} value={String(items.length)} numeric unknownLabel={t.noData} />
            <InfoCell label={t.publishedLabel} value={String(publishedCount)} numeric unknownLabel={t.noData} />
            {canEdit && <InfoCell label={t.archivedLabel} value={String(archivedCount)} numeric unknownLabel={t.noData} />}
          </InfoGrid>

          {canEdit && (showCreate || editing) && (
            <form className="cl-form-card" onSubmit={handleSubmit}>
              <h2>{editing ? t.editHeading : t.createHeading}</h2>
              <div className="cl-form-row">
                <label className="cl-field">
                  <span>{t.precisionLabel}</span>
                  <select
                    value={draft.datePrecision}
                    onChange={e => setDraft(d => ({ ...d, datePrecision: e.target.value as ChronicleDatePrecisionDto }))}
                  >
                    <option value="day">{t.precisionDay}</option>
                    <option value="month">{t.precisionMonth}</option>
                    <option value="year">{t.precisionYear}</option>
                  </select>
                </label>
                <label className="cl-field">
                  <span>{t.dateLabel} ({dateHint})</span>
                  <input
                    type="text"
                    required
                    value={draft.eventDate}
                    placeholder={draft.datePrecision === 'day' ? '2026-12-17' : draft.datePrecision === 'month' ? '2026-12' : '2026'}
                    onChange={e => setDraft(d => ({ ...d, eventDate: e.target.value }))}
                  />
                </label>
              </div>
              <div className="cl-form-grid-3">
                <label className="cl-field">
                  <span>{t.titleRu}</span>
                  <input type="text" required maxLength={140} value={draft.titleRu} onChange={e => setDraft(d => ({ ...d, titleRu: e.target.value }))} />
                </label>
                <label className="cl-field">
                  <span>{t.titleUk}</span>
                  <input type="text" required maxLength={140} value={draft.titleUk} onChange={e => setDraft(d => ({ ...d, titleUk: e.target.value }))} />
                </label>
                <label className="cl-field">
                  <span>{t.titleEn}</span>
                  <input type="text" required maxLength={140} value={draft.titleEn} onChange={e => setDraft(d => ({ ...d, titleEn: e.target.value }))} />
                </label>
              </div>
              <div className="cl-form-grid-3">
                <label className="cl-field">
                  <span>{t.summaryRu}</span>
                  <textarea rows={3} required maxLength={2000} value={draft.summaryRu} onChange={e => setDraft(d => ({ ...d, summaryRu: e.target.value }))} />
                </label>
                <label className="cl-field">
                  <span>{t.summaryUk}</span>
                  <textarea rows={3} required maxLength={2000} value={draft.summaryUk} onChange={e => setDraft(d => ({ ...d, summaryUk: e.target.value }))} />
                </label>
                <label className="cl-field">
                  <span>{t.summaryEn}</span>
                  <textarea rows={3} required maxLength={2000} value={draft.summaryEn} onChange={e => setDraft(d => ({ ...d, summaryEn: e.target.value }))} />
                </label>
              </div>
              <div className="cl-form-row">
                <label className="cl-field">
                  <span>{t.sourceInput}</span>
                  <input type="text" maxLength={240} value={draft.sourceNote} onChange={e => setDraft(d => ({ ...d, sourceNote: e.target.value }))} />
                </label>
                {editing && (
                  <label className="cl-field">
                    <span>{t.reasonInput}</span>
                    <input type="text" maxLength={300} value={draft.reason} onChange={e => setDraft(d => ({ ...d, reason: e.target.value }))} />
                  </label>
                )}
              </div>
              <div className="cl-form-actions">
                <button type="submit" className="button primary" disabled={submitting || conflict?.action === 'edit' || conflict?.action === 'missing'}>
                  {submitting ? t.saving : editing ? t.saveEdit : t.saveCreate}
                </button>
                <button
                  type="button"
                  className="button quiet"
                  onClick={() => { setShowCreate(false); setEditing(null); setDraft(EMPTY_DRAFT); setConflict(null); setFeedback(null); }}
                >
                  {t.cancel}
                </button>
              </div>
            </form>
          )}

          {items.length === 0 ? (
            <div className="cl-empty-card">
              <h2>{t.emptyTitle}</h2>
              <p>{t.emptyBody}</p>
            </div>
          ) : (
            <>
              <div className="cl-toolbar">
                <label className="cl-field">
                  <span>{t.yearFilter}</span>
                  <select value={yearFilter} onChange={e => onYearFilterChange(e.target.value)}>
                    <option value="all">{t.allYears}</option>
                    {yearFilter !== 'all' && !years.includes(yearFilter) && <option value={yearFilter}>{yearFilter}</option>}
                    {years.map(year => <option key={year} value={year}>{year}</option>)}
                  </select>
                </label>
                <label className="cl-field cl-field-grow">
                  <span>{t.searchLabel}</span>
                  <input
                    type="search"
                    value={search}
                    placeholder={t.searchPlaceholder}
                    onChange={e => onSearchChange(e.target.value)}
                  />
                </label>
              </div>

          {visibleItems.length === 0 && !selectedHomeEntry ? (
                <p className="cl-state" role="status">{t.noMatches}</p>
              ) : (
                <div className="cl-card-list">
                  {selectedHomeOutsideFilter && <p className="cl-state" role="status">{t.selectedOutsideFilter}</p>}
                  {displayItems.map(entry => (
                    <article key={entry.id} className={`cl-item-card ${entry.status === 'archived' ? 'is-archived' : ''}`}>
                      <div className="cl-item-head">
                        <div>
                          <span className="cl-meta-line">
                            <strong>{entry.eventDate}</strong> · {precisionLabel(entry.datePrecision)} · {entry.status === 'published' ? t.statusPublished : t.statusArchived} · {t.revisionLabel} #{entry.revision}
                          </span>
                          <h3 ref={entry.id === selectedHomeEntry?.id ? homeTargetHeadingRef : undefined} tabIndex={entry.id === selectedHomeEntry?.id ? -1 : undefined}>{entry.title[locale]}</h3>
                        </div>
                        {canEdit && (
                          <div className="cl-item-actions">
                            <button type="button" className="button quiet" disabled={submitting || conflict?.entryId === entry.id} onClick={() => openEditForm(entry)}>
                              {t.editAction}
                            </button>
                            <button type="button" className="button quiet" disabled={submitting || conflict?.entryId === entry.id} onClick={() => void handleToggleArchive(entry)}>
                              {entry.status === 'published' ? t.archiveAction : t.restoreAction}
                            </button>
                          </div>
                        )}
                      </div>
                      <p className="cl-item-body">{entry.summary[locale]}</p>
                      <dl className="cl-inline-facts">
                        <div>
                          <dt>{t.sourceLabel}</dt>
                          <dd>{entry.sourceNote ?? `— · ${t.noData}`}</dd>
                        </div>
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
  );
}
