// Internal adapter ports used by synthetic scenarios. No provider payload or public API.
export type VoiceCount = Readonly<{ channel: string; active: number }>;
export type VoiceSnapshot =
  | { status: "current"; channels: readonly VoiceCount[] }
  | { status: "unavailable" };

export interface VoicePort {
  current(): Promise<VoiceSnapshot>;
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

export interface DiscordEffectApplication<Context> {
  deliver(context: Context, effect: DiscordEffect): Promise<DiscordDeliveryResult>;
}

/** Reusable authorized delivery application over the existing reconcile/deliver port. */
export function createDiscordEffectApplication<Context>(
  transport: DiscordEffectPort,
  authorize: (context: Context, effect: DiscordEffect) => Promise<boolean>,
  maxAttempts = 2,
): DiscordEffectApplication<Context> {
  return Object.freeze({
    deliver(context: Context, effect: DiscordEffect): Promise<DiscordDeliveryResult> {
      return deliverAuthorizedDiscordEffect(effect, transport, candidate => authorize(context, candidate), maxAttempts);
    },
  });
}

/** MAC-17/20 and CR-04. Check actual state before every attempt, including retry. */
export async function deliverDiscordEffect(
  effect: DiscordEffect,
  transport: DiscordEffectPort,
  authorize: (effect: DiscordEffect) => Promise<boolean>,
  maxAttempts = 2,
): Promise<DiscordDeliveryResult> {
  const application = createDiscordEffectApplication(transport, async (_context, candidate) => authorize(candidate), maxAttempts);
  return application.deliver(undefined, effect);
}

async function deliverAuthorizedDiscordEffect(
  effect: DiscordEffect,
  transport: DiscordEffectPort,
  authorize: (effect: DiscordEffect) => Promise<boolean>,
  maxAttempts: number,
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
