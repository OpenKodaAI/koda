import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { codePeer, examplePull, exampleRepo } from '@/services/data/code-test-peer';
import type { Harness } from '@/services/data/test-harness';
import { KodaError } from '@/services/integrations';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { ProjectCard } from './ProjectCard';

initI18n({ code: { en, 'pt-BR': pt } }, 'en');
let peer: Harness;
afterEach(() => {
  cleanup();
  peer?.layer.dispose();
  peer?.core.dispose();
});
const show = (live = true) =>
  render(
    <MemoryRouter>
      <DataLayerProvider layer={peer.layer}>
        <TooltipProvider>
          <ProjectCard repo={exampleRepo} to="/code/acme-web" live={live} />
        </TooltipProvider>
      </DataLayerProvider>
    </MemoryRouter>,
  );

it('R5793: a card counts the open pull requests that the service reported', async () => {
  peer = codePeer({
    listPulls: async ({ state }) => ({
      items: state === 'open' ? [examplePull] : [],
      nextCursor: null,
    }),
  });
  show();
  expect(await screen.findByTitle(en.tabs.pulls)).toHaveTextContent('1');
  expect(screen.getByRole('link', { name: /checkout/ })).toHaveAttribute(
    'href',
    expect.stringContaining('/changes/'),
  );
});

it('R5793: a count the service did not give is left out, never a zero', async () => {
  peer = codePeer({
    listPulls: async () => {
      throw new KodaError('forge.not_found');
    },
  });
  show();
  await screen.findByRole('link', { name: /checkout/ });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByTitle(en.tabs.pulls)).toBeNull();
});
