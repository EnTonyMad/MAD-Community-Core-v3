const text = (ru, uk, en) => ({ ru, uk, en });

export const chronicleEntries = [
  {
    id: "synthetic-chronicle-2026-12-a",
    day: "2026-12-03",
    kind: "milestone",
    title: text("Синтетическое событие MAD", "Синтетична подія MAD", "Synthetic MAD event"),
    description: text("Демонстрационная запись для проверки просмотра хроники.", "Демонстраційний запис для перевірки перегляду хроніки.", "Synthetic entry for checking Chronicle details."),
  },
  {
    id: "synthetic-chronicle-2026-12-b",
    day: "2026-12-18",
    kind: "community",
    title: text("Синтетическая встреча сообщества", "Синтетична зустріч спільноти", "Synthetic community gathering"),
    description: text("Вымышленный пример краткого разрешённого описания; это не публикация и не запись MAD Community.", "Вигаданий приклад короткого дозволеного опису; це не публікація та не запис MAD Community.", "Fictional example of a short permitted description; this is not a real publication or community record."),
  },
  {
    id: "synthetic-chronicle-2025-11-c",
    day: "2025-11-09",
    kind: "milestone",
    title: text("Синтетическая отметка хроники", "Синтетична позначка хроніки", "Synthetic Chronicle milestone"),
    description: text("Запись прошлого периода нужна только для демонстрации фильтра.", "Запис минулого періоду потрібен лише для демонстрації фільтра.", "A past-period record exists only to demonstrate filtering."),
  },
];

export const calendarEvents = [
  {
    id: "synthetic-event-2026-12-12",
    date: "2026-12-12",
    title: text("Синтетический игровой вечер", "Синтетичний ігровий вечір", "Synthetic game night"),
    description: text("Пример события в локальном календаре. Запись, напоминание и приглашения не отправляются.", "Приклад події в локальному календарі. Запис, нагадування та запрошення не надсилаються.", "Example event in a local calendar. No RSVP, reminders, or invitations are sent."),
    category: text("Игра", "Гра", "Game"),
  },
  {
    id: "synthetic-event-2026-12-24",
    date: "2026-12-24",
    title: text("Синтетическая тренировка CS2", "Синтетичне тренування CS2", "Synthetic CS2 practice"),
    description: text("Демонстрационная карточка с неизвестным временем; значение времени не задано.", "Демонстраційна картка з невідомим часом; час не задано.", "Demo event with unknown time; no time is specified."),
    category: text("Тренировка", "Тренування", "Practice"),
  },
  {
    id: "synthetic-event-2027-01-08",
    date: "2027-01-08",
    title: text("Синтетическая встреча состава", "Синтетична зустріч складу", "Synthetic team gathering"),
    description: text("Событие следующего месяца показывает переход календаря между периодами.", "Подія наступного місяця демонструє перехід календаря між періодами.", "An event in the next month demonstrates period navigation."),
    category: text("Сообщество", "Спільнота", "Community"),
  },
  {
    id: "synthetic-event-2027-02-05",
    date: "2027-02-05",
    title: text("Синтетическая открытая игра", "Синтетична відкрита гра", "Synthetic open game"),
    description: text("Ещё один локальный пример для последовательного просмотра периодов.", "Ще один локальний приклад для послідовного перегляду періодів.", "Another local example for sequential month browsing."),
    category: text("Игра", "Гра", "Game"),
  },
];

export const assemblyThreads = [
  {
    id: "synthetic-assembly-a",
    title: text("Синтетическое предложение о календаре", "Синтетична пропозиція щодо календаря", "Synthetic proposal about the calendar"),
    summary: text("Пример темы для обсуждения расписания сообщества.", "Приклад теми для обговорення розкладу спільноти.", "An example topic for discussing the community schedule."),
    comments: [
      text("Синтетический участник A: предлагаю собрать мнения в этой демонстрации.", "Синтетичний учасник A: пропоную зібрати думки в цій демонстрації.", "Synthetic member A: collecting opinions in this demo."),
      text("Синтетический участник B: запись не меняет правила или решения.", "Синтетичний учасник B: запис не змінює правил чи рішень.", "Synthetic member B: this thread does not change rules or decisions."),
    ],
  },
  {
    id: "synthetic-assembly-b",
    title: text("Синтетическая тема о встречах MAD", "Синтетична тема про зустрічі MAD", "Synthetic topic about MAD gatherings"),
    summary: text("Вторая тема нужна для проверки перехода между обсуждениями.", "Друга тема потрібна для перевірки переходу між обговореннями.", "A second topic is here to test switching discussions."),
    comments: [text("Синтетический участник C: это только пример обсуждения.", "Синтетичний учасник C: це лише приклад обговорення.", "Synthetic member C: this is a discussion example only.")],
  },
];

export function filterChronicle(entries, year) {
  if (year === "all") return entries;
  return entries.filter(entry => entry.day.startsWith(`${year}-`));
}

export function shiftMonth({ year, month }, delta) {
  const next = new Date(Date.UTC(year, month + delta, 1));
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() };
}

export function monthCalendarDays(year, month) {
  const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const leading = (firstWeekday + 6) % 7;
  const cells = Array.from({ length: leading }, () => null);
  for (let day = 1; day <= daysInMonth; day += 1) cells.push(day);
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

export function eventsForMonth(events, { year, month }) {
  const prefix = `${year}-${String(month + 1).padStart(2, "0")}-`;
  return events.filter(event => event.date.startsWith(prefix));
}

export function createLobbyDemoState() {
  return { interested: false, compositionReady: false, invitationAccepted: false, notifications: [] };
}

export function updateLobbyDemo(state, action) {
  if (action === "interest") return { ...state, interested: true, notifications: [...state.notifications, "interest-added"] };
  if (action === "compose") return { ...state, compositionReady: true, notifications: [...state.notifications, "synthetic-lineup-ready"] };
  if (action === "accept-invite") return { ...state, interested: true, invitationAccepted: true, notifications: [...state.notifications, "synthetic-invitation-accepted"] };
  return state;
}
