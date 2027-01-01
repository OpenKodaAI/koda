import type { ChildEnvPolicy } from '../../processes';
import { BASE_ENV, PLATFORM_ENV, CONSUMER_ENV, isNeverPassed } from '../../secrets';
import { allowedAcpEnvName } from './acp';

const base = new Set<string>([
  ...BASE_ENV,
  ...(PLATFORM_ENV[process.platform] ?? []),
  ...CONSUMER_ENV['agent-cli'],
]);
export const runtimeEnvironment: ChildEnvPolicy = {
  isAllowedName(name, { owner, runtimeEnvKeys }) {
    if (owner !== 'runtime' || isNeverPassed(name)) return false;
    if (base.has(name)) return true;
    return (
      !!runtimeEnvKeys?.includes(name) &&
      (CONSUMER_ENV['copilot-rpc'].some((key) => key === name) || allowedAcpEnvName(name))
    );
  },
};
