import { render, waitFor } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Artifact, ArtifactType } from '@/domain';
import { sampleAgents, sampleContent } from '@/services/views/agent-test-fixtures';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness } from '@/services/data/test-harness';
import { seedCache } from '@/services';
import { initI18n } from '@/shared/i18n';
import { ArtifactThumbnail } from './ArtifactThumbnail';

initI18n({}, 'en');

let all: Artifact[] = [];
const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');

const src = 'koda-blob://blb_' + 'a'.repeat(64);
beforeAll(() => {
  setDataLayerForTests(createHarness({ target: 'desktop' }).layer);
  rect.mockReturnValue({ width: 240, height: 180 } as DOMRect);
  all = sampleAgents.flatMap((agent) => agent.artifacts);
  for (const item of all) {
    const content = sampleContent(item);
    seedCache(
      'artifacts.content',
      { id: item.id, purpose: 'thumbnail' },
      content?.type === 'image' ? { ...content, src } : (content ?? null),
    );
  }
});
afterAll(() => {
  rect.mockRestore();
  setDataLayerForTests(undefined);
});

const first = (type: ArtifactType, transparent = false) =>
  all.find((item) => item.type === type && Boolean(item.transparent) === transparent)!;

/** Text the miniature must show: the file's own content, not placeholder bars. */
const expected: [ArtifactType, (container: HTMLElement) => void][] = [
  ['document', (c) => expect(c).toHaveTextContent('Launch plan')],
  ['pdf', (c) => expect(c).toHaveTextContent('Merge freeze')],
  ['sheet', (c) => expect(c).toHaveTextContent('Agent')],
  ['slides', (c) => expect(c).toHaveTextContent('Launch status')],
  ['chart', (c) => expect(c).toHaveTextContent('Nova')],
  ['code', (c) => expect(c).toHaveTextContent('import')],
  ['markdown', (c) => expect(c.querySelector('h1')).not.toBeNull()],
  ['page', (c) => expect(c).toHaveTextContent('Welcome to Acme')],
  ['image', (c) => expect(c.querySelector('img')).toHaveAttribute('src', src)],
];

describe('ArtifactThumbnail', () => {
  it.each(expected)('draws a miniature of the real %s content', async (type, check) => {
    const artifact = first(type);
    const { container } = render(<ArtifactThumbnail artifact={artifact} />);
    const tile = container.firstElementChild as HTMLElement;
    expect(tile).toHaveAttribute('aria-hidden', 'true');
    expect(tile).toHaveAttribute('data-artifact-type', type);
    await waitFor(() => check(tile));
    expect(tile.querySelector('button, a, input:not([disabled]), [tabindex]')).toBeNull();
  });

  it('shows the cut-out image on a checkerboard', async () => {
    const { container } = render(<ArtifactThumbnail artifact={first('image', true)} />);
    await waitFor(() =>
      expect(container.querySelector('img')?.parentElement?.className).toContain('conic-gradient'),
    );
  });

  it('falls back to the type glyph when there is no preview', async () => {
    const artifact = { ...first('document'), id: 'missing', updatedAt: '2026-01-01T00:00:00Z' };
    const { container } = render(<ArtifactThumbnail artifact={artifact} size="row" />);
    await waitFor(() => expect(container.querySelector('svg')).not.toBeNull());
    expect(container).not.toHaveTextContent('Launch plan');
  });

  it('L14 §5.6: does not fetch the bytes of a file that is still on a host', async () => {
    const harness = createHarness({ target: 'desktop' });
    setDataLayerForTests(harness.layer);
    const artifact = { ...first('document'), onHost: true, hostId: 'hst_mini' };
    const { container, rerender } = render(<ArtifactThumbnail artifact={artifact} size="row" />);
    await waitFor(() => expect(container.querySelector('svg')).not.toBeNull());
    expect(harness.callsTo('artifacts.content')).toHaveLength(0);
    rerender(<ArtifactThumbnail artifact={{ ...artifact, onHost: false }} size="row" />);
    await waitFor(() => expect(harness.callsTo('artifacts.content')).toHaveLength(1));
  });
});
