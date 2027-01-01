import type { SecretMeta } from '@koda/contracts/entities/vault';
import { fixtureId } from '../kernel';
import type { MockState } from '../state';

const ENTRIES = [
  { slug: 'invoices', label: 'Invoices', origins: ['https://example.com'] },
  { slug: 'design-tool', label: 'Design tool', origins: ['https://design.example.org'] },
];

/** The sign-ins that the demo team saved, each for its site. They have no password behind them. */
export function seedSignIns({ secrets, kernel }: MockState): void {
  const updatedAt = new Date(kernel.startedAt).toISOString();
  for (const { slug, label, origins } of ENTRIES) {
    const id = fixtureId('sec', slug);
    const row: SecretMeta = {
      ...{ id, label, updatedAt, kind: 'login', hint: null, rev: 1, status: 'ok' },
      ...{ ownerKind: 'workspace', ownerId: null, allowedOrigins: origins },
      ...{ requestedByAgent: null, revealable: false, allowOnHosts: false },
      ...{ expiresAt: null, lastUsedAt: null },
    };
    secrets.set(id, row);
  }
}
