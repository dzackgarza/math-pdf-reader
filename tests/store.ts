import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import { CaptureResponseSchema } from "../src/contract/capture";
import { STORE_COMMAND } from "../src/contract/config";
import {
  type IndexExport,
  IndexExportSchema,
  type ItemFiling,
  type Organization,
  OrganizationSchema,
} from "../src/contract/files";
import type {
  Provenance,
  SourceLineageSchema,
  TitleSource,
  ZoteroRecord,
} from "../src/contract/library";
import { ReadOutcomeListSchema, type StoredItem } from "../src/contract/store";
import { closedPortUrl, requireTestRuntime, SERVER_BINARY, serveBucket } from "./bucket";

async function runStore(args: string[]): Promise<Uint8Array> {
  requireTestRuntime("python");
  const store = Bun.spawn([...STORE_COMMAND, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(store.stdout).bytes(),
    new Response(store.stderr).text(),
    store.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`pdfbucket ${args[0]} exited with ${exitCode}: ${stderr}`);
  }
  return stdout;
}

export const NO_EXTRACTIONS_MANIFEST = join(
  import.meta.dir,
  "fixtures/plugins/no-extractions.json",
);

export type Upload = {
  bytes: Uint8Array<ArrayBuffer>;
  filename: string;
  pdfUrl: string;
  titleHint: string;
};

export async function captureBytes(root: string, upload: Upload): Promise<string> {
  const server = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: NO_EXTRACTIONS_MANIFEST,
  });
  const form = new FormData();
  form.set("pdf", new File([upload.bytes], upload.filename, { type: "application/pdf" }));
  form.set("pdf_url", upload.pdfUrl);
  form.set("title_hint", upload.titleHint);
  const response = await server.request("/capture-bytes", {
    method: "POST",
    body: form,
  });
  const text = await response.text();
  await server.stop();
  if (!response.ok) {
    throw new Error(`the capture of ${upload.filename} failed (${response.status}): ${text}`);
  }
  return CaptureResponseSchema.parse(JSON.parse(text)).key;
}

export async function listItems(root: string, keys: string[]): Promise<StoredItem[]> {
  const paths = keys.map((key) => join(root, key, `${key}.pdf`));
  const stdout = await runStore(["read", "--", ...paths]);
  const outcomes = ReadOutcomeListSchema.parse(JSON.parse(new TextDecoder().decode(stdout)));
  return keys.map((key, index) => {
    const outcome = outcomes[index];
    if (outcome === undefined || outcome.status === "unreadable") {
      throw new Error(`${key}.pdf cannot be read: ${JSON.stringify(outcome)}`);
    }
    const { provenance, title, authors, year, abstract } = outcome.record;
    return { key, provenance, title, authors, year, abstract };
  });
}

export async function recordMetadata(
  root: string,
  key: string,
  source: TitleSource,
  metadata: { title: string; authors: string[]; year: number },
): Promise<void> {
  const path = join(root, key, `${key}.pdf`);
  const authors = metadata.authors.map((author) => `--author=${author}`);
  const args = ["embed-metadata", ...authors, `--year=${metadata.year}`];
  const bytes = await runStore([...args, "--", path, metadata.title, source]);
  writeFileSync(`${path}.recorded`, bytes);
  renameSync(`${path}.recorded`, path);
}

export async function embedLineage(
  root: string,
  key: string,
  lineage: z.infer<typeof SourceLineageSchema>,
): Promise<void> {
  const path = join(root, key, `${key}.pdf`);
  await runStore([
    "embed-lineage",
    `--original-key=${lineage.originalKey}`,
    `--original-provenance=${JSON.stringify(lineage.originalProvenance)}`,
    `--preferred-key=${lineage.preferredKey}`,
    `--discovered-source-url=${lineage.discoveredSourceUrl}`,
    `--promoted-at=${lineage.promotedAt}`,
    "--",
    path,
    `${path}.lineage`,
  ]);
  renameSync(`${path}.lineage`, path);
}

export function recordsFile(root: string): string {
  return join(root, "bucket.sqlite");
}

export function documentsIn(root: string): string[] {
  return readdirSync(root)
    .filter((name) => !name.startsWith("bucket.sqlite"))
    .sort();
}

export function onRecords<T>(root: string, work: (records: Database) => T): T {
  const records = new Database(recordsFile(root), { strict: true });
  try {
    records.run("PRAGMA busy_timeout = 5000");
    return work(records);
  } finally {
    records.close();
  }
}

type FilingRow = {
  item: string;
  modified_at: string;
  reading: string;
  source_check: string;
  source_lineage: string | null;
};
type CollectionRow = {
  id: string;
  name: string;
  parent: string | null;
  description: string;
  pinned: number;
  keep_offline: number;
};
type NoteRow = { id: string; note: string; date_added: string; date_modified: string };
type SearchRow = { id: string; name: string; match: string; rules: string };
type MirrorRow = { url: string; source_check: string };

