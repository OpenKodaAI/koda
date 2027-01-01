import { act, render, screen, waitFor } from '@testing-library/react';
import { DataLayerProvider } from '@/services';
import { createHarness, wrapClient } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { McpAppBlock } from './McpAppBlock';

initI18n({}, 'en');
const block = {
  type: 'mcp-app' as const,
  serverId: 'mcp_1',
  toolCallId: 'stp_1',
  frameBlobId: 'blb_' + 'a'.repeat(64),
  resourceUri: 'ui://widget',
  connectDomains: ['https://approved.test'],
};
it.each(['desktop', 'pwa'] as const)(
  'L15 AC 18: mounts the %s block with an isolated sandbox and its network where it has one',
  async (target) => {
    const html = '<main>widget</main>';
    let available = true;
    const check = vi.fn<(input: unknown) => Promise<{ available: boolean }>>(async () => ({
      available,
    }));
    const register = vi.fn(async () => ({
      value: { url: 'koda-frame://' + 'a'.repeat(32) + '/' },
      changeSeq: 0,
    }));
    const h = createHarness({
      target,
      client(core) {
        core.state.settings.set('labs.mcpApps', true);
        const { system } = core.client;
        const add = (capabilities: string[]) => [
          ...capabilities,
          'frames.register@0.5',
          'blobs.read@0.5',
        ];
        const client = {
          ...core.client,
          system: {
            ...system,
            hello: async (...args: Parameters<typeof system.hello>) => {
              const hello = await system.hello(...args);
              return { ...hello, capabilities: add(hello.capabilities) };
            },
            boot: async (...args: Parameters<typeof system.boot>) => {
              const boot = await system.boot(...args);
              return {
                ...boot,
                hello: { ...boot.hello, capabilities: add(boot.hello.capabilities) },
              };
            },
          },
        };
        return wrapClient(client, (path, call) => {
          if (path === 'mcp.appAvailable') return check;
          if (path === 'frames.register') return register;
          if (path === 'blobs.read')
            return async () => ({ bytes: btoa(html), totalBytes: html.length, mime: 'text/html' });
          return call;
        });
      },
    });
    setDataLayerForTests(h.layer);
    try {
      render(
        <DataLayerProvider layer={h.layer}>
          <McpAppBlock block={block} />
        </DataLayerProvider>,
      );
      const iframe = await screen.findByTitle(block.resourceUri);
      expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
      if (target === 'desktop') expect(iframe.getAttribute('src')).toMatch(/^koda-frame:/);
      else {
        // The policy inside is a matter of `McpAppPhone.test.tsx` (R4920, R4921).
        expect(iframe.getAttribute('src')).toBe('./frame.html');
        expect(register).not.toHaveBeenCalled();
      }
      const says = screen.queryByText(/network access works on your computer only/);
      expect(says !== null).toBe(target === 'pwa');
      const changed = (entityId: string) =>
        act(() =>
          h.layer.applyFeedItem({
            seq: h.layer.feedPosition + 1,
            topic: 'mcp',
            entityId,
            op: 'upsert',
          }),
        );
      expect(check.mock.calls[0]?.[0]).toEqual({
        frameToken: block.toolCallId + ':' + block.frameBlobId,
      });
      const initial = check.mock.calls.length;
      changed('mcp_other');
      await waitFor(() => expect(check.mock.calls.length).toBeGreaterThan(initial));
      expect(screen.getByTitle(block.resourceUri)).toBe(iframe);
      available = false;
      changed(block.serverId);
      expect(await screen.findByText('This interactive app is unavailable.')).toBeVisible();
      expect(screen.queryByTitle(block.resourceUri)).toBeNull();
      expect(register).toHaveBeenCalledTimes(target === 'desktop' ? 1 : 0);
    } finally {
      setDataLayerForTests(undefined);
      h.layer.dispose();
      h.core.dispose();
    }
  },
);
