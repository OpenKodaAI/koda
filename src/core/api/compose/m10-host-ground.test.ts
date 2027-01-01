import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeDriver } from '../../hosts/posix/testing';
import { realClock } from '../../kernel';
import { MOST_PLACES } from './m10-host-denied';
import { createHostGround, type HostGroundDeps } from './m10-host-ground';

/** What Koda knows about the denied paths of a host, while commands work there (L09 §5.9). */
describe.skipIf(process.platform === 'win32')('the denied paths of a host', () => {
  let t: Awaited<ReturnType<typeof fakeDriver>>;
  let home: string;
  let now = 0;
  let extra: string[] = [];
  let row: Record<string, unknown> = {};
  let ground: ReturnType<typeof createHostGround>;
  const at = (path: string) => join(home, path);
  const start = () => {
    ground = createHostGround({
      rows: { find: () => row } as unknown as HostGroundDeps['rows'],
      drivers: {} as HostGroundDeps['drivers'],
      extra: () => extra,
      vaultUnlocked: () => true,
      clock: { ...realClock, now: () => now },
    });
  };
  beforeEach(async () => {
    t = await fakeDriver();
    home = realpathSync(t.host.home);
    now = 1_000_000;
    extra = [at('work/app/.env')];
    row = {
      host_key_sha256: 'one',
      address: 'a',
      capabilities: { platform: 'posix', os: 'Linux', folders: { home } },
    };
    mkdirSync(at('work/shared'), { recursive: true });
    mkdirSync(at('work/app'));
    writeFileSync(at('work/shared/env'), 'TOKEN');
    start();
  });
  afterEach(() => t.close());

  const lead = (to: string | null) => {
    rmSync(at('work/app/.env'), { force: true });
    if (to === null) writeFileSync(at('work/app/.env'), '');
    else symlinkSync(to, at('work/app/.env'));
  };
  /** A look when the last one is too old to count. */
  const look = async (driver = t.driver) => {
    now += 61_000;
    await ground.look('hst_fake', driver);
    return ground.machine('hst_fake').denylist();
  };

  it('R5440: what a denied link led to stays denied while a command has the link away', async () => {
    lead('../shared/env');
    expect(await look()).toContain(at('work/shared/env'));
    lead(null);
    expect(await look()).toContain(at('work/shared/env'));
    // The command goes on when the connection was lost, and so does this.
    expect(await look(await t.open())).toContain(at('work/shared/env'));
    lead('../other');
    writeFileSync(at('work/other'), '');
    expect(await look()).toEqual(expect.arrayContaining([at('work/shared/env'), at('work/other')]));
  });

  it('R5440: the places of an entry go when a person takes it from the list', async () => {
    lead('../shared/env');
    symlinkSync('shared', at('work/link'));
    extra.push(at('work/link/env2'));
    await look();
    const [first = ''] = extra.splice(0, 1);
    // At once, and not with the next look.
    expect(ground.machine('hst_fake').denylist()).not.toContain(at('work/shared/env'));
    expect(await look()).toContain(at('work/shared/env2'));
    lead(null);
    extra.push(first);
    expect(await look()).not.toContain(at('work/shared/env'));
  });

  it('R5440: another machine has no places of the one before, and a new address keeps them', async () => {
    lead('../shared/env');
    await look();
    lead(null);
    row['address'] = 'b';
    expect(await look()).toContain(at('work/shared/env'));
    row['host_key_sha256'] = 'two';
    expect(ground.machine('hst_fake').denylist()).not.toContain(at('work/shared/env'));
    expect(await look()).not.toContain(at('work/shared/env'));
  });

  it('R5440: after a restart the notes of the commands on the host say it', async () => {
    lead(null);
    const box = join(t.driver.scratch, 'prc_00000000000000000000000000.box');
    mkdirSync(box);
    writeFileSync(join(box, 'ways'), `L ${at('work/app/.env')}\nT ../shared/env\n`);
    extra.unshift(at("work/it's $HOME/key"));
    expect(await look()).toContain(at('work/shared/env'));
    rmSync(box, { recursive: true });
    start();
    expect(await look()).not.toContain(at('work/shared/env'));
  });

  it('R5440: nothing works there once an entry led to more places than Koda keeps', async () => {
    lead('../shared/env');
    await look();
    for (let n = 1; n < MOST_PLACES; n += 1) {
      lead(`../made${n}`);
      writeFileSync(at(`work/made${n}`), '');
      await look();
    }
    lead('../shared/env');
    expect(await look()).toContain(at('work/shared/env'));
    lead('../more');
    writeFileSync(at('work/more'), '');
    const denied = { messageRef: { params: { reason: 'denylisted_path' } } };
    await expect(look()).rejects.toMatchObject(denied);
    // One place is missing from now on, whatever the link says.
    lead('../shared/env');
    await expect(look()).rejects.toMatchObject(denied);
    await expect(ground.look('hst_fake', t.driver)).rejects.toMatchObject(denied);
    extra = [];
    await look();
  });
});
