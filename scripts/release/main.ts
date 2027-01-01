/** The steps of `index.ts`, one for each line of the workflows (L29 §5.7). */
import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { KODA_CIMD_URL, validateClientDocument } from '../../src/contracts/oauth.ts';
import { repositoryPage } from '../../src/main/updates/names.ts';
import type { Env } from '../package/track.ts';
import { begin, tracks } from './begin.ts';
import { cask, propose } from './cask.ts';
import { gather, readSummary, sums } from './gather.ts';
import { onGitHub, type Releases } from './github.ts';
import { openKeychain, security, type Security } from './keychain.ts';
import { PackageTargetSchema, channelOf, versionOf } from './names.ts';
import { page, subjectsSince } from './notes.ts';
import { unpackRelay } from './relay.ts';
import { rollOut, signAgain } from './rollout.ts';
import { feedProblems, seal } from './seal.ts';
import { pack } from './ship.ts';
import { minisign, PUBLIC_KEY, type Signer } from './sign.ts';
import { attachable, draft } from './draft.ts';

export interface Outside {
  root: string;
  env: Env;
  /** Milliseconds. */
  now: () => number;
  sign: Signer;
  releases: Releases;
  /** The program of macOS for keychains. */
  security: Security;
  /** Appends to the file that this variable names, for the next steps of the job. */
  tell: (to: 'GITHUB_OUTPUT' | 'GITHUB_ENV', values: Readonly<Record<string, string>>) => void;
  say: (line: string) => void;
}

export function real(): Outside {
  const { env } = process;
  return {
    ...{ root: resolve(import.meta.dirname, '../..'), env, sign: minisign(env) },
    now: () => Date.now(),
    security,
    releases: onGitHub(env['GITHUB_REPOSITORY'] ?? ''),
    tell(to, values) {
      const file = env[to];
      const lines = Object.entries(values).map(([name, value]) => `${name}=${value}\n`);
      if (file) appendFileSync(file, lines.join(''));
    },
    say: (line) => void process.stdout.write(`${line}\n`),
  };
}

const text = (outside: Outside, ...path: string[]) =>
  readFileSync(join(outside.root, ...path), 'utf8');
