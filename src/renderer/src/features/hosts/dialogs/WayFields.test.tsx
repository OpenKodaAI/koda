import { fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import type { HostDetailView } from '@/services';
import { initI18n } from '@/shared/i18n';
import { mountScreen } from '@/testing/mount-screen';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import type { FieldsProps } from './SignInFields';
import { WayFields } from './WayFields';

vi.mock('@/shared/lib/platform', async (actual) => ({
  ...(await actual<object>()),
  platform: 'win',
}));
initI18n({ hosts: { en, 'pt-BR': pt } }, 'en');

it('R5573: on Windows the choice stays while the person makes it, with the focus in it', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const host = { id: 'hst_1', transport: 'system-ssh' } as unknown as HostDetailView;
  function Form() {
    const [draft, setDraft] = useState({
      transport: 'system-ssh',
      jumpHostId: '',
    } as FieldsProps['draft']);
    return (
      <WayFields
        draft={draft}
        host={host}
        onChange={(patch) => setDraft((now) => ({ ...now, ...patch }))}
      />
    );
  }
  await mountScreen(<Form />);
  const [koda] = screen.getAllByRole('radio');
  koda?.focus();
  fireEvent.click(koda!);
  expect(koda).toBeChecked();
  expect(koda).toHaveFocus();
  vi.useRealTimers();
});
