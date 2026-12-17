import React, { useEffect, useState } from 'react';
import type { Locale } from './community-life-model.mjs';
import type {
  LobbyActiveMemberDto,
  LobbyInvitationDto,
} from '../../../../packages/contracts/src/community-lobby-http.ts';
import { isCommunityLobbyActiveResponse } from '../../../../modules/community/src/community-lobby-group.ts';

const LOBBY_ACTIVE_PATH = '/api/community-life/lobby/active';
const LOBBY_INVITES_PATH = '/api/community-life/lobby/invitations';

const copy = {
  ru: {
    activeHeading: 'Ищут игру сейчас',
    emptyActive: 'Сейчас в MAD Lobby нет других активных участников.',
    youTag: 'Вы',
    invite: 'Пригласить',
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
    actionErr: 'Не удалось обновить приглашение.',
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
    actionErr: 'Не вдалося оновити запрошення.',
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
    actionErr: 'Could not update invitation.',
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
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; message: string } | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(LOBBY_ACTIVE_PATH, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setMembers(null);
          return;
        }
        const body: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (isCommunityLobbyActiveResponse(body)) {
          setMembers(body.activeMembers);
          setInvitations(body.invitations);
        } else {
          setMembers(null);
        }
      } catch {
        if (!controller.signal.aborted) setMembers(null);
      }
    })();
    return () => controller.abort();
  }, [ownIntentActive, refreshTick]);

  if (members === null) return null;

  const sendInvite = async (targetMemberRef: string) => {
    if (busy || !ownIntentActive) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(LOBBY_INVITES_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Idempotency-Key': makeIdempotencyKey(),
        },
        body: JSON.stringify({ targetMemberRef }),
      });
      if (!res.ok) {
        setNotice({ kind: 'error', message: t.actionErr });
      } else {
        setNotice({ kind: 'ok', message: t.sentOk });
        setRefreshTick(n => n + 1);
      }
    } catch {
      setNotice({ kind: 'error', message: t.actionErr });
    } finally {
      setBusy(false);
    }
  };

  const respondInvite = async (invitation: LobbyInvitationDto, action: 'accept' | 'decline' | 'cancel') => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`${LOBBY_INVITES_PATH}/${encodeURIComponent(invitation.id)}/respond`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ expectedRevision: invitation.revision, action }),
      });
      if (!res.ok) {
        setNotice({ kind: 'error', message: t.actionErr });
      } else {
        setNotice({ kind: 'ok', message: t.updatedOk });
        setRefreshTick(n => n + 1);
      }
    } catch {
      setNotice({ kind: 'error', message: t.actionErr });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cl-lobby-group">
      {notice && (
        <p className={`cl-feedback ${notice.kind === 'error' ? 'is-error' : 'is-ok'}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          {notice.message}
        </p>
      )}
      <section className="cl-lobby-block" aria-label={t.activeHeading}>
        <h4>{t.activeHeading} ({members.length})</h4>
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
                  <button type="button" className="button quiet" disabled={busy} onClick={() => void sendInvite(member.memberRef)}>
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
                </div>
                {inv.status === 'pending' && inv.direction === 'incoming' && (
                  <div className="cl-item-actions">
                    <button type="button" className="button primary" disabled={busy} onClick={() => void respondInvite(inv, 'accept')}>
                      {t.accept}
                    </button>
                    <button type="button" className="button quiet" disabled={busy} onClick={() => void respondInvite(inv, 'decline')}>
                      {t.decline}
                    </button>
                  </div>
                )}
                {inv.status === 'pending' && inv.direction === 'outgoing' && (
                  <button type="button" className="button quiet" disabled={busy} onClick={() => void respondInvite(inv, 'cancel')}>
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
