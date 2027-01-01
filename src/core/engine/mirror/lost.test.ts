import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Id } from '@koda/contracts/ids';
import { migratedTestDb } from '../../db/testing';
import { createGivenRuns } from '../given';
import { mirrorRig, type MirrorRig } from './testing';

/** What this desktop makes of a command whose answer never came (L24b §5.24). */

const OWNER = 'local-desktop';
let rig: MirrorRig;
beforeEach(() => {
  rig = mirrorRig(migratedTestDb(), migratedTestDb());
});
afterEach(() => {
  rig.desktop.close();
  rig.host.close();
});

const pull = (sessionId = rig.active().id) => rig.mirrors.apply(rig.page(sessionId));
/** A run at work there, with what the person said. */
function working(text = 'hello') {
  const sent = rig.say(text);
  rig.accept(sent.runId);
  rig.host.core.transitions.apply(sent.runId, 'dispatch', 'system');
  pull();
  return sent;
}
const over = (runId: string) => {
  rig.host.core.commands.stop({ runId }, OWNER);
  pull();
};
const steer = (text: string) =>
  rig.service.send(
    { conversationId: rig.conversationId, text, uploadIds: [], delivery: 'steer' },
    OWNER,
  );
const names = () =>
  rig.fake.calls.flatMap(([name, , input]) =>
    name === 'steer' ? [(input as { messageId: string }).messageId] : [],
  );
const lost = { code: 'host.offline' };

describe('a steer without an answer', () => {
  it('has the same name when the same words come again, and another one for other words', async () => {
    const { runId } = working();
    rig.fake.state.loses = 'host.offline';
    await expect(steer('faster')).rejects.toMatchObject(lost);
    await expect(steer('faster')).rejects.toMatchObject(lost);
    await expect(steer('slower')).rejects.toMatchObject(lost);
    rig.fake.state.loses = undefined;
    const { value } = await steer('slower');
    expect(value).toMatchObject({ runId, disposition: 'steered' });
    // Said twice on purpose, it is two words.
    await steer('slower');
    const [one, two, three, four, five] = names();
    expect([one, three]).toEqual([two, four]);
    expect(new Set([one, three, five]).size).toBe(3);
    expect(value.messageId).toBe(three);
  });

  it('is not sent again once the log of the host shows it', async () => {
    const { runId } = working();
    rig.fake.state.loses = 'rpc.timeout';
    await expect(steer('faster')).rejects.toMatchObject({ code: 'rpc.timeout' });
    const [messageId] = names();
    const input = rig.fake.calls.at(-1)?.[2] as never;
    const given = createGivenRuns(rig.host.ctx, rig.host.core.transitions, rig.host.core.commands);
    rig.host.db.write((tx) => given.steer(tx, runId, input, OWNER));
    pull();
    over(runId);
    // The run is over, and the words were for it.
    const { value } = await steer('faster');
    expect(value).toMatchObject({ messageId, runId, disposition: 'steered' });
    expect(names()).toHaveLength(1);
    expect(rig.fake.rows).toHaveLength(1);
  });

  it('R5335: goes to its run again while the log here is behind, and not to the queue', async () => {
    const { runId } = working();
    rig.fake.state.loses = 'rpc.timeout';
    await expect(steer('faster')).rejects.toMatchObject({ code: 'rpc.timeout' });
    rig.fake.state.loses = undefined;
    const [messageId] = names();
    const input = rig.fake.calls.at(-1)?.[2] as never;
    const { transitions, commands } = rig.host.core;
    transitions.apply(runId, 'input_requested', 'system');
    transitions.apply(runId, 'input_expired', 'system', { slotFree: false });
    const half = rig.page(rig.active().id);
    transitions.apply(runId, 'clear', 'system');
    const given = createGivenRuns(rig.host.ctx, transitions, commands);
    rig.host.db.write((tx) => given.steer(tx, runId, input, OWNER));
    // The desktop has a part of the log: the run waits, and the word is not there so far.
    rig.mirrors.apply(half);
    const { value } = await steer('faster');
    expect(value).toMatchObject({ messageId, runId, disposition: 'steered' });
    expect(names()).toEqual([messageId, messageId]);
    expect(rig.fake.rows).toHaveLength(1);
  });

  it('is forgotten when the host says no', async () => {
    working();
    rig.fake.state.loses = 'host.offline';
    await expect(steer('faster')).rejects.toMatchObject(lost);
    rig.fake.state.loses = 'guardrail.killed';
    await expect(steer('faster')).rejects.toMatchObject({ code: 'guardrail.killed' });
    rig.fake.state.loses = undefined;
    await steer('faster');
    const [one, two, three] = names();
    expect(two).toBe(one);
    expect(three).not.toBe(one);
  });
});

describe('a rewind without an answer', () => {
  it('nothing goes to a session that the host may have closed', () => {
    over(working().runId);
    rig.fake.state.goingBack = true;
    expect(() => rig.say('next')).toThrow('conversation.busy');
    rig.fake.state.linked = false;
    expect(() => rig.say('next')).toThrow('host.offline');
    rig.fake.state.goingBack = false;
    expect(rig.say('next').runId).toBeTruthy();
  });

  it('goes on in the next session of the host, and only while the conversation is where it was', async () => {
    over(working('first').runId);
    const second = working('second');
    over(second.runId);
    const old = rig.active();
    const { value } = await rig.there.rewind(
      { conversationId: rig.conversationId, toMessageId: second.messageId, files: 'keep' },
      OWNER,
    );
    pull(old.id);
    const wentBack = (sessionId: string) =>
      rig.desktop.db.write((tx) =>
        rig.mirrors.wentBack(tx, {
          ...{ sessionId, toMessageId: second.messageId, principal: OWNER },
          hostSessionId: value.sessionId,
        }),
      );
    expect(wentBack('ses_01J00000000000000000000000')).toBe(false);
    expect(wentBack(old.id)).toBe(true);
    const next = rig.active();
    expect(next).toMatchObject({ mirror_of: value.sessionId, sync_state: 'behind' });
    expect(rig.fake.calls).toContainEqual(['rewound', old.id]);
    const { items } = rig.service.messagesList({ conversationId: rig.conversationId, limit: 50 });
    expect(items.map(({ branch }) => branch)).toEqual(['current', 'rewound']);
    // Heard twice, it is one.
    expect(wentBack(old.id)).toBe(false);
    expect(rig.active().id).toBe(next.id);
    rig.sessions.set(next.id, value.sessionId as Id<'ses'>);
    expect(pull()).toMatchObject({ lastSeq: expect.any(Number) as number });
  });
});
