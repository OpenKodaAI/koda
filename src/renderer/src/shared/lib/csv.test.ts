import { describe, expect, it } from 'vitest';
import { csvLine } from './csv';

describe('csvLine', () => {
  it('puts what a comma, a quote or a line break would break into quotes', () => {
    expect(csvLine(['a', 'b, c', 'say "hi"', 'two\nlines', ''])).toBe(
      'a,"b, c","say ""hi""","two\nlines",\r\n',
    );
  });

  it('makes text of what a spreadsheet would run', () => {
    expect(csvLine(['=1+1', '+a', '-a', '@a', '\ta'])).toBe("'=1+1,'+a,'-a,'@a,'\ta\r\n");
  });
});
