// Internal adapter ports used by synthetic scenarios. No provider payload or public API.
export type VoiceCount = Readonly<{ channel: string; active: number }>;
export type VoiceSnapshot =
  | { status: "current"; channels: readonly VoiceCount[] }
  | { status: "unavailable" };

export interface VoicePort {
  current(): Promise<VoiceSnapshot>;
}

/**
 * Internal, server-owned Discord Gateway handoff. The runtime adapter is responsible for
 * authenticating the connection and assigning increasing generations and per-generation
 * sequence numbers. These values never cross the product DTO boundary.
 */
export type VoiceGatewayEvent =
  | Readonly<{ type: "connection-opened"; generation: number }>
  | Readonly<{ type: "snapshot"; generation: number; sequence: number; channels: readonly VoiceCount[] }>
  | Readonly<{ type: "change"; generation: number; sequence: number; channel: string; active: number | null }>
  | Readonly<{ type: "recovery-started"; generation: number }>
  | Readonly<{ type: "disconnected"; generation: number }>;

/** Trusted runtime injection point; no Discord client, network, or provider payload is owned here. */
export interface VoiceGatewayEventPort {
  subscribe(listener: (event: VoiceGatewayEvent) => void): () => void;
}

/**
 * Adapts the owner's normalized event stream to the existing VoicePort.
 * Only a confirmed snapshot plus a contiguous sequence of changes is current.
 * Any gap, malformed current-generation event, disconnect, or recovery fence
 * drops the cached projection until a newer confirmed snapshot arrives.
 */
export function createGatewayVoicePort(gateway: VoiceGatewayEventPort): VoicePort & Readonly<{ dispose(): void }> {
  let generation = 0;
  let sequence = 0;
  let connected = false;
  let confirmed = false;
  let channels = new Map<string, number>();

  const clearProjection = () => {
    confirmed = false;
    channels = new Map();
  };

  const unsubscribe = gateway.subscribe(event => {
    if (!event || !Number.isSafeInteger(event.generation) || event.generation < 1) return;

    if (event.type === "connection-opened") {
      if (event.generation <= generation) return;
      generation = event.generation;
      sequence = 0;
      connected = true;
      clearProjection();
      return;
    }

    if (event.generation !== generation) return;

    if (event.type === "disconnected" || event.type === "recovery-started") {
      // Recovery must cross a new connection generation before any snapshot can be trusted.
      connected = false;
      clearProjection();
      return;
    }

    if (!connected || !Number.isSafeInteger(event.sequence) || event.sequence < 1) {
      clearProjection();
      return;
    }

    if (event.type === "snapshot") {
      if (!Array.isArray(event.channels)) {
        clearProjection();
        sequence = Math.max(sequence, event.sequence);
        return;
      }
      if (event.sequence < sequence || (confirmed && event.sequence <= sequence)) return;
      const next = new Map<string, number>();
      for (const row of event.channels) {
        if (!row || typeof row.channel !== "string" || row.channel.trim().length === 0
          || !Number.isSafeInteger(row.active) || row.active < 0 || next.has(row.channel)) {
          clearProjection();
          sequence = Math.max(sequence, event.sequence);
          return;
        }
        next.set(row.channel, row.active);
      }
      channels = next;
      sequence = event.sequence;
      confirmed = true;
      return;
    }

    if (event.type === "change") {
      if (!confirmed) return;
      if (event.sequence <= sequence) return; // duplicate or late delivery
      if (event.sequence !== sequence + 1 || typeof event.channel !== "string"
        || event.channel.trim().length === 0
        || (event.active !== null && (!Number.isSafeInteger(event.active) || event.active < 0))) {
        sequence = event.sequence;
        clearProjection();
        return;
      }
      if (event.active === null) channels.delete(event.channel);
      else channels.set(event.channel, event.active);
      sequence = event.sequence;
      return;
    }

    clearProjection();
  });

  return Object.freeze({
    async current(): Promise<VoiceSnapshot> {
      if (!connected || !confirmed) return { status: "unavailable" };
      return {
        status: "current",
        channels: [...channels].map(([channel, active]) => ({ channel, active })),
      };
    },
    dispose(): void {
      unsubscribe();
      connected = false;
      clearProjection();
    },
  });
}

export type DiscordOnlineAccessDecision =
  | { status: "authorized"; channels: ReadonlySet<string> }
  | { status: "denied" };

/** Trusted server-side access check; request data must not supply the channel scope. */
export interface DiscordOnlineAccessPort<Context> {
  authorize(context: Context): Promise<DiscordOnlineAccessDecision>;
}

