import { cpSync, existsSync, globSync, mkdirSync, mkdtempSync, statSync } from 'node:fs';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import * as z from 'zod';

/**
 * Runs a workflow of GitHub in this process: jobs in their order, conditions, matrices, outputs and
 * artifacts. What a step does is up to the test, so nothing is started that the test does not know.
 */
const Texts = z.record(z.string(), z.coerce.string());
const Step = z.object({
  ...{ id: z.string().optional(), name: z.string().optional(), if: z.string().optional() },
  ...{ uses: z.string().optional(), run: z.string().optional(), shell: z.string().optional() },
  ...{ with: Texts.default({}), env: Texts.default({}) },
  'continue-on-error': z.boolean().default(false),
});
const Job = z.object({
  needs: z.union([z.string().transform((one) => [one]), z.array(z.string())]).default([]),
  if: z.string().optional(),
  'runs-on': z.string(),
  environment: z.union([z.string(), z.looseObject({ name: z.string() })]).optional(),
  permissions: z.record(z.string(), z.string()).optional(),
  strategy: z.object({ matrix: z.object({ include: z.array(Texts) }) }).optional(),
  outputs: Texts.default({}),
  env: Texts.default({}),
  steps: z.array(Step),
});
const Workflow = z.object({
  ...{ name: z.string(), on: z.record(z.string(), z.unknown()) },
  concurrency: z.object({ group: z.string(), 'cancel-in-progress': z.boolean() }),
  permissions: z.record(z.string(), z.string()).optional(),
  env: Texts.default({}),
  jobs: z.record(z.string(), Job),
});
export type Workflow = z.infer<typeof Workflow>;
export type WorkflowStep = z.infer<typeof Step>;

const root = resolve(import.meta.dirname, '../../..');
export const readWorkflow = (name: string): Workflow =>
  Workflow.parse(parse(readFileSync(join(root, '.github/workflows', name), 'utf8')));

type Values = Readonly<Record<string, string>>;
export interface Call {
  job: string;
  step: WorkflowStep;
  /** The words of `run` with every expression replaced. */
  line: string;
  env: Record<string, string>;
  /** The row of the matrix. */
  matrix: Values;
  /** The checkout of this job. */
  root: string;
  /** Output of the step, for `steps.<id>.outputs`. */
  tell(values: Readonly<Record<string, string>>): void;
  /** For the environment of every later step of the job. */
  keep(values: Readonly<Record<string, string>>): void;
}
export interface Runner {
  /** `secrets`, `vars`, `github`, `inputs`: what the expressions read. */
  contexts: Readonly<Record<string, object>>;
  /** The files of the repository. */
  checkout: string;
  work: string;
  /** Throws when the step fails. */
  step(call: Call): Promise<void> | void;
}

type Contexts = Readonly<Record<string, object>>;

/** The few forms that the workflows use. Any other one is an error, and not an empty text. */
function value(contexts: Contexts, words: string): string {
  const text = /^'([^']*)'$/.exec(words)?.[1];
  if (text !== undefined) return text;
  let found: unknown = contexts;
  if (!/^[\w-]+(?:\.[\w-]+)+$/.test(words)) throw new Error(`No value: ${words}`);
  for (const part of words.split('.'))
    found = found !== null && typeof found === 'object' ? Reflect.get(found, part) : undefined;
  return typeof found === 'string' ? found : '';
}
function holds(contexts: Contexts, state: { failed: boolean }, words: string): boolean {
  const all = words.replace(/^\$\{\{([\s\S]*)\}\}$/, '$1').trim();
  return all.split(/&&/).every((one) =>
    one.split(/\|\|/).some((part) => {
      const it = part.trim();
      if (it === 'always()' || it === '!cancelled()') return true;
      if (it === '!failure()') return !state.failed;
      const starts = /^startsWith\((\S+), (\S+)\)$/.exec(it);
      if (starts?.[1] && starts[2])
        return value(contexts, starts[1]).startsWith(value(contexts, starts[2]));
      const [left = '', sign, right = ''] = it.split(/ (==|!=) /);
      if (sign === undefined) return value(contexts, it) !== '';
      return (value(contexts, left) === value(contexts, right)) === (sign === '==');
    }),
  );
}
const filled = (contexts: Contexts, text: string) =>
  text.replace(/\$\{\{\s*(.+?)\s*\}\}/g, (_, words: string) => value(contexts, words));

