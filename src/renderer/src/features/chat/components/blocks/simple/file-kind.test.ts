import { fileBrand, fileKind, formatLabel, middleTruncate } from './file-kind';

describe('file helpers', () => {
  it('detects kinds from mime and extension', () => {
    expect(fileKind('application/pdf', 'a.pdf')).toBe('pdf');
    expect(fileKind('image/png', 'a.png')).toBe('image');
    expect(fileKind('text/csv', 'a.csv')).toBe('sheet');
    expect(fileKind('application/octet-stream', 'plans.ts')).toBe('code');
    expect(fileKind('application/x-unknown', 'blob')).toBe('other');
    expect(fileKind('application/octet-stream', 'deck.pptx')).toBe('slides');
    expect(fileKind('application/octet-stream', 'brief.docx')).toBe('doc');
  });

  it('marks Office and Workspace files with their product', () => {
    expect(fileBrand('application/octet-stream', 'q4-roadmap.xlsx')).toBe('excel');
    expect(
      fileBrand('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'brief'),
    ).toBe('word');
    expect(fileBrand('application/octet-stream', 'plan.gslides')).toBe('google-slides');
    expect(fileBrand('application/pdf', 'a.pdf')).toBeUndefined();
    expect(formatLabel('q4-roadmap.xlsx')).toBe('XLSX');
    expect(formatLabel('README')).toBe('');
  });

  it('middle-truncates long names and keeps the extension', () => {
    expect(middleTruncate('short.pdf')).toBe('short.pdf');
    const out = middleTruncate('pricing-page-qa-checklist-final-v2.pdf', 24);
    expect(out).toHaveLength(24);
    expect(out.endsWith('-v2.pdf')).toBe(true);
    expect(out).toContain('…');
  });
});
