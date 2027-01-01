import type { BuildManifest } from '@koda/contracts/build-manifest';
import { ownAppImage, type AppImageEnv } from '../app-image';

export type Mode = 'install' | 'notify';
export interface UpdatableBuild {
  mode: Mode;
  publicKey: string;
  manifest: BuildManifest;
  /** Linux in install mode: the file that is this app. */
  appImage?: string;
}

export interface Running {
  manifest: BuildManifest | undefined;
  env: AppImageEnv;
  execPath: string;
}

/**
 * How this build is updated: what its manifest says and never a guess (L29 §5.5). Undefined for a build
 * of a developer. The `deb` holds the same files as the AppImage, so there the question is which of
 * them runs.
 */
export function updatable({ manifest, env, execPath }: Running): UpdatableBuild | undefined {
  if (!manifest || manifest.updateMode === 'off' || !manifest.releasePublicKey) return undefined;
  const build = { manifest, publicKey: manifest.releasePublicKey };
  if (manifest.platform !== 'linux' || manifest.updateMode === 'notify')
    return { ...build, mode: manifest.updateMode };
  const appImage = ownAppImage(env, execPath);
  return appImage ? { ...build, mode: 'install', appImage } : { ...build, mode: 'notify' };
}
