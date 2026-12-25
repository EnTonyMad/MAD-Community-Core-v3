import React, { useEffect, useRef, useState } from 'react';

type Locale = 'ru' | 'uk' | 'en';
type State = 'checking' | 'hidden' | 'ready' | 'confirm' | 'submitting' | 'denied' | 'sync-error' | 'complete' | 'uncertain' | 'reconciled';

const copy = {
  ru: {
    title: 'Приём участника · синтетический контур',
    scope: 'Сервер сам выбирает фиксированную синтетическую цель. Перед изменением он проверяет роль President и процедуру admission; клиент передаёт только тип операции.',
    procedure: 'Процедурное свидетельство создаёт только локальная тестовая фикстура; это не реальное голосование или приём участника.',
    action: 'Принять синтетического участника',
    confirmTitle: 'Подтвердить приём?',
    confirmBody: 'Сервер повторно проверит полномочия и процедурное свидетельство. Клиент не задаёт цель или роль.',
    confirm: 'Подтвердить', cancel: 'Отмена', working: 'Сервер обрабатывает операцию…',
    done: 'Сервер подтвердил приём, и основной ростер вырос на одного участника.',
    denied: 'Сервер отказал в операции. Основной ростер перечитан; операция не подтверждена.',
    syncError: 'Сервер подтвердил операцию, но ожидаемое изменение счётчика основного ростера не подтверждено.',
    retrySync: 'Повторить только чтение ростера',
    uncertain: 'Ответ сервера не подтверждён. Ростер перечитан; повторная мутация не отправлялась.',
    retryRead: 'Сверить ростер (только чтение)',
    reconciled: 'Ростер повторно загружен. Ответ операции по-прежнему не подтверждён; мутация не повторялась.',
  },
  uk: {
    title: 'Прийом учасника · синтетичний контур',
    scope: 'Сервер сам обирає фіксовану синтетичну ціль. Перед зміною він перевіряє роль President і процедуру admission; клієнт передає лише тип операції.',
    procedure: 'Процедурне свідчення створює лише локальна тестова фікстура; це не реальне голосування чи прийом учасника.',
    action: 'Прийняти синтетичного учасника',
    confirmTitle: 'Підтвердити прийом?',
    confirmBody: 'Сервер повторно перевірить повноваження та процедурне свідчення. Клієнт не задає ціль або роль.',
    confirm: 'Підтвердити', cancel: 'Скасувати', working: 'Сервер обробляє операцію…',
    done: 'Сервер підтвердив прийом, і основний ростер виріс на одного учасника.',
    denied: 'Сервер відмовив в операції. Основний ростер перечитано; операцію не підтверджено.',
    syncError: 'Сервер підтвердив операцію, але очікувану зміну лічильника основного ростеру не підтверджено.',
    retrySync: 'Повторити лише читання ростеру',
    uncertain: 'Відповідь сервера не підтверджено. Ростер перечитано; повторну мутацію не надсилали.',
    retryRead: 'Звірити ростер (лише читання)',
    reconciled: 'Ростер повторно завантажено. Відповідь операції все ще не підтверджено; мутацію не повторювали.',
  },
  en: {
    title: 'Member admission · synthetic scope',
    scope: 'The server selects the fixed synthetic target. It checks the President role and admission procedure; the client sends only the operation type.',
    procedure: 'Procedure evidence is created only by the local test fixture; this is not a real vote or member admission.',
    action: 'Admit synthetic member',
    confirmTitle: 'Confirm admission?',
    confirmBody: 'The server will recheck permission and procedure evidence. The client does not choose a target or role.',
    confirm: 'Confirm', cancel: 'Cancel', working: 'Server is processing the operation…',
    done: 'The server confirmed admission and the primary roster increased by one member.',
    denied: 'The server refused the operation. The primary roster was refreshed; the operation is unconfirmed.',
    syncError: 'The server confirmed the operation, but the expected primary-roster count change was not confirmed.',
    retrySync: 'Retry roster read only',
    uncertain: 'The server response was not confirmed. The roster was refreshed; no mutation was retried.',
    retryRead: 'Reconcile roster (read only)',
    reconciled: 'The roster was reloaded. The operation response remains unconfirmed; no mutation was retried.',
  },
} as const;

const sessionPath = '/__synthetic/identity/session';
const operationPath = '/__synthetic/identity/operations';

function isActiveSession(value: unknown): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === 1 && (value as Record<string, unknown>).status === 'active';
}

