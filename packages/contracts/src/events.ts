export type DomainEvent<TType extends string, TPayload> = {
  id: string;
  type: TType;
  version: 1;
  occurredAt: string;
  payload: TPayload;
};

export type ModuleAddedV1 = DomainEvent<"foundation.module-added", {
  moduleId: string;
}>;

export type EventHandler<T = unknown> = (event: T) => Promise<void>;
