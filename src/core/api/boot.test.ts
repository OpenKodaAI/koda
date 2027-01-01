import { afterEach, describe, expect, it } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { BootSchema } from '@koda/contracts/rpc';
import { SETTINGS_REGISTRY_VERSION } from '@koda/contracts/settings';
import { createInProcessClient } from './client';
import type { AgentListInput, AgentsFacade } from './routes/agents';
import type { ConversationsFacade } from './routes/conversations';
import type { SettingsFacade } from './routes/settings';
import { fakeOsUser, openTestCore } from './testing';

let t: ReturnType<typeof openTestCore> | undefined;
afterEach(() => t?.close());

function open(options: Parameters<typeof openTestCore>[2] = {}) {
  t = openTestCore({}, undefined, options);
  return createInProcessClient(t.core);
}

describe('system.boot before the agents and conversations modules land (L01 §3.3)', () => {
  it('returns the contract defaults, with no invented values', async () => {
    const boot = await open().system.boot({});
    expect(BootSchema.safeParse(boot).success).toBe(true);
    expect(boot.onboarding).toEqual({ firstRun: true });
    expect(boot.profile).toEqual({ id: 'usr_local', name: 'ada', email: null, initials: 'AD' });
    expect(boot.sidebar).toEqual({
      agents: { items: [], nextCursor: null },
      conversations: { items: [], nextCursor: null },
    });
    expect(boot.status).toBeNull();
    expect(boot.settings.registryVersion).toBe(SETTINGS_REGISTRY_VERSION);
    expect(boot.settings.workspace.workspaceFolder).toBe('/home/ada/Koda');
    expect(boot.settings.device.theme).toBeDefined();
  });

  it('names the placeholder profile after the OS account full name when known', async () => {
    const client = open({
      ports: { osUser: fakeOsUser({ fullName: 'Ada King Lovelace', homeDir: '/u/ada' }) },
    });
    const boot = await client.system.boot({});
    expect(boot.profile).toMatchObject({ name: 'Ada King Lovelace', initials: 'AL' });
    expect(boot.settings.workspace.workspaceFolder).toBe('/u/ada/Koda');
  });
});

describe('system.boot with module facades', () => {
  it('takes each part from its facade, asking for the first page with default filters', async () => {
    const asked: AgentListInput[] = [];
    const agents: AgentsFacade = {
      list(input) {
        asked.push(input);
        return { items: [], nextCursor: 'next' };
      },
    };
    // Only `list` feeds the boot; the other members are never called here.
    const conversations = {
      list: () => Promise.resolve({ items: [], nextCursor: 'c2' }),
    } as Partial<ConversationsFacade> as ConversationsFacade;
    const defaults = (await open().system.boot({})).settings;
    t?.close();
    const unused = () => Promise.reject(new KodaError('rpc.not_found'));
    const settings: SettingsFacade = {
      all: () => ({ ...defaults, registryVersion: SETTINGS_REGISTRY_VERSION }),
      onboardingStatus: () => ({ firstRun: false, completedAt: '2026-01-01T00:00:00.000Z' }),
      profile: () => ({ id: 'usr_local', name: 'Grace', email: 'g@x.dev', initials: 'GR' }),
      // Not used by system.boot.
      set: unused,
      reset: unused,
      shortcuts: unused,
      setShortcut: unused,
      updateProfile: unused,
      clearAvatar: unused,
      completeOnboarding: unused,
      about: () => ({ version: '0', contractVersion: '0' }),
      revealPath: unused,
      chooseFolder: unused,
      importLegacy: unused,
      legacyReview: () => [],
      dismissLegacyReview: () => ({ value: { ok: true }, changeSeq: 0 }),
    };
    const boot = await open({ facades: { agents, conversations, settings } }).system.boot({});
    expect(asked).toEqual([{ state: 'active', limit: expect.any(Number) as number }]);
    expect(boot.sidebar.agents.nextCursor).toBe('next');
    expect(boot.sidebar.conversations.nextCursor).toBe('c2');
    expect(boot.onboarding.firstRun).toBe(false);
    expect(boot.profile.name).toBe('Grace');
  });
});
