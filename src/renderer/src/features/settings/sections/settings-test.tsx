import type { ReactNode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { toast } from '@/design-system/primitives';
import { computerFeature } from '@/features/computer';
import { hostsFeature } from '@/features/hosts';
import { providersFeature } from '@/features/providers';
import { remoteFeature } from '@/features/remote';
import { updatesFeature } from '@/features/updates';
import { voiceFeature } from '@/features/voice';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness, type HarnessOptions } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { allWords } from '@/test-words';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';

const harnesses: Harness[] = [];
afterEach(() => {
  toast.dismiss();
  setDataLayerForTests(undefined);
  for (const h of harnesses.splice(0)) {
    h.layer.dispose();
    h.core.dispose();
  }
  vi.unstubAllGlobals();
});

export async function setupSection(options: HarnessOptions = {}, locale: 'en' | 'pt-BR' = 'en') {
  const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>('node:crypto');
  vi.stubGlobal('crypto', webcrypto);
  initI18n(
    {
      settings: { en, 'pt-BR': pt },
      computer: allWords(computerFeature),
      hosts: allWords(hostsFeature),
      providers: allWords(providersFeature),
      remote: allWords(remoteFeature),
      updates: allWords(updatesFeature),
      voice: allWords(voiceFeature),
    },
    locale,
  );
  const h = createHarness({ target: 'web', params: 'live=off', ...options });
  harnesses.push(h);
  setDataLayerForTests(h.layer);
  return {
    ...h,
    show: (section: ReactNode) =>
      render(<DataLayerProvider layer={h.layer}>{section}</DataLayerProvider>),
  };
}

/** Opens a group that is folded to its title (R5775). */
export async function unfold(title: string) {
  fireEvent.click(await screen.findByRole('button', { name: title, expanded: false }));
}
