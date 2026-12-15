import React, { useEffect, useRef, useState } from 'react';

type Locale = 'ru' | 'uk' | 'en';
type PanelState = 'checking' | 'hidden' | 'ready' | 'confirm' | 'submitting' | 'sync-error' | 'complete';

const copy = {
  ru: {
    title: 'Контекстное действие · синтетический контур',
    scope: 'Действие доступно только для фиксированной синтетической цели, выбранной сервером. Оно не относится к произвольным строкам ростера.',
    target: 'Фиксированную синтетическую цель выбирает сервер.',
    action: 'Удалить синтетическую цель',
    confirmTitle: 'Подтвердить синтетическое удаление?',
    confirmBody: 'Сервер повторно проверит разрешение и выберет фиксированную цель. Реальные участники не затрагиваются.',
    confirm: 'Подтвердить', cancel: 'Отмена', working: 'Проверяем разрешение…',
    done: 'Сервер подтвердил операцию. Синтетический ростер обновлён; действие больше недоступно.',
    syncError: 'Операция подтверждена сервером, но основной ростер не удалось обновить. Состояние синхронизации не подтверждено.',
    retrySync: 'Повторить обновление ростера',
  },
  uk: {
    title: 'Контекстна дія · синтетичний контур',
    scope: 'Дія доступна лише для фіксованої синтетичної цілі, яку обирає сервер. Вона не стосується довільних рядків ростеру.',
    target: 'Фіксовану синтетичну ціль обирає сервер.',
    action: 'Видалити синтетичну ціль',
    confirmTitle: 'Підтвердити синтетичне видалення?',
    confirmBody: 'Сервер повторно перевірить дозвіл і вибере фіксовану ціль. Реальні учасники не зачіпаються.',
    confirm: 'Підтвердити', cancel: 'Скасувати', working: 'Перевіряємо дозвіл…',
    done: 'Сервер підтвердив операцію. Синтетичний ростер оновлено; дія більше недоступна.',
    syncError: 'Операцію підтверджено сервером, але основний ростер не вдалося оновити. Синхронізацію не підтверджено.',
    retrySync: 'Повторити оновлення ростеру',
  },
  en: {
    title: 'Context action · synthetic scope',
    scope: 'Available only for the fixed synthetic target selected by the server. It is not attached to arbitrary roster rows.',
    target: 'The server selects the fixed synthetic target.',
    action: 'Remove synthetic target',
    confirmTitle: 'Confirm synthetic removal?',
    confirmBody: 'The server will recheck authorization and choose its fixed target. Real members are not affected.',
    confirm: 'Confirm', cancel: 'Cancel', working: 'Rechecking authorization…',
    done: 'The server confirmed the operation. The synthetic roster was refreshed; the action is no longer available.',
    syncError: 'The server confirmed the operation, but the main roster could not be refreshed. Synchronization is unconfirmed.',
    retrySync: 'Retry roster refresh',
  },
} as const;

const readinessPath = '/__synthetic/identity/operations/member-remove/readiness';
const operationPath = '/__synthetic/identity/operations';

function isReadiness(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).length === 3 && item.operation === 'memberRemove'
    && item.applicable === true && item.procedureConfirmed === true;
}

async function readReadiness(signal?: AbortSignal): Promise<boolean> {
  const response = await fetch(readinessPath, { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, ...(signal ? { signal } : {}) });
  if (!response.ok) return false;
  return isReadiness(await response.json());
}

export function MemberRemovalAdmin({ locale, onRefreshRoster }: { locale: Locale; onRefreshRoster: () => Promise<number | null> }) {
  const t = copy[locale];
  const [state, setState] = useState<PanelState>('checking');
  const actionRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);

  const clear = () => { setState('hidden'); };

  useEffect(() => {
    const controller = new AbortController();
    void readReadiness(controller.signal).then(ready => {
      if (controller.signal.aborted) return;
      setState(ready ? 'ready' : 'hidden');
    }).catch(() => {
      if (!controller.signal.aborted) clear();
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
      setState('submitting');
      if (await onRefreshRoster() === null) { setState('sync-error'); return; }
      setState('complete');
    } catch { clear(); }
    finally { inFlight.current = false; }
  };

  const retryRosterSync = async () => {
    if (inFlight.current || state !== 'sync-error') return;
    inFlight.current = true;
    setState('submitting');
    try { setState(await onRefreshRoster() === null ? 'sync-error' : 'complete'); }
    catch { setState('sync-error'); }
    finally { inFlight.current = false; }
  };

  if (state === 'checking' || state === 'hidden') return null;
  return <section className="matches-panel member-removal-admin" aria-labelledby="member-removal-heading" data-testid="member-removal-admin">
    <div className="panel-head"><div><h2 id="member-removal-heading">{t.title}</h2><span className="panel-note">{locale === 'en' ? 'Local fixture only' : locale === 'uk' ? 'Лише локальна фікстура' : 'Только локальная фикстура'}</span></div></div>
    {state === 'complete' ? <p className="member-removal-status" role="status">{t.done}</p> : state === 'sync-error' ? <div className="member-removal-status" role="alert"><p>{t.syncError}</p><button className="button quiet" type="button" onClick={() => void retryRosterSync()}>{t.retrySync}</button></div> : state === 'submitting' ? <p className="member-removal-status" role="status">{t.working}</p> : <>
      <p className="member-removal-scope">{t.scope}</p>
      <p className="member-removal-scope">{t.target}</p>
      {state === 'ready' && <button className="button quiet member-removal-action" type="button" ref={actionRef} onClick={() => setState('confirm')}>{t.action}</button>}
      {state === 'confirm' && <div className="member-removal-confirm" role="alertdialog" aria-labelledby="member-removal-confirm-title" aria-describedby="member-removal-confirm-body" onKeyDown={event => { if (event.key === 'Escape') cancelConfirmation(); }}>
        <h3 id="member-removal-confirm-title">{t.confirmTitle}</h3><p id="member-removal-confirm-body">{t.confirmBody}</p>
        <div className="member-removal-controls"><button className="button quiet" type="button" onClick={cancelConfirmation}>{t.cancel}</button><button className="button primary" type="button" ref={confirmRef} onClick={() => void confirm()}>{t.confirm}</button></div>
      </div>}
    </>}
  </section>;
}
