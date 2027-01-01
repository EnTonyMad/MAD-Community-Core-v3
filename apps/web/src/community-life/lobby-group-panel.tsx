import React, { useEffect, useRef, useState } from 'react';
import type { Locale } from './community-life-model.mjs';
import type {
  LobbyActiveMemberDto,
  LobbyInvitationDto,
} from '../../../../packages/contracts/src/community-lobby-http.ts';
import { isCommunityLobbyActiveResponse } from '../../../../modules/community/src/community-lobby-group.ts';
import { parseRetryAfterDeadline } from '../retry-after';

const invitationRefreshIntervalMs = 15_000;
const invitationRequestTimeoutMs = 8_000;

const LOBBY_ACTIVE_PATH = '/api/community-life/lobby/active';
const LOBBY_INVITES_PATH = '/api/community-life/lobby/invitations';

const copy = {
  ru: {
    activeHeading: 'Ищут игру сейчас',
    emptyActive: 'Сейчас в MAD Lobby нет других активных участников.',
    youTag: 'Вы',
    invite: 'Пригласить',
    inviteNote: 'Заметка к приглашению (необязательно)',
    inviteNotePlaceholder: 'Например: сыграем 5×5',
    note: 'Заметка',
    inviting: 'Отправляем…',
    activateToInvite: 'Активируйте статус «Хочу играть», чтобы отправлять приглашения.',
    invitationsHeading: 'Приглашения в состав',
    incoming: 'Входящее',
    outgoing: 'Исходящее',
    accept: 'Принять',
    decline: 'Отклонить',
    cancel: 'Отозвать',
    sentOk: 'Приглашение отправлено.',
    updatedOk: 'Статус приглашения обновлён.',
    actionUncertain: 'Ответ на действие не получен. Проверяем актуальное состояние; повторять действие пока нельзя.',
    actionErr: 'Не удалось обновить приглашение.',
    restricted: 'Доступ к приглашениям ограничен.',
    loading: 'Загружаем приглашения…',
    readError: 'Не удалось проверить приглашения.',
    limited: 'Сервис временно ограничил запросы. Проверка будет повторена позже.',
    retry: 'Повторить проверку',
    status: {
      pending: 'Ожидает ответа',
      accepted: 'Принято',
      declined: 'Отклонено',
      cancelled: 'Отозвано',
      expired: 'Истекло',
    },
  },
  uk: {
    activeHeading: 'Шукають гру зараз',
    emptyActive: 'Зараз у MAD Lobby немає інших активних учасників.',
    youTag: 'Ви',
    invite: 'Запросити',
    inviteNote: 'Примітка до запрошення (необов’язково)',
    inviteNotePlaceholder: 'Наприклад: зіграємо 5×5',
    note: 'Примітка',
    inviting: 'Надсилаємо…',
    activateToInvite: 'Активуйте статус «Хочу грати», щоб надсилати запрошення.',
    invitationsHeading: 'Запрошення до складу',
    incoming: 'Вхідне',
    outgoing: 'Вихідне',
    accept: 'Прийняти',
    decline: 'Відхилити',
    cancel: 'Відкликати',
    sentOk: 'Запрошення надіслано.',
    updatedOk: 'Статус запрошення оновлено.',
    actionUncertain: 'Відповідь на дію не отримано. Перевіряємо актуальний стан; повторювати дію поки не можна.',
    actionErr: 'Не вдалося оновити запрошення.',
    restricted: 'Доступ до запрошень обмежено.',
    loading: 'Завантажуємо запрошення…',
    readError: 'Не вдалося перевірити запрошення.',
    limited: 'Сервіс тимчасово обмежив запити. Перевірку буде повторено пізніше.',
    retry: 'Повторити перевірку',
    status: {
      pending: 'Очікує відповіді',
      accepted: 'Прийнято',
      declined: 'Відхилено',
      cancelled: 'Відкликано',
      expired: 'Минуло',
    },
  },
  en: {
    activeHeading: 'Looking to play now',
    emptyActive: 'No other members are currently active in MAD Lobby.',
    youTag: 'You',
    invite: 'Invite',
    inviteNote: 'Invitation note (optional)',
    inviteNotePlaceholder: 'For example: let’s play 5v5',
    note: 'Note',
    inviting: 'Sending…',
    activateToInvite: 'Enable “Want to play” to send lineup invitations.',
    invitationsHeading: 'Lineup invitations',
    incoming: 'Incoming',
    outgoing: 'Outgoing',
    accept: 'Accept',
    decline: 'Decline',
    cancel: 'Cancel',
    sentOk: 'Invitation sent.',
    updatedOk: 'Invitation updated.',
    actionUncertain: 'The action response was not received. Checking the current state; do not retry yet.',
    actionErr: 'Could not update invitation.',
    restricted: 'Invitation access is restricted.',
    loading: 'Loading invitations…',
    readError: 'Could not check invitations.',
    limited: 'The service temporarily limited requests. The next check is delayed.',
    retry: 'Retry check',
    status: {
      pending: 'Pending',
      accepted: 'Accepted',
      declined: 'Declined',
      cancelled: 'Cancelled',
      expired: 'Expired',
    },
  },
} as const;

