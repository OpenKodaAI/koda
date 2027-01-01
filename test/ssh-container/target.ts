import * as z from 'zod';

const Targets = z.enum(['linux-x64', 'linux-arm64', 'linux-musl-x64', 'linux-musl-arm64']);

/**
 * The host that the containers are. `KODA_HOST_TARGET=linux-musl-x64` puts Alpine where Debian 11
 * would be, so the tests of hosts run against both (L29 AC 18). The processor is the one of this
 * computer, because a container is no emulator.
 */
export const hostTarget = Targets.parse(
  process.env['KODA_HOST_TARGET'] ?? `linux-${process.arch === 'arm64' ? 'arm64' : 'x64'}`,
);

export const isMusl = hostTarget.includes('musl');
