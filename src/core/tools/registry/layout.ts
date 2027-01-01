import * as z from 'zod';
import type { ToolDefinitionView } from '@koda/contracts/entities/tool';
import type { Db, SettingsRepository } from '../../db';

export const TOOL_SEARCH = 'tool_search';
export const MAX_LOADED_DEFERRED = 64;
const DEFER_DEFAULT = 15_000;

const LoadedNames = z.array(z.string());

export function loadedNames(db: Db, sessionId: string) {
  const names = db.conn
    .prepare<[string], string>(
      'select tool_name from session_tools where session_id = ? order by loaded_at, tool_name',
    )
    .pluck()
    .all(sessionId);
  return LoadedNames.parse(names);
}

export function deferThreshold(settings: SettingsRepository) {
  const setting = settings.get('tools.deferThresholdTokens');
  return typeof setting === 'number' ? setting : DEFER_DEFAULT;
}

export function layout<T extends ToolDefinitionView>(
  deps: { db: Db; settings: SettingsRepository },
  views: readonly T[],
  sessionId: string,
  contextWindow: number | null,
  loadedTools?: readonly string[],
  threshold = deferThreshold(deps.settings),
) {
  const core = views.filter((v) => !v.deferred && v.name !== TOOL_SEARCH);
  const deferrable = views.filter((v) => v.deferred && v.name !== TOOL_SEARCH);
  const sum = deferrable.reduce((acc, v) => acc + v.tokenEstimate, 0);
  const windowCap = contextWindow === null ? Infinity : contextWindow * 0.1;
  const active = sum > Math.min(threshold, windowCap);
  if (!active) return { inline: [...core, ...deferrable], pending: [], active };
  const pending = new Map(deferrable.map((v) => [v.name, v]));
  const inline = [...core, ...views.filter((v) => v.name === TOOL_SEARCH)];
  for (const name of loadedTools ?? loadedNames(deps.db, sessionId)) {
    const loaded = pending.get(name);
    if (loaded) inline.push(loaded);
    pending.delete(name);
  }
  return { inline, pending: [...pending.values()], active };
}
