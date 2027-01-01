# Spike S2 — Electron IPC (oRPC over MessagePort), AI SDK 7, node-pty, safeStorage, `app://`

Date: 2026-12-10. All results below come from minimal apps that were built and run on this box (Linux x64, headless via `xvfb-run -a electron --no-sandbox .`). Scratch code lives in `/tmp/claude-0/s/161458780641/scratchpad/spike-electron` (throwaway). Nothing in the repo was changed except this file.

## Versions under test

| Package                                               | Version                                                                                |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| electron                                              | 45.7.0 (Chrome 156.0.8078.129, embedded Node **24.23.0**, `modules` ABI 150, N-API 10) |
| Host Node                                             | 22.23.5 (`modules` 127)                                                                |
| @orpc/server, @orpc/client, @orpc/contract            | 1.17.3                                                                                 |
| zod                                                   | 4.6.7                                                                                  |
| ai                                                    | 7.1.4 (`latest`)                                                                       |
| @ai-sdk/provider / provider-utils / openai-compatible | 4.0.40 / 5.0.91 / 3.0.104                                                              |
| node-pty                                              | 1.1.0                                                                                  |
| @lydell/node-pty                                      | 1.2.0-beta.18                                                                          |
| ws                                                    | 8.23.2                                                                                 |
| esbuild (renderer bundle)                             | latest                                                                                 |
| @electron/rebuild                                     | 4.2.1                                                                                  |

Note: `/home/user/koda/node_modules/electron` is 45.7.0 but its binary (`dist/`) was never downloaded, so the spike used its own copy.

## Summary of verdicts

|     | Question                                                     | Verdict                                                                                                                                                                                                                                                                                      |
| --- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A   | oRPC over MessagePort main↔utilityProcess↔sandboxed renderer | **Yes.** All 4 scenarios work with stock `@orpc/*/message-port` adapters, no hand-rolled RPC needed. Two gotchas: calls on a dead port hang forever, so use a `DynamicLink` that swaps ports; and the error thrown on client abort is odd. The same router serves over `ws` from plain Node. |
| B   | AI SDK 7 in utilityProcess + Node 22                         | **Yes.** ESM imports and runs in both. Use `MockLanguageModelV4` from `ai/test`. v7 renamed several things (`instructions`, `result.stream`, `isStepCount`, `usage` now means the total).                                                                                                    |
| C   | node-pty in utilityProcess + Node 22                         | **Yes, no rebuild needed.** Both `node-pty@1.1.0` (built from source at install) and `@lydell/node-pty` (prebuilt) are N-API, so one binary loads in Node 22 and in Electron 45. `electron-rebuild` also works but isn't needed.                                                             |
| D   | safeStorage on this Linux box                                | Backend `basic_text`, meaning no real keyring (no D-Bus). Async API exists: `encryptStringAsync`, `decryptStringAsync`, `isAsyncEncryptionAvailable`. Sync API is deprecated.                                                                                                                |
| E   | `app://` + strict CSP + sandbox + transferred port           | **Yes.** Works. Send the CSP as a response header from `protocol.handle`, not a `<meta>` tag.                                                                                                                                                                                                |

---

## A. Typed RPC: oRPC over MessagePort

### Verdict

oRPC 1.17.3 works over Electron's `MessagePortMain` in the utilityProcess and over the web `MessagePort` in the sandboxed renderer with no changes. The adapter detects the port type: it uses `port.on('message', e => e.data)` for `MessagePortMain` and `addEventListener` for web ports, and it listens for `close` on both. Every requirement was met:

1. Request/response with Zod 4 validation: works. Bad input is rejected with `BAD_REQUEST 400`.
2. A server-streaming procedure (`eventIterator` + async generator) delivered 1,000 events in order. Cancelling with `break` or with `AbortSignal` reaches the server: the generator's `finally` runs with `signal.aborted=true`.
3. After a renderer reload, main handed over a new port and the stream resumed from the cursor (kept in `sessionStorage`) with no gaps. The server also cancels the orphaned stream when the old renderer goes away.
4. After the core was killed, main restarted it and handed new ports to both sides. In-flight calls on the old port are rejected with `AbortError`. The renderer's web `MessagePort` **does fire `close`** when the utilityProcess dies.

No hand-rolled RPC was needed, so none was built.

### Evidence (real output, `run-A-final.log`)

