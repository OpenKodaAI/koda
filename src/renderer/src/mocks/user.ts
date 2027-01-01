import type { Preferences, User } from '@/domain';

export const currentUser: User = {
  id: 'user-1',
  name: 'Maya Costa',
  email: 'maya@acme.dev',
  initials: 'MC',
};

export const defaultPreferences: Preferences = {
  theme: 'dark',
  density: 'comfortable',
  locale: 'en',
  reduceMotion: false,
  animateMascots: true,
  usageDisplay: 'used',
  statusBarDetail: 'detailed',
  sendWith: 'enter',
  notifications: { needsYou: true, finished: true, failed: true, mentions: true, sounds: false },
  telemetry: false,
};
