import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { MirroredEvent } from '@koda/contracts/link/hostlink-runs';
import type { WriteTx } from '../../db';
import { isKodaError } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import { requireRun } from '../runs/rows';
import type { ComputerCard, MirrorPage } from './ports';
import { Refused } from './refused';

/** The cards of files in a log. The log has their ids, and the rest travels beside it (R4909). */

type Card = Extract<MessageBlockEntity, { type: 'artifact' }>;

/** Of a whole message, or of the block that the event changes. */
function blocksOf(payload: Readonly<Record<string, unknown>>): MessageBlockEntity[] {
  const { blocks, block } = payload as {
    blocks?: readonly MessageBlockEntity[];
    block?: MessageBlockEntity;
  };
  return [...(blocks ?? []), ...(block ? [block] : [])];
}

export const cardsOf = (payload: Readonly<Record<string, unknown>>): Card[] =>
  blocksOf(payload).filter((one) => one.type === 'artifact');

/** The cards of the browser and of the screen (L23 §9). Their buttons act on the session they name. */
export const computersOf = (payload: Readonly<Record<string, unknown>>): ComputerCard[] =>
  blocksOf(payload).filter((one) => one.type === 'computer');

/** The rows of these sessions follow the log and the cards in it (L23 §5.11). */
export function keepComputers(
  ctx: Pick<EngineCtx, 'mirrorComputer'>,
  tx: WriteTx,
  { hostId, sessionId }: MirrorPage,
  event: MirroredEvent,
): void {
  const { mirrorComputer: computer } = ctx;
  const { type, payload, runId } = event;
  if (!computer || !runId) return;
  const cards = computersOf(payload);
  const news = type.startsWith('computer.');
  if (!news && cards.length === 0) return;
  const { agent_id: agentId } = requireRun(tx, runId);
  const from = { hostId, sessionId, runId, agentId };
  const { principal } = event;
  if (news) computer.told(tx, from, { type, payload, at: Date.parse(event.at), principal });
  for (const card of cards) computer.shown(tx, from, card);
}

/** Takes the files that the event shows. What a host adds beside them belongs to no card. */
export function keepShown(
  ctx: Pick<EngineCtx, 'mirrorArtifacts'>,
  tx: WriteTx,
  { hostId, sessionId }: MirrorPage,
  conversationId: string,
  { artifacts, payload, runId }: MirroredEvent,
): void {
  if (!artifacts?.length || !runId) return;
  const cards = new Set<string>(cardsOf(payload).map((card) => card.artifactId));
  const { agent_id: agentId } = requireRun(tx, runId);
  const from = { hostId, sessionId, conversationId, agentId, runId };
  try {
    const files = artifacts.filter(({ id }) => cards.has(id));
    ctx.mirrorArtifacts?.keep(tx, from, files);
  } catch (error) {
    if (!isKodaError(error)) throw error;
    throw new Refused('invalid_page', `a file: ${error.code}`);
  }
}
