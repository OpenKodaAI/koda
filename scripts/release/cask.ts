/** The pull request that gives Homebrew a new version of the Mac app (L29 §5.4). */
import { gh as realGh } from './github.ts';

export interface CaskInput {
  /** `SHA256SUMS` of the published release. */
  sums: string;
  version: string;
  /** `owner/name` of the repository of Koda. */
  repository: string;
}

/** The cask, or undefined when this version has no file for both processors. */
export function cask({ sums, version, repository }: CaskInput): string | undefined {
  const zip = (arch: string) => {
    const [, sha256, mark = ''] =
      new RegExp(
        `^([0-9a-f]{64})  Koda-${version.replaceAll('.', '\\.')}-mac-${arch}((?:-unsigned)?(?:-preview)?)\\.zip$`,
        'm',
      ).exec(sums) ?? [];
    return sha256 ? { sha256, mark } : undefined;
  };
  const [arm, intel] = [zip('arm64'), zip('x64')];
  // The name in a cask differs by the processor alone.
  if (!arm || !intel || arm.mark !== intel.mark) return undefined;
  const unsigned = arm.mark.includes('-unsigned');
  return `cask "koda" do
  arch arm: "arm64", intel: "x64"

  version "${version}"
  sha256 arm:   "${arm.sha256}",
         intel: "${intel.sha256}"

  url "https://github.com/${repository}/releases/download/v#{version}/Koda-#{version}-mac-#{arch}${arm.mark}.zip"
  name "Koda"
  desc "Workspace for a team of AI agents"
  homepage "https://github.com/${repository}"

  depends_on macos: ">= :ventura"

  app "Koda.app"
${
  unsigned
    ? `
  caveats <<~EOS
    Koda is not signed by Apple, so macOS refuses the first start. Open System Settings,
    Privacy & Security, and choose "Open Anyway", or run:
      xattr -dr com.apple.quarantine #{appdir}/Koda.app
  EOS
`
    : ''
}end
`;
}

/** Writes the cask on a branch of its own and asks for a review. `gh` has the token of the tap. */
export function propose(tap: string, version: string, text: string, gh = realGh): string {
  const json = (args: string[], body?: object): unknown =>
    JSON.parse(
      gh(
        ['api', ...args, ...(body ? ['--input', '-'] : [])],
        body && JSON.stringify(body),
      ).toString(),
    );
  const field = (value: unknown, name: string): string => {
    const found = value !== null && typeof value === 'object' && Reflect.get(value, name);
    if (typeof found !== 'string') throw new Error(`GitHub said nothing about ${name}`);
    return found;
  };
  const main = field(json([`repos/${tap}`]), 'default_branch');
  const head = json([`repos/${tap}/git/ref/heads/${main}`]) as { object?: unknown };
  const branch = `koda-${version}`;
  json([`repos/${tap}/git/refs`], {
    ref: `refs/heads/${branch}`,
    sha: field(head.object, 'sha'),
  });
  const path = 'Casks/koda.rb';
  const listed = json([`repos/${tap}/contents/Casks`]) as { name?: string; sha?: string }[];
  const old = listed.find(({ name }) => name === 'koda.rb')?.sha;
  json([`repos/${tap}/contents/${path}`, '--method', 'PUT'], {
    ...{ message: `koda ${version}`, branch, content: Buffer.from(text).toString('base64') },
    ...(old ? { sha: old } : {}),
  });
  const title = `koda ${version}`;
  const made = json([`repos/${tap}/pulls`], { title, head: branch, base: main, body: title });
  return field(made, 'html_url');
}
