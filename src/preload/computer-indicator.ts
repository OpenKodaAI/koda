import { ipcRenderer } from 'electron';

/** The channels of `src/main/computer/surface.ts`. */
const TEXT = 'koda:sign-text';
const DRAWN = 'koda:sign-drawn';
const OVER = 'koda:sign-over';
const STOP = 'koda:sign-stop';

interface Words {
  title: string;
  action: string;
  stop: string;
  hint: string;
}

/** The sign of computer use (L23 §5.7). Its page has no script and gets no function. */
const named = <K extends keyof HTMLElementTagNameMap>(tag: K, id: string) =>
  Object.assign(document.createElement(tag), { id });
const lines = named('div', 'lines');
const text = named('p', 'text');
const title = named('span', 'title');
const action = named('span', 'action');
const hint = named('p', 'hint');
const button = document.createElement('button');
text.setAttribute('role', 'status');
text.append(title, action);
lines.append(text, hint);
button.type = 'button';
button.dataset['main'] = '';
// Any click stops, also one that a program made: stopping harms nobody.
button.addEventListener('click', () => {
  button.disabled = true;
  ipcRenderer.send(STOP);
});

let over = false;
window.addEventListener('mousemove', ({ clientX, clientY }) => {
  const box = button.getBoundingClientRect();
  const now =
    clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom;
  if (now === over) return;
  over = now;
  ipcRenderer.send(OVER, over);
});
document.addEventListener('mouseleave', () => {
  if (!over) return;
  over = false;
  ipcRenderer.send(OVER, false);
});

ipcRenderer.on(TEXT, (_event, words: Words) => {
  title.textContent = words.title;
  // A long name of the agent is cut, and what it does is not.
  action.textContent = words.action ? ` · ${words.action}` : '';
  text.title = text.textContent;
  hint.textContent = words.hint;
  button.textContent = words.stop;
  if (!lines.isConnected) document.body.append(lines, button);
  ipcRenderer.send(DRAWN);
});