```
[renderer] origin=app://koda crossOriginIsolated=false node? undefined
[renderer] got port gen=1 (MessagePort) coreRestart=false
[core 8748] up, node 24.23.0, type=utility
[core 8748] accepted port #1 (MessagePortMain ctor=MessagePortMain)
[A1] ping -> {"n":1,"pid":8748}
[A1] invalid input rejected: BAD_REQUEST 400 Input validation failed
[A-perf] ping RTT sequential n=2000 p50=0.200ms p95=0.700ms p99=1.500ms max=4.000ms
[A-perf] 5000 concurrent pings: 17806 req/s
[A2] streamed 1000 events in order=true in 23.4ms
[A-perf] stream 50000 events: 56721 events/s
[core 8748] ticks cancelled (signal.aborted=true)          <- client `break` after 100
[core 8748] ticks cancelled (signal.aborted=true)          <- client AbortController.abort() after 50
[A2] abort threw: Error [AsyncIdQueue] Cannot access queue[5k6] because it is not open or aborted.
[A2] after break@100 + abort@50 server stats -> {"started":4,"completed":2,"cancelled":2,"pid":8748}
[A3] cursor saved=400; reloading
[core 8748] ticks cancelled (signal.aborted=true)          <- orphaned stream cleaned up on reload
[core 8748] accepted port #2 (MessagePortMain ctor=MessagePortMain)
[renderer] got port gen=2 (MessagePort) coreRestart=false
[A3] after reload: resumed from cursor=400, got 600 events through seq 999, contiguous=true
[main] killing core pid=8748
[A4] in-flight stream after core kill: rejected AbortError: [AsyncIdQueue] Queue[3] was closed or aborted while waiting for pulling. after 83 events
[renderer] port#2 close event
[main] core exited code=0
[A4] STABLE client call @205ms -> {"n":205,"pid":8825} after 145ms     <- DynamicLink waits for new port
[A4] STABLE client call @250ms -> {"n":250,"pid":8825} after 101ms
[renderer] got port gen=3 (MessagePort) coreRestart=true
[core 8825] up, node 24.23.0, type=utility
[A4] new core ping -> {"n":7,"pid":8825}
[A4] resumed stream on restarted core from cursor=83: 100 events
[A4] call on OLD (closed) port: still pending after 1s (hangs)
```

Throughput is consistent across 3 runs. Ping RTT p50 is about 0.2 ms and p99 about 1.0–1.5 ms. 16.5k–17.8k req/s with 5,000 concurrent pings. 49k–57k stream events/s (32-byte payload, Zod-validated on the server, full renderer→utility path). Core restart through a new port takes about 100–150 ms.

WebSocket from plain Node 22 (`run-ws.log`), with the same `router` object and `@orpc/server/ws` + `@orpc/client/websocket`:

```
--- client: globalThis.WebSocket (Node 22 undici)
ping -> { n: 5, pid: 3372 }
invalid -> BAD_REQUEST
stream 1000 in order=true n=1000
[core 3372] ticks cancelled (signal.aborted=true)
ping p50=0.175ms p99=1.069ms
stream 50000: 72158 events/s
--- client: ws package
ping p50=0.139ms p99=0.585ms
stream 50000: 71871 events/s
```

Type inference checked with `tsc` 7.0.2 strict: `ContractRouterClient<typeof contract>` infers inputs and outputs, and `// @ts-expect-error` on a wrong input passes, so the bad input is flagged.

### Code that worked

`contract.ts` (shared, Zod 4):

```js
import { oc, eventIterator } from '@orpc/contract';
import * as z from 'zod';
export const Tick = z.object({ seq: z.number().int(), at: z.number(), payload: z.string() });
export const contract = {
  ping: oc
    .input(z.object({ n: z.number().int() }))
    .output(z.object({ n: z.number().int(), pid: z.number() })),
  ticks: oc
    .input(
      z.object({
        from: z.number().int().min(0),
        to: z.number().int().min(0),
        delayMs: z.number().min(0).default(0),
      }),
    )
    .output(eventIterator(Tick)),
};
```

`router.ts` (core):

```js
import { implement } from '@orpc/server';
const os = implement(contract);
export const router = os.router({
  ping: os.ping.handler(({ input }) => ({ n: input.n, pid: process.pid })),
  ticks: os.ticks.handler(async function* ({ input, signal }) {
    try {
      for (let seq = input.from; seq < input.to; seq++)
        yield { seq, at: Date.now(), payload: '...' };
    } finally {
      /* runs on client break/abort/port close; signal.aborted === true */
    }
  }),
});
```

