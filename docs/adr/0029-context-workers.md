# ADR 0029 — Local parsers and model runtimes

## Context

The same inputs reach agent context, knowledge indexing, the attachment viewer and artifact
previews. Documents and model files can be large. Users must be able to search local text without
a model download or access to a provider. The old UI stores a small set of preferences in
Chromium LevelDB.

## Decision

Keep parsers on the Core side in bounded workers. Share file type detection, text extraction,
image conversion and table readers. The local retrieval worker uses the quantized multilingual
E5 model. Only load sqlite-vec from the application dependency. Gate both local model downloads
on explicit consent, use separate pinned manifests, and disallow library downloads at runtime.
The OCR engine uses the WebAssembly build of Tesseract. Install the CPU runtime with the app.
Do not run a postinstall that fetches additional GPU providers. Package the required native
assets next to the workers. Keep the renderer free of the inference and parser dependencies.

Use a separate read-only worker for the legacy preferences, with bounded Snappy decoding and
CRC32C checks. The worker reads an isolated snapshot of approved legacy keys. Ignore invalid
input instead of replaying a partially decoded record. The small parsers use existing ZIP and
YAML support. Move YAML to runtime dependencies because skills parse their own frontmatter.

The reader follows the LevelDB [journal](https://github.com/google/leveldb/blob/main/doc/log_format.md),
[table format](https://github.com/google/leveldb/blob/main/doc/table_format.md) and
[version edits](https://github.com/google/leveldb/blob/main/db/version_edit.cc).
It supports Chromium's [version 1 key layout](https://chromium.googlesource.com/chromium/src/+/5980162e8b05f062c896d01bad07686a1813d976/components/services/storage/dom_storage/leveldb/local_storage_leveldb.h)
and [string encodings](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/modules/storage/cached_storage_area.cc).
Opening a standard writable database handle could create a lock, recover the log or compact
the profile. The reader has no write path. If an update changes the format or the snapshot
changes under it, skip the import and leave the profile intact for a later boot.

## Package evidence

Registry metadata and tarball SHA-512 values were checked before installation. Compressed bytes
refer to each package archive alone. Transitive libraries, platform binaries, trained language
data and weights are separate. Platform and performance evidence belongs in the verification log.
The Node column is the declared engine range. A missing range makes no compatibility promise.

| Package                                                                                   | Pin     | License           | Compressed bytes | Node                                            |
| ----------------------------------------------------------------------------------------- | ------- | ----------------- | ---------------: | ----------------------------------------------- |
| [`@huggingface/transformers`](https://registry.npmjs.org/@huggingface/transformers/4.3.2) | 4.3.2   | Apache-2.0        |        2,273,070 | unspecified                                     |
| [`@napi-rs/canvas`](https://registry.npmjs.org/@napi-rs/canvas/1.2.1)                     | 1.2.1   | MIT               |           50,673 | >= 10                                           |
| [`crc-32`](https://registry.npmjs.org/crc-32/1.2.2)                                       | 1.2.2   | Apache-2.0        |           10,107 | >=0.8                                           |
| [`defuddle`](https://registry.npmjs.org/defuddle/0.19.13)                                 | 0.19.13 | MIT               |          679,054 | unspecified                                     |
| [`exceljs`](https://registry.npmjs.org/exceljs/4.4.0)                                     | 4.4.0   | MIT               |        4,716,975 | >=8.3.0                                         |
| [`fast-xml-parser`](https://registry.npmjs.org/fast-xml-parser/5.12.1)                    | 5.12.1  | MIT               |          381,472 | unspecified                                     |
| [`file-type`](https://registry.npmjs.org/file-type/22.3.0)                                | 22.3.0  | MIT               |           35,002 | >=22                                            |
| [`linkedom`](https://registry.npmjs.org/linkedom/0.18.15)                                 | 0.18.15 | ISC               |          234,319 | >=16                                            |
| [`mammoth`](https://registry.npmjs.org/mammoth/1.13.1)                                    | 1.13.1  | BSD-2-Clause      |          438,269 | >=12.0.0                                        |
| [`music-metadata`](https://registry.npmjs.org/music-metadata/13.6.0)                      | 13.6.0  | MIT               |          357,458 | >=20                                            |
| [`officeparser`](https://registry.npmjs.org/officeparser/8.9.0)                           | 8.9.0   | MIT               |       11,677,819 | >=22.23.4 <23 \|\| >=24.22.1 <25 \|\| >=26.12.1 |
| [`papaparse`](https://registry.npmjs.org/papaparse/5.7.2)                                 | 5.7.2   | MIT               |          138,719 | unspecified                                     |
| [`sharp`](https://registry.npmjs.org/sharp/0.35.6)                                        | 0.35.6  | Apache-2.0        |          216,379 | >=20.9.0                                        |
| [`snappyjs`](https://registry.npmjs.org/snappyjs/0.7.0)                                   | 0.7.0   | MIT               |            5,985 | unspecified                                     |
| [`sqlite-vec`](https://registry.npmjs.org/sqlite-vec/0.1.9)                               | 0.1.9   | MIT OR Apache-2.0 |            1,257 | unspecified                                     |
| [`tesseract.js`](https://registry.npmjs.org/tesseract.js/7.0.0)                           | 7.0.0   | Apache-2.0        |          616,435 | unspecified                                     |
| [`unpdf`](https://registry.npmjs.org/unpdf/3.1.0)                                         | 3.1.0   | MIT               |          784,536 | unspecified                                     |
| [`yaml`](https://registry.npmjs.org/yaml/2.9.1)                                           | 2.9.1   | ISC               |          112,114 | >= 14.6                                         |
| [`@types/papaparse`](https://registry.npmjs.org/@types/papaparse/5.5.3)                   | 5.5.3   | MIT               |            7,646 | unspecified                                     |
| [`@types/snappyjs`](https://registry.npmjs.org/@types/snappyjs/0.7.1)                     | 0.7.1   | MIT               |            1,880 | unspecified                                     |

The Transformers package depends on ONNX Runtime for Node 1.30.0. Its registry manifest lists
301,068,136 unpacked bytes. The supported platform set for native execution and sqlite-vec must be
verified on each release target. The Office parser's Node range exceeds the local Node 26.10.0
version. Test the actual ODF decoding operation under both the supported Node 22 line and
Electron before treating that format as verified.

## Consequences

The application grows. Native dependencies require packaging checks for each architecture and
must never be loaded from a workspace. Failure to load the vector extension leaves FTS enabled.
Files can be downloaded even when conversion fails. Consent is independent for embeddings and OCR.

## Alternatives considered

An all-JavaScript embedding loop would duplicate tokenization and inference. Network-only
extraction would send documents away from the device. A general Chromium database reader
could open a live database for writing or return records with unchecked checksums. A small
read-only, bounded decoder allows the importer to reject incomplete snapshots.
