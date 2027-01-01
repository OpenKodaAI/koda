/** Scripts for a host: a fixed command, and everything that varies on its input (L24b §5.5). */
export {
  OUTPUT_LIMIT,
  POSIX_COMMAND,
  TAKE_TERMINAL,
  TERMINAL_COMMAND,
  runScript,
  type Exec,
  type ScriptOptions,
  type ScriptResult,
} from './run';
export { policyOf, POWERSHELL_START, WINDOWS_COMMAND, windowsLine } from './windows';
