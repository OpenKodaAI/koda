import { createHash } from 'node:crypto';
import { lfsUpload } from './lfs';
import * as z from 'zod';
import { isKodaError, KodaError } from '../../kernel';
import type { GitEndpoint, GitInvocation } from '../ports';
import { authorized } from '../policy';
import { command, destination, refused } from './arguments';
import type { Execute, ProjectGitDeps } from './process';
import { networkKey, type Setting } from './registry';
import { configuration, review } from './review';

type Transfer = NonNullable<GitInvocation['transfer']>;
const mismatch = () => new KodaError('git.credential_host_mismatch');

/** The address of the host is looked up here and not by Git, which would say `git.network` (R4834). */
function unanswered(error: unknown): never {
  if (isKodaError(error) && ['net.unreachable', 'net.timeout'].includes(error.code))
    throw new KodaError('git.network');
  throw error;
}

/** The pace of a transfer. They say neither where it goes nor whom it trusts. */
const PACE =
  /^http\.(?:postbuffer|lowspeed(?:limit|time)|version|maxrequests|minsessions|keepalive(?:idle|interval|count))$/i;
/** Whom TLS trusts, for one address or for all. The person may say it, a repository may not. */
const TRUST =
  /^http\.(?:.+\.)?(?:ssl(?:backend|cainfo|capath|version|cipherlist)|schannel(?:checkrevoke|usesslcainfo))$/i;
/** How to sign in to a proxy. Koda uses none here (`http.proxy=`), so this says nothing. */
const PROXY = /^http\.(?:.+\.)?proxy(?:authmethod|ssl(?:cert|key|certpasswordprotected|cainfo))$/i;
/** Koda gives these itself, with a value that is stronger. */
const OURS = /^http\.(?:proxy|sslverify|extraheader|curloptresolve|followredirects)$/i;