/** As `upload-artifact` keeps them: below the deepest folder that all given paths share. */
function upload(store: string, from: string, name: string, paths: string) {
  const patterns = paths
    .split('\n')
    .map((one) => one.trim())
    .filter(Boolean);
  const fixed = patterns.map((one) => {
    const parts = one.split('/');
    const at = parts.findIndex((part) => part.includes('*'));
    const whole = at < 0 && statSync(join(from, one), { throwIfNoEntry: false })?.isDirectory();
    return whole ? parts : parts.slice(0, at < 0 ? -1 : at);
  });
  const [first = []] = fixed;
  let shared = first.length;
  for (const parts of fixed)
    while (parts.slice(0, shared).join('/') !== first.slice(0, shared).join('/')) shared -= 1;
  const base = join(from, ...first.slice(0, shared));
  const files = patterns.flatMap((one) => globSync(one, { cwd: from }));
  if (existsSync(join(store, name))) throw new Error(`Two artifacts have the name ${name}`);
  for (const file of files) {
    const to = join(store, name, relative(base, join(from, file)));
    mkdirSync(dirname(to), { recursive: true });
    cpSync(join(from, file), to, { recursive: true });
  }
  return files.length;
}
function download(store: string, to: string, { name, pattern, path = '.' }: Values) {
  const found = globSync(name ?? pattern ?? '*', { cwd: store });
  if (name !== undefined && found.length === 0) throw new Error(`There is no artifact ${name}`);
  for (const one of found)
    cpSync(join(store, one), join(to, path, name === undefined ? one : ''), { recursive: true });
}

const ancestors = (workflow: Workflow, name: string): string[] =>
  (workflow.jobs[name]?.needs ?? []).flatMap((one) => [one, ...ancestors(workflow, one)]);

/** The result of each job, by its name. A matrix has the worst of its rows. */
export async function runWorkflow(workflow: Workflow, runner: Runner) {
  const store = mkdtempSync(join(runner.work, 'artifacts-'));
  const results: Record<string, { result: string; outputs: Record<string, string> }> = {};
  for (const [name, job] of Object.entries(workflow.jobs)) {
    if (job.needs.some((need) => !results[need]))
      throw new Error(`${name} stands before what it needs`);
    // GitHub looks at everything that a job depends on, and not only at what it names.
    const before = ancestors(workflow, name).map((need) => results[need]?.result);
    const state = { failed: before.includes('failure') };
    const well = before.every((result) => result === 'success');
    const contexts = { ...runner.contexts, needs: results };
    const asks = job.if ?? '';
    const runs =
      (/(?:always|failure|cancelled)\(\)/.test(asks) || well) &&
      (asks === '' || holds(contexts, state, asks));
    const outputs: Record<string, string> = {};
    results[name] = { result: runs ? 'success' : 'skipped', outputs };
    if (!runs) continue;
    for (const matrix of job.strategy?.matrix.include ?? [{}]) {
      const folder = mkdtempSync(join(runner.work, `${name}-`));
      const done = await runJob({
        ...runner,
        store,
        folder,
        name,
        job,
        workflow,
        contexts,
        matrix,
      });
      if (done.failed) results[name].result = 'failure';
      for (const [key, text] of Object.entries(job.outputs))
        outputs[key] = filled({ ...contexts, ...done.contexts }, text);
    }
  }
  return results;
}

interface JobRun extends Runner {
  store: string;
  folder: string;
  name: string;
  job: z.infer<typeof Job>;
  workflow: Workflow;
  matrix: Values;
}
async function runJob(run: JobRun) {
  const { job, folder, store } = run;
  const image = filled({ ...run.contexts, matrix: run.matrix }, job['runs-on']);
  const os = image.startsWith('macos') ? 'macOS' : image.startsWith('win') ? 'Windows' : 'Linux';
  const steps: Record<string, { outcome: string; outputs: Record<string, string> }> = {};
  const contexts = { ...run.contexts, matrix: run.matrix, runner: { os }, steps };
  const state = { failed: false, said: '' };
  const kept: Record<string, string> = {};
  for (const step of job.steps) {
    const wanted = step.if ?? 'success()';
    if (state.failed && !wanted.includes('always()')) continue;
    if (step.if && !holds(contexts, state, step.if)) continue;
    const mine = { outcome: 'success', outputs: {} as Record<string, string> };
    if (step.id) steps[step.id] = mine;
    const all = { ...run.workflow.env, ...job.env, ...kept, ...step.env };
    const env = Object.fromEntries(
      Object.entries(all).map(([key, text]) => [key, filled(contexts, text)]),
    );
    const given = Object.fromEntries(
      Object.entries(step.with).map(([key, text]) => [key, filled(contexts, text)]),
    );
    try {
      if (step.uses?.startsWith('actions/checkout@'))
        cpSync(run.checkout, folder, { recursive: true });
      else if (step.uses?.startsWith('actions/upload-artifact@')) {
        const count = upload(store, folder, given['name'] ?? '', given['path'] ?? '');
        if (count === 0 && given['if-no-files-found'] === 'error') throw new Error('No files');
      } else if (step.uses?.startsWith('actions/download-artifact@')) {
        download(store, folder, given);
      } else {
        await run.step({
          ...{
            job: run.name,
            step: { ...step, with: given },
            env,
            root: folder,
            matrix: run.matrix,
          },
          line: filled(contexts, step.run ?? step.uses ?? '').trim(),
          tell: (values) => Object.assign(mine.outputs, values),
          keep: (values) => Object.assign(kept, values),
        });
      }
    } catch (error) {
      mine.outcome = 'failure';
      if (step['continue-on-error']) continue;
      state.failed = true;
      state.said = String(error);
      writeFileSync(join(run.work, `failed-${run.name}`), state.said);
    }
  }
  return { failed: state.failed, contexts };
}
