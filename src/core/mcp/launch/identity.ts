import * as z from 'zod';
import { McpConsentSummarySchema, McpServerViewSchema } from '@koda/contracts/entities/mcp';
import { Sha256Schema } from '@koda/contracts/entities/uploads';
import { sha256Hex } from '../../workspace';
import { configSchema, type Config, type Prepared } from './fields';
export const pins = z.strictObject({
  files: McpConsentSummarySchema.shape.files,
  integrity: z.string().optional(),
  lockHash: Sha256Schema.optional(),
  lockedDependencies: McpConsentSummarySchema.shape.lockedDependencies,
  lockId: z.string().optional(),
});
export type Pins = z.infer<typeof pins>;
export const origin = McpServerViewSchema.shape.origin;
export function configHash(c: Config, p: Pins, origins: string[]) {
  const normalized = configSchema.parse(c);
  const {
    name: _name,
    callTimeoutMs: _callTimeoutMs,
    idleStopMs: _idleStopMs,
    concurrency: _concurrency,
    registryRef: _registryRef,
    urlRef,
    urlMissing,
    ...identity
  } = normalized;
  return sha256Hex(
    Buffer.from(
      JSON.stringify({
        ...identity,
        args: c.args.map((v) => (typeof v === 'string' ? v : { secret: true })),
        env: c.env.map((v) => v.key).sort(),
        headers: c.headers.map((v) => v.name).sort(),
        secretUrl: Boolean(urlRef || urlMissing),
        files: p.files,
        integrity: p.integrity,
        lockHash: p.lockHash,
        lockedDependencies: p.lockedDependencies,
        origins,
      }),
    ),
  );
}
export function serverRecord(
  id: string,
  fields: Prepared,
  p: Pins,
  origins: string[] = [],
  source?: string,
) {
  const config = fields.config;
  return {
    id: McpServerViewSchema.shape.id.parse(id),
    config,
    claim: fields.claim,
    pins: p,
    origins,
    hash: configHash(config, p, origins),
    source,
    origin: origin.parse(source ? 'import' : config.registryRef ? 'registry' : 'user'),
    accepted: null as string | null,
    enabled: false,
    accountId: McpServerViewSchema.shape.accountId.parse(undefined),
  };
}
export type Server = ReturnType<typeof serverRecord>;
