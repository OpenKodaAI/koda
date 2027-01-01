import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { inSightRows } from './in-sight';
import { settingsIndex } from './settings-index';

it('R5810: every row in sight exists and has its words in both languages', () => {
  const ids = new Set(settingsIndex.map(({ id }) => id));
  for (const id of inSightRows) {
    expect(ids).toContain(id);
    for (const { rows } of [en, pt])
      expect((rows as Record<string, { description?: string }>)[id]?.description, id).toBeTruthy();
  }
});
