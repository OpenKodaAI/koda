import { MANAGED_RUNTIMES, type ManagedRuntime } from '@koda/contracts/views/hosts';
import { hostTargetOf, type BundleTarget, type HostRow, type RuntimePin } from '../../hosts';
import { managedRuntimePin, type RuntimeTarget } from '../../mcp';

/** The runtimes that this version pins, for the platform of a host (L24b §5.34, L29 §5.10). */

type Capabilities = NonNullable<HostRow['capabilities']>;
const ON_WINDOWS: Readonly<Record<string, RuntimeTarget['arch']>> = {
  amd64: 'x64',
  arm64: 'arm64',
};

function targetOf(
  target: BundleTarget,
  capabilities: Partial<Pick<Capabilities, 'arch' | 'osVersion'>> | null,
): RuntimeTarget | undefined {
  if (target.startsWith('win32')) {
    // The Koda of a Windows host is always the one for x64. A runtime is one of its processor.
    const arch = ON_WINDOWS[capabilities?.arch?.toLowerCase() ?? ''];
    return arch && { os: 'win32', arch };
  }
  const [, os, arch] = /^(darwin|linux-musl|linux)-(x64|arm64)$/.exec(target) ?? [];
  return os && arch
    ? {
        ...{ os: os as RuntimeTarget['os'], arch: arch as RuntimeTarget['arch'] },
        macOSVersion: capabilities?.osVersion,
      }
    : undefined;
}

/** Undefined where none runs, as on a macOS before 13. */
export function hostRuntimePin(
  kind: ManagedRuntime,
  target: BundleTarget,
  capabilities: Parameters<typeof targetOf>[1],
): RuntimePin | undefined {
  const there = targetOf(target, capabilities);
  if (!there) return undefined;
  try {
    const { version, bytes: size, sha256, url, mirrorUrl } = managedRuntimePin(kind, there);
    return { kind, version, size, sha256, url, mirrorUrl };
  } catch {
    return undefined;
  }
}

/** What the consent of a person names. */
export function offeredRuntimes({ capabilities }: Pick<HostRow, 'capabilities'>) {
  if (!capabilities) return [];
  const { os, arch, glibc, platform } = capabilities;
  const target = platform === 'windows' ? 'win32-x64' : hostTargetOf(os, arch, glibc !== undefined);
  return MANAGED_RUNTIMES.flatMap((kind) => {
    const pin = target ? hostRuntimePin(kind, target, capabilities) : undefined;
    if (!pin) return [];
    const { version, url, size: bytes } = pin;
    return [{ kind, version, url, bytes, directory: `~/.koda/runtime/${kind}-${version}` }];
  });
}
