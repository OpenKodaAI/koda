import type { GitRefs } from '../paths/git-refs';
import { publisherName, says } from './publish';
import { gitSubcommand } from './git';
import type { PathJudge } from './judge';
import { READ_ONLY_PROGRAMS } from './readonly';
import type { ShellTarget, SimpleCommand, Word } from './types';

/**
 * Commands that release, deploy or make something public (L09 §5.5, §5.7.4, R5742). They add class
 * `publish`, as the tools of Git and the code hosts do. Unlike the publish of a package they are
 * daily work for an agent that may publish, so step 21 does not ask for them.
 */

type Paths = readonly (readonly string[])[];
const IMAGES: Paths = [['push'], ['image', 'push'], ['compose', 'push']];
const DEPLOY: Paths = [['deploy']];
const RELEASES: Readonly<Record<string, Paths>> = {
  gh: [
    ['release', 'create'],
    ['release', 'upload'],
    ['release', 'edit'],
    ['pr', 'merge'],
  ],
  glab: [
    ['release', 'create'],
    ['release', 'upload'],
    ['mr', 'merge'],
    ['mr', 'accept'],
  ],
  docker: IMAGES,
  podman: IMAGES,
  nerdctl: IMAGES,
  buildah: [['push']],
  helm: [['push']],
  oras: [['push']],
  crane: [['push']],
  vercel: [['deploy'], ['promote'], ['redeploy']],
  netlify: DEPLOY,
  fly: [['deploy'], ['launch']],
  flyctl: [['deploy'], ['launch']],
  wrangler: [['deploy'], ['publish'], ['pages', 'deploy'], ['versions', 'deploy']],
  firebase: DEPLOY,
  railway: [['up'], ['deploy']],
  gcloud: [
    ['app', 'deploy'],
    ['run', 'deploy'],
    ['functions', 'deploy'],
  ],
  serverless: DEPLOY,
  sls: DEPLOY,
  sam: DEPLOY,
  cdk: DEPLOY,
  eb: DEPLOY,
};

/** Commands that make something public only with an option. */
const WITH_OPTION: Readonly<Record<string, readonly { path: readonly string[]; is: RegExp }[]>> = {
  gh: [
    { path: ['repo', 'create'], is: / --public / },
    { path: ['repo', 'edit'], is: / --visibility[= ]public / },
    { path: ['gist', 'create'], is: / (-p|--public) / },
  ],
  glab: [{ path: ['repo', 'create'], is: / (-P|--public) / }],
  docker: [
    { path: ['build'], is: / --push / },
    { path: ['buildx', 'build'], is: / --push / },
  ],
};

const onlyAsks = (args: readonly string[]) =>
  args.some((text) => ['-h', '--help', '-v', '--version'].includes(text));

function programReleases(name: string, args: readonly string[]): boolean {
  if (onlyAsks(args)) return false;
  // Without a command it deploys the folder.
  if (name === 'vercel' && !args.some((text) => !text.startsWith('-'))) return true;
  const own = Object.hasOwn(RELEASES, name) ? RELEASES[name] : undefined;
  const options = Object.hasOwn(WITH_OPTION, name) ? WITH_OPTION[name] : undefined;
  const line = ` ${args.join(' ')} `;
  return (
    !!own?.some((path) => says(path, args)) ||
    !!options?.some(({ path, is }) => says(path, args) && is.test(line))
  );
}

/** Branches that a team shares, where nothing on the disk tells more. */
const SHARED_BRANCH = /^(main|master|trunk|production)$/;
const VERSION_TAG = /^v?\d+(\.\d+)+/;
/** Options of `git push` that take the next word. */
const PUSH_VALUE = new Set(['-o', '--push-option', '--receive-pack', '--exec', '--repo']);

type Release = 'yes' | 'unsure' | 'no';

/**
 * `git push` to the main branch or of a tag. Without the name of a branch it sends the one that is
 * checked out, and where that cannot be told (a host, no repository there) the answer is `unsure`.
 */
function pushReleases(args: readonly Word[], refs: () => GitRefs | null): Release {
  const names: string[] = [];
  for (let k = 0; k < args.length; k += 1) {
    const text = args[k]?.text ?? '';
    if (PUSH_VALUE.has(text)) k += 1;
    else if (/^--(tags|follow-tags|all|branches|mirror)$/.test(text)) return 'yes';
    else if (text === '--dry-run' || text === '-n') return 'no';
    else if (!text.startsWith('-')) names.push(text);
  }
  const here = refs();
  const shared = (name: string | null | undefined): Release => {
    if (!name) return 'unsure';
    const known = !!here?.main.includes(name) || !!here?.isTag(name);
    return known || SHARED_BRANCH.test(name) || VERSION_TAG.test(name) ? 'yes' : 'no';
  };
  const sent = names.slice(1);
  if (sent.length === 0) return shared(here?.branch);
  const answers = sent.map((spec): Release => {
    if (spec === 'tag' || spec.includes('refs/tags/')) return 'yes';
    const to = spec.replace(/^\+/, '').split(':').at(-1) ?? '';
    return shared(['HEAD', '@'].includes(to) ? here?.branch : to.replace(/^refs\/heads\//, ''));
  });
  return answers.includes('yes') ? 'yes' : answers.includes('unsure') ? 'unsure' : 'no';
}

/** The folder of `git -C <dir>`, each one from the one before. */
function gitFolder({ args }: SimpleCommand, judge: PathJudge): string {
  let folder = '.';
  for (const [k, { text }] of args.entries()) {
    if (text === 'push') break;
    const next = args[k + 1]?.text;
    if (text === '-C' && next)
      folder = /^([\\/]|[A-Za-z]:)/.test(next) ? next : `${folder}/${next}`;
  }
  return judge.resolve(folder);
}

export function releases(command: SimpleCommand, target: ShellTarget, judge: PathJudge): Release {
  const words = [command.program, ...command.args].flatMap((word) => (word ? [word] : []));
  const reads = target === 'posix' && READ_ONLY_PROGRAMS.has(command.base ?? '');
  let answer: Release = 'no';
  for (const [k, word] of words.slice(0, reads ? 1 : undefined).entries()) {
    const name = publisherName(word.text, target);
    const args = words.slice(k + 1);
    if (name !== 'git') {
      const texts = args.map(({ text }) => text);
      if (programReleases(name, texts)) return 'yes';
      continue;
    }
    const git = { ...command, base: 'git', args };
    const said = gitSubcommand(git);
    if (said?.sub !== 'push') continue;
    const is = pushReleases(said.args, () => judge.gitRefs?.(gitFolder(git, judge)) ?? null);
    if (is === 'yes') return is;
    if (is === 'unsure') answer = is;
  }
  return answer;
}
