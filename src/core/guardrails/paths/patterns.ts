import { components } from './scope';

/**
 * File name patterns of L09: sensitive files (§5.2 step 18), instruction files (§5.15 effect 2,
 * step 17) and CI/hook configuration (§5.15 "Independent of taint"). Matched on components,
 * case-insensitively (a `.ENV` on macOS is the same file).
 */

/** `.env`, `.env.*` except `.env.example`, `*.pem`, `*.key`, `id_*`. */
export function isSensitiveName(name: string): boolean {
  const n = name.toLowerCase();
  if (n === '.env') return true;
  if (n.startsWith('.env.')) return n !== '.env.example';
  return n.endsWith('.pem') || n.endsWith('.key') || n.startsWith('id_');
}

/** The same names as one glob, for a search without regard to case. It takes in `.env.example`. */
export const SENSITIVE_NAMES = '{.env,.env.*,*.pem,*.key,id_*}';

export function isSensitiveFile(path: string): boolean {
  const parts = components(path);
  return isSensitiveName(parts[parts.length - 1] ?? '');
}

const INSTRUCTION_NAMES = new Set(['agents.md', 'claude.md', 'gemini.md', '.cursorrules']);
const INSTRUCTION_DIRS = new Set(['.claude', '.agents', '.codex']);
/** `.cursor` holds other things too, so only the folder as a whole and its rules count. */
const INSTRUCTION_FOLDER_NAMES = new Set([...INSTRUCTION_DIRS, '.cursor']);

/**
 * An instruction file, or a directory that holds them (`.claude`, `.cursor`): moving a
 * directory into place writes everything in it (adv-m3 #4).
 */
export function isInstructionFile(path: string): boolean {
  const parts = components(path).map((p) => p.toLowerCase());
  const name = parts[parts.length - 1] ?? '';
  if (INSTRUCTION_NAMES.has(name) || INSTRUCTION_FOLDER_NAMES.has(name)) return true;
  if (name === 'rules' && parts[parts.length - 2] === '.cursor') return true;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i] ?? '';
    if (INSTRUCTION_DIRS.has(part)) return true;
    if (part === '.cursor' && parts[i + 1] === 'rules' && i + 1 < parts.length - 1) return true;
    if (part === '.github' && parts[i + 1] === 'copilot-instructions.md') return true;
  }
  return false;
}

/** CI and hook configuration, or a directory that holds it (`.github`, `.github/workflows`, `.husky`). */
export function isWorkflowFile(path: string): boolean {
  const parts = components(path).map((p) => p.toLowerCase());
  const name = parts[parts.length - 1] ?? '';
  if (name === '.gitlab-ci.yml' || name === '.husky' || name === '.github') return true;
  for (let i = 0; i < parts.length - 1; i++) {
    if (parts[i] === '.husky') return true;
    if (parts[i] === '.github' && parts[i + 1] === 'workflows') return true;
  }
  return false;
}

/** What a folder that is moved into place may hold that a write of its own would ask for. */
export const isGuardedName = (path: string) => isInstructionFile(path) || isWorkflowFile(path);