`core.mjs` (utilityProcess entry, ESM works):

```js
import { RPCHandler } from '@orpc/server/message-port';
const handler = new RPCHandler(router);
process.parentPort.on('message', (e) => {
  if (e.data?.type !== 'port') return;
  const port = e.ports[0]; // MessagePortMain
  handler.upgrade(port, { context: {} });
  port.start(); // required for MessagePortMain
});
```

`main.mjs`:

```js
let core;
function startCore() {
  core = utilityProcess.fork(path.join(__dirname, 'core.mjs'), [], {
    serviceName: 'koda-core',
    stdio: 'inherit',
  });
  core.on('exit', () => {
    if (wantRestart) {
      startCore();
      handPort(true);
    }
  });
}
function handPort(restart = false) {
  const { port1, port2 } = new MessageChannelMain();
  core.postMessage({ type: 'port' }, [port1]);
  win.webContents.postMessage('koda:port', { gen: ++gen, restart }, [port2]);
}
ipcMain.on('koda:port-request', () => handPort()); // renderer asks on every (re)load
```

`preload.cjs` (sandboxed preloads must be CommonJS):

```js
const { ipcRenderer, contextBridge } = require('electron');
ipcRenderer.on('koda:port', (e, meta) =>
  window.postMessage({ type: 'koda:port', meta }, '*', e.ports),
);
contextBridge.exposeInMainWorld('kodaHost', {
  requestPort: () => ipcRenderer.send('koda:port-request'),
});
```

Renderer: a stable client that survives port swaps (bundled with esbuild to about 30 KB minified: the oRPC client only, with no Zod in the renderer bundle; validation happens in the core):

```js
import { createORPCClient, DynamicLink } from '@orpc/client';
import { RPCLink } from '@orpc/client/message-port';
let currentLink = null,
  linkReady,
  resolveLinkReady;
const resetLinkReady = () => {
  linkReady = new Promise((r) => (resolveLinkReady = r));
};
resetLinkReady();
export const rpc /*: ContractRouterClient<typeof contract> */ = createORPCClient(
  new DynamicLink(async () => currentLink ?? (await linkReady)),
);
window.addEventListener('message', (e) => {
  if (e.source !== window || e.data?.type !== 'koda:port') return;
  const port = e.ports[0];
  const link = new RPCLink({ port });
  port.addEventListener('close', () => {
    if (currentLink === link) {
      currentLink = null;
      resetLinkReady();
    }
  });
  port.start();
  currentLink = link;
  resolveLinkReady(link);
});
window.kodaHost.requestPort();
// streaming + cancel + cursor resume
for await (const ev of await rpc.ticks({ from: cursor, to: 1000 }, { signal })) {
  cursor = ev.seq + 1;
}
```

WebSocket (plain Node):

```js
import { RPCHandler } from '@orpc/server/ws'; // server
const handler = new RPCHandler(router);
new WebSocketServer({ port }).on('connection', (ws) => handler.upgrade(ws, { context: {} }));
import { RPCLink } from '@orpc/client/websocket'; // client: global WebSocket or `ws`
const client = createORPCClient(new RPCLink({ websocket: new WebSocket(url) }));
```

### Gotchas

- **Calls on a closed port hang forever.** Calls made on a client whose port has already closed never settle. Calls in flight when it closes are rejected. Always route through a `DynamicLink` (above) that drops the link on `close` and waits for the next port. A call issued in the few ms between the core dying and the renderer's `close` event can still reject with `[AsyncIdQueue] ... closed or aborted`. Retry idempotent calls on that error.
- **Odd error on client abort.** Aborting a stream with `AbortSignal` makes the client loop throw a plain `Error` (`[AsyncIdQueue] Cannot access queue[...] because it is not open or aborted`), not `AbortError`. Check `signal.aborted` rather than the error type. Cancelling with `break` / `iterator.return()` is silent.
- `MessagePortMain` needs `port.start()` after `handler.upgrade`.
- Ports cannot cross `contextBridge`. Use `window.postMessage(msg, '*', e.ports)` from the preload, and check `e.source === window` in the main world.
- Stream resume is application-level: the client keeps the cursor and calls again with `from`. oRPC has no built-in resume over MessagePort. `lastEventId` is an SSE/HTTP feature.
- `core.kill()` reported `exit code=0` here. Don't rely on the exit code to detect a crash versus an intentional kill. Track intent in main.
- A utilityProcess **does not exit when its event loop drains** (observed repeatedly). Call `process.exit()` explicitly in one-shot utility scripts.

