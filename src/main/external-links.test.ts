import { describe, expect, it, vi } from 'vitest';
import { openWindowLink } from './external-links';

describe('window-open handler (L01 §7, L03 §5.12)', () => {
  it('opens only what the link allow-list accepts, and never a new window', () => {
    const open = vi.fn<(url: string) => void>();
    for (const url of [
      'https://example.com/',
      'http://example.com/',
      'mailto:a@b.c',
      'http://127.0.0.1:5173/',
    ]) {
      expect(openWindowLink(url, open)).toEqual({ action: 'deny' });
    }
    for (const url of [
      'https://accounts.google.com@evil.example/',
      'file:///tmp/x',
      'javascript:alert(1)',
      'smb://h/s',
    ]) {
      expect(openWindowLink(url, open)).toEqual({ action: 'deny' });
    }
    expect(open.mock.calls.map(([url]) => url)).toEqual([
      'https://example.com/',
      'http://example.com/',
      'mailto:a@b.c',
      'http://127.0.0.1:5173/',
    ]);
  });
});
