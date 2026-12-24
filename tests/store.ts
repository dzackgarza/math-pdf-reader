import { Database } from "bun:sqlite";
import { expect } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { z } from "zod";
import { CaptureResponseSchema } from "../src/contract/capture";
import { CONFIG_PATH, loadAppConfig, STORE_COMMAND } from "../src/contract/config";
import {
  type IndexExport,
  IndexExportSchema,
  type ItemFiling,
  type Organization,
  OrganizationSchema,
} from "../src/contract/files";
import {
  ArxivSearchResponseSchema,
  type BucketItem,
  LibraryPayloadSchema,
  type Provenance,
  type ReadingSession,
  ReadingSessionSchema,
  type SourceLineageSchema,
  type TitleSource,
  type ZoteroRecord,
} from "../src/contract/library";
import { ReadOutcomeListSchema, type StoredItem } from "../src/contract/store";
import {
  type Bucket,
  closedPortUrl,
  EXTRACTIONS_MANIFEST,
  requireTestRuntime,
  SERVER_BINARY,
  serveBucket,
} from "./bucket";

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
    extractionsManifest: EXTRACTIONS_MANIFEST,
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

const fixtureBytes = (name: string) =>
  new Uint8Array(readFileSync(join(import.meta.dir, "fixtures", name)));
export const lectureNotes = fixtureBytes("lecture-notes.pdf");
export const problemSet = fixtureBytes("problem-set.pdf");
export const outlinedNotes = fixtureBytes("outlined-notes.pdf");

export type FeedEntry = { id: string; title: string; authors: string[] };

const xml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const tokens = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token !== "");
function selected(entries: FeedEntry[], query: string): FeedEntry[] {
  const clauses = [...query.matchAll(/ti:(?:"([^"]*)"|(\S+))/g)].map((clause) =>
    tokens(clause[1] ?? clause[2]).join(" "),
  );
  return entries.filter((entry) => {
    const title = ` ${tokens(entry.title).join(" ")} `;
    return clauses.length > 0 && clauses.every((clause) => title.includes(` ${clause} `));
  });
}
const feedOf = (entries: FeedEntry[]) =>
  `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${entries
    .map(
      (entry) =>
        `<entry><id>${xml(entry.id)}</id><title>${xml(entry.title)}</title>${entry.authors
          .map((author) => `<author><name>${xml(author)}</name></author>`)
          .join("")}</entry>`,
    )
    .join("")}</feed>`;

type ArxivPublisher = {
  url: URL;
  served: Map<string, Uint8Array<ArrayBuffer>>;
  at: (path: string) => string;
  stop: () => Promise<void>;
  apiRequests: number[];
  atomFeed?: string | undefined;
  searchedEntries?: FeedEntry[] | undefined;
  apiRefusal?: { status: number; headers: Record<string, string> } | undefined;
  pdfRedirect?: string | undefined;
};

export function arxivPublisher(): ArxivPublisher {
  const served = new Map<string, Uint8Array<ArrayBuffer>>();
  const publisher = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/api/query") {
        state.apiRequests.push(Date.now());
        if (state.apiRefusal !== undefined) {
          return new Response("Rate exceeded.", state.apiRefusal);
        }
        if (state.searchedEntries !== undefined) {
          const query = url.searchParams.get("search_query") ?? "";
          return new Response(feedOf(selected(state.searchedEntries, query)), {
            headers: { "Content-Type": "application/atom+xml" },
          });
        }
        return new Response(
          state.atomFeed ??
            `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/1234.5678v1</id>
    <title>Promotion Notes</title>
    <summary>Notes used to verify source promotion.</summary>
    <published>2024-01-01T00:00:00Z</published>
    <author><name>An Author</name></author>
  </entry>
</feed>`,
          { headers: { "Content-Type": "application/atom+xml" } },
        );
      }
      if (url.pathname === "/pdf/1234.5678v1" && state.pdfRedirect !== undefined) {
        return Response.redirect(state.pdfRedirect);
      }
      const bytes = served.get(url.pathname);
      return bytes === undefined
        ? new Response("not found", { status: 404 })
        : new Response(bytes, { headers: { "Content-Type": "application/pdf" } });
    },
  });
  const state: ArxivPublisher = {
    url: publisher.url,
    served,
    at: (path) => new URL(path, publisher.url).href,
    stop: () => publisher.stop(true),
    apiRequests: [],
  };
  return state;
}

