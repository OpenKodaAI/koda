import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { linksOnTheWay, type HeldLinks } from './denied-ways';

/** Where denied paths lead while other commands run (L09 §5.9, R5440). */
describe.skipIf(process.platform === 'win32')('the links on the way to denied paths', () => {
  let root: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'koda-ways-')));
    mkdirSync(join(root, 'app'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const at = (path: string) => join(root, path);
  const held = (links: Record<string, string>): HeldLinks => ({
    roots: [root],
    links: new Map(Object.entries(links).map(([path, target]) => [at(path), target])),
  });

  it('R5440: a link that another command has away counts as that one found it', () => {
    writeFileSync(at('app/.env'), '');
    const { links, places } = linksOnTheWay(
      [at('app/.env')],
      [root],
      [held({ 'app/.env': '../shared/env' })],
    );
    expect([...places]).toContain(at('shared/env'));
    // This command can be the last one that ends, so it puts the link back too.
    expect(links).toEqual(new Map([[at('app/.env'), '../shared/env']]));
  });

  it('R5440: each place counts when the commands found different links', () => {
    symlinkSync('three', at('conf'));
    const { links, places } = linksOnTheWay(
      [at('conf/key')],
      [root],
      [held({ conf: 'one' }), held({ conf: 'two', two: 'four' })],
    );
    expect([...places].sort()).toEqual(['four/key', 'one/key', 'three/key'].map(at));
    expect(links.get(at('conf'))).toBe('one');
  });

  it('R5440: links in a circle end, and what is not on the way counts for nothing', () => {
    const circle = held({ app: 'other', other: 'app', elsewhere: 'secret' });
    const { places } = linksOnTheWay([at('app/key')], [root], [circle]);
    expect([...places]).toEqual([]);
    expect([...linksOnTheWay([at('app/key')], [root]).places]).toEqual([]);
  });
});
