import {
  filesToAttachments,
  imageGrid,
  pastedFiles,
  revokeAttachmentUrls,
  splitAttachments,
} from './attachments';

const file = (name: string, type: string, size = 10) => ({ name, type, size });

describe('attachments', () => {
  it('gives images a preview url and names unnamed pastes', () => {
    const created: string[] = [];
    const result = filesToAttachments(
      [file('', 'image/png', 2048), file('notes.pdf', 'application/pdf'), file('', 'image/jpeg')],
      (f) => {
        const url = `blob:${f.type}`;
        created.push(url);
        return url;
      },
    );
    expect(result.map((a) => a.name)).toEqual([
      'pasted-image-1.png',
      'notes.pdf',
      'pasted-image-3.jpg',
    ]);
    expect(result[0]).toMatchObject({ sizeBytes: 2048, mime: 'image/png', url: 'blob:image/png' });
    expect(result[1]?.url).toBeUndefined();
    expect(created).toHaveLength(2);
  });

  it('splits previewable images from other files', () => {
    const { images, files } = splitAttachments([
      { name: 'a.png', sizeBytes: 1, mime: 'image/png', url: 'data:image/png;base64,' },
      { name: 'b.xlsx', sizeBytes: 1, mime: 'application/vnd.ms-excel' },
      { name: 'c.png', sizeBytes: 1, mime: 'image/png' },
    ]);
    expect(images.map((a) => a.name)).toEqual(['a.png']);
    expect(files.map((a) => a.name)).toEqual(['b.xlsx', 'c.png']);
  });

  it('lays images out as one large image or a grid with a +N tile', () => {
    expect(imageGrid(1)).toEqual({ columns: 1, tiles: 1, extra: 0 });
    expect(imageGrid(2)).toEqual({ columns: 2, tiles: 2, extra: 0 });
    expect(imageGrid(3)).toEqual({ columns: 3, tiles: 3, extra: 0 });
    expect(imageGrid(4)).toEqual({ columns: 2, tiles: 4, extra: 0 });
    expect(imageGrid(7)).toEqual({ columns: 2, tiles: 4, extra: 3 });
  });

  it('revokes only object urls', () => {
    const revoke = vi.fn();
    revokeAttachmentUrls(
      [
        { name: 'a', sizeBytes: 0, mime: 'image/png', url: 'blob:1' },
        { name: 'b', sizeBytes: 0, mime: 'image/png', url: 'data:image/png;base64,' },
        { name: 'c', sizeBytes: 0, mime: 'text/plain' },
      ],
      revoke,
    );
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith('blob:1');
  });

  it('attaches pasted files unless the clipboard also has plain text', () => {
    const files = [file('image.png', 'image/png'), file('two.png', 'image/png')];
    expect(pastedFiles({ files, types: ['Files'] })).toHaveLength(2);
    expect(pastedFiles({ files, types: ['Files', 'text/plain', 'text/html'] })).toEqual([]);
    expect(pastedFiles({ files: [], types: ['text/plain'] })).toEqual([]);
  });
});

it('L14 §5.4: only accepts raster previews from the local blob service, never arbitrary URLs', () => {
  const file = {
    name: 'diagram.svg',
    mime: 'image/svg+xml',
    sizeBytes: 123,
    url: 'https://outside.invalid/page.svg',
  };
  expect(splitAttachments([file]).images).toEqual([]);
  const blobId = 'blb_' + 'a'.repeat(64);
  expect(splitAttachments([{ ...file, url: undefined, blobId }]).images).toHaveLength(1);
});
