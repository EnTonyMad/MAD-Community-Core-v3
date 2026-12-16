import React from 'react';

export type SteamJourneyState = 'checking' | 'authorized' | 'denied' | 'worker-unavailable' | 'error';
type Locale = 'ru' | 'uk' | 'en';

const copy: Record<Locale, { title: string; action: string; archive: string; next: string; checking: string; authorized: string; denied: string; unavailable: string; error: string }> = {
  ru: {
    title: 'Доступ к архиву и профилю', action: 'Войти через Steam', archive: 'Открыть архив',
    next: 'После возврата с сервера откройте доступные матчи в архиве.',
    checking: 'Проверяем доступ через текущий серверный запрос.',
    authorized: 'Сервер вернул разрешённые данные. Источник хранения клиенту не сообщается.',
    denied: 'Сервер отказал в доступе (401/403). Защищённые данные очищены.',
    unavailable: 'Worker недоступен или не сконфигурирован для чтения (503 service_unavailable). Защищённые данные очищены.',
    error: 'Не удалось подтвердить доступ. Защищённые данные скрыты.',
  },
  uk: {
    title: 'Доступ до архіву й профілю', action: 'Увійти через Steam', archive: 'Відкрити архів',
    next: 'Після повернення із сервера відкрийте доступні матчі в архіві.',
    checking: 'Перевіряємо доступ поточним серверним запитом.',
    authorized: 'Сервер повернув дозволені дані. Джерело зберігання клієнту не повідомляється.',
    denied: 'Сервер відмовив у доступі (401/403). Захищені дані очищено.',
    unavailable: 'Worker недоступний або не сконфігурований для читання (503 service_unavailable). Захищені дані очищено.',
    error: 'Не вдалося підтвердити доступ. Захищені дані приховано.',
  },
  en: {
    title: 'Archive and profile access', action: 'Sign in with Steam', archive: 'Open archive',
    next: 'After returning from the server, open the available matches in the archive.',
    checking: 'Checking access through the current server request.',
    authorized: 'The server returned permitted data. The storage source is not exposed to the client.',
    denied: 'The server denied access (401/403). Protected data was cleared.',
    unavailable: 'The Worker is unavailable or not configured for reads (503 service_unavailable). Protected data was cleared.',
    error: 'Access could not be confirmed. Protected data is hidden.',
  },
};

const stateText = (locale: Locale, state: SteamJourneyState) => {
  const t = copy[locale];
  return state === 'authorized' ? t.authorized : state === 'denied' ? t.denied
    : state === 'worker-unavailable' ? t.unavailable : state === 'error' ? t.error : t.checking;
};

function trustedSteamStartPath(): string | null {
  const element = document.getElementById('mad-runtime-bootstrap');
  if (!(element instanceof HTMLScriptElement) || element.type !== 'application/json') return null;
  try {
    const config: unknown = JSON.parse(element.textContent ?? '');
    if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
    const path = (config as Record<string, unknown>).steamStartPath;
    if (typeof path !== 'string' || path.length === 0 || path.length >= 256
      || !path.startsWith('/') || path.startsWith('//') || /[?#\\\u0000-\u001f\u007f-\u009f]/.test(path)) return null;
    const target = new URL(path, window.location.origin);
    if (target.origin !== window.location.origin || decodeURI(target.pathname) !== path || target.search || target.hash) return null;
    return path;
  } catch {
    return null;
  }
}

/**
 * Worker shell contract: before the app module, emit
 * `<script id="mad-runtime-bootstrap" type="application/json">{"steamStartPath":"/auth/steam/start"}</script>`.
 * JSON must be HTML-safe (`<` escaped as `\u003c`). Static Preview HTML has no config and stays inert.
 */
export function SteamJourneyEntry({ locale, state, home = false }: { locale: Locale; state?: SteamJourneyState; home?: boolean }) {
  const t = copy[locale];
  const steamStartPath = trustedSteamStartPath();
  // Static Preview has no trusted server bootstrap, so it must expose no sign-in action.
  if (!steamStartPath) return null;
  return <section className="steam-journey-entry matches-panel" aria-labelledby="steam-journey-heading">
    <div className="steam-journey-entry__copy">
      <h2 id="steam-journey-heading">{t.title}</h2>
      {home
        ? <p className="steam-journey-entry__state">{t.next}</p>
        : state && <p className="steam-journey-entry__state" role="status">{stateText(locale, state)}</p>}
    </div>
    <div className="steam-journey-entry__actions">
      <a className="button primary" href={steamStartPath}>{t.action}</a>
      {home && <a className="home-text-link" href="#matches">{t.archive}</a>}
    </div>
  </section>;
}
