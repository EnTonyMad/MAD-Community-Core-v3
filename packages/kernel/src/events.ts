import type { EventHandler } from "../../contracts/src/events.js";

export interface EventReceiptStore {
  has(eventId: string, handlerId: string): Promise<boolean>;
  record(eventId: string, handlerId: string): Promise<void>;
}

export type HandlerFailure = { handlerId: string; error: unknown };

/** Registration is immutable for a dispatcher's lifetime; one failing subscriber cannot block peers. */
export class EventDispatcher {
  private readonly handlers = new Map<string, Array<{ id: string; handle: EventHandler }>>();
  private readonly receipts: EventReceiptStore;
  constructor(receipts: EventReceiptStore) { this.receipts = receipts; }

  register(type: string, id: string, handle: EventHandler): void {
    const subscribers = this.handlers.get(type) ?? [];
    if (subscribers.some((subscriber) => subscriber.id === id)) throw new Error(`Duplicate handler: ${id}`);
    subscribers.push({ id, handle });
    this.handlers.set(type, subscribers);
  }

  async dispatch(event: { id: string; type: string }): Promise<HandlerFailure[]> {
    const failures: HandlerFailure[] = [];
    for (const subscriber of this.handlers.get(event.type) ?? []) {
      if (await this.receipts.has(event.id, subscriber.id)) continue;
      try {
        await subscriber.handle(event);
        await this.receipts.record(event.id, subscriber.id);
      } catch (error) {
        failures.push({ handlerId: subscriber.id, error });
      }
    }
    return failures;
  }
}

export class MemoryEventReceiptStore implements EventReceiptStore {
  private readonly completed = new Set<string>();
  private key(eventId: string, handlerId: string): string { return `${eventId}\u0000${handlerId}`; }
  async has(eventId: string, handlerId: string): Promise<boolean> { return this.completed.has(this.key(eventId, handlerId)); }
  async record(eventId: string, handlerId: string): Promise<void> { this.completed.add(this.key(eventId, handlerId)); }
}