export async function bucket(
  indexExport: string | null,
  config = loadAppConfig(CONFIG_PATH),
  manifest = EXTRACTIONS_MANIFEST,
  env?: Record<string, string>,
) {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-sources-"));
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifest,
    config,
    env,
    ...(indexExport === null ? {} : { indexExport }),
  });
  const request = (method: string, path: string, body?: object) =>
    app.request(path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const capture = async (bytes: Uint8Array<ArrayBuffer>, key: string, pdfUrl: string) => {
    const form = new FormData();
    form.set("pdf", new File([bytes], `${key}.pdf`, { type: "application/pdf" }));
    form.set("pdf_url", pdfUrl);
    form.set("title_hint", `Notes ${key}`);
    const response = await app.request("/capture-bytes", {
      method: "POST",
      body: form,
    });
    expect(CaptureResponseSchema.parse(await response.json())).toMatchObject({
      key,
      existing: false,
      provenance: { pdf_url: pdfUrl },
    });
  };
  const library = async () =>
    LibraryPayloadSchema.parse(await (await request("GET", "/api/library")).json());
  const item = async (key: string): Promise<BucketItem> => {
    const found = (await library()).items.find((candidate) => candidate.id === key);
    if (found === undefined) {
      throw new Error(`the library lists no item ${key}`);
    }
    return found;
  };
  return { root, app, request, capture, library, item };
}

export async function waitForFile(path: string) {
  const deadline = Date.now() + 20_000;
  while (!existsSync(path)) {
    if (Date.now() > deadline) {
      throw new Error(`promotion did not reach ${path}`);
    }
    await Bun.sleep(10);
  }
}

export const workingDirectories = (root: string) =>
  readdirSync(root).filter((name) => /^\.(replacement|linked-retired|promotion)-/.test(name));

export async function discoveredCandidate(
  root: string,
  key: string,
  request: (method: string, path: string, body?: object) => Promise<Response>,
) {
  await recordMetadata(root, key, "resolver", {
    title: "Promotion Notes",
    authors: ["An Author"],
    year: 2024,
  });
  const search = ArxivSearchResponseSchema.parse(
    await (await request("POST", `/api/items/${key}/arxiv`)).json(),
  );
  const candidate = search.matches[0];
  if (candidate === undefined) {
    throw new Error("the fixture candidate did not match");
  }
  return candidate;
}

const homes: string[] = [];

export const running: Bucket[] = [];

export async function removeHomes(): Promise<void> {
  await Promise.all(running.splice(0).map((app) => app.stop()));
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true });
  }
}

export function bucketHome() {
  const home = mkdtempSync(join(tmpdir(), "pdf-bucket-store-"));
  homes.push(home);
  const root = join(home, "pdf-bucket");
  mkdirSync(root);
  return {
    home,
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: EXTRACTIONS_MANIFEST,
    indexExport: join(home, "pdf-bucket-export/index.json"),
  };
}

export async function serve(home: ReturnType<typeof bucketHome>): Promise<Bucket> {
  const app = await serveBucket(home);
  running.push(app);
  return app;
}

export async function capture(app: Bucket, bytes: Uint8Array<ArrayBuffer>, filename: string) {
  const form = new FormData();
  form.set("pdf", new File([bytes], filename, { type: "application/pdf" }));
  form.set("pdf_url", `https://example.org/${filename}`);
  form.set("title_hint", filename);
  const response = await app.request("/capture-bytes", { method: "POST", body: form });
  expect(response.status).toBe(200);
  return CaptureResponseSchema.parse(await response.json());
}

export async function library(app: Bucket) {
  const response = await app.request("/api/library");
  expect(response.status).toBe(200);
  return LibraryPayloadSchema.parse(await response.json());
}

export const NO_FILING: Organization = {
  version: 2,
  collections: [],
  savedSearches: [],
  items: {},
  activity: [],
  preferences: { outlineOnOpen: false, theme: "system", readerNightMode: false },
};

