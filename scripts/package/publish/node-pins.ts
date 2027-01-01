/** The Node of the host bundles against the lists of its project (L29 §5.6). */
import * as z from 'zod';
import { basename } from 'node:path';
import type { Get } from './fetch.ts';
import { listed, signatureProblem } from './openpgp.ts';
import { sumsOf } from './runtimes.ts';

const Pins = z.looseObject({ version: z.string() });
const Pin = z.object({ url: z.url(), size: z.int(), sha256: z.string() });

export async function nodePinProblems(
  pins: unknown,
  targets: readonly string[],
  keys: string,
  get: Get,
): Promise<string[]> {
  const all = Pins.parse(pins);
  const { version } = all;
  const lists = new Map<string, string>();
  const problems: string[] = [];
  for (const target of targets) {
    const pin = Pin.safeParse(all[target]);
    if (!pin.success) {
      problems.push('no pin for ' + target);
      continue;
    }
    const { url, sha256 } = pin.data;
    const sums = sumsOf({ kind: 'node', version, url });
    if (!url.includes(`/v${version}/`)) problems.push(`${target} has another version of Node`);
    let list = lists.get(sums.url);
    if (list === undefined) {
      const data = await get(sums.url);
      const wrong = sums.signed
        ? signatureProblem(data, await get(sums.url + '.sig'), keys)
        : undefined;
      if (wrong !== undefined) problems.push(`${sums.url}: ${wrong}`);
      list = data.toString('utf8');
      lists.set(sums.url, list);
    }
    const name = basename(new URL(url).pathname);
    if (listed(list, name) !== sha256) problems.push(`${name} has another hash in ${sums.url}`);
  }
  return problems;
}
