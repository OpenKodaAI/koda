import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { readQuery, toProviderView, type OutputOf } from '@/services';
import { ConnectionSection } from '../components/ConnectionSection';
import { NotConnectedState } from '../components/NotConnectedState';
import { ProviderDetail } from '../components/ProviderDetail';
import { AddAcpAgent } from './AddAcpAgent';
import { installed, login, result, runtimeScreen } from './runtime-test';

type Entry = OutputOf<'runtimes.list'>[number];
const claude = { ...installed, kind: 'claude-cli', version: '2.1.351' } as const;
const off = { disclosureAccepted: false, flagEnabled: false, credentials: [] } as const;
const missing = { ...off, installed: false, supported: false, version: null } as const;

async function provider(brand: string) {
  const row = (await readQuery('providers.list', {})).find((item) => item.brand === brand);
  if (!row) throw new Error('No ' + brand);
  return toProviderView({ ...row, status: 'disconnected', credentials: [] });
}

it.each([
  [missing, 'Not on this computer yet', 'Install and sign in · Claude Code'],
  [
    { ...off, supported: false, version: '1.0.0' },
    'Needs an update · 1.0.0',
    'Update · Claude Code',
  ],
  [off, 'Installed · 2.1.351', 'Continue · Claude Code'],
  [{}, 'Signed in · Work', 'Continue · Claude Code'],
])(
  'L04 AC 45: the plan comes before the key, and says what is here (%#)',
  async (state, line, action) => {
    const h = runtimeScreen({
      'runtimes.list': () => [{ ...claude, ...state }],
      'runtimes.detect': () => result([]),
    });
    h.show(<NotConnectedState provider={await provider('anthropic')} />);
    const plan = await screen.findByRole('region', { name: 'Use your subscription' });
    expect(plan).toHaveTextContent(line);
    const button = within(plan).getByRole('button', { name: action });
    const key = screen.getByRole('heading', { name: 'Or use an API key' });
    expect(button.compareDocumentPosition(key)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByLabelText('API key')).toBeInTheDocument();
  },
);

it('L04 AC 45: a vendor that only has a program asks for no key, and one without has no plan', async () => {
  const h = runtimeScreen({
    'runtimes.list': () => [{ ...installed, ...missing, kind: 'qwen' }],
    'runtimes.detect': () => result([]),
  });
  const first = h.show(<ProviderDetail provider={await provider('qwen')} />);
  expect(
    await screen.findByRole('button', { name: 'Install and sign in · Qwen Code' }),
  ).toBeEnabled();
  expect(screen.queryByLabelText('API key')).toBeNull();
  first.unmount();
  h.show(<NotConnectedState provider={await provider('deepseek')} />);
  expect(screen.getByLabelText('API key')).toBeInTheDocument();
  expect(screen.queryByText('Use your subscription')).toBeNull();
});

it('L04 AC 45: installs, looks again, shows the notice, and only then signs in', async () => {
  let entry: object = { ...claude, ...missing };
  const steps: string[] = [];
  const terminalId = 'trm_01JABCDEFG0123456789ABCDEF';
  const h = runtimeScreen({
    'runtimes.list': () => [entry],
    'runtimes.detect': () => result([entry]),
    'runtimes.openInstaller': () => {
      steps.push('install');
      entry = { ...claude, ...off };
      return result({ terminalId });
    },
    'runtimes.setFlag': () => {
      steps.push('accept');
      entry = { ...claude, credentials: [] };
      return result(entry);
    },
    'runtimes.addLogin': () => {
      steps.push('login');
      return result({ credentialId: login.id });
    },
    'runtimes.probe': () => result({ signedIn: false, models: 0 }),
    'runtimes.signIn': () => {
      steps.push('sign in');
      return result({ terminalId });
    },
    'code.listTerminals': () => [],
  });
  h.show(<NotConnectedState provider={await provider('anthropic')} />);
  fireEvent.click(await screen.findByRole('button', { name: /^Install and sign in/ }));
  const installer = await screen.findByRole('dialog');
  expect(steps).toEqual(['install']);
  fireEvent.click(within(installer).getByRole('button', { name: 'Close' }));
  const accept = await screen.findByRole('button', { name: 'Accept and enable' });
  expect(steps).toEqual(['install']);
  fireEvent.click(accept);
  await waitFor(() => expect(steps).toEqual(['install', 'accept', 'login', 'sign in']));
});

it('L04 AC 45: an installation that did not happen says so and goes no further', async () => {
  const setFlag = vi.fn();
  const entry = { ...claude, ...missing } as unknown as Entry;
  const h = runtimeScreen({
    'runtimes.list': () => [entry],
    'runtimes.detect': () => result([entry]),
    'runtimes.openInstaller': () => result({ terminalId: 'trm_01JABCDEFG0123456789ABCDEF' }),
    'runtimes.setFlag': setFlag,
    'code.listTerminals': () => [],
  });
  h.show(<NotConnectedState provider={await provider('anthropic')} />);
  fireEvent.click(await screen.findByRole('button', { name: /^Install and sign in/ }));
  const installer = await screen.findByRole('dialog');
  fireEvent.click(within(installer).getByRole('button', { name: 'Close' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Koda did not find Claude Code.');
  expect(setFlag).not.toHaveBeenCalled();
});

it('L04 §9.5: a provider that has a key can add its plan without a visit to Labs', async () => {
  const h = runtimeScreen({
    'runtimes.list': () => [{ ...installed, ...off }],
    'runtimes.detect': () => result([]),
  });
  const row = (await readQuery('providers.list', {})).find((item) => item.brand === 'openai');
  if (!row) throw new Error('No OpenAI');
  h.show(<ConnectionSection provider={toProviderView(row)} />);
  const tab = () => screen.getByRole('radio', { name: /Subscription/ });
  await waitFor(() => expect(tab()).toBeEnabled());
  fireEvent.click(tab());
  expect(await screen.findByRole('button', { name: 'Continue · ChatGPT (Codex)' })).toBeEnabled();
});

it('L05 §5.12: an agent with documented commands fills in its own fields', () => {
  const h = runtimeScreen({});
  h.show(<AddAcpAgent onChanged={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Add ACP agent' }));
  fireEvent.click(screen.getByRole('button', { name: 'Factory Droid' }));
  expect(screen.getByLabelText('Name')).toHaveValue('Factory Droid');
  expect(screen.getByLabelText('Executable')).toHaveValue('droid');
  expect(screen.getByLabelText(/Arguments/)).toHaveValue('exec\n--output-format\nacp');
});
