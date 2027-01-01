import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/react';
import { it, expect } from 'vitest';
import { usePreferences } from '@/shared/preferences';
import { MemorySection } from './MemorySection';
import { PrivacySection } from './PrivacySection';
import { setupSection, unfold } from './settings-test';

it.each([
  {
    theme: 'dark',
    locale: 'en',
    name: 'Download local search',
    section: MemorySection,
    reduceMotion: true,
  },
  {
    theme: 'light',
    locale: 'pt-BR',
    name: 'Baixar reconhecimento de texto',
    section: MemorySection,
    reduceMotion: false,
  },
  {
    theme: 'light',
    locale: 'en',
    name: 'Clear cache',
    section: PrivacySection,
    reduceMotion: true,
  },
  {
    theme: 'dark',
    locale: 'pt-BR',
    name: 'Limpar memória',
    section: PrivacySection,
    reduceMotion: false,
  },
] as const)(
  'restores keyboard focus after dismissing $name in $theme mode',
  async ({ theme, locale, name, section: Section, reduceMotion }) => {
    const h = await setupSection({}, locale);
    const user = userEvent.setup();
    usePreferences.setState({ theme, locale, reduceMotion });
    h.show(<Section />);
    if (name === 'Clear cache') await unfold('Maintenance');
    const control = await screen.findByRole('button', { name });
    control.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(control).toHaveFocus());
    expect(h.callsTo('memory.acceptModelDownload')).toHaveLength(0);
    expect(h.callsTo('knowledge.acceptOcrDownload')).toHaveLength(0);
    expect(h.callsTo('storage.clearCache')).toHaveLength(0);
    expect(h.callsTo('memory.clear')).toHaveLength(0);
  },
);
