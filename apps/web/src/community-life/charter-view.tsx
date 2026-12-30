import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { CharterRevisionDto } from '../../../../packages/contracts/src/community-charter-http.js';
import { compareCharterRevisions, isCommunityCharterResponse } from '../../../../modules/community/src/community-charter';
import { InfoCell, InfoGrid } from '../info-cell';
import { parseCharterRevisionImport } from './charter-import';
import './community-life.css';

type Locale = 'ru' | 'uk' | 'en';
type LoadState = 'loading' | 'ready' | 'empty' | 'restricted' | 'worker-unavailable' | 'preview-unavailable' | 'not-found' | 'transient-error' | 'error';

const copy: Record<Locale, {
  eyebrow: string; title: string; authorityNote: string; noData: string;
  currentVersion: string; effectiveDate: string; publishedDate: string; sectionsCount: string; revisionsCount: string;
  selectedVersion: string; selectedEffectiveDate: string; selectedPublishedDate: string;
  loading: string; retry: string; restricted: string; workerUnavailable: string; previewUnavailable: string; notFound: string; transientError: string; error: string;
  emptyTitle: string; emptyBody: string;
  revisionsHeading: string; currentBadge: string; modeRead: string; modeCompare: string;
  tocHeading: string; searchLabel: string; searchPlaceholder: string; clear: string; noMatches: string;
  sourceLabel: string; compareHeading: string; compareFrom: string; compareTo: string;
  compareNeedTwo: string; compareSame: string;
  added: string; removed: string; changed: string; unchanged: string;
  diffAddedPrefix: string; diffRemovedPrefix: string;
  previousValue: string; currentValue: string;
  publishHeading: string; revisionId: string; versionLabel: string; effectiveAtInput: string;
  localizedTitle: string; localizedSummary: string; sectionKey: string; sectionTitle: string; sectionParagraph: string;
  fullImport: string; importFile: string; importText: string; importSource: string; importHint: string;
  confirmation: string; publishAction: string; publishing: string; checking: string; published: string; historical: string; unverified: string; publishConflict: string;
  publishRestricted: string; publishInvalid: string; publishFailed: string; acceptedReadbackUnverified: string; required: string;
}> = {
  ru: {
    eyebrow: 'MAD ASSEMBLY / ХАРТИЯ',
    title: 'Хартия MAD',
    authorityNote: 'Отображение документа носит справочный характер и не изменяет текст Хартии или организационные полномочия.',
    noData: 'Нет данных',
    currentVersion: 'Действующая редакция',
    effectiveDate: 'Дата вступления в силу',
    publishedDate: 'Опубликовано',
    selectedVersion: 'Просматриваемая редакция',
    selectedEffectiveDate: 'Дата вступления в силу просматриваемой редакции',
    selectedPublishedDate: 'Дата публикации просматриваемой редакции',
    sectionsCount: 'Разделов',
    revisionsCount: 'Редакций в истории',
    loading: 'Загружаем редакции Хартии…',
    retry: 'Проверить снова',
    restricted: 'Доступ к Хартии ограничен для текущей сессии.',
    workerUnavailable: 'Сервис Хартии недоступен в текущей конфигурации Worker (503).',
    previewUnavailable: 'Раздел недоступен в этой версии Preview.',
    notFound: 'Маршрут Хартии не найден в текущей конфигурации.',
    transientError: 'Временная ошибка при загрузке Хартии. Проверьте снова.',
    error: 'Не удалось загрузить редакции Хартии.',
    emptyTitle: 'Утверждённая редакция Хартии ещё не загружена',
    emptyBody: 'В хранилище MAD Core пока нет загруженной официальной редакции Хартии MAD. Интерфейс не подменяет документ вымышленными положениями.',
    revisionsHeading: 'История редакций',
    currentBadge: 'Действующая',
    modeRead: 'Читать редакцию',
    modeCompare: 'Сравнить редакции',
    tocHeading: 'Структура разделов',
    searchLabel: 'Поиск по разделам Хартии',
    searchPlaceholder: 'Номер или текст раздела',
    clear: 'Очистить',
    noMatches: 'Разделов по этому запросу не найдено.',
    sourceLabel: 'Авторитетный источник',
    compareHeading: 'Сравнение редакций',
    compareFrom: 'Базовая редакция',
    compareTo: 'Сравниваемая редакция',
    compareNeedTwo: 'Для сравнения требуется как минимум две загруженные редакции.',
    compareSame: 'Выбрана одна и та же редакция. Выберите две разные редакции для просмотра изменений.',
    added: 'Добавлено',
    removed: 'Удалено',
    changed: 'Изменено',
    unchanged: 'Без изменений',
    diffAddedPrefix: 'Добавлено',
    diffRemovedPrefix: 'Удалено',
    previousValue: 'Было',
    currentValue: 'Стало',
    publishHeading: 'Опубликовать новую редакцию', revisionId: 'ID редакции', versionLabel: 'Метка версии', effectiveAtInput: 'Вступает в силу (ISO-8601, если известно)',
    localizedTitle: 'Название', localizedSummary: 'Краткое содержание', sectionKey: 'Стабильный ключ раздела', sectionTitle: 'Название раздела', sectionParagraph: 'Текст пункта',
    importText: 'JSON утверждённой редакции', importSource: 'Способ ввода', fullImport: 'Загрузить полную редакцию из JSON', importFile: 'Файл утверждённой редакции (JSON)', importHint: 'Файл должен содержать все разделы RU/UK/EN и источник. Если дата вступления в силу неизвестна, укажите null. Публикация только после подтверждения.',
    confirmation: 'Подтверждаю публикацию новой редакции Хартии', publishAction: 'Опубликовать редакцию', publishing: 'Публикуем…', checking: 'Проверяем редакцию на сервере…', published: 'Сервер подтвердил действующую редакцию.', historical: 'Редакция есть в истории. Сейчас действует другая версия.', unverified: 'Сервер принял запрос, но редакция не найдена в истории.', publishConflict: 'Редакция с таким ID или конфликтующей версией уже существует (409).',
    publishRestricted: 'Публикация недоступна для этой сессии (403).', publishInvalid: 'Проверьте обязательные поля и дату ISO-8601 UTC (400).', publishFailed: 'Не удалось опубликовать редакцию. Повторите попытку.', acceptedReadbackUnverified: 'Сервер принял запрос, но редакция пока не проверена. Обновите защищённую Хартию и проверьте историю перед повторной отправкой.', required: 'Обязательное поле',
  },
  uk: {
    eyebrow: 'MAD ASSEMBLY / ХАРТІЯ',
    title: 'Хартія MAD',
    authorityNote: 'Відображення документа має довідковий характер і не змінює текст Хартії або організаційні повноваження.',
    noData: 'Немає даних',
    currentVersion: 'Чинна редакція',
    effectiveDate: 'Дата набуття чинності',
    publishedDate: 'Опубліковано',
    selectedVersion: 'Редакція, яку переглядають',
    selectedEffectiveDate: 'Дата набуття чинності редакції, яку переглядають',
    selectedPublishedDate: 'Дата публікації редакції, яку переглядають',
    sectionsCount: 'Розділів',
    revisionsCount: 'Редакцій в історії',
    loading: 'Завантажуємо редакції Хартії…',
    retry: 'Перевірити знову',
    restricted: 'Доступ до Хартії обмежено для поточної сесії.',
    workerUnavailable: 'Сервіс Хартії недоступний у поточній конфігурації Worker (503).',
    previewUnavailable: 'Розділ недоступний у цій версії Preview.',
    notFound: 'Маршрут Хартії не знайдено в поточній конфігурації.',
    transientError: 'Тимчасова помилка завантаження Хартії. Перевірте знову.',
    error: 'Не вдалося завантажити редакції Хартії.',
    emptyTitle: 'Затверджену редакцію Хартії ще не завантажено',
    emptyBody: 'У сховищі MAD Core поки немає завантаженої офіційної редакції Хартії MAD. Інтерфейс не підміняє документ вигаданими положеннями.',
    revisionsHeading: 'Історія редакцій',
    currentBadge: 'Чинна',
    modeRead: 'Читати редакцію',
    modeCompare: 'Порівняти редакції',
    tocHeading: 'Структура розділів',
    searchLabel: 'Пошук по розділах Хартії',
    searchPlaceholder: 'Номер або текст розділу',
    clear: 'Очистити',
    noMatches: 'Розділів за цим запитом не знайдено.',
    sourceLabel: 'Авторитетне джерело',
    compareHeading: 'Порівняння редакцій',
    compareFrom: 'Базова редакція',
    compareTo: 'Порівнювана редакція',
    compareNeedTwo: 'Для порівняння потрібно щонайменше дві завантажені редакції.',
    compareSame: 'Обрано ту саму редакцію. Оберіть дві різні редакції для перегляду змін.',
    added: 'Додано',
    removed: 'Вилучено',
    changed: 'Змінено',
    unchanged: 'Без змін',
    diffAddedPrefix: 'Додано',
    diffRemovedPrefix: 'Вилучено',
    previousValue: 'Було',
    currentValue: 'Стало',
    publishHeading: 'Опублікувати нову редакцію', revisionId: 'ID редакції', versionLabel: 'Мітка версії', effectiveAtInput: 'Набуває чинності (ISO-8601, якщо відомо)',
    localizedTitle: 'Назва', localizedSummary: 'Короткий опис', sectionKey: 'Стабільний ключ розділу', sectionTitle: 'Назва розділу', sectionParagraph: 'Текст пункту',
    importText: 'JSON затвердженої редакції', importSource: 'Спосіб введення', fullImport: 'Завантажити повну редакцію з JSON', importFile: 'Файл затвердженої редакції (JSON)', importHint: 'Файл має містити всі розділи RU/UK/EN і джерело. Якщо дата набуття чинності невідома, вкажіть null. Публікація лише після підтвердження.',
    confirmation: 'Підтверджую публікацію нової редакції Хартії', publishAction: 'Опублікувати редакцію', publishing: 'Публікуємо…', checking: 'Перевіряємо редакцію на сервері…', published: 'Сервер підтвердив чинну редакцію.', historical: 'Редакція є в історії. Зараз чинна інша версія.', unverified: 'Сервер прийняв запит, але редакцію не знайдено в історії.', publishConflict: 'Редакція з таким ID або конфліктною версією вже існує (409).',
    publishRestricted: 'Публікація недоступна для цієї сесії (403).', publishInvalid: 'Перевірте обов’язкові поля та дату ISO-8601 UTC (400).', publishFailed: 'Не вдалося опублікувати редакцію. Спробуйте ще раз.', acceptedReadbackUnverified: 'Сервер прийняв запит, але редакцію ще не перевірено. Оновіть захищену Хартію та перевірте історію перед повторним надсиланням.', required: 'Обов’язкове поле',
  },
  en: {
    eyebrow: 'MAD ASSEMBLY / CHARTER',
    title: 'MAD Charter',
    authorityNote: 'Document display is read-only and never modifies the Charter text or organizational permissions.',
    noData: 'No data',
    currentVersion: 'Current revision',
    effectiveDate: 'Effective date',
    publishedDate: 'Published',
    selectedVersion: 'Selected revision',
    selectedEffectiveDate: 'Selected revision effective date',
    selectedPublishedDate: 'Selected revision published date',
    sectionsCount: 'Sections',
    revisionsCount: 'Revisions in history',
    loading: 'Loading Charter revisions…',
    retry: 'Check again',
    restricted: 'Charter access is restricted for the current session.',
    workerUnavailable: 'Charter service is unavailable in this Worker configuration (503).',
    previewUnavailable: 'This section is unavailable in this Preview build.',
    notFound: 'The Charter route was not found in this configuration.',
    transientError: 'A temporary error prevented loading the Charter. Check again.',
    error: 'Could not load Charter revisions.',
    emptyTitle: 'No official Charter revision is loaded yet',
    emptyBody: 'MAD Core does not yet contain a verified official MAD Charter revision. The interface never fabricates Charter clauses.',
    revisionsHeading: 'Revision history',
    currentBadge: 'Current',
    modeRead: 'Read revision',
    modeCompare: 'Compare revisions',
    tocHeading: 'Section structure',
    searchLabel: 'Search Charter sections',
    searchPlaceholder: 'Section number or text',
    clear: 'Clear',
    noMatches: 'No sections match this query.',
    sourceLabel: 'Authoritative source',
    compareHeading: 'Revision comparison',
    compareFrom: 'Base revision',
    compareTo: 'Target revision',
    compareNeedTwo: 'At least two loaded revisions are required to compare changes.',
    compareSame: 'The same revision is selected twice. Choose two different revisions to view changes.',
    added: 'Added',
    removed: 'Removed',
    changed: 'Changed',
    unchanged: 'Unchanged',
    diffAddedPrefix: 'Added',
    diffRemovedPrefix: 'Removed',
    previousValue: 'Before',
    currentValue: 'After',
    publishHeading: 'Publish a new revision', revisionId: 'Revision ID', versionLabel: 'Version label', effectiveAtInput: 'Effective at (ISO-8601, if known)',
    localizedTitle: 'Title', localizedSummary: 'Summary', sectionKey: 'Stable section key', sectionTitle: 'Section title', sectionParagraph: 'Clause text',
    importText: 'Approved revision JSON', importSource: 'Input method', fullImport: 'Load complete revision from JSON', importFile: 'Approved revision file (JSON)', importHint: 'Include every RU/UK/EN section and the source. Use null if the effective date is unknown. Publishing requires explicit confirmation.',
    confirmation: 'I confirm publication of a new Charter revision', publishAction: 'Publish revision', publishing: 'Publishing…', checking: 'Checking the revision on the server…', published: 'The server confirmed this revision is current.', historical: 'Revision found in history. A different version is current.', unverified: 'Request accepted, but the revision was not found in history.', publishConflict: 'A revision with this ID or a conflicting version already exists (409).',
    publishRestricted: 'Publishing is restricted for this session (403).', publishInvalid: 'Check required fields and the ISO-8601 UTC date (400).', publishFailed: 'Could not publish the revision. Try again.', acceptedReadbackUnverified: 'The server accepted the request, but the revision is not yet verified. Refresh the protected Charter and inspect its history before retrying.', required: 'Required field',
  },
};

