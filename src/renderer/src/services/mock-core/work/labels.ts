import { fail } from '../kernel';

/** Labels as the Core writes them (L17 §5.6). */
export function normalizeLabel(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '');
}

export function requireLabel(name: string): string {
  const clean = normalizeLabel(name);
  if (!clean) fail('rpc.invalid_input', 'label');
  return clean;
}

export const labelCode = (added: readonly string[], removed: readonly string[]) =>
  `::labels:${[...added.map((name) => `+${name}`), ...removed.map((name) => `-${name}`)].join(',')}`;
