/**
 * Whether the text of a link names a host other than the one it opens (L03 §5.10, R4743).
 *
 * With a scheme or `www.` it is plain. Without one a word counts when it has the shape of an
 * address: a host with a path anywhere in the text, or a host that is the whole text. The endings are a
 * closed list, because `README.md`, `node.js` and `Object.is` have the same shape.
 */

const ENDINGS = 'com net org edu gov mil int io dev app ai co me tv xyz cloud';
const COUNTRIES =
  'uk de fr br us eu ca au jp cn ru nl es ch se pt kr mx ar cl cz dk fi gr hu ie il nz ro tr ua za';
/** Endings that are also words of code. They count with a path only. */
const WITH_PATH =
  'info biz online site shop store blog tech bank page link news wiki pro at be in is it no to';

const list = (...words: string[]) => new Set(words.join(' ').split(' '));
const ALONE = list(ENDINGS, COUNTRIES);
const ANY = list(ENDINGS, COUNTRIES, WITH_PATH);

const SHAPE = /^((?:[\p{L}\p{N}_-]+\.)+([\p{L}\p{N}-]+))(:\d{1,5})?(?=$|[/?#])/u;
const IP = /^\d{1,3}(\.\d{1,3}){3}$/;

const hostOf = (address: string) =>
  URL.canParse(address) ? new URL(address).host || undefined : undefined;

function bareHost(word: string, whole: boolean): string | undefined {
  const [address, host, ending, port] = SHAPE.exec(word) ?? [];
  if (!address || !host || !ending) return undefined;
  const more = port !== undefined || word.length > address.length;
  if (!more && !whole) return undefined;
  const known = IP.test(host) ? more : (more ? ANY : ALONE).has(ending === 'COM' ? 'com' : ending);
  return known ? hostOf(`https://${address}`) : undefined;
}

/** Every host that the text names. */
function displayedHosts(label: string): string[] {
  const words = label
    .normalize('NFKC')
    // Characters without a width would hide the shape.
    .replace(/\p{Cf}/gu, '')
    .split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}./]+|[^\p{L}\p{N}/]+$/gu, ''))
    .filter(Boolean);
  return words.flatMap((word) => {
    const address = /^(www\.|\/\/)/i.test(word) ? `https://${word.replace(/^\/\//, '')}` : word;
    return hostOf(address) ?? bareHost(word, words.length === 1) ?? [];
  });
}

const plain = (host: string) => host.replace(/^www\./, '');

export function namesOtherHost(label: string, href: string): boolean {
  const target = URL.canParse(href) ? plain(new URL(href).host) : undefined;
  return displayedHosts(label).some((host) => plain(host) !== target);
}
