import { win32 } from 'node:path';
import type { WakeEntries, WakeSystem } from './wake';

/** Koda's own folder in the Task Scheduler. Only what is in it is ever removed. */
const FOLDER = '\\Koda\\';
const TASK = `${FOLDER}Wake`;
/** The first column is the task's path in every language. */
const LISTED = /^"(\\Koda\\[^"\\]+)"/;

/**
 * A task needs an action to be valid. This one ends at once: waking the computer is all it is for
 * (L18 §7). It runs once, as the current user without more rights, and removes itself.
 */
function definition(at: Date, systemRoot: string): string {
  const end = new Date(at.getTime() + 5 * 60_000);
  const shell = win32.join(systemRoot, 'System32', 'cmd.exe').replace(/[&<>]/g, '');
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers><TimeTrigger>
    <StartBoundary>${at.toISOString()}</StartBoundary>
    <EndBoundary>${end.toISOString()}</EndBoundary>
  </TimeTrigger></Triggers>
  <Principals><Principal id="Author">
    <LogonType>InteractiveToken</LogonType>
    <RunLevel>LeastPrivilege</RunLevel>
  </Principal></Principals>
  <Settings>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <DeleteExpiredTaskAfter>PT0S</DeleteExpiredTaskAfter>
    <ExecutionTimeLimit>PT1M</ExecutionTimeLimit>
    <WakeToRun>true</WakeToRun>
  </Settings>
  <Actions Context="Author"><Exec>
    <Command>${shell}</Command>
    <Arguments>/d /c exit 0</Arguments>
  </Exec></Actions>
</Task>
`;
}

export function windowsWakes(system: WakeSystem): WakeEntries {
  const { run, systemRoot } = system;
  const file = win32.join(systemRoot, 'System32', 'schtasks.exe');
  const change = async (args: readonly string[]) => (await run(file, args)).code === 0;
  return {
    method: 'task-scheduler',
    // One name, so a new time replaces the old one.
    name: () => TASK,
    async mine() {
      const { stdout } = await run(file, ['/Query', '/FO', 'CSV', '/NH']);
      const names = stdout.split(/\r?\n/).flatMap((line) => LISTED.exec(line)?.[1] ?? []);
      // A task with two triggers is listed twice.
      return [...new Set(names)];
    },
    add: (at) =>
      system.withFile(definition(at, systemRoot), (path) =>
        change(['/Create', '/TN', TASK, '/XML', path, '/F']),
      ),
    remove: (name) => change(['/Delete', '/TN', name, '/F']),
  };
}
