/**
 * The page of a release, for a person to edit before it is public. `git-cliff` cannot read this
 * repository, whose object ids are SHA-256, so the list comes from `git log` (R5475).
 */
import { execFileSync } from 'node:child_process';
import type { Summary } from './gather.ts';
import type { PackageTarget } from './names.ts';

/** `core/db: add a table` → the area `core` and the text after it. */
const SUBJECT = /^([a-z0-9][\w./+-]*(?: [a-z][\w-]*)?): (.+)$/i;
const LEFT_OUT = /^(?:Merge |Revert "Merge |TEMPORARY)/;
const OTHER = 'other';

export function byArea(subjects: readonly string[]): string {
  const areas = new Map<string, string[]>();
  for (const subject of subjects) {
    if (LEFT_OUT.test(subject)) continue;
    const [, place = OTHER, text = subject] = SUBJECT.exec(subject) ?? [];
    const [area = place, ...rest] = place.split('/');
    const line = rest.length > 0 ? `${rest.join('/')}: ${text}` : text;
    areas.set(area, [...(areas.get(area) ?? []), `- ${line}`]);
  }
  return [...areas]
    .sort(([a], [b]) => (a === OTHER ? 1 : b === OTHER ? -1 : a < b ? -1 : 1))
    .map(([area, lines]) => `### ${area}\n\n${lines.join('\n')}`)
    .join('\n\n');
}

/** The subjects since the release before this one. Undefined: there is none before. */
export function subjectsSince(root: string, version: string): string[] | undefined {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  // Who has a stable version compares with a stable one.
  const only = version.includes('-') ? [] : ['--exclude', 'v*-*'];
  let before: string;
  try {
    before = git('describe', '--tags', '--abbrev=0', '--match', 'v*', ...only, 'HEAD^').trim();
  } catch {
    return undefined;
  }
  return git('log', '--no-merges', '--reverse', '--format=%s', `${before}..HEAD`)
    .split('\n')
    .filter(Boolean);
}

const NAMES: Readonly<Record<PackageTarget, string>> = {
  'darwin-arm64': 'macOS with Apple silicon',
  'darwin-x64': 'macOS with Intel',
  'win32-x64': 'Windows x64',
  'win32-arm64': 'Windows on ARM',
  'linux-x64': 'Linux x64',
  'linux-arm64': 'Linux arm64',
};

const FIRST_START = {
  darwin: `### macOS: the first start

This build is not signed by Apple, so macOS refuses the first start.

1. Compare the checksum: \`shasum -a 256 --ignore-missing -c SHA256SUMS\`.
2. Move Koda to Applications and open it once. macOS refuses.
3. Open System Settings, Privacy & Security, and choose **Open Anyway**. Or run
   \`xattr -dr com.apple.quarantine /Applications/Koda.app\`.

Koda tells you about a new version, and you install it by hand. After each one macOS may ask again for
the keychain, and Screen Recording and Accessibility have to be given again.`,
  win32: `### Windows: the first start

This build is not signed, so Windows warns.

1. Compare the checksum: \`Get-FileHash .\\Koda-Setup-*.exe\` with the line in \`SHA256SUMS\`.
2. Start the installer. At "Windows protected your PC" choose **More info**, then **Run anyway**.

Koda tells you about a new version, and you install it by hand.`,
  linux: `### Linux: the first start

- AppImage: \`chmod +x Koda-*.AppImage\`, and start it. Ubuntu 23.10 and later let it start only with an
  AppArmor profile, which the \`deb\` brings. [The ways out]({docs}/linux-sandbox.md).
- \`deb\`: \`sudo apt install ./Koda-*.deb\`.`,
} as const;

export interface Page {
  summary: Summary;
  /** Undefined for the first release. */
  subjects: readonly string[] | undefined;
  publicKey: string;
  /** GitHub made the statement of where the files come from. */
  attested: boolean;
  repository: string;
}

export function page({ summary, subjects, publicKey, attested, repository }: Page): string {
  const { packages } = summary;
  const changes = subjects && byArea(subjects);
  if (changes === '') throw new Error('Nothing changed since the last release');
  const systems = (['darwin', 'win32', 'linux'] as const).filter((platform) =>
    packages.some(
      ({ target, shipped, signed }) =>
        shipped && target.startsWith(platform) && (platform === 'linux' || !signed),
    ),
  );
  const docs = `https://github.com/${repository}/blob/main/docs`;
  const told = packages.flatMap(({ target, shipped, preview }) =>
    !shipped
      ? [`- ${NAMES[target]}: this version does not start there, so it has no download.`]
      : preview
        ? [`- ${NAMES[target]}: built and tested under emulation, so its files say \`-preview\`.`]
        : [],
  );
  return [
    '## What changed',
    changes ?? 'This is the first release.',
    ...(told.length > 0 ? ['## Known about this version', told.join('\n')] : []),
    '## Install',
    ...systems.map((platform) => FIRST_START[platform].replace('{docs}', docs)),
    '## Check a download',
    [
      '`SHA256SUMS` has every file, and `SHA256SUMS.minisig` is its signature:',
      '',
      '```',
      `minisign -Vm SHA256SUMS -P ${publicKey}`,
      '```',
      ...(attested
        ? [
            '',
            'GitHub states which workflow made a file:',
            '',
            '```',
            `gh attestation verify <file> --repo ${repository}`,
            '```',
          ]
        : []),
    ].join('\n'),
    '',
  ].join('\n\n');
}
