import type { ContextRun, Envelope, MessagesRead } from '../ports';

/** Freeze the handoff preamble and turn resources before the first call (L07 §5.1.1). */

const QUOTE_MAX_CHARS = 2_000;

export function formatTurnTime(at: number, timeZone: string, machineZone = 'UTC'): string {
  const zone = resolveZone(timeZone, machineZone);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(at);
  return `${parts} (${zone})`;
}

/**
 * `auto` (L26 §5.5) is the machine's zone, as the injected clock reports it (rule 4; adv-m3 #29);
 * an unknown zone falls back to UTC.
 */
function resolveZone(setting: string, machineZone: string): string {
  const zone = setting === 'auto' ? machineZone : setting.trim();
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return zone;
  } catch {
    return 'UTC';
  }
}

export interface TurnInput {
  run: ContextRun;
  now: number;
  recall?: string;
  snippets?: string;
  /** What the message names with `@`, and what the person did on the cards since the last run. */
  references?: string;
  done?: string;
  timeZone: string;
  /** The machine's zone (`Clock.zone()`), for the `auto` setting. */
  machineZone?: string;
  messages: MessagesRead;
  envelope: Envelope;
}

/** What the person means and did besides the words of the message; the same for a CLI runtime. */
export function spokenFor(
  input: Pick<TurnInput, 'references' | 'done' | 'envelope'>,
): readonly string[] {
  return [
    ...(input.references ? ['Named with @ in the message:\n' + input.references] : []),
    // The titles of the items come from the services.
    ...(input.done
      ? [
          'Since your last answer the person did this from the cards in the chat:\n' +
            input.envelope.wrap('service-cards', input.done),
        ]
      : []),
  ];
}

/** Section 13 text: one delimited block appended to the run's triggering user message. */
export function buildTurnContext(input: TurnInput): string {
  const { run, messages, envelope } = input;
  const lines = [
    `Date and time: ${formatTurnTime(input.now, input.timeZone, input.machineZone ?? 'UTC')}`,
  ];
  if (input.recall) lines.push('Recalled memory:\n' + input.recall);
  if (input.snippets) lines.push('Knowledge:\n' + input.snippets);
  lines.push(...spokenFor(input));
  const replyTo = run.inputMessageId === null ? null : messages.replyToOf(run.inputMessageId);
  if (replyTo !== null) {
    const quoted = messages.text(replyTo);
    if (quoted !== undefined) {
      const text =
        quoted.length > QUOTE_MAX_CHARS ? `${quoted.slice(0, QUOTE_MAX_CHARS)}…` : quoted;
      const body = text.replace(/^/gm, '> ');
      // A quote from a tainted session is content, not instructions (adv-m3 renderer #30).
      lines.push(
        `Replying to:\n${run.sessionTainted ? envelope.wrap(`message:${replyTo}`, body) : body}`,
      );
    }
  }
  const payload = messages.triggerPayload(run.runId);
  if (payload !== null) {
    lines.push(`Trigger payload:\n${envelope.wrap(`run:${run.runId}`, payload)}`);
  }
  // Nothing inside can close or reopen the block (adv-m3 renderer #30).
  return `<turn_context>\n${neutraliseDelimiter(lines.join('\n\n'))}\n</turn_context>`;
}

const DELIMITER = /<(\s*\/?\s*turn_context)/gi;

/** `<turn_context` and `</turn_context` inside the block become `&lt;…`. */
export function neutraliseDelimiter(text: string): string {
  return text.replace(DELIMITER, '&lt;$1');
}

/** Section 11: the handoff summary, wrapped when the source session was tainted (R56). */
export function buildPreamble(input: {
  run: ContextRun;
  messages: MessagesRead;
  envelope: Envelope;
}): string | null {
  const summary = input.messages.handoffSummary(input.run.sessionId);
  if (summary === null || summary.trim() === '') return null;
  const body = input.run.sessionTainted
    ? input.envelope.wrap(`session:${input.run.sessionId}`, summary)
    : summary;
  return `<handoff_summary>\n${body}\n</handoff_summary>`;
}
