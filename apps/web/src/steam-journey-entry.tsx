import React from 'react';

export type SteamJourneyState = 'checking' | 'authorized' | 'denied' | 'worker-unavailable' | 'error';
type Locale = 'ru' | 'uk' | 'en';

const copy: Record<Locale, { title: string; action: string; disabled: string; checking: string; authorized: string; denied: string; unavailable: string; error: string }> = {
  ru: {
    title: 'Доступ к архиву и профилю', action: 'Войти через Steam',
    disabled: 'Вход через Steam пока не подключён к этому Worker. Кнопка не запускает авторизацию.',
    checking: 'Проверяем доступ через текущий серверный запрос.',
    authorized: 'Сервер вернул разрешённые данные. Источник хранения клиенту не сообщается.',
    denied: 'Сервер отказал в доступе (401/403). Защищённые данные очищены.',
    unavailable: 'Worker недоступен или не сконфигурирован для чтения (503 service_unavailable). Защищённые данные очищены.',
    error: 'Не удалось подтвердить доступ. Защищённые данные скрыты.',
  },
  uk: {
    title: 'Доступ до архіву й профілю', action: 'Увійти через Steam',
    disabled: 'Вхід через Steam поки не підключено до цього Worker. Кнопка не запускає авторизацію.',
    checking: 'Перевіряємо доступ поточним серверним запитом.',
    authorized: 'Сервер повернув дозволені дані. Джерело зберігання клієнту не повідомляється.',
    denied: 'Сервер відмовив у доступі (401/403). Захищені дані очищено.',
    unavailable: 'Worker недоступний або не сконфігурований для читання (503 service_unavailable). Захищені дані очищено.',
    error: 'Не вдалося підтвердити доступ. Захищені дані приховано.',
  },
  en: {
    title: 'Archive and profile access', action: 'Sign in with Steam',
    disabled: 'Steam sign-in is not connected to this Worker yet. This button does not start authentication.',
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

/** Inert until a documented Steam route and a trusted readiness signal are mounted by the Worker. */
export function SteamJourneyEntry({ locale, state }: { locale: Locale; state: SteamJourneyState }) {
  const t = copy[locale];
  return <section className="steam-journey-entry matches-panel" aria-labelledby="steam-journey-heading">
    <div className="steam-journey-entry__copy">
      <h2 id="steam-journey-heading">{t.title}</h2>
      <p className="steam-journey-entry__state" role="status">{stateText(locale, state)}</p>
      <p className="panel-note">{t.disabled}</p>
    </div>
    <button className="button primary" type="button" disabled aria-disabled="true">{t.action}</button>
  </section>;
}
