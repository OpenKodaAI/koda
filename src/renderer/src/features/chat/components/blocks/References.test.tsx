import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider, uploadBytes } from '@/services';
import {
  createHarness,
  fixtureId,
  trackExample,
  installCrypto,
  type Harness,
} from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { ArtifactCard } from './entities/ArtifactCard';
import { SourcesBlock } from './simple/SourcesBlock';

initI18n({}, 'en');
installCrypto();
let h: Harness;
const itemId = fixtureId('kno', 'handbook');
const agentId = fixtureId('agt', 'nova');
const local = 'koda://knowledge/' + itemId + '?doc=24';
const citation = { title: 'Team handbook', site: 'Koda', ref: 'k7', url: local + '&chunk=87' };
function preview(node: React.ReactNode) {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <DataLayerProvider layer={h.layer}>{node}</DataLayerProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
}
beforeEach(async () => {
  h = createHarness({ target: 'web', params: 'live=off' });
  await h.layer.connection.whenReady();
});
afterEach(() => {
  h.layer.dispose();
  h.core.dispose();
});
describe('L13 §5.7 and L14 §9: chat source references', () => {
  it('keeps the citation ref, resolves the chunk rather than the document and preserves validated external links', async () => {
    const upload = await uploadBytes(h.layer, {
      name: 'team.md',
      bytes: new TextEncoder().encode('Actual stored excerpt'),
    });
    const {
      value: { items },
    } = await h.client.knowledge.addFiles({ agentId, uploads: [upload] });
    const itemId = items[0]!.id;
    preview(
      <SourcesBlock
        block={{
          type: 'sources',
          sources: [
            { ...citation, url: 'koda://knowledge/' + itemId + '?doc=24&chunk=1' },
            { site: 'example.com', title: 'External link', url: 'https://example.com/guide' },
          ],
        }}
      />,
    );
    expect(h.callsTo('knowledge.chunk')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: /2 sources/ }));
    expect(await screen.findByText('[k7]')).toBeVisible();
    expect(screen.getByRole('link', { name: /External link/ })).toHaveAttribute(
      'href',
      'https://example.com/guide',
    );
    expect(screen.queryByRole('link', { name: /Team handbook/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Team handbook/ }));
    expect(await screen.findByText('Actual stored excerpt')).toBeVisible();
    expect(h.callsTo('knowledge.chunk')[0]?.input).toEqual({ itemId, chunk: 1 });
  });
  it('does not open stale document-only links, ambiguous chunk ids or untrusted schemes', async () => {
    const urls = [
      local,
      local + '&chunk=01',
      local + '&chunk=7&chunk=10',
      local + '&chunk=9007199254740992',
      'koda://knowledge/invalid?doc=1&chunk=0',
      'data:text/plain,hello',
      'https://user@example.com/',
    ];
    preview(
      <SourcesBlock
        block={{
          type: 'sources',
          sources: urls.map((url, i) => ({ ...citation, title: 'Source ' + i, url })),
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /sources/ }));
    expect(await screen.findAllByText('Source unavailable')).toHaveLength(urls.length);
    expect(screen.queryByRole('link')).toBeNull();
    expect(h.callsTo('knowledge.chunk')).toHaveLength(0);
  });
  it('reads one artifact by id without loading a complete agent record', async () => {
    const { id: artifactId } = await trackExample(
      h,
      agentId,
      'Verified notes.md',
      'Verified summary',
    );
    preview(<ArtifactCard artifactId={artifactId} agentId={agentId} />);
    expect(await screen.findByText('Verified notes.md')).toBeVisible();
    expect(h.callsTo('artifacts.get')[0]?.input).toEqual({ id: artifactId });
    expect(h.callsTo('agents.get')).toHaveLength(0);
  });
  it('L14 §5.6: says that a file is still on the host that made it', async () => {
    const { id: artifactId } = await trackExample(h, agentId, 'plan.md', 'Three steps');
    const { item } = h.core.state.artifacts.get(artifactId)!;
    Object.assign(item, { onHost: true, hostId: fixtureId('hst', 'mac-mini') });
    preview(<ArtifactCard artifactId={artifactId} agentId={agentId} />);
    expect(await screen.findByText(/on mac-mini/)).toBeVisible();
  });
  it('keeps an artifact of another agent out of the chat card', async () => {
    const { id: artifactId } = await trackExample(
      h,
      agentId,
      'Verified notes.md',
      'Verified summary',
    );
    preview(<ArtifactCard artifactId={artifactId} agentId={fixtureId('agt', 'other')} />);
    expect(await screen.findByText(/unavailable/)).toBeVisible();
    expect(screen.queryByText('Verified notes.md')).toBeNull();
  });
});