### Recommendations

- Adopt oRPC contract-first (`@orpc/contract` shared, `implement()` in core, `DynamicLink` + `RPCLink` in the renderer), with one MessageChannel per renderer generation. Main handles port brokering only and never sits on the data path.
- Make every streaming procedure take a `from`/cursor input, and have the generator's `finally` clean up.
- Serve the same router over `@orpc/server/ws` for the web/headless build.
- Fallback if oRPC stalls: a hand-rolled protocol over the same port (`[id, 'req'|'res'|'next'|'done'|'err'|'cancel', payload]` with Zod parse at both ends) is simple, but it wasn't needed and wasn't built.

---

## B. Vercel AI SDK 7

### Verdict

`ai@7.1.4` is ESM-only (`"type":"module"`). It imports and runs in plain Node 22.23.5 and in the Electron 45 utilityProcess (Node 24.23.0) with identical output. `@ai-sdk/openai-compatible@3.0.104` builds a `v4` spec model.

### Exact v7 API names (from `ai@7.1.4` typings and verified at runtime)

| Concept           | v7 name                                                                                                                                                             | Notes                                                                                                                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| System prompt     | `instructions`                                                                                                                                                      | `system` still accepted but `@deprecated Use instructions instead`. Mock saw `{"role":"system","content":"You are terse."}`.                                                                                                   |
| Full event stream | `result.stream`                                                                                                                                                     | `fullStream` is `@deprecated Use stream instead`. `textStream` unchanged.                                                                                                                                                      |
| Stop condition    | `stopWhen: isStepCount(n)`                                                                                                                                          | `stepCountIs` is still exported as an alias of `isStepCount`. Also `isLoopFinished()` and `hasToolCall(name)`. The default for `streamText`/`generateText` is `isStepCount(1)`; `ToolLoopAgent` defaults to `isStepCount(20)`. |
| Usage             | `await result.usage` = **total over all steps**                                                                                                                     | `totalUsage` is `@deprecated Use usage instead`. Per-step usage is in `steps[i].usage`.                                                                                                                                        |
| Tool approval     | `tool({ needsApproval: true \| fn })` or call-level `toolApproval: { toolName: 'approved'\|'denied'\|'user-approval'\|fn }`                                         | The stream emits `tool-approval-request` (`approvalId`, `toolCall`) and the loop stops. To resume, append `{role:'tool', content:[{type:'tool-approval-response', approvalId, approved:true}]}` and call again.                |
| Tool definition   | `tool({ description, inputSchema: z.object(...), execute })`                                                                                                        |                                                                                                                                                                                                                                |
| Mock model        | `MockLanguageModelV4` from `ai/test`                                                                                                                                | Also `MockLanguageModelV3`, `MockProviderV4`, `MockEmbeddingModelV4`, `convertArrayToReadableStream`, `simulateReadableStream`, `mockId`, `mockValues`.                                                                        |
| Abort             | `abortSignal` + `onAbort({steps})`                                                                                                                                  | The stream ends with an `abort` part.                                                                                                                                                                                          |
| Others seen       | `ToolLoopAgent` (alias `Experimental_Agent`), `experimental_createSteering`, `streamTextLowMemory`, `onStepEnd`/`onEnd` (with deprecated `onStepFinish`/`onFinish`) |                                                                                                                                                                                                                                |

### Evidence (utilityProcess; plain Node output is identical except for the label)

```
[B utilityProcess(node 24.23.0, electron 45.7.0)] stream part types: start,start-step,reasoning-start,reasoning-delta,reasoning-end,tool-input-start,tool-input-delta,tool-input-delta,tool-input-end,tool-call,tool-result,finish-step,start-step,text-start,text-delta,text-delta,text-end,finish-step,finish
[B ...] text: "It is sunny." steps: 2 finishReason: stop
[B ...] usage (last step): {"inputTokens":250,"inputTokenDetails":{"noCacheTokens":70,"cacheReadTokens":180,"cacheWriteTokens":0},"outputTokens":30,"outputTokenDetails":{"textTokens":25,"reasoningTokens":5},"totalTokens":280}
[B ...] totalUsage: {...identical...}
[B ...] mock saw prompts (step2 roles): system,user,assistant,tool | system: {"role":"system","content":"You are terse."}
[B ...] approval run1 parts: start,start-step,tool-call,tool-approval-request,finish-step,finish | executed= 0
[B ...] approval request part: {"type":"tool-approval-request","approvalId":"aitxt-NN6IS1DgrO1NFMUDeTHfF3AZ","toolCall":{"type":"tool-call","toolCallId":"c2","toolName":"rm","input":{"path":"/tmp/x"}}}
[B ...] approval run2 parts: start,tool-result,start-step,text-start,text-delta,text-end,finish-step,finish | executed= 1 | text= "Deleted."
[B ...] openai-compatible model spec: v4 local.chat m
[B ...] onAbort fired, steps= 0
[B ...] abort run part types: start,start-step,text-start,text-delta,abort
```

