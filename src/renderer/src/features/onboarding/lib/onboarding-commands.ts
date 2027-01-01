import type { Landing } from '@/domain';
import { legacyRoute, newCommandKey, runCommand, type InputOf } from '@/services';

/** One starter as `createTeam` takes it: its id with the translated name and role. */
export type StarterPick = InputOf<'onboarding.createTeam'>['starters'][number];

/** The route a landing names (L26 §5.9): the DM it opened, or a page. */
export function landingPath(landing: Landing): string {
  return legacyRoute(landing.kind === 'conversation' ? `/chat/${landing.id}` : landing.path);
}

/**
 * `onboarding.complete` (L26 §5.9) and the route it lands on. A failure has already shown its
 * toast (L30 §5.4); the user still leaves onboarding, for Home.
 */
export async function completeOnboarding(skipped: boolean): Promise<string> {
  try {
    const { landing } = await runCommand('onboarding.complete', {
      skipped,
      idempotencyKey: newCommandKey(),
    });
    return landingPath(landing);
  } catch {
    return '/';
  }
}

/**
 * `onboarding.createTeam` with the names and roles in the user's language (L10 §5.10). `runKey`
 * names this onboarding run, so a second call updates the team instead of adding to it.
 */
export function createTeam(runKey: string, team: StarterPick[]): Promise<unknown> {
  if (team.length === 0) return Promise.resolve(undefined);
  return runCommand('onboarding.createTeam', { starters: team, idempotencyKey: runKey }).catch(
    () => undefined,
  );
}
