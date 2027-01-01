import { KodaError } from '@koda/contracts/errors';
import type { HostAutonomyStatus, HostOwedView } from '@koda/contracts/views/hosts';
import type { MockContext, MockHandlers } from '../handlers/types';
import { fail, optionalKey, result, str } from '../kernel';
import { AUTONOMY_ACK_VERSION, ORPHAN_ACK_VERSION } from '../../limits';
import type { InputOf } from '../../procedures';
import { bootOf, saveBoot } from './boot';
import { drop } from './link';
import { fingerprint } from './peer';
import type { MockHost } from './state';
import { detailView } from './view';

/** "Run on its own" (L24b §5.33): its settings, and the automations that the host keeps. */

type Input = InputOf<'hosts.setAutonomy'>;

/** The room is a hash of a key of the host, so each host always has the same one here. */
const roomOf = (host: MockHost) => fingerprint(`room of ${host.id}`).replace(/^SHA256:/, '');

const syncedAt = (host: MockHost, { kernel }: MockContext) =>
  host.link.state === 'online' ? kernel.iso() : (host.lastSeenAt ?? null);

/** Only what waits. */
export function owedView(host: MockHost, ctx: MockContext): HostOwedView {
  const { installs, automations } = ctx.state;
  const { uninstalls, ...counts } = installs.owed(host.id);
  return {
    hostId: host.id,
    name: host.name,
    reachable: host.link.state === 'online',
    lastSeenAt: host.lastSeenAt ?? null,
    lastSyncAt: syncedAt(host, ctx),
    uninstalls: uninstalls.map((one) => {
      const since = automations.get(one.automationId).install?.owedSince;
      return { ...one, ...(since ? { since } : {}) };
    }),
    vaultRefs: [],
    oauthGrants: [],
    cleanupPending: host.cleanupPending === true,
    ...(host.cleanupPending && host.cleanupError ? { cleanupError: host.cleanupError } : {}),
    ...(host.adminUndo ? { adminUndo: host.adminUndo } : {}),
    stopsOwed: 0,
    ...counts,
  };
}
const isOwed = ({ uninstalls, pausesOwed, controlsOwed, cleanupPending }: HostOwedView) =>
  cleanupPending || uninstalls.length + pausesOwed + controlsOwed > 0;

/** What the other hosts leave of the budgets, in percent (L24b §5.33.7). */
const shareLeft = (host: MockHost, { state }: MockContext): number =>
  [...state.hosts.rows.values()]
    .filter((one) => one.id !== host.id && one.autonomyOn)
    .reduce((left, one) => Math.max(0, left - one.envelopePct), 100);

function check(host: MockHost, input: Input, ctx: MockContext): void {
  if (host.archivedAt || host.kind === 'local') fail('host.not_found', host.id);
  if (!input.enabled) return;
  if (host.mode !== 'remote-core') fail('host.autonomy_requires_core');
  if (!host.autonomyOn && input.ackVersion !== AUTONOMY_ACK_VERSION)
    fail('host.autonomy_ack_required');
  const orphanDays = input.orphanDays === undefined ? host.orphanDays : input.orphanDays;
  const already = host.autonomyOn && host.orphanDays === null;
  if (orphanDays === null && !already && input.orphanAckVersion !== ORPHAN_ACK_VERSION)
    fail('host.autonomy_ack_required');
  const pct = input.envelopePct ?? host.envelopePct;
  const more = !host.autonomyOn || pct > host.envelopePct;
  const max = shareLeft(host, ctx);
  if (more && pct > max)
    throw new KodaError('rpc.invalid_input', { params: { field: 'envelopePct', max } });
}

function save(host: MockHost, input: Input, { state, kernel }: MockContext): void {
  host.autonomyOn = input.enabled;
  host.devicePath = input.enabled && (input.devicePath ?? host.devicePath);
  if (input.enabled) {
    const { maxOfflineDays, orphanDays, envelopePct, webhookBase } = input;
    if (maxOfflineDays !== undefined) host.maxOfflineDays = maxOfflineDays;
    if (orphanDays !== undefined) host.orphanDays = orphanDays;
    if (envelopePct !== undefined) host.envelopePct = envelopePct;
    if (webhookBase) host.webhookBase = webhookBase;
    if (webhookBase === null) delete host.webhookBase;
    if (host.link.error === 'vault.key_file_insecure') delete host.link.error;
  }
  saveBoot(host, input);
  if (!host.devicePath) state.remote.revokeOfHost(host.id);
  if (!host.autonomyOn) state.installs.removeAll(host.id, 'autonomy_off');
  host.updatedAt = kernel.iso();
}

/** The host is in its room while it answers and the relay is not the one that nobody runs. */
export function roomView(host: MockHost, { state }: MockContext): HostAutonomyStatus['room'] {
  const { relayUrl } = state.remote.values();
  if (!host.devicePath || relayUrl === null) return null;
  const attached = host.link.state === 'online' && !/nowhere|closed/.test(relayUrl);
  return { id: roomOf(host), attached };
}

function statusView(host: MockHost, ctx: MockContext): HostAutonomyStatus {
  const boot = bootOf(host);
  return {
    enabled: host.autonomyOn,
    bootService: host.boot ?? 'none',
    ...(boot && { boot }),
    installs: ctx.state.installs.status(host.id),
    vaultRefs: 0,
    envelope: host.autonomyOn
      ? { workspaceMonthMicroUsd: null, agentDay: [], exhausted: false }
      : null,
    shareLeftPct: shareLeft(host, ctx),
    lastSyncAt: syncedAt(host, ctx),
    quiesced: false,
    room: roomView(host, ctx),
  };
}

const find = (input: Record<string, unknown>, { state }: MockContext) =>
  state.hosts.get(str(input, 'id'));

export const autonomyHandlers: MockHandlers = {
  'hosts.setAutonomy': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'hosts.setAutonomy', () => {
      const host = find(input, ctx);
      check(host, input as Input, ctx);
      save(host, input as Input, ctx);
      const { hosts } = ctx.state;
      return result(detailView(host, hosts, ctx.clientId), hosts.changed(host.id));
    }),
  'hosts.autonomyStatus': (input, ctx) => statusView(find(input, ctx), ctx),
  'hosts.owed': (input, ctx) =>
    typeof input.id === 'string'
      ? [owedView(find(input, ctx), ctx)]
      : [...ctx.state.hosts.rows.values()].map((row) => owedView(row, ctx)).filter(isOwed),
  'hosts.takeOverAutomation': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'hosts.takeOverAutomation', () => {
      ctx.state.installs.takeOver(ctx.state.automations.get(str(input, 'automationId')));
      return result({ ok: true as const }, ctx.kernel.head);
    }),
  'hosts.abandon': (input, ctx) => {
    const host = find(input, ctx);
    const astray = host.link.error === 'host.place_changed';
    if (!(host.cleanupPending || astray) || host.link.state === 'online')
      fail('host.abandon_unneeded');
    host.archivedAt ??= ctx.kernel.iso();
    host.cleanupPending = false;
    host.autonomyOn = false;
    host.boot = 'none';
    host.devicePath = false;
    ctx.state.remote.revokeOfHost(host.id);
    ctx.state.installs.forget(host.id);
    drop(ctx, host, 'removed');
    return result({ revoked: [], manual: [] }, ctx.state.hosts.changed(host.id));
  },
};
