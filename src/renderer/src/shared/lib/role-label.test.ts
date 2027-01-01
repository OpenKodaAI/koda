import { i18n, initI18n } from '@/shared/i18n';
import { roleLabel } from './role-label';

describe('roleLabel', () => {
  beforeAll(() => initI18n({}, 'en'));
  afterEach(() => i18n.changeLanguage('en'));

  it('translates the roles of the built-in agents', async () => {
    await i18n.changeLanguage('pt-BR');
    expect(roleLabel('Team lead')).toBe('Líder do time');
    expect(roleLabel('CI watch')).toBe('Monitor de CI');
  });

  it('keeps built-in roles as written in English', () => {
    expect(roleLabel('Team lead')).toBe('Team lead');
  });

  it('shows a role someone typed as it was typed', async () => {
    await i18n.changeLanguage('pt-BR');
    expect(roleLabel('Growth hacker')).toBe('Growth hacker');
    expect(roleLabel('')).toBe('');
  });
});
