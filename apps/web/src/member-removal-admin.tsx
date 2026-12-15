import React, { useEffect, useRef, useState } from 'react';

type Locale = 'ru' | 'uk' | 'en';
type Target = { nickname: string; role: string };
type PanelState = 'checking' | 'hidden' | 'ready' | 'confirm' | 'submitting' | 'complete' | 'inactive';

const copy = {
  ru: {
    title: 'Контекстное действие · синтетический контур',
    scope: 'Действие доступно только для фиксированной синтетической цели, выбранной сервером. Оно не относится к произвольным строкам ростера.',
    target: 'Серверная синтетическая цель',
    action: 'Удалить синтетическую цель',
    confirmTitle: 'Подтвердить синтетическое удаление?',
    confirmBody: 'Сервер повторно проверит разрешение и выберет фиксированную цель. Реальные участники не затрагиваются.',
    confirm: 'Подтвердить', cancel: 'Отмена', working: 'Проверяем разрешение…',
    done: 'Сервер подтвердил операцию. Синтетический ростер обновлён; действие больше недоступно.',
    inactive: 'Синтетической цели нет в текущем разрешённом ростере. Действие недоступно.',
  },
  uk: {
    title: 'Контекстна дія · синтетичний контур',
    scope: 'Дія доступна лише для фіксованої синтетичної цілі, яку обирає сервер. Вона не стосується довільних рядків ростеру.',
    target: 'Серверна синтетична ціль',
    action: 'Видалити синтетичну ціль',
    confirmTitle: 'Підтвердити синтетичне видалення?',
    confirmBody: 'Сервер повторно перевірить дозвіл і вибере фіксовану ціль. Реальні учасники не зачіпаються.',
    confirm: 'Підтвердити', cancel: 'Скасувати', working: 'Перевіряємо дозвіл…',
    done: 'Сервер підтвердив операцію. Синтетичний ростер оновлено; дія більше недоступна.',
    inactive: 'Синтетичної цілі немає в поточному дозволеному ростері. Дія недоступна.',
  },
  en: {
    title: 'Context action · synthetic scope',
    scope: 'Available only for the fixed synthetic target selected by the server. It is not attached to arbitrary roster rows.',
    target: 'Server-selected synthetic target',
    action: 'Remove synthetic target',
    confirmTitle: 'Confirm synthetic removal?',
    confirmBody: 'The server will recheck authorization and choose its fixed target. Real members are not affected.',
    confirm: 'Confirm', cancel: 'Cancel', working: 'Rechecking authorization…',
    done: 'The server confirmed the operation. The synthetic roster was refreshed; the action is no longer available.',
    inactive: 'The synthetic target is absent from the currently authorized roster. The action is unavailable.',
  },
} as const;

const readinessPath = '/__synthetic/identity/operations/member-remove/readiness';
const rosterPath = '/__synthetic/identity/roster';
const operationPath = '/__synthetic/identity/operations';

function isReadiness(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).length === 3 && item.operation === 'memberRemove'
    && item.applicable === true && item.procedureConfirmed === true;
}

type TargetRead = { status: 'ok'; target: Target | null } | { status: 'unavailable' };
async function readFixedTarget(signal?: AbortSignal): Promise<TargetRead> {
  const response = await fetch(rosterPath, { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, ...(signal ? { signal } : {}) });
  if (!response.ok) return { status: 'unavailable' };
  let body: unknown;
  try { body = await response.json(); } catch { return { status: 'unavailable' }; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 'unavailable' };
  const items = (body as Record<string, unknown>).items;
  if (!Array.isArray(items)) return { status: 'unavailable' };
  const matches = items.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item)
    && item.nickname === 'Synthetic Removal Target' && item.role === 'Member');
  if (matches.length > 1) return { status: 'unavailable' };
  if (matches.length === 0) return { status: 'ok', target: null };
  return { status: 'ok', target: { nickname: String(matches[0]!.nickname), role: String(matches[0]!.role) } };
}

async function readReadiness(signal?: AbortSignal): Promise<boolean> {
  const response = await fetch(readinessPath, { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, ...(signal ? { signal } : {}) });
  if (!response.ok) return false;
  return isReadiness(await response.json());
}

