import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import configuration from '../../../electron-builder.config';
import { NAMES } from '../../../scripts/package/layout';
import { windowsWakes } from '../../../src/main/power/wake-windows';
import { REMOVAL_LIMIT_MS, removalFlags } from '../../../src/main/prepare-removal';

const root = resolve(import.meta.dirname, '../../..');
const { appId, nsis, deb } = configuration();

describe('the uninstaller of Windows', () => {
  const script = readFileSync(join(root, nsis?.include ?? ''), 'utf8');
  const macro = (name: string) =>
    script.match(new RegExp(`!macro ${name}\\n([\\s\\S]*?)\\n!macroend`))?.[1] ?? '';
  const steps = macro('customUnInstall');
  const at = (text: string) => {
    expect(steps, text).toContain(text);
    return steps.indexOf(text);
  };

  it('L29 AC 20: runs the clean-up of Koda first, takes the entries of Windows, then the data', () => {
    // electron-builder puts `customUnInstall` before the line that removes the files.
    const order = [
      '${IfNot} ${isUpdated}',
      'nsExec::ExecToLog',
      '\\Koda\\Wake',
      'CurrentVersion\\Run"',
      'StartupApproved\\Run"',
      'DeleteRegKey HKCU "Software\\Classes\\koda"',
      'RMDir /r "$kodaData"',
      'MessageBox',
    ].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // Nothing is outside of the question whether a newer Koda follows.
    expect(steps.trimStart().startsWith('${IfNot} ${isUpdated}')).toBe(true);
  });

  it('L29 AC 20: speaks of the names that Koda uses', () => {
    const wakes = windowsWakes({ systemRoot: 'C:\\Windows' } as Parameters<typeof windowsWakes>[0]);
    expect(steps).toContain(`/Delete /TN "${wakes.name(new Date(0))}" /F`);
    expect(steps).toContain('"${APP_ID}"');
    expect(readFileSync(join(root, 'src/main/desk.ts'), 'utf8')).toContain(
      `setAppUserModelId('${appId ?? ''}')`,
    );
    const flags = [...steps.matchAll(/StrCpy \$R0 "(--prepare-removal[^"]*)"/g)].map((m) => m[1]);
    expect(flags.map((line) => removalFlags((line ?? '').split(' ')))).toEqual([
      { wipeData: false },
      { wipeData: true },
    ]);
  });

  it('L29 AC 20: waits longer than Koda takes, and tells the folder when Koda did not finish', () => {
    const wait = Number(steps.match(/\/TIMEOUT=(\d+)/)?.[1]);
    expect(wait).toBeGreaterThan(REMOVAL_LIMIT_MS);
    expect(wait).toBeLessThanOrEqual(REMOVAL_LIMIT_MS + 15_000);
    // The data goes only after a clean-up that says it is whole, and only when it was asked for.
    expect(steps).toMatch(
      /\$\{If\} \$kodaDone == "0"\n\s+\$\{AndIf\} \$kodaWipe == 1\n\s+RMDir \/r "\$kodaData"/,
    );
    expect(steps).toMatch(
      /\$\{If\} \$kodaDone != "0"[\s\S]*MessageBox [^\n]*\$kodaData" \/SD IDOK/,
    );
    expect(macro('customUnInit')).toContain('StrCpy $kodaWipe 0');
  });

  it('L29 §5.11: gives Windows time to let go of the program, and says when it did not', () => {
    const goes = at('Delete "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"');
    // Koda itself does the clean-up, and its name decides whether the links are its own.
    expect(goes).toBeGreaterThan(at('nsExec::ExecToLog'));
    expect(goes).toBeGreaterThan(at('DeleteRegKey HKCU "Software\\Classes\\koda"'));
    const [, times, pause] =
      steps.match(/\$\{For\} \$R0 1 (\d+)[\s\S]*?Sleep (\d+)\n\s+\$\{Next\}/) ?? [];
    expect(Number(times) * Number(pause)).toBe(15_000);
    expect(steps.slice(goes)).toMatch(/MessageBox [^\n]*\$INSTDIR" \/SD IDOK\n\s+SetErrorLevel 2/);
  });

  it('L29 §5.11: has each text in both languages, and no other page of parts', () => {
    const texts = [...script.matchAll(/!insertmacro kodaText \$R\d((?:\s|\\)+"[^"]+"){2}/g)];
    expect(texts).toHaveLength(script.match(/!insertmacro kodaText/g)?.length ?? 0);
    // The compiler of electron-builder for Linux writes parts that the uninstaller cannot read.
    expect(script).not.toContain('customUnInstallSection');
  });
});

describe.skipIf(process.platform !== 'linux')('the script of the deb', () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const file = join(root, String(deb?.fpm?.[0]).replace('--before-remove=', ''));

  function run(reason: string, { stuck = false } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'koda-prerm-'));
    made.push(dir);
    const homes = ['ana', 'bo', 'daemon'].map((name) => join(dir, name));
    for (const home of homes) mkdirSync(join(home, '.config/autostart'), { recursive: true });
    const entry = '.config/autostart/dev.koda.app.desktop';
    for (const home of [homes[0], homes[2]]) writeFileSync(join(home ?? '', entry), 'x');
    const users = [`ana:x:1000:1000::${homes[0]}:/bin/sh`, `bo:x:1001:1001::${homes[1]}:/bin/sh`];
    const stub = (name: string, text: string) => {
      writeFileSync(join(dir, name), `#!/bin/sh\n${text}\n`);
      chmodSync(join(dir, name), 0o755);
    };
    stub('getent', `printf '%s\\n' '${users.join("' '")}' 'daemon:x:1:1::${homes[2]}:/bin/sh'`);
    // Notes who runs what. Koda itself is not there, or does not answer.
    stub(
      'runuser',
      `echo "$@" >> ${dir}/calls\ncase "$*" in *${NAMES.executable}\\ --*) exit ${stuck ? 124 : 0};; esac\nshift 3\nexec "$@"`,
    );
    const { status } = spawnSync('/bin/sh', [file, reason], {
      env: { PATH: `${dir}:/usr/bin:/bin` },
    });
    const calls = existsSync(join(dir, 'calls'))
      ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')
      : [];
    return { status, calls, there: homes.map((home) => existsSync(join(home, entry))) };
  }

  it('L29 AC 20: asks Koda, as each person who has the login item, and never for the data', () => {
    const { status, calls, there } = run('remove');
    expect(status).toBe(0);
    const koda = calls.filter((call) => call.includes('--prepare-removal'));
    expect(koda).toHaveLength(1);
    expect(koda[0]).toMatch(/^-u ana -- env -i HOME=\S+\/ana /);
    expect(koda[0]).toContain(`/opt/${NAMES.product}/${NAMES.executable} `);
    expect(koda[0]).not.toContain('--wipe-data');
    expect(calls.some((call) => call.startsWith('-u daemon'))).toBe(false);
    expect(there).toEqual([false, false, true]);
  });

  it('L29 AC 20: goes on when Koda does not end, and does nothing before a newer package', () => {
    expect(run('remove', { stuck: true })).toMatchObject({
      status: 0,
      there: [false, false, true],
    });
    expect(run('upgrade')).toEqual({ status: 0, calls: [], there: [true, false, true] });
  });
});