export function sendJson(
  origin: string,
  method: string,
  path: string,
  body?: object,
): Promise<Response> {
  return fetch(new URL(path, origin), {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function sends(app: Bucket, method: string, path: string, body?: object) {
  const response = await sendJson(app.origin, method, path, body);
  expect(response.status).toBe(200);
  return response.json();
}

export async function exported(app: Bucket, keys: string[]) {
  while (
    JSON.stringify(readIndexExport(app.indexExport)?.items.map((item) => item.key)) !==
    JSON.stringify(keys)
  ) {
    await Bun.sleep(20);
  }
}

export const pdfOf = (root: string, key: string) => join(root, key, `${key}.pdf`);

export const removedKeys = (root: string) =>
  onRecords(root, (records) =>
    records
      .query<{ item: string }, []>("SELECT item FROM removed_keys")
      .all()
      .map((row) => row.item),
  );

export async function filedPaper() {
  const home = bucketHome();
  const app = await serveBucket(home);
  await capture(app, problemSet, "problem-set.pdf");
  await sends(app, "POST", "/api/bulk/tags", { keys: ["problem-set"], add: ["E8"], remove: [] });
  await sends(app, "POST", "/api/items/problem-set/notes", { note: "The bound is in section 5." });
  while (readIndexExport(app.indexExport)?.items[0]?.filing.notes.length !== 1) {
    await Bun.sleep(20);
  }
  return { home, app };
}

export async function expectKept(app: Bucket) {
  const { items, missing } = await library(app);
  expect(items.map((item) => [item.id, item.tags, item.notes.map((note) => note.note)])).toEqual([
    ["problem-set", ["E8"], ["The bound is in section 5."]],
  ]);
  expect(missing).toEqual([]);
}

export const FILED_AT = "2026-01-02T03:04:05.000Z";

export const FILING: Organization = {
  version: 2,
  collections: [
    { id: "forms", name: "Forms", description: "Quadratic", pinned: true, keepOffline: false },
    {
      id: "even",
      name: "Even",
      parentId: "forms",
      description: "",
      pinned: false,
      keepOffline: true,
    },
  ],
  savedSearches: [
    {
      id: "search-1",
      name: "Gone",
      match: "any",
      rules: [{ field: "collection", operator: "is", value: "deleted-earlier" }],
    },
  ],
  items: {
    "problem-set": {
      tags: ["z", "a"],
      collections: ["even", "deleted-earlier", "forms"],
      notes: [
        { id: "note-2", note: "Second", dateAdded: FILED_AT, dateModified: FILED_AT },
        {
          id: "note-1",
          note: "First",
          dateAdded: FILED_AT,
          dateModified: "2026-01-03T03:04:05.000Z",
        },
      ],
      reading: { status: "viewed", page: 2, pages: 3, zoom: 1.25, viewedAt: FILED_AT },
      sourceCheck: { status: "unchecked" },
      mirrors: [
        { url: "https://b.example.org/p.pdf", check: { status: "unchecked" } },
        { url: "https://a.example.org/p.pdf", check: { status: "unchecked" } },
      ],
      modifiedAt: FILED_AT,
      zotero: {
        itemKey: "ABCD2345",
        sentAt: FILED_AT,
        method: "page_metadata",
        steps: [{ step: "fields" }, { step: "pdf", attachmentKey: "EFGH6789" }],
        pendingReplacement: { attachmentKey: "JKLM2345", replacedKey: "EFGH6789" },
      },
    },
    lost: { ...unfiled({ captured_at: FILED_AT }), tags: ["kept without its PDF"] },
  },
  activity: [
    { kind: "created", at: FILED_AT, collectionId: "forms" },
    { kind: "filed", at: FILED_AT, collectionId: "deleted-earlier", count: 2 },
    { kind: "tagged", at: FILED_AT, collectionId: "forms", count: 1, tags: ["z"] },
  ],
  preferences: { outlineOnOpen: true, theme: "dark", readerNightMode: true },
};

const session = (id: string, key: string): ReadingSession => ({
  id,
  key,
  openedAt: FILED_AT,
  lastSeenAt: FILED_AT,
  pages: [{ page: 1, seconds: 42 }],
  item: {
    title: key,
    authors: [],
    year: null,
    abstract: null,
    pdfUrl: "https://example.org/a.pdf",
  },
});

export const SESSIONS = [
  session("8a6f0b1e-2c1d-4d5e-9f00-1a2b3c4d5e6f", "deleted-earlier"),
  session("1a6f0b1e-2c1d-4d5e-9f00-1a2b3c4d5e6f", "problem-set"),
];

export async function sessionsOf(app: Bucket) {
  return ReadingSessionSchema.array().parse(await sends(app, "GET", "/api/reading-sessions"));
}

export const LINEAGE_AT = "2026-02-02T03:04:05.000Z";

export const operationToken = (key: string) =>
  `${Buffer.from(key).toString("hex")}-00000000-0000-4000-8000-000000000001`;

const TAGGED: Organization = {
  ...NO_FILING,
  items: { "problem-set": { ...unfiled({ captured_at: FILED_AT }), tags: ["E8"] } },
};

async function storedProvenance(root: string, key: string) {
  const [item] = await listItems(root, [key]);
  if (item === undefined) {
    throw new Error(`${key} is not stored`);
  }
  return item.provenance;
}

export async function unfinishedReplacement(preferredKey = "problem-set") {
  const home = bucketHome();
  await captureBytes(home.root, {
    bytes: problemSet,
    filename: "problem-set.pdf",
    pdfUrl: "https://example.org/problem-set.pdf",
    titleHint: "Problem set",
  });
  const elsewhere = bucketHome();
  const sourceUrl = "https://arxiv.org/pdf/1234.5678v1";
  const promoted = async (key: string) => {
    await captureBytes(elsewhere.root, {
      bytes: lectureNotes,
      filename: `${key}.pdf`,
      pdfUrl: sourceUrl,
      titleHint: "Lecture notes",
    });
    await embedLineage(elsewhere.root, key, {
      originalKey: "problem-set",
      originalProvenance: await storedProvenance(home.root, "problem-set"),
      preferredKey: key,
      discoveredSourceUrl: sourceUrl,
      promotedAt: LINEAGE_AT,
    });
    const bytes = readFileSync(pdfOf(elsewhere.root, key));
    rmSync(join(elsewhere.root, key), { recursive: true });
    rmSync(recordsFile(elsewhere.root));
    return bytes;
  };
  const old = readFileSync(pdfOf(home.root, "problem-set"));
  const replacement = await promoted("problem-set");
  const linked = preferredKey === "problem-set" ? replacement : await promoted(preferredKey);
  legacyStore(home.root, TAGGED);
  const hide = (directory: string, name: string, bytes: Uint8Array | string) => {
    mkdirSync(join(home.root, directory), { recursive: true });
    writeFileSync(join(home.root, directory, name), bytes);
  };
  return { home, old, replacement, linked, sourceUrl, hide };
}

export const directoriesOf = (root: string) =>
  readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

export async function twoPapers() {
  const home = bucketHome();
  const app = await serve(home);
  const problems = await capture(app, problemSet, "problem-set.pdf");
  const lectures = await capture(app, lectureNotes, "lecture-notes.pdf");
  await sends(app, "POST", "/api/bulk/tags", { keys: ["problem-set"], add: ["E8"], remove: [] });
  return { home, app, problems, lectures };
}

export async function legacyHome() {
  const { home, app } = await filedPaper();
  await app.stop();
  rmSync(home.indexExport);
  legacyStore(home.root, FILING);
  const written = (name: string, value: object) =>
    writeFileSync(join(home.root, name), `${JSON.stringify(value, null, 1)}\n`);
  written("reading-sessions.json", { version: 1, sessions: SESSIONS });
  written("removed.json", { version: 1, keys: ["gone"] });
  return home;
}

export const LEGACY_FILES = ["organization.json", "reading-sessions.json", "removed.json"];

export const bytesIn = (directory: string) =>
  Object.fromEntries(
    LEGACY_FILES.map((name) => [name, readFileSync(join(directory, name), "utf8")]),
  );
