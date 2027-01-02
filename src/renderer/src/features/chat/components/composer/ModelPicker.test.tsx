import { fireEvent, render, screen } from '@testing-library/react';
import type { Conversation, Model, Provider } from '@/domain';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { ChatContext, type ChatContextValue } from '../chat-context';
import { ModelPicker } from './ModelPicker';

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');

const conversation: Conversation = {
  id: 'c1',
  kind: 'dm',
  title: 'Nova',
  agentIds: [],
  preview: '',
  updatedAt: '2026-12-10T10:00:00Z',
  unread: 0,
};

const model = (id: string, name: string, efforts: Model['efforts']): Model => ({
  id,
  providerId: 'anthropic',
  name,
  slug: id,
  contextWindow: 200_000,
  inputPricePerMTok: 3,
  outputPricePerMTok: 15,
  capabilities: [],
  enabled: true,
  tier: 'balanced',
  efforts,
  available: true,
  profileSource: 'catalogue',
  kind: 'chat',
});

const providers: Provider[] = [
  {
    id: 'anthropic',
    brand: 'anthropic',
    name: 'Anthropic',
    description: '',
    status: 'connected',
    auth: 'api-key',
    usage: [],
    credentials: [],
    usageState: 'not-applicable',
    enabled: true,
    removable: false,
    maxInFlight: 4,
    maxConcurrentRuns: 4,
    models: [
      model('claude-sonnet', 'Sonnet', ['low', 'medium', 'high', 'max']),
      model('claude-opus', 'Opus', ['low', 'medium', 'high']),
      model('claude-plain', 'Plain', []),
      model('gpt-6.2-sol', 'Sol', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']),
    ],
  },
];

const context: ChatContextValue = {
  conversation,
  agents: [],
  references: [],
  members: [],
  agentById: () => undefined,
  commands: [],
  providers,
  files: [],
  agentHref: () => undefined,
};

const drawing = () => document.querySelector('[data-effort-drawing]');

const renderPicker = (modelId = 'claude-sonnet', effort: Model['efforts'][number] = 'high') => {
  const onModelChange = vi.fn();
  const onEffortChange = vi.fn();
  render(
    <ChatContext value={context}>
      <ModelPicker
        modelId={modelId}
        effort={effort}
        onModelChange={onModelChange}
        onEffortChange={onEffortChange}
      />
    </ChatContext>,
  );
  return { onModelChange, onEffortChange };
};

describe('ModelPicker', () => {
  it('R5795: the button keeps the name of the model; what runs it is in the list', () => {
    const [provider] = providers;
    const [first] = provider!.models;
    Object.assign(first!, { runtime: 'claude-cli' });
    renderPicker();
    const trigger = screen.getByRole('combobox', { name: 'Model' });
    const via = /runtime\.via|via Claude Code/;
    expect(trigger).not.toHaveTextContent(via);
    fireEvent.click(trigger);
    expect(screen.getAllByRole('option')[0]).toHaveTextContent(via);
    Object.assign(first!, { runtime: undefined });
  });

  it('shows the model and the level on the button', () => {
    renderPicker();
    const trigger = screen.getByRole('combobox', { name: 'Model' });
    expect(trigger).toHaveTextContent('Sonnet');
    expect(trigger.querySelector('[data-effort="high"]')).toHaveTextContent('High');
  });

  it('the button is animated at the last level of the model, with the picker closed', () => {
    renderPicker('claude-opus');
    expect(screen.getByRole('combobox', { name: 'Model' })).toContainElement(
      drawing() as HTMLElement,
    );
    expect(drawing()).toHaveAttribute('data-effort-drawing', 'mosaic');
  });

  it('is quiet below it: the same level is not the last one of another model', () => {
    renderPicker('claude-sonnet');
    expect(drawing()).toBeNull();
  });

  it('offers no level for a model without them, or one that is not listed', () => {
    renderPicker('claude-plain');
    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.getByText(/no_reasoning_control/)).toBeInTheDocument();
  });

  it('offers ultra where the model has it, says what it does and draws it on the button', () => {
    renderPicker('gpt-6.2-sol', 'ultra');
    const trigger = screen.getByRole('combobox', { name: 'Model' });
    expect(trigger.querySelector('[data-effort="ultra"]')).toHaveTextContent('Ultra');
    expect(drawing()).toHaveAttribute('data-effort-drawing', 'swarm');
    fireEvent.click(trigger);
    const slider = screen.getByRole('slider', { name: 'Effort' });
    expect(slider).toHaveAttribute('aria-valuetext', 'Ultra');
    expect(slider).toHaveAccessibleDescription(/helpers/);
  });

  it('changes the model and the effort from the popover', () => {
    const { onModelChange, onEffortChange } = renderPicker();
    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    const slider = screen.getByRole('slider', { name: 'Effort' });
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onEffortChange).toHaveBeenCalledWith('max');
    fireEvent.click(screen.getByText('Opus'));
    expect(onModelChange).toHaveBeenCalledWith('claude-opus');
  });
});
