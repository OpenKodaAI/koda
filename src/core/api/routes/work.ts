import type { WorkServices } from '@koda/contracts/rpc/connection-service';
import { call, type Implementer } from './shared';

/**
 * `tasks.*`, `taskSources.*` and `workflow.*` (L17).
 * A method its module has not built yet answers `rpc.not_found` and is not advertised.
 */
export function workRoutes(os: Implementer, services: WorkServices = {}) {
  return {
    tasks: {
      list: os.tasks.list.handler(call('tasks.list', services.tasks?.list)),
      get: os.tasks.get.handler(call('tasks.get', services.tasks?.get)),
      events: os.tasks.events.handler(call('tasks.events', services.tasks?.events)),
      counts: os.tasks.counts.handler(call('tasks.counts', services.tasks?.counts)),
      byKey: os.tasks.byKey.handler(call('tasks.byKey', services.tasks?.byKey)),
      searchExternal: os.tasks.searchExternal.handler(
        call('tasks.searchExternal', services.tasks?.searchExternal),
      ),
      create: os.tasks.create.handler(call('tasks.create', services.tasks?.create)),
      update: os.tasks.update.handler(call('tasks.update', services.tasks?.update)),
      move: os.tasks.move.handler(call('tasks.move', services.tasks?.move)),
      comment: os.tasks.comment.handler(call('tasks.comment', services.tasks?.comment)),
      addSubtask: os.tasks.addSubtask.handler(call('tasks.addSubtask', services.tasks?.addSubtask)),
      renameSubtask: os.tasks.renameSubtask.handler(
        call('tasks.renameSubtask', services.tasks?.renameSubtask),
      ),
      toggleSubtask: os.tasks.toggleSubtask.handler(
        call('tasks.toggleSubtask', services.tasks?.toggleSubtask),
      ),
      removeSubtask: os.tasks.removeSubtask.handler(
        call('tasks.removeSubtask', services.tasks?.removeSubtask),
      ),
      reorderSubtask: os.tasks.reorderSubtask.handler(
        call('tasks.reorderSubtask', services.tasks?.reorderSubtask),
      ),
      addLink: os.tasks.addLink.handler(call('tasks.addLink', services.tasks?.addLink)),
      removeLink: os.tasks.removeLink.handler(call('tasks.removeLink', services.tasks?.removeLink)),
      acceptLinkSuggestion: os.tasks.acceptLinkSuggestion.handler(
        call('tasks.acceptLinkSuggestion', services.tasks?.acceptLinkSuggestion),
      ),
      dismissLinkSuggestion: os.tasks.dismissLinkSuggestion.handler(
        call('tasks.dismissLinkSuggestion', services.tasks?.dismissLinkSuggestion),
      ),
      start: os.tasks.start.handler(call('tasks.start', services.tasks?.start)),
      stop: os.tasks.stop.handler(call('tasks.stop', services.tasks?.stop)),
      undoTransition: os.tasks.undoTransition.handler(
        call('tasks.undoTransition', services.tasks?.undoTransition),
      ),
      createBranch: os.tasks.createBranch.handler(
        call('tasks.createBranch', services.tasks?.createBranch),
      ),
      importIssue: os.tasks.importIssue.handler(
        call('tasks.importIssue', services.tasks?.importIssue),
      ),
      importExternal: os.tasks.importExternal.handler(
        call('tasks.importExternal', services.tasks?.importExternal),
      ),
      unlinkExternal: os.tasks.unlinkExternal.handler(
        call('tasks.unlinkExternal', services.tasks?.unlinkExternal),
      ),
      resolvePush: os.tasks.resolvePush.handler(
        call('tasks.resolvePush', services.tasks?.resolvePush),
      ),
      resolveConflict: os.tasks.resolveConflict.handler(
        call('tasks.resolveConflict', services.tasks?.resolveConflict),
      ),
      rebuildDevelopment: os.tasks.rebuildDevelopment.handler(
        call('tasks.rebuildDevelopment', services.tasks?.rebuildDevelopment),
      ),
    },
    taskSources: {
      list: os.taskSources.list.handler(call('taskSources.list', services.taskSources?.list)),
      scopes: os.taskSources.scopes.handler(
        call('taskSources.scopes', services.taskSources?.scopes),
      ),
      preview: os.taskSources.preview.handler(
        call('taskSources.preview', services.taskSources?.preview),
      ),
      create: os.taskSources.create.handler(
        call('taskSources.create', services.taskSources?.create),
      ),
      update: os.taskSources.update.handler(
        call('taskSources.update', services.taskSources?.update),
      ),
      setTwoWay: os.taskSources.setTwoWay.handler(
        call('taskSources.setTwoWay', services.taskSources?.setTwoWay),
      ),
      remove: os.taskSources.remove.handler(
        call('taskSources.remove', services.taskSources?.remove),
      ),
      syncNow: os.taskSources.syncNow.handler(
        call('taskSources.syncNow', services.taskSources?.syncNow),
      ),
    },
    workflow: {
      get: os.workflow.get.handler(call('workflow.get', services.workflow?.get)),
      addState: os.workflow.addState.handler(
        call('workflow.addState', services.workflow?.addState),
      ),
      updateState: os.workflow.updateState.handler(
        call('workflow.updateState', services.workflow?.updateState),
      ),
      reorderState: os.workflow.reorderState.handler(
        call('workflow.reorderState', services.workflow?.reorderState),
      ),
      removeState: os.workflow.removeState.handler(
        call('workflow.removeState', services.workflow?.removeState),
      ),
      addLabel: os.workflow.addLabel.handler(
        call('workflow.addLabel', services.workflow?.addLabel),
      ),
      updateLabel: os.workflow.updateLabel.handler(
        call('workflow.updateLabel', services.workflow?.updateLabel),
      ),
      removeLabel: os.workflow.removeLabel.handler(
        call('workflow.removeLabel', services.workflow?.removeLabel),
      ),
      setRule: os.workflow.setRule.handler(call('workflow.setRule', services.workflow?.setRule)),
    },
  };
}
