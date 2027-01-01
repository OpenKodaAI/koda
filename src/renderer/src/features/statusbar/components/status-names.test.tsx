import { render, screen } from '@testing-library/react';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { MemoryItem } from './MemoryItem';
import { PortsItem } from './PortsItem';
import { TerminalsItem } from './TerminalsItem';

initI18n({ statusbar: { en, 'pt-BR': ptBR } }, 'en');

// Label in Name: items with text are named by their contents (plus hidden context), never by
// an aria-label that could drift from what is on screen.
describe('status bar item names', () => {
  it('names count items from the visible number', () => {
    render(
      <>
        <PortsItem
          ports={[
            { port: 5173, label: 'web', pid: null, hostId: null },
            { port: 9229, label: 'debug', pid: null, hostId: null },
          ]}
        />
        <TerminalsItem count={3} />
      </>,
    );
    const ports = screen.getByRole('button', { name: '2 ports' });
    expect(ports).not.toHaveAttribute('aria-label');
    expect(screen.getByRole('button', { name: '3 terminals' })).not.toHaveAttribute('aria-label');
  });

  it('prefixes values with hidden context', () => {
    const now = Date.parse('2026-07-20T12:00:00.000Z');
    const sampledAt = new Date(now).toISOString();
    const sample = { memoryBytes: 1.2 * 1024 ** 3, cpuPercent: 3, processes: [], sampledAt };
    render(<MemoryItem sample={sample} now={now} onOpenChange={() => {}} />);
    const button = screen.getByRole('button', { name: /^Memory 1\.\d GB$/ });
    expect(button).not.toHaveAttribute('aria-label');
  });
});
