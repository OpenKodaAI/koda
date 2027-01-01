import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { NewRelease, Release, Releases } from '../../../scripts/release/github';

interface Kept extends Release {
  title: string;
  notes: string;
  contents: Map<string, Buffer>;
}

/** The releases of a repository in memory, with a list of everything that was changed. */
export function fakeGitHub() {
  const kept = new Map<string, Kept>();
  const changes: string[] = [];
  const attested: string[] = [];
  const of = (tag: string) => {
    const found = kept.get(tag);
    if (!found) throw new Error(`There is no release ${tag}`);
    return found;
  };
  const releases: Releases = {
    list: () =>
      [...kept.values()].map(({ tag, draft, prerelease, contents }) => ({
        ...{ tag, draft, prerelease },
        files: [...contents.keys()],
      })),
    read(tag, name) {
      const data = of(tag).contents.get(name);
      if (!data) throw new Error(`${tag} has no ${name}`);
      return data;
    },
    create({ tag, files, ...rest }: NewRelease) {
      if (kept.has(tag)) throw new Error(`There is a release ${tag}`);
      const contents = new Map(files.map((path) => [basename(path), readFileSync(path)]));
      kept.set(tag, { ...rest, tag, files: [], contents });
      changes.push(`create ${tag}`);
    },
    replace(tag, files) {
      for (const [name, text] of Object.entries(files)) {
        of(tag).contents.set(name, Buffer.from(text));
        changes.push(`${tag}/${name}`);
      }
    },
    attested(file, repository) {
      attested.push(`${basename(file)} by ${repository}`);
    },
  };
  return {
    ...{ releases, changes, attested, release: of },
    /** What a person does on the page of the draft. */
    publish: (tag: string) => {
      of(tag).draft = false;
    },
  };
}
