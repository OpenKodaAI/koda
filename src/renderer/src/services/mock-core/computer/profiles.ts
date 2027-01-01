import type { BrowserProfileView, ComputerSessionView } from '@koda/contracts/entities/computer';
import { fail, fixtureId } from '../kernel';
import type { MockState } from '../state';

const keyOf = (name: string) => name.trim().normalize('NFKC').toLowerCase();
const ORDER = { shared: 0, named: 1, agent: 2 } as const;
/** What a used profile weighs here. The web build has no folder to measure. */
const SAMPLE_BYTES = 24_000_000;
type Stored = Omit<BrowserProfileView, 'inUse'>;

/** The browser profiles of the mock Core with the refusals of the Core (L23 §5.2). */
export class MockProfiles {
  private readonly rows = new Map<string, Stored>();

  constructor(
    private readonly state: MockState,
    private readonly live: () => ComputerSessionView[],
  ) {
    this.add({ kind: 'shared' }, fixtureId('bpr', 'shared'));
  }

  private add(
    row: Pick<Stored, 'kind' | 'name' | 'agentId'>,
    id = this.state.kernel.newId('bpr'),
  ): Stored {
    const next: Stored = {
      id,
      ...row,
      engine: this.state.setting('computer.browser.engine') as Stored['engine'],
      sizeBytes: 0,
      missing: false,
    };
    this.rows.set(id, next);
    return next;
  }

  private need(id: string): Stored {
    return this.rows.get(id) ?? fail('browser.profile_not_found', id);
  }

  private view(row: Stored): BrowserProfileView {
    return { ...row, inUse: this.live().some(({ profileId }) => profileId === row.id) };
  }

  private free(name: string, except?: string): void {
    for (const row of this.rows.values())
      if (row.kind === 'named' && row.id !== except && keyOf(row.name ?? '') === keyOf(name))
        fail('browser.profile_name_taken');
  }

  private idle(row: Stored): void {
    if (this.view(row).inUse) fail('browser.profile_in_use');
  }

  list(): BrowserProfileView[] {
    return [...this.rows.values()]
      .sort(
        (a, b) =>
          ORDER[a.kind] - ORDER[b.kind] || keyOf(a.name ?? '').localeCompare(keyOf(b.name ?? '')),
      )
      .map((row) => this.view(row));
  }

  /** The profile of an agent. A named one that is gone falls back to its own. */
  of(agentId: ComputerSessionView['agentId']): Stored['id'] {
    const choice = this.state.agent(agentId).permissions.browserProfile;
    const rows = [...this.rows.values()];
    const row =
      rows.find(({ id, kind }) =>
        choice === 'shared' ? kind === 'shared' : kind === 'named' && id === choice,
      ) ?? rows.find((own) => own.kind === 'agent' && own.agentId === agentId);
    return (row ?? this.add({ kind: 'agent', agentId })).id;
  }

  /** A browser of the profile closed. */
  used(id: string): void {
    const row = this.rows.get(id);
    if (row)
      this.rows.set(id, { ...row, sizeBytes: SAMPLE_BYTES, lastUsedAt: this.state.kernel.iso() });
  }

  create(name: string): BrowserProfileView {
    this.free(name);
    return this.view(this.add({ kind: 'named', name: name.trim() }));
  }

  rename(id: string, name: string): BrowserProfileView {
    const row = this.need(id);
    if (row.kind !== 'named') fail('browser.profile_builtin');
    this.free(name, id);
    const next = { ...row, name: name.trim() };
    this.rows.set(id, next);
    return this.view(next);
  }

  clear(id: string): BrowserProfileView {
    const row = this.need(id);
    this.idle(row);
    const { lastUsedAt: _used, ...rest } = row;
    const next = { ...rest, sizeBytes: 0, missing: false };
    this.rows.set(id, next);
    return this.view(next);
  }

  remove(id: string): void {
    const row = this.need(id);
    if (row.kind !== 'named') fail('browser.profile_builtin');
    this.idle(row);
    this.rows.delete(id);
  }
}
