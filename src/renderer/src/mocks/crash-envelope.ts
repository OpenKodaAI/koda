/** What a report looks like (L29 §5.9.2), as the builder of the Core writes it. */
const event = {
  event_id: '019be0c5f5b07f0a8f6e5d4c3b2a1908',
  timestamp: 1_767_139_200,
  platform: 'node',
  level: 'fatal',
  release: 'koda@0.1.0',
  environment: 'dev-dev',
  user: null,
  contexts: {
    os: { name: 'linux', version: '6' },
    device: { arch: 'x64' },
    runtime: { name: 'node', version: '24.12.0' },
    koda: { process: 'core', uptime: '10m-1h', electron: '43.0.0' },
  },
  tags: { contractVersion: '0.12', schemaVersion: 'unknown', safeMode: 'false', process: 'core' },
  exception: {
    values: [
      {
        type: 'KodaError',
        value: 'core.internal',
        mechanism: { type: 'koda', handled: false },
        stacktrace: {
          frames: [
            {
              function: 'startCore',
              filename: 'out/core/index.js',
              lineno: 210,
              colno: 7,
              in_app: true,
            },
          ],
        },
      },
    ],
  },
};
const item = JSON.stringify(event);
const head = { type: 'event', content_type: 'application/json', length: item.length };

export const MOCK_CRASH_ENVELOPE = `${JSON.stringify({ event_id: event.event_id })}\n${JSON.stringify(head)}\n${item}\n`;
