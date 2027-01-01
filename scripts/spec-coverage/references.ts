import type { SpecFile } from './documents';

interface Block {
  id: string;
  location: string;
  heading: string;
  text: string;
  header: string[];
  cells: string[];
}

function tableCells(line: string) {
  return line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((s) => s.trim());
}

function blocks({ id, text, file }: SpecFile) {
  const result: Block[] = [];
  let heading = '';
  let header: string[] = [];
  let fence = false;
  let paragraph: Block | undefined;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fence = !fence;
      paragraph = undefined;
      continue;
    }
    if (fence) continue;
    if (!line.trim() || line.startsWith('#')) {
      if (line.startsWith('#')) heading = line;
      paragraph = undefined;
      header = [];
      continue;
    }
    const row = line.startsWith('|');
    const cells = row ? tableCells(line) : [];
    if (row && !header.length) header = cells;
    if (!row && paragraph && !/^(?:[-*]|\d+\.) /.test(line)) {
      paragraph.text += ' ' + line.trim();
      continue;
    }
    const block = {
      id,
      location: file + ':' + (index + 1),
      heading,
      text: line.trim(),
      header,
      cells,
    };
    result.push(block);
    paragraph = row ? undefined : block;
  }
  return result;
}

function tokens(text: string) {
  return [...text.matchAll(/`([.\w-]+)(?: \(L\d+\))?`/g)].map((m) => m[1] ?? '');
}

function names(text: string) {
  return [...text.matchAll(/`([a-z][\w-]*\.[\w.-]+)(?:\s+\{[^`]*\})?`/g)].map((m) => m[1] ?? '');
}

function keys(text: string) {
  const list = tokens(text);
  const first = list[0] ?? '';
  const area = first.slice(0, first.lastIndexOf('.'));
  return list.map((value) => (value.startsWith('.') ? area + value : value));
}

function eventUses({ header, cells, heading, text }: Block) {
  if (header[0] === 'Event' && /^### 3\.\d+ (?:Domain )?events\b/i.test(heading))
    return names(cells[0] ?? '');
  const uses = new Set<string>();
  // Transport streams, the per-session log and L18's internal intake use separate namespaces.
  const prose = text.replace(
    /\b(?:session event `[\w.]+`|internal event `[\w.]+`|event `[\w.]+` is removed|emits `[\w.]+` items)/gi,
    '',
  );
  for (const match of prose.matchAll(/\b(?:event|emits?)\s+`([\w.-]+\.[\w.-]+)`/gi)) {
    if (match[1]) uses.add(match[1]);
  }
  if (!/events?\b/i.test(heading) && !/domain events|^Emitted:/i.test(text)) return [...uses];
  const list =
    /(?<!Never )\b(?:domain events|emitted|consumed|persisted)(?: \([^:]*?\))?:\s+(?=`)/gi;
  for (const match of text.matchAll(list)) {
    const sentence = text.slice(match.index).split(/\.\s+/)[0] ?? '';
    for (const name of names(sentence.replace(/\([^)]*\)/g, ''))) uses.add(name);
  }
  return [...uses];
}

function declaredErrors(block: Block) {
  const { heading, header, cells, text } = block;
  if (header[0] === 'Code' && !/^see L\d+/.test(cells[1] ?? '')) return names(cells[0] ?? '');
  if (/\bError codes \(owned here\)/i.test(heading)) {
    return names(text.split(/\.\s/)[0]?.replace(/\([^)]*\)/g, '') ?? '');
  }
  const prefix =
    /\b(?:error codes defined here[^:]*|command validation errors \([^)]*\)|errors? \(catalogue entries, R17\)):\s*/i;
  const list = text.split(prefix)[1];
  return list ? names(list.split(/(?:\.\s|: |; )/)[0] ?? '') : [];
}

// Several modules declare their own failures in §3's Errors column or §6's failure table.
// An error of a different module in the same cell is a reference, never a new declaration.
const procedureModules: Record<string, string[]> = {
  L06: ['message', 'fork', 'handoff', 'rewind'],
  L07: ['context'],
  L08: ['tool'],
  L10: ['agent', 'template', 'import', 'export'],
  L11: ['memory', 'embedding'],
  L12: ['skill'],
  L13: ['knowledge'],
  L14: ['voice', 'artifact', 'upload', 'blob'],
  L15: ['mcp'],
  L16: ['integrations'],
  L17: ['tasks', 'workflow'],
  L18: ['automation', 'bridge'],
  L19: ['channel', 'worker'],
  L20: ['git', 'code', 'profile', 'worktree', 'terminal', 'forge'],
  L23: ['computer', 'browser'],
  L25: ['inbox'],
  L26: ['settings', 'shortcut', 'profile'],
  L29: ['app', 'update'],
};

