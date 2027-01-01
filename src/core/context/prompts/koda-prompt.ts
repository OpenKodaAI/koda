import type { PermissionMode } from '@koda/contracts/entities/conversation';
import * as T from './templates';

/**
 * Renders the Koda system prompt (L07 §5.2, section 3 of §5.1): the always-on sections, then the
 * conditional ones in the table's order. Deterministic: the same inputs give the same bytes.
 */

export interface KodaPromptInput {
  agent: string;
  role: string;
  user: string;
  mode: PermissionMode;
  agentLocale: string;
  /** Conditional sections (L07 §5.2 "When"). */
  memoryOrSkills: boolean;
  knowledge: boolean;
  /** Files section: the output folder when file tools are enabled, else null. */
  outputDir: string | null;
  coding: boolean;
  /** Channel conversations (L19 supplies its own text from M7; the base text until then). */
  channel: boolean;
  unattended: boolean;
}

/** Replaces `{name}` placeholders in one pass, so filled values are never re-expanded. */
export function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{([A-Za-z]+)\}/g, (whole, name: string) =>
    Object.hasOwn(values, name) ? (values[name] ?? whole) : whole,
  );
}

export function renderKodaPrompt(input: KodaPromptInput): string {
  const parts: string[] = [
    fill(T.IDENTITY, { agent: input.agent, role: input.role, user: input.user }),
    T.HONESTY,
    T.NEEDS_YOU,
    T.UNTRUSTED,
    T.TOOLS,
    T.OUTPUT_FORMAT,
  ];
  if (input.memoryOrSkills) parts.push(T.MEMORY_AND_SKILLS);
  if (input.knowledge) parts.push(T.KNOWLEDGE);
  if (input.outputDir !== null) parts.push(fill(T.FILES, { outputDir: input.outputDir }));
  parts.push(fill(T.PERMISSION_MODE, { mode: input.mode, modeText: T.MODE_TEXT[input.mode] }));
  parts.push(fill(T.LANGUAGE, { agentLocale: input.agentLocale }));
  if (input.coding) parts.push(T.CODING);
  if (input.channel) parts.push(T.CHANNEL);
  if (input.unattended) parts.push(T.UNATTENDED);
  return parts.join('\n\n');
}
