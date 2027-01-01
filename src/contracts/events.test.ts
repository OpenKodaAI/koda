import { describe, expect, it } from 'vitest';
import {
  EVENT_CATALOGUE,
  EVENT_NAMES,
  idSchema,
  isAuditEvent,
  isEventName,
  parseEventPayload,
} from './events';

const AGT = 'agt_01JF0000000000000000000000';
const SEC = 'sec_01JF0000000000000000000000';
const DEV = 'device:dev_01JF0000000000000000000000';

describe('domain-event catalogue, M1 producers (L18 §2.6)', () => {
  it('names every event <entity>.<past-tense> in snake case', () => {
    for (const name of EVENT_NAMES) expect(name).toMatch(/^[a-z_]+\.[a-z_]+$/);
    expect(isEventName('agent.created')).toBe(true);
    expect(isEventName('agent.exploded')).toBe(false);
    expect(isEventName('toString')).toBe(false);
  });

  it('covers the M1 producers named in the breakdown (§2.3)', () => {
    const required = [
      'core.started',
      'core.recovered_from_crash',
      'core.safe_mode_entered',
      'core.stopping',
      'client.connected',
      'client.disconnected',
      'power.suspended',
      'power.resumed',
      'screen.locked',
      'screen.unlocked',
      'network.changed',
      'agent.created',
      'agent.updated',
      'agent.deleted',
      'agent.paused',
      'agent.resumed',
      'agent.archived',
      'agent.unarchived',
      'conversation.updated',
      'settings.changed',
      'profile.changed',
      'onboarding.completed',
      'vault.unlocked',
      'secret.revealed',
      'folder.trusted',
      'secure_form.submitted',
    ];
    for (const name of required) expect(EVENT_NAMES).toContain(name);
  });

  it('stores what L18 says is stored and keeps the rest on the bus', () => {
    expect(EVENT_CATALOGUE['agent.created'].stored).toBe(true);
    expect(EVENT_CATALOGUE['conversation.updated'].stored).toBe(false);
    expect(EVENT_CATALOGUE['conversation.created'].stored).toBe(true);
    expect(EVENT_CATALOGUE['settings.changed'].stored).toBe(false);
    expect(EVENT_CATALOGUE['power.suspended'].stored).toBe(false);
    expect(EVENT_CATALOGUE['core.started'].stored).toBe(true);
  });

  it('marks every L03 event and the L02 audit rows as audit, client events only for remote principals', () => {
    for (const name of EVENT_NAMES) {
      if (/^(secret|vault|folder|secure_form)\./.test(name)) {
        expect(isAuditEvent(name, 'local-desktop'), name).toBe(true);
      }
    }
    expect(isAuditEvent('storage.wiped', 'system')).toBe(true);
    expect(isAuditEvent('core.safe_mode_entered', 'system')).toBe(true);
    expect(isAuditEvent('client.connected', 'local-desktop')).toBe(false);
    expect(isAuditEvent('client.connected', DEV)).toBe(true);
    expect(isAuditEvent('agent.created', 'local-desktop')).toBe(false);
  });

  it('validates payloads strictly', () => {
    expect(parseEventPayload('agent.created', { agentId: AGT }).success).toBe(true);
    expect(parseEventPayload('agent.created', { agentId: 'agt_1' }).success).toBe(false);
    expect(parseEventPayload('agent.created', { agentId: AGT, extra: 1 }).success).toBe(false);
    expect(
      parseEventPayload('agent.updated', { agentId: AGT, fields: ['name', 'instructions'] })
        .success,
    ).toBe(true);
    expect(
      parseEventPayload('conversation.updated', {
        conversationId: 'cnv_01JF0000000000000000000000',
        kind: 'dm',
        changed: ['title', 'archived'],
      }).success,
    ).toBe(true);
    expect(
      parseEventPayload('settings.changed', { key: 'theme', scope: 'device', principal: DEV })
        .success,
    ).toBe(true);
    expect(
      parseEventPayload('core.started', {
        coreVersion: '0.2.0',
        bootMs: 120,
        safeMode: false,
        previousShutdown: 'none',
      }).success,
    ).toBe(true);
    expect(parseEventPayload('power.resumed', { at: '2026-12-11T10:00:00.000Z' }).success).toBe(
      true,
    );
    expect(parseEventPayload('profile.changed', {}).success).toBe(true);
  });

  it('never carries a secret value in a secret event payload', () => {
    const meta = {
      secretId: SEC,
      kind: 'api-key',
      label: 'OpenAI',
      ownerKind: null,
      ownerId: null,
    };
    expect(parseEventPayload('secret.revealed', meta).success).toBe(true);
    expect(parseEventPayload('secret.revealed', { ...meta, value: 'sk-123' }).success).toBe(false);
  });

  it('builds prefixed id schemas', () => {
    expect(idSchema('cnv').safeParse('cnv_01JF0000000000000000000000').success).toBe(true);
    expect(idSchema('cnv').safeParse('agt_01JF0000000000000000000000').success).toBe(false);
    expect(idSchema('usr').safeParse('usr_local').success).toBe(true);
  });
});

