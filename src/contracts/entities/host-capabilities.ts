import * as z from 'zod';
import { ComputerPermissionsSchema } from './computer';

/** What the probe of a host found (L24b §5.8, §5.30; L08 §5.7). */

const IsoTime = z.iso.datetime();
const Label = z.string().min(1).max(200);
const Bytes = z.int().min(0);
const FolderSchema = z.string().min(1).max(1_024);

/** Exactly the eight differences of L24b §5.30, so the host card can list each one. */
export const WindowsCapsSchema = z.strictObject({
  driver: z.enum(['winsup', 'powershell']),
  detach: z.enum(['wmi', 'breakaway', 'scheduled-task', 'none']),
  treeKill: z.enum(['job', 'taskkill']),
  atomicWrite: z.enum(['write-through', 'replace']),
  durableTerminals: z.boolean(),
  gitCredential: z.enum(['helper', 'env']),
  cliHelper: z.boolean(),
  crashDumpGuard: z.boolean(),
});

export const HostSandboxSchema = z.strictObject({
  mechanism: z.enum(['bwrap', 'seatbelt']).nullable(),
  relay: z.boolean(),
  reasonKey: z.string().min(1).max(200).optional(),
});

/** L23 §5.11. `kind` is null when the host shows no session of the user. */
export const DisplayCapsSchema = z.strictObject({
  kind: z.enum(['aqua', 'win-interactive', 'x11', 'wayland']).nullable(),
  permissions: ComputerPermissionsSchema.nullable(),
});

/** `version` is null for a program that did not say it. */
const Tool = z.strictObject({ name: Label, version: Label.nullable() });

export const HostCapabilitiesSchema = z
  .strictObject({
    platform: z.enum(['posix', 'windows']),
    os: Label,
    arch: Label,
    /** The product version of macOS. A managed Node needs to know it (L15 §5.17). */
    osVersion: Label.optional(),
    shell: z.string().max(4_096),
    /** The folders of the user as full paths. The last two only where the user moved them. */
    folders: z
      .strictObject({
        home: FolderSchema,
        config: FolderSchema.optional(),
        data: FolderSchema.optional(),
      })
      .optional(),
    glibc: Label.optional(),
    git: Label.optional(),
    tmux: z.boolean(),
    rg: z.boolean(),
    docker: z.boolean(),
    watch: z.enum(['native', 'polling']),
    sandbox: HostSandboxSchema,
    forwards: z.strictObject({ remoteTcp: z.boolean(), streamLocal: z.boolean() }),
    display: DisplayCapsSchema,
    node: Label.optional(),
    /**
     * Only on a POSIX host that no bundle is built for: what the `portable` one needs of it (L24b
     * §5.29). `node`: its own Node fits. `script`: `script(1)` is there, which terminals use.
     */
    portable: z.strictObject({ node: z.boolean(), script: z.boolean() }).optional(),
    uv: Label.optional(),
    agentClis: z.array(Tool.extend({ path: z.string().min(1).max(4_096) })).max(64),
    forgeClis: z.array(Tool).max(16),
    windows: WindowsCapsSchema.optional(),
    posix: z.strictObject({ supervisor: z.enum(['hook', 'sh']) }).optional(),
    /** Null where the host does not say. */
    cpus: z.int().min(1).max(4_096).nullable(),
    memTotalBytes: Bytes.nullable(),
    probedAt: IsoTime,
  })
  .refine((caps) => (caps.platform === 'windows') === (caps.windows !== undefined), {
    path: ['windows'],
  });

/** Null where the host does not say. A number is never a guess. */
export const HostMetricsSchema = z.strictObject({
  cpuPct: z.number().min(0).max(100).nullable(),
  memUsedBytes: Bytes.nullable(),
  memTotalBytes: Bytes.nullable(),
  diskFreeBytes: Bytes.nullable(),
  diskTotalBytes: Bytes.nullable(),
  load1: z.number().min(0).nullable(),
  at: IsoTime,
});

export type WindowsCaps = z.infer<typeof WindowsCapsSchema>;
export type DisplayCaps = z.infer<typeof DisplayCapsSchema>;
export type HostCapabilities = z.infer<typeof HostCapabilitiesSchema>;
export type HostMetrics = z.infer<typeof HostMetricsSchema>;
