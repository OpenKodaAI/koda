import type { Message, MessageBlock, MessageBlockType } from '@/domain';
// The gallery is the one place allowed to reach into a feature's internals: it previews the
// chat block renderers while the chat page (owned by features/chat) composes them.
// eslint-disable-next-line no-restricted-imports -- gallery preview of feature internals
import { BlockRenderer, DecisionBlock, FormBlock } from '@/features/chat/components/blocks';
import { ComingSoon, Skeleton, toast } from '@/design-system/primitives';
import { coreEntityId, toMessageView, usePagedQuery, type Id } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { Specimen } from '../components/Specimen';
import type { GallerySection } from '../section';
import { serviceCards } from './service-cards';

const context = { conversationId: 'dm-rune', agentId: 'rune' };
/** These cards are in no message: an action answers as for one that is gone, and words show here. */
const serviceContext = {
  ...context,
  messageId: 'msg_01JM0CK0000000000000000009',
  compose: (text: string) => void toast({ title: text }),
};

// Keyed by type so a new block type fails the typecheck until it is listed here.
const typeIndex = {
  text: true,
  code: true,
  diff: true,
  images: true,
  audio: true,
  link: true,
  links: true,
  cards: true,
  list: true,
  stats: true,
  file: true,
  table: true,
  chart: true,
  decision: true,
  form: true,
  task: true,
  'pull-request': true,
  ci: true,
  issue: true,
  artifact: true,
  agents: true,
  channel: true,
  service: true,
  sources: true,
  memory: true,
  error: true,
  work: true,
  worker: true,
  plan: true,
  'mcp-app': true,
  computer: true,
} satisfies Record<MessageBlockType, true>;
const allTypes = Object.keys(typeIndex) as MessageBlockType[];

const missing: MessageBlock[] = [
  { type: 'task', taskId: 'task-999' },
  { type: 'pull-request', repoId: 'acme-web', number: 9999 },
];

/** Sessions that ended or that this window does not know: nothing here is live. */
const computers: MessageBlock[] = [
  {
    type: 'computer',
    computerSessionId: 'cus_01JM0CK0000000000000000001',
    kind: 'browser',
    state: 'paused',
    pausedBy: 'user_input',
    agentId: 'rune',
  },
  {
    type: 'computer',
    computerSessionId: 'cus_01JM0CK0000000000000000002',
    kind: 'desktop',
    state: 'ended',
    endReason: 'hotkey',
    agentId: 'rune',
  },
];

function Transcript({ messages }: { messages: Message[] }) {
  return (
    <div className="mx-auto flex w-full max-w-190 flex-col gap-6">
      {messages.map((message) => (
        <div key={message.id} className="flex flex-col gap-2" data-message={message.id}>
          <p className="text-2xs font-medium text-fg-muted">
            {message.author.kind === 'user' ? 'Maya' : 'Rune'} · {message.id} ·{' '}
            {message.blocks.map((block) => block.type).join(', ')}
          </p>
          <div className="flex flex-col gap-3">
            {message.blocks.map((block, index) => (
              <div key={index} data-block={block.type}>
                <BlockRenderer block={block} context={context} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function ChatBlocks() {
  const page = usePagedQuery('messages.list', {
    conversationId: coreEntityId('cnv', 'dm-rune') as Id<'cnv'>,
    limit: 100,
  });
  if (page.status === 'loading') return <Skeleton lines={6} />;
  if (page.items.length === 0) return <ComingSoon />;
  const messages = page.items.map((item) => toMessageView(item, translateMessage));

  const blocks = messages.flatMap((message) => message.blocks);
  const covered = new Set(blocks.map((block) => block.type));
  const decision = blocks.find((block) => block.type === 'decision' && !block.resolvedOptionId);
  const form = blocks.find((block) => block.type === 'form');

  return (
    <div className="flex flex-col gap-6">
      <Specimen title="Coverage" description="Block types used by the dm-rune showcase.">
        {allTypes.map((type) => (
          <span
            key={type}
            className={
              covered.has(type)
                ? 'rounded-full border border-success-line bg-success-soft px-2 py-0.5 font-mono text-2xs text-success'
                : 'rounded-full border border-danger-line bg-danger-soft px-2 py-0.5 font-mono text-2xs text-danger'
            }
          >
            {type}
          </span>
        ))}
      </Specimen>
      <Specimen title="dm-rune" description="Every block from the showcase conversation." column>
        <Transcript messages={messages} />
      </Specimen>
      <Specimen
        title="Compact requests"
        description="DecisionBlock and FormBlock as the pinned request above the composer."
        column
      >
        <div className="mx-auto flex w-full max-w-190 flex-col gap-3" data-block="compact">
          {decision?.type === 'decision' ? <DecisionBlock block={decision} compact /> : null}
          {form?.type === 'form' ? <FormBlock block={form} compact /> : null}
        </div>
      </Specimen>
      <Specimen title="Computer use" description="Cards of a page and of the screen." column>
        <div className="mx-auto flex w-full max-w-190 flex-col gap-3" data-block="computer">
          {computers.map((block, index) => (
            <BlockRenderer key={index} block={block} context={context} />
          ))}
        </div>
      </Specimen>
      <Specimen
        title="Cards of services"
        description="One drawing for every kind of thing, with its service and what can be done."
        column
      >
        <div className="mx-auto flex w-full max-w-190 flex-col gap-8" data-block="services">
          {serviceCards.map(({ title, blocks }) => (
            <div key={title} className="flex flex-col gap-3">
              <p className="text-2xs font-medium text-fg-muted">{title}</p>
              {blocks.map((block) => (
                <BlockRenderer
                  key={block.toolCallId}
                  block={block}
                  context={serviceContext}
                  index={0}
                />
              ))}
            </div>
          ))}
        </div>
      </Specimen>
      <Specimen title="Unavailable references" column>
        <div className="mx-auto flex w-full max-w-190 flex-col gap-3" data-block="missing">
          {missing.map((block, index) => (
            <BlockRenderer key={index} block={block} context={context} />
          ))}
        </div>
      </Specimen>
    </div>
  );
}

export const section: GallerySection = {
  id: 'chat-blocks',
  title: 'Chat blocks',
  order: 80,
  Component: ChatBlocks,
};
