import type { Attempt } from './attempts';
import type { Client } from './client';
import { status } from './jobs';
import { runs } from './pipelines';
import { fail, row, rows, segment, type Row } from './protocol';
import { login } from './reviews';

/** Newest manual runs of one branch that this account started since the first attempt. */
async function started(c: Client, ref: string, path: string, first: Attempt) {
  const branch = encodeURIComponent(ref);
  const list = c.gh
    ? path.replace(/dispatches$/, 'runs?event=workflow_dispatch&per_page=100&branch=' + branch)
    : c.gl
      ? '/pipelines?source=api&per_page=100&ref=' +
        branch +
        '&username=' +
        encodeURIComponent(c.t.handle)
      : '/pipelines/?sort=-created_on&pagelen=50&target.ref_name=' + branch;
  const data = await c.get(list);
  const found = rows(c.gl ? data : row(data)[c.gh ? 'workflow_runs' : 'values']);
  return found.filter((v) => {
    if ((v.head_branch ?? v.ref ?? row(v.target ?? {}).ref_name) !== ref) return false;
    const user = v.actor ?? v.creator;
    if (user !== undefined && login(user) !== c.t.handle) return false;
    return first.includes(v.created_at ?? v.created_on);
  });
}
/** Starts one run. A lost answer is resolved from the runs that exist now (L20 §5.9, R4070). */
async function start(c: Client, ref: string, path: string, body: unknown) {
  const repeated = await c.receipts.settle(
    { path, method: 'POST', body },
    async (first) => {
      const found = await started(c, ref, path, first);
      // The provider does not return the inputs, so two runs cannot be told apart.
      if (found.length > 1) return 'unclear';
      return found.length ? 'done' : 'absent';
    },
    'event',
  );
  if (!repeated) await c.write(path, body);
}
export async function dispatch(
  c: Client,
  workflow: string,
  ref: string,
  inputs: Record<string, unknown> = {},
) {
  if (c.gh)
    return start(c, ref, '/actions/workflows/' + segment(workflow) + '/dispatches', {
      ref,
      inputs,
    });
  if (c.gl) {
    if (workflow !== '.gitlab-ci.yml' && workflow !== 'default') fail('forge.action_unsupported');
    return start(c, ref, '/pipeline', {
      ref,
      variables: Object.entries(inputs).map(([key, v]) => ({ key, value: String(v) })),
    });
  }
  return start(c, ref, '/pipelines/', {
    target: {
      type: 'pipeline_ref_target',
      ref_type: 'branch',
      ref_name: ref,
      ...(workflow === 'default' ? {} : { selector: { type: 'custom', pattern: workflow } }),
    },
    variables: Object.entries(inputs).map(([key, v]) => ({ key, value: String(v) })),
  });
}
export async function cancel(c: Client, n: string) {
  const path = runs(c) + '/' + segment(n);
  const write = { path: path + (c.bb ? '/stopPipeline' : '/cancel'), method: 'POST' };
  const stopped = async () => (active(row(await c.get(path))) ? 'absent' : 'done');
  if (!(await c.receipts.settle(write, stopped, 'set'))) await c.write(write.path);
}
export function active(v: Row) {
  return ['running', 'queued'].includes(status(v));
}
