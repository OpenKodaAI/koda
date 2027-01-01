// @vitest-environment jsdom
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { ARTIFACT_CSP, FRAME_BOOTSTRAP, frameCsp } from '@koda/contracts/security/frame-csp';

describe('L03 §5.10 opaque frame documents', () => {
  it('allows only distinct HTTPS origins and never enables connections in artifacts', () => {
    const blocked = [
      'http://a.test',
      'https://u@a.test',
      'https://*.test',
      'https://a.test/?',
      'https://a.test#',
      'https://a.test/path/..',
      'https://127.1',
      'https://[::1]',
      'https://a.test;script-src',
      'https://a.test\n',
      'https://a.test:bad',
      'https://a.test/; script-src *',
      'https://a.test/%00',
    ];
    expect(frameCsp(blocked)).toBe(frameCsp([]));
    for (const policy of [frameCsp([]), ARTIFACT_CSP]) {
      expect(policy).toContain("connect-src 'none'");
      expect(policy).toContain("base-uri 'none'");
    }
    expect(
      frameCsp([...blocked, 'https://A.test/', 'https://a.test:443', 'https://b.test:456']),
    ).toBe(
      frameCsp([]).replace("connect-src 'none'", 'connect-src https://a.test https://b.test:456'),
    );
    expect(ARTIFACT_CSP).toContain("frame-src 'none'");
  });

  it('removes RTC globals, existing links, inserted subtrees and rel changes', async () => {
    const frame = document.implementation.createHTMLDocument();
    const realm = {
      document: frame,
      MutationObserver,
      RTCPeerConnection: 1,
      webkitRTCPeerConnection: 2,
      RTCDataChannel: 3,
      RTCSessionDescription: 4,
    };
    frame.head.innerHTML = '<link rel="preconnect"><link rel="stylesheet">';
    runInNewContext(FRAME_BOOTSTRAP, realm);
    expect(Object.keys(realm)).toEqual(['document', 'MutationObserver']);
    expect(frame.querySelector('link')?.rel).toBe('stylesheet');
    const node = frame.createElement('div');
    node.innerHTML = '<link rel="PREFETCH"><link rel="alternate dns-prefetch">';
    frame.body.append(node);
    const changed = frame.createElement('link');
    frame.head.append(changed);
    await Promise.resolve();
    changed.rel = 'prerender';
    await Promise.resolve();
    expect(frame.querySelectorAll('link')).toHaveLength(1);
    expect(frame.querySelector('link')?.rel).toBe('stylesheet');
  });
});

it('L15 AC 17: captures the native sender and ignores synthetic frame input', () => {
  const sent: unknown[] = [];
  type Input = { isTrusted: boolean; key?: string; repeat?: boolean; detail?: number };
  const listeners = new Map<string, (event: Input) => void>();
  const pending: (() => void)[] = [];
  const native = Object.defineProperties(
    {},
    Object.fromEntries(
      ['key', 'detail', 'repeat'].map((k) => [
        k,
        {
          get(this: Record<string, unknown>) {
            return this[k];
          },
        },
      ]),
    ),
  );
  const parent = { postMessage: (data: unknown) => void sent.push(data) };
  const realm = {
    document: document.implementation.createHTMLDocument(),
    MutationObserver,
    crypto,
    parent,
    UIEvent: { prototype: native },
    KeyboardEvent: { prototype: native },
    setTimeout: (run: () => void) => pending.push(run),
    addEventListener: (name: string, callback: (event: Input) => void) =>
      listeners.set(name, callback),
  };
  runInNewContext(FRAME_BOOTSTRAP, realm);
  expect(sent).toEqual([{ kodaGesture: expect.stringMatching(/^[a-f0-9]{32}$/) }]);
  parent.postMessage = () => {};
  listeners.get('click')?.({ isTrusted: false });
  expect(sent).toHaveLength(1);
  for (const name of ['click', 'keydown']) {
    listeners.get(name)?.({ isTrusted: true });
    expect(sent.at(-1)).toEqual({ ...Object(sent[0]), at: expect.any(Number) });
  }
  expect(sent).toHaveLength(3);
  const enter = { isTrusted: true, key: 'Enter' };
  listeners.get('keydown')?.(enter);
  listeners.get('click')?.({ isTrusted: true, detail: 0 });
  listeners.get('keydown')?.({ ...enter, repeat: true });
  expect(sent).toHaveLength(4);
  listeners.get('click')?.({ isTrusted: true, detail: 1 });
  expect(sent).toHaveLength(5);
  listeners.get('keyup')?.(enter);
  pending.forEach((run) => run());
  listeners.get('click')?.({ isTrusted: true, detail: 0 });
  expect(sent).toHaveLength(6);
});
