import type { Db } from '../../db';
import { mentionsUser, type MentionFacts, type NamedIn } from '../../inbox';
import { firstLine } from './m7-inbox-facts';

interface Said {
  messageId: string;
  conversationId: string;
  agentId: string;
  text: string;
}

/** The words of an agent that call the person by name (L25 §5.2, R5678). */
export function mentionFacts({ conn }: Db): MentionFacts & {
  inMessage(messageId: string): NamedIn | undefined;
} {
  const person = conn.prepare("select name from profile where id = 'usr_local'").pluck();
  const agents = conn.prepare("select name from agents where state <> 'archived'").pluck();
  const calls = (text: string) =>
    text.includes('@') &&
    mentionsUser(text, {
      name: (person.get() as string | undefined) ?? '',
      agents: agents.all() as string[],
    });
  /** What was said, cut to the line that calls. A name can also stand across two lines. */
  const heard = <T extends { text: string }>(said: T | undefined): T | undefined =>
    said && calls(said.text)
      ? { ...said, text: firstLine(said.text, calls) ?? firstLine(said.text) ?? '' }
      : undefined;
  const SAID = `select m.id as messageId, m.conversation_id as conversationId,
      m.author_agent_id as agentId, m.text from messages m
      join conversations c on c.id = m.conversation_id and c.hidden = 0`;
  const WORDS = `m.author_agent_id is not null and m.branch = 'current' and m.status = 'complete'
      and m.text like '%@%'`;
  const byId = conn.prepare<[string], Said>(`${SAID} where m.id = ? and ${WORDS}`);
  const ofRun = conn.prepare<[string], Said>(
    `${SAID} where m.run_id = ? and ${WORDS} order by m.ord desc limit 50`,
  );
  // A worker has a hidden conversation, and posts in the one of its caller under its own name.
  const posted = conn.prepare<[string], Said>(
    `${SAID} join runs r on r.id = ?
        join conversations own on own.id = r.conversation_id and own.hidden = 1
          and own.parent_conversation_id = m.conversation_id
      where m.run_id is null and m.author_agent_id = r.agent_id
        and m.created_at >= r.started_at and ${WORDS} order by m.ord desc limit 50`,
  );
  const comment = conn.prepare<[string], { agentId: string; text: string }>(
    `select actor_agent_id as agentId, text from task_events
      where id = ? and actor_kind = 'agent' and actor_agent_id is not null and text is not null`,
  );
  return {
    inRun: (runId) => heard([...ofRun.all(runId), ...posted.all(runId)].find((m) => calls(m.text))),
    inMessage: (messageId) => heard(byId.get(messageId)),
    inComment: (eventId) => heard(comment.get(eventId)),
  };
}
