import { expect, it } from 'vitest';
import { TrustPreviewSchema, FileStatSchema } from './code';
import { CheckSchema, IssueSummarySchema, PullSummarySchema, PipelineSummarySchema } from './forge';

it('L20 §4.1: a preview can distinguish added and changed names from an unavailable comparison', () => {
  const keys = TrustPreviewSchema.shape.changedKeys;
  expect(keys.parse(undefined)).toBeUndefined();
  expect(keys.parse(['hook:pre-commit', 'config:core.fsmonitor'])).toHaveLength(2);
  expect(keys.safeParse(['']).success).toBe(false);
  expect(keys.safeParse(['conf\0ig']).success).toBe(false);
});
it('L20 AC 43: file reveal hints never accept a command string', () => {
  const hint = FileStatSchema.shape.revealOnly;
  expect(hint.parse(true)).toBe(true);
  expect(hint.parse(undefined)).toBeUndefined();
  expect(hint.safeParse('true').success).toBe(false);
});
it('L20 §§5.8–10: summaries preserve unknown counts without counting only a returned page', () => {
  for (const { shape } of [PullSummarySchema, IssueSummarySchema]) {
    expect(shape.commentCount.parse(undefined)).toBeUndefined();
    expect(shape.commentCount.parse(null)).toBeNull();
    expect(shape.commentCount.parse(0)).toBe(0);
    expect(shape.commentCount.safeParse(-1).success).toBe(false);
  }
  expect(PullSummarySchema.shape.fixAgentId.safeParse('untrusted').success).toBe(false);
});
it('L20 §§5.9–10: external links contain no user information or signed query', () => {
  for (const link of [IssueSummarySchema.shape.url, PipelineSummarySchema.shape.workflowUrl]) {
    const ok = 'https://code.example.org/a/b/issues/5';
    expect(link.parse(ok)).toBe(ok);
    for (const value of [
      'http://code.example.org',
      'https://x@code.example.org',
      ok + '?ref=fixture',
      ok + '#section',
      'not a URL',
      'javascript:void(0)',
    ])
      expect(link.safeParse(value).success).toBe(false);
  }
});
it('L20 AC 14: running jobs can report steps before logs are available', () => {
  const steps = CheckSchema.shape.steps;
  expect(steps.parse([{ name: 'check', status: 'running' }])).toHaveLength(1);
  expect(steps.safeParse([{ name: 'test', status: 'invented' }]).success).toBe(false);
  expect(steps.safeParse([{ name: 'test', status: 'failure', script: 'ignored' }]).success).toBe(
    false,
  );
});