function needs(env: Env, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
const manifestOf = (outside: Outside) =>
  JSON.parse(text(outside, 'package.json')) as { version: string; repository: { url: string } };
const repositoryOf = (outside: Outside) =>
  new URL(repositoryPage(manifestOf(outside).repository.url)).pathname.slice(1);
const rolloutOf = (outside: Outside) => ({
  ...{ releases: outside.releases, sign: outside.sign, now: outside.now() },
  publicKey: needs(outside.env, PUBLIC_KEY),
});

type Step = (outside: Outside, ...words: string[]) => void;
/** Paths are relative to the repository. */
const STEPS: Readonly<Record<string, Step>> = {
  /** The tag, the version and the key. Nothing is built before it passes. */
  begin(outside) {
    const { env, sign, tell, say } = outside;
    const { version } = manifestOf(outside);
    const tag = needs(env, 'GITHUB_REF_NAME');
    const known = begin({ tag, version, readme: text(outside, 'README.md'), env, sign });
    const base = `https://github.com/${repositoryOf(outside)}/releases/download/${tag}/`;
    tell('GITHUB_OUTPUT', { ...known, base });
    say(`${tag} on the channel ${known.channel}`);
  },
  tracks({ env, tell, say }) {
    const found = tracks(env);
    tell('GITHUB_OUTPUT', found);
    say(`signed: mac ${found.mac}, windows ${found.windows}`);
  },
  keychain({ env, tell, security: run }) {
    tell('GITHUB_ENV', { ...openKeychain(env, randomBytes(24).toString('hex'), run) });
  },
  /** `uv <folder>`: the archives of uv against what GitHub states about its releases (L29 §5.10). */
  uv({ root, releases, say }, folder = '') {
    const files = readdirSync(join(root, folder)).filter((name) => /^runtime-uv-/.test(name));
    if (files.length === 0) throw new Error(`There is no uv in ${folder}`);
    for (const name of files) releases.attested(join(root, folder, name), 'astral-sh/uv');
    say(`${files.length} archives come from astral-sh/uv`);
  },
  /** `pack <target> <outcome of the smoke run> [emulated]` */
  pack({ root, say }, target, outcome = '', how) {
    pack(root, PackageTargetSchema.parse(target), outcome, how === 'emulated');
    say(`${target}: ${outcome}`);
  },
  /** `gather <folder of the packages> <folder of the release>` */
  gather(outside, from = '', to = '') {
    const { root, say } = outside;
    const { version } = manifestOf(outside);
    for (const one of gather(join(root, from), join(root, to), version).packages)
      say(
        one.shipped
          ? `${one.target}: in, ${one.signed ? 'signed' : 'unsigned'}${one.preview ? ', a preview' : ''}`
          : `::error::${one.target}: its smoke run failed, so it is not in the release`,
      );
  },
  sums: ({ root }, folder = '') => sums(join(root, folder)),
  seal({ root, sign, env, now, say }, folder = '') {
    const publicKey = needs(env, PUBLIC_KEY);
    say(`signed: ${seal(join(root, folder), { sign, publicKey, now: now() }).join(', ')}`);
  },
  /** The feeds, read as an installed Koda will read them. */
  feeds({ root, say }, folder = '') {
    const problems = feedProblems(join(root, folder));
    if (problems.length > 0) throw new Error(problems.join('\n'));
    say('every package finds its update');
  },
  /** `notes <folder of the release> <file>` */
  notes(outside, folder = '', file = '') {
    const summary = readSummary(join(outside.root, folder));
    const made = page({
      summary,
      subjects: subjectsSince(outside.root, summary.version),
      publicKey: needs(outside.env, PUBLIC_KEY),
      attested: outside.env['ATTESTED'] === 'success',
      repository: repositoryOf(outside),
    });
    writeFileSync(join(outside.root, file), made);
  },
  /** `draft <folder of the release> <file with the notes>` */
  draft(outside, folder = '', notes = '') {
    const { version } = readSummary(join(outside.root, folder));
    const files = attachable(join(outside.root, folder));
    draft(outside.releases, { version, notes: text(outside, notes), files });
    outside.say(`The draft of v${version} has ${files.length} files. A person publishes it.`);
  },
  /** After a person published the release: its feeds get the date of now, and beta gets them too. */
  published(outside) {
    const version = versionOf(needs(outside.env, 'GITHUB_REF_NAME'));
    outside.say(`${version} is live on ${rollOut(rolloutOf(outside), version).join(' and ')}`);
    outside.tell('GITHUB_OUTPUT', { version, channel: channelOf(version) });
  },
  rollout(outside) {
    const version = versionOf(`v${needs(outside.env, 'VERSION')}`);
    const percentage = needs(outside.env, 'PERCENTAGE');
    if (!/^\d{1,3}$/.test(percentage)) throw new Error('The percentage is a number from 0 to 100');
    const channels = rollOut(rolloutOf(outside), version, Number(percentage));
    outside.say(`${version} goes to ${percentage} % on ${channels.join(' and ')}`);
  },
  resign: (outside) => outside.say(`signed again: ${signAgain(rolloutOf(outside)).join(', ')}`),
  /** The site has the document that this version of Koda names to an OAuth server, and no other. */
  pages(outside) {
    const document: unknown = JSON.parse(text(outside, 'site/oauth/client.json'));
    if (!validateClientDocument(KODA_CIMD_URL, document))
      throw new Error('site/oauth/client.json is not the document of KODA_CIMD_URL');
  },
  /** `relay <folder>`: what the image of the relay is built from. */
  relay({ root, releases, env }, folder = '') {
    const version = versionOf(needs(env, 'GITHUB_REF_NAME'));
    unpackRelay(releases, {
      version,
      publicKey: needs(env, PUBLIC_KEY),
      folder: join(root, folder),
    });
  },
  cask(outside) {
    const { env, releases, say } = outside;
    const version = versionOf(needs(env, 'GITHUB_REF_NAME'));
    const repository = repositoryOf(outside);
    if (!env['GH_TOKEN'] || channelOf(version) === 'beta')
      return say('No cask: there is no HOMEBREW_TAP_TOKEN, or this is a beta version');
    const made = cask({
      ...{ sums: releases.read(`v${version}`, 'SHA256SUMS').toString(), version, repository },
    });
    if (!made) return say('No cask: this version has no zip for both processors of a Mac');
    say(propose(`${repository.split('/')[0]}/homebrew-koda`, version, made));
  },
};

export async function main(args: readonly string[], outside: Outside): Promise<void> {
  const [name = '', ...words] = args;
  const step = Object.hasOwn(STEPS, name) ? STEPS[name] : undefined;
  if (!step) throw new Error(`Say one of ${Object.keys(STEPS).join(', ')}`);
  await step(outside, ...words);
}
