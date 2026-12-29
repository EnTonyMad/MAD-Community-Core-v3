import React from 'react';

export type SteamJourneyState = 'checking' | 'authorized' | 'unauthenticated' | 'denied' | 'worker-unavailable' | 'error';
type Locale = 'ru' | 'uk' | 'en';

const copy: Record<Locale, { title: string; action: string; logout: string; logoutPending: string; logoutError: string; archive: string; next: string; checking: string; authorized: string; unauthenticated: string; denied: string; unavailable: string; error: string }> = {
  ru: {
    title: 'Доступ к архиву и профилю', action: 'Войти через Steam', logout: 'Выйти из MAD', logoutPending: 'Завершаем сессию…', logoutError: 'Сервер не подтвердил выход. Повторите попытку.', archive: 'Открыть архив',
    next: 'После возврата с сервера откройте доступные матчи в архиве.',
    checking: 'Проверяем доступ через текущий серверный запрос.',
    authorized: 'Сервер вернул разрешённые данные. Источник хранения клиенту не сообщается.',
    unauthenticated: 'Сессия отсутствует или истекла. Войдите через Steam, чтобы запросить доступ.',
    denied: 'Сервер отказал в доступе (401/403). Защищённые данные очищены.',
    unavailable: 'Worker недоступен или не сконфигурирован для чтения (503 service_unavailable). Защищённые данные очищены.',
    error: 'Не удалось подтвердить доступ. Защищённые данные скрыты.',
  },
  uk: {
    title: 'Доступ до архіву й профілю', action: 'Увійти через Steam', logout: 'Вийти з MAD', logoutPending: 'Завершуємо сесію…', logoutError: 'Сервер не підтвердив вихід. Спробуйте ще раз.', archive: 'Відкрити архів',
    next: 'Після повернення із сервера відкрийте доступні матчі в архіві.',
    checking: 'Перевіряємо доступ поточним серверним запитом.',
    authorized: 'Сервер повернув дозволені дані. Джерело зберігання клієнту не повідомляється.',
    unauthenticated: 'Сесії немає або її термін минув. Увійдіть через Steam, щоб запросити доступ.',
    denied: 'Сервер відмовив у доступі (401/403). Захищені дані очищено.',
    unavailable: 'Worker недоступний або не сконфігурований для читання (503 service_unavailable). Захищені дані очищено.',
    error: 'Не вдалося підтвердити доступ. Захищені дані приховано.',
  },
  en: {
    title: 'Archive and profile access', action: 'Sign in with Steam', logout: 'Sign out of MAD', logoutPending: 'Signing out…', logoutError: 'The server did not confirm sign out. Try again.', archive: 'Open archive',
    next: 'After returning from the server, open the available matches in the archive.',
    checking: 'Checking access through the current server request.',
    authorized: 'The server returned permitted data. The storage source is not exposed to the client.',
    unauthenticated: 'No active session was found. Sign in with Steam to request access.',
    denied: 'The server denied access (401/403). Protected data was cleared.',
    unavailable: 'The Worker is unavailable or not configured for reads (503 service_unavailable). Protected data was cleared.',
    error: 'Access could not be confirmed. Protected data is hidden.',
  },
};
const LOGOUT_REQUEST_TIMEOUT_MS = 8_000;

const stateText = (locale: Locale, state: SteamJourneyState) => {
  const t = copy[locale];
  return state === 'authorized' ? t.authorized : state === 'unauthenticated' ? t.unauthenticated : state === 'denied' ? t.denied
    : state === 'worker-unavailable' ? t.unavailable : state === 'error' ? t.error : t.checking;
};

