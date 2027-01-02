import { afterAll, describe, expect, it, TestRunner } from 'vitest';
import { LEGS, type ContractBackend } from './transport';
import { demoIssues, demoReviews, demoPipelines } from './m6-demo';
import { demoAcp, demoConsent, demoInstalls } from './m6-runtimes';
import { demoScript, demoProject, plainFolder } from './m6-local';
import { realCode, realFolder, realTerminal } from './m6-real';
import { realFeedback } from './m6-feedback';
import { realAcp } from './m6-acp';
import { answered, coverageRows, m6, type ContractMeta, type RunCase } from './matrix';

// The headless leg has no vendor account, shell installer or remote.
const refusals = new Set([
  'code.fetch',
  'code.push',
  'code.openInEditor',
  'code.refreshForge',
  'code.listPulls',
  'code.getPull',
  'code.pullFiles',
  'code.pullDiff',
  'code.pullTimeline',
  'code.listIssues',
  'code.getIssue',
  'code.listPipelines',
  'code.getPipeline',
  'code.createPull',
  'code.updatePull',
  'code.submitReview',
  'code.addReviewComment',
  'code.replyThread',
  'code.resolveThread',
  'code.sendCommentsToAgent',
  'code.requestReview',
  'code.merge',
  'code.setAutoMerge',
  'code.deleteMergedBranch',
  'code.rerunChecks',
  'code.cancelPipeline',
  'code.dispatchWorkflow',
  'code.fixChecks',
  'code.explainFailure',
  'code.jobLog',
  'code.explanation',
  'code.assignIssue',
  'runtimes.setPath',
  'runtimes.signIn',
  'runtimes.openInstaller',
]);
for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)('M6 Code and runtimes on ' + leg.name, () => {
    let registered = 0;
    const cases: RunCase[] = [];
    afterAll(() => {
      if (cases.length !== registered) return;
      const rows = coverageRows(m6, cases);
      expect(rows.filter((row) => !answered(row[leg.name])).map((row) => row.path)).toEqual([]);
      const rejected = rows.filter((row) => !row[leg.name].validated).map((row) => row.path);
      expect(rejected).toEqual(leg.name === 'mock' ? [] : [...refusals].sort());
    });
    function scenario(name: string, run: () => Promise<void>) {
      registered++;
      it(
        name,
        async () => {
          await run();
          const info: ContractMeta = TestRunner.getCurrentTest()?.meta ?? {};
          cases.push({ file: 'm6-demo', state: 'passed', calls: info.rpcCalls ?? [] });
        },
        60000,
      );
    }
    function demo(
      name: string,
      run: (backend: ContractBackend) => Promise<void>,
      state: 'fresh' | 'empty' = 'fresh',
    ) {
      scenario(name, async () => {
        const backend = await leg.factory(state);
        try {
          await run(backend);
        } finally {
          await backend.close();
        }
      });
    }
    if (leg.name === 'mock') {
      demo(
        'L30 AC 2 and L20 AC 17 project changes, script refusal and terminal echo',
        demoProject,
        'empty',
      );
      demo('L20 AC 46 a folder without Git is a project and can start one', plainFolder, 'empty');
      demo('L20 AC 4 approve the reviewed setup and send selected notes', (b) =>
        demoScript(b.client),
      );
      demo('L20 AC 12 and L20 AC 13 validate selected comments and guard merge heads', (b) =>
        demoReviews(b.client),
      );
      demo('L20 AC 14 and L20 AC 15 follow failed jobs through logs and explanations', (b) =>
        demoPipelines(b.client),
      );
      demo('L20 AC 4 and L20 AC 12 create a reviewable branch from an issue', (b) =>
        demoIssues(b.client),
      );
      demo('L05 AC 13 isolates sign-ins and gates disclosure', demoInstalls);
      demo('L05 AC 31 reports enforceable rows and revokes the grant', demoConsent);
      demo('L05 AC 17 binds ACP trust to the reviewed inputs', demoAcp);
    } else {
      scenario(
        'L20 AC 13: deliver one worktree note and complete a real run through dev attach',
        realFeedback,
      );
      scenario(
        'L05 AC 17 and L05 AC 31: probe an ACP peer and revoke acknowledgement through dev attach',
        realAcp,
      );
      scenario(
        'L20 AC 17 starts the bundled PTY host, echoes input and restarts a terminal through dev attach',
        realTerminal,
      );
      scenario(
        'L20 AC 46 a folder without Git is a project and can start one through dev attach',
        realFolder,
      );
      scenario(
        'L30 AC 2 and L20 AC 4 exercise local Git, setup scripts, ACP and provider refusals through dev attach',
        () => realCode('sha1'),
      );
      scenario(
        'L20 AC 1 and L20 AC 4 preserve SHA-256 objects and run reviewed setup through dev attach',
        () => realCode('sha256'),
      );
    }
  });
}
