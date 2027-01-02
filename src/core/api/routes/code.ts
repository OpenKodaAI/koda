import type { CodeService } from '../../code';
import type { RuntimesService, SubscriptionService } from '../../runtimes';
import { call, type Implementer } from './shared';

export function codeRoutes(os: Implementer, service?: Partial<CodeService>) {
  const p = os.code;
  return {
    listHosts: p.listHosts.handler(call('code.listHosts', service?.listHosts)),
    listRepos: p.listRepos.handler(call('code.listRepos', service?.listRepos)),
    getRepo: p.getRepo.handler(call('code.getRepo', service?.getRepo)),
    sourceControl: p.sourceControl.handler(call('code.sourceControl', service?.sourceControl)),
    diff: p.diff.handler(call('code.diff', service?.diff)),
    log: p.log.handler(call('code.log', service?.log)),
    stashList: p.stashList.handler(call('code.stashList', service?.stashList)),
    listNotes: p.listNotes.handler(call('code.listNotes', service?.listNotes)),
    listPulls: p.listPulls.handler(call('code.listPulls', service?.listPulls)),
    getPull: p.getPull.handler(call('code.getPull', service?.getPull)),
    pullFiles: p.pullFiles.handler(call('code.pullFiles', service?.pullFiles)),
    pullDiff: p.pullDiff.handler(call('code.pullDiff', service?.pullDiff)),
    pullTimeline: p.pullTimeline.handler(call('code.pullTimeline', service?.pullTimeline)),
    listIssues: p.listIssues.handler(call('code.listIssues', service?.listIssues)),
    getIssue: p.getIssue.handler(call('code.getIssue', service?.getIssue)),
    listPipelines: p.listPipelines.handler(call('code.listPipelines', service?.listPipelines)),
    getPipeline: p.getPipeline.handler(call('code.getPipeline', service?.getPipeline)),
    listTerminals: p.listTerminals.handler(call('code.listTerminals', service?.listTerminals)),
    listGitProfiles: p.listGitProfiles.handler(
      call('code.listGitProfiles', service?.listGitProfiles),
    ),
    forgeStatus: p.forgeStatus.handler(call('code.forgeStatus', service?.forgeStatus)),
    addProject: p.addProject.handler(call('code.addProject', service?.addProject)),
    startGit: p.startGit.handler(call('code.startGit', service?.startGit)),
    trustProject: p.trustProject.handler(call('code.trustProject', service?.trustProject)),
    confirmGitConfig: p.confirmGitConfig.handler(
      call('code.confirmGitConfig', service?.confirmGitConfig),
    ),
    removeProject: p.removeProject.handler(call('code.removeProject', service?.removeProject)),
    updateProject: p.updateProject.handler(call('code.updateProject', service?.updateProject)),
    createWorktree: p.createWorktree.handler(call('code.createWorktree', service?.createWorktree)),
    removeWorktree: p.removeWorktree.handler(call('code.removeWorktree', service?.removeWorktree)),
    approveScripts: p.approveScripts.handler(call('code.approveScripts', service?.approveScripts)),
    runWorktreeScript: p.runWorktreeScript.handler(
      call('code.runWorktreeScript', service?.runWorktreeScript),
    ),
    fetch: p.fetch.handler(call('code.fetch', service?.fetch)),
    stage: p.stage.handler(call('code.stage', service?.stage)),
    unstage: p.unstage.handler(call('code.unstage', service?.unstage)),
    discard: p.discard.handler(call('code.discard', service?.discard)),
    commit: p.commit.handler(call('code.commit', service?.commit)),
    stash: p.stash.handler(call('code.stash', service?.stash)),
    stashPop: p.stashPop.handler(call('code.stashPop', service?.stashPop)),
    push: p.push.handler(call('code.push', service?.push)),
    openInEditor: p.openInEditor.handler(call('code.openInEditor', service?.openInEditor)),
    addNote: p.addNote.handler(call('code.addNote', service?.addNote)),
    deleteNote: p.deleteNote.handler(call('code.deleteNote', service?.deleteNote)),
    sendNotes: p.sendNotes.handler(call('code.sendNotes', service?.sendNotes)),
    createGitProfile: p.createGitProfile.handler(
      call('code.createGitProfile', service?.createGitProfile),
    ),
    updateGitProfile: p.updateGitProfile.handler(
      call('code.updateGitProfile', service?.updateGitProfile),
    ),
    setDefaultGitProfile: p.setDefaultGitProfile.handler(
      call('code.setDefaultGitProfile', service?.setDefaultGitProfile),
    ),
    removeGitProfile: p.removeGitProfile.handler(
      call('code.removeGitProfile', service?.removeGitProfile),
    ),
    restoreGitProfiles: p.restoreGitProfiles.handler(
      call('code.restoreGitProfiles', service?.restoreGitProfiles),
    ),
    createPull: p.createPull.handler(call('code.createPull', service?.createPull)),
    updatePull: p.updatePull.handler(call('code.updatePull', service?.updatePull)),
    submitReview: p.submitReview.handler(call('code.submitReview', service?.submitReview)),
    addReviewComment: p.addReviewComment.handler(
      call('code.addReviewComment', service?.addReviewComment),
    ),
    replyThread: p.replyThread.handler(call('code.replyThread', service?.replyThread)),
    resolveThread: p.resolveThread.handler(call('code.resolveThread', service?.resolveThread)),
    sendCommentsToAgent: p.sendCommentsToAgent.handler(
      call('code.sendCommentsToAgent', service?.sendCommentsToAgent),
    ),
    requestReview: p.requestReview.handler(call('code.requestReview', service?.requestReview)),
    deleteMergedBranch: p.deleteMergedBranch.handler(
      call('code.deleteMergedBranch', service?.deleteMergedBranch),
    ),
    merge: p.merge.handler(call('code.merge', service?.merge)),
    setAutoMerge: p.setAutoMerge.handler(call('code.setAutoMerge', service?.setAutoMerge)),
    rerunChecks: p.rerunChecks.handler(call('code.rerunChecks', service?.rerunChecks)),
    cancelPipeline: p.cancelPipeline.handler(call('code.cancelPipeline', service?.cancelPipeline)),
    dispatchWorkflow: p.dispatchWorkflow.handler(
      call('code.dispatchWorkflow', service?.dispatchWorkflow),
    ),
    fixChecks: p.fixChecks.handler(call('code.fixChecks', service?.fixChecks)),
    explainFailure: p.explainFailure.handler(call('code.explainFailure', service?.explainFailure)),
    assignIssue: p.assignIssue.handler(call('code.assignIssue', service?.assignIssue)),
    refreshForge: p.refreshForge.handler(call('code.refreshForge', service?.refreshForge)),
    createTerminal: p.createTerminal.handler(call('code.createTerminal', service?.createTerminal)),
    restartTerminal: p.restartTerminal.handler(
      call('code.restartTerminal', service?.restartTerminal),
    ),
    writeTerminal: p.writeTerminal.handler(call('code.writeTerminal', service?.writeTerminal)),
    resizeTerminal: p.resizeTerminal.handler(call('code.resizeTerminal', service?.resizeTerminal)),
    renameTerminal: p.renameTerminal.handler(call('code.renameTerminal', service?.renameTerminal)),
    killTerminal: p.killTerminal.handler(call('code.killTerminal', service?.killTerminal)),
    closeTerminal: p.closeTerminal.handler(call('code.closeTerminal', service?.closeTerminal)),
    attachTerminal: p.attachTerminal.handler(call('code.attachTerminal', service?.attachTerminal)),
    jobLog: p.jobLog.handler(call('code.jobLog', service?.jobLog)),
    explanation: p.explanation.handler(call('code.explanation', service?.explanation)),
  };
}
export function runtimesRoutes(os: Implementer, service?: Partial<RuntimesService>) {
  const p = os.runtimes;
  return {
    list: p.list.handler(call('runtimes.list', service?.list)),
    detect: p.detect.handler(call('runtimes.detect', service?.detect)),
    setPath: p.setPath.handler(call('runtimes.setPath', service?.setPath)),
    setFlag: p.setFlag.handler(call('runtimes.setFlag', service?.setFlag)),
    addLogin: p.addLogin.handler(call('runtimes.addLogin', service?.addLogin)),
    signIn: p.signIn.handler(call('runtimes.signIn', service?.signIn)),
    openInstaller: p.openInstaller.handler(call('runtimes.openInstaller', service?.openInstaller)),
    probe: p.probe.handler(call('runtimes.probe', service?.probe)),
    capabilities: p.capabilities.handler(call('runtimes.capabilities', service?.capabilities)),
    acknowledgeFullAccess: p.acknowledgeFullAccess.handler(
      call('runtimes.acknowledgeFullAccess', service?.acknowledgeFullAccess),
    ),
    revokeFullAccess: p.revokeFullAccess.handler(
      call('runtimes.revokeFullAccess', service?.revokeFullAccess),
    ),
    addAcpAgent: p.addAcpAgent.handler(call('runtimes.addAcpAgent', service?.addAcpAgent)),
    trustAcpAgent: p.trustAcpAgent.handler(call('runtimes.trustAcpAgent', service?.trustAcpAgent)),
  };
}
export function subscriptionRoutes(os: Implementer, service?: SubscriptionService) {
  const p = os.providers;
  return {
    subscriptionOptions: p.subscriptionOptions.handler(
      call('providers.subscriptionOptions', service?.subscriptionOptions),
    ),
  };
}