function restrictions(settings: Setting[]) {
  for (const { key, local, value } of settings) {
    if (
      /^(?:core\.gitproxy|remote\..+\.(?:uploadpack|receivepack|vcs|proxy|proxyauthmethod|serveroption)|fetch\.bundleuri|transfer\.bundleuri|extensions\.partialclone|remote\..+\.promisor)$/i.test(
        key,
      )
    )
      throw refused();
    if (local && /^url\./i.test(key)) throw refused();
    const known =
      OURS.test(key) || PACE.test(key) || (!local && (TRUST.test(key) || PROXY.test(key)));
    if (/^http\./i.test(key) && !known) throw refused();
    if (/^remote\..+\.(?:url|pushurl)$/i.test(key)) destination(value);
    if (/^remote\..+\.mirror$/i.test(key) && !/^(false|off|no|0)$/i.test(value)) throw refused();
  }
}
async function effective(exec: Execute, t: Transfer, overrides: string[], single: boolean) {
  const fetch = await exec(['ls-remote', '--get-url', '--end-of-options', t.remote], { overrides });
  const raw = fetch.stdout.toString().replace(/\r?\n$/, '');
  const fetched = destination(raw);
  if (t.direction !== 'push' || t.remote.includes(':')) return { url: fetched, raw };
  const push = await exec(['remote', 'get-url', '--push', '--all', '--end-of-options', t.remote], {
    overrides,
  });
  const result = z
    .array(z.string().min(1))
    .min(1)
    .safeParse(
      push.stdout
        .toString()
        .replace(/\r?\n$/, '')
        .split(/\r?\n/),
    );
  if (!result.success) throw refused();
  const urls = result.data.map(destination);
  const url = urls[0]!;
  // Git sends once per configured push URL, even when two entries name the same target.
  if ((single && urls.length !== 1) || urls.some((u) => u.href !== url.href)) throw mismatch();
  if (t.accountId && url.protocol === 'https:' && fetched.origin !== url.origin) throw mismatch();
  return { url, raw: result.data[0]!, separatePushUrl: fetched.href !== url.href };
}
function describe(url: URL): GitEndpoint {
  const protocol = url.protocol === 'ssh:' ? 'ssh' : 'https';
  return {
    host: url.hostname.toLowerCase().replace(/\.$/, ''),
    port: Number(url.port || (protocol === 'ssh' ? 22 : 443)),
    protocol,
    digest: createHash('sha256').update(url.href).digest('hex'),
  };
}
export async function endpoint(exec: Execute, t: Transfer, settings: Setting[]) {
  restrictions(settings);
  const target = await effective(exec, t, [], true);
  return {
    ...describe(target.url),
    ...(target.separatePushUrl ? { separatePushUrl: true as const } : {}),
  };
}
function assertTarget(i: GitInvocation, url: URL) {
  if (!i.agent) return;
  const target = i.agent.target;
  const current = describe(url);
  if (
    !target ||
    target.digest !== current.digest ||
    target.host !== current.host ||
    target.port !== current.port ||
    target.protocol !== current.protocol
  )
    throw new KodaError('code.git_config_changed');
  i.agent.check();
}
export async function transfer(
  d: ProjectGitDeps,
  i: GitInvocation,
  t: Transfer,
  exec: Execute,
  settings: Setting[],
  args: string[],
  sandboxed: boolean,
) {
  restrictions(settings);
  const { url, raw } = await effective(exec, t, args, !!i.agent);
  assertTarget(i, url);
  if (url.protocol === 'https:') {
    const help = await exec(['help', '--config'], { overrides: args });
    if (!/^http\.curloptresolve\r?$/im.test(help.stdout.toString()))
      throw new KodaError('git.version_too_old');
  }
  const accountId =
    !i.trustedHash && settings.some((s) => s.local && networkKey.test(s.key))
      ? undefined
      : t.accountId;

  async function recheck() {
    const current = await configuration(exec);
    if (
      JSON.stringify(current) !== JSON.stringify(settings) ||
      (i.trustedHash && (await review(d, i.cwd, current)).gitConfigHash !== i.trustedHash)
    )
      throw new KodaError('code.git_config_changed');
    if ((await effective(exec, t, args, !!i.agent)).raw !== raw) throw mismatch();
    if (i.agent?.pushHead) {
      const head = await exec(['rev-parse', '--verify', '--quiet', '--end-of-options', 'HEAD']);
      if (head.stdout.toString().trim() !== i.agent.pushHead)
        throw new KodaError('code.hash_stale');
    }
    assertTarget(i, url);
  }
  assertTarget(i, url);
  const grant =
    url.protocol === 'https:'
      ? await d
          .authorize({
            url: url.href,
            recheck,
            direction: t.direction,
            signal: i.signal,
            ...(accountId ? { accountId } : {}),
            ...(t.repoId ? { repoId: t.repoId } : {}),
          })
          .catch(unanswered)
      : undefined;
  try {
    if (grant && (grant.host !== url.hostname || grant.port !== Number(url.port || 443)))
      throw mismatch();
    const overrides = [
      ...args,
      ...(grant ? await authorized(url, accountId, grant, d.hostId !== undefined) : []),
    ];
    const protocol = grant ? 'https' : 'ssh';
    const credentialEnv = grant?.credential?.inline?.env;
    await recheck();
    if (t.direction === 'push' && i.argv[0] === 'ls-remote') {
      // A push URL can differ from the fetch URL. Never reconcile against the wrong repository.
      const probe = command(i.argv);
      probe[probe.indexOf('--end-of-options') + 1] = raw;
      return await exec(probe, { overrides, protocol, primary: true, credentialEnv });
    }
    if (t.direction === 'push') {
      if (i.agent) overrides.push('push.followTags=false', 'push.pushOption=');
      const ref = i.argv.at(-1)!;
      await lfsUpload(d, exec, settings, i.cwd, url, t.remote, ref, overrides, credentialEnv);
      await recheck();
    }
    return await exec(command(i.argv), {
      ...{ overrides, sandboxed, protocol, primary: true, credentialEnv },
    });
  } finally {
    await grant?.credential?.dispose();
  }
}
