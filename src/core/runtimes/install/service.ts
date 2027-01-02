import { realpathSync } from 'node:fs';
import { isId } from '@koda/contracts/ids';
import type { RuntimeCapabilities } from '@koda/contracts/entities/runtime';
import { agentCli } from '@koda/contracts/providers/agent-clis';
import { KodaError, type CancelTimer } from '../../kernel';
import type { ExternalKind, ExternalStart, RuntimesService, SubscriptionService } from '../ports';
import { acp, agent } from './acp';
import { accounts } from './accounts';
import { digest, sign } from './authority';
import { credential, select } from './credentials';
import { canonicalHost, discovery } from './detection';
import { facts, launch } from './launch';
import { localMachine } from './local';
import { loginState } from './login-state';
import type { InstallDeps } from './ports';
import { builtins, family, offered, runtime, setting } from './registry';
import { terminals } from './terminals';

const MODES = ['ask', 'auto-edit', 'plan', 'full-access'] as const;

export function createRuntimeInstalls(d: InstallDeps) {
  const local = localMachine(d);
  const state = loginState(d);
  const s = discovery(d, local, state.uninstalled);
  const a = accounts(d, s, state);
  let started = false;
  const closed = new AbortController();
  let cancel: CancelTimer | undefined;
  function capabilities(
    id: string,
    host?: string | null,
    agentId?: string,
    sessionId?: string,
  ): RuntimeCapabilities {
    const row = host === undefined ? credential(d, id) : select(d, id, host);
    const f = facts(s, row, false);
    const { enforcement, fullAccess } = d.enforcement(f, agentId, sessionId);
    const cached = a.tested.get(row.id);
    const current = cached?.revision === f.revision && row.status === 'ok' ? cached : undefined;
    const models = current?.listing.map((m) => m.slug).slice(0, 500) ?? [];
    return {
      models,
      enforcement,
      fullAccess,
      oneShot: f.oneShot,
      steer: f.steer ? 'native' : 'queue',
      resume: f.runtime !== 'acp' || current?.resume === true,
      compact: f.runtime === 'claude-cli' || f.runtime === 'codex',
      permissionModes:
        f.mediation === 'none'
          ? ['plan', 'full-access']
          : MODES.filter((mode) => offered(s.definition(row.installation), mode)),
    };
  }
  const service: Omit<RuntimesService, 'acknowledgeFullAccess' | 'revokeFullAccess'> = {
    ...acp(d, local),
    ...terminals(d, s, a, closed.signal),
    list({ hostId }, caller) {
      const host = canonicalHost(hostId);
      return s.kinds().map((kind) => {
        const view = s.view(kind, host);
        if (!kind.startsWith('acp:')) return view;
        if (!host && caller.principal === 'local-desktop')
          view.acpAgent = agent(d, kind.slice(4)).view;
        const methods = view.credentials.map((c) => a.interactive.get(c.id));
        if (methods.includes(true)) view.loginAvailable = true;
        else if (methods.length && !methods.includes(undefined)) view.loginAvailable = false;
        return view;
      });
    },
    async detect({ kind, hostId }) {
      const host = canonicalHost(hostId);
      if (!host) await local.discoverPath();
      if (kind) {
        const result = await a.detect(kind, host);
        return { ...result, value: [result.value] };
      }
      for (const k of s.kinds()) {
        try {
          await a.detect(k, host);
        } catch (error) {
          if (!(error instanceof KodaError) || error.code === 'host.offline') throw error;
        }
      }
      return { value: s.kinds().map((k) => s.view(k, host)), changeSeq: d.feed.head() };
    },
    async setPath({ kind, path, hostId }, caller) {
      const host = canonicalHost(hostId);
      const file = d.grants.redeem(path, caller.clientId);
      if (host || file.kind !== 'file') throw new KodaError('runtime.not_executable');
      return a.detect(kind, host, file.path);
    },
    async setFlag(input, caller) {
      const kind =
        input.kind === 'acp'
          ? s.kinds().find((k) => family(k) === 'acp' && (!input.enabled || s.supported(k)))
          : input.kind;
      if (!kind) throw new KodaError('runtime.not_installed');
      const e = s.definition(kind),
        key = setting(kind);
      if (input.enabled) {
        if (e.blocked) throw new KodaError('runtime.blocked_by_policy');
        if (input.disclosureVersion !== e.disclosureVersion)
          throw new KodaError('runtime.disclosure_required');
        if (!s.supported(kind)) throw new KodaError('runtime.version_unsupported');
      }
      const changeSeq = await sign(
        d,
        key,
        input.enabled ? digest([key, e.disclosureVersion]) : null,
        (tx) => {
          if (input.enabled && !s.supported(kind))
            throw new KodaError('runtime.version_unsupported');
          if (input.enabled)
            tx.conn
              .prepare(
                'insert or replace into runtime_disclosures(runtime,disclosure_version,accepted_at) values(?,?,?)',
              )
              .run(runtime(kind), e.disclosureVersion, d.clock.now());
          return d.settings.setIn(tx, key, input.enabled, caller.principal);
        },
      );
      return { changeSeq, value: s.view(kind, null) };
    },
    addLogin(input) {
      return a.create(input.runtime, canonicalHost(input.hostId), input.isolated, input.label);
    },
    async probe({ credentialId }) {
      const { signedIn, account, plan, models } = await a.probe(credentialId);
      return {
        value: { signedIn, models, ...(account ? { account } : {}), ...(plan ? { plan } : {}) },
        changeSeq: d.feed.head(),
      };
    },
    capabilities(input) {
      if ('credentialId' in input) {
        const { enforcement: _, ...result } = capabilities(input.credentialId);
        return result;
      }
      const { agentId, sessionId, hostId } = input;
      const active = sessionId ? d.sessionCredential?.(agentId, sessionId) : null;
      if (sessionId && !active) throw new KodaError('provider.not_found');
      const host = canonicalHost(hostId);
      if (active && hostId && host !== active.hostId)
        throw new KodaError('runtime.blocked_by_policy');
      const id = active?.id ?? d.agentCredential(agentId);
      if (!id) throw new KodaError('provider.not_found');
      const { enforcement: _, ...result } = capabilities(
        id,
        active ? active.hostId : host,
        agentId,
        sessionId,
      );
      return result;
    },
  };
  const subscriptions: SubscriptionService = {
    subscriptionOptions: () =>
      builtins.map((kind) => {
        const item = s.view(kind, null);
        return {
          brand: agentCli(kind).brand,
          runtime: runtime(kind),
          installed: item.installed,
          signedIn: item.credentials.some((c) => c.status === 'ok'),
          supported: item.supported,
          flagEnabled: item.flagEnabled,
          disclosureAccepted: item.disclosureAccepted,
        };
      }),
  };
  function start() {
    if (started || closed.signal.aborted) return;
    for (const kind of s.kinds()) {
      if (!s.definition(kind).blocked || d.settings.get(setting(kind)) !== true) continue;
      d.db.write((tx) => d.settings.setIn(tx, setting(kind), false, 'system'));
      d.notice?.('runtime.blocked_by_policy', runtime(kind), null);
    }
    started = true;
    if (d.discovery === 'disabled') return;
    cancel = d.clock.setTimer(5000, () => {
      void (async () => {
        // Only a wider search is missing without it.
        await s.searchKnown(null).catch(() => undefined);
        for (const kind of s.kinds()) {
          if (closed.signal.aborted) return;
          await a.detect(kind, null).catch(() => {});
        }
      })();
    });
  }
  /** A host is there again. What it had is looked at once more, as at a start of the app. */
  async function hostUp(hostId: string) {
    if (d.discovery === 'disabled') return;
    const known = d.db.conn
      .prepare<[string, string], string>(
        `select kind from runtime_installs where host_id=? union
         select installation from provider_credentials where kind='cli' and host_id=?`,
      )
      .pluck();
    for (const kind of s.kinds().filter((one) => known.all(hostId, hostId).includes(one))) {
      if (closed.signal.aborted) return;
      await a.detect(kind, hostId).catch(() => {});
    }
  }
  const release = (id: string) => d.redactor.release(`child:${id}`);
  return {
    service,
    subscriptions,
    providers: a.providers,
    expired: a.expired,
    tokenVia: (kind: ExternalStart['installation']) => s.definition(kind).bridgeTokenVia,
    release,
    start,
    hostUp,
    facts: (id: string, host: string | null) => facts(s, select(d, id, canonicalHost(host))),
    hostFacts(id: string, hostId: string) {
      if (closed.signal.aborted || !isId('hst', hostId) || !canonicalHost(hostId))
        throw new KodaError('runtime.blocked_by_policy');
      // A dispatched session is already pinned. Never substitute another login by account.
      const row = credential(d, id);
      if (row.host_id !== hostId) throw new KodaError('runtime.blocked_by_policy');
      const current = facts(s, row);
      const configDir =
        row.config_dir === null ? null : s.machine(hostId).directory(id, row.runtime, false);
      if (configDir !== row.config_dir) throw new KodaError('runtime.blocked_by_policy');
      const { disclosureVersion } = s.definition(row.installation);
      return { facts: current, configDir, disclosureVersion };
    },
    /** Whether this computer has the program in a version that Koda can use, looked for if unknown. */
    async present(kind: ExternalStart['installation']) {
      if (!s.supported(kind)) {
        await local.discoverPath();
        await a.detect(kind, null).catch(() => undefined);
      }
      return s.supported(kind);
    },
    /** The folder that this Core keeps for a login, when it is the one that the desktop means. */
    folderOf(id: string, kind: ExternalKind, named: string) {
      let own: string;
      try {
        own = local.directory(id, kind, false);
      } catch {
        throw new KodaError('runtime.host_login_missing');
      }
      if (realpathSync(named) !== own) throw new KodaError('runtime.blocked_by_policy');
      return own;
    },
    /** Who is signed in, before a run. One that was signed out may be in again: nobody told this Core. */
    async known(id: string) {
      const row = credential(d, id);
      if (row.status === 'ok') return void (await a.ready(row));
      await s.ensure(row.installation, row.host_id);
      await a.probe(id);
    },
    async prepare(id: string, host: string | null) {
      return facts(s, await a.ready(select(d, id, canonicalHost(host))));
    },
    async capabilities(kind: ExternalKind, id: string | null) {
      if (!id) throw new KodaError('provider.not_found');
      const row = credential(d, id);
      if (row.runtime !== kind) throw new KodaError('provider.not_found');
      // The engine pins resume support before launch, including the first turn after a restart.
      if (kind === 'acp') await a.ready(row);
      return capabilities(id);
    },
    async launch(kind: ExternalKind, start: ExternalStart, childId: string | null = d.ids.ulid()) {
      if (!start.credentialId || closed.signal.aborted || start.signal.aborted)
        throw new KodaError('runtime.killed');
      const row = credential(d, start.credentialId);
      if (
        row.runtime !== kind ||
        row.installation !== start.installation ||
        row.host_id !== start.hostId ||
        !!row.host_id !== (start.drive === 'ssh-channel')
      )
        throw new KodaError('runtime.blocked_by_policy');
      const fresh = await a.ready(row);
      if (closed.signal.aborted || start.signal.aborted) throw new KodaError('runtime.killed');
      return {
        ...facts(s, fresh),
        ...launch(d, s, fresh, childId),
        releaseChild() {
          if (childId === null) return;
          const id = childId;
          childId = null;
          release(id);
        },
      };
    },
    close() {
      closed.abort();
      cancel?.();
      a.close();
      local.close();
    },
  };
}