function trustedSteamPaths(): { start: string; logout: string | null } | null {
  const element = document.getElementById('mad-runtime-bootstrap');
  if (!(element instanceof HTMLScriptElement) || element.type !== 'application/json') return null;
  try {
    const config: unknown = JSON.parse(element.textContent ?? '');
    if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
    const configValue = config as Record<string, unknown>;
    const start = configValue.steamStartPath;
    const safePath = (path: unknown): path is string => {
      if (typeof path !== 'string' || path.length === 0 || path.length >= 256
        || !path.startsWith('/') || path.startsWith('//') || /[?#\\\u0000-\u001f\u007f-\u009f]/.test(path)) return false;
      const target = new URL(path, window.location.origin);
      return target.origin === window.location.origin && decodeURI(target.pathname) === path && !target.search && !target.hash;
    };
    if (!safePath(start)) return null;
    const logout = safePath(configValue.steamLogoutPath) ? configValue.steamLogoutPath : null;
    return { start, logout };
  } catch {
    return null;
  }
}

/**
 * Worker shell contract: before the app module, emit
 * `<script id="mad-runtime-bootstrap" type="application/json">{"steamStartPath":"/auth/steam/start","steamLogoutPath":"/auth/steam/logout"}</script>`.
 * JSON must be HTML-safe (`<` escaped as `\u003c`). Static Preview HTML has no config and stays inert.
 */
export function SteamJourneyEntry({ locale, state, home = false, onLogoutUncertain }: { locale: Locale; state?: SteamJourneyState; home?: boolean; onLogoutUncertain?: () => unknown | Promise<unknown> }) {
  const t = copy[locale];
  const paths = trustedSteamPaths();
  const [logoutPending, setLogoutPending] = React.useState(false);
  const [logoutError, setLogoutError] = React.useState(false);
  // Static Preview has no trusted server bootstrap, so it must expose no sign-in action.
  if (!paths) return null;
  const signOut = async () => {
    if (!paths.logout || logoutPending) return;
    setLogoutPending(true);
    setLogoutError(false);
    const controller = new AbortController();
    let requestTimeout: number | undefined;
    let recoveryTimeout: number | undefined;
    let confirmed = false;
    try {
      requestTimeout = window.setTimeout(() => controller.abort(), LOGOUT_REQUEST_TIMEOUT_MS);
      const response = await fetch(paths.logout, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal: controller.signal });
      window.clearTimeout(requestTimeout);
      requestTimeout = undefined;
      if (response.status === 204) {
        confirmed = true;
        window.location.reload();
        return;
      }
    } catch {
      if (requestTimeout !== undefined) window.clearTimeout(requestTimeout);
      requestTimeout = undefined;
    }
    // The request may have reached the server even when its response was lost.
    // Never replay the mutation; clear and revalidate through the owning view instead.
    setLogoutError(true);
    if (!onLogoutUncertain) {
      window.location.reload();
      setLogoutPending(false);
      return;
    }
    try {
      const refresh = Promise.resolve().then(onLogoutUncertain);
      const timedOut = await Promise.race([
        refresh.then(() => false, () => true),
        new Promise<boolean>(resolve => { recoveryTimeout = window.setTimeout(() => resolve(true), LOGOUT_REQUEST_TIMEOUT_MS); }),
      ]);
      if (timedOut) window.location.reload();
    } catch {
      window.location.reload();
    } finally {
      if (recoveryTimeout !== undefined) window.clearTimeout(recoveryTimeout);
      if (!confirmed) setLogoutPending(false);
    }
  };
  return <section className="steam-journey-entry matches-panel" aria-labelledby="steam-journey-heading">
    <div className="steam-journey-entry__copy">
      <h2 id="steam-journey-heading">{t.title}</h2>
      {home && state !== 'authorized'
        ? <p className="steam-journey-entry__state">{t.next}</p>
        : state && <p className="steam-journey-entry__state" role="status">{stateText(locale, state)}</p>}
    </div>
    <div className="steam-journey-entry__actions">
      {state === 'authorized'
        ? paths.logout && <button className="button secondary" type="button" disabled={logoutPending} aria-busy={logoutPending} onClick={() => void signOut()}>{logoutPending ? t.logoutPending : t.logout}</button>
        : <a className="button primary" href={paths.start}>{t.action}</a>}
      {logoutError && state === 'authorized' && <span className="steam-journey-entry__state" role="alert">{t.logoutError}</span>}
      {home && <a className="home-text-link" href="#matches">{t.archive}</a>}
    </div>
  </section>;
}
