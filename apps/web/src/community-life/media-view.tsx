import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  MediaCategoryDto,
  MediaItemDto,
  MediaModerationActionDto,
} from '../../../../packages/contracts/src/community-media-http.js';
import { isCommunityMediaListResponse, validatePermittedMediaUrl } from '../../../../modules/community/src/community-media';
import { InfoCell, InfoGrid } from '../info-cell';
import './community-life.css';

type Locale = 'ru' | 'uk' | 'en';
type CategoryFilter = 'all' | MediaCategoryDto;
type LoadState = 'loading' | 'ready' | 'empty' | 'restricted' | 'worker-unavailable' | 'preview-unavailable' | 'not-found' | 'transient-error' | 'error';

const copy: Record<Locale, {
  eyebrow: string; title: string; policyNote: string; noData: string;
  approvedCount: string; filterCount: string; pendingCount: string;
  filterGroup: string; all: string; photo: string; video: string; meme: string; highlight: string;
  loading: string; retry: string; restricted: string; workerUnavailable: string; previewUnavailable: string; notFound: string; transientError: string; error: string;
  emptyTitle: string; emptyBody: string; openSource: string; sourceKinds: Record<MediaItemDto['sourceKind'], string>;
  submitToggle: string; submitClose: string; submitHeading: string; submitCategory: string;
  submitTitle: string; submitDescription: string; submitUrl: string; submitUrlHint: string;
  submitSend: string; submitting: string; submitSaved: string; submitInvalidUrl: string;
  submitDenied: string; submitConflict: string; submitError: string;
  moderationHeading: string; moderationEmpty: string; approve: string; reject: string; remove: string;
  removeConfirm: string; cancel: string; moderatedOk: string; moderationConflict: string; moderationError: string;
}> = {
  ru: {
    eyebrow: 'ХРОНИКА / МЕДИА',
    title: 'Медиа MAD',
    policyNote: 'Публикуются только модерируемые материалы из разрешённых источников сообщества. Вымышленные карточки и ссылки не создаются.',
    noData: 'Нет данных',
    approvedCount: 'Опубликовано материалов',
    filterCount: 'В выбранной категории',
    pendingCount: 'Ожидают модерации',
    filterGroup: 'Категории медиа',
    all: 'Все',
    photo: 'Фото',
    video: 'Видео',
    meme: 'Мемы',
    highlight: 'Хайлайты',
    loading: 'Загружаем медиараздел…',
    retry: 'Проверить снова',
    restricted: 'Доступ к медиаразделу ограничен для текущей сессии.',
    workerUnavailable: 'Сервис медиа недоступен в текущей конфигурации Worker (503).',
    previewUnavailable: 'Раздел недоступен в этой версии Preview.',
    notFound: 'Маршрут медиараздела не найден в текущей конфигурации.',
    transientError: 'Временная ошибка при загрузке медиа. Проверьте снова.',
    error: 'Не удалось загрузить материалы.',
    emptyTitle: 'Опубликованных материалов пока нет',
    emptyBody: 'В выбранной категории пока нет одобренных публикаций сообщества.',
    openSource: 'Открыть источник',
    sourceKinds: { discord: 'Discord', telegram: 'Telegram', 'member-submission': 'Публикация участника' },
    submitToggle: 'Предложить материал',
    submitClose: 'Скрыть форму',
    submitHeading: 'Отправка материала на модерацию',
    submitCategory: 'Категория',
    submitTitle: 'Заголовок',
    submitDescription: 'Описание',
    submitUrl: 'Ссылка на разрешённый источник (необязательно)',
    submitUrlHint: 'Только HTTPS: Discord, Telegram (t.me), YouTube, Twitch или Steam.',
    submitSend: 'Отправить на модерацию',
    submitting: 'Отправляем…',
    submitSaved: 'Материал принят в очередь модерации.',
    submitInvalidUrl: 'Разрешены только HTTPS-ссылки с утверждённых доменов сообщества.',
    submitDenied: 'Недостаточно прав для отправки материала.',
    submitConflict: 'Повторная отправка с другим содержимым отклонена.',
    submitError: 'Не удалось отправить материал.',
    moderationHeading: 'Очередь модерации',
    moderationEmpty: 'Материалов, ожидающих модерации, нет.',
    approve: 'Одобрить',
    reject: 'Отклонить',
    remove: 'Удалить материал',
    removeConfirm: 'Подтвердить удаление',
    cancel: 'Отмена',
    moderatedOk: 'Решение модерации сохранено.',
    moderationConflict: 'Состояние материала уже изменилось. Список обновлён.',
    moderationError: 'Не удалось выполнить действие модерации.',
  },
  uk: {
    eyebrow: 'ХРОНІКА / МЕДІА',
    title: 'Медіа MAD',
    policyNote: 'Публікуються лише модеровані матеріали з дозволених джерел спільноти. Вигадані картки та посилання не створюються.',
    noData: 'Немає даних',
    approvedCount: 'Опубліковано матеріалів',
    filterCount: 'У вибраній категорії',
    pendingCount: 'Очікують модерації',
    filterGroup: 'Категорії медіа',
    all: 'Усі',
    photo: 'Фото',
    video: 'Відео',
    meme: 'Меми',
    highlight: 'Хайлайти',
    loading: 'Завантажуємо медіарозділ…',
    retry: 'Перевірити знову',
    restricted: 'Доступ до медіарозділу обмежено для поточної сесії.',
    workerUnavailable: 'Сервіс медіа недоступний у поточній конфігурації Worker (503).',
    previewUnavailable: 'Розділ недоступний у цій версії Preview.',
    notFound: 'Маршрут медіарозділу не знайдено в поточній конфігурації.',
    transientError: 'Тимчасова помилка завантаження медіа. Перевірте знову.',
    error: 'Не вдалося завантажити матеріали.',
    emptyTitle: 'Опублікованих матеріалів поки немає',
    emptyBody: 'У вибраній категорії поки немає схвалених публікацій спільноти.',
    openSource: 'Відкрити джерело',
    sourceKinds: { discord: 'Discord', telegram: 'Telegram', 'member-submission': 'Публікація учасника' },
    submitToggle: 'Запропонувати матеріал',
    submitClose: 'Сховати форму',
    submitHeading: 'Надсилання матеріалу на модерацію',
    submitCategory: 'Категорія',
    submitTitle: 'Заголовок',
    submitDescription: 'Опис',
    submitUrl: 'Посилання на дозволене джерело (необов’язково)',
    submitUrlHint: 'Лише HTTPS: Discord, Telegram (t.me), YouTube, Twitch або Steam.',
    submitSend: 'Надіслати на модерацію',
    submitting: 'Надсилаємо…',
    submitSaved: 'Матеріал прийнято до черги модерації.',
    submitInvalidUrl: 'Дозволено лише HTTPS-посилання із затверджених доменів спільноти.',
    submitDenied: 'Недостатньо прав для надсилання матеріалу.',
    submitConflict: 'Повторне надсилання з іншим вмістом відхилено.',
    submitError: 'Не вдалося надіслати матеріал.',
    moderationHeading: 'Черга модерації',
    moderationEmpty: 'Матеріалів, що очікують на модерацію, немає.',
    approve: 'Схвалити',
    reject: 'Відхилити',
    remove: 'Видалити матеріал',
    removeConfirm: 'Підтвердити видалення',
    cancel: 'Скасувати',
    moderatedOk: 'Рішення модерації збережено.',
    moderationConflict: 'Стан матеріалу вже змінився. Список оновлено.',
    moderationError: 'Не вдалося виконати дію модерації.',
  },
  en: {
    eyebrow: 'CHRONICLE / MEDIA',
    title: 'MAD Media',
    policyNote: 'Only moderated publications from permitted community sources are shown. No placeholder cards or fabricated links are created.',
    noData: 'No data',
    approvedCount: 'Approved items',
    filterCount: 'In current category',
    pendingCount: 'Awaiting moderation',
    filterGroup: 'Media categories',
    all: 'All',
    photo: 'Photo',
    video: 'Video',
    meme: 'Memes',
    highlight: 'Highlights',
    loading: 'Loading media gallery…',
    retry: 'Check again',
    restricted: 'Media access is restricted for the current session.',
    workerUnavailable: 'Media service is unavailable in this Worker configuration (503).',
    previewUnavailable: 'This section is unavailable in this Preview build.',
    notFound: 'The media route was not found in this configuration.',
    transientError: 'A temporary error prevented loading media. Check again.',
    error: 'Could not load media items.',
    emptyTitle: 'No published media yet',
    emptyBody: 'There are no approved community publications in this category yet.',
    openSource: 'Open source',
    sourceKinds: { discord: 'Discord', telegram: 'Telegram', 'member-submission': 'Member submission' },
    submitToggle: 'Submit media',
    submitClose: 'Hide form',
    submitHeading: 'Submit media for moderation',
    submitCategory: 'Category',
    submitTitle: 'Title',
    submitDescription: 'Description',
    submitUrl: 'Permitted source URL (optional)',
    submitUrlHint: 'HTTPS only: Discord, Telegram (t.me), YouTube, Twitch, or Steam.',
    submitSend: 'Submit for moderation',
    submitting: 'Submitting…',
    submitSaved: 'Submission received in the moderation queue.',
    submitInvalidUrl: 'Only HTTPS links on approved community hosts are allowed.',
    submitDenied: 'You do not have permission to submit media.',
    submitConflict: 'A duplicate submission key with different content was rejected.',
    submitError: 'Could not submit media.',
    moderationHeading: 'Moderation queue',
    moderationEmpty: 'No items are awaiting moderation.',
    approve: 'Approve',
    reject: 'Reject',
    remove: 'Remove item',
    removeConfirm: 'Confirm removal',
    cancel: 'Cancel',
    moderatedOk: 'Moderation decision saved.',
    moderationConflict: 'This item changed before moderation. The list was refreshed.',
    moderationError: 'Could not apply moderation action.',
  },
};