The label "usage (last step)" in the script is misleading: in v7 `usage` is the sum over steps (100+150 input, 80+100 cache read).

Usage shape (`LanguageModelUsage`, SDK side):
`{ inputTokens, inputTokenDetails: { noCacheTokens, cacheReadTokens, cacheWriteTokens }, outputTokens, outputTokenDetails: { textTokens, reasoningTokens }, totalTokens }`.
Provider/mock side (`LanguageModelV4Usage`): `{ inputTokens: { total, noCache, cacheRead, cacheWrite }, outputTokens: { total, text, reasoning }, raw? }`. `finishReason` in the V4 stream is an object, `{ unified: 'tool-calls'|'stop'|..., raw }`.

### Code that worked (deterministic mock + tool loop)

```js
import { streamText, tool, isStepCount } from 'ai';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
const usage = (i, o, cr = 0, cw = 0, r = 0) => ({
  inputTokens: { total: i, noCache: i - cr, cacheRead: cr, cacheWrite: cw },
  outputTokens: { total: o, text: o - r, reasoning: r },
});
const model = new MockLanguageModelV4({
  doStream: [
    // array = one result per step
    {
      stream: convertArrayToReadableStream([
        { type: 'stream-start', warnings: [] },
        { type: 'reasoning-start', id: 'rs1' },
        { type: 'reasoning-delta', id: 'rs1', delta: 'Need weather.' },
        { type: 'reasoning-end', id: 'rs1' },
        { type: 'tool-call', toolCallId: 'call-1', toolName: 'weather', input: '{"city":"Paris"}' }, // input is a JSON *string*
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
          usage: usage(100, 20, 80, 0, 5),
        },
      ]),
    },
    {
      stream: convertArrayToReadableStream([
        { type: 'text-start', id: 't1' },
        { type: 'text-delta', id: 't1', delta: 'It is sunny.' },
        { type: 'text-end', id: 't1' },
        {
          type: 'finish',
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: usage(150, 10, 100),
        },
      ]),
    },
  ],
});
const result = streamText({
  model,
  instructions: 'You are terse.',
  prompt: 'Weather in Paris?',
  stopWhen: isStepCount(5),
  tools: {
    weather: tool({
      description: 'Get weather',
      inputSchema: z.object({ city: z.string() }),
      execute: async ({ city }) => ({ city, tempC: 21 }),
    }),
  },
});
for await (const part of result.stream) {
  /* part.type ... */
}
console.log(await result.usage, model.doStreamCalls); // doStreamCalls records the prompts sent
```

### Gotchas

- Pin the major version. v7 deprecates `system`, `fullStream`, `totalUsage` and `stepCountIs`, and they will likely disappear. Lint against them.
- `MockLanguageModelV4` takes `doStream` as a function, a single result, or an **array (one per step)**. Use the array form for multi-step loops.
- A tool needing approval ends the loop without `execute`. The `tool-result` part appears at the **start** of the follow-up call, before `start-step`.
- An empty `inputTokenDetails`/`cacheWriteTokens` from a provider is `undefined`, not 0. Normalise before persisting.

### Recommendation

Run all LLM calls in the core utilityProcess. Bridge `result.stream` parts to the renderer as an oRPC `eventIterator`, and persist a cursor per part so reload resume (A3) works for chats too. Build tests on `MockLanguageModelV4` + `convertArrayToReadableStream`.

---

## C. node-pty

### Verdict

