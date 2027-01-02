/** Program names that several checks of a line share (L09 §5.7.4). */

/** POSIX shells whose `-c` string is parsed. */
export const POSIX_SHELLS = new Set([
  'sh',
  'bash',
  'rbash',
  'zsh',
  'dash',
  'ksh',
  'mksh',
  'ash',
  'yash',
]);

/** Programs that run what is piped into them: shells and script interpreters. */
export const PIPE_RUNNERS =
  /^(sh|bash|zsh|dash|ksh|mksh|fish|csh|tcsh|ash|busybox|python[0-9.]*|perl[0-9.]*|ruby[0-9.]*|node(js)?|php[0-9.]*|deno|bun|lua[0-9.]*|tclsh|osascript|pwsh|powershell|iex|invoke-expression)$/;