function isGuestPreviewShell(): boolean {
  const root = document.getElementById('root');
  return root?.dataset.roster === 'unavailable'
    && document.querySelector('.public-preview-banner') !== null;
}

function formatKyivDate(instant: string, locale: Locale): string {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : locale === 'uk' ? 'uk-UA' : 'en-GB', {
    year: 'numeric', month: 'short', day: 'numeric', timeZone: 'Europe/Kyiv',
  }).format(date);
}

const CATEGORIES: readonly CategoryFilter[] = ['all', 'photo', 'video', 'meme', 'highlight'];

export function MediaView({ locale }: { locale: Locale }) {
  const t = copy[locale];
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [state, setState] = useState<LoadState>('loading');
  const [items, setItems] = useState<readonly MediaItemDto[]>([]);
  const [queue, setQueue] = useState<readonly MediaItemDto[]>([]);
  const [canSubmit, setCanSubmit] = useState(false);
  const [canModerate, setCanModerate] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const [formOpen, setFormOpen] = useState(false);
  const [submitCategory, setSubmitCategory] = useState<MediaCategoryDto>('highlight');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [submitStatus, setSubmitStatus] = useState<'idle' | 'sending' | 'saved' | 'invalid-url' | 'denied' | 'conflict' | 'error'>('idle');
  const [pendingActionId, setPendingActionId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [moderationMessage, setModerationMessage] = useState<'ok' | 'conflict' | 'error' | null>(null);
  const readSequenceRef = useRef(0);
  const accessEpochRef = useRef(0);
  const canSubmitRef = useRef(false);
  const canModerateRef = useRef(false);

  const clearSubmissionDraft = useCallback(() => {
    setFormOpen(false);
    setTitle('');
    setDescription('');
    setSourceUrl('');
    setSubmitStatus('idle');
  }, []);

  const clearModerationContext = useCallback(() => {
    setQueue([]);
    setConfirmRemoveId(null);
    setPendingActionId(null);
    setModerationMessage(null);
  }, []);

  const clearProtectedContext = useCallback((nextState: LoadState, refresh: boolean) => {
    accessEpochRef.current++;
    readSequenceRef.current++;
    canSubmitRef.current = false;
    canModerateRef.current = false;
    setItems([]);
    setQueue([]);
    setCanSubmit(false);
    setCanModerate(false);
    clearSubmissionDraft();
    clearModerationContext();
    setState(nextState);
    if (refresh) setAttempt(value => value + 1);
  }, [clearModerationContext, clearSubmissionDraft]);

  useEffect(() => {
    if (document.querySelector('.public-preview-banner') !== null) {
      clearProtectedContext('restricted', false);
      return;
    }
    let disposed = false;
    const readSequence = ++readSequenceRef.current;
    const accessEpoch = accessEpochRef.current;
    const controller = new AbortController();
    setState('loading');
    void (async () => {
      try {
        const query = category === 'all' ? '' : `?category=${encodeURIComponent(category)}`;
        const response = await fetch(`/api/community-life/media${query}`, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (disposed || controller.signal.aborted || readSequence !== readSequenceRef.current || accessEpoch !== accessEpochRef.current) return;
        if (response.status === 401 || response.status === 403) {
          clearProtectedContext('restricted', false); return;
        }
        if (response.status === 404) {
          clearProtectedContext(isGuestPreviewShell() ? 'preview-unavailable' : 'not-found', false); return;
        }
        if (response.status === 503) {
          clearProtectedContext('worker-unavailable', false); return;
        }
        if (!response.ok) {
          const transient = [408, 425, 429, 500, 502, 504].includes(response.status);
          clearProtectedContext(transient ? 'transient-error' : 'error', false); return;
        }
        const body: unknown = await response.json();
        if (disposed || controller.signal.aborted || readSequence !== readSequenceRef.current || accessEpoch !== accessEpochRef.current) return;
        if (!isCommunityMediaListResponse(body)) {
          clearProtectedContext('error', false); return;
        }
        const lostSubmit = canSubmitRef.current && !body.permissions.canSubmit;
        const lostModeration = canModerateRef.current && !body.permissions.canModerate;
        if (lostSubmit || lostModeration) {
          accessEpochRef.current++;
          clearSubmissionDraft();
          if (lostModeration) clearModerationContext();
        }
        canSubmitRef.current = body.permissions.canSubmit;
        canModerateRef.current = body.permissions.canModerate;
        setItems(body.items);
        setQueue(body.moderationQueue ?? []);
        setCanSubmit(body.permissions.canSubmit);
        setCanModerate(body.permissions.canModerate);
        setState(body.status);
      } catch {
        if (!disposed && !controller.signal.aborted && readSequence === readSequenceRef.current && accessEpoch === accessEpochRef.current) {
          clearProtectedContext('transient-error', false);
        }
      }
    })();
    return () => { disposed = true; controller.abort(); };
  }, [category, attempt, clearModerationContext, clearProtectedContext, clearSubmissionDraft]);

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
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', revalidate);
    document.addEventListener('visibilitychange', revalidate);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', revalidate);
      document.removeEventListener('visibilitychange', revalidate);
    };
  }, []);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || submitStatus === 'sending') return;
    const requestEpoch = accessEpochRef.current;
    const checkedUrl = validatePermittedMediaUrl(sourceUrl);
    if (!checkedUrl.ok) { setSubmitStatus('invalid-url'); return; }
    setSubmitStatus('sending');
    try {
      const response = await fetch('/api/community-life/media', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'Idempotency-Key': `media-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({
          category: submitCategory,
          title: title.trim(),
          description: description.trim(),
          ...(checkedUrl.value ? { sourceUrl: checkedUrl.value } : {}),
        }),
      });
      if (requestEpoch !== accessEpochRef.current) return;
      if (response.status === 401 || response.status === 403) { clearProtectedContext('loading', true); return; }
      if (response.status === 409) { setSubmitStatus('conflict'); return; }
      if (!response.ok) { setSubmitStatus('error'); return; }
      setSubmitStatus('saved');
      setTitle('');
      setDescription('');
      setSourceUrl('');
      setAttempt(n => n + 1);
    } catch {
      if (requestEpoch === accessEpochRef.current) setSubmitStatus('error');
    } finally {
      if (requestEpoch === accessEpochRef.current) setSubmitStatus(current => current === 'sending' ? 'idle' : current);
    }
  };

  const applyModeration = async (item: MediaItemDto, action: MediaModerationActionDto) => {
    if (!canModerate || pendingActionId) return;
    const requestEpoch = accessEpochRef.current;
    setPendingActionId(item.mediaId);
    setModerationMessage(null);
    try {
      const response = await fetch(`/api/community-life/media/${encodeURIComponent(item.mediaId)}/moderation`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, expectedRevision: item.revision }),
      });
      if (requestEpoch !== accessEpochRef.current) return;
      if (response.status === 401 || response.status === 403) {
        clearProtectedContext('loading', true);
        return;
      }
      if (response.status === 409) {
        setModerationMessage('conflict');
        setConfirmRemoveId(null);
        setQueue([]);
        setAttempt(n => n + 1);
        return;
      }
      if (!response.ok) {
        setModerationMessage('error');
        return;
      }
      setModerationMessage('ok');
      setConfirmRemoveId(null);
      setAttempt(n => n + 1);
    } catch {
      if (requestEpoch === accessEpochRef.current) setModerationMessage('error');
    } finally {
      if (requestEpoch === accessEpochRef.current) setPendingActionId(null);
    }
  };

  const readyOrEmpty = state === 'ready' || state === 'empty';
  const categoryLabel = (cat: CategoryFilter) => t[cat];

  return <section className="media-section" aria-labelledby="media-heading">
    <header className="page-heading">
      <div><p className="eyebrow">{t.eyebrow}</p><h1 id="media-heading">{t.title}</h1></div>
      {canSubmit && <button type="button" className={`button ${formOpen ? 'is-selected' : 'primary'}`} aria-expanded={formOpen} onClick={() => setFormOpen(open => !open)}>
        {formOpen ? t.submitClose : t.submitToggle}
      </button>}
    </header>

    <section className="matches-panel" aria-label={t.title}>
      <div className="home-panel-body">
        <InfoGrid columns={canModerate ? 3 : 2}>
          <InfoCell label={category === 'all' ? t.approvedCount : t.filterCount} value={readyOrEmpty ? String(items.length) : '—'} unknown={!readyOrEmpty} unknownLabel={t.noData} numeric />
          <InfoCell label={t.filterGroup} value={categoryLabel(category)} unknownLabel={t.noData} />
          {canModerate && <InfoCell label={t.pendingCount} value={readyOrEmpty ? String(queue.length) : '—'} unknown={!readyOrEmpty} unknownLabel={t.noData} numeric />}
        </InfoGrid>
        <p className="charter-authority-note">{t.policyNote}</p>
      </div>
    </section>

    {canSubmit && formOpen && <section className="matches-panel" aria-labelledby="media-submit-heading">
      <div className="panel-head"><h2 id="media-submit-heading">{t.submitHeading}</h2></div>
      <div className="community-life__body">
        <form className="community-life__create-form" onSubmit={event => void handleSubmit(event)}>
          <label>{t.submitCategory}
            <select value={submitCategory} onChange={event => setSubmitCategory(event.target.value as MediaCategoryDto)}>
              {(['photo', 'video', 'meme', 'highlight'] as const).map(cat => <option key={cat} value={cat}>{t[cat]}</option>)}
            </select>
          </label>
          <label>{t.submitTitle}
            <input type="text" required maxLength={160} value={title} onChange={event => setTitle(event.target.value)} />
          </label>
          <label>{t.submitDescription}
            <textarea required maxLength={1000} value={description} onChange={event => setDescription(event.target.value)} />
          </label>
          <label>{t.submitUrl}
            <input type="url" maxLength={500} placeholder="https://..." value={sourceUrl} onChange={event => setSourceUrl(event.target.value)} />
            <span className="panel-note">{t.submitUrlHint}</span>
          </label>
          <div className="community-life__actions">
            <button type="submit" className="button primary" disabled={submitStatus === 'sending'}>
              {submitStatus === 'sending' ? t.submitting : t.submitSend}
            </button>
          </div>
          {submitStatus === 'saved' && <p role="status" className="community-life__notice">{t.submitSaved}</p>}
          {submitStatus === 'invalid-url' && <p role="alert">{t.submitInvalidUrl}</p>}
          {submitStatus === 'denied' && <p role="alert">{t.submitDenied}</p>}
          {submitStatus === 'conflict' && <p role="alert">{t.submitConflict}</p>}
          {submitStatus === 'error' && <p role="alert">{t.submitError}</p>}
        </form>
      </div>
    </section>}

    <section className="matches-panel" aria-labelledby="media-gallery-heading">
      <div className="panel-head">
        <h2 id="media-gallery-heading">{t.title}</h2>
        {!['preview-unavailable', 'not-found', 'restricted', 'error'].includes(state) &&
          <div className="community-life__actions" role="group" aria-label={t.filterGroup}>
            {CATEGORIES.map(cat => <button key={cat} type="button"
              className={`button compact ${category === cat ? 'is-selected' : 'quiet'}`}
              aria-pressed={category === cat}
              onClick={() => setCategory(cat)}>{categoryLabel(cat)}</button>)}
          </div>}
      </div>
      <div className="community-life__body">
        {state === 'loading' && <p role="status" className="community-life__empty">{t.loading}</p>}
        {state === 'restricted' && <div className="state-card" role="status"><p>{t.restricted}</p></div>}
        {state === 'preview-unavailable' && <div className="state-card" role="status"><p>{t.previewUnavailable}</p></div>}
        {state === 'not-found' && <div className="state-card" role="status"><p>{t.notFound}</p></div>}
        {state === 'worker-unavailable' && <div className="state-card" role="status"><p>{t.workerUnavailable}</p><button type="button" className="button primary" onClick={() => setAttempt(n => n + 1)}>{t.retry}</button></div>}
        {state === 'transient-error' && <div className="state-card" role="alert"><p>{t.transientError}</p><button type="button" className="button primary" onClick={() => setAttempt(n => n + 1)}>{t.retry}</button></div>}
        {state === 'error' && <div className="state-card" role="alert"><p>{t.error}</p></div>}
        {state === 'empty' && <div className="state-card"><h3>{t.emptyTitle}</h3><p>{t.emptyBody}</p></div>}
        {state === 'ready' && <div className="media-grid">
          {items.map(item => <article key={item.mediaId} className="media-card">
            <div className="media-card__meta">
              <span className="media-category">{t[item.category]}</span>
              <time dateTime={item.submittedAt}>{formatKyivDate(item.submittedAt, locale)}</time>
            </div>
            <h3>{item.title}</h3>
            <p>{item.description}</p>
            <div className="media-card__footer">
              <span className="panel-note">{t.sourceKinds[item.sourceKind]}</span>
              <div className="community-life__actions">
                {item.sourceUrl && <a className="button compact quiet" href={item.sourceUrl} target="_blank" rel="noopener noreferrer">{t.openSource}</a>}
                {canModerate && (confirmRemoveId === item.mediaId ? <>
                  <button type="button" className="button compact primary" disabled={pendingActionId === item.mediaId} onClick={() => void applyModeration(item, 'remove')}>{t.removeConfirm}</button>
                  <button type="button" className="button compact quiet" onClick={() => setConfirmRemoveId(null)}>{t.cancel}</button>
                </> : <button type="button" className="button compact quiet" disabled={pendingActionId !== null} onClick={() => setConfirmRemoveId(item.mediaId)}>{t.remove}</button>)}
              </div>
            </div>
          </article>)}
        </div>}
      </div>
    </section>

    {canModerate && readyOrEmpty && <section className="matches-panel" aria-labelledby="media-moderation-heading">
      <div className="panel-head"><h2 id="media-moderation-heading">{t.moderationHeading}</h2><span className="panel-counter">{String(queue.length).padStart(2, '0')}</span></div>
      <div className="community-life__body">
        {moderationMessage === 'ok' && <p role="status" className="community-life__notice">{t.moderatedOk}</p>}
        {moderationMessage === 'conflict' && <p role="status" className="community-life__notice">{t.moderationConflict}</p>}
        {moderationMessage === 'error' && <p role="alert" className="community-life__notice">{t.moderationError}</p>}
        {queue.length === 0 ? <p className="community-life__empty" role="status">{t.moderationEmpty}</p> : (
          <ul className="community-life__list">
            {queue.map(item => <li key={item.mediaId} className="community-life__record">
              <div>
                <time dateTime={item.submittedAt}>{formatKyivDate(item.submittedAt, locale)} · {t[item.category]} · {t.sourceKinds[item.sourceKind]}</time>
                <h3>{item.title}</h3>
                <p>{item.description}</p>
                {item.sourceUrl && <p><a className="home-text-link" href={item.sourceUrl} target="_blank" rel="noopener noreferrer">{item.sourceUrl}</a></p>}
              </div>
              <div className="community-life__actions">
                <button type="button" className="button compact primary" disabled={pendingActionId !== null} onClick={() => void applyModeration(item, 'approve')}>{t.approve}</button>
                <button type="button" className="button compact quiet" disabled={pendingActionId !== null} onClick={() => void applyModeration(item, 'reject')}>{t.reject}</button>
              </div>
            </li>)}
          </ul>
        )}
      </div>
    </section>}
  </section>;
}