Both packages load and spawn an interactive bash with a real PTY in Node 22 and in the Electron 45 utilityProcess. **No rebuild step is required**, because both are N-API (`node-addon-api`) and so ABI-independent. `node-pty@1.1.0` has **no Linux prebuilds** (only darwin/win32). On Linux, npm ran node-gyp at install time, which needs `python3`, `make` and `g++`; all present here. `@lydell/node-pty@1.2.0-beta.18` ships `@lydell/node-pty-linux-x64/prebuilds/linux-x64/pty.node`, so no toolchain is needed.

### Evidence

```
[C plain node 22.23.5 (modules 127)] node-pty: OK spawn pid=4123 -> "hello from /bin/bash pid=4123 tty=/dev/pts/0" exit={"exitCode":7,"signal":0}
[C plain node 22.23.5 (modules 127)] @lydell/node-pty: OK spawn pid=4130 -> "hello from /bin/bash pid=4130 tty=/dev/pts/0" exit={"exitCode":7,"signal":0}
[C utilityProcess(electron 45.7.0, modules 150)] node-pty: OK spawn pid=7837 -> "hello from /bin/bash pid=7837 tty=/dev/pts/0" exit={"exitCode":7,"signal":0}
[C utilityProcess(electron 45.7.0, modules 150)] @lydell/node-pty: OK spawn pid=7845 -> "hello from /bin/bash pid=7845 tty=/dev/pts/0" exit={"exitCode":7,"signal":0}
```

`npx electron-rebuild -v 45.7.0 -o node-pty -f` also succeeds (`✔ Rebuild Complete`), and the rebuilt binary still works in **both** Node 22 and Electron. So one binary serves dev tests and the app.

### Code

```js
import { createRequire } from 'node:module';
const pty = createRequire(import.meta.url)('@lydell/node-pty'); // CJS package; import via createRequire from ESM
const p = pty.spawn('/bin/bash', ['--norc', '--noprofile', '-i'], {
  name: 'xterm-256color',
  cols: 80,
  rows: 24,
  cwd,
  env,
});
p.onData((d) => /* forward as oRPC eventIterator chunks */ {});
p.write('ls\r');
p.resize(120, 40);
p.onExit(({ exitCode, signal }) => {});
```

### Gotchas

- A utilityProcess that used node-pty did not exit on its own after the PTY exited (see A). Kill PTYs and `process.exit()` explicitly on shutdown.
- Packaging (not tested here): `*.node` must be in `asarUnpack`. On macOS, node-pty's `spawn-helper` must stay executable.

### Recommendation

Use `@lydell/node-pty`: prebuilds for linux/darwin/win on x64 and arm64, no toolchain in CI, same API. Fallback: `node-pty@1.1.0` with the install-time node-gyp build (CI needs python3, make and a C++ compiler). Run PTYs only in the core utilityProcess. If a PTY crash proves unstable in that process, a dedicated `pty` utilityProcess is an option.

---

## D. safeStorage (Linux, this box)

### Verdict

- `safeStorage.getSelectedStorageBackend()` → **`'basic_text'`**. There is no D-Bus session (`DBUS_SESSION_BUS_ADDRESS` is empty), so no gnome-libsecret or kwallet. Ciphertext prefix is `v10`, which means Chromium's hard-coded key: obfuscation, not real protection.
- Methods on Electron 45.7.0: `decryptString`, `decryptStringAsync`, `encryptString`, `encryptStringAsync`, `getSelectedStorageBackend`, `isAsyncEncryptionAvailable`, `isEncryptionAvailable`, `setUsePlainTextEncryption`.
- The sync API is deprecated in 45. Electron logs a deprecation warning that says to use `isAsyncEncryptionAvailable` instead of `isEncryptionAvailable`, and `encryptStringAsync` instead of `encryptString`.

### Evidence

```
[D] safeStorage methods: decryptString, decryptStringAsync, encryptString, encryptStringAsync, getSelectedStorageBackend, isAsyncEncryptionAvailable, isEncryptionAvailable, setUsePlainTextEncryption
[D] getSelectedStorageBackend(): basic_text
(electron) 'safeStorage.isEncryptionAvailable' is deprecated and will be removed. Please use 'safeStorage.isAsyncEncryptionAvailable' instead.
[D] isEncryptionAvailable(): false
[D] isAsyncEncryptionAvailable? true
(electron) 'safeStorage.encryptString' is deprecated and will be removed. Please use 'safeStorage.encryptStringAsync' instead.
[D] sync encrypt failed: Error while encrypting the text provided to safeStorage.encryptString. Encryption is not available.
[D] encryptStringAsync -> 19 bytes
[D] decryptStringAsync -> {"shouldReEncrypt":false,"result":"secret-async"}
[D2] async ciphertext prefix: "v10" len 19 backend basic_text
[D2] after setUsePlainTextEncryption(true): isEncryptionAvailable= true
--- with --password-store=gnome-libsecret (still no D-Bus)
[D2] async ciphertext prefix: "v10" len 19 backend gnome_libsecret
[D2] after setUsePlainTextEncryption(true): isEncryptionAvailable= false
```

