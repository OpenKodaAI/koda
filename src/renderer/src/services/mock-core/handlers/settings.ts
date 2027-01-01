import { fail, optionalKey, record, result, str } from '../kernel';
import { MOCK_PROFILE_ID } from '../seed';
import { MOCK_SETTING_DEFAULTS, MOCK_SETTINGS_REGISTRY_VERSION } from '../settings-defaults';
import { importLegacy, sameType } from './legacy-import';
import type { MockContext, MockHandlers } from './types';

export function settingsAll(ctx: MockContext) {
  const workspace: Record<string, unknown> = {};
  const device: Record<string, unknown> = {};
  for (const [key, def] of Object.entries(MOCK_SETTING_DEFAULTS)) {
    (def.scope === 'device' ? device : workspace)[key] = ctx.state.setting(key);
  }
  return { workspace, device, registryVersion: MOCK_SETTINGS_REGISTRY_VERSION };
}

export function onboardingStatus(ctx: MockContext) {
  const { completedAt, skipped } = ctx.state.onboarding;
  if (completedAt === null) return { firstRun: true };
  return { firstRun: false, completedAt, ...(skipped ? { skipped: true } : {}) };
}

function setSetting(ctx: MockContext, key: string, value: unknown): number {
  const def = MOCK_SETTING_DEFAULTS[key];
  if (!def) fail('settings.unknown_key', key);
  if (!sameType(value, def.default)) fail('settings.invalid_value', key);
  ctx.state.settings.set(key, structuredClone(value));
  if (key === 'labs.mcpApps' && value === false) ctx.sim.runs.apps.clear();
  ctx.state.legacyReview.delete(key);
  return ctx.kernel.change('settings', key);
}

function initials(name: string): string {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
  return (letters || name[0]?.toUpperCase() || '?').slice(0, 2);
}

function completeOnboarding(ctx: MockContext, skipped: boolean) {
  const { state, kernel } = ctx;
  state.onboarding = { completedAt: kernel.iso(), skipped };
  state.settings.set('onboarding.completedAt', kernel.now());
  state.settings.set('onboarding.skipped', skipped);
  kernel.change('settings', 'onboarding.completedAt');
  const seq = kernel.change('settings', 'onboarding.skipped');
  if (skipped) return result({ landing: { kind: 'route', path: '/' } }, seq);
  const lead = state.setting('workspace.leadAgentId');
  const target = state.agents.find((agent) => agent.id === lead) ?? state.agents[0];
  const dm = target
    ? [...state.conversations.values()].find(
        (row) => row.kind === 'dm' && row.agentIds[0] === target.id,
      )
    : undefined;
  const landing = dm ? { kind: 'conversation', id: dm.id } : { kind: 'route', path: '/agents' };
  return result({ landing }, seq);
}

export const settingsHandlers: MockHandlers = {
  'settings.all': (_input, ctx) => settingsAll(ctx),
  'settings.set': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'settings.set', () => {
      const key = str(input, 'key');
      const seq = setSetting(ctx, key, input.value);
      return result({ key, value: ctx.state.setting(key) }, seq);
    }),
  'settings.reset': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'settings.reset', () => {
      const keys = Array.isArray(input.keys)
        ? input.keys.map(String)
        : Object.keys(MOCK_SETTING_DEFAULTS).filter(
            (key) => MOCK_SETTING_DEFAULTS[key]?.scope === 'device',
          );
      for (const key of keys) if (!MOCK_SETTING_DEFAULTS[key]) fail('settings.unknown_key', key);
      let seq = ctx.kernel.head;
      for (const key of keys) {
        ctx.state.settings.delete(key);
        if (key === 'labs.mcpApps') ctx.sim.runs.apps.clear();
        ctx.state.legacyReview.delete(key);
        seq = ctx.kernel.change('settings', key);
      }
      return result({ reset: keys }, seq);
    }),
  'settings.importLegacy': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'settings.importLegacy', () => importLegacy(ctx, input)),
  'settings.legacyReview': (_input, ctx) =>
    [...ctx.state.legacyReview.entries()].map(([key, value]) => ({ key, value })),
  'settings.dismissLegacyReview': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'settings.dismissLegacyReview', () => {
      const keys = Array.isArray(input.keys)
        ? input.keys.map(String)
        : [...ctx.state.legacyReview.keys()];
      for (const key of keys) ctx.state.legacyReview.delete(key);
      return result({ ok: true }, ctx.kernel.change('settings', null, 'invalidate'));
    }),
  'profile.get': (_input, ctx) => ctx.state.profile,
  'profile.clearAvatar': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'profile.clearAvatar', () => {
      const profile = ctx.state.profile;
      if (profile.avatarUrl === undefined) return result(profile, ctx.kernel.head);
      const { avatarUrl: _avatar, ...cleared } = profile;
      ctx.state.files.release('avatar');
      ctx.state.profile = cleared;
      return result(cleared, ctx.kernel.change('profile', profile.id));
    }),
  'profile.update': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'profile.update', () => {
      const next = { ...ctx.state.profile };
      if (input.name !== undefined) {
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        if (name.length < 1 || name.length > 80) fail('profile.invalid_name');
        next.name = name;
        next.initials = initials(name);
      }
      if (input.email !== undefined) {
        const email = input.email === null ? null : String(input.email).trim();
        if (email !== null && (email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email))) {
          fail('profile.invalid_email');
        }
        next.email = email;
      }
      ctx.state.profile = next;
      return result(next, ctx.kernel.change('profile', MOCK_PROFILE_ID));
    }),
  'onboarding.status': (_input, ctx) => onboardingStatus(ctx),
  'onboarding.complete': (input, ctx) =>
    ctx.kernel.once(str(record(input), 'idempotencyKey'), 'onboarding.complete', () =>
      completeOnboarding(ctx, input.skipped === true),
    ),
};