function procedureErrors({ header, cells }: Block) {
  const column = cells[header.indexOf('Errors')] ?? '';
  if (/\(as frame\)/.test(column)) return [];
  return names(column.replace(/\([^)]*\)|errors as `[\w.]+`/gi, '')).filter(
    (name) => !name.startsWith('params.'),
  );
}

function moduleDeclarations(block: Block) {
  const modules = procedureModules[block.id];
  if (!modules) return [];
  const local = procedureErrors(block);
  if (/^## 6\./.test(block.heading) && block.cells.length) local.push(...names(block.text));
  if (/^##+ [3-6]\./.test(block.heading)) {
    for (const match of block.text.matchAll(
      /\b(?:throws|refuses with|returns|fails?(?: with)?|otherwise)\s+`([\w.]+)`/g,
    )) {
      if (match[1]) local.push(match[1]);
    }
  }
  return local.filter((code) => modules.includes(code.split('.')[0] ?? ''));
}

function errorUses(block: Block) {
  const { header, cells, text } = block;
  const used = new Set(procedureErrors(block));
  if (header[0] === 'Code' && /^see L\d+/.test(cells[1] ?? '')) {
    for (const name of names(cells[0] ?? '')) used.add(name);
  }
  for (const match of text.matchAll(/\b(?:error code|fails? with)\s+`([\w.-]+\.[\w.-]+)`/gi)) {
    if (match[1]) used.add(match[1]);
  }
  return [...used];
}

function registries(all: Block[], errors: string[]) {
  function registry(id: string, section: RegExp, key: string) {
    const rows = all.filter(
      (row) => row.id === id && section.test(row.heading) && row.header[0] === key,
    );
    return new Set(
      rows.flatMap((row) => (key === 'Key' ? keys(row.cells[0] ?? '') : names(row.cells[0] ?? ''))),
    );
  }
  const settings = registry('L26', /^### 5\.1\b/, 'Key');
  const events = registry('L18', /^### 2\.6\b/, 'Event');
  const sessionEvents = registry('L06', /^### 3\.4\b/, 'Type');
  const columns = new Set<string>();
  const owners = new Map<string, Block>();
  for (const block of all) {
    if (block.header[0] === 'Column')
      for (const name of tokens(block.cells[0] ?? '')) columns.add(name);
    for (const code of [...declaredErrors(block), ...moduleDeclarations(block)]) {
      const previous = owners.get(code);
      if (previous && previous.id !== block.id) {
        errors.push(`${block.location} error ${code} already defined at ${previous.location}`);
      }
      owners.set(code, block);
    }
  }
  return { settings, columns, events, sessionEvents, owners };
}

function settingUses({ text, heading, cells, header }: Block) {
  if (/\bSettings keys\b/i.test(heading)) {
    if (header[0] === 'Key') return keys(cells[0] ?? '');
    if (text.includes('registry')) return names(text);
  }
  return [...text.matchAll(/\bsetting\s+`([\w.-]+)`/gi)].map((match) => match[1] ?? '');
}

function checkRanges(
  { location, text, cells }: Block,
  settings: Set<string>,
  columns: Set<string>,
  errors: string[],
) {
  const sentences = cells.length ? [text] : text.split(/[.!?]\s+/);
  for (const sentence of sentences) {
    if (!/\brange\s+\d[\d ,.\w]*\s*[–—-]\s*\d/i.test(sentence) || /\bfixed\b/i.test(sentence))
      continue;
    if (
      !tokens(sentence).some(
        (name) => settings.has(name) || columns.has(name.split('.').at(-1) ?? ''),
      )
    ) {
      errors.push(`${location} range needs a registered setting, table column or fixed boundary`);
    }
  }
}

export function checkReferences(files: SpecFile[]): string[] {
  const all = files.flatMap(blocks);
  const errors: string[] = [];
  const { settings, columns, events, sessionEvents, owners } = registries(all, errors);
  for (const block of all) {
    const { location, text } = block;
    for (const key of settingUses(block)) {
      if (!settings.has(key)) errors.push(`${location} unknown L26 setting ${key}`);
    }
    for (const name of eventUses(block)) {
      const domain =
        /domain events?\b/i.test(text) ||
        (block.header[0] === 'Event' && /domain events/i.test(block.heading));
      if (!events.has(name) && (domain || !sessionEvents.has(name)))
        errors.push(`${location} unknown L18 event ${name}`);
    }
    for (const code of errorUses(block)) {
      if (!owners.has(code)) errors.push(`${location} undefined error ${code}`);
    }
    checkRanges(block, settings, columns, errors);
  }
  return errors;
}
