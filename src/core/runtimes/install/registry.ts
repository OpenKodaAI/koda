import * as z from 'zod';
import type { InstallKind } from '@koda/contracts/entities/runtime-access';
import { ProviderBrandSchema } from '@koda/contracts/entities/provider';
import raw from '../../../../resources/runtimes.json';
import type { ExternalKind } from '../ports';

const version = z.string().regex(/^\d+\.\d+\.\d+$/);
const record = z.strictObject({
  copilotTransport: z.literal('tcp').optional(),
  binary: z.string().nullable(),
  brand: ProviderBrandSchema,
  minVersion: version.nullable(),
  maxTestedVersion: version.nullable(),
  blocked: z.boolean(),
  disclosureVersion: z.int().positive(),
  bridgeTokenVia: z.enum(['file', 'env']),
  mediation: z.enum(['none', 'http-hook', 'helper', 'acp', 'handler']),
  kodaSandbox: z.array(z.string()),
  oneShot: z.boolean(),
  fullAccessAckVersion: z.int().positive(),
  installCommand: z.record(z.string(), z.string().regex(/^[\w /@.-]+$/)),
  isolatedHome: z.enum(['verified', 'unverified']),
  steer: z.boolean(),
  reportsUsage: z.boolean(),
  args: z.array(z.string()),
  login: z.array(z.string()),
  deviceCommand: z.literal('codex login --device-auth').optional(),
});
export const keys = ['claude-cli', 'codex', 'copilot', 'grok', 'acp'] as const;
export const builtins = ['claude-cli', 'codex', 'copilot', 'grok'] as const;
export const registry = z.record(z.enum(keys), record).parse(raw);
export type Entry = z.infer<typeof record>;
export function family(kind: InstallKind): (typeof keys)[number] {
  switch (kind) {
    case 'claude-cli':
    case 'codex':
    case 'copilot':
    case 'grok':
      return kind;
    default:
      return 'acp';
  }
}
export function runtime(kind: InstallKind): ExternalKind {
  const key = family(kind);
  return key === 'grok' ? 'acp' : key;
}
export function setting(kind: InstallKind) {
  return (
    'runtimes.' +
    (
      {
        'claude-cli': 'claudeCli',
        codex: 'codex',
        copilot: 'copilot',
        grok: 'grokBuild',
        acp: 'acpGeneric',
      } as const
    )[family(kind)]
  );
}
export function compare(a: string, b: string) {
  const v = b.split('.').map(Number);
  return (
    a
      .split('.')
      .map((n, i) => Number(n) - (v[i] ?? 0))
      .find((n) => n !== 0) ?? 0
  );
}
