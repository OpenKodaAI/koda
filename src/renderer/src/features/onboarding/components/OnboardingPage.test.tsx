import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { usePreferences } from '@/shared/preferences';
import { OnboardingPage } from './OnboardingPage';

let harness: Harness;

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function start(params = 'live=off') {
  harness = createHarness({ target: 'web', params });
  setDataLayerForTests(harness.layer);
  render(
    <DataLayerProvider layer={harness.layer}>
      <MemoryRouter initialEntries={['/welcome']}>
        <TooltipProvider delayDuration={0}>
          <Routes>
            <Route path="/welcome" element={<OnboardingPage />} />
            <Route path="*" element={<Where />} />
          </Routes>
        </TooltipProvider>
      </MemoryRouter>
    </DataLayerProvider>,
  );
}

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

async function toConnectStep() {
  await flush();
  await user().click(screen.getByRole('button', { name: /^team\.(continue|skip)/ }));
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  usePreferences.setState({ reduceMotion: true });
});

afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

describe('onboarding vault branch (L26 §4.1)', () => {
  it('L26 AC 16: with the vault unavailable the passphrase card comes before any key field', async () => {
    start('live=off&vault=unavailable');
    await toConnectStep();
    expect(screen.getByText('vault.title')).toBeInTheDocument();
    expect(screen.queryByLabelText('connect.field')).not.toBeInTheDocument();

    await user().click(screen.getByRole('button', { name: 'connect.later' }));
    expect(screen.getByText('vault_later_permissions')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'continue' })).toBeEnabled();
    expect(harness.callsTo('vault.setup')).toHaveLength(0);
  });

  it('L26 AC 16: a passphrase sets the vault up, then the key fields show', async () => {
    start('live=off&vault=unavailable');
    await toConnectStep();
    const [field, confirm] = screen.getAllByLabelText(/vault\.(passphrase|confirm)/);
    if (!field || !confirm) throw new Error('passphrase fields missing');
    await user().type(field, 'correct horse battery');
    await user().type(confirm, 'correct horse battery');
    await user().click(screen.getByRole('button', { name: 'vault.set' }));
    await flush();
    const [call] = harness.callsTo('vault.setup');
    expect(call?.input).toMatchObject({ method: 'passphrase' });
    expect(screen.queryByText('vault.title')).not.toBeInTheDocument();
  });

  it('L26 AC 16: an uninitialized vault with a keyring is set up with safe-storage', async () => {
    start('live=off&vault=uninitialized');
    await toConnectStep();
    await flush();
    const [call] = harness.callsTo('vault.setup');
    expect(call?.input).toMatchObject({ method: 'safe-storage' });
    expect(screen.queryByText('vault.title')).not.toBeInTheDocument();
  });
});

