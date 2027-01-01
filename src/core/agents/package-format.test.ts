import { expect, it } from 'vitest';
import { renderSkill, sanitizeImportFile } from '../skills';
import { decodePackage, encodePackage, MAX_MANIFEST, parsePackage } from './package-format';
import { PROVIDER, validForm } from './testing';

function portableSource() {
  const form = validForm();
  return {
    kodaAgent: 1,
    exportedAt: '2026-01-01T00:00:00Z',
    agent: {
      identity: { name: form.name, role: form.role, description: form.description },
      mascot: form.mascot,
      brain: { modelId: PROVIDER + ':platform/model:small', effort: 'high' },
      instructions: form.instructions,
      routines: [
        {
          name: 'Every morning',
          instruction: 'Summarize the daily agenda',
          trigger: { kind: 'schedule', cron: '5 10 * * *', tz: 'UTC' },
        },
      ],
    },
  };
}

it('filters local settings, grants held by an account and nonportable knowledge locations at both package boundaries', () => {
  const source = portableSource();
  const path = '/private/hidden',
    identifier = 'foreign-account';
  const input = {
    ...source,
    agent: {
      ...source.agent,
      outputDir: path,
      budget: 123456,
      credentialId: identifier,
      brain: { ...source.agent.brain, providerId: identifier, credentialId: identifier },
      permissions: {
        mode: 'full-access',
        externalMemory: 'pinned-and-recall',
        externalKnowledge: true,
        externalRuntimeAcks: [{ runtime: 'special', targetKey: 'local', rows: [] }],
      },
      tools: [
        { integrationId: 'git', requiresApproval: false, access: 'write', accountId: identifier },
      ],
      knowledge: [
        { kind: 'file', origin: 'upload', name: 'a', location: path, uploadId: identifier },
        {
          kind: 'folder',
          origin: 'local-folder',
          name: 'folder',
          location: path,
          grant: identifier,
        },
        { kind: 'repo', origin: 'git', name: 'repository', location: path },
        {
          kind: 'repo',
          origin: 'git',
          name: 'remote',
          location: 'https://example.test/org/repo.git',
        },
        { kind: 'link', origin: 'url', name: 'link', location: 'https://example.test/docs' },
        {
          kind: 'folder',
          origin: 'connector',
          name: 'pages',
          location: 'https://example.test/' + identifier,
          accountId: identifier,
        },
      ],
      routines: [
        {
          name: 'External changes',
          instruction: 'Display updates',
          trigger: {
            kind: 'event',
            source: 'git',
            event: 'push',
            payloadIsRequest: true,
            accountId: identifier,
          },
        },
      ],
    },
  };
  const encoded = encodePackage(input);
  for (const value of [path, identifier, PROVIDER, '123456', 'payloadIsRequest', 'special'])
    expect(encoded.toString()).not.toContain(value);
  const {
    envelope: { agent },
  } = decodePackage(encoded, (s) => s);
  expect(agent.brain.modelId).toBe('platform/model:small');
  expect(agent.knowledge.map((v) => v.location)).toEqual([
    undefined,
    undefined,
    undefined,
    'https://example.test/org/repo.git',
    'https://example.test/docs',
    'https://example.test',
  ]);
  expect(agent.permissions).toMatchObject({
    mode: 'full-access',
    externalMemory: 'pinned-and-recall',
    externalKnowledge: true,
    externalRuntimeAcks: [],
  });
  expect(agent.routines[0]?.trigger).toEqual({ kind: 'event', source: 'git', event: 'push' });
  expect(agent.tools).toEqual([{ integrationId: 'git', access: 'write', requiresApproval: false }]);
});

it('uses the skill renderer for archive definitions and sanitizes the bytes before they can be staged', () => {
  const mock = 'SYNTHETIC_ONLY',
    redact = (text: string) => text.replaceAll(mock, '[redacted]');
  const bytes = renderSkill({
    name: 'agenda',
    title: 'Today',
    description: 'Show agenda',
    instructions: 'Only ' + mock,
    tools: [],
    extra: {},
  });
  const safe = sanitizeImportFile({ redact }, { name: 'SKILL.md', mode: 0o100644, bytes });
  expect(safe.bytes.toString()).toContain('name: agenda');
  expect(safe.bytes.toString()).toContain('Only [redacted]');
  const source = JSON.stringify(portableSource()).replace('You write', '\\u0053YNTHETIC_ONLY');
  const doc = decodePackage(Buffer.from(source), redact);
  expect(doc.redacted).toBe(true);
  expect(doc.envelope.agent.instructions).toContain('[redacted]');
  expect(() =>
    sanitizeImportFile({ redact }, { name: 'x', mode: 0, bytes: Buffer.from('\0' + mock) }),
  ).toThrow(expect.objectContaining({ code: 'import.invalid' }));
});

it('fails closed on unsupported versions, invalid UTF-8, malformed data and excess source bytes', () => {
  expect(() => parsePackage({ ...portableSource(), kodaAgent: 2 })).toThrow(
    expect.objectContaining({ code: 'import.version_unsupported' }),
  );
  for (const bytes of [Buffer.of(255), Buffer.from('{}'), Buffer.from('{')])
    expect(() => decodePackage(bytes, (s) => s)).toThrow(
      expect.objectContaining({ code: 'import.invalid' }),
    );
  expect(() => decodePackage(Buffer.alloc(MAX_MANIFEST + 1), (s) => s)).toThrow(
    expect.objectContaining({ code: 'import.too_large' }),
  );
});
