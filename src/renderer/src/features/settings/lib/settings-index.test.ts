import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import {
  filterSettings,
  linkedSection,
  normalize,
  rowsAbsentOn,
  settingsIndex,
  settingsSections,
} from './settings-index';

/** Resolves a dotted key in a locale bundle, like i18next does. */
const translator = (bundle: unknown) => (key: string) =>
  String(
    key
      .split('.')
      .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], bundle) ?? '',
  );

describe('settings index', () => {
  it('has unique row ids and texts for every row in both languages', () => {
    const ids = settingsIndex.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const bundle of [en, pt]) {
      const t = translator(bundle);
      for (const entry of settingsIndex) {
        expect(t(`rows.${entry.id}.label`)).not.toBe('');
        expect(t(`groups.${entry.group}`)).not.toBe('');
      }
      for (const section of settingsSections) {
        expect(t(`sections.${section}`)).not.toBe('');
        // Its line in the quick search.
        expect(t(`commands.section.${section}`)).not.toBe('');
      }
    }
  });
});

describe('filterSettings', () => {
  const t = translator(en);

  it('returns every row for an empty query', () => {
    expect(filterSettings(settingsIndex, '  ', t).size).toBe(settingsIndex.length);
  });

  it('matches labels and descriptions across sections', () => {
    const hits = filterSettings(settingsIndex, 'commit', t);
    expect(hits.has('coAuthor')).toBe(true);
    expect(hits.has('theme')).toBe(false);
  });

  it('finds the Git profiles by what they hold', () => {
    for (const word of ['profile', 'account', 'author', 'sign', 'GitHub', 'GitLab']) {
      expect(filterSettings(settingsIndex, word, t).has('gitProfiles')).toBe(true);
    }
    for (const word of ['perfil', 'conta', 'autor', 'assinatura', 'GitLab']) {
      expect(filterSettings(settingsIndex, word, translator(pt)).has('gitProfiles')).toBe(true);
    }
  });

  it('matches section titles and requires every word', () => {
    expect(filterSettings(settingsIndex, 'privacy', t).has('crashReports')).toBe(true);
    expect(filterSettings(settingsIndex, 'reduce motion', t)).toEqual(new Set(['reduceMotion']));
  });

  it('ignores case and accents', () => {
    const hits = filterSettings(settingsIndex, 'NOTIFICACOES', translator(pt));
    expect(hits.has('needsYou')).toBe(true);
    expect(normalize('Ação')).toBe('acao');
  });

  it('is empty when nothing matches', () => {
    expect(filterSettings(settingsIndex, 'zzz-nothing', t).size).toBe(0);
  });
});

describe('linkedSection', () => {
  it('goes to a section below the first, and not away from the top of the page itself', () => {
    expect(linkedSection('git')).toBe('git');
    expect(linkedSection('automations')).toBe('automations');
    expect(linkedSection('general')).toBeUndefined();
    expect(linkedSection('profile')).toBeUndefined();
  });
});

describe('rowsAbsentOn', () => {
  it('R5871: offers the translucent frame only where the system draws one', () => {
    expect(rowsAbsentOn('desktop', true).has('translucentFrame')).toBe(false);
    for (const target of ['desktop', 'web', 'pwa'] as const)
      expect(rowsAbsentOn(target, false).has('translucentFrame')).toBe(true);
  });
});