function makeIdempotencyKey(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `lobby-inv-${Date.now()}-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

export function LobbyGroupPanel({
  locale,
  ownIntentActive,
}: {
  locale: Locale;
  ownIntentActive: boolean;
}) {
  const t = copy[locale];
  const [members, setMembers] = useState<readonly LobbyActiveMemberDto[] | null>(null);
  const [invitations, setInvitations] = useState<readonly LobbyInvitationDto[]>([]);
  const [busy, setBusy] = useState(false);
  const [inviteNote, setInviteNote] = useState('');
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; message: string } | null>(null);
  const [readState, setReadState] = useState<'loading' | 'ready' | 'restricted' | 'error' | 'limited' | 'uncertain'>('loading');
  const pendingRef = useRef(false);
  const observedOwnIntentRef = useRef(ownIntentActive);
  const accessPausedRef = useRef(false);
  const retryDeadlineRef = useRef(0);
  const readSequenceRef = useRef(0);
  const readControllerRef = useRef<AbortController | null>(null);
  const mutationControllerRef = useRef<AbortController | null>(null);
  const mutationSequenceRef = useRef(0);
  const mutationUncertainRef = useRef(false);
  const readActiveRef = useRef(false);
  const resumeReadRef = useRef(false);
  const clearPollRef = useRef<() => void>(() => {});
  const refreshRef = useRef<(manual?: boolean) => void>(() => {});

  useEffect(() => {
    let disposed = false;
    let pollTimer: number | undefined;
    const clearTimer = () => {
      if (pollTimer !== undefined) window.clearTimeout(pollTimer);
      pollTimer = undefined;
    };
    const schedule = (delay: number) => {
      clearTimer();
      if (!disposed && !accessPausedRef.current && document.visibilityState === 'visible') {
        pollTimer = window.setTimeout(() => read(), Math.max(0, delay));
      }
    };
    const read = (manual = false) => {
      if (disposed || pendingRef.current || readActiveRef.current) return;
      if (document.visibilityState !== 'visible') { resumeReadRef.current = true; return; }
      if (accessPausedRef.current && !manual) return;
      const remaining = retryDeadlineRef.current - Date.now();
      if (remaining > 0) {
        setMembers(null); setInvitations([]);
        setReadState('limited');
        schedule(remaining);
        return;
      }
      if (manual) accessPausedRef.current = false;
      clearTimer();
      const sequence = ++readSequenceRef.current;
      const controller = new AbortController();
      readControllerRef.current = controller;
      readActiveRef.current = true;
      let retryDelay: number | null = null;
      let timedOut = false;
      const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, invitationRequestTimeoutMs);
      void (async () => {
        try {
          const res = await fetch(LOBBY_ACTIVE_PATH, {
            method: 'GET', credentials: 'same-origin', cache: 'no-store',
            headers: { Accept: 'application/json' }, signal: controller.signal,
          });
          if (disposed || controller.signal.aborted || sequence !== readSequenceRef.current) return;
          if (res.status === 401 || res.status === 403) {
            accessPausedRef.current = true; retryDeadlineRef.current = 0; resumeReadRef.current = false;
            mutationUncertainRef.current = false;
            setMembers(null); setInvitations([]); setNotice(null); setReadState('restricted'); return;
          }
          if (res.status === 429 || res.status === 503) {
            retryDeadlineRef.current = parseRetryAfterDeadline(res.headers.get('Retry-After'), Date.now());
            setMembers(null); setInvitations([]); setReadState(mutationUncertainRef.current ? 'uncertain' : 'limited'); retryDelay = retryDeadlineRef.current - Date.now(); return;
          }
          if (!res.ok) { setMembers(null); setInvitations([]); setReadState(mutationUncertainRef.current ? 'uncertain' : 'error'); retryDelay = invitationRefreshIntervalMs; return; }
          const body: unknown = await res.json().catch(() => null);
          if (disposed || controller.signal.aborted || sequence !== readSequenceRef.current) return;
          if (!isCommunityLobbyActiveResponse(body)) { setMembers(null); setInvitations([]); setReadState(mutationUncertainRef.current ? 'uncertain' : 'error'); retryDelay = invitationRefreshIntervalMs; return; }
          accessPausedRef.current = false; retryDeadlineRef.current = 0; resumeReadRef.current = false;
          if (mutationUncertainRef.current) setNotice(null);
          mutationUncertainRef.current = false;
          setMembers(body.activeMembers); setInvitations(body.invitations); setReadState('ready');
          retryDelay = invitationRefreshIntervalMs;
        } catch {
          if (!disposed && sequence === readSequenceRef.current && !controller.signal.aborted) {
            setMembers(null); setInvitations([]); setReadState(mutationUncertainRef.current ? 'uncertain' : 'error'); retryDelay = invitationRefreshIntervalMs;
          } else if (!disposed && timedOut && sequence === readSequenceRef.current && document.visibilityState === 'visible') {
            setMembers(null); setInvitations([]); setReadState(mutationUncertainRef.current ? 'uncertain' : 'error'); retryDelay = invitationRefreshIntervalMs;
          }
        } finally {
          window.clearTimeout(timeout);
          if (sequence === readSequenceRef.current) {
            readActiveRef.current = false; readControllerRef.current = null;
          }
          if (retryDelay !== null) schedule(retryDelay);
        }
      })();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        clearTimer();
        resumeReadRef.current = true;
        if (!pendingRef.current) {
          readSequenceRef.current += 1; readActiveRef.current = false;
          readControllerRef.current?.abort(); readControllerRef.current = null;
        }
      } else if (!pendingRef.current && !accessPausedRef.current) {
        resumeReadRef.current = false;
        read();
      }
    };
    const onFocus = () => {
      if (document.visibilityState === 'visible' && !pendingRef.current && !accessPausedRef.current) {
        resumeReadRef.current = false;
        read();
      }
    };
    clearPollRef.current = clearTimer;
    refreshRef.current = (manual = false) => read(manual);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    read();
    return () => {
      disposed = true; clearTimer(); readSequenceRef.current += 1; readControllerRef.current?.abort(); readControllerRef.current = null;
      mutationSequenceRef.current += 1; mutationControllerRef.current?.abort(); mutationControllerRef.current = null; pendingRef.current = false;
      readActiveRef.current = false; clearPollRef.current = () => {}; refreshRef.current = () => {};
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  useEffect(() => {
    if (observedOwnIntentRef.current === ownIntentActive) return;
    observedOwnIntentRef.current = ownIntentActive;
    const uncertain = pendingRef.current || mutationUncertainRef.current;
    mutationSequenceRef.current += 1;
    mutationControllerRef.current?.abort(); mutationControllerRef.current = null;
    pendingRef.current = false; setBusy(false);
    readSequenceRef.current += 1; readControllerRef.current?.abort(); readControllerRef.current = null; readActiveRef.current = false;
    setMembers(null); setInvitations([]);
    if (accessPausedRef.current) { setReadState('restricted'); setNotice(null); return; }
    mutationUncertainRef.current = uncertain;
    setReadState(uncertain ? 'uncertain' : 'loading');
    setNotice(uncertain ? { kind: 'error', message: t.actionUncertain } : null);
    if (document.visibilityState === 'visible') refreshRef.current();
    else resumeReadRef.current = true;
  }, [ownIntentActive]);

  const denyAccess = () => {
    accessPausedRef.current = true; retryDeadlineRef.current = 0; resumeReadRef.current = false;
    mutationSequenceRef.current += 1; mutationControllerRef.current?.abort(); mutationControllerRef.current = null;
    pendingRef.current = false; setBusy(false); mutationUncertainRef.current = false;
    clearPollRef.current(); readSequenceRef.current += 1; readActiveRef.current = false;
    readControllerRef.current?.abort(); readControllerRef.current = null;
    setMembers(null); setInvitations([]); setReadState('restricted');
  };
  const beginMutation = () => {
    clearPollRef.current(); readSequenceRef.current += 1; readActiveRef.current = false;
    readControllerRef.current?.abort(); readControllerRef.current = null;
  };
  const finishMutation = (retryAfter?: string | null, uncertain = false) => {
    pendingRef.current = false; setBusy(false);
    if (retryAfter !== undefined) retryDeadlineRef.current = parseRetryAfterDeadline(retryAfter, Date.now());
    if (uncertain) {
      mutationUncertainRef.current = true; setMembers(null); setInvitations([]);
      setReadState('uncertain'); setNotice({ kind: 'error', message: t.actionUncertain });
    } else setReadState('loading');
    if (document.visibilityState === 'visible') refreshRef.current();
    else resumeReadRef.current = true;
  };

  const postWithTimeout = async (url: string, init: RequestInit, controller: AbortController): Promise<Response> => {
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, invitationRequestTimeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (error) {
      if (timedOut) throw new Error('lobby_mutation_timeout');
      throw error;
    } finally {
      window.clearTimeout(timeout);
    }
  };

  const canMutate = readState === 'ready' && Date.now() >= retryDeadlineRef.current;

  const sendInvite = async (targetMemberRef: string) => {
    if (pendingRef.current || !canMutate || !ownIntentActive || document.visibilityState !== 'visible') return;
    pendingRef.current = true; beginMutation(); setBusy(true);
    const sequence = ++mutationSequenceRef.current;
    const controller = new AbortController(); mutationControllerRef.current = controller;
    setNotice(null);
    let retryAfter: string | null | undefined;
    let denied = false;
    try {
      const res = await postWithTimeout(LOBBY_INVITES_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Idempotency-Key': makeIdempotencyKey(),
        },
        body: JSON.stringify({ targetMemberRef, note: inviteNote.trim() || null }),
      }, controller);
      if (sequence !== mutationSequenceRef.current) return;
      if (res.status === 401 || res.status === 403) {
        denied = true; denyAccess(); setNotice({ kind: 'error', message: t.restricted });
      } else if (res.status === 409) {
        setNotice({ kind: 'error', message: t.actionErr });
      } else if (res.status === 429 || res.status === 503) {
        retryAfter = res.headers.get('Retry-After'); setMembers(null); setInvitations([]); setReadState('limited');
        setNotice({ kind: 'error', message: t.limited });
      } else if (!res.ok) {
        setNotice({ kind: 'error', message: t.actionErr });
      } else {
        setNotice({ kind: 'ok', message: t.sentOk });
      }
    } catch {
      if (sequence === mutationSequenceRef.current) { mutationUncertainRef.current = true; setMembers(null); setInvitations([]); setReadState('uncertain'); setNotice({ kind: 'error', message: t.actionUncertain }); }
    } finally {
      if (sequence === mutationSequenceRef.current) {
        mutationControllerRef.current = null;
        if (denied) { pendingRef.current = false; setBusy(false); }
        else finishMutation(retryAfter, mutationUncertainRef.current);
      }
    }
  };

  const respondInvite = async (invitation: LobbyInvitationDto, action: 'accept' | 'decline' | 'cancel') => {
    if (pendingRef.current || !canMutate || document.visibilityState !== 'visible') return;
    pendingRef.current = true; beginMutation(); setBusy(true);
    const sequence = ++mutationSequenceRef.current;
    const controller = new AbortController(); mutationControllerRef.current = controller;
    setNotice(null);
    let retryAfter: string | null | undefined;
    let denied = false;
    try {
      const res = await postWithTimeout(`${LOBBY_INVITES_PATH}/${encodeURIComponent(invitation.id)}/respond`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ expectedRevision: invitation.revision, action }),
      }, controller);
      if (sequence !== mutationSequenceRef.current) return;
      if (res.status === 401 || res.status === 403) {
        denied = true; denyAccess(); setNotice({ kind: 'error', message: t.restricted });
      } else if (res.status === 409) {
        setNotice({ kind: 'error', message: t.actionErr });
      } else if (res.status === 429 || res.status === 503) {
        retryAfter = res.headers.get('Retry-After'); setMembers(null); setInvitations([]); setReadState('limited');
        setNotice({ kind: 'error', message: t.limited });
      } else if (!res.ok) {
        setNotice({ kind: 'error', message: t.actionErr });
      } else {
        setNotice({ kind: 'ok', message: t.updatedOk });
      }
    } catch {
      if (sequence === mutationSequenceRef.current) { mutationUncertainRef.current = true; setMembers(null); setInvitations([]); setReadState('uncertain'); setNotice({ kind: 'error', message: t.actionUncertain }); }
    } finally {
      if (sequence === mutationSequenceRef.current) {
        mutationControllerRef.current = null;
        if (denied) { pendingRef.current = false; setBusy(false); }
        else finishMutation(retryAfter, mutationUncertainRef.current);
      }
    }
  };

  if (readState === 'loading' && members === null) return <p className="community-life__note" role="status">{t.loading}</p>;
  if (readState === 'restricted') return <div className="cl-lobby-group">
    <p className="community-life__note" role="status">{t.restricted}</p>
    <button type="button" className="button quiet" onClick={() => { setReadState('loading'); refreshRef.current(true); }}>{t.retry}</button>
  </div>;
  if (readState === 'error' && members === null) return <div className="cl-lobby-group">
    <p className="community-life__note" role="status">{t.readError}</p>
    <button type="button" className="button quiet" onClick={() => { setReadState('loading'); refreshRef.current(true); }}>{t.retry}</button>
  </div>;
  if (readState === 'uncertain' && members === null) return <div className="cl-lobby-group">
    <p className="cl-feedback is-error" role="alert">{t.actionUncertain}</p>
    <button type="button" className="button quiet" disabled={Date.now() < retryDeadlineRef.current} onClick={() => { setReadState('loading'); refreshRef.current(true); }}>{t.retry}</button>
  </div>;
  if (members === null) return <div className="cl-lobby-group">
    <p className="community-life__note" role="status">{t.limited}</p>
    <button type="button" className="button quiet" disabled={Date.now() < retryDeadlineRef.current} onClick={() => { setReadState('loading'); refreshRef.current(true); }}>{t.retry}</button>
  </div>;

  return (
    <div className="cl-lobby-group">
      {readState === 'limited' && <p className="community-life__note" role="status">{t.limited}</p>}
      {readState === 'error' && <p className="community-life__note" role="status">{t.readError}</p>}
      {notice && (
        <p className={`cl-feedback ${notice.kind === 'error' ? 'is-error' : 'is-ok'}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          {notice.message}
        </p>
      )}
      <section className="cl-lobby-block" aria-label={t.activeHeading}>
        <h4>{t.activeHeading} ({members.length})</h4>
        {ownIntentActive && members.some(m => !m.isSelf) && (
          <label className="cl-meta-line">
            {t.inviteNote}
            <input type="text" maxLength={160} value={inviteNote} placeholder={t.inviteNotePlaceholder}
              onChange={event => setInviteNote(event.currentTarget.value)} />
          </label>
        )}
        {members.length === 0 ? (
          <p className="community-life__note">{t.emptyActive}</p>
        ) : (
          <ul className="cl-lobby-list">
            {members.map(member => (
              <li key={member.memberRef} className="cl-lobby-row">
                <div>
                  <strong>{member.nickname}</strong>{' '}
                  <span className="cl-meta-line">{member.role}{member.isSelf ? ` · ${t.youTag}` : ''}</span>
                </div>
                {!member.isSelf && ownIntentActive && (
                  <button type="button" className="button quiet" disabled={busy || !canMutate} onClick={() => void sendInvite(member.memberRef)}>
                    {busy ? t.inviting : t.invite}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!ownIntentActive && members.some(m => !m.isSelf) && (
          <p className="community-life__note">{t.activateToInvite}</p>
        )}
      </section>

      {invitations.length > 0 && (
        <section className="cl-lobby-block" aria-label={t.invitationsHeading}>
          <h4>{t.invitationsHeading}</h4>
          <ul className="cl-lobby-list">
            {invitations.map(inv => (
              <li key={inv.id} className="cl-lobby-row">
                <div>
                  <strong>{inv.counterpartyNickname}</strong>{' '}
                  <span className="cl-meta-line">
                    {inv.direction === 'incoming' ? t.incoming : t.outgoing} · {t.status[inv.status]}
                  </span>
                  {inv.note && <p className="community-life__note"><span className="cl-meta-line">{t.note}:</span> {inv.note}</p>}
                </div>
                {inv.status === 'pending' && inv.direction === 'incoming' && (
                  <div className="cl-item-actions">
                    <button type="button" className="button primary" disabled={busy || !canMutate} onClick={() => void respondInvite(inv, 'accept')}>
                      {t.accept}
                    </button>
                    <button type="button" className="button quiet" disabled={busy || !canMutate} onClick={() => void respondInvite(inv, 'decline')}>
                      {t.decline}
                    </button>
                  </div>
                )}
                {inv.status === 'pending' && inv.direction === 'outgoing' && (
                  <button type="button" className="button quiet" disabled={busy || !canMutate} onClick={() => void respondInvite(inv, 'cancel')}>
                    {t.cancel}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