### Gotchas

- `isAsyncEncryptionAvailable()` returns **true even on `basic_text`**, and `encryptStringAsync` succeeds with the hard-coded key. Availability does not mean secure.
- `decryptStringAsync` returns `{ result, shouldReEncrypt }`, not a string. Re-encrypt when `shouldReEncrypt` is true.
- `getSelectedStorageBackend()` echoes `--password-store=` even when that store is unreachable (it reported `gnome_libsecret` with no D-Bus, still `v10`).

### Recommendation

Use only the async API. At startup, if `getSelectedStorageBackend()` is `basic_text` (or `unknown`), show a "secrets are not protected by an OS keyring" warning and offer the choice of storing anyway or entering keys each session. Never store provider API keys silently under `basic_text`. Linux CI and headless use will always be in this mode.

---

## E. `app://` custom protocol + strict CSP + sandbox + MessagePort

### Verdict

It works. The renderer loads from `app://koda/index.html` via `protocol.handle` with `sandbox: true`, `contextIsolation: true` and `nodeIntegration: false` (`typeof process === 'undefined'` in the page). The transferred MessagePort works under `default-src 'none'; script-src 'self'; connect-src 'self'`, because CSP does not govern MessagePort. The inline-script canary was blocked, and the ESM bundle (`<script type="module" src="./renderer.js">`) loaded. `sessionStorage` works on the origin (used for the A3 cursor).

### Evidence

```
[renderer console:error] Executing inline script violates the following Content Security Policy directive 'script-src 'self''. ... The action has been blocked.
[renderer] origin=app://koda crossOriginIsolated=false node? undefined
[E] inline script executed under CSP? undefined
```

With CSP in a `<meta>` tag the first run also logged `The Content Security Policy directive 'frame-ancestors' is ignored when delivered via a <meta> element.`. The final version sends it as a header (below), and that warning went away.

### Code

```js
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]); // before app ready
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
protocol.handle('app', async (req) => {
  const file = path.normalize(
    path.join(RENDERER_DIR, decodeURIComponent(new URL(req.url).pathname)),
  );
  if (!file.startsWith(RENDERER_DIR)) return new Response('forbidden', { status: 403 }); // path traversal guard
  const res = await net.fetch(pathToFileURL(file).toString());
  const headers = new Headers(res.headers);
  headers.set('Content-Security-Policy', CSP);
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(res.body, { status: res.status, headers });
});
win.loadURL('app://koda/index.html');
```

### Gotchas

- The scheme must be `standard: true` (and `secure: true`) so that `'self'`, relative URLs, ES modules and storage behave like an https origin. Register it before `ready`.
- `frame-ancestors` (and `report-uri`/`sandbox`) only work as an HTTP header. Set CSP in `protocol.handle`.
- Sandboxed preload scripts must be CJS (`preload.cjs`). The renderer must be fully bundled because there is no `require`.
- Not tested: Vite/React dev-mode HMR needs `connect-src ws://localhost:*` and probably `'unsafe-eval'` for some tooling. Use a dev-only CSP.

### Recommendation

Ship production with `app://` + header CSP as above. electron-vite's dev server can keep using `http://localhost` in dev, with a dev-only CSP. Fallback: `file://` with a `<meta>` CSP. That works for script-src but loses `frame-ancestors` and has weaker origin semantics.

---

## Reproduction

```
cd /tmp/claude-0/s/161458780641/scratchpad/spike-electron
npx esbuild src/renderer.mjs --bundle --format=esm --platform=browser --outfile=dist/renderer.js --minify && cp src/index.html dist/
xvfb-run -a node_modules/.bin/electron --no-sandbox .        # A + E
node ws-test.mjs                                             # A (WebSocket)
node src/ai-test.mjs && node src/pty-test.mjs                # B, C in Node 22
xvfb-run -a node_modules/.bin/electron --no-sandbox bcd      # B, C in utilityProcess; D in main
```
