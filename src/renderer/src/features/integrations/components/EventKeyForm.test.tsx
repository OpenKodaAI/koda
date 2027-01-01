import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AccountView } from '@/services/integrations';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { saveEventKey } from '../lib/connection';
import { EventKeyForm } from './EventKeyForm';

vi.mock('../lib/connection', () => ({ saveEventKey: vi.fn(async () => undefined) }));
vi.mock('../lib/commands', () => ({ refreshIntegrations: vi.fn() }));

const account = { id: 'acc_1', apiScopes: [], apiCredentialSet: false } as unknown as AccountView;
const type = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name, hidden: true }), { target: { value } });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save', hidden: true }));

beforeEach(() => {
  initI18n({ integrations: { en, 'pt-BR': ptBR } }, 'en');
  vi.mocked(saveEventKey).mockClear();
});

it('R4662: asks Jira for a site, an e-mail and a token, and keeps a wrong site here', async () => {
  render(<EventKeyForm id="jira" account={account} />);
  const site = screen.getByPlaceholderText('acme.atlassian.net');
  // The browser itself refuses a form with an empty field.
  type(en.credentials.email, 'ana@example.com');
  fireEvent.change(screen.getByLabelText(en.credentials.jiraToken), { target: { value: 'tok' } });
  fireEvent.change(site, { target: { value: 'https://jira.example.com' } });
  save();
  expect(screen.getByRole('alert', { hidden: true })).toHaveTextContent(en.credentials.siteInvalid);
  expect(saveEventKey).not.toHaveBeenCalled();
  expect(site).toHaveValue('https://jira.example.com');

  fireEvent.change(site, { target: { value: 'acme.atlassian.net' } });
  save();
  await waitFor(() => expect(saveEventKey).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('alert', { hidden: true })).toBeNull();
});

it('asks other services for one key only', () => {
  render(<EventKeyForm id="linear" account={account} />);
  expect(screen.queryByPlaceholderText('acme.atlassian.net')).toBeNull();
  expect(document.querySelectorAll('input')).toHaveLength(1);
});
