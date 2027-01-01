import { languageFromPath, syntaxColor } from './highlight';

describe('syntax highlighting', () => {
  it('swaps theme colours that miss AA on diff rows for a token', () => {
    expect(syntaxColor('#66707B', 'light')).toBe('var(--color-fg-muted)');
    expect(syntaxColor('#66707b', 'dark')).toBe('#66707b');
    expect(syntaxColor('#0349b4', 'light')).toBe('#0349b4');
    expect(syntaxColor(undefined, 'light')).toBeUndefined();
  });

  it('reads the language from the file extension', () => {
    expect(languageFromPath('src/a.tsx')).toBe('tsx');
    expect(languageFromPath('README')).toBe('text');
  });
});
