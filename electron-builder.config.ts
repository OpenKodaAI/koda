import process from 'node:process';
import type { Configuration } from 'electron-builder';
import { afterPack, beforePack } from './scripts/package/hooks.ts';
import { NAMES } from './scripts/package/layout.ts';
import { LEFT_OUT } from './scripts/package/left-out.ts';
import { macSigning, windowsSigning } from './scripts/package/signing.ts';
import { trackOf } from './scripts/package/track.ts';
import { updater } from './scripts/package/updater.ts';

/**
 * The packages of Koda (L29 §5.1). electron-builder does not look for a file with this name, so
 * `pnpm package` names it. Without the variables of a signed track nothing is signed (§5.4).
 */
const mark = (platform: 'darwin' | 'win32') =>
  trackOf(platform, process.env) === 'signed' ? '' : '-unsigned';
const linux = 'scripts/package/linux';
const icon = 'scripts/package/icon';

const configuration = (): Configuration => ({
  appId: 'dev.koda.app',
  productName: NAMES.product,
  protocols: [{ name: 'Koda', schemes: ['koda'] }],
  directories: { output: 'release' },
  beforePack,
  afterPack,
  // Every native module has a build for its N-API version, which Electron takes as it is (R5264).
  npmRebuild: false,
  files: ['out/{main,preload,renderer}/**', 'package.json', ...LEFT_OUT],
  asar: true,
  ...updater(import.meta.dirname),
  asarUnpack: [
    '**/*.node',
    // What these packages load or start besides their addon.
    '**/node_modules/sqlite-vec*/**',
    '**/node_modules/node-pty/**',
    '**/node_modules/onnxruntime-node/**',
    '**/node_modules/robotjs/prebuilds/**',
    '**/node_modules/@img/**',
    '**/node_modules/@vscode/ripgrep-*/bin/**',
    '**/node_modules/@anthropic-ai/sandbox-runtime/vendor/**',
    '**/node_modules/ssh2/util/**',
  ],
  extraResources: [
    { from: 'resources', to: 'resources', filter: ['**/*', '!build-manifest*'] },
    { from: 'out/package/${platform}-${arch}', to: 'resources' },
  ],
  mac: {
    icon: `${icon}/icon-mac.png`,
    target: ['dmg', 'zip'],
    category: 'public.app-category.developer-tools',
    minimumSystemVersion: '13.0',
    artifactName: `\${productName}-\${version}-mac-\${arch}${mark('darwin')}.\${ext}`,
    extendInfo: {
      NSMicrophoneUsageDescription: 'Koda uses the microphone when you dictate a message.',
      NSLocalNetworkUsageDescription:
        'Koda uses the local network for your phone and for hosts that you connect to.',
    },
    ...macSigning(process.env),
  },
  win: { icon: `${icon}/icon.png`, target: ['nsis'], ...windowsSigning(process.env) },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowElevation: false,
    packElevateHelper: false,
    allowToChangeInstallationDirectory: true,
    differentialPackage: true,
    include: 'scripts/package/windows/installer.nsh',
    artifactName: `\${productName}-Setup-\${version}-\${arch}${mark('win32')}.\${ext}`,
  },
  linux: {
    icon: `${icon}/icon.png`,
    target: ['AppImage', 'deb'],
    executableName: NAMES.executable,
    category: 'Development',
    maintainer: 'The Koda contributors',
    // Each format has its own words for a processor: `x86_64` and `amd64`, `arm64` and `arm64`.
    artifactName: '${productName}-${version}-${arch}.${ext}',
    syncDesktopName: true,
  },
  // gzip is above the size budget. The tool that electron-builder takes without this line knows no
  // zstd and says nothing, and its AppImage needs a library that Ubuntu 24.04 does not have.
  toolsets: { appimage: '1.0.3' },
  appImage: { compression: 'zstd' },
  deb: {
    afterInstall: `${linux}/after-install.tpl`,
    afterRemove: `${linux}/after-remove.tpl`,
    appArmorProfile: `${linux}/apparmor-profile.tpl`,
    synopsis: 'Desktop workspace for a team of AI agents',
    // `bubblewrap` and `socat` are the sandbox of commands (R5782). The last one is the default.
    recommends: ['bubblewrap', 'socat', 'libappindicator3-1'],
    fpm: [`--before-remove=${linux}/before-remove.sh`],
  },
});
export default configuration;