describe('M5 connections', () => {
  const accountId = AGT.replace('agt_', 'acc_');
  const integrationId = 'github';
  const link = { integrationId, accountId };
  it('L16 AC 21 requires the actor of each account event and stores expiration, errors and the grants of hosts', () => {
    const payloads = {
      'integration.account_expired': { ...link, reason: 'mcp.auth_required' },
      'integration.account_error': { ...link, reason: 'mcp.invalid_config' },
      'integration.account_connected': link,
      'integration.account_reconnected': link,
      'integration.account_removed': link,
      'integration.default_changed': link,
      'integration.grant_changed': {
        integrationId,
        agentId: AGT,
        access: 'read',
        askFirst: true,
        replyInPlace: false,
      },
      'integration.scopes_changed': link,
      'integration.host_grant_changed': {
        accountId,
        hostId: AGT.replace('agt_', 'hst_'),
        grantId: AGT.replace('agt_', 'ihg_'),
        status: 'push_owed',
      },
    } as const;
    const names = Object.keys(payloads) as (keyof typeof payloads)[];
    const registered = EVENT_NAMES.filter(
      (name) => name.startsWith('integration.') && EVENT_CATALOGUE[name].producer.startsWith('L16'),
    );
    expect(registered.sort()).toEqual([...names].sort());
    for (const event of names) {
      const data = payloads[event];
      expect(parseEventPayload(event, data).success, event).toBe(false);
      expect(parseEventPayload(event, { ...data, actor: DEV }).success, event).toBe(true);
      expect(
        parseEventPayload(event, { ...data, actor: 'system', token: 'unexpected' }).success,
        event,
      ).toBe(false);
      expect(EVENT_CATALOGUE[event].stored, event).toBe(
        [
          'integration.account_expired',
          'integration.account_error',
          'integration.host_grant_changed',
        ].includes(event),
      );
    }
  });
  it('requires an owner on authentication events and publishes counts without raw tools', () => {
    expect(parseEventPayload('mcp.auth_required', {}).success).toBe(false);
    expect(
      parseEventPayload('mcp.auth_required', { integrationAccountId: accountId }).success,
    ).toBe(true);
    const counts = { serverId: AGT.replace('agt_', 'mcp_'), added: 1, changed: 0, removed: 2 };
    expect(parseEventPayload('mcp.tools_changed', counts).success).toBe(true);
    expect(parseEventPayload('mcp.tools_changed', { ...counts, added: ['tool'] }).success).toBe(
      false,
    );
  });
});

describe('M6 event boundaries', () => {
  it('distinguishes audit and durable forge events from local process state', () => {
    const introduced = EVENT_NAMES.filter((name) =>
      ['L20 §3.6', 'L05 §3.3'].includes(EVENT_CATALOGUE[name].producer),
    );
    expect(introduced).toHaveLength(39);
    expect(introduced.filter((name) => isAuditEvent(name, 'system')).sort()).toEqual([
      'runtime.bridge_rejected',
      'runtime.full_access_acknowledged',
      'runtime.full_access_revoked',
    ]);
    expect(introduced.filter((name) => EVENT_CATALOGUE[name].stored)).toHaveLength(23);
    expect(EVENT_CATALOGUE['runtime.process_started'].stored).toBe(false);
    const exit = { sessionId: AGT.replace('agt_', 'ses_'), agentId: AGT, code: 0, signal: null };
    expect(parseEventPayload('runtime.process_exited', exit).success).toBe(true);
    expect(parseEventPayload('runtime.process_exited', { ...exit, cwd: '/work' }).success).toBe(
      true,
    );
    expect(parseEventPayload('runtime.process_exited', { ...exit, cwd: 'a\0b' }).success).toBe(
      false,
    );
    expect(EVENT_CATALOGUE['terminal.exited'].stored).toBe(false);
    const terminal = { terminalId: AGT.replace('agt_', 'trm_'), state: null };
    expect(parseEventPayload('terminal.exited', terminal).success).toBe(true);
    expect(parseEventPayload('terminal.exited', { ...terminal, data: 'content' }).success).toBe(
      false,
    );
  });
  it('requires forge attribution, complete object IDs and a deduplication key', () => {
    const event = {
      repoId: AGT.replace('agt_', 'rep_'),
      number: 2,
      createdByKoda: false,
      authorLogin: 'a',
      draft: false,
      headSha: 'b'.repeat(64),
      additions: null,
      deletions: 3,
      dedupKey: 'object:pr.opened:2:created',
    };
    expect(parseEventPayload('pr.opened', event).success).toBe(true);
    for (const invalid of [
      { headSha: 'b'.repeat(7) },
      { authorLogin: '' },
      { dedupKey: undefined },
      { body: 'untrusted' },
    ]) {
      expect(parseEventPayload('pr.opened', { ...event, ...invalid }).success).toBe(false);
    }
  });
});
