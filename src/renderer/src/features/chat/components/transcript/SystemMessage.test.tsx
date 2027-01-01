import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Message } from '@/domain';
import { allWords } from '@/test-words';
import { automationsFeature } from '@/features/automations';
import { initI18n } from '@/shared/i18n';
import { usePreferences } from '@/shared/preferences';
import { SystemMessage } from './SystemMessage';

vi.mock('../chat-context', () => ({ useChat: () => ({ agentById: () => undefined }) }));
const before = usePreferences.getState();
afterEach(() => usePreferences.setState(before));

const note = {
  id: 'msg_1',
  author: { kind: 'system' },
  blocks: [],
  createdAt: '2026-12-31T10:00:00.000Z',
  notice: {
    kind: 'run',
    key: 'automations.ran_on_host',
    params: { host: 'mac-mini', at: '2026-12-31T10:00:00.000Z' },
  },
} as unknown as Message;

it.each([
  ['en', '12h', 'Ran on mac-mini on Dec 31, 2026, 7:00 AM'],
  ['pt-BR', '24h', 'Executou em mac-mini em 31 de dez. de 2026, 07:00'],
] as const)(
  'L18 §5.8 (%s): the note of a host says when, in the zone and clock of the reader',
  (locale, timeFormat, text) => {
    initI18n({ automations: allWords(automationsFeature) }, locale);
    usePreferences.setState({ timezone: 'America/Sao_Paulo', timeFormat });
    render(<SystemMessage message={note} />);
    expect(screen.getByText((said) => said.replace(/\s/g, ' ') === text)).toBeInTheDocument();
  },
);
