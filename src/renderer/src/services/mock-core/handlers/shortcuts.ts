import {
  SHORTCUT_CATALOGUE,
  shortcutBindingProblem,
  shortcutConflicts,
  shortcutSpec,
  type ShortcutSpec,
} from '@koda/contracts/shortcuts';
import { fail, optionalKey, result, str } from '../kernel';
import type { MockContext, MockHandlers } from './types';

/** The mock answers as a Windows/Linux Core would (`mod` = Ctrl). */
const PLATFORM = 'other' as const;
const KEY = 'shortcuts.overrides';

type Overrides = Record<string, string[]>;

function overrides(ctx: MockContext): Overrides {
  return { ...(ctx.state.setting(KEY) as Overrides) };
}

function view(spec: ShortcutSpec, all: Overrides) {
  return {
    id: spec.id,
    group: spec.group,
    labelKey: spec.labelKey,
    defaultKeys: { mac: [...spec.defaultKeys.mac], other: [...spec.defaultKeys.other] },
    context: spec.context,
    scope: spec.scope,
    keys: Object.hasOwn(all, spec.id) ? [...(all[spec.id] ?? [])] : null,
  };
}

/** `settings.shortcuts` / `settings.setShortcut` (L26 §5.4) over `shortcuts.overrides`. */
export const shortcutHandlers: MockHandlers = {
  'settings.shortcuts': (_input, ctx) => {
    const all = overrides(ctx);
    return SHORTCUT_CATALOGUE.map((spec) => view(spec, all));
  },
  'settings.setShortcut': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'settings.setShortcut', () => {
      const id = str(input, 'id');
      const spec = shortcutSpec(id);
      if (!spec) fail('shortcut.invalid', id);
      const all = overrides(ctx);
      const keys = Array.isArray(input.keys) ? input.keys.map(String) : null;
      let replaced: string[] = [];
      if (keys === null) {
        delete all[id];
      } else {
        const problem = shortcutBindingProblem(spec, keys, PLATFORM);
        if (problem) fail(problem, id);
        const conflicts = shortcutConflicts(id, keys, all, PLATFORM);
        if (conflicts.length > 0 && input.replace !== true) fail('shortcut.conflict', id);
        for (const other of conflicts) all[other] = [];
        replaced = conflicts;
        all[id] = keys;
      }
      ctx.state.settings.set(KEY, all);
      const seq = ctx.kernel.change('settings', KEY);
      return result({ shortcut: view(spec, all), conflicts: replaced }, seq);
    }),
};
