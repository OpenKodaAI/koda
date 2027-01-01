import type { TaskWorkflow, WorkflowState } from '@koda/contracts/entities/workflow';
import type { MockContext, MockHandlers } from '../handlers/types';
import { fail } from '../kernel';
import { applyChange } from './change';
import { BUILT_IN_NAMES, TRIGGERS } from './kinds';
import { requireLabel } from './labels';
import type { MockWork } from './rows';
import { command, type WorkHandlers } from './shared';

/** `workflow.*` of the mock Core (L17 §3.3, §5.6). Every command answers the whole workflow. */

const LIMITS = { states: 50, statesPerKind: 20, labels: 200 };

function editable(work: MockWork, id: string): WorkflowState {
  const state = work.state(id);
  if (state.category === 'needs-you') fail('workflow.state_reserved');
  return state;
}

function freeName(work: MockWork, name: string, exceptId?: string): string {
  const clean = name.trim().replace(/\s+/g, ' ');
  const wanted = clean.toLowerCase();
  const shown = (state: WorkflowState) =>
    state.name === undefined ? BUILT_IN_NAMES[state.category] : [state.name];
  const taken = work.workflow.states.some(
    (state) => state.id !== exceptId && shown(state).some((text) => text.toLowerCase() === wanted),
  );
  if (taken) fail('workflow.duplicate_name');
  return clean;
}

function freeLabel(work: MockWork, name: string, exceptId?: string): string {
  const clean = requireLabel(name);
  if (work.workflow.labels.some((label) => label.name === clean && label.id !== exceptId))
    fail('workflow.label_duplicate');
  return clean;
}

const label = (work: MockWork, id: string) =>
  work.workflow.labels.find((row) => row.id === id) ?? fail('rpc.not_found', 'label');

function relabel(work: MockWork, name: string, to: string | null): void {
  for (const row of work.rows) {
    if (!row.task.labels.includes(name)) continue;
    const next = row.task.labels.flatMap((item) => (item === name ? (to ?? []) : item));
    row.task.labels = [...new Set(next)];
    applyChange(work, row, { touched: true });
  }
}

function removeState(work: MockWork, input: { id: string; moveToId: string }): void {
  const state = editable(work, input.id);
  const { workflow } = work;
  if (workflow.states.filter((row) => row.category === state.category).length === 1)
    fail('workflow.last_state_of_kind');
  const target = work.state(input.moveToId);
  if (target.id === state.id) fail('tasks.invalid_state');
  if (target.category !== state.category) fail('workflow.cross_category');
  for (const row of work.rows.filter((item) => item.task.stateId === state.id))
    applyChange(work, row, { move: { state: target, place: null } });
  for (const row of work.rows) if (row.preWait === state.id) row.preWait = target.id;
  workflow.rules = workflow.rules.map((rule) =>
    rule.stateId === state.id ? { ...rule, stateId: null } : rule,
  );
  workflow.states = workflow.states.filter((row) => row.id !== state.id);
}

type Path = Extract<keyof WorkHandlers, `workflow.${string}`>;
const change = <P extends Exclude<Path, 'workflow.get'>>(
  path: P,
  run: (work: MockWork, input: Parameters<NonNullable<WorkHandlers[P]>>[0]) => void,
) =>
  command(path, ((input: Parameters<NonNullable<WorkHandlers[P]>>[0], ctx: MockContext) => {
    const { work } = ctx.state;
    run(work, input);
    work.workflow.states = work.states();
    work.workflow.labels.sort((a, b) => (a.name < b.name ? -1 : 1));
    work.changedWorkflow();
    return work.workflow;
  }) as never);

const optional = <K extends string>(key: K, value: string | undefined) =>
  (value ? { [key]: value } : {}) as Partial<Record<K, string>>;

const handlers: WorkHandlers = {
  'workflow.get': (_input, ctx): TaskWorkflow => ctx.state.work.workflow,
  'workflow.addState': change('workflow.addState', (work, input) => {
    if (input.category === 'needs-you') fail('workflow.state_reserved');
    const { states } = work.workflow;
    const kind = states.filter((state) => state.category === input.category);
    if (states.length >= LIMITS.states || kind.length >= LIMITS.statesPerKind)
      fail('workflow.state_limit');
    states.push({
      id: work.kernel.newId('wfs'),
      name: freeName(work, input.name),
      category: input.category,
      hue: input.hue,
      ...optional('description', input.description),
    });
  }),
  'workflow.updateState': change('workflow.updateState', (work, input) => {
    const state = editable(work, input.id);
    if (input.name !== undefined) state.name = freeName(work, input.name, state.id);
    if (input.hue !== undefined) state.hue = input.hue;
    if (input.description) state.description = input.description;
    else if (input.description === '') delete state.description;
  }),
  'workflow.reorderState': change('workflow.reorderState', (work, input) => {
    const state = editable(work, input.id);
    const before = input.beforeId === null ? undefined : work.state(input.beforeId);
    if (before && before.category !== state.category) fail('workflow.cross_category');
    if (before === state) return;
    const rest = work.workflow.states.filter((row) => row !== state);
    rest.splice(before ? rest.indexOf(before) : rest.length, 0, state);
    work.workflow.states = rest;
  }),
  'workflow.removeState': change('workflow.removeState', removeState),
  'workflow.addLabel': change('workflow.addLabel', (work, input) => {
    const name = freeLabel(work, input.name);
    if (work.workflow.labels.length >= LIMITS.labels) fail('workflow.label_limit');
    work.workflow.labels.push({
      id: work.kernel.newId('lbl'),
      name,
      hue: input.hue,
      ...optional('description', input.description),
      ...optional('group', input.group),
    });
  }),
  'workflow.updateLabel': change('workflow.updateLabel', (work, input) => {
    const row = label(work, input.id);
    const old = row.name;
    row.name = freeLabel(work, input.name, row.id);
    row.hue = input.hue;
    if (input.description) row.description = input.description;
    else if (input.description === '') delete row.description;
    if (input.group) row.group = input.group;
    else if (input.group === '') delete row.group;
    if (row.name !== old) relabel(work, old, row.name);
  }),
  'workflow.removeLabel': change('workflow.removeLabel', (work, { id }) => {
    const row = label(work, id);
    relabel(work, row.name, null);
    work.workflow.labels = work.workflow.labels.filter((item) => item !== row);
  }),
  'workflow.setRule': change('workflow.setRule', (work, { trigger, stateId }) => {
    if (stateId !== null) work.state(stateId);
    if (!TRIGGERS.includes(trigger)) fail('workflow.unknown_trigger');
    work.workflow.rules = work.workflow.rules.map((rule) =>
      rule.trigger === trigger ? { trigger, stateId: stateId as WorkflowState['id'] | null } : rule,
    );
  }),
};

export const workflowHandlers = handlers as MockHandlers;
