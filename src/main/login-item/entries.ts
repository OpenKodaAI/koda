/** Starts Koda in the tray (L01 §5.6). */
export const HIDDEN_FLAG = '--hidden';

/**
 * A word of `Exec` (Desktop Entry Specification): in quotes with its own escapes, `%` doubled, and
 * then once more with the escapes of every value of the file.
 */
function execWord(word: string): string {
  const quoted = `"${word.replace(/["`$\\]/g, '\\$&').replaceAll('%', '%%')}"`;
  return quoted.replaceAll('\\', '\\\\');
}

const EXEC = /^Exec\s*=.*$/m;
const execLine = (executable: string) => `Exec=${execWord(executable)} ${HIDDEN_FLAG}`;

/** `~/.config/autostart/dev.koda.app.desktop`. */
export const autostartEntry = (executable: string): string =>
  [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Koda',
    execLine(executable),
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');

/** A desktop turns an entry off by one of two lines, and leaves the file where it is. */
export const isAutostartOff = (text: string): boolean =>
  /^(?:Hidden\s*=\s*true|X-GNOME-Autostart-enabled\s*=\s*false)\s*$/im.test(text);

/** The same entry for the file that Koda is now, with what somebody else wrote into it. */
export const withExecutable = (text: string, executable: string): string =>
  EXEC.test(text) ? text.replace(EXEC, () => execLine(executable)) : autostartEntry(executable);

const xml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * `~/Library/LaunchAgents/dev.koda.app.plist`. Without `Interactive` launchd gives the app the small
 * share of a background service, and `Aqua` keeps it out of a session without a screen.
 */
export const launchAgent = (executable: string): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>dev.koda.app</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(executable)}</string>
    <string>${HIDDEN_FLAG}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
</dict>
</plist>
`;
