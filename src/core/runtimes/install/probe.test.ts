import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { copilotPeer } from '../../../../test/fixtures/m6-copilot-peer';
import { acpProbe, codexProbe } from './probe';
import { isolatedEnv } from './local';

it('L05 AC 14 Codex listing preserves the exact offered efforts and account', () => {
  expect(
    codexProbe([
      { userAgent: 'codex' },
      { account: { type: 'chatgpt', email: 'a@example.test' } },
      {
        data: [
          {
            id: 'gpt',
            supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
            defaultReasoningEffort: 'high',
          },
        ],
      },
    ]),
  ).toEqual({
    signedIn: true,
    account: 'a@example.test',
    models: 1,
    listing: [{ slug: 'gpt', efforts: ['low', 'high'], defaultEffort: 'high' }],
  });
});
it('L05 AC 14 Codex keeps its level above max and leaves out what is no level of thinking', () => {
  const offered = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent', 'later'];
  const entry = (id: string, defaultReasoningEffort: string) => ({
    id,
    supportedReasoningEfforts: offered.map((reasoningEffort) => ({ reasoningEffort })),
    defaultReasoningEffort,
  });
  const { listing } = codexProbe([
    { userAgent: 'codex' },
    { account: { type: 'chatgpt' } },
    { data: [entry('a', 'ultra'), entry('b', 'persistent')] },
  ]);
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  expect(listing).toEqual([
    { slug: 'a', efforts, defaultEffort: 'ultra' },
    { slug: 'b', efforts, defaultEffort: null },
  ]);
});
it('L05 AC 12 refuses Google personal OAuth at the protocol boundary', () => {
  const init = { protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }] };
  expect(() => acpProbe([init, { sessionId: 'a' }], false)).toThrow(
    expect.objectContaining({ code: 'runtime.blocked_by_policy' }),
  );
  expect(acpProbe([init], true).signedIn).toBe(false);
});
it('L05 AC 35 ACP home and Windows profile variables all point at the credential directory', () => {
  const machine = { platform: 'win32', env: { HOME: 'old', APPDATA: 'old' } };
  const env = isolatedEnv(machine, 'acp', 'private');
  for (const name of [
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_CACHE_HOME',
    'XDG_STATE_HOME',
  ])
    expect(env[name]).toBe('private');
});

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { probeSpawner } from './fixture';
import { tempDir } from '../../kernel/testing';
import { ProbeProcesses } from './process';
import { probe, quota } from './probe';
function processFixture(uuid: () => string = randomUUID) {
  const dir = tempDir();
  const t = migratedTestDb();
  const p = new ProbeProcesses(t.clock, probeSpawner(t), uuid);
  const script = join(dir.path, 'peer.cjs');
  onTestFinished(() => {
    p.close();
    t.close();
    dir.cleanup();
  });
  return {
    p,
    script,
    cmd: {
      argv: [process.execPath, script] as [string, string],
      cwd: dir.path,
      env: { HOME: dir.path },
    },
  };
}
it('L05 AC 5: a failing auth status overrides identical positive output on every platform', async () => {
  const { p, cmd, script } = processFixture();
  writeFileSync(
    script,
    `
if (process.argv.slice(3).join(' ') !== 'auth status') process.exit(9);
console.log(JSON.stringify({loggedIn:true,email:'test@example.invalid'}));
process.exitCode = Number(process.argv[2]);
`,
  );
  const check = (code: number) =>
    probe(p, 'claude-cli', {
      ...cmd,
      argv: [...cmd.argv, String(code)],
    });
  expect(await check(0)).toMatchObject({ signedIn: true, account: 'test@example.invalid' });
  expect(await check(1)).toEqual({ signedIn: false, models: 0, listing: [] });
});

