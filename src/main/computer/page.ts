/** The two documents. They hold no script: the preload draws into them as text. */

const POLICY = "default-src 'none'; style-src 'unsafe-inline'";

const COMMON = `
:root { color-scheme: light dark; --bg: #ffffff; --fg: #1b1b1f; --soft: #5f5f68; --line: #d9d9de;
  --button: #ececf0; --main: #1b1b1f; --on-main: #ffffff; }
@media (prefers-color-scheme: dark) { :root { --bg: #18181b; --fg: #f2f2f4; --soft: #a3a3ad;
  --line: #34343a; --button: #2b2b31; --main: #f2f2f4; --on-main: #18181b; } }
* { box-sizing: border-box; margin: 0; }
body { background: var(--bg); color: var(--fg); font: 13px/1.4 system-ui, sans-serif;
  border: 1px solid var(--line); overflow: hidden; user-select: none; cursor: default; }
button { font: inherit; font-weight: 600; border: 0; border-radius: 6px; padding: 5px 12px;
  background: var(--button); color: var(--fg); }
button[data-main] { background: var(--main); color: var(--on-main); }
button:disabled { opacity: 0.5; }`;

const SIGN = `
body { height: 100vh; display: flex; align-items: center; gap: 8px; padding: 0 6px 0 12px; }
#lines { flex: 1; min-width: 0; line-height: 1.25; }
#text { display: flex; white-space: pre; }
#title, #hint { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#action { flex: none; }
#hint { color: var(--soft); font-size: 11px; }`;

const PANEL = `
body { max-height: 100vh; overflow-y: auto; }
main { display: grid; gap: 8px; padding: 14px; }
h1 { font-size: 13px; } h2 { font-size: 12px; font-weight: 400; color: var(--soft); }
p, dd { overflow-wrap: anywhere; } dl { display: grid; gap: 4px; }
dt { color: var(--soft); font-size: 12px; }
footer { display: flex; flex-wrap: wrap; gap: 8px; } [role='alert'] { font-weight: 600; }`;

function page(style: string): string {
  const html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${POLICY}"><title>Koda</title>
<style>${COMMON}${style}</style></head><body></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

export const SIGN_PAGE = page(SIGN);
export const PANEL_PAGE = page(PANEL);
/** The mark of the self-test: bright, and nothing else. */
export const MARK_PAGE = page('body { background: #ff00ff; border: 0; height: 100vh; }');
