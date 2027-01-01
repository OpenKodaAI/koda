import type { ComputerServices } from '@koda/contracts/rpc/connection-service';
import { call, type Implementer } from './shared';

/**
 * `computer.*` and `browser.*` (L23 §3.1). A method its module has not built yet answers
 * `rpc.not_found` and is not advertised.
 */
export function computerRoutes(os: Implementer, services: ComputerServices = {}) {
  const c = services.computer;
  const profiles = services.browser?.profiles;
  return {
    computer: {
      status: os.computer.status.handler(call('computer.status', c?.status)),
      sessions: {
        list: os.computer.sessions.list.handler(call('computer.sessions.list', c?.sessions?.list)),
        frames: os.computer.sessions.frames.handler(
          call('computer.sessions.frames', c?.sessions?.frames),
        ),
      },
      live: os.computer.live.handler(call('computer.live', c?.live)),
      stop: os.computer.stop.handler(call('computer.stop', c?.stop)),
      resume: os.computer.resume.handler(call('computer.resume', c?.resume)),
      takeover: {
        view: os.computer.takeover.view.handler(call('computer.takeover.view', c?.takeover?.view)),
        input: os.computer.takeover.input.handler(
          call('computer.takeover.input', c?.takeover?.input),
        ),
        done: os.computer.takeover.done.handler(call('computer.takeover.done', c?.takeover?.done)),
      },
      permissions: {
        check: os.computer.permissions.check.handler(
          call('computer.permissions.check', c?.permissions?.check),
        ),
        request: os.computer.permissions.request.handler(
          call('computer.permissions.request', c?.permissions?.request),
        ),
      },
      browser: {
        install: os.computer.browser.install.handler(
          call('computer.browser.install', c?.browser?.install),
        ),
      },
    },
    browser: {
      profiles: {
        list: os.browser.profiles.list.handler(call('browser.profiles.list', profiles?.list)),
        create: os.browser.profiles.create.handler(
          call('browser.profiles.create', profiles?.create),
        ),
        rename: os.browser.profiles.rename.handler(
          call('browser.profiles.rename', profiles?.rename),
        ),
        clearData: os.browser.profiles.clearData.handler(
          call('browser.profiles.clearData', profiles?.clearData),
        ),
        delete: os.browser.profiles.delete.handler(
          call('browser.profiles.delete', profiles?.delete),
        ),
      },
    },
  };
}
