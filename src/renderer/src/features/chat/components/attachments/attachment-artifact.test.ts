import { attachmentArtifact } from './attachment-artifact';

const at = '2026-12-10T10:00:00Z';

describe('attachmentArtifact', () => {
  it('previews office files with their source', () => {
    const sheet = attachmentArtifact(
      { name: 'q4-roadmap.xlsx', sizeBytes: 371_000, mime: 'application/octet-stream' },
      at,
      'm1-a2',
    );
    expect(sheet).toMatchObject({
      id: 'm1-a2',
      type: 'sheet',
      source: 'microsoft',
      extension: 'xlsx',
      updatedAt: at,
    });
  });

  it('maps pdf, markdown and documents', () => {
    const type = (name: string, mime = 'application/octet-stream') =>
      attachmentArtifact({ name, sizeBytes: 1, mime }, at, name)?.type;
    expect(type('brief.pdf', 'application/pdf')).toBe('pdf');
    expect(type('review.md', 'text/markdown')).toBe('markdown');
    expect(type('notes.docx')).toBe('document');
    expect(type('deck.pptx')).toBe('slides');
  });

  it('leaves out what the viewer cannot show', () => {
    expect(
      attachmentArtifact({ name: 'logs.zip', sizeBytes: 1, mime: 'application/zip' }, at, 'x'),
    ).toBeUndefined();
    expect(
      attachmentArtifact({ name: 'a.png', sizeBytes: 1, mime: 'image/png' }, at, 'y'),
    ).toBeUndefined();
  });
});
