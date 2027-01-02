import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { Command, RuntimeModel } from './ports';
import type { ProbeProcesses } from './process';
import { model, slug } from './runtime-model';

/**
 * The models of Claude Code and the levels of each, from the answer to the `initialize` request of
 * its stream protocol (L05 §5.6). The program answers before any message, so nothing is inferred
 * and nothing is billed. `--safe-mode` leaves out the hooks, the plugins and the instructions of
 * the user, which have no part in this question.
 */
const ARGS = [
  ...['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
  ...['--safe-mode', '--strict-mcp-config', '--tools', '', '--no-session-persistence'],
];
const REQUEST = 'koda';

const Frame = z.object({ type: z.string(), response: z.unknown().optional() });
const Answer = z.object({
  subtype: z.literal('success'),
  request_id: z.literal(REQUEST),
  response: z.object({
    models: z
      .array(
        z.object({
          value: z.string().max(200),
          supportsEffort: z.boolean().optional(),
          supportedEffortLevels: z.array(z.string().max(32)).max(32).optional(),
        }),
      )
      .min(1)
      .max(200),
  }),
});
type Listed = z.infer<typeof Answer>['response']['models'];

/** The names that always mean the newest model of a line, for a program that gives no list. */
const KNOWN = ['opus', 'sonnet', 'haiku'];
const unknown = (name: string): RuntimeModel => ({
  slug: name,
  efforts: null,
  defaultEffort: null,
});

/** `default` is another name for one of the others. A name that Koda cannot store is left out. */
function listing(models: Listed): RuntimeModel[] {
  const named = models.filter((m) => m.value !== 'default' && slug.safeParse(m.value).success);
  // A version that states no levels at all says nothing about any model.
  const says = models.some((m) => m.supportsEffort !== undefined || m.supportedEffortLevels);
  return named.map((m) => (says ? model(m.value, m.supportedEffortLevels) : unknown(m.value)));
}

async function ask(p: ProbeProcesses, cmd: Command): Promise<RuntimeModel[]> {
  let listed: RuntimeModel[] = [];
  let isSent = false;
  await p.run({ ...cmd, argv: [...cmd.argv, ...ARGS] }, (line, send) => {
    if (!isSent) {
      isSent = true;
      send({
        type: 'control_request',
        request_id: REQUEST,
        request: { subtype: 'initialize' },
      });
      return false;
    }
    const frame = Frame.parse(JSON.parse(line));
    if (frame.type !== 'control_response') return false;
    listed = listing(Answer.parse(frame.response).response.models);
    return true;
  });
  return listed;
}

/**
 * A program that does not answer, or answers in another way, keeps its login: the sign-in was read
 * before. Its known names stay, with the levels of L04 §5.6 for a runtime that does not say.
 */
export async function claudeModels(p: ProbeProcesses, cmd: Command): Promise<RuntimeModel[]> {
  try {
    const listed = await ask(p, cmd);
    if (listed.length > 0) return listed;
  } catch (error) {
    const isSilent =
      error instanceof KodaError &&
      ['runtime.protocol_error', 'runtime.start_timeout'].includes(error.code);
    if (!isSilent) throw error;
  }
  return KNOWN.map(unknown);
}
