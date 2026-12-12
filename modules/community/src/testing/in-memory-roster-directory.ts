/** Synthetic-only reference adapter for the existing RosterDirectoryPort; it is not durable storage. */
import type { RosterDirectoryPort, RosterMemberRecord } from '../roster-application.ts';

export class InMemoryRosterDirectory implements RosterDirectoryPort {
  private revision: string;
  private members: readonly RosterMemberRecord[];
  private readonly profileReferences = new Map<string, string>();
  private readonly personIdsByReference = new Map<string, string>();

  constructor(input: { revision: string; items: readonly RosterMemberRecord[] }) {
    this.revision = input.revision;
    this.members = structuredClone(input.items);
  }

  /** Replace a complete synthetic roster view. Revisions are supplied by the fixture, not inferred from row order. */
  replaceSnapshot(input: { revision: string; items: readonly RosterMemberRecord[] }): void {
    this.revision = input.revision;
    this.members = structuredClone(input.items);
  }

  async listMembers(): Promise<{ revision: string; items: readonly RosterMemberRecord[] }> {
    return { revision: this.revision, items: structuredClone(this.members) };
  }

  async getMember(personId: string): Promise<RosterMemberRecord | null> {
    const member = this.members.find(item => item.personId === personId);
    return member ? structuredClone(member) : null;
  }

  async profileReferenceFor(personId: string): Promise<string> {
    let reference = this.profileReferences.get(personId);
    if (!reference) {
      reference = `roster-profile-${crypto.randomUUID()}`;
      this.profileReferences.set(personId, reference);
      this.personIdsByReference.set(reference, personId);
    }
    return reference;
  }

  async resolveProfileReference(reference: string): Promise<string | null> {
    return this.personIdsByReference.get(reference) ?? null;
  }
}
