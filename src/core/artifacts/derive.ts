import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { ArtifactContent } from '@koda/contracts/entities/artifacts';
import { readOffice, type OfficePackage } from './office';
import { VERSION_LIMIT, zipExtension, type FileType } from './file-types';
import { forbidden, readBytes } from './paths';
import type { ArtifactDeps, ArtifactFile } from './ports';
import type { PreviewWorker } from './preview';
import type { PreviewTask } from './preview-task';
import type { Row, Version } from './rows';

const INDEX_BYTES = 32_768;
export const digest = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex');
const utf8 = (data: Uint8Array) => new TextDecoder().decode(data, { stream: true });

function extract(preview: ArtifactContent) {
  switch (preview.type) {
    case 'page':
      return [preview.title, ...preview.blocks.map(blockText)].join('\n');
    case 'pdf':
    case 'document':
      return preview.pages.flatMap((page) => page.map(blockText)).join('\n');
    case 'sheet':
      return preview.sheets
        .flatMap((sheet) => [sheet.name, ...sheet.rows.map((row) => row.join(' '))])
        .join('\n');
    case 'slides':
      return preview.slides.flatMap((slide) => [slide.title, ...slide.bullets]).join('\n');
    case 'markdown':
      return preview.markdown;
    case 'code':
      return preview.code;
    case 'image':
      return '';
    case 'chart':
      return [
        preview.title,
        ...preview.labels,
        ...preview.series.map((series) => series.name),
      ].join('\n');
  }
}

type Block = Extract<ArtifactContent, { type: 'page' }>['blocks'][number];
function blockText(block: Block) {
  if ('text' in block) return block.text;
  if ('rows' in block) return block.rows.map((row) => row.join(' ')).join('\n');
  return block.items.join('\n');
}

export function converters(deps: ArtifactDeps, worker: PreviewWorker) {
  async function convert(
    file: FileType,
    title: string,
    path: string,
    bytes: Buffer,
    blobId: string,
    purpose: PreviewTask['purpose'],
    archive?: OfficePackage,
  ) {
    const task: PreviewTask = {
      type: file.type,
      title,
      purpose,
      bytes,
      src: deps.imageUrl(blobId),
    };
    if (zipExtension(file.extension)) {
      const before = await lstat(path);
      if (before.size !== bytes.length) forbidden();
      const validated = archive ?? (await readOffice(deps, path, title, before));
      if (!validated) return null;
      const { files } = validated;
      if (file.type === 'slides')
        task.slides = files.filter((entry) => entry.name.startsWith('ppt/slides/'));
    }
    return worker.run(task);
  }
  async function metadata(
    file: ArtifactFile,
    type: FileType,
    hash: string,
    archive?: OfficePackage,
  ) {
    if (type.type === 'code' || type.type === 'markdown') {
      const data = await readBytes(file, INDEX_BYTES);
      return { search_text: utf8(data), transparent: null };
    }
    const none = { search_text: '', transparent: null };
    if (file.stat.size > VERSION_LIMIT) return none;
    const bytes = await readBytes(file, VERSION_LIMIT);
    if (digest(bytes) !== hash) forbidden();
    const preview = await convert(
      type,
      basename(file.real),
      file.real,
      bytes,
      'blb_' + hash,
      'viewer',
      archive,
    ).catch(() => null);
    if (!preview) return none;
    const text = Buffer.from(extract(preview)).subarray(0, INDEX_BYTES);
    return {
      search_text: utf8(text),
      transparent: preview.type === 'image' ? Number(preview.transparent) : null,
    };
  }
  async function content(row: Row, version: Version, purpose: PreviewTask['purpose']) {
    if (!version.blob_id || version.size_bytes > VERSION_LIMIT) return null;
    const bytes = await deps.readBlob(version.blob_id, VERSION_LIMIT);
    if (bytes.length !== version.size_bytes || digest(bytes) !== version.content_hash) return null;
    return convert(
      row,
      row.title,
      deps.blobs.pathOf(version.blob_id),
      bytes,
      version.blob_id,
      purpose,
    );
  }
  return { metadata, content };
}
export type Converters = ReturnType<typeof converters>;
