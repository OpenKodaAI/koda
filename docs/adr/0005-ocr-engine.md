# ADR 0005 — On-device text recognition for knowledge ingestion

Date: 2026-12-11 · Status: accepted · Reviewed: 2026-12-16 (M4)

Context: `docs/spec/logic/L13-knowledge.md` §5.2.1. A knowledge item can opt in to reading text
in images and in PDF pages without a text layer (`read_images`). R58 forbids closing this by
leaving such files unread, so Koda needs a recognition path that works offline and costs nothing,
plus one that uses a model the user already pays for.

## Decisions

1. **Tesseract compiled to WebAssembly, run in the embedder worker.** The embedder worker already
   hosts the on-device model runtime (L11 §5.9) and its download, consent and checksum handling, so
   recognition reuses that machinery and never runs on the Core thread. The ingest worker keeps
   the hostile-input work: it decodes the image or renders the PDF page (150 dpi, EXIF stripped) and
   hands only the bitmap to the embedder worker. Recognition has a 60 s per page timeout; a page
   that fails marks that document `failed` with the reason and the item continues (L13 §6).
   WebAssembly means no native build per platform and nothing in `asarUnpack`.
2. **Language data on demand.** English and Portuguese language data are not bundled. They are
   downloaded the first time the user turns on local reading and accepts the download
   (`knowledge.acceptOcrDownload`), from a pinned host at a pinned revision, and their sha256 is
   checked against the app's model manifest before use, as for the embedding model (L11 §5.9): a
   file whose hash differs is deleted and the download fails. The UI shows the download
   size read from the manifest, never a hard-coded figure.
3. **Opt-in per source.** `read_images` is `off` by default on every knowledge item; turning it on
   is a per-item choice (`knowledge.setMediaReading`). With it off, images are skipped and a single
   image upload is refused with `knowledge.needs_reading`, whose message offers turning it on.
4. **Alternative: a vision-capable model.** `read_images = 'model'` sends each page image to a
   connected model that accepts image input (`ocr_model_id`). It is billed by the provider, goes
   through L13's cost guard (estimate, confirmation above 200 pages, budget check per batch) and
   is recorded in the ledger with `purpose = 'ocr'` (L21). Turning it on is local-only (`accessFor`,
   L13 §3.2), so a paired device cannot start provider calls. Its output is untrusted text like any page.

## M4 package checks

- **Licence and format.** Tesseract.js 7.0.0 and its 7.0.0 WebAssembly core declare Apache-2.0.
  The pinned [tessdata_fast licence](https://github.com/tesseract-ocr/tessdata_fast/blob/87416418657359cb625c412a48b6e1d6d41c29bd/LICENSE)
  also states Apache 2.0. Keep the upstream licence and notices with redistributed files.
- **Size.** The registry archives are 616,435 and 16,935,308 bytes respectively. The fallback
  non-SIMD engine file is 3,449,168 bytes. The English trained data file is 4,113,088 bytes
  and the Portuguese file is 1,982,756 bytes. The application fetches the data separately.
- **Measured concurrency (R505).** The generated 150 dpi English and Portuguese
  fixture passed on ARM64 Darwin and Linux. Median warm OCR p95 was 49.45 ms/page
  and 54.89 ms/page. With recognition, embedding throughput changed from 660.57
  to 657.28 passages/s on Darwin and from 554.03 to 539.75 on the four-CPU
  Linux guest. The whole-process peak included native and test allocations.
  See [the measurements and limits](../testing/verify-log.md#local-inference).
  M11 still owns worker-specific memory, Windows and reference laptop checks.

## Consequences

- The dependency is pinned in `package.json` and the lockfile. The embedder worker
  passes verified language data to the Tesseract worker. Data stays on the device.
- The default tests use a fake recognition engine. The opt-in smoke uses the real
  engine. Keep the 60-second per-page deadline and verify the packaged build on
  each platform before release.