export function MemberRemovalAdmin({ locale }: { locale: Locale }) {
  const t = copy[locale];
  const [state, setState] = useState<PanelState>('checking');
  const [target, setTarget] = useState<Target | null>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);

  const clear = () => { setTarget(null); setState('hidden'); };

  const checkAvailability = async (signal?: AbortSignal) => {
    try {
      const roster = await readFixedTarget(signal);
      if (roster.status !== 'ok') return null;
      if (!roster.target) return { state: 'inactive' as const };
      if (!await readReadiness(signal)) return null;
      return { state: 'ready' as const, target: roster.target };
    } catch { return null; }
  };

  useEffect(() => {
    const controller = new AbortController();
    void checkAvailability(controller.signal).then(value => {
      if (controller.signal.aborted) return;
      if (!value) { clear(); return; }
      if (value.state === 'inactive') { setTarget(null); setState('inactive'); return; }
      setTarget(value.target); setState('ready');
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (state === 'confirm') confirmRef.current?.focus();
  }, [state]);

  const cancelConfirmation = () => {
    setState('ready');
    requestAnimationFrame(() => actionRef.current?.focus());
  };

  const confirm = async () => {
    if (inFlight.current || state !== 'confirm') return;
    inFlight.current = true;
    setState('submitting');
    try {
      // Recheck immediately before mutation. Any denial, revocation, malformed, or unknown response fails closed.
      if (!await readReadiness()) { clear(); return; }
      const currentRoster = await readFixedTarget();
      const currentTarget = currentRoster.status === 'ok' ? currentRoster.target : null;
      if (!currentTarget || currentTarget.nickname !== target?.nickname || currentTarget.role !== target?.role) { clear(); return; }
      const response = await fetch(operationPath, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ operation: 'memberRemove' }),
      });
      if (!response.ok) { clear(); return; }
      const body: unknown = await response.json();
      if (!body || typeof body !== 'object' || Array.isArray(body)) { clear(); return; }
      const result = body as Record<string, unknown>;
      if (Object.keys(result).length !== 2 || result.status !== 'committed' || result.operation !== 'memberRemove') { clear(); return; }
      const refreshed = await readFixedTarget();
      if (refreshed.status !== 'ok' || refreshed.target) { clear(); return; }
      setTarget(null);
      setState('complete');
    } catch { clear(); }
    finally { inFlight.current = false; }
  };

  if (state === 'checking' || state === 'hidden') return null;
  return <section className="matches-panel member-removal-admin" aria-labelledby="member-removal-heading" data-testid="member-removal-admin">
    <div className="panel-head"><div><h2 id="member-removal-heading">{t.title}</h2><span className="panel-note">{locale === 'en' ? 'Local fixture only' : locale === 'uk' ? 'Лише локальна фікстура' : 'Только локальная фикстура'}</span></div></div>
    {state === 'complete' ? <p className="member-removal-status" role="status">{t.done}</p> : state === 'inactive' ? <p className="member-removal-status" role="status">{t.inactive}</p> : <>
      <p className="member-removal-scope">{t.scope}</p>
      {target && <div className="member-removal-target"><span>{t.target}</span><strong>{target.nickname}</strong><small>{target.role}</small></div>}
      {state === 'ready' && <button className="button quiet member-removal-action" type="button" ref={actionRef} onClick={() => setState('confirm')}>{t.action}</button>}
      {state === 'confirm' && <div className="member-removal-confirm" role="alertdialog" aria-labelledby="member-removal-confirm-title" aria-describedby="member-removal-confirm-body" onKeyDown={event => { if (event.key === 'Escape') cancelConfirmation(); }}>
        <h3 id="member-removal-confirm-title">{t.confirmTitle}</h3><p id="member-removal-confirm-body">{t.confirmBody}</p>
        <div className="member-removal-controls"><button className="button quiet" type="button" onClick={cancelConfirmation}>{t.cancel}</button><button className="button primary" type="button" ref={confirmRef} onClick={() => void confirm()}>{t.confirm}</button></div>
      </div>}
      {state === 'submitting' && <p className="member-removal-status" role="status">{t.working}</p>}
    </>}
  </section>;
}
