import { it, expect } from 'vitest';
import { attachmentWarning } from './attachment-warning';
it('L14 §5.4: degrades only beyond the four native PDF limits or without a verified page count', () => {
  const pdf = { name: 'p.pdf', mime: 'application/pdf', sizeBytes: 32_000_000, pageCount: 100 };
  const pdfModel = { input: ['pdf'] as ['pdf'] };
  expect(attachmentWarning(pdf, pdfModel)).toBeUndefined();
  for (const delta of [
    { pageCount: 101 },
    { pageCount: 0 },
    { sizeBytes: 32_000_001 },
    { pageCount: undefined },
  ])
    expect(attachmentWarning({ ...pdf, ...delta }, pdfModel)).toBe('pdf');
  for (const pdfLimits of [
    { maxPages: 99, maxBytes: 32_000_000 },
    { maxPages: 100, maxBytes: 31_999_999 },
  ])
    expect(attachmentWarning(pdf, { ...pdfModel, pdfLimits })).toBe('pdf');
  expect(attachmentWarning(pdf, { input: ['text'] })).toBe('pdf');
});
it('L14 §5.4: only a capable profile can avoid audio or image notices', () => {
  const audio = { name: 'test.ogg', mime: 'audio/ogg', sizeBytes: 25_000_000 };
  expect(attachmentWarning(audio, { input: ['audio'] })).toBeUndefined();
  expect(attachmentWarning({ ...audio, sizeBytes: 25_000_001 }, { input: ['audio'] })).toBe(
    'audio',
  );
  expect(attachmentWarning(audio, { input: ['text'] })).toBe('audio');
  const image = { ...audio, mime: 'image/jpeg' };
  expect(attachmentWarning(image, { input: ['image'] })).toBeUndefined();
  expect(attachmentWarning(image, { input: ['text'] })).toBe('image');
  expect(attachmentWarning(image, undefined)).toBe('unknown');
});
