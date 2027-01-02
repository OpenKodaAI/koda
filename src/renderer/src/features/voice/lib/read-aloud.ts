import { useSyncExternalStore } from 'react';

/**
 * A voice of the system reads a message (L14 §5.5) when no connected model does. Only voices that
 * run on the computer are used: a remote one sends the text to its vendor.
 */
const engine = () => (typeof speechSynthesis === 'undefined' ? undefined : speechSynthesis);
const localVoices = () =>
  engine()
    ?.getVoices()
    .filter((voice) => voice.localService) ?? [];

function voiceFor(locale: string) {
  const voices = localVoices();
  const language = locale.slice(0, 2).toLowerCase();
  const own = voices.filter((voice) => voice.lang.toLowerCase().startsWith(language));
  return (
    own.find((voice) => voice.lang === locale) ??
    own[0] ??
    voices.find((voice) => voice.default) ??
    voices[0]
  );
}

/** The words of a message, without the signs that only an eye needs. */
export function spokenWords(markdown: string): string {
  return markdown
    .replace(/^\s*(```|~~~).*$/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?)/gm, '')
    .replace(/^\s*\|?[\s:|-]*-{3,}[\s:|-]*$/gm, '')
    .replace(/\|/g, ', ')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|\s)[*_](\S[^*_]*)[*_](?=\W|$)/g, '$1$2')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

let reading: string | undefined;
const listeners = new Set<() => void>();
function set(next: string | undefined) {
  if (reading === next) return;
  reading = next;
  for (const listener of listeners) listener();
}

export function stopReading() {
  if (reading === undefined) return;
  set(undefined);
  engine()?.cancel();
}

export function readAloud(id: string, markdown: string, locale: string) {
  const voice = voiceFor(locale);
  const text = spokenWords(markdown);
  stopReading();
  if (!voice || !text) return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  const done = () => {
    if (reading === id) set(undefined);
  };
  utterance.addEventListener('end', done);
  utterance.addEventListener('error', done);
  set(id);
  engine()?.speak(utterance);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
/** The id of what is being read. */
export const useReading = () => useSyncExternalStore(subscribe, () => reading);

/** The list of the voices comes after the page (`voiceschanged`). */
const voicesChange = (listener: () => void) => {
  const voices = engine();
  voices?.addEventListener('voiceschanged', listener);
  return () => voices?.removeEventListener('voiceschanged', listener);
};
export const useSystemVoice = (locale: string): string | undefined =>
  useSyncExternalStore(voicesChange, () => voiceFor(locale)?.name);
