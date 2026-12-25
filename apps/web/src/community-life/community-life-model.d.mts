export type Locale = "ru" | "uk" | "en";
export type LocalizedText = Record<Locale, string>;
export type ChronicleEntry = { id: string; day: string; kind: string; title: LocalizedText; description: LocalizedText };
export type CalendarEvent = { id: string; date: string; title: LocalizedText; description: LocalizedText; category?: LocalizedText; revision?: string; time?: { status: "confirmed"; value: string } | { status: "unknown" } };
export type AssemblyThread = { id: string; title: LocalizedText; summary: LocalizedText; comments: LocalizedText[] };
export type CalendarPeriod = { year: number; month: number };
export type LobbyDemoState = { interested: boolean; compositionReady: boolean; invitationAccepted: boolean; notifications: string[] };

export const chronicleEntries: ChronicleEntry[];
export const calendarEvents: CalendarEvent[];
export const assemblyThreads: AssemblyThread[];
export function filterChronicle(entries: ChronicleEntry[], year: "all" | number): ChronicleEntry[];
export function shiftMonth(period: CalendarPeriod, delta: number): CalendarPeriod;
export function monthCalendarDays(year: number, month: number): (number | null)[];
export function eventsForMonth(events: CalendarEvent[], period: CalendarPeriod): CalendarEvent[];
export function createLobbyDemoState(): LobbyDemoState;
export function updateLobbyDemo(state: LobbyDemoState, action: "interest" | "compose" | "accept-invite"): LobbyDemoState;
