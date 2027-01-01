import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach } from 'vitest';
import { DataLayerProvider, type OutputOf } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, wrapClient, type Harness } from '@/services/data/test-harness';
import { TooltipProvider, toast } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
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
});

export const login = {
  id: 'crd_01JABCDEFG0123456789ABCDEF',
  label: 'Work',
  status: 'ok',
  hostId: 'hst_local',
  isolated: true,
  sameAccountAsSystem: true,
} as const;
export const installed = {
  kind: 'codex',
  hostId: 'hst_local',
  installed: true,
  supported: true,
  version: '1.3.0',
  disclosureAccepted: true,
  flagEnabled: true,
  credentials: [login],
  disclosureVersion: 7,
  loginAvailable: true,
  installable: true,
  oneShot: false,
} as const;
type Reply = (input: unknown) => unknown;
export function runtimeScreen(
  replies: Record<string, Reply>,
  locale: 'en' | 'pt-BR' = 'en',
  target: 'desktop' | 'pwa' = 'desktop',
) {
  initI18n({ providers: { en, 'pt-BR': pt } }, locale);
  const h = createHarness({
    target,
    client: ({ client }) =>
      wrapClient(client, (path, call) => {
        const advertise = (hello: OutputOf<'system.hello'>) => ({
          ...hello,
          capabilities: [
            ...hello.capabilities,
            ...Object.keys(replies).map((name) => name + '@0.7'),
          ],
        });
        if (path === 'system.hello')
          return async (input, options) =>
            advertise((await call(input, options)) as OutputOf<'system.hello'>);
        if (path === 'system.boot')
          return async (input, options) => {
            const boot = (await call(input, options)) as OutputOf<'system.boot'>;
            return { ...boot, hello: advertise(boot.hello) };
          };
        const reply = replies[path];
        return reply ? async (input) => reply(input) : call;
      }),
  });
  harnesses.push(h);
  setDataLayerForTests(h.layer);
  return {
    ...h,
    show: (content: ReactNode) =>
      render(
        <MemoryRouter>
          <DataLayerProvider layer={h.layer}>
            <TooltipProvider delayDuration={0}>{content}</TooltipProvider>
          </DataLayerProvider>
        </MemoryRouter>,
      ),
  };
}
export const result = <T,>(value: T) => ({ value, changeSeq: 1 });