it('L05 AC 14 reads Codex account and model metadata from a short-lived child with no inference', async () => {
  const { p, cmd, script } = processFixture();
  writeFileSync(
    script,
    `
 const lines=require('node:readline').createInterface({input:process.stdin});
 lines.on('line',line=>{
 const {method,id}=JSON.parse(line);
 if(method==='initialized')return;
 const results={'account/rateLimits/read':{rateLimits:{primary:{usedPercent:70,resetsAt:1000}}},'initialize':{userAgent:'codex'},'account/read':{account:{type:'chatgpt',planType:'pro'}},'model/list':{data:[{id:'m',supportedReasoningEfforts:[{reasoningEffort:'medium'}]}]}};
 if(!Object.hasOwn(results,method))process.exit(2);
 console.log(JSON.stringify({id,result:results[method]}));
 });
 `,
  );
  expect(await quota(p, cmd)).toEqual([
    { key: 'primary', used: 70, resetsAt: '1970-01-01T00:16:40.000Z' },
  ]);
  expect(await probe(p, 'codex', cmd)).toMatchObject({
    signedIn: true,
    plan: 'pro',
    models: 1,
    listing: [{ slug: 'm', efforts: ['medium'] }],
  });
});
it('L05 AC 12 ACP authentication required is signed out without calling authenticate', async () => {
  const { p, cmd, script } = processFixture();
  writeFileSync(
    script,
    `
 const lines=require('node:readline').createInterface({input:process.stdin});
 lines.on('line',line=>{
 const {method,id}=JSON.parse(line);
 if(method==='initialize')console.log(JSON.stringify({id,result:{protocolVersion:1,authMethods:[{id:'vendor'}]}}));
 else if(method==='session/new')console.log(JSON.stringify({id,error:{code:-32000}}));
 else process.exit(2);
 });
 `,
  );
  expect((await probe(p, 'acp', cmd)).signedIn).toBe(false);
});
it('L05 AC 4 caps probe output and never returns the raw diagnostic', async () => {
  const { p, cmd, script } = processFixture();
  writeFileSync(script, "process.stdout.write('a'.repeat(65537))");
  await expect(p.run(cmd)).rejects.toMatchObject({ code: 'runtime.protocol_error' });
});
it('L05 AC 6 probes Copilot with the SDK over supervised, authenticated loopback without creating a session', async () => {
  let requests = 0;
  const { cmd, p, script } = processFixture(() => `attempt-${++requests}`);
  for (const count of [1, 2]) {
    const guard = `if (process.env.COPILOT_CONNECTION_TOKEN !== 'attempt-${count}') process.exit(2);`;
    writeFileSync(script, guard + '\n' + copilotPeer('probe'));
    expect(await probe(p, 'copilot', cmd)).toMatchObject({
      signedIn: true,
      models: 1,
      account: 'test',
      listing: [{ slug: 'model', efforts: ['medium', 'high'], defaultEffort: 'medium' }],
    });
    expect(requests).toBe(count);
  }
});

it('L05 AC 6 never launches Copilot when loopback credential generation fails', async () => {
  const { cmd, p, script } = processFixture(() => {
    throw new Error('source unavailable');
  });
  let launched = false;
  const run = p.run.bind(p);
  p.run = (...args) => {
    launched = true;
    return run(...args);
  };
  writeFileSync(script, 'process.exit(1)');
  await expect(probe(p, 'copilot', cmd)).rejects.toMatchObject({ code: 'runtime.protocol_error' });
  expect(launched).toBe(false);
});

it.each([true, false])(
  'L05 AC 16 ACP resume follows the advertised loadSession value %s',
  (loadSession) => {
    const init = { protocolVersion: 1, agentCapabilities: { loadSession } };
    expect(acpProbe([init, { sessionId: 's' }], false)).toMatchObject({ resume: loadSession });
    expect(acpProbe([init], false)).not.toHaveProperty('resume', true);
  },
);

it.each([true, false])(
  'L05 §5.6 ACP preserves the selected effort and recognized choices (grouped %s)',
  (grouped) => {
    const option = (category: string, currentValue: string, values: string[]) => {
      const options = values.map((value) => ({ value, name: value }));
      return {
        category,
        currentValue,
        type: 'select',
        options: grouped ? [{ group: 'main', name: 'Main', options }] : options,
      };
    };
    const session = {
      sessionId: 's',
      configOptions: [
        option('model', 'first', ['first', 'selected']),
        option('thought_level', 'high', ['low', 'vendor', 'high']),
      ],
    };
    const probe = acpProbe([{ protocolVersion: 1 }, session], false);
    expect(probe.listing).toEqual(
      ['first', 'selected'].map((slug) => ({
        slug,
        efforts: ['low', 'high'],
        defaultEffort: 'high',
      })),
    );
    expect(probe).not.toHaveProperty('resume', true);
  },
);

it('L05 §5.6 older ACP model lists retain the advertised reasoning choices', () => {
  const models = { availableModels: [{ modelId: 'legacy' }] };
  const configOptions = [
    {
      category: 'thought_level',
      currentValue: 'high',
      options: [{ value: 'low' }, { value: 'high' }],
    },
  ];
  const init = { protocolVersion: 1 };
  expect(acpProbe([init, { sessionId: 's', models, configOptions }], false).listing).toEqual([
    { slug: 'legacy', efforts: ['low', 'high'], defaultEffort: 'high' },
  ]);
});

it.each([
  { configOptions: null },
  { configOptions: [{ id: 'display', name: 'Display', type: 'boolean', currentValue: false }] },
])(
  'L05 §5.6 model discovery accepts nullable options and ignores unrelated ACP switches (%#)',
  ({ configOptions }) => {
    const models = { availableModels: [{ modelId: 'legacy' }] };
    const session = { sessionId: 's', models, configOptions };
    expect(acpProbe([{ protocolVersion: 1 }, session], false).listing).toMatchObject([
      { slug: 'legacy', efforts: [], defaultEffort: null },
    ]);
  },
);
