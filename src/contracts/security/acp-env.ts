import { BASE_ENV, PLATFORM_ENV } from './child-env';
import { CONSUMER_ENV, isNeverPassed } from './consumer-env';

export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const reservedNames = new Set(
  [...BASE_ENV, ...Object.values(PLATFORM_ENV).flat(), ...Object.values(CONSUMER_ENV).flat()].map(
    (name) => name.toUpperCase(),
  ),
);
export function allowedAcpEnvName(name: string) {
  const upper = name.toUpperCase();
  return (
    ENV_NAME.test(name) &&
    !(
      isNeverPassed(upper) ||
      reservedNames.has(upper) ||
      /^(?:PROMPT_COMMAND|KODA_|LD_|DYLD_|NODE_|PYTHON|BASH_|ENV$|GIT_|RUBY|BUNDLE_|PERL|XDG_|NPM_|__PROTO__|SHELLOPTS|ZDOTDIR|BUN_)/.test(
        upper,
      )
    )
  );
}
