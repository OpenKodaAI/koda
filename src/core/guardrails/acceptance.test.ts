import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Where each L09 acceptance criterion the M3 adversarial review found unreferenced is proven
 * (adv-m3 guardrails #18): a test file whose titles name it, or a deferral to the milestone that
 * ships the feature it needs (L00 milestone table: M4 context, M6 code and CLIs, M7 work, M9
 * computer use, M10 remote). A criterion moves from `deferred` to `test` with its feature; this
 * map fails when a named test file stops naming its criterion.
 */

type Entry = { test: string } | { deferred: string; needs: string };

const ACS: Readonly<Record<number, Entry>> = {
  48: { deferred: 'M10', needs: 'agentless SSH hosts and their sandbox (L24b §5.7)' },
  49: { deferred: 'M7', needs: '`delegate { model }` and workers (L19)' },
  52: { deferred: 'M7', needs: 'skill_external_edit (L12), routine_run_now (L18), reassign (L19)' },
  53: { test: 'src/core/secrets/row-mac/lifecycle.test.ts' },
  54: { deferred: 'M9', needs: 'browser contexts and their egress listener (L23 §5.1)' },
  55: { deferred: 'M10', needs: 'autonomous hosts and the relay path (L24b §5.33)' },
  56: { deferred: 'M7', needs: 'external-instruction runs (L18 bridges) over L11/L13 opt-ins' },
  57: { deferred: 'M7', needs: 'external-instruction runs with memory and skill tools (L11, L12)' },
  58: { deferred: 'M4', needs: 'conversation import and fork of imported history (L06 §3.2)' },
  60: { deferred: 'M7', needs: 'routines, routine_run_now and task routing (L17, L18)' },
  61: { deferred: 'M7', needs: 'chat bridges and per-sender conversations (L18 §5.14)' },
  62: { deferred: 'M7', needs: 'automation and routine results delivered into a conversation' },
  63: { test: 'src/core/memory/recall.test.ts' },
  64: { deferred: 'M10', needs: 'host Cores and `home.*` calls (L24b §5.19)' },
  66: { deferred: 'M7', needs: 'task sync and routing starts (L17 §5.13)' },
  74: { test: 'src/core/knowledge/sources.test.ts' },
  75: { deferred: 'M10', needs: 'host home calls across a link loss (L24b §5.19)' },
  76: { deferred: 'M7', needs: 'external events on CLI runtimes (L05 M6, L18 M7)' },
  77: { deferred: 'M7', needs: 'external-instruction runs with skills (L12 §3.3)' },
  79: { test: 'src/core/guardrails/decide/steps.test.ts' },
  80: {
    deferred: 'M9',
    needs: 'computer sessions and browser_download (L23); mediated CLI writes M6',
  },
  81: { deferred: 'M10', needs: 'SSH hosts and `~/.koda/` on them (L24b)' },
};

const ROOT = join(__dirname, '..', '..', '..');

describe('L09 acceptance criteria map (adv-m3 guardrails #18)', () => {
  for (const [n, entry] of Object.entries(ACS)) {
    it(`L09 AC ${n}: ${'test' in entry ? entry.test : `deferred to ${entry.deferred}`}`, () => {
      if ('test' in entry) {
        const path = join(ROOT, entry.test);
        expect(existsSync(path), path).toBe(true);
        expect(readFileSync(path, 'utf8')).toMatch(new RegExp(`L09 AC ${n}\\b`));
      } else {
        expect(entry.deferred).toMatch(/^M(4|5|6|7|8|9|10|11)$/);
        expect(entry.needs.length).toBeGreaterThan(0);
      }
    });
  }
});
