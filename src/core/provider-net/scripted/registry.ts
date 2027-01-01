import type { LanguageModel } from 'ai';
import { KodaError, type Clock } from '../../kernel';
import { scriptedModel, type PlayerState } from './player';
import { ScriptedScriptSchema, type ScriptedUsage } from './schema';

/**
 * Scripts by provider connection (R125): `test.fakeModel.load` installs one, and from then on
 * provider-net answers that connection's model calls with the player instead of its vendor
 * (test builds only). Loading again replaces the script and forgets the recorded calls.
 */

/**
 * The player's provider name: present in a bundle exactly when the player is. The release bundle
 * check (L28 AC 12, `test/vite/scripted-bundle.test.ts`) asserts a release build has none.
 */
export const SCRIPTED_MODEL_SENTINEL = 'koda-scripted-model-player';

export interface ScriptedModels {
  /** Installs `script` for the connection; `rpc.invalid_input` when the loader refuses it. */
  load(connectionId: string, script: unknown): { turns: number };
  calls(connectionId: string): Record<string, unknown>[];
  /** Calls that were cut (scripted drop or the caller's abort), with the turn's `usageOnAbort`. */
  aborts(connectionId: string): readonly { call: number; usage: ScriptedUsage | undefined }[];
  has(connectionId: string | null | undefined): boolean;
  model(connectionId: string, slug: string): LanguageModel;
}

export function createScriptedModels(clock: Clock): ScriptedModels {
  const states = new Map<string, PlayerState>();
  const stateOf = (connectionId: string) => {
    const state = states.get(connectionId);
    if (!state) throw new KodaError('provider.no_model', { detail: 'no script loaded' });
    return state;
  };
  return {
    load(connectionId, script) {
      const value = typeof script === 'string' ? parseJson(script) : script;
      const parsed = ScriptedScriptSchema.safeParse(value);
      if (!parsed.success) {
        throw new KodaError('rpc.invalid_input', {
          detail: parsed.error.issues
            .slice(0, 5)
            .map((i) => `${i.path.join('.') || '(script)'}: ${i.message}`)
            .join('; '),
        });
      }
      states.set(connectionId, { script: parsed.data, used: new Set(), calls: [], aborts: [] });
      return { turns: parsed.data.turns.length };
    },
    calls: (connectionId) => [...(states.get(connectionId)?.calls ?? [])],
    aborts: (connectionId) => [...(states.get(connectionId)?.aborts ?? [])],
    has: (connectionId) => typeof connectionId === 'string' && states.has(connectionId),
    model: (connectionId, slug) =>
      scriptedModel(stateOf(connectionId), slug, clock, SCRIPTED_MODEL_SENTINEL),
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new KodaError('rpc.invalid_input', { detail: 'script is not JSON' });
  }
}
