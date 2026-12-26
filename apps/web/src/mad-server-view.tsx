type Locale = "ru" | "uk" | "en";

const copy: Record<Locale, { title: string; heading: string; body: string }> = {
  ru: {
    title: "MAD Server",
    heading: "Состояние сервера не подтверждено",
    body: "Среда выполнения и состояние MAD Server не подтверждены. Подключение и управление недоступны.",
  },
  uk: {
    title: "MAD Server",
    heading: "Стан сервера не підтверджено",
    body: "Середовище виконання та стан MAD Server не підтверджені. Підключення й керування недоступні.",
  },
  en: {
    title: "MAD Server",
    heading: "Server status is unconfirmed",
    body: "MAD Server runtime and status are not confirmed. Connection and management are unavailable.",
  },
};

export function MadServerView({ locale }: { locale: Locale }) {
  const t = copy[locale];
  return <section aria-labelledby="mad-server-heading">
    <div className="page-heading">
      <h1 id="mad-server-heading">{t.title}</h1>
    </div>
    <div className="state-card" role="note">
      <h2>{t.heading}</h2>
      <p>{t.body}</p>
    </div>
  </section>;
}
