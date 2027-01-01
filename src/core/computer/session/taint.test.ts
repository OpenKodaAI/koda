import { describe, expect, it } from 'vitest';
import { COMPUTER_END_REASONS } from '@koda/contracts/entities/computer';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import type { ComputerAction } from '../ports';
import { codeOf, sessionBench, type BenchOptions } from './testing';

const bench = (options?: BenchOptions) => sessionBench(migratedTestDb(), seedToolRun, options);
type Bench = ReturnType<typeof bench>;
const look: ComputerAction<void> = {
  class: 'observe',
  name: 'browser_snapshot',
  params: {},
  run: async () => undefined,
};
const facts = (b: Bench, runId: string, domain?: string, kind: 'browser' | 'desktop' = 'browser') =>
  b.sessions.facts.facts({ runId, kind, class: 'pointer', ...(domain ? { domain } : {}) });
const QUIET = { computerOwnObservationOnly: true, askEveryAction: false };
const ASKS = {
  computerOwnObservationOnly: false,
  askEveryAction: true,
  granted: false,
  grantOffered: false,
};

describe('what L09 learns of a session', () => {
  it('L23 AC 18: a web_fetch before the desktop session makes every action ask', async () => {
    let told: boolean | undefined;
    const b = bench({
      approval: async (input) => {
        told = input.asksEveryAction;
        return 'allowed';
      },
    });
    const actor = b.actor();
    b.taint(actor.runId, 'web_fetch');
    const view = await b.open('desktop', actor);
    expect([view.askEveryAction, told]).toEqual([true, true]);
    expect(facts(b, actor.runId, undefined, 'desktop')).toEqual(ASKS);
    b.sessions.facts.grant(view.id, { class: 'pointer' });
    expect(facts(b, actor.runId, undefined, 'desktop')).toEqual(ASKS);
  });

  it('L23 AC 18: a page of its own asks once per domain, and a later source empties that', async () => {
    const b = bench();
    const { id, runId } = await b.open('browser');
    await b.settle(b.sessions.act(id, look));
    expect(facts(b, runId, 'example.com')).toEqual({
      ...QUIET,
      granted: false,
      grantOffered: true,
    });
    b.sessions.facts.grant(id, { class: 'pointer', domain: 'example.com' });
    expect(facts(b, runId, 'example.com').granted).toBe(true);
    // Another domain, another class and a page without a domain ask on their own.
    expect(facts(b, runId, 'evil.test').granted).toBe(false);
    expect(facts(b, runId)).toMatchObject({ granted: false, grantOffered: false });
    const keyboard = { runId, kind: 'browser', class: 'keyboard', domain: 'example.com' } as const;
    expect(b.sessions.facts.facts(keyboard).granted).toBe(false);

    b.taint(runId, 'web_fetch');
    expect(facts(b, runId, 'example.com')).toEqual(ASKS);
    expect(b.sessions.get(id)?.askEveryAction).toBe(true);
    b.sessions.facts.grant(id, { class: 'pointer', domain: 'example.com' });
    expect(facts(b, runId, 'example.com')).toEqual(ASKS);
  });

  it('L23 AC 18: a page that fills the list of sources cannot push the other source out', async () => {
    const b = bench();
    let sources = [{ kind: 'web_fetch', ref: null as string | null }];
    b.deps.runs.taintSources = () => sources;
    const { id, runId } = await b.open('browser');
    expect(b.sessions.get(id)?.askEveryAction).toBe(true);
    sources = [{ kind: 'computer', ref: id }];
    expect(facts(b, runId, 'example.com')).toEqual(ASKS);
  });

  it('the page of another session of the same run is foreign', async () => {
    const b = bench();
    const actor = b.actor();
    const web = await b.open('browser', actor);
    await b.settle(b.sessions.act(web.id, look));
    const desk = await b.open('desktop', actor);
    expect(desk.askEveryAction).toBe(true);
    await b.settle(b.sessions.act(desk.id, look));
    b.sessions.onTaint(actor.sessionId);
    expect(b.sessions.get(web.id)?.askEveryAction).toBe(true);
  });

  it('a source that comes between the decision and the action still switches the session', async () => {
    const b = bench();
    const { id, runId } = await b.open('browser');
    b.sessions.facts.grant(id, { class: 'pointer', domain: 'example.com' });
    b.taint(runId, 'integration');
    await b.settle(b.sessions.act(id, look));
    expect(b.sessions.get(id)?.askEveryAction).toBe(true);
  });

  it('escalated and strong classes are never granted', async () => {
    const b = bench();
    const { id, runId } = await b.open('browser');
    const at = { runId, kind: 'browser', domain: 'shop.test' } as const;
    b.sessions.facts.grant(id, { class: 'pointer', domain: 'shop.test' });
    expect(
      b.sessions.facts.facts({ ...at, class: 'pointer', escalation: ['spend'] }),
    ).toMatchObject({ granted: false, grantOffered: false });
    for (const strong of ['credential', 'upload', 'system'] as const) {
      b.sessions.facts.grant(id, { class: strong, domain: 'shop.test' });
      expect(b.sessions.facts.facts({ ...at, class: strong })).toMatchObject({
        granted: false,
        grantOffered: false,
      });
    }
  });

  it('an unattended run asks for everything, and a grant dies with its session', async () => {
    const b = bench();
    const alone = await b.open('browser', b.actor({ unattended: true }));
    expect(facts(b, alone.runId, 'example.com')).toEqual(ASKS);
    const actor = b.actor();
    const { id } = await b.open('browser', actor);
    b.sessions.facts.grant(id, { class: 'pointer', domain: 'example.com' });
    await b.settle(b.sessions.end(id, 'completed'));
    expect(facts(b, actor.runId, 'example.com').granted).toBe(false);
    await b.open('browser', actor);
    expect(facts(b, actor.runId, 'example.com').granted).toBe(false);
    b.sessions.facts.grant(id, { class: 'pointer', domain: 'example.com' });
    expect(await codeOf(b.settle(b.sessions.act(id, look)))).toBe('computer.ended');
  });

  it.each(COMPUTER_END_REASONS)(
    'L23 §5.5: no answer for the session is left after its end as %s',
    async (reason) => {
      const b = bench();
      const actor = b.actor();
      const { id } = await b.open('browser', actor);
      b.sessions.facts.grant(id, { class: 'pointer', domain: 'example.com' });
      expect(facts(b, actor.runId, 'example.com').granted).toBe(true);
      // Another run has no part in it while the session lives.
      expect(facts(b, b.actor().runId, 'example.com').granted).toBe(false);
      await b.settle(b.sessions.end(id, reason));
      expect(facts(b, actor.runId, 'example.com').granted).toBe(false);
    },
  );
});
