import type Database from 'better-sqlite3';
import { RuleMatcherSchema } from '@koda/contracts/entities/guardrails';
import type { RestoredGrant } from '../ports';
import type { Row } from './types';

/**
 * How the native confirm names one permission that a backup brings back (L03 AC 39). Only names
 * that the person knows: a tool, a folder, an agent, the key of a setting. No sentence.
 */

const LABEL_MAX = 80;

/** One line of a dialog. A name from the database cannot start a line or turn the text around. */
function oneLine(text: string): string {
  const plain = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  return plain.length > LABEL_MAX ? `${plain.slice(0, LABEL_MAX - 1)}…` : plain;
}

function agentName(conn: Database.Database, id: unknown): string | undefined {
  if (typeof id !== 'string') return undefined;
  return conn.prepare('select name from agents where id = ?').pluck().get(id) as string | undefined;
}

/** What the rule matches when that is less than every call of the tool. */
function matched(stored: unknown): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(stored));
  } catch {
    return '';
  }
  const { data: matcher } = RuleMatcherSchema.safeParse(parsed);
  switch (matcher?.kind) {
    case 'command':
      return [matcher.program, ...matcher.args, ...(matcher.rest === 'any' ? ['*'] : [])].join(' ');
    case 'path':
      return matcher.glob;
    case 'literal_path':
      return matcher.path;
    case 'host':
      return matcher.host;
    case 'recipient':
      return matcher.target;
    default:
      return '';
  }
}

function ruleName(row: Row): string {
  const tool = typeof row.tool_name === 'string' ? row.tool_name : '';
  return [tool, matched(row.matcher)].filter((part) => part !== '').join(' ') || '*';
}

export function describeGrant(
  conn: Database.Database,
  table: string,
  key: string,
  row: Row,
): Pick<RestoredGrant, 'group' | 'label'> {
  if (table === 'trusted_folders') return { group: 'folders', label: oneLine(key) };
  if (table === 'guardrail_rules') {
    const agent = agentName(conn, row.agent_id);
    const label = agent ? `${ruleName(row)} (${agent})` : ruleName(row);
    return { group: row.effect === 'allow' ? 'rules' : 'other', label: oneLine(label) };
  }
  if (table === 'agents') return { group: 'other', label: oneLine(agentName(conn, key) ?? key) };
  if (table === 'chat_mode_grants') {
    const chat = conn
      .prepare('select title from conversations where id = ?')
      .pluck()
      .get(row.conversation_id) as string | undefined;
    const names = [agentName(conn, row.agent_id) ?? key, chat ?? ''].filter((name) => name !== '');
    return { group: 'other', label: oneLine(names.join(', ')) };
  }
  if (table === 'egress_hosts') return { group: 'other', label: oneLine(String(row.host)) };
  return { group: 'other', label: oneLine(table === 'settings' ? key : `${table} ${key}`) };
}
