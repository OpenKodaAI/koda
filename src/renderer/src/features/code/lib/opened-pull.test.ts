import { fixtureId } from '@/services/data/test-harness';
import { newPullInput } from './opened-pull';
const commit = {
  sha: 'f'.repeat(64),
  author: 'Dev',
  at: '2026-12-10T12:00:00Z',
  message: 'Add test',
};
const state = {
  worktreeId: fixtureId('wtr', 'test'),
  branch: 'fix/safari',
  baseBranch: 'main',
  recentCommits: [{ ...commit, message: 'Fix first tap\n\nDetails.' }, commit],
};
describe('newPullInput', () => {
  it('uses the first commit for title and body without inventing a PR number, author or queued check', () => {
    expect(newPullInput(state)).toEqual({
      worktreeId: state.worktreeId,
      title: 'Fix first tap',
      body: 'Details.',
      base: 'main',
    });
  });
  it('lists commits if there is no body', () => {
    expect(
      newPullInput({ ...state, recentCommits: [{ ...commit, message: 'Fix tap' }, commit] }).body,
    ).toBe('- Fix tap\n- Add test');
  });
  it('falls back to the branch without commits', () =>
    expect(newPullInput({ ...state, recentCommits: [] }).title).toBe('fix/safari'));
});
