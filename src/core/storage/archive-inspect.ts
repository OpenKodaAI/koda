import { createHash } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  ArchiveAgentSchema,
  ArchiveManifestSchema,
  type ArchiveAgent,
  type ArchiveManifest,
  type InspectImportResult,
} from '@koda/contracts/entities/storage';
import { KodaError } from '../kernel';
import { listingProblems } from './archive-check';
import type { KnownSchemas } from './schema-hash';
import { openZipEntry, readZipDirectory, type ZipEntry } from './zip-read';

/** A manifest of 65 535 entries is about 13 MiB of JSON (review M1 #5). */
const MANIFEST_MAX_BYTES = 16 * 1024 * 1024;

/** An archive that passed every §5.10 check, staged under `tmp/` for the import job. */
export interface InspectedArchive {
  zipPath: string;
  dir: string;
  dbFile: string;
  manifest: ArchiveManifest;
  entries: ZipEntry[];
  result: Omit<InspectImportResult, 'archiveId'>;
}

function invalid(problems: readonly string[]): KodaError {
  return new KodaError('export.invalid_archive', {
    params: { problems: problems.join(', ').slice(0, 4_000) },
  });
}

/**
 * Streams one entry, hashing it and stopping past its declared size (a deflate bomb is cut off),
 * optionally copying it to `copyTo`. Returns `{ sha256, bytes }`.
 */
export async function hashEntry(
  zipPath: string,
  entry: ZipEntry,
  copyTo?: string,
): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256');
  const out = copyTo ? await open(copyTo, 'wx', 0o600) : undefined;
  let bytes = 0;
  try {
    for await (const chunk of openZipEntry(zipPath, entry)) {
      const buf = chunk as Buffer;
      bytes += buf.byteLength;
      if (bytes > entry.size) throw invalid([`size_mismatch:${entry.name}`]);
      hash.update(buf);
      if (out) await out.write(buf);
    }
    await out?.sync();
  } catch (error) {
    // Never leave a partial copy behind (review M1 #12).
    if (out) {
      await out.close();
      if (copyTo) await rm(copyTo, { force: true });
    }
    if (error instanceof KodaError) throw error;
    throw invalid([`unreadable:${entry.name}`]);
  }
  await out?.close();
  return { sha256: hash.digest('hex'), bytes };
}

async function readManifest(
  zipPath: string,
  entries: readonly ZipEntry[],
): Promise<ArchiveManifest> {
  const entry = entries.find((e) => e.name === 'manifest.json');
  if (!entry) throw invalid(['manifest_missing']);
  if (entry.size > MANIFEST_MAX_BYTES) throw invalid(['manifest_size']);
  // Counted as read: the declared size bounds what is held in memory, whatever inflates.
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for await (const chunk of openZipEntry(zipPath, entry)) {
      bytes += (chunk as Buffer).byteLength;
      if (bytes > entry.size) break;
      chunks.push(chunk as Buffer);
    }
  } catch (error) {
    // The entry stream itself stops past the declared size (`zip-read.ts`).
    const over =
      error instanceof KodaError && error.messageRef.params?.['problem'] === 'size_mismatch';
    throw invalid([over ? 'manifest_size' : 'manifest_invalid']);
  }
  if (bytes > entry.size) throw invalid(['manifest_size']);
  try {
    const parsed = ArchiveManifestSchema.safeParse(
      JSON.parse(Buffer.concat(chunks).toString('utf8')),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // fall through
  }
  throw invalid(['manifest_invalid']);
}

function agentsOf(conn: Database.Database): ArchiveAgent[] {
  const has = conn
    .prepare("select 1 from sqlite_schema where type = 'table' and name = 'agents'")
    .get();
  if (!has) return [];
  const rows = conn.prepare('select id, name from agents order by sort_key, id limit 1000').all();
  return rows.flatMap((row) => {
    const parsed = ArchiveAgentSchema.safeParse({ ...(row as object), sessions: 0 });
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * `storage.inspectImport`'s checks (L02 §5.10), in order: the listing (names, types, count, size,
 * ratio), the manifest, every entry's hash, `integrity_check`, the schema head and the schema
 * hash. Writes nothing outside `dir` (removed on failure).
 */
export async function inspectArchive(args: {
  zipPath: string;
  dir: string;
  freeBytes: number | undefined;
  schemas: KnownSchemas;
}): Promise<InspectedArchive> {
  const { zipPath, dir, schemas } = args;
  const entries = readZipDirectory(zipPath);
  const problems = listingProblems(entries, args.freeBytes);
  if (problems.length > 0) throw invalid(problems);
  const manifest = await readManifest(zipPath, entries);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dbFile = join(dir, 'koda.db');
  try {
    const files = entries.filter((e) => !e.isDirectory && e.name !== 'manifest.json');
    const listed = new Map(manifest.entries.map((e) => [e.path, e]));
    const mismatches: string[] = [];
    if (files.length !== listed.size || !listed.has('db/koda.db'))
      mismatches.push('entries_differ');
    for (const entry of files) {
      const expected = listed.get(entry.name);
      if (!expected) {
        mismatches.push(`unlisted:${entry.name}`);
        continue;
      }
      const got = await hashEntry(zipPath, entry, entry.name === 'db/koda.db' ? dbFile : undefined);
      if (got.sha256 !== expected.sha256 || got.bytes !== expected.bytes) {
        mismatches.push(`hash_mismatch:${entry.name}`);
      }
      if (mismatches.length >= 10) break;
    }
    if (mismatches.length > 0) throw invalid(mismatches);

    let conn: Database.Database;
    try {
      conn = new Database(dbFile, { readonly: true, fileMustExist: true });
      conn.pragma('trusted_schema = OFF'); // an archive is untrusted input (L02 §5.2)
    } catch {
      throw invalid(['database_unreadable']);
    }
    try {
      if (conn.pragma('integrity_check', { simple: true }) !== 'ok') throw invalid(['integrity']);
      if (!schemas.isKnown(manifest.schemaHead)) {
        throw new KodaError('import.newer_than_app', {
          params: { appVersion: manifest.appVersion },
        });
      }
      if (
        !schemas.matches(conn, manifest.schemaHead) ||
        conn.prepare('select max(id) from schema_migrations').pluck().get() !== manifest.schemaHead
      ) {
        throw new KodaError('import.schema_mismatch');
      }
      const warnings =
        manifest.schemaHead < schemas.current() ? [{ key: 'storage.import.will_migrate' }] : [];
      const { entries: listedEntries, ...rest } = manifest;
      const totalBytes = listedEntries.reduce((sum, e) => sum + e.bytes, 0);
      return {
        zipPath,
        dir,
        dbFile,
        manifest,
        entries,
        result: {
          manifest: { ...rest, entryCount: listedEntries.length, totalBytes },
          warnings,
          agents: agentsOf(conn),
        },
      };
    } catch (error) {
      if (error instanceof KodaError) throw error;
      throw invalid(['database_unreadable']);
    } finally {
      conn.close();
    }
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