export function readOrganization(root: string): Organization {
  return onRecords(root, (records) => {
    const values = (query: string, item: string) =>
      records
        .query<{ value: string }, [string]>(query)
        .all(item)
        .map((row) => row.value);
    const filing = (row: FilingRow) => {
      const zotero = records
        .query<{ record: string }, [string]>("SELECT record FROM zotero_records WHERE item = ?")
        .get(row.item);
      return {
        tags: values("SELECT value FROM filing_tags WHERE item = ? ORDER BY position", row.item),
        collections: values(
          "SELECT value FROM filing_collections WHERE item = ? ORDER BY position",
          row.item,
        ),
        notes: records
          .query<NoteRow, [string]>("SELECT * FROM notes WHERE item = ? ORDER BY position")
          .all(row.item)
          .map((note) => ({
            id: note.id,
            note: note.note,
            dateAdded: note.date_added,
            dateModified: note.date_modified,
          })),
        reading: JSON.parse(row.reading),
        sourceCheck: JSON.parse(row.source_check),
        mirrors: records
          .query<MirrorRow, [string]>("SELECT * FROM mirrors WHERE item = ? ORDER BY position")
          .all(row.item)
          .map((mirror) => ({ url: mirror.url, check: JSON.parse(mirror.source_check) })),
        modifiedAt: row.modified_at,
        ...(row.source_lineage === null ? {} : { sourceLineage: JSON.parse(row.source_lineage) }),
        ...(zotero === null ? {} : { zotero: JSON.parse(zotero.record) }),
      };
    };
    const preferences = records.query<{ value: string }, []>("SELECT value FROM preferences").get();
    return OrganizationSchema.parse({
      version: 2,
      collections: records
        .query<CollectionRow, []>("SELECT * FROM collections ORDER BY position")
        .all()
        .map((row) => ({
          id: row.id,
          name: row.name,
          description: row.description,
          pinned: row.pinned === 1,
          keepOffline: row.keep_offline === 1,
          ...(row.parent === null ? {} : { parentId: row.parent }),
        })),
      savedSearches: records
        .query<SearchRow, []>("SELECT * FROM saved_searches ORDER BY position")
        .all()
        .map(({ id, name, match, rules }) => ({
          id,
          name,
          match: JSON.parse(match),
          rules: JSON.parse(rules),
        })),
      items: Object.fromEntries(
        records
          .query<FilingRow, []>("SELECT * FROM filings ORDER BY item")
          .all()
          .map((row) => [row.item, filing(row)]),
      ),
      activity: records
        .query<{ entry: string }, []>("SELECT entry FROM activity ORDER BY sequence")
        .all()
        .map((row) => JSON.parse(row.entry)),
      preferences:
        preferences === null
          ? { outlineOnOpen: false, theme: "system", readerNightMode: false }
          : JSON.parse(preferences.value),
    });
  });
}

function fileRow(records: Database, key: string, capturedAt: string): void {
  records
    .query(
      `INSERT INTO filings (item, modified_at, reading, source_check)
       VALUES (?, ?, '{"status":"unread"}', '{"status":"unchecked"}')
       ON CONFLICT (item) DO NOTHING`,
    )
    .run(key, capturedAt);
}

export function recordZotero(root: string, key: string, record: ZoteroRecord): void {
  onRecords(root, (records) => {
    fileRow(records, key, record.sentAt);
    records
      .query("INSERT INTO zotero_records (item, record) VALUES (?, ?)")
      .run(key, JSON.stringify(record));
  });
}

export function recordLineage(
  root: string,
  key: string,
  lineage: z.infer<typeof SourceLineageSchema>,
): void {
  onRecords(root, (records) => {
    fileRow(records, key, lineage.promotedAt);
    records
      .query("UPDATE filings SET source_lineage = ? WHERE item = ?")
      .run(JSON.stringify(lineage), key);
  });
}

export function legacyStore(root: string, organization: Organization): void {
  mkdirSync(root, { recursive: true });
  for (const name of [
    "bucket.sqlite",
    "bucket.sqlite-wal",
    "bucket.sqlite-shm",
    "legacy-records",
  ]) {
    rmSync(join(root, name), { recursive: true, force: true });
  }
  writeFileSync(
    join(root, "organization.json"),
    `${JSON.stringify(OrganizationSchema.parse(organization))}\n`,
  );
}

export function readIndexExport(file: string): IndexExport | null {
  if (!existsSync(file)) {
    return null;
  }
  return IndexExportSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}

export function unfiled(provenance: Pick<Provenance, "captured_at">): ItemFiling {
  return {
    tags: [],
    collections: [],
    notes: [],
    reading: { status: "unread" },
    sourceCheck: { status: "unchecked" },
    mirrors: [],
    modifiedAt: provenance.captured_at,
  };
}

export async function bucketCommand(xdgDataHome: string, args: string[]) {
  requireTestRuntime("server");
  const command = Bun.spawn([SERVER_BINARY, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, XDG_DATA_HOME: xdgDataHome },
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(command.stdout).text(),
    new Response(command.stderr).text(),
    command.exited,
  ]);
  return { stdout, stderr, exitCode };
}