describe('onboarding commands (L26 §5.9)', () => {
  it('Skip completes onboarding as skipped and lands on the returned route', async () => {
    start();
    await flush();
    await user().click(screen.getByRole('button', { name: 'skip' }));
    await flush();
    const [call] = harness.callsTo('onboarding.complete');
    expect(call?.input).toMatchObject({ skipped: true });
    expect(screen.getByTestId('where')).toHaveTextContent('/');
  });

  it('leaving the connect step creates the picked starters once per run', async () => {
    start('live=off&seed=empty');
    await toConnectStep();
    await user().click(screen.getByRole('button', { name: 'connect.later' }));
    await flush();
    await user().click(screen.getByRole('button', { name: 'common:actions.back' }));
    await flush();
    await user().click(screen.getByRole('button', { name: 'connect.later' }));
    await flush();
    const calls = harness.callsTo('onboarding.createTeam');
    expect(calls).toHaveLength(2);
    const [first, second] = calls.map((c) => c.input as { idempotencyKey: string });
    expect(first?.idempotencyKey).toBe(second?.idempotencyKey);
    expect(calls[0]?.input).toMatchObject({
      starters: [{ id: 'lead' }, { id: 'builder' }, { id: 'reviewer' }],
    });
  });

  it('Open Koda completes onboarding and opens the landing it returns', async () => {
    start();
    await toConnectStep();
    await user().click(screen.getByRole('button', { name: 'continue' }));
    await flush();
    await user().click(screen.getByRole('button', { name: 'ready.open' }));
    await flush();
    const [call] = harness.callsTo('onboarding.complete');
    expect(call?.input).toMatchObject({ skipped: false });
    expect(screen.getByTestId('where').textContent).toMatch(/^\/chat\//);
  });

  it('Escape goes back one step', async () => {
    start('live=off&seed=empty');
    await toConnectStep();
    await user().keyboard('{Escape}');
    await flush();
    expect(screen.getByRole('heading', { name: 'team.title' })).toBeInTheDocument();
  });
});

describe('onboarding "Connect a model" outcomes (L26 §5.9)', () => {
  /**
   * The mock Core scripts what a key would do at the provider (M2 breakdown §3 R-a): `invalid` →
   * the provider answers 401 (`provider.auth_failed`), `timeout` → no answer (`provider.timeout`).
   */
  async function testKey(key: string) {
    start('live=off&seed=empty');
    await toConnectStep();
    await flush();
    await user().type(screen.getByLabelText('connect.field'), key);
    await user().click(screen.getByRole('button', { name: 'connect.test' }));
    await flush();
  }

  /** The key reached the Core only as `secrets.submitRequested`'s input (canary). */
  function keyOnlyInSubmit(key: string) {
    for (const call of harness.calls) {
      if (call.path === 'secrets.submitRequested') continue;
      expect(JSON.stringify(call.input) ?? '', call.path).not.toContain(key);
    }
    expect(harness.callsTo('secrets.submitRequested')).toHaveLength(1);
  }

  it('L26 AC 10: a 401 shows the key as invalid and saves nothing', async () => {
    const key = 'sk-ant-invalid-CANARY0123456789';
    await testKey(key);
    expect(screen.getByText('connect.invalid')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'connect.retry' })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/connect\.keyLabel/)).toHaveAttribute('aria-invalid', 'true');
    expect(harness.callsTo('providers.addCredential')).toHaveLength(0);
    keyOnlyInSubmit(key);
  });

  it('R5770: a pasted key is tried at once, without a press of Test', async () => {
    const key = 'sk-ant-api03-CANARY0123456789';
    start('live=off&seed=empty');
    await toConnectStep();
    await flush();
    const hand = user();
    await hand.click(screen.getByLabelText('connect.field'));
    await hand.paste(`ANTHROPIC_API_KEY="${key}"`);
    await flush();
    expect(await screen.findByText(/^connect\.connected/)).toBeInTheDocument();
    expect(harness.callsTo('providers.test')[0]?.input).toMatchObject({
      draft: { brand: 'anthropic' },
    });
    keyOnlyInSubmit(key);
  });

  it('asks whose key it is only when the key does not say, and the answer tries it', async () => {
    const key = 'sk-CANARY0123456789abcdef';
    start('live=off&seed=empty');
    await toConnectStep();
    await flush();
    const hand = user();
    await hand.click(screen.getByLabelText('connect.field'));
    await hand.paste(key);
    await flush();
    expect(screen.getByText('connect.whose')).toBeInTheDocument();
    expect(harness.callsTo('secrets.submitRequested')).toHaveLength(0);
    await hand.click(screen.getByRole('button', { name: 'DeepSeek' }));
    await flush();
    expect(harness.callsTo('providers.test')[0]?.input).toMatchObject({
      draft: { brand: 'deepseek' },
    });
    keyOnlyInSubmit(key);
  });

  it('takes an address in the same field and offers a line for its key', async () => {
    start('live=off&seed=empty');
    await toConnectStep();
    await flush();
    const hand = user();
    await hand.type(screen.getByLabelText('connect.field'), 'https://llm.example.com/v1');
    expect(screen.getByLabelText('connect.address')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('connect.otherKey')).toHaveAttribute('type', 'password');
    await hand.click(screen.getByRole('button', { name: 'connect.test' }));
    await flush();
    expect(harness.callsTo('providers.addConnection')[0]?.input).toMatchObject({
      kind: 'custom',
      baseUrl: 'https://llm.example.com/v1',
    });
  });

  it('R5786: the field takes a key before there is one, and only then offers to test it', async () => {
    start('live=off&seed=empty');
    await toConnectStep();
    await flush();
    await user().click(screen.getByRole('button', { name: 'Anthropic' }));
    const field = screen.getByLabelText(/connect\.keyLabel/);
    expect(field).toHaveFocus();
    // A disabled control in the frame would make the whole of it deaf to the pointer.
    expect(field.parentElement?.querySelector(':disabled')).toBeNull();
    expect(screen.queryByRole('button', { name: 'connect.test' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /getKey/ })).toHaveAttribute(
      'href',
      'https://platform.claude.com/settings/keys',
    );
    await user().type(field, 'sk-ant-api03-CANARY0123456789');
    expect(screen.getByRole('button', { name: 'connect.test' })).toBeEnabled();
  });

  it('R5770: looks for local models by itself, again when Ollama is pressed', async () => {
    start('live=off&seed=empty');
    await toConnectStep();
    await flush();
    expect(harness.callsTo('providers.discoverLocal')).toHaveLength(1);
    await user().click(screen.getByRole('button', { name: 'Ollama' }));
    await flush();
    expect(harness.callsTo('providers.discoverLocal')).toHaveLength(2);
    expect(screen.getByText('connect.ollama_not_running')).toBeInTheDocument();
  });

  it('L26 AC 18: a vendor with a plan and a key shows its plan first, and the key after it', async () => {
    start('live=off&seed=empty');
    await toConnectStep();
    await flush();
    // What is here is offered by itself. A program that is not waits until it is asked for.
    expect(screen.getByRole('button', { name: /^runtime\.name\.claude-cli/ })).toBeEnabled();
    expect(screen.queryByText('runtime.name.kimi')).not.toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: 'Kimi' }));
    await flush();
    const plan = screen.getByRole('button', { name: /^runtime\.name\.kimi/ });
    expect(plan).toHaveTextContent('subscription.state.missing');
    expect(plan).toHaveTextContent('subscription.action.missing');
    const key = screen.getByPlaceholderText('connect.keyPlaceholder');
    expect(plan.compareDocumentPosition(key)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(key).toBeVisible();

    // One that has no key for other programs asks for none.
    await user().click(screen.getByRole('button', { name: 'Qwen' }));
    await flush();
    expect(screen.getByRole('button', { name: /^runtime\.name\.qwen/ })).toBeEnabled();
    expect(screen.queryByText('runtime.name.kimi')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('connect.keyPlaceholder')).not.toBeVisible();

    await user().click(screen.getByRole('button', { name: /\.qwen/ }));
    await flush();
    expect(harness.callsTo('runtimes.openInstaller')).toMatchObject([{ input: { kind: 'qwen' } }]);
  });

  it('L26 AC 10: no answer (timeout) shows a connection error with Retry', async () => {
    const key = 'sk-ant-timeout-CANARY0123456789';
    await testKey(key);
    expect(screen.getByText('connect.error')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'connect.retry' })).toBeInTheDocument();
    expect(screen.queryByText('connect.invalid')).not.toBeInTheDocument();
    expect(harness.callsTo('providers.addCredential')).toHaveLength(0);
    const [test] = harness.callsTo('providers.test');
    expect(test?.input).toMatchObject({ draft: { brand: 'anthropic', kind: 'api-key' } });
    keyOnlyInSubmit(key);
  });

  it('L26 AC 10: a key the provider accepts connects the seeded row and counts its models', async () => {
    const key = 'sk-ant-api03-CANARY0123456789';
    await testKey(key);
    expect(await screen.findByText(/^connect\.connected/)).toBeInTheDocument();
    const [added] = harness.callsTo('providers.addCredential');
    expect(added?.input).toMatchObject({ kind: 'api-key' });
    keyOnlyInSubmit(key);
  });
});
