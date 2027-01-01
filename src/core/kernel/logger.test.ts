import { describe, expect, it } from 'vitest';
import { FakeClock } from './clock';
import { createLogger, memorySink } from './logger';

describe('logger', () => {
  it('writes structured records at or above the level, with child bindings', () => {
    const sink = memorySink();
    const log = createLogger({ clock: new FakeClock(0), sinks: [sink], level: 'info' });
    log.debug('hidden');
    log.child({ module: 'db' }).info('opened', { ms: 3 });
    expect(sink.records).toEqual([
      { module: 'db', ms: 3, at: '1970-01-01T00:00:00.000Z', level: 'info', msg: 'opened' },
    ]);
  });

  it('redacts secret-looking keys and token formats before any sink sees them', () => {
    const sink = memorySink();
    const log = createLogger({ clock: new FakeClock(0), sinks: [sink] });
    log.warn('used sk-abcdefghijklmnop', {
      apiKey: 'sk-live-123',
      nested: { password: 'hunter2', note: 'token ghp_aaaaaaaaaaaaaaaaaaaaaaaaa here' },
    });
    const text = JSON.stringify(sink.records);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('sk-live-123');
    expect(text).not.toContain('sk-abcdefghijklmnop');
    expect(text).not.toContain('ghp_aaaa');
    expect(sink.records[0]?.['nested']).toEqual({
      password: '[redacted]',
      note: 'token [redacted] here',
    });
  });

  it('accepts a custom redaction hook', () => {
    const sink = memorySink();
    const log = createLogger({
      clock: new FakeClock(0),
      sinks: [sink],
      redact: (r) => ({ ...r, msg: 'x' }),
    });
    log.error('secret text');
    expect(sink.records[0]?.msg).toBe('x');
  });

  it('serialises errors', () => {
    const sink = memorySink();
    createLogger({ clock: new FakeClock(0), sinks: [sink] }).error('failed', {
      error: new Error('boom'),
    });
    expect(sink.records[0]?.['error']).toMatchObject({ name: 'Error', message: 'boom' });
  });

  it('never throws into its caller: a throwing sink drops that line only and the drop is counted', () => {
    const sink = memorySink();
    const full = () => {
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    };
    const log = createLogger({ clock: new FakeClock(0), sinks: [full, sink] });
    expect(() => log.error('boot failed')).not.toThrow();
    expect(() => log.child({ module: 'db' }).warn('still here')).not.toThrow();
    expect(sink.records.map((r) => r.msg)).toEqual(['boot failed', 'still here']);
    expect(log.dropped()).toBe(2);
  });

  it('drops (and counts) a record its redaction hook cannot handle', () => {
    const sink = memorySink();
    const log = createLogger({
      clock: new FakeClock(0),
      sinks: [sink],
      redact: () => {
        throw new Error('bad record');
      },
    });
    expect(() => log.info('x')).not.toThrow();
    expect(sink.records).toEqual([]);
    expect(log.dropped()).toBe(1);
  });

  it('replaces objects nested deeper than the redaction walk with [truncated]', () => {
    const sink = memorySink();
    const log = createLogger({ clock: new FakeClock(0), sinks: [sink] });
    log.info('deep', { a: { b: { c: { d: { e: { f: { apiToken: 'hunter2-deep' } } } } } } });
    const text = JSON.stringify(sink.records);
    expect(text).not.toContain('hunter2-deep');
    expect(text).toContain('[truncated]');
  });
});
