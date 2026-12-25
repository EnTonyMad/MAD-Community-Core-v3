import type { VoiceCount, VoiceGatewayEvent, VoiceGatewayEventPort } from "./discord.js";

/** Decoded events supplied by an owner-managed Gateway connection. This adapter opens no sockets. */
export type InjectedGatewayEvent =
  | Readonly<{ type: "opened" }>
  | Readonly<{ type: "dispatch"; payload: unknown }>
  | Readonly<{ type: "closed" }>;

export interface InjectedGatewayConnection {
  subscribe(listener: (event: InjectedGatewayEvent) => void): () => void;
}

export type DiscordVoiceGatewayConfig = Readonly<{
  guildId: string;
  allowlistedVoiceChannelIds: readonly string[];
}>;

const snowflake = /^\d{1,22}$/;
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

/**
 * Converts an injected, decoded Gateway stream into A's normalized voice event seam.
 * It retains only ephemeral user-to-channel membership needed to derive current counts.
 */
export function createDiscordGatewayRuntime(
  connection: InjectedGatewayConnection,
  config: DiscordVoiceGatewayConfig,
): VoiceGatewayEventPort & Readonly<{ dispose(): void }> {
  if (!snowflake.test(config.guildId) || config.allowlistedVoiceChannelIds.length === 0
    || config.allowlistedVoiceChannelIds.some(id => !snowflake.test(id))) {
    throw new TypeError("Invalid Discord guild or voice channel configuration");
  }
  const allowed = new Set(config.allowlistedVoiceChannelIds);
  if (allowed.size !== config.allowlistedVoiceChannelIds.length) throw new TypeError("Duplicate configured voice channel");

  const listeners = new Set<(event: VoiceGatewayEvent) => void>();
  let generation = 0;
  let outputSequence = 0;
  let upstreamSequence: number | null = null;
  let connected = false;
  let fenced = true;
  let snapshotConfirmed = false;
  let channelIds = new Set<string>();
  let members = new Map<string, string>();
  let counts = new Map<string, number>();

  const emit = (event: VoiceGatewayEvent) => {
    for (const listener of [...listeners]) {
      try { listener(event); } catch { /* one observer cannot interrupt the provider stream */ }
    }
  };
  const clear = () => { members.clear(); counts.clear(); channelIds.clear(); snapshotConfirmed = false; };
  const recovery = () => {
    if (fenced) return;
    fenced = true;
    clear();
    emit({ type: "recovery-started", generation });
  };
  const normalizedSequence = () => ++outputSequence;

  const unsubscribe = connection.subscribe(event => {
    if (event.type === "opened") {
      generation++;
      connected = true;
      fenced = false;
      upstreamSequence = null;
      outputSequence = 0;
      clear();
      emit({ type: "connection-opened", generation });
      return;
    }
    if (event.type === "closed") {
      if (!connected) return;
      connected = false;
      fenced = true;
      clear();
      emit({ type: "disconnected", generation });
      return;
    }
    if (!connected || fenced) return;
    const payload = record(event.payload);
    if (!payload || payload.op !== 0 || !Number.isSafeInteger(payload.s) || (payload.s as number) < 0) {
      recovery();
      return;
    }
    const upstream = payload.s as number;
    if (upstreamSequence !== null && upstream !== upstreamSequence + 1) {
      recovery();
      return;
    }
    upstreamSequence = upstream;
    const name = payload.t;
    const data = record(payload.d);
    if (typeof name !== "string" || !data) { recovery(); return; }

    if (name === "GUILD_DELETE" && data.id === config.guildId) {
      recovery();
      return;
    }
    if (name === "GUILD_CREATE" && data.id === config.guildId) {
      if (data.unavailable === true || !Array.isArray(data.channels) || !Array.isArray(data.voice_states)) {
        recovery(); return;
      }
      const configuredVoice = new Set<string>();
      for (const item of data.channels) {
        const channel = record(item);
        if (channel && typeof channel.id === "string" && allowed.has(channel.id)
          && (channel.type === 2 || channel.type === 13)) configuredVoice.add(channel.id);
      }
      if (configuredVoice.size !== allowed.size) { recovery(); return; }
      const nextMembers = new Map<string, string>();
      for (const item of data.voice_states) {
        const state = record(item);
        if (!state || typeof state.user_id !== "string" || state.user_id.length === 0
          || !(state.channel_id === null || typeof state.channel_id === "string")) { recovery(); return; }
        if (typeof state.channel_id === "string" && configuredVoice.has(state.channel_id)) {
          nextMembers.set(state.user_id, state.channel_id);
        }
      }
      channelIds = configuredVoice;
      members = nextMembers;
      counts = new Map([...configuredVoice].map(id => [id, 0]));
      for (const channel of members.values()) counts.set(channel, (counts.get(channel) ?? 0) + 1);
      snapshotConfirmed = true;
      const channels: VoiceCount[] = [...counts].map(([channel, active]) => ({ channel, active }));
      emit({ type: "snapshot", generation, sequence: normalizedSequence(), channels });
      return;
    }
    if (name === "VOICE_STATE_UPDATE" && data.guild_id === config.guildId) {
      if (!snapshotConfirmed || typeof data.user_id !== "string" || data.user_id.length === 0
        || !(data.channel_id === null || typeof data.channel_id === "string")) { recovery(); return; }
      const user = data.user_id;
      const previous = members.get(user);
      const next = typeof data.channel_id === "string" && channelIds.has(data.channel_id) ? data.channel_id : undefined;
      if (previous === next) return;
      if (previous) counts.set(previous, Math.max(0, (counts.get(previous) ?? 0) - 1));
      if (next) { members.set(user, next); counts.set(next, (counts.get(next) ?? 0) + 1); }
      else members.delete(user);
      const touched = new Set([previous, next].filter((id): id is string => id !== undefined));
      for (const channel of touched) {
        emit({ type: "change", generation, sequence: normalizedSequence(), channel, active: counts.get(channel) ?? 0 });
      }
    }
  });

  return Object.freeze({
    subscribe(listener: (event: VoiceGatewayEvent) => void) { listeners.add(listener); return () => listeners.delete(listener); },
    dispose() {
      unsubscribe();
      if (connected) emit({ type: "disconnected", generation });
      connected = false; fenced = true; clear(); listeners.clear();
    },
  });
}
