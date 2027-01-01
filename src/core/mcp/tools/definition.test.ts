import { describe, it, expect } from 'vitest';
import { effectiveClasses } from '../../tools';
import { catalogue, definition, reviewState, toolsHash, definitionRisk } from './definition';
import { KodaError } from '../../kernel';
const fixture = {
  name: 'search',
  description: 'First',
  title: 'Find',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  annotations: { readOnlyHint: true },
};
const target = { prefix: 'mcp__Test server', transport: 'http' as const };
const make = (extra: Record<string, unknown> = {}) => definition({ ...fixture, ...extra }, target);
describe('MCP definitions', () => {
  it('pins canonical displayed fields and UI metadata, ignoring unrelated provider metadata', () => {
    const ui = { resourceUri: 'ui://fixture/panel', visibility: ['model'] };
    const a = make({ _meta: { ui, extra: 1 } });
    const b = make({
      inputSchema: { properties: fixture.inputSchema.properties, type: 'object' },
      _meta: { extra: 2, ui },
    });
    expect(b.hash).toBe(a.hash);
    expect(make({ _meta: { ui: { ...ui, visibility: ['app'] } } }).hash).not.toBe(a.hash);
    expect(make({ title: 'New' }).hash).not.toBe(make().hash);
    expect(make({ outputSchema: { type: 'object' } }).hash).not.toBe(make().hash);
    expect(a.name).toBe('mcp__test_server__search');
    expect(a.tokenEstimate).toBeGreaterThan(0);
    expect(toolsHash([a, make({ name: 'b' })])).toBe(toolsHash([make({ name: 'b' }), a]));
  });
  it('uses L08 normalization, rejects duplicate and colliding names, selects 200 deterministically', () => {
    const rows = Array.from({ length: 205 }, (_, i) => ({
      ...fixture,
      name: 't' + String(204 - i).padStart(3, '0'),
    }));
    const result = catalogue(rows, target);
    expect(result.truncated).toBe(true);
    expect(result.items).toHaveLength(200);
    expect(result.items[199]?.tool.name).toBe('t199');
    expect(() => catalogue([fixture, fixture], target)).toThrow(KodaError);
    expect(() =>
      catalogue(
        [
          { ...fixture, name: 'Test-X' },
          { ...fixture, name: 'test_x' },
        ],
        target,
      ),
    ).toThrow(expect.objectContaining({ code: 'tool.name_conflict' }));
    expect(make({ name: 'test'.repeat(24) }).name).toMatch(/^[a-z_]{57}_[a-f0-9]{6}$/);
  });
  it('L08 AC 18: only the transport default is removable from annotated or raised MCP classes', () => {
    const candidate = make({ annotations: { destructiveHint: true, openWorldHint: true } });
    const risk = definitionRisk('stdio', candidate.tool.annotations, ['publish']);
    expect(effectiveClasses({ origin: 'mcp', ...risk, override: [] })).toEqual(
      expect.arrayContaining(['write', 'send', 'delete', 'publish']),
    );
    expect(effectiveClasses({ origin: 'mcp', ...risk, override: [] })).not.toContain('execute');
    expect(effectiveClasses({ origin: 'mcp', ...risk, override: null })).toContain('execute');
    expect(make().risk).toEqual(['network']);
    const readOnly = { ...target, policy: () => ({ classes: ['read' as const], readOnly: true }) };
    const noHints = { ...fixture, annotations: undefined };
    expect(definition(noHints, readOnly).risk).toEqual(['read', 'network']);
    expect(definition(noHints, readOnly, ['write']).risk).toContain('write');
    expect(
      definition({ ...noHints, annotations: { destructiveHint: true } }, readOnly).risk,
    ).toContain('delete');
  });
  it('L15 AC 23: changes can be accepted only for existing approval without increased risk', () => {
    const approved = make();
    const before = {
      state: 'approved' as const,
      hash: approved.hash,
      approvedHash: approved.hash,
      rejectedHash: null,
      risk: approved.risk,
    };
    const sameRisk = make({ description: 'Second' });
    const higher = make({ annotations: { readOnlyHint: true, destructiveHint: true } });
    expect(reviewState(before, sameRisk, true)).toBe('approved');
    expect(reviewState(before, sameRisk, false)).toBe('changed');
    expect(reviewState(before, higher, true)).toBe('changed');
    expect(reviewState(undefined, higher, true)).toBe('pending');
    expect(
      reviewState(
        { ...before, state: 'changed', hash: higher.hash, risk: higher.risk },
        higher,
        true,
      ),
    ).toBe('changed');
  });
  it('L15 AC 39: restores only an identical approval and remembers a rejected replacement after removal', () => {
    const a = make(),
      b = make({ description: 'Replacement' }),
      c = make({ description: 'Third' });
    const prev = {
      state: 'changed' as const,
      hash: b.hash,
      approvedHash: a.hash,
      rejectedHash: null,
      risk: b.risk,
    };
    expect(reviewState(prev, a, false)).toBe('approved');
    const removed = { ...prev, state: 'removed' as const, rejectedHash: b.hash };
    expect(reviewState(removed, b, true)).toBe('rejected');
    expect(reviewState(removed, c, true)).toBe('pending');
    expect(reviewState({ ...removed, state: 'rejected' }, c, true)).toBe('pending');
    expect(reviewState({ ...removed, state: 'rejected', rejectedHash: a.hash }, a, true)).toBe(
      'rejected',
    );
  });
});
