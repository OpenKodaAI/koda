import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { MessageBlock, MessageBlockType } from '@/domain';
import { TooltipProvider } from '@/design-system/primitives';
import { toMessageView } from '@/services';
import { createHarness, fixtureId } from '@/services/data/test-harness';
import { translateMessage } from '@/shared/i18n/translate-message';
import { initI18n } from '@/shared/i18n';
import { holdAnswer, flushHeldAnswers, resetAnswers } from '@/shared/lib/deferred-answers';
import chatEn from '../../i18n/en.json';
import chatPtBR from '../../i18n/pt-BR.json';
import { BlockRenderer } from './BlockRenderer';

initI18n({ chat: { en: chatEn, 'pt-BR': chatPtBR } }, 'en');

const allTypes: MessageBlockType[] = [
  'text',
  'code',
  'diff',
  'images',
  'audio',
  'link',
  'links',
  'file',
  'table',
  'chart',
  'cards',
  'list',
  'stats',
  'decision',
  'form',
  'task',
  'pull-request',
  'ci',
  'issue',
  'artifact',
  'sources',
  'memory',
  'error',
  'work',
  'worker',
  'plan',
];

let blocks: MessageBlock[] = [];

beforeAll(async () => {
  const { client } = createHarness({ target: 'web' });
  const page = await client.messages.list({
    conversationId: fixtureId('cnv', 'dm-rune'),
    limit: 100,
  });
  blocks = page.items.flatMap((item) => toMessageView(item, translateMessage).blocks);
});

function renderBlock(block: MessageBlock) {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <BlockRenderer block={block} context={{ conversationId: 'dm-rune', agentId: 'rune' }} />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

describe('BlockRenderer', () => {
  it('L15 AC 16: an expired form stays in the conversation without controls or values', () => {
    renderBlock({
      type: 'form',
      id: 'eli_expired',
      title: 'mcp.elicitation.title',
      closedReason: 'expired',
      submitLabel: 'mcp.elicitation.submit',
      fields: [{ id: 'city', kind: 'text', label: 'City' }],
    });
    expect(screen.getByText('Expired')).toBeInTheDocument();
    expect(screen.getByText('A server needs your input')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('L06 §5.11.1, R5676: a question of the agent that nobody answered keeps its own words', () => {
    renderBlock({
      type: 'form',
      id: 'frm_expired',
      title: 'Which colour?',
      closedReason: 'expired',
      submitLabel: '',
      fields: [{ id: 'colour', kind: 'text', label: 'Colour' }],
    });
    expect(screen.getByRole('status')).toHaveTextContent('ExpiredWhich colour?');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('L15 AC 38: cancelling a URL request discards a held answer without opening the link', async () => {
    const id = 'eli_url';
    const send = vi.fn().mockResolvedValue(true);
    holdAnswer(id, { optionId: 'accept' }, send);
    try {
      renderBlock({
        type: 'decision',
        id,
        title: 'mcp.elicitation.title',
        closedReason: 'cancelled',
        options: [{ id: 'accept', label: 'mcp.elicitation.open' }],
      });
      expect(screen.getByText('Cancelled')).toBeInTheDocument();
      expect(screen.queryByRole('button')).toBeNull();
      await act(async () => {
        await flushHeldAnswers();
      });
      expect(send).not.toHaveBeenCalled();
    } finally {
      resetAnswers();
    }
  });

  it('the dm-rune showcase covers every block type', () => {
    const covered = new Set(blocks.map((block) => block.type));
    expect(allTypes.filter((type) => !covered.has(type))).toEqual([]);
  });

  it.each(allTypes)('renders a %s block without crashing', async (type) => {
    const block = blocks.find((candidate) => candidate.type === type)!;
    const { container } = renderBlock(block);
    await act(async () => {});
    expect(container.firstChild).not.toBeNull();
  });

  it('shows a quiet unavailable card for a missing task', async () => {
    renderBlock({ type: 'task', taskId: 'task-missing' });
    await waitFor(() =>
      expect(screen.getByText(/task-missing is unavailable/)).toBeInTheDocument(),
    );
  });

  it('expands a work row to its tool calls', async () => {
    const work = blocks.find((block) => block.type === 'work' && block.status === 'done')!;
    renderBlock(work);
    expect(screen.queryByText('src/config/pricing.ts')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Worked for 38s/ }));
    await waitFor(() => expect(screen.getByText('src/config/pricing.ts')).toBeInTheDocument());
  });
});
