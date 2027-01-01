import { isAbsolute, win32 } from 'node:path';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { createRedactor } from '../../secrets';
import { privateArg, privateUrl } from './privacy';
import { checkName } from './package-pin';
import { checkConfig, endpointUrl, type Config } from './fields';
import { configHash, type Pins } from './identity';
import { readConfig, readPins } from './records';
import { rowSchema } from './row';
import { invalid } from './review';

function validatePins(c: Config, p: Pins) {
  const launch = c.launch;
  if (p.lockId && (!p.lockHash || p.lockId !== 'blb_' + p.lockHash)) invalid();
  validatePackage(launch, p, c.hostId);
  if (launch?.kind === 'oci' && (!launch.digest || launch.digest !== p.integrity)) invalid();
}

function validatePackage(launch: Config['launch'], p: Pins, hostId: string | undefined) {
  if (launch?.kind === 'npm' || launch?.kind === 'pypi') {
    const { selector, pattern } = checkName(launch);
    if (!pattern.test(selector) || !p.lockHash || !p.integrity || (!p.lockId && !hostId)) invalid();
  }
}

function validateFields(c: Config) {
  checkConfig(c);
  const redactor = createRedactor();
  if (c.cwd && !isAbsolute(c.cwd) && !win32.isAbsolute(c.cwd)) invalid();
  if (c.url && privateUrl(endpointUrl(c.url), redactor)) invalid();
  const args = c.args.map((arg) => (typeof arg === 'string' ? arg : { secret: true as const }));
  if (args.some((arg, i) => typeof arg === 'string' && privateArg(args, i, redactor))) invalid();
}

function detached(raw: unknown) {
  const r = rowSchema.parse(raw);
  const c = readConfig(r);
  validateFields(c);
  const p = readPins(r);
  validatePins(c, p);
  c.args = c.args.map((arg) => (typeof arg === 'string' ? arg : { ref: null }));
  c.env = c.env.map(({ key }) => ({ key, ref: null }));
  c.headers = c.headers.map(({ name }) => ({ name, ref: null }));
  c.urlMissing = Boolean(c.urlMissing || c.urlRef);
  c.urlRef = null;
  c.autoAcceptToolChanges = false;
  c.runInstallScripts = false;
  c.appOrigins = [];
  if (c.urlMissing && r.url_missing === undefined) invalid();
  return {
    id: r.id,
    args: JSON.stringify(c.args),
    env: JSON.stringify(c.env),
    headers: JSON.stringify(c.headers),
    ...(r.url_missing === undefined ? {} : { missing: +c.urlMissing }),
    hash: configHash(c, p, []),
  };
}

/** Detached copies only. Rebuild the review digest from validated fields without
 * resolving an external file or consulting a credential from the source machine. */
export function clearMcpReview(conn: WriteTx['conn']) {
  const missing = conn
    .prepare("select 1 from pragma_table_info('mcp_servers') where name='url_missing'")
    .get();
  const update = conn.prepare(`UPDATE mcp_servers SET enabled=0,consented_hash=NULL,
 config_hash=@hash,auto_accept_tool_changes=0,run_install_scripts=0,
 app_origins_json='[]',oauth_allowed_origins_json='[]',
 args_json=@args,env_json=@env,headers_json=@headers,url_ref=NULL
 ${missing ? ',url_missing=@missing' : ''} WHERE id=@id`);
  try {
    const rows = conn.prepare('select * from mcp_servers limit 101').all();
    if (rows.length > 100) invalid();
    return rows.map((raw) => {
      const row = detached(raw);
      update.run(row);
      return row.id;
    });
  } catch {
    throw new KodaError('mcp.invalid_config');
  }
}