export function MemberAdmissionAdmin({ locale, rosterCount, rosterReady, onRefreshRoster }: {
  locale: Locale;
  rosterCount: number;
  rosterReady: boolean;
  onRefreshRoster: () => Promise<number | null>;
}) {
  const t = copy[locale];
  const [state, setState] = useState<State>('checking');
  const actionRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const baselineCount = useRef<number | null>(null);
  const expectedCount = useRef<number | null>(null);
  const committed = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(sessionPath, { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal: controller.signal })
      .then(async response => response.ok && isActiveSession(await response.json()))
      .then(active => { if (!controller.signal.aborted) setState(active ? 'ready' : 'hidden'); })
      .catch(() => { if (!controller.signal.aborted) setState('hidden'); });
    return () => controller.abort();
  }, []);

  useEffect(() => { if (state === 'confirm') confirmRef.current?.focus(); }, [state]);

  const cancelConfirmation = () => {
    setState('ready');
    requestAnimationFrame(() => actionRef.current?.focus());
  };

  const refreshOnly = async () => {
    if (inFlight.current || state !== 'sync-error' || expectedCount.current === null) return;
    inFlight.current = true;
    setState('submitting');
    try {
      const count = await onRefreshRoster();
      if (committed.current && count === expectedCount.current) setState('complete');
      else setState('sync-error');
    } catch { setState('sync-error'); }
    finally { inFlight.current = false; }
  };

  const reconcileReadOnly = async () => {
    if (inFlight.current || (state !== 'denied' && state !== 'uncertain')) return;
    inFlight.current = true;
    setState('submitting');
    try {
      if (await onRefreshRoster() === null) setState('uncertain');
      else setState('reconciled');
    } catch { setState('uncertain'); }
    finally { inFlight.current = false; }
  };

  const confirm = async () => {
    if (inFlight.current || state !== 'confirm') return;
    inFlight.current = true;
    setState('submitting');
    try {
      const response = await fetch(operationPath, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ operation: 'memberAdmit' }),
      });
      if (!response.ok) {
        try { await onRefreshRoster(); } catch { /* the roster view reports read denial or failure */ }
        setState('denied');
        return;
      }
      const body: unknown = await response.json();
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        setState('uncertain');
        try { await onRefreshRoster(); } catch { /* read only; do not repeat an unknown mutation */ }
        return;
      }
      const result = body as Record<string, unknown>;
      if (Object.keys(result).length !== 2 || result.status !== 'committed' || result.operation !== 'memberAdmit') {
        setState('uncertain');
        try { await onRefreshRoster(); } catch { /* read only; do not repeat an unknown mutation */ }
        return;
      }
      committed.current = true;
      expectedCount.current = (baselineCount.current ?? rosterCount) + 1;
      const refreshedCount = await onRefreshRoster();
      setState(refreshedCount === expectedCount.current ? 'complete' : 'sync-error');
    } catch {
      setState('uncertain');
      try { await onRefreshRoster(); } catch { /* do not repeat a mutation after an unknown response */ }
    } finally { inFlight.current = false; }
  };

  if (state === 'checking' || state === 'hidden') return null;
  return <section className="matches-panel member-admission-admin" aria-labelledby="member-admission-heading" data-testid="member-admission-admin">
    <div className="panel-head"><div><h2 id="member-admission-heading">{t.title}</h2><span className="panel-note">{locale === 'en' ? 'Local fixture only' : locale === 'uk' ? 'Лише локальна фікстура' : 'Только локальная фикстура'}</span></div></div>
    <p className="member-removal-scope">{t.scope}</p>
    <p className="member-removal-scope">{t.procedure}</p>
    {state === 'ready' && rosterReady && <button className="button quiet member-removal-action" type="button" ref={actionRef} onClick={() => { baselineCount.current = rosterCount; setState('confirm'); }}>{t.action}</button>}
    {state === 'confirm' && <div className="member-removal-confirm" role="alertdialog" aria-labelledby="member-admission-confirm-title" aria-describedby="member-admission-confirm-body" onKeyDown={event => { if (event.key === 'Escape') cancelConfirmation(); }}>
      <h3 id="member-admission-confirm-title">{t.confirmTitle}</h3><p id="member-admission-confirm-body">{t.confirmBody}</p>
      <div className="member-removal-controls"><button className="button quiet" type="button" onClick={cancelConfirmation}>{t.cancel}</button><button className="button primary" type="button" ref={confirmRef} onClick={() => void confirm()}>{t.confirm}</button></div>
    </div>}
    {state === 'submitting' && <p className="member-removal-status" role="status">{t.working}</p>}
    {state === 'complete' && <p className="member-removal-status" role="status">{t.done}</p>}
    {state === 'denied' && <div className="member-removal-status" role="status"><p>{t.denied}</p><button className="button quiet" type="button" onClick={() => void reconcileReadOnly()}>{t.retryRead}</button></div>}
    {state === 'sync-error' && <div className="member-removal-status" role="alert"><p>{t.syncError}</p><button className="button quiet" type="button" onClick={() => void refreshOnly()}>{t.retrySync}</button></div>}
    {state === 'uncertain' && <div className="member-removal-status" role="alert"><p>{t.uncertain}</p><button className="button quiet" type="button" onClick={() => void reconcileReadOnly()}>{t.retryRead}</button></div>}
    {state === 'reconciled' && <p className="member-removal-status" role="status">{t.reconciled}</p>}
  </section>;
}