function isGuestPreviewShell(): boolean {
  const root = document.getElementById('root');
  return root?.dataset.roster === 'unavailable'
    && document.querySelector('.public-preview-banner') !== null;
}

function formatKyivDate(instant: string | null, locale: Locale): string {
  if (instant === null) return '—';
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : locale === 'uk' ? 'uk-UA' : 'en-GB', {
    year: 'numeric', month: 'short', day: 'numeric', timeZone: 'Europe/Kyiv',
  }).format(date);
}

export function CharterView({ locale }: { locale: Locale }) {
  const t = copy[locale];
  const [state, setState] = useState<LoadState>('loading');
  const [revisions, setRevisions] = useState<readonly CharterRevisionDto[]>([]);
  const [currentRevisionId, setCurrentRevisionId] = useState<string | null>(null);
  const [selectedRevisionId, setSelectedRevisionId] = useState<string | null>(null);
  const [mode, setMode] = useState<'read' | 'compare'>('read');
  const [fromRevisionId, setFromRevisionId] = useState<string>('');
  const [toRevisionId, setToRevisionId] = useState<string>('');
  const [search, setSearch] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [canPublish, setCanPublish] = useState(false);
  const [publishStatus, setPublishStatus] = useState('');
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [acceptedReadbackPending, setAcceptedReadbackPending] = useState(false);
  const acceptedReadbackPendingRef = useRef(false);
  const publicationMessage = !receiptId ? publishStatus
    : state === 'loading' ? t.checking
    : currentRevisionId === receiptId ? t.published
    : revisions.some(item => item.revisionId === receiptId) ? t.historical : t.unverified;
  const [publishing, setPublishing] = useState(false);
  const [fullImport, setFullImport] = useState(false);
  const [importMode, setImportMode] = useState<'file' | 'text'>('file');
  const sectionRefs = useRef(new Map<string, HTMLElement | null>());
  const clearCharterState = (nextState: LoadState) => {
    setRevisions([]);
    setCurrentRevisionId(null);
    setSelectedRevisionId(null);
    setMode('read');
    setFromRevisionId('');
    setToRevisionId('');
    setSearch('');
    if (nextState !== 'loading') {
      setCanPublish(false);
      const preserveAcceptedNotice = (nextState === 'worker-unavailable' || nextState === 'transient-error')
        && acceptedReadbackPendingRef.current;
      setReceiptId(null);
      setPublishStatus('');
      acceptedReadbackPendingRef.current = preserveAcceptedNotice;
      setAcceptedReadbackPending(preserveAcceptedNotice);
    }
    setState(nextState);
  };

  useEffect(() => {
    if (document.querySelector('.public-preview-banner') !== null) {
      clearCharterState('restricted');
      return;
    }
    let disposed = false;
    let wasHidden = document.visibilityState !== 'visible';
    const controller = new AbortController();
    setState('loading');
    const resume = () => {
      if (!wasHidden || document.visibilityState !== 'visible') return;
      wasHidden = false;
      clearCharterState('loading');
      setAttempt(value => value + 1);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasHidden = true;
        controller.abort();
      } else resume();
    };
    const onBlur = () => { wasHidden = true; controller.abort(); };
    const onFocus = () => resume();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    void (async () => {
      try {
        const response = await fetch('/api/community-life/charter', {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (disposed || controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          clearCharterState('restricted'); return;
        }
        if (response.status === 404) {
          clearCharterState(isGuestPreviewShell() ? 'preview-unavailable' : 'not-found'); return;
        }
        if (response.status === 503) {
          clearCharterState('worker-unavailable'); return;
        }
        if (!response.ok) {
          const transient = [408, 425, 429, 500, 502, 504].includes(response.status);
          clearCharterState(transient ? 'transient-error' : 'error'); return;
        }
        const body: unknown = await response.json();
        if (disposed || controller.signal.aborted) return;
        if (!isCommunityCharterResponse(body)) {
          clearCharterState('error'); return;
        }
        if (body.status === 'empty') {
          acceptedReadbackPendingRef.current = false;
          setAcceptedReadbackPending(false);
          setCanPublish(body.canPublish === true); setRevisions([]); setCurrentRevisionId(null); setSelectedRevisionId(null); setState('empty'); return;
        }
        acceptedReadbackPendingRef.current = false;
        setAcceptedReadbackPending(false);
        setCanPublish(body.canPublish === true);
        setRevisions(body.revisions);
        setCurrentRevisionId(body.currentRevisionId);
        setSelectedRevisionId(prev => prev && body.revisions.some(r => r.revisionId === prev) ? prev : body.currentRevisionId);
        if (body.revisions.length >= 2) {
          setToRevisionId(body.currentRevisionId);
          const older = body.revisions.find(r => r.revisionId !== body.currentRevisionId) ?? body.revisions[0]!;
          setFromRevisionId(older.revisionId);
        }
        setState('ready');
      } catch {
        if (!disposed && !controller.signal.aborted) {
          clearCharterState('transient-error');
        }
      }
    })();
    return () => {
      disposed = true;
      controller.abort();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, [attempt]);

  const currentRevision = revisions.find(r => r.revisionId === currentRevisionId) ?? null;
  const activeRevision = useMemo(
    () => revisions.find(r => r.revisionId === selectedRevisionId) ?? revisions.find(r => r.revisionId === currentRevisionId) ?? null,
    [revisions, selectedRevisionId, currentRevisionId],
  );
  const foldedSearch = search.trim().toLocaleLowerCase(locale === 'ru' ? 'ru-RU' : locale === 'uk' ? 'uk-UA' : 'en-GB');
  const filteredSections = useMemo(() => {
    if (!activeRevision) return [];
    if (!foldedSearch) return activeRevision.sections;
    const tag = locale === 'ru' ? 'ru-RU' : locale === 'uk' ? 'uk-UA' : 'en-GB';
    return activeRevision.sections.filter(section =>
      section.number.toLocaleLowerCase(tag).includes(foldedSearch)
      || section.heading[locale].toLocaleLowerCase(tag).includes(foldedSearch)
      || section.paragraphs.some(p => p[locale].toLocaleLowerCase(tag).includes(foldedSearch)));
  }, [activeRevision, foldedSearch, locale]);

  const diff = useMemo(() => {
    if (mode !== 'compare' || revisions.length < 2) return null;
    const fromRev = revisions.find(r => r.revisionId === fromRevisionId);
    const toRev = revisions.find(r => r.revisionId === toRevisionId);
    if (!fromRev || !toRev || fromRev.revisionId === toRev.revisionId) return null;
    return compareCharterRevisions(fromRev, toRev);
  }, [mode, revisions, fromRevisionId, toRevisionId]);
  const historicalSelection = activeRevision !== null && currentRevision !== null
    && activeRevision.revisionId !== currentRevision.revisionId;

  const jumpToSection = (sectionId: string) => {
    const node = sectionRefs.current.get(sectionId);
    if (!node) return;
    node.scrollIntoView({ block: 'start' });
    node.focus({ preventScroll: true });
  };

  const publishRevision = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canPublish || document.querySelector('.public-preview-banner') !== null || publishing) return;
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const localized = (prefix: string) => ({ ru: String(form.get(`${prefix}-ru`) ?? ''), uk: String(form.get(`${prefix}-uk`) ?? ''), en: String(form.get(`${prefix}-en`) ?? '') });
    setReceiptId(null);
    acceptedReadbackPendingRef.current = false;
    setAcceptedReadbackPending(false);
    if (form.get('confirmCritical') !== 'on') { setPublishStatus(t.required); return; }
    setPublishing(true); setPublishStatus('');
    try {
      let payload: Record<string, unknown> | null;
      if (fullImport) {
        let json: string;
        if (importMode === 'file') {
          const file = form.get('revisionFile');
          if (!(file instanceof File) || file.size === 0 || file.size > 1_000_000) { setPublishStatus(t.publishInvalid); return; }
          json = await file.text();
        } else {
          const value = form.get('revisionJson');
          if (typeof value !== 'string') { setPublishStatus(t.publishInvalid); return; }
          json = value;
        }
        payload = parseCharterRevisionImport(json, true);
        if (!payload) { setPublishStatus(t.publishInvalid); return; }
      } else payload = {
        revisionId: form.get('revisionId'), versionLabel: form.get('versionLabel'), effectiveAt: String(form.get('effectiveAt') ?? '').trim() || null,
        sourceRef: `owner-published:${String(form.get('revisionId') ?? '')}`, title: localized('title'), summary: localized('summary'),
        sections: [{ sectionId: form.get('sectionKey'), number: '1', heading: localized('sectionTitle'), paragraphs: [localized('sectionParagraph')] }], confirmCritical: true,
      };
      // Revision IDs are immutable. The server scopes keys to the actor and checks the payload digest.
      const revisionId = typeof payload.revisionId === 'string' ? payload.revisionId.trim() : '';
      if (!/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(revisionId)) { setPublishStatus(t.publishInvalid); return; }
      const key = 'charter:' + revisionId;
      const response = await fetch('/api/community-life/charter/revisions', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(payload),
      });
      const receipt: unknown = response.status === 200 ? await response.json() : null;
      if (response.status === 201 || (receipt !== null && typeof receipt === 'object' &&
        'status' in receipt && receipt.status === 'replayed')) {
        formEl.reset();
        setFullImport(false);
        setImportMode('file');
        setSelectedRevisionId(null);
        setState('loading');
        setReceiptId(revisionId);
        acceptedReadbackPendingRef.current = true;
        setAcceptedReadbackPending(true);
        setAttempt(value => value + 1);
      } else if (response.status === 409) setPublishStatus(t.publishConflict);
      else if (response.status === 403) setPublishStatus(t.publishRestricted);
      else if (response.status === 400) setPublishStatus(t.publishInvalid);
      else setPublishStatus(t.publishFailed);
    } catch { setPublishStatus(t.publishFailed); }
    finally { setPublishing(false); }
  };

  return <section className="charter-section" aria-labelledby="charter-heading">
    <header className="page-heading">
      <div><p className="eyebrow">{t.eyebrow}</p><h1 id="charter-heading">{t.title}</h1></div>
    </header>

    <section className="matches-panel charter-meta-panel" aria-label={t.title}>
      <div className="home-panel-body">
        <InfoGrid columns={4}>
          <InfoCell label={t.currentVersion} value={currentRevision ? currentRevision.versionLabel : '—'} unknown={!currentRevision} unknownLabel={t.noData} />
          <InfoCell label={t.effectiveDate} value={currentRevision ? formatKyivDate(currentRevision.effectiveAt, locale) : '—'} unknown={!currentRevision || currentRevision.effectiveAt === null} unknownLabel={t.noData} />
          <InfoCell label={t.publishedDate} value={currentRevision ? formatKyivDate(currentRevision.publishedAt, locale) : '—'} unknown={!currentRevision} unknownLabel={t.noData} />
          {historicalSelection && activeRevision && <>
            <InfoCell label={t.selectedVersion} value={activeRevision.versionLabel} unknownLabel={t.noData} />
            <InfoCell label={t.selectedEffectiveDate} value={formatKyivDate(activeRevision.effectiveAt, locale)} unknown={activeRevision.effectiveAt === null} unknownLabel={t.noData} />
            <InfoCell label={t.selectedPublishedDate} value={formatKyivDate(activeRevision.publishedAt, locale)} unknownLabel={t.noData} />
          </>}
          <InfoCell label={t.sectionsCount} value={activeRevision ? String(activeRevision.sections.length) : '—'} unknown={!activeRevision} unknownLabel={t.noData} numeric />
          <InfoCell label={t.revisionsCount} value={state === 'ready' || state === 'empty' ? String(revisions.length) : '—'} unknown={state !== 'ready' && state !== 'empty'} unknownLabel={t.noData} numeric />
        </InfoGrid>
        <p className="charter-authority-note">{t.authorityNote}</p>
      </div>
    </section>
    {acceptedReadbackPending && <p className="charter-authority-note" role="status" aria-live="polite">{t.acceptedReadbackUnverified}</p>}

    {canPublish && document.querySelector('.public-preview-banner') === null && (state === 'ready' || state === 'empty' || state === 'loading') && <details className="matches-panel charter-publish-panel">
      <summary className="panel-head">{t.publishHeading}</summary>
      <form className="community-life__body community-life__create-form charter-publish-form" onSubmit={publishRevision} onInvalidCapture={() => setPublishStatus(t.required)}>
        <label><input type="checkbox" checked={fullImport} onChange={event => { setFullImport(event.target.checked); setReceiptId(null); setPublishStatus(''); }} />{t.fullImport}</label>
        {fullImport ? <>
          <p className="home-muted">{t.importHint}</p>
          <label>{t.importSource}<select value={importMode} onChange={event => { setImportMode(event.target.value === 'text' ? 'text' : 'file'); setPublishStatus(''); }}>
            <option value="file">{t.importFile}</option>
            <option value="text">{t.importText}</option>
          </select></label>
          {importMode === 'file'
            ? <label>{t.importFile}<input name="revisionFile" type="file" accept=".json,application/json" required /></label>
            : <label>{t.importText}<textarea name="revisionJson" required maxLength={1_000_000} rows={8} spellCheck={false} /></label>}
        </> : <>
        <label>{t.revisionId}<input name="revisionId" required maxLength={80} pattern={'[A-Za-z0-9][A-Za-z0-9._\\-]{0,79}'} placeholder="charter-v2" /></label>
        <label>{t.versionLabel}<input name="versionLabel" required maxLength={60} placeholder="v2.0" /></label>
        <label>{t.effectiveAtInput}<input name="effectiveAt" type="text" pattern={'\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?(?:Z|[+\\-]\\d{2}:\\d{2})'} placeholder="2026-12-28T00:00:00Z" /></label>
        {(['title', 'summary', 'sectionTitle', 'sectionParagraph'] as const).map(group => <fieldset className="charter-publish-localized" key={group}>
          <legend>{group === 'title' ? t.localizedTitle : group === 'summary' ? t.localizedSummary : group === 'sectionTitle' ? t.sectionTitle : t.sectionParagraph}</legend>
          {(['ru', 'uk', 'en'] as const).map(language => <label key={language}>{language.toUpperCase()}<textarea name={`${group}-${language}`} required maxLength={group === 'summary' ? 600 : group === 'sectionParagraph' ? 4000 : 200} /></label>)}
        </fieldset>)}
        <label>{t.sectionKey}<input name="sectionKey" required maxLength={80} pattern={'[A-Za-z0-9][A-Za-z0-9._\\-]{0,79}'} placeholder="section-1" /></label>
        </>}
        <label className="charter-publish-confirm"><input name="confirmCritical" type="checkbox" required />{t.confirmation}</label>
        <button type="submit" className="button primary" disabled={publishing || state === 'loading'}>{publishing ? t.publishing : t.publishAction}</button>
        {publicationMessage && <p role="status" aria-live="polite">{publicationMessage}</p>}
      </form>
    </details>}

    {state === 'loading' && <section className="matches-panel"><div className="home-panel-body"><p role="status" className="home-muted">{t.loading}</p></div></section>}
    {state === 'restricted' && <section className="matches-panel"><div className="state-card" role="status"><p>{t.restricted}</p></div></section>}
    {state === 'preview-unavailable' && <section className="matches-panel"><div className="state-card" role="status"><p>{t.previewUnavailable}</p></div></section>}
    {state === 'not-found' && <section className="matches-panel"><div className="state-card" role="status"><p>{t.notFound}</p></div></section>}
    {state === 'worker-unavailable' && <section className="matches-panel"><div className="state-card" role="status"><p>{t.workerUnavailable}</p><button type="button" className="button primary" onClick={() => setAttempt(n => n + 1)}>{t.retry}</button></div></section>}
    {state === 'transient-error' && <section className="matches-panel"><div className="state-card" role="alert"><p>{t.transientError}</p><button type="button" className="button primary" onClick={() => setAttempt(n => n + 1)}>{t.retry}</button></div></section>}
    {state === 'error' && <section className="matches-panel"><div className="state-card" role="alert"><p>{t.error}</p></div></section>}
    {state === 'empty' && <section className="matches-panel" aria-labelledby="charter-empty-heading">
      <div className="state-card">
        <h2 id="charter-empty-heading">{t.emptyTitle}</h2>
        <p>{t.emptyBody}</p>
      </div>
    </section>}

    {state === 'ready' && activeRevision && <>
      <section className="matches-panel" aria-labelledby="charter-revisions-heading">
        <div className="panel-head">
          <h2 id="charter-revisions-heading">{t.revisionsHeading}</h2>
          <div className="community-life__actions" role="group" aria-label={t.revisionsHeading}>
            <button type="button" className={`button compact ${mode === 'read' ? 'is-selected' : 'quiet'}`} aria-pressed={mode === 'read'} onClick={() => setMode('read')}>{t.modeRead}</button>
            <button type="button" className={`button compact ${mode === 'compare' ? 'is-selected' : 'quiet'}`} aria-pressed={mode === 'compare'} disabled={revisions.length < 2} onClick={() => setMode('compare')}>{t.modeCompare}</button>
          </div>
        </div>
        <div className="community-life__body">
          <div className="charter-revision-list" role="group" aria-label={t.revisionsHeading}>
            {revisions.map(rev => {
              const selected = mode === 'read' && activeRevision.revisionId === rev.revisionId;
              const isCurrent = rev.revisionId === currentRevisionId;
              return <button key={rev.revisionId} type="button"
                className={`button ${selected ? 'is-selected' : 'quiet'}`}
                aria-pressed={selected}
                onClick={() => { setSelectedRevisionId(rev.revisionId); setMode('read'); }}>
                <span>{rev.versionLabel}</span>
                <span className="charter-revision-date">{formatKyivDate(rev.effectiveAt, locale)} · {formatKyivDate(rev.publishedAt, locale)}{isCurrent ? ` · ${t.currentBadge}` : ''}</span>
              </button>;
            })}
          </div>
        </div>
      </section>

      {mode === 'read' && <div className="charter-layout">
        <aside className="matches-panel charter-toc" aria-labelledby="charter-toc-heading">
          <div className="panel-head"><h2 id="charter-toc-heading">{t.tocHeading}</h2></div>
          <div className="community-life__body">
            <div className="community-life__filter" role="search">
              <label htmlFor="charter-section-search">{t.searchLabel}</label>
              <input id="charter-section-search" type="search" value={search} placeholder={t.searchPlaceholder} onChange={event => setSearch(event.target.value)} />
              {search && <button type="button" className="button compact quiet" onClick={() => setSearch('')}>{t.clear}</button>}
            </div>
            <nav aria-label={t.tocHeading}>
              <ol className="charter-toc-list">
                {filteredSections.map(section => <li key={section.sectionId}>
                  <button type="button" className="button quiet charter-toc-button" onClick={() => jumpToSection(section.sectionId)}>
                    <span className="charter-section-num">{section.number}</span>
                    <span>{section.heading[locale]}</span>
                  </button>
                </li>)}
              </ol>
            </nav>
          </div>
        </aside>

        <article className="matches-panel charter-document" aria-labelledby="charter-doc-title">
          <div className="panel-head">
            <div>
              <h2 id="charter-doc-title">{activeRevision.title[locale]}</h2>
              <span className="panel-note">{activeRevision.versionLabel} · {formatKyivDate(activeRevision.effectiveAt, locale)}</span>
            </div>
          </div>
          <div className="community-life__body">
            <p className="charter-summary">{activeRevision.summary[locale]}</p>
            <p className="charter-source">{t.sourceLabel}: <span>{activeRevision.sourceRef}</span></p>
            {filteredSections.length === 0 ? <p className="community-life__empty" role="status">{t.noMatches}</p> : (
              <div className="charter-sections">
                {filteredSections.map(section => <section key={section.sectionId} className="charter-article-section" aria-labelledby={`charter-sec-${section.sectionId}`}>
                  <h3 id={`charter-sec-${section.sectionId}`} tabIndex={-1} ref={node => { sectionRefs.current.set(section.sectionId, node); }}>
                    <span className="charter-section-num">{section.number}</span> {section.heading[locale]}
                  </h3>
                  {section.paragraphs.map((paragraph, index) => <p key={index}>{paragraph[locale]}</p>)}
                </section>)}
              </div>
            )}
          </div>
        </article>
      </div>}

      {mode === 'compare' && <section className="matches-panel" aria-labelledby="charter-compare-heading">
        <div className="panel-head"><h2 id="charter-compare-heading">{t.compareHeading}</h2></div>
        <div className="community-life__body">
          {revisions.length < 2 ? <p className="community-life__empty" role="status">{t.compareNeedTwo}</p> : <>
            <div className="charter-compare-controls">
              <label>{t.compareFrom}
                <select value={fromRevisionId} onChange={event => setFromRevisionId(event.target.value)}>
                  {revisions.map(rev => <option key={rev.revisionId} value={rev.revisionId}>{rev.versionLabel} ({formatKyivDate(rev.effectiveAt, locale)})</option>)}
                </select>
              </label>
              <label>{t.compareTo}
                <select value={toRevisionId} onChange={event => setToRevisionId(event.target.value)}>
                  {revisions.map(rev => <option key={rev.revisionId} value={rev.revisionId}>{rev.versionLabel} ({formatKyivDate(rev.effectiveAt, locale)})</option>)}
                </select>
              </label>
            </div>
            {!diff ? <p className="community-life__empty" role="status">{t.compareSame}</p> : <>
              <InfoGrid columns={4} className="charter-diff-summary">
                <InfoCell label={t.added} value={String(diff.summary.added)} unknownLabel={t.noData} numeric />
                <InfoCell label={t.removed} value={String(diff.summary.removed)} unknownLabel={t.noData} numeric />
                <InfoCell label={t.changed} value={String(diff.summary.changed)} unknownLabel={t.noData} numeric />
                <InfoCell label={t.unchanged} value={String(diff.summary.unchanged)} unknownLabel={t.noData} numeric />
              </InfoGrid>
              <div className="charter-diff-list">
                {diff.sections.map(sec => {
                  const statusLabel = sec.kind === 'added' ? t.added : sec.kind === 'removed' ? t.removed : sec.kind === 'changed' ? t.changed : t.unchanged;
                  const heading = sec.toHeading?.[locale] ?? sec.fromHeading?.[locale] ?? sec.sectionId;
                  const number = sec.toNumber ?? sec.fromNumber ?? '';
                  const previousHeading = sec.fromHeading?.[locale] ?? '';
                  const currentHeading = sec.toHeading?.[locale] ?? '';
                  const headingChanged = sec.kind === 'changed'
                    && (sec.fromNumber !== sec.toNumber || previousHeading !== currentHeading);
                  const previousValue = [sec.fromNumber, previousHeading].filter(Boolean).join(' ');
                  const currentValue = [sec.toNumber, currentHeading].filter(Boolean).join(' ');
                  return <article key={sec.sectionId} className={`charter-diff-section charter-diff-section--${sec.kind}`}>
                    <div className="charter-diff-section__head">
                      <h3>{number ? `${number} ` : ''}{heading}</h3>
                      <span className="charter-diff-status">{statusLabel}</span>
                    </div>
                    {headingChanged && <dl className="charter-diff-heading-change">
                      <div><dt>{t.previousValue}</dt><dd>{previousValue}</dd></div>
                      <div><dt>{t.currentValue}</dt><dd>{currentValue}</dd></div>
                    </dl>}
                    <div className="charter-diff-paragraphs">
                      {sec.paragraphs.map((paragraph, idx) => <p key={idx} className={`charter-diff-line charter-diff-line--${paragraph.kind}`}>
                        {paragraph.kind === 'added' && <strong className="charter-diff-marker">+ {t.diffAddedPrefix}: </strong>}
                        {paragraph.kind === 'removed' && <strong className="charter-diff-marker">− {t.diffRemovedPrefix}: </strong>}
                        {paragraph.text[locale]}
                      </p>)}
                    </div>
                  </article>;
                })}
              </div>
            </>}
          </>}
        </div>
      </section>}
    </>}
  </section>;
}
