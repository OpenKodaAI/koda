import { ipcRenderer, webUtils } from 'electron';
import { GRANT_DROPPED_FILES_CHANNEL } from '@koda/contracts/desktop-ipc';

const LIMIT = 200;
const INVALID = 'path.grant_invalid';

function filePaths(files: readonly File[]) {
  if (!Array.isArray(files) || !files.length || files.length > LIMIT) throw new Error(INVALID);
  const paths = files.map((file) => webUtils.getPathForFile(file));
  if (paths.some((path) => !path)) throw new Error(INVALID);
  return paths;
}

/** The isolated world sees the native drop before any page code. A page-invented
 * File and a File kept from an earlier gesture cannot mint a fresh grant. */
export function droppedFiles() {
  let offered: Set<string> | undefined;
  window.addEventListener(
    'drop',
    (event) => {
      offered = undefined;
      if (!event.isTrusted || !event.dataTransfer) return;
      try {
        const paths = filePaths(Array.from(event.dataTransfer.files));
        const current = new Set(paths);
        offered = current;
        window.setTimeout(() => {
          if (offered === current) offered = undefined;
        }, 0);
      } catch {
        // Text and synthetic file drops do not supply any path authority.
      }
    },
    true,
  );

  return async (files: readonly File[]): Promise<string[]> => {
    const current = offered;
    offered = undefined;
    if (!current) throw new Error(INVALID);
    let paths: string[];
    try {
      paths = filePaths(files);
    } catch {
      throw new Error(INVALID);
    }
    if (!paths.every((path) => current.delete(path))) throw new Error(INVALID);
    return request(paths);
  };
}

function request(paths: string[]) {
  const { port1, port2 } = new MessageChannel();
  return new Promise<string[]>((resolve, reject) => {
    const timer = window.setTimeout(failed, 30_000);
    function close() {
      window.clearTimeout(timer);
      port1.close();
    }
    function failed() {
      close();
      reject(new Error(INVALID));
    }
    port1.onmessageerror = failed;
    port1.onmessage = (event: MessageEvent<unknown>) => {
      const tokens = event.data;
      if (
        !Array.isArray(tokens) ||
        tokens.length !== paths.length ||
        !tokens.every(
          (item: unknown) => typeof item === 'string' && /^[A-Za-z0-9_-]{22}$/.test(item),
        )
      ) {
        failed();
        return;
      }
      close();
      resolve(tokens);
    };
    try {
      ipcRenderer.postMessage(GRANT_DROPPED_FILES_CHANNEL, paths, [port2]);
    } catch {
      failed();
    }
  });
}