export interface DiscordOnlineApplication<Context> {
  current(context: Context): Promise<VoiceSnapshot>;
}

export interface CompactVoiceMessagePort {
  assignedTarget(): Promise<Readonly<{ guildId: string; messageId: string; channelId: string }> | null>;
  allowedChannels(): Promise<ReadonlySet<string>>;
  editAssigned(target: string, snapshot: VoiceSnapshot): Promise<"updated" | "retryable" | "permanent" | "unknown">;
}

export type CompactVoiceUpdate = "updated" | "unchanged" | "blocked" | "stale" | "retryable" | "permanent" | "unknown";

/** IF-09 / DP-04. Read only the current snapshot and apply current channel access. */
export async function readDiscordOnline(
  transport: VoicePort,
  allowedChannels: () => Promise<ReadonlySet<string>>,
): Promise<VoiceSnapshot> {
  const application = createDiscordOnlineApplication(transport, {
    async authorize() {
      const channels = await allowedChannels();
      return channels.size > 0 ? { status: "authorized", channels } : { status: "denied" };
    },
  });
  return application.current(undefined);
}

/** Reusable IF-09 application for trusted server composition; it owns no route or state. */
export function createDiscordOnlineApplication<Context>(
  transport: VoicePort,
  access: DiscordOnlineAccessPort<Context>,
): DiscordOnlineApplication<Context> {
  return Object.freeze({
    current(context: Context): Promise<VoiceSnapshot> {
      return readCurrentDiscordOnline(transport, async () => {
        const decision = await access.authorize(context);
        return decision.status === "authorized" ? decision.channels : new Set<string>();
      });
    },
  });
}

async function readCurrentDiscordOnline(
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

/** IF-09 / IF-AC06. Edit only the current assigned message. This port has no create operation. */
export async function updateAssignedVoiceMessage(
  voice: VoicePort,
  message: CompactVoiceMessagePort,
): Promise<CompactVoiceUpdate> {
  try {
    const target = await message.assignedTarget();
    if (!target) return "blocked";
    const before = await message.allowedChannels();
    if (!before.has(target.channelId)) return "blocked";
    let snapshot: VoiceSnapshot;
    try {
      snapshot = await voice.current();
    } catch {
      snapshot = { status: "unavailable" };
    }
    const current = await message.allowedChannels();
    if (!current.has(target.channelId)) return "blocked";
    const safeSnapshot: VoiceSnapshot = snapshot.status === "current"
      ? { status: "current", channels: snapshot.channels.filter(row => current.has(row.channel)) }
      : { status: "unavailable" };
    const assignedAgain = await message.assignedTarget();
    const finalScope = await message.allowedChannels();
    if (!assignedAgain || assignedAgain.guildId !== target.guildId || assignedAgain.messageId !== target.messageId || assignedAgain.channelId !== target.channelId || !finalScope.has(target.channelId) || (safeSnapshot.status === "current" && !safeSnapshot.channels.every(row => finalScope.has(row.channel)))) return "blocked";
    return await message.editAssigned(target.messageId, safeSnapshot);
  } catch {
    return "unknown";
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
  deliver(effect: DiscordEffect): Promise<void | "retryable" | "permanent">;
}

export type DiscordDeliveryResult = "confirmed" | "blocked" | "retryable" | "permanent" | "unknown";

/** MAC-17/20 and CR-04. Check actual state before every attempt, including retry. */
export async function deliverDiscordEffect(
  effect: DiscordEffect,
  transport: DiscordEffectPort,
  authorize: (effect: DiscordEffect) => Promise<boolean>,
  maxAttempts = 2,
): Promise<DiscordDeliveryResult> {
  const attempts = Number.isInteger(maxAttempts) ? Math.max(1, Math.min(maxAttempts, 3)) : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (!await authorize(effect)) return "blocked";
    try {
      const state = await transport.reconcile(effect);
      if (state === "confirmed") return "confirmed";
      if (state === "unknown") return "unknown";
      if (!await authorize(effect)) return "blocked";
      const delivery = await transport.deliver(effect);
      if (delivery === "permanent") return "permanent";
      if (delivery === "retryable") {
        if (attempt + 1 === attempts) return "retryable";
        continue;
      }
      const reconciled = await transport.reconcile(effect);
      if (reconciled === "confirmed") return "confirmed";
      if (reconciled === "unknown") return "unknown";
      if (attempt + 1 === attempts) return "retryable";
    } catch {
      // The next invocation first reconciles the same operation ID before any retry.
      if (attempt + 1 === attempts) return "retryable";
    }
  }
  return "retryable";
}
