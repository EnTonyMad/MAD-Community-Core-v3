export type MatchRecord = {
  id: string;
  date: string;
  left: string;
  right: string;
  score: [number, number] | null;
  status: "confirmed" | "partial";
  map: string | null;
  teams: { name: string; players: string[] }[];
  stats: { label: "kills" | "deaths" | "assists" | "rating"; value: number | null }[];
};

// Synthetic UX fixtures only. This adapter has no HTTP, persistence or auth dependency.
const demoMatches: MatchRecord[] = [
  { id: "demo-a", date: "2026-12-08", left: "MAD Alpha", right: "MAD Bravo", score: [13, 9], status: "confirmed", map: "Mirage", teams: [{ name: "MAD Alpha", players: ["Player A", "Player B", "Player C", "Player D", "Player E"] }, { name: "MAD Bravo", players: ["Player F", "Player G", "Player H", "Player I", "Player J"] }], stats: [{ label: "kills", value: 18 }, { label: "deaths", value: 12 }, { label: "assists", value: 4 }, { label: "rating", value: null }] },
  { id: "demo-b", date: "2026-12-06", left: "MAD Charlie", right: "Unknown", score: null, status: "partial", map: null, teams: [{ name: "MAD Charlie", players: ["Player K", "Player L", "Player M"] }, { name: "Unknown", players: [] }], stats: [{ label: "kills", value: null }, { label: "deaths", value: null }, { label: "assists", value: null }, { label: "rating", value: null }] },
];

export const mockMatchRepository = {
  async list(): Promise<MatchRecord[]> {
    return demoMatches.map((match) => ({ ...match, teams: match.teams.map((team) => ({ ...team, players: [...team.players] })), stats: match.stats.map((stat) => ({ ...stat })) }));
  },
};
