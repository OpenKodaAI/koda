import { repository } from '../../../../../package.json';

/** The page of the repository in `package.json#repository`: the only place of this address (L26 §5.10). */
export const REPOSITORY = repository.url.replace(/^git\+/, '').replace(/\.git$/, '');

export const releaseNotes = (version: string) =>
  `${REPOSITORY}/releases/tag/v${encodeURIComponent(version)}`;

/** What a person can do when Linux gives the sandbox no user namespaces (L29 §5.1). */
export const LINUX_SANDBOX = `${REPOSITORY}/blob/main/docs/linux-sandbox.md`;
