// MAD Line 24 × 24. Only the glyphs used by this shell are bundled.
const paths = {
  home: "M3 11 12 4l9 7M5 10v10h14V10M9 20v-6h6v6",
  roster: "M4 20v-2a4 4 0 0 1 4-4h3a4 4 0 0 1 4 4v2M9.5 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M17 4a3 3 0 0 1 0 6M18 14a4 4 0 0 1 3 4v2",
  cs2: "M12 2v4M12 18v4M2 12h4M18 12h4M5.6 5.6l2.8 2.8m7.2 7.2 2.8 2.8m0-12.8-2.8 2.8m-7.2 7.2-2.8 2.8M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8",
  achievements: "M12 3l2.4 5 5.5.8-4 3.9.9 5.6-4.8-2.6-4.8 2.6.9-5.6-4-3.9 5.5-.8zM8.5 18.5 7 22l5-2 5 2-1.5-3.5",
  chronicle: "M4 4a2 2 0 0 1 2-2h14v18H6a2 2 0 0 1-2-2zM4 4v14M8 6h8M8 10h8M8 14h5",
  calendar: "M4 4h16v17H4zM8 2v5M16 2v5M4 9h16M8 13h2M14 13h2M8 17h2",
  assembly: "M3 4h13v10H8l-5 4zM10 8h11v11h-5l-4 3v-4M6 8h7M6 11h4",
  matches: "M4 20 20 4M4 4l16 16M7 4l3 3M17 20l-3-3M4 7l3-3M20 17l-3 3",
  radio: "M4 10v4h4l5 4V6l-5 4zM17 9a5 5 0 0 1 0 6M19 6a9 9 0 0 1 0 12",
  error: "M12 3 22 21H2zM12 9v5M12 17h.1",
} as const;

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden="true" focusable="false" className="mad-icon" viewBox="0 0 24 24">
    <path d={paths[name]} />
  </svg>;
}
