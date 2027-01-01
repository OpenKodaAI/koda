import type { OnboardingStatus, User } from '@koda/contracts/entities/profile';
import type { Principal } from '@koda/contracts/principal';
import type { SettingsAll } from '@koda/contracts/rpc/settings';
import { KodaError } from '../../kernel';
import type { SettingsService } from '../../settings';
import type { Implementer, MaybePromise } from './shared';

/**
 * Package P5 (L26): `settings.*`, `profile.*`, `onboarding.status`, `onboarding.complete`,
 * `app.about`, `app.revealPath`, `app.chooseFolder`. `all`, `onboardingStatus` and `profile` are
 * also `system.boot`'s `settings`, `onboarding` and `profile` parts.
 */
export interface SettingsFacade extends Omit<
  SettingsService,
  | 'settings'
  | 'profileReader'
  | 'importLegacyFromHost'
  | 'setLeadAgentId'
  | 'setTogether'
  | 'syncLoginItem'
  | 'holdShortcut'
  | 'all'
  | 'onboardingStatus'
  | 'profile'
> {
  /** `settings.all` for `principal` (device keys are per principal, L26 §5.1). */
  all(principal: Principal): MaybePromise<SettingsAll>;
  /** `onboarding.status`. */
  onboardingStatus(): MaybePromise<OnboardingStatus>;
  /** `profile.get`. */
  profile(): MaybePromise<User>;
}

/** Without a composed settings module every procedure answers `rpc.not_found`. */
function need(settings: SettingsFacade | undefined): SettingsFacade {
  if (!settings) throw new KodaError('rpc.not_found', { detail: 'settings module not composed' });
  return settings;
}

export function settingsRoutes(os: Implementer, facade: SettingsFacade | undefined) {
  // compose always builds the facade; `need` only narrows the type for the handlers.
  const lazy = () => need(facade);
  return {
    settings: {
      all: os.settings.all.handler(({ context }) => lazy().all(context.principal)),
      set: os.settings.set.handler(({ input, context }) => lazy().set(input, context.principal)),
      reset: os.settings.reset.handler(({ input, context }) =>
        lazy().reset(input, context.principal),
      ),
      shortcuts: os.settings.shortcuts.handler(({ context }) =>
        lazy().shortcuts(context.principal),
      ),
      setShortcut: os.settings.setShortcut.handler(({ input, context }) =>
        lazy().setShortcut(input, context.principal),
      ),
      importLegacy: os.settings.importLegacy.handler(({ input }) => lazy().importLegacy(input)),
      legacyReview: os.settings.legacyReview.handler(() => lazy().legacyReview()),
      dismissLegacyReview: os.settings.dismissLegacyReview.handler(({ input }) =>
        lazy().dismissLegacyReview(input),
      ),
    },
    profile: {
      get: os.profile.get.handler(() => lazy().profile()),
      update: os.profile.update.handler(({ input }) => lazy().updateProfile(input)),
      clearAvatar: os.profile.clearAvatar.handler(() => lazy().clearAvatar()),
    },
    onboarding: {
      status: os.onboarding.status.handler(() => lazy().onboardingStatus()),
      complete: os.onboarding.complete.handler(({ input }) => lazy().completeOnboarding(input)),
    },
    app: {
      about: os.app.about.handler(({ context }) => lazy().about(context.principal)),
      revealPath: os.app.revealPath.handler(({ input }) => lazy().revealPath(input)),
      chooseFolder: os.app.chooseFolder.handler(({ input }) => lazy().chooseFolder(input)),
    },
  };
}
