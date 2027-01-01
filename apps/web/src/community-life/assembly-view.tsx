import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AssemblyThreadDto, AssemblyThreadStatusDto } from '../../../../packages/contracts/src/community-assembly-http.js';
import { isCommunityAssemblyListResponse } from '../../../../modules/community/src/community-assembly';
import { InfoCell, InfoGrid } from '../info-cell';
import './community-life.css';

type Locale = 'ru' | 'uk' | 'en';
type LoadState = 'loading' | 'ready' | 'empty' | 'restricted' | 'worker-unavailable' | 'error';
const assemblyMutationTimeoutMs = 8_000;

async function postWithTimeout(url: string, init: RequestInit, controller: AbortController): Promise<Response> {
  let timedOut = false;
  const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, assemblyMutationTimeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (timedOut) throw new Error('assembly_mutation_timeout');
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

const copy: Record<Locale, {
  eyebrow: string; title: string; charterNote: string; openCharter: string; noData: string;
  openCount: string; archivedCount: string; modeLabel: string; modeValue: string;
  loading: string; retry: string; restricted: string; workerUnavailable: string; error: string;
  accessChanged: string;
  emptyTitle: string; emptyBody: string;
  proposeToggle: string; proposeClose: string; proposeHeading: string;
  fieldTitle: string; fieldSummary: string; proposeSend: string; sending: string;
  proposeSaved: string; proposeDenied: string; proposeError: string;
  proposeUncertain: string; proposeCheckList: string; proposeChecked: string; proposePrepareNew: string;
  statusOpen: string; statusArchived: string; repliesCount: (n: number) => string;
  openDiscussion: string; back: string; repliesHeading: string; noReplies: string;
  replyLabel: string; replySend: string; replySaved: string; replyClosed: string;
  replyUncertain: string; replyRetrySame: string; replyRejected: string;
  archiveAction: string; reopenAction: string; statusUpdated: string; statusConflict: string; statusError: string; statusUncertain: string;
}> = {
  ru: {
    eyebrow: 'MAD ASSEMBLY / ОБСУЖДЕНИЯ',
    title: 'MAD Assembly',
    charterNote: 'Пространство предложений и обсуждений сообщества без механизма голосования. Организационные процедуры и решения остаются в рамках Хартии MAD.',
    openCharter: 'Открыть Хартию MAD',
    noData: 'Нет данных',
    openCount: 'Открытые темы',
    archivedCount: 'В архиве',
    modeLabel: 'Формат раздела',
    modeValue: 'Без голосования',
    loading: 'Загружаем обсуждения…',
    retry: 'Проверить снова',
    restricted: 'Доступ к обсуждениям MAD Assembly ограничен для текущей сессии.',
    accessChanged: 'Права изменились. Показаны данные и действия, разрешённые сейчас.',
    workerUnavailable: 'Сервис MAD Assembly недоступен в текущей конфигурации Worker (503).',
    error: 'Не удалось загрузить обсуждения.',
    emptyTitle: 'Обсуждений пока нет',
    emptyBody: 'Опубликованных предложений в MAD Assembly пока нет. Авторизованные участники могут открыть новую тему для обсуждения.',
    proposeToggle: 'Новое предложение',
    proposeClose: 'Скрыть форму',
    proposeHeading: 'Создать предложение для обсуждения',
    fieldTitle: 'Заголовок предложения',
    fieldSummary: 'Описание и аргументация',
    proposeSend: 'Опубликовать тему',
    sending: 'Сохраняем…',
    proposeSaved: 'Тема обсуждения создана.',
    proposeDenied: 'Недостаточно прав для создания предложения.',
    proposeError: 'Не удалось создать тему обсуждения.',
    proposeUncertain: 'Результат не подтверждён: сервер мог сохранить предложение. Автоматического повтора не будет. Проверьте список, прежде чем осознанно создавать новое предложение.',
    proposeCheckList: 'Проверить список тем',
    proposeChecked: 'Список обновлён, но он не подтверждает результат именно этой попытки. Просмотрите его перед созданием нового предложения.',
    proposePrepareNew: 'Подготовить новое предложение',
    statusOpen: 'Открыто',
    statusArchived: 'Архив',
    repliesCount: n => `Реплик: ${n}`,
    openDiscussion: 'Открыть обсуждение',
    back: 'К списку тем',
    repliesHeading: 'Обсуждение',
    noReplies: 'Реплик пока нет.',
    replyLabel: 'Добавить реплику в обсуждение',
    replySend: 'Отправить реплику',
    replySaved: 'Реплика добавлена.',
    replyClosed: 'Тема перенесена в архив; добавление новых реплик закрыто.',
    replyUncertain: 'Ответ не подтверждён: реплика могла сохраниться. Автоматического повтора нет. Повторите ту же реплику вручную.',
    replyRetrySame: 'Повторить ту же реплику',
    replyRejected: 'Сервер не принял реплику. Она не добавлена.',
    archiveAction: 'Перенести в архив',
    reopenAction: 'Открыть снова',
    statusUpdated: 'Статус темы обновлён.',
    statusConflict: 'Тема была изменена ранее. Список обновлён.',
    statusError: 'Не удалось обновить статус темы.',
    statusUncertain: 'Результат смены статуса не подтверждён. Проверьте актуальное состояние перед новым действием.',
  },
  uk: {
    eyebrow: 'MAD ASSEMBLY / ОБГОВОРЕННЯ',
    title: 'MAD Assembly',
    charterNote: 'Простір пропозицій та обговорень спільноти без механізму голосування. Організаційні процедури та рішення залишаються в межах Хартії MAD.',
    openCharter: 'Відкрити Хартію MAD',
    noData: 'Немає даних',
    openCount: 'Відкриті теми',
    archivedCount: 'В архіві',
    modeLabel: 'Формат розділу',
    modeValue: 'Без голосування',
    loading: 'Завантажуємо обговорення…',
    retry: 'Перевірити знову',
    restricted: 'Доступ до обговорень MAD Assembly обмежено для поточної сесії.',
    accessChanged: 'Права змінилися. Показано дані та дії, дозволені зараз.',
    workerUnavailable: 'Сервіс MAD Assembly недоступний у поточній конфігурації Worker (503).',
    error: 'Не вдалося завантажити обговорення.',
    emptyTitle: 'Обговорень поки немає',
    emptyBody: 'Опублікованих пропозицій у MAD Assembly поки немає. Авторизовані учасники можуть відкрити нову тему для обговорення.',
    proposeToggle: 'Нова пропозиція',
    proposeClose: 'Сховати форму',
    proposeHeading: 'Створити пропозицію для обговорення',
    fieldTitle: 'Заголовок пропозиції',
    fieldSummary: 'Опис та аргументація',
    proposeSend: 'Опублікувати тему',
    sending: 'Зберігаємо…',
    proposeSaved: 'Тему обговорення створено.',
    proposeDenied: 'Недостатньо прав для створення пропозиції.',
    proposeError: 'Не вдалося створити тему обговорення.',
    proposeUncertain: 'Результат не підтверджено: сервер міг зберегти пропозицію. Автоматичного повтору не буде. Перевірте список, перш ніж свідомо створювати нову пропозицію.',
    proposeCheckList: 'Перевірити список тем',
    proposeChecked: 'Список оновлено, але він не підтверджує результат саме цієї спроби. Перегляньте його перед новою пропозицією.',
    proposePrepareNew: 'Підготувати нову пропозицію',
    statusOpen: 'Відкрито',
    statusArchived: 'Архів',
    repliesCount: n => `Реплік: ${n}`,
    openDiscussion: 'Відкрити обговорення',
    back: 'До списку тем',
    repliesHeading: 'Обговорення',
    noReplies: 'Реплік поки немає.',
    replyLabel: 'Додати репліку в обговорення',
    replySend: 'Надіслати репліку',
    replySaved: 'Репліку додано.',
    replyClosed: 'Тему перенесено в архів; додавання нових реплік закрито.',
    replyUncertain: 'Відповідь не підтверджена: репліку могло бути збережено. Автоматичного повтору немає. Повторіть ту саму репліку вручну.',
    replyRetrySame: 'Повторити ту саму репліку',
    replyRejected: 'Сервер не прийняв репліку. Її не додано.',
    archiveAction: 'Перенести в архів',
    reopenAction: 'Відкрити знову',
    statusUpdated: 'Статус теми оновлено.',
    statusConflict: 'Тему було змінено раніше. Список оновлено.',
    statusError: 'Не вдалося оновити статус теми.',
    statusUncertain: 'Результат зміни статусу не підтверджено. Перевірте актуальний стан перед новою дією.',
  },
  en: {
    eyebrow: 'MAD ASSEMBLY / DISCUSSIONS',
    title: 'MAD Assembly',
    charterNote: 'Community proposals and discussions strictly without voting mechanisms. Organizational procedures and decisions remain governed by the MAD Charter.',
    openCharter: 'Open MAD Charter',
    noData: 'No data',
    openCount: 'Open topics',
    archivedCount: 'Archived',
    modeLabel: 'Section rule',
    modeValue: 'Discussion only',
    loading: 'Loading discussions…',
    retry: 'Check again',
    restricted: 'MAD Assembly access is restricted for the current session.',
    accessChanged: 'Permissions changed. The current data and allowed actions are shown.',
    workerUnavailable: 'MAD Assembly service is unavailable in this Worker configuration (503).',
    error: 'Could not load discussions.',
    emptyTitle: 'No discussions yet',
    emptyBody: 'There are no proposals in MAD Assembly yet. Authorized members can start a new discussion thread.',
    proposeToggle: 'New proposal',
    proposeClose: 'Hide form',
    proposeHeading: 'Start a proposal discussion',
    fieldTitle: 'Proposal title',
    fieldSummary: 'Summary and rationale',
    proposeSend: 'Publish topic',
    sending: 'Saving…',
    proposeSaved: 'Discussion topic created.',
    proposeDenied: 'You do not have permission to create a proposal.',
    proposeError: 'Could not create discussion topic.',
    proposeUncertain: 'The outcome is unconfirmed: the server may have saved the proposal. It will not be retried automatically. Check the list before deliberately creating a new proposal.',
    proposeCheckList: 'Check topic list',
    proposeChecked: 'The list was refreshed, but it cannot confirm this attempt’s result. Review it before creating a new proposal.',
    proposePrepareNew: 'Prepare a new proposal',
    statusOpen: 'Open',
    statusArchived: 'Archived',
    repliesCount: n => `Replies: ${n}`,
    openDiscussion: 'Open discussion',
    back: 'Back to topics',
    repliesHeading: 'Discussion',
    noReplies: 'No replies yet.',
    replyLabel: 'Add a reply to the discussion',
    replySend: 'Post reply',
    replySaved: 'Reply posted.',
    replyClosed: 'This topic is archived; new replies are closed.',
    replyUncertain: 'The outcome is unconfirmed; the reply may have been saved. No automatic retry was made. Manually retry this exact reply.',
    replyRetrySame: 'Retry the same reply',
    replyRejected: 'The server did not accept the reply. It was not added.',
    archiveAction: 'Archive topic',
    reopenAction: 'Reopen topic',
    statusUpdated: 'Topic status updated.',
    statusConflict: 'This topic changed earlier. The list was refreshed.',
    statusError: 'Could not update topic status.',
    statusUncertain: 'The status change is unconfirmed. Check the current state before another action.',
  },
};

function formatKyivDateTime(instant: string, locale: Locale): string {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : locale === 'uk' ? 'uk-UA' : 'en-GB', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Kyiv',
  }).format(date);
}

