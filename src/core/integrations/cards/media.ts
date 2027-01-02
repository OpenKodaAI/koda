import type { Item } from './ports';
import { fields, web } from './values';

/** What a service for pictures, video, sound and models answered with. */

type Media = NonNullable<Item['media']>;
const ENDINGS: readonly (readonly [Media, RegExp])[] = [
  ['image', /\.(?:png|jpe?g|webp|gif|avif|svg)$/i],
  ['video', /\.(?:mp4|webm|mov|m4v)$/i],
  ['audio', /\.(?:mp3|wav|m4a|ogg|flac)$/i],
  ['model', /\.(?:glb|gltf|fbx|obj|usdz|stl|blend)$/i],
];
const KINDS: Readonly<Record<string, Media>> = {
  image: 'image',
  photo: 'image',
  video: 'video',
  audio: 'audio',
  music: 'audio',
  model: 'model',
  '3d': 'model',
  model3d: 'model',
};

function byEnding(url: string): Media | undefined {
  const { pathname } = new URL(url);
  return ENDINGS.find(([, ending]) => ending.test(pathname))?.[0];
}

/** The addresses in a record, the nearer ones first. */
function addresses(record: unknown): string[] {
  const found: string[] = [];
  let level: unknown[] = [record];
  for (let depth = 0; depth < 4 && level.length > 0 && found.length < 50; depth++) {
    const next: unknown[] = [];
    for (const value of level) {
      const url = web(value);
      if (url) found.push(url);
      else if (Array.isArray(value)) next.push(...(value.slice(0, 20) as unknown[]));
      else next.push(...Object.values(fields(value) ?? {}).slice(0, 50));
    }
    level = next;
  }
  return found;
}

export function mediaOf(
  record: unknown,
  known: string | undefined,
): Pick<Item, 'media' | 'url' | 'remoteImage'> {
  const urls = addresses(record);
  const top = fields(record) ?? {};
  const said = [top['media_type'], top['type'], known].flatMap((value) =>
    typeof value === 'string' ? (KINDS[value.toLowerCase()] ?? []) : [],
  )[0];
  const made = urls.flatMap((url) => {
    const media = byEnding(url);
    return media ? [{ url, media }] : [];
  });
  // A video comes with a picture of it, so the picture does not say what it is.
  const main = made.find(({ media }) => media !== 'image') ?? made[0];
  const media = said ?? main?.media;
  const picture = made.find(
    (one) => one.media === 'image' && !/\.svg$/i.test(new URL(one.url).pathname),
  );
  const file = made.find((one) => one.media === media) ?? main;
  return {
    ...(media ? { media } : {}),
    ...(file ? { url: file.url } : {}),
    ...(picture ? { remoteImage: { url: picture.url, host: new URL(picture.url).hostname } } : {}),
  };
}
