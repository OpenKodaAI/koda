import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Agent, Task } from '@/domain';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { mountScreen } from '@/testing/mount-screen';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { DevRunRow } from './DevRunRow';
import { RunControl } from './RunControl';
import { TaskCard } from './TaskCard';
import { WaitingBanner } from './WaitingBanner';

/** What a task says while nothing works on it (L17 §4.4, §5.13). */

beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  setDataLayerForTests(undefined);
  vi.useRealTimers();
  initI18n({}, 'en');
});

const agent = { id: 'nova', name: 'Nova', mascot: { shape: 'cloud' } } as unknown as Agent;
type Run = NonNullable<NonNullable<Task['development']>['run']>;
const task = (over: Partial<Task>) =>
  ({
    id: 'task-1',
    key: 'T-1',
    title: 'Pricing',
    status: 'needs-you',
    labels: [],
    links: [],
    subtasks: [],
    events: [],
    ...over,
  }) as unknown as Task;

it.each([
  ['answer', 'Stopped until you answer', 'waiting on you', 'Nova is waiting for your answer.'],
  ['queued', 'Starts when its turn comes', 'in the queue', 'Nova starts when its turn comes.'],
  ['held', 'On hold; the conversation says why', 'on hold', 'Nova is on hold.'],
  ['paused', 'Paused until you resume it', 'paused', 'Nova is paused.'],
  ['interrupted', 'Interrupted; you can', 'interrupted', 'Nova was interrupted.'],
] as const)(
  'L17 §4.4, R5677: a run that waits (%s) asks the person only when it waits for an answer',
  async (waiting, line, state, control) => {
    initI18n({ tasks: { en, 'pt-BR': ptBR } }, 'en');
    const run: Run = {
      agentId: 'nova',
      state: 'waiting',
      waiting,
      summary: '',
      at: new Date().toISOString(),
    };
    await mountScreen(
      <>
        <DevRunRow run={run} agent={agent} />
        <RunControl task={task({ development: { run } })} agent={agent} />
      </>,
    );
    expect(screen.getByText(new RegExp(`^${line}`))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(` · ${state} ·$`))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`^${control}`))).toBeInTheDocument();
  },
);

it.each([
  ['en', /^Agents started each other too many times/],
  ['pt-BR', /^Os agentes iniciaram uns aos outros vezes demais/],
] as const)(
  'L17 AC 24, R5677: the limit of a chain is a sentence on the card and in the task (%s)',
  async (locale, text) => {
    initI18n({ tasks: { en, 'pt-BR': ptBR } }, locale);
    const stopped = task({ waitingReason: 'chain_limit' });
    await mountScreen(
      <>
        <TaskCard task={stopped} agent={agent} onOpen={() => undefined} />
        <WaitingBanner task={stopped} agent={agent} />
      </>,
    );
    expect(screen.getAllByText(text)).toHaveLength(2);
    expect(screen.queryByText('chain_limit')).toBeNull();
  },
);