export function AssemblyView({ locale }: { locale: Locale }) {
  const t = copy[locale];
  const [state, setState] = useState<LoadState>('loading');
  const [threads, setThreads] = useState<readonly AssemblyThreadDto[]>([]);
  const [permissions, setPermissions] = useState({ canPropose: false, canReply: false, canArchive: false });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const projectionEpoch = useRef(0);
  const [accessChanged, setAccessChanged] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [proposeState, setProposeState] = useState<'idle' | 'sending' | 'saved' | 'denied' | 'error' | 'uncertain' | 'checking' | 'checked'>('idle');
  const proposalListCheckPending = useRef(false);
  const proposalSubmitInFlight = useRef(false);
  const proposalReconcilePending = useRef(false);

  const [replyBody, setReplyBody] = useState('');
  const [replyState, setReplyState] = useState<'idle' | 'sending' | 'checking' | 'saved' | 'uncertain' | 'rejected'>('idle');
  const [uncertainReply, setUncertainReply] = useState<Readonly<{ threadId: string; body: string; commandKey: string; epoch: number }> | null>(null);
  const uncertainReplyRef = useRef<Readonly<{ threadId: string; body: string; commandKey: string; epoch: number }> | null>(null);
  const replySubmitInFlight = useRef(false);
  const statusSubmitInFlight = useRef(false);
  const replyReconcilePending = useRef(false);
  const replySuccessPending = useRef(false);
  const statusReconcilePending = useRef(false);
  const proposalControllerRef = useRef<AbortController | null>(null);
  const replyControllerRef = useRef<AbortController | null>(null);
  const statusControllerRef = useRef<AbortController | null>(null);
  const [statusMessage, setStatusMessage] = useState<'updated' | 'conflict' | 'error' | 'uncertain' | null>(null);
  const [statusPending, setStatusPending] = useState(false);

  const clearProtectedProjection = useCallback((nextState: LoadState, refresh: boolean, preserveUncertainIntent = false) => {
    projectionEpoch.current++;
    proposalControllerRef.current?.abort(); proposalControllerRef.current = null;
    replyControllerRef.current?.abort(); replyControllerRef.current = null;
    statusControllerRef.current?.abort(); statusControllerRef.current = null;
    setThreads([]);
    setSelectedId(null);
    setPermissions({ canPropose: false, canReply: false, canArchive: false });
    if (!preserveUncertainIntent) {
      setFormOpen(false);
      setTitle('');
      setSummary('');
      setProposeState('idle');
      proposalListCheckPending.current = false;
      proposalReconcilePending.current = false;
      uncertainReplyRef.current = null;
      setUncertainReply(null);
      setReplyBody('');
      setReplyState('idle');
      setStatusMessage(null);
      replyReconcilePending.current = false;
      replySuccessPending.current = false;
      statusReconcilePending.current = false;
    } else {
      if (proposalSubmitInFlight.current) setProposeState('uncertain');
      if (replySubmitInFlight.current || replyReconcilePending.current || uncertainReplyRef.current) setReplyState('checking');
    }
    proposalSubmitInFlight.current = false;
    replySubmitInFlight.current = false;
    statusSubmitInFlight.current = false;
    setStatusPending(false);
    setAccessChanged(refresh);
    setState(nextState);
    if (refresh) setAttempt(value => value + 1);
  }, []);

  useEffect(() => {
    if (document.querySelector('.public-preview-banner') !== null) {
      clearProtectedProjection('restricted', false);
      return;
    }
    let disposed = false;
    const requestEpoch = ++projectionEpoch.current;
    const keepReplyIntent = replySubmitInFlight.current || replyReconcilePending.current || uncertainReplyRef.current !== null;
    if (proposalSubmitInFlight.current) {
      proposalSubmitInFlight.current = false;
      proposalControllerRef.current?.abort(); proposalControllerRef.current = null;
      proposalReconcilePending.current = true;
      setProposeState('uncertain');
    }
    if (replySubmitInFlight.current) {
      replySubmitInFlight.current = false;
      replyControllerRef.current?.abort(); replyControllerRef.current = null;
      replyReconcilePending.current = true;
      setReplyState('checking');
    }
    if (uncertainReplyRef.current && !replySubmitInFlight.current) {
      replyReconcilePending.current = true;
      setReplyState('checking');
    }
    if (statusSubmitInFlight.current) {
      statusSubmitInFlight.current = false;
      statusControllerRef.current?.abort(); statusControllerRef.current = null;
      statusReconcilePending.current = true;
      setStatusMessage('uncertain');
      setStatusPending(true);
    }
    const controller = new AbortController();
    if (!keepReplyIntent && !replySuccessPending.current) {
      setReplyBody('');
      setReplyState('idle');
      uncertainReplyRef.current = null;
      setUncertainReply(null);
    }
    setState('loading');
    void (async () => {
      try {
        const response = await fetch('/api/community-life/assembly', {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (disposed || controller.signal.aborted || requestEpoch !== projectionEpoch.current) return;
        if (response.status === 401 || response.status === 403) {
          clearProtectedProjection('restricted', false); return;
        }
        if (response.status === 503) {
          clearProtectedProjection('worker-unavailable', false, proposalReconcilePending.current || proposalListCheckPending.current || replyReconcilePending.current || uncertainReplyRef.current !== null || statusReconcilePending.current); return;
        }
        if (!response.ok) {
          clearProtectedProjection('error', false, proposalReconcilePending.current || proposalListCheckPending.current || replyReconcilePending.current || uncertainReplyRef.current !== null || statusReconcilePending.current); return;
        }
        const body: unknown = await response.json();
        if (disposed || controller.signal.aborted || requestEpoch !== projectionEpoch.current) return;
        if (!isCommunityAssemblyListResponse(body)) {
          clearProtectedProjection('error', false, proposalReconcilePending.current || proposalListCheckPending.current || replyReconcilePending.current || uncertainReplyRef.current !== null || statusReconcilePending.current); return;
        }
        replySuccessPending.current = false;
        if (!body.permissions.canPropose) {
          proposalListCheckPending.current = false;
          proposalReconcilePending.current = false;
          setFormOpen(false);
          setTitle('');
          setSummary('');
          setProposeState('idle');
        } else if (proposalListCheckPending.current) {
          proposalListCheckPending.current = false;
          proposalReconcilePending.current = false;
          setProposeState('checked');
        }
        if (replyReconcilePending.current) {
          replyReconcilePending.current = false;
          const intent = uncertainReplyRef.current;
          const retryable = body.permissions.canReply && intent !== null
            && body.threads.some(item => item.threadId === intent.threadId && item.status === 'open');
          if (retryable && intent) {
            const refreshed = { ...intent, epoch: requestEpoch };
            uncertainReplyRef.current = refreshed;
            setUncertainReply(refreshed);
            setSelectedId(intent.threadId);
            setReplyState('uncertain');
          } else {
            uncertainReplyRef.current = null;
            setUncertainReply(null);
            setReplyBody('');
            setReplyState('idle');
          }
        }
        if (statusReconcilePending.current) {
          statusReconcilePending.current = false;
          setStatusPending(false);
          setStatusMessage(body.permissions.canArchive ? 'uncertain' : null);
        }
        setThreads(body.threads);
        setPermissions(body.permissions);
        setSelectedId(current => current && body.threads.some(item => item.threadId === current) ? current : null);
        setState(body.status);
      } catch {
        if (!disposed && !controller.signal.aborted && requestEpoch === projectionEpoch.current) {
          clearProtectedProjection('error', false, proposalReconcilePending.current || proposalListCheckPending.current || replyReconcilePending.current || uncertainReplyRef.current !== null || statusReconcilePending.current);
        }
      }
    })();
    return () => { disposed = true; controller.abort(); };
  }, [attempt, clearProtectedProjection]);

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

  const selected = useMemo(() => threads.find(item => item.threadId === selectedId) ?? null, [threads, selectedId]);
  const openThreadsCount = useMemo(() => threads.filter(item => item.status === 'open').length, [threads]);
  const archivedThreadsCount = threads.length - openThreadsCount;
  const readyOrEmpty = state === 'ready' || state === 'empty';
  const replyIntentLocked = uncertainReply !== null || replyState === 'sending' || replyState === 'checking' || replyState === 'uncertain';

  const handlePropose = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!permissions.canPropose || proposalSubmitInFlight.current || proposeState === 'sending'
      || proposeState === 'uncertain' || proposeState === 'checking' || proposeState === 'checked') return;
    const requestEpoch = projectionEpoch.current;
    proposalSubmitInFlight.current = true;
    const mutationController = new AbortController();
    proposalControllerRef.current = mutationController;
    setAccessChanged(false);
    setProposeState('sending');
    try {
      const response = await postWithTimeout('/api/community-life/assembly/threads', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'Idempotency-Key': `assembly-thread-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({ title: title.trim(), summary: summary.trim() }),
      }, mutationController);
      if (requestEpoch !== projectionEpoch.current) return;
      if (response.status === 401 || response.status === 403) { clearProtectedProjection('loading', true); return; }
      if (!response.ok) {
        if (response.status >= 500) proposalReconcilePending.current = true;
        setProposeState(response.status >= 500 ? 'uncertain' : 'error');
        return;
      }
      proposalReconcilePending.current = false;
      setProposeState('saved');
      setTitle('');
      setSummary('');
      setAttempt(n => n + 1);
    } catch {
      if (requestEpoch === projectionEpoch.current) { proposalReconcilePending.current = true; setProposeState('uncertain'); }
    } finally {
      if (proposalControllerRef.current === mutationController) proposalControllerRef.current = null;
      if (requestEpoch === projectionEpoch.current) proposalSubmitInFlight.current = false;
    }
  };

  const handleReply = async (event: React.FormEvent<HTMLFormElement>, threadId: string) => {
    event.preventDefault();
    if (!permissions.canReply || replyState === 'sending' || replyState === 'checking') return;
    const requestEpoch = projectionEpoch.current;
    const savedIntent = uncertainReply;
    const retrying = replyState === 'uncertain';
    if (retrying && (!savedIntent || savedIntent.threadId !== threadId || savedIntent.epoch !== requestEpoch
      || replyBody.trim() !== savedIntent.body)) return;
    const intent = retrying && savedIntent ? savedIntent : {
      threadId,
      body: replyBody.trim(),
      commandKey: `assembly-reply-${crypto.randomUUID()}`,
      epoch: requestEpoch,
    };
    if (!intent.body) return;
    replySubmitInFlight.current = true;
    const mutationController = new AbortController();
    replyControllerRef.current = mutationController;
    uncertainReplyRef.current = intent;
    setUncertainReply(intent);
    setAccessChanged(false);
    setReplyState('sending');
    try {
      const response = await postWithTimeout(`/api/community-life/assembly/threads/${encodeURIComponent(threadId)}/replies`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'Idempotency-Key': intent.commandKey,
        },
        body: JSON.stringify({ body: intent.body }),
      }, mutationController);
      if (requestEpoch !== projectionEpoch.current) return;
      if (response.status === 401 || response.status === 403) { clearProtectedProjection('loading', true); return; }
      if ([400, 404, 409].includes(response.status)) {
        replyReconcilePending.current = false;
        uncertainReplyRef.current = null;
        setUncertainReply(null);
        setReplyState('rejected');
        return;
      }
      if (!response.ok) {
        replyReconcilePending.current = true;
        setReplyState('checking');
        setAttempt(n => n + 1);
        return;
      }
      replyReconcilePending.current = false;
      replySuccessPending.current = true;
      setReplyState('saved');
      uncertainReplyRef.current = null;
      setUncertainReply(null);
      setReplyBody('');
      setAttempt(n => n + 1);
    } catch {
      if (requestEpoch === projectionEpoch.current) {
        replyReconcilePending.current = true;
        setReplyState('checking');
        setAttempt(n => n + 1);
      }
    } finally {
      if (replyControllerRef.current === mutationController) replyControllerRef.current = null;
      if (requestEpoch === projectionEpoch.current) replySubmitInFlight.current = false;
    }
  };

  const handleStatusChange = async (thread: AssemblyThreadDto, nextStatus: AssemblyThreadStatusDto) => {
    if (state !== 'ready' || !permissions.canArchive || statusPending || statusSubmitInFlight.current || statusReconcilePending.current) return;
    const requestEpoch = projectionEpoch.current;
    statusSubmitInFlight.current = true;
    const mutationController = new AbortController();
    statusControllerRef.current = mutationController;
    setAccessChanged(false);
    setStatusPending(true);
    setStatusMessage(null);
    try {
      const response = await postWithTimeout(`/api/community-life/assembly/threads/${encodeURIComponent(thread.threadId)}/status`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus, expectedRevision: thread.revision }),
      }, mutationController);
      if (requestEpoch !== projectionEpoch.current) return;
      if (response.status === 401 || response.status === 403) { clearProtectedProjection('loading', true); return; }
      if (response.status === 409) { setStatusMessage('conflict'); setAttempt(n => n + 1); return; }
      if (!response.ok) {
        if (response.status >= 500) {
          statusReconcilePending.current = true;
          setStatusMessage('uncertain');
          setAttempt(n => n + 1);
        } else setStatusMessage('error');
        return;
      }
      statusReconcilePending.current = false;
      setStatusMessage('updated');
      setAttempt(n => n + 1);
    } catch {
      if (requestEpoch === projectionEpoch.current) {
        statusReconcilePending.current = true;
        setStatusMessage('uncertain');
        setAttempt(n => n + 1);
      }
    } finally {
      if (statusControllerRef.current === mutationController) statusControllerRef.current = null;
      if (requestEpoch === projectionEpoch.current) { statusSubmitInFlight.current = false; setStatusPending(false); }
    }
  };

  return <section className="assembly-section" aria-labelledby="assembly-heading">
    <header className="page-heading">
      <div><p className="eyebrow">{t.eyebrow}</p><h1 id="assembly-heading">{t.title}</h1></div>
      <div className="community-life__actions">
        <a className="button quiet" href="#assembly/charter">{t.openCharter}</a>
        {readyOrEmpty && permissions.canPropose && <button type="button" className={`button ${formOpen ? 'is-selected' : 'primary'}`} aria-expanded={formOpen} onClick={() => setFormOpen(open => !open)}>
          {formOpen ? t.proposeClose : t.proposeToggle}
        </button>}
      </div>
    </header>
    {accessChanged && state !== 'loading' && <p role="status" className="community-life__notice">{t.accessChanged}</p>}

    <section className="matches-panel" aria-label={t.title}>
      <div className="home-panel-body">
        <InfoGrid columns={3}>
          <InfoCell label={t.openCount} value={readyOrEmpty ? String(openThreadsCount) : '—'} unknown={!readyOrEmpty} unknownLabel={t.noData} numeric />
          <InfoCell label={t.archivedCount} value={readyOrEmpty ? String(archivedThreadsCount) : '—'} unknown={!readyOrEmpty} unknownLabel={t.noData} numeric />
          <InfoCell label={t.modeLabel} value={t.modeValue} unknownLabel={t.noData} />
        </InfoGrid>
        <p className="charter-authority-note">{t.charterNote}</p>
      </div>
    </section>

    {readyOrEmpty && permissions.canPropose && formOpen && <section className="matches-panel" aria-labelledby="assembly-propose-heading">
      <div className="panel-head"><h2 id="assembly-propose-heading">{t.proposeHeading}</h2></div>
      <div className="community-life__body">
        <form className="community-life__create-form" onSubmit={event => void handlePropose(event)}>
          <label>{t.fieldTitle}
            <input type="text" required maxLength={160} value={title} onChange={event => setTitle(event.target.value)} />
          </label>
          <label>{t.fieldSummary}
            <textarea required maxLength={2000} value={summary} onChange={event => setSummary(event.target.value)} />
          </label>
          <div className="community-life__actions">
            <button type="submit" className="button primary" disabled={proposeState === 'sending' || proposeState === 'uncertain' || proposeState === 'checking' || proposeState === 'checked'}>
              {proposeState === 'sending' ? t.sending : t.proposeSend}
            </button>
            {proposeState === 'uncertain' && <button type="button" className="button quiet" onClick={() => { proposalListCheckPending.current = true; setProposeState('checking'); setAttempt(value => value + 1); }}>{t.proposeCheckList}</button>}
            {proposeState === 'checked' && <button type="button" className="button quiet" onClick={() => { setTitle(''); setSummary(''); setProposeState('idle'); }}>{t.proposePrepareNew}</button>}
          </div>
          {proposeState === 'saved' && <p role="status" className="community-life__notice">{t.proposeSaved}</p>}
          {proposeState === 'denied' && <p role="alert">{t.proposeDenied}</p>}
          {proposeState === 'error' && <p role="alert">{t.proposeError}</p>}
          {proposeState === 'uncertain' && <p role="status" className="community-life__notice">{t.proposeUncertain}</p>}
          {proposeState === 'checking' && <p role="status" className="community-life__notice">{t.loading}</p>}
          {proposeState === 'checked' && <p role="status" className="community-life__notice">{t.proposeChecked}</p>}
        </form>
      </div>
    </section>}

    {state === 'loading' && <section className="matches-panel"><div className="home-panel-body"><p role="status" className="home-muted">{t.loading}</p></div></section>}
    {state === 'restricted' && <section className="matches-panel"><div className="state-card" role="status"><p>{t.restricted}</p>{document.querySelector('.public-preview-banner') === null && <button type="button" className="button primary" onClick={() => setAttempt(n => n + 1)}>{t.retry}</button>}</div></section>}
    {state === 'worker-unavailable' && <section className="matches-panel"><div className="state-card" role="status"><p>{t.workerUnavailable}</p><button type="button" className="button primary" onClick={() => setAttempt(n => n + 1)}>{t.retry}</button></div></section>}
    {state === 'error' && <section className="matches-panel"><div className="state-card" role="alert"><p>{t.error}</p><button type="button" className="button primary" onClick={() => setAttempt(n => n + 1)}>{t.retry}</button></div></section>}
    {state === 'empty' && <section className="matches-panel"><div className="state-card"><h2>{t.emptyTitle}</h2><p>{t.emptyBody}</p></div></section>}

    {state === 'ready' && !selected && <section className="matches-panel" aria-labelledby="assembly-list-heading">
      <div className="panel-head"><h2 id="assembly-list-heading">{t.repliesHeading}</h2><span className="panel-counter">{String(threads.length).padStart(2, '0')}</span></div>
      <div className="community-life__body">
        <ul className="community-life__list">
          {threads.map(thread => <li key={thread.threadId} className="community-life__record">
            <div>
              <time dateTime={thread.updatedAt}>
                {formatKyivDateTime(thread.updatedAt, locale)} · {thread.status === 'open' ? t.statusOpen : t.statusArchived} · {t.repliesCount(thread.replies.length)}
              </time>
              <h3>{thread.title}</h3>
              <p>{thread.summary}</p>
            </div>
            <button type="button" className="button quiet" disabled={replyIntentLocked} onClick={() => { setSelectedId(thread.threadId); setReplyState('idle'); setReplyBody(''); uncertainReplyRef.current = null; setUncertainReply(null); setStatusMessage(null); }}>
              {t.openDiscussion}
            </button>
          </li>)}
        </ul>
      </div>
    </section>}

    {state === 'ready' && selected && <section className="matches-panel" aria-labelledby="assembly-detail-heading">
      <div className="panel-head">
        <div>
          <h2 id="assembly-detail-heading">{selected.title}</h2>
          <span className="panel-note">{selected.status === 'open' ? t.statusOpen : t.statusArchived} · {formatKyivDateTime(selected.createdAt, locale)}</span>
        </div>
        <div className="community-life__actions">
          {permissions.canArchive && <button type="button" className="button compact quiet" disabled={statusPending}
            onClick={() => void handleStatusChange(selected, selected.status === 'open' ? 'archived' : 'open')}>
            {selected.status === 'open' ? t.archiveAction : t.reopenAction}
          </button>}
          <button type="button" className="button quiet" disabled={replyIntentLocked} onClick={() => { setSelectedId(null); setReplyBody(''); setReplyState('idle'); uncertainReplyRef.current = null; setUncertainReply(null); }}>{t.back}</button>
        </div>
      </div>
      <div className="community-life__body">
        {statusMessage === 'updated' && <p role="status" className="community-life__notice">{t.statusUpdated}</p>}
        {statusMessage === 'conflict' && <p role="status" className="community-life__notice">{t.statusConflict}</p>}
        {statusMessage === 'error' && <p role="alert" className="community-life__notice">{t.statusError}</p>}
        {statusMessage === 'uncertain' && <p role="status" className="community-life__notice">{t.statusUncertain}</p>}
        <p className="charter-summary">{selected.summary}</p>
        <h3>{t.repliesHeading}</h3>
        {selected.replies.length === 0 ? <p className="community-life__empty" role="status">{t.noReplies}</p> : (
          <ul className="community-life__list">
            {selected.replies.map(reply => <li key={reply.replyId} className="community-life__record">
              <div>
                <time dateTime={reply.createdAt}>{formatKyivDateTime(reply.createdAt, locale)}</time>
                <p>{reply.body}</p>
              </div>
            </li>)}
          </ul>
        )}
        {selected.status === 'archived' ? <p className="community-life__notice" role="status">{t.replyClosed}</p> : permissions.canReply && (
          <form className="community-life__create-form" onSubmit={event => void handleReply(event, selected.threadId)}>
            <label>{t.replyLabel}
              <textarea required maxLength={2000} value={replyBody} disabled={replyState === 'sending' || replyState === 'checking' || replyState === 'uncertain'} onChange={event => setReplyBody(event.target.value)} />
            </label>
            <div className="community-life__actions">
              <button type="submit" className="button primary" disabled={replyState === 'sending' || replyState === 'checking'}>
                {replyState === 'sending' || replyState === 'checking' ? t.sending : replyState === 'uncertain' ? t.replyRetrySame : t.replySend}
              </button>
            </div>
            {replyState === 'saved' && <p role="status" className="community-life__notice">{t.replySaved}</p>}
            {replyState === 'checking' && <p role="status" className="community-life__notice">{t.loading}</p>}
            {replyState === 'uncertain' && <p role="alert">{t.replyUncertain}</p>}
            {replyState === 'rejected' && <p role="alert">{t.replyRejected}</p>}
          </form>
        )}
      </div>
    </section>}
  </section>;
}
