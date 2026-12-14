// Internal adapter ports used by synthetic scenarios. No provider payload or public API.
export type VoiceCount = Readonly<{ channel: string; active: number }>;
export type VoiceSnapshot =
  | { status: "current"; channels: readonly VoiceCount[] }
  | { status: "unavailable" };

export interface VoicePort {
  current(): Promise<VoiceSnapshot>;
}

/** IF-09 / DP-04. Read only the current snapshot and apply current channel access. */
export async function readDiscordOnline(
  transport: VoicePort,
  allowedChannels: () => Promise<ReadonlySet<string>>,
): Promise<VoiceSnapshot> {
  try {
    if ((await allowedChannels()).size === 0) return { status: "unavailable" };
    const snapshot = await transport.current();
    if (snapshot.status !== "current") return { status: "unavailable" };
    const scope = await allowedChannels();
    if (scope.size === 0) return { status: "unavailable" };
    return {
      status: "current",
      channels: snapshot.channels
        .filter(row => scope.has(row.channel))
        .map(({ channel, active }) => ({ channel, active })),
    };
  } catch {
    return { status: "unavailable" };
  }
}

/** An already authorized Core effect. Payload and identity mapping belong to its owner. */
export type DiscordEffect = Readonly<{
  id: string;
  flow: "IF-03" | "IF-04" | "IF-05" | "IF-06";
  target: string;
  revision: string;
}>;

export interface DiscordEffectPort {
  reconcile(effect: DiscordEffect): Promise<"confirmed" | "absent" | "unknown">;
  deliver(effect: DiscordEffect): Promise<void>;
}

/** MAC-17/20 and CR-04. Check actual state before every attempt, including retry. */
export async function deliverDiscordEffect(
  effect: DiscordEffect,
  transport: DiscordEffectPort,
  authorize: (effect: DiscordEffect) => Promise<boolean>,
): Promise<"confirmed" | "blocked" | "unknown"> {
  if (!await authorize(effect)) return "blocked";
  try {
    const state = await transport.reconcile(effect);
    if (state === "confirmed") return "confirmed";
    if (state !== "absent") return "unknown";
    if (!await authorize(effect)) return "blocked";
    await transport.deliver(effect);
    return await transport.reconcile(effect) === "confirmed" ? "confirmed" : "unknown";
  } catch {
    return "unknown";
  }
}
