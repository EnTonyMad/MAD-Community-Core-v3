import type { CompactVoiceMessagePort, VoiceSnapshot } from "./discord.ts";

export type DiscordAssignedMessageTarget = Readonly<{
  guildId: string;
  channelId: string;
  messageId: string;
}>;

export type DiscordFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface DiscordRestMessageOptions {
  /** Pinned configuration for the one existing message this adapter may edit. */
  target: DiscordAssignedMessageTarget;
  /** Resolve the bot token from a managed secret binding at call time. */
  botToken: () => Promise<string>;
  /** Must read current trusted authorization state, not a request supplied scope. */
  allowedChannels: () => Promise<ReadonlySet<string>>;
  /** Product-owned message format; the adapter does not invent presentation. */
  render: (snapshot: VoiceSnapshot) => string;
  fetch: DiscordFetch;
  now?: () => number;
}

type DiscordMessageResult = Readonly<{
  id?: unknown;
  channel_id?: unknown;
  content?: unknown;
}>;
type DiscordChannelResult = Readonly<{ id?: unknown; guild_id?: unknown }>;

const DISCORD_API = "https://discord.com/api/v10";
const SNOWFLAKE = /^\d{17,20}$/;

/**
 * IF-09 transport for one configured assigned message. It only PATCHes that
 * message and GETs the same message to reconcile uncertain PATCH outcomes.
 * It owns no scheduler, durable receipt, queue, or credential storage.
 * This factory is not wired into a runtime; its caller must supply the
 * approved execution/secret bindings before any provider request can occur.
 * API rules: Discord Get Channel, Get Channel Message and Edit Message;
 * rate limits use Retry-After / retry_after as documented by Discord.
 * https://discord.com/developers/docs/resources/channel#get-channel
 * https://discord.com/developers/docs/resources/message#get-channel-message
 * https://discord.com/developers/docs/resources/message#edit-message
 * https://discord.com/developers/docs/topics/rate-limits
 */
export function createDiscordRestCompactVoiceMessagePort(
  options: DiscordRestMessageOptions,
): CompactVoiceMessagePort {
  const target = Object.freeze({ ...options.target });
  if (![target.guildId, target.channelId, target.messageId].every(id => SNOWFLAKE.test(id))) {
    throw new TypeError("Discord assigned target must contain configured snowflake IDs");
  }

  let retryNotBefore = 0;
  const now = options.now ?? Date.now;
  const channelUrl = `${DISCORD_API}/channels/${target.channelId}`;
  const url = `${DISCORD_API}/channels/${target.channelId}/messages/${target.messageId}`;

  async function authorized(): Promise<boolean> {
    try {
      return (await options.allowedChannels()).has(target.channelId);
    } catch {
      return false;
    }
  }

  function resultMatches(value: unknown, content: string): boolean {
    if (typeof value !== "object" || value === null) return false;
    const message = value as DiscordMessageResult;
    return message.id === target.messageId
      && message.channel_id === target.channelId
      && message.content === content;
  }

  async function request(method: "GET" | "PATCH", body?: string, requestUrl = url): Promise<Response | null> {
    if (!await authorized()) return null;
    try {
      const token = await options.botToken();
      if (!token.trim()) return null;
      return await options.fetch(requestUrl, {
        method,
        headers: {
          Authorization: `Bot ${token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body }),
      });
    } catch {
      return null;
    }
  }

  async function recordRateLimit(response: Response): Promise<void> {
    const header = Number(response.headers.get("Retry-After"));
    let retryAfter = Number.isFinite(header) && header > 0 ? header : 0;
    if (retryAfter === 0) {
      try {
        const body = await response.clone().json() as { retry_after?: unknown };
        if (typeof body.retry_after === "number" && Number.isFinite(body.retry_after) && body.retry_after > 0) {
          retryAfter = body.retry_after;
        }
      } catch {
        // The next provider response remains authoritative if no delay was supplied.
      }
    }
    if (retryAfter > 0) {
      retryNotBefore = Math.max(retryNotBefore, now() + retryAfter * 1000);
    } else {
      // Missing provider timing is not permission to retry immediately.
      retryNotBefore = Number.POSITIVE_INFINITY;
    }
  }

  async function reconcile(content: string): Promise<"updated" | "unknown" | "retryable" | "permanent"> {
    const response = await request("GET");
    if (!response) return await authorized() ? "unknown" : "permanent";
    if (response.status === 429) {
      await recordRateLimit(response);
      return "retryable";
    }
    if (!await authorized()) return "permanent";
    if (!response.ok) return response.status >= 500 ? "unknown" : "permanent";
    try {
      return resultMatches(await response.json(), content) ? "updated" : "unknown";
    } catch {
      return "unknown";
    }
  }

  async function verifyConfiguredGuild(): Promise<"valid" | "unknown" | "retryable" | "permanent"> {
    const response = await request("GET", undefined, channelUrl);
    if (!response) return await authorized() ? "unknown" : "permanent";
    if (response.status === 429) {
      await recordRateLimit(response);
      return "retryable";
    }
    if (!await authorized()) return "permanent";
    if (!response.ok) return response.status >= 500 ? "unknown" : "permanent";
    try {
      const channel = await response.json() as DiscordChannelResult;
      return channel.id === target.channelId && channel.guild_id === target.guildId ? "valid" : "permanent";
    } catch {
      return "unknown";
    }
  }

  return Object.freeze({
    async assignedTarget() {
      return target;
    },
    allowedChannels: options.allowedChannels,
    async editAssigned(messageId: string, snapshot: VoiceSnapshot) {
      if (messageId !== target.messageId) return "permanent" as const;
      if (!await authorized()) return "permanent" as const;
      if (now() < retryNotBefore) return "retryable" as const;

      let content: string;
      try {
        content = options.render(snapshot);
      } catch {
        return "permanent" as const;
      }
      if (typeof content !== "string" || content.length > 2000) return "permanent" as const;

      const guildCheck = await verifyConfiguredGuild();
      if (guildCheck !== "valid") return guildCheck;

      const response = await request("PATCH", JSON.stringify({
        content,
        allowed_mentions: { parse: [] },
      }));
      if (!response) return await authorized() ? reconcile(content) : "permanent";
      if (response.status === 429) {
        await recordRateLimit(response);
        return "retryable";
      }
      if (!await authorized()) return "permanent";
      if (response.ok) {
        try {
          if (resultMatches(await response.json(), content)) return "updated";
        } catch {
          // A successful HTTP status without a matching message is not confirmation.
        }
        return reconcile(content);
      }
      if (response.status >= 500 || response.status === 408) return reconcile(content);
      return "permanent";
    },
  });
}
