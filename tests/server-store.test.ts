import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CaptureResponseSchema } from "../src/contract/capture";
import type { Organization } from "../src/contract/files";
import {
  ApiErrorSchema,
  LibraryPayloadSchema,
  type ReadingSession,
  ReadingSessionSchema,
} from "../src/contract/library";
import {
  type Bucket,
  closedPortUrl,
  EXTRACTIONS_MANIFEST,
  failedStart,
  killAtGate,
  serveBucket,
} from "./bucket";
import {
  bucketCommand,
  captureBytes,
  embedLineage,
  legacyStore,
  listItems,
  onRecords,
  readIndexExport,
  readOrganization,
  recordMetadata,
  recordsFile,
  unfiled,
} from "./store";

setDefaultTimeout(30_000);

const problemSet = new Uint8Array(readFileSync(join(import.meta.dir, "fixtures/problem-set.pdf")));

const homes: string[] = [];
const running: Bucket[] = [];

afterAll(async () => {
  await Promise.all(running.map((app) => app.stop()));
  for (const home of homes) {
    rmSync(home, { recursive: true });
  }
});

function bucketHome() {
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

async function serve(home: ReturnType<typeof bucketHome>): Promise<Bucket> {
  const app = await serveBucket(home);
  running.push(app);
  return app;
}

async function capture(app: Bucket, bytes: Uint8Array<ArrayBuffer>, filename: string) {
  const form = new FormData();
  form.set("pdf", new File([bytes], filename, { type: "application/pdf" }));
  form.set("pdf_url", `https://example.org/${filename}`);
  form.set("title_hint", filename);
  const response = await app.request("/capture-bytes", { method: "POST", body: form });
  expect(response.status).toBe(200);
  return CaptureResponseSchema.parse(await response.json());
}

async function library(app: Bucket) {
  const response = await app.request("/api/library");
  expect(response.status).toBe(200);
  return LibraryPayloadSchema.parse(await response.json());
}

test("an interrupted deletion does not change the key of the next capture", async () => {
  const home = bucketHome();
  const { root } = home;
  legacyStore(root, {
    version: 2,
    collections: [],
    savedSearches: [],
    items: {
      "problem-set": {
        ...unfiled({ captured_at: "2026-01-02T03:04:05.000Z" }),
        tags: ["from before the deletion"],
      },
    },
    activity: [],
    preferences: { outlineOnOpen: false, theme: "system", readerNightMode: false },
  });
  writeFileSync(join(root, "removed.json"), JSON.stringify({ version: 1, keys: ["problem-set"] }));

  await killAtGate(home, "PDF_BUCKET_TEST_RECORDS_CHANGED");
  const app = await serve(home);
  const captured = await capture(app, problemSet, "problem-set.pdf");

  expect(captured.key).toBe("problem-set");
  const { items } = await library(app);
  expect(items.map((item) => [item.id, item.tags])).toEqual([["problem-set", []]]);
});

const lectureNotes = new Uint8Array(
  readFileSync(join(import.meta.dir, "fixtures/lecture-notes.pdf")),
);
const NO_FILING: Organization = {
  version: 2,
  collections: [],
  savedSearches: [],
  items: {},
  activity: [],
  preferences: { outlineOnOpen: false, theme: "system", readerNightMode: false },
};

function send(origin: string, method: string, path: string, body?: object): Promise<Response> {
  return fetch(new URL(path, origin), {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function sends(app: Bucket, method: string, path: string, body?: object) {
  const response = await send(app.origin, method, path, body);
  expect(response.status).toBe(200);
  return response.json();
}

async function exported(app: Bucket, keys: string[]) {
  while (
    JSON.stringify(readIndexExport(app.indexExport)?.items.map((item) => item.key)) !==
    JSON.stringify(keys)
  ) {
    await Bun.sleep(20);
  }
}

const pdfOf = (root: string, key: string) => join(root, key, `${key}.pdf`);
const removedKeys = (root: string) =>
  onRecords(root, (records) =>
    records
      .query<{ item: string }, []>("SELECT item FROM removed_keys")
      .all()
      .map((row) => row.item),
  );

async function filedPaper() {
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

async function expectKept(app: Bucket) {
  const { items, missing } = await library(app);
  expect(items.map((item) => [item.id, item.tags, item.notes.map((note) => note.note)])).toEqual([
    ["problem-set", ["E8"], ["The bound is in section 5."]],
  ]);
  expect(missing).toEqual([]);
}

const REMOVAL_GATES = [
  ["PDF_BUCKET_TEST_RECORDS_CHANGED", false],
  ["PDF_BUCKET_TEST_REMOVAL_INTENDED", false],
  ["PDF_BUCKET_TEST_REMOVAL_TRASHED", true],
] as const;

test.each(REMOVAL_GATES)(
  "a deletion killed at %s is complete or did not occur",
  async (gate, gone) => {
    const { home, app } = await filedPaper();
    const bytes = readFileSync(pdfOf(home.root, "problem-set"));
    await app.stop();

    await killAtGate(home, gate, (origin) => send(origin, "DELETE", "/api/items/problem-set"));
    const restarted = await serve(home);

    if (!gone) {
      await expectKept(restarted);
      expect(readFileSync(pdfOf(home.root, "problem-set"))).toEqual(bytes);
      return;
    }
    expect(await library(restarted)).toMatchObject({ items: [], missing: [] });
    expect(existsSync(join(home.root, "problem-set"))).toBe(false);
    expect(readOrganization(home.root).items).toEqual({});
    const again = await capture(restarted, problemSet, "problem-set.pdf");
    expect(again).toMatchObject({ key: "problem-set", existing: false });
    const { items } = await library(restarted);
    expect(items.map((item) => [item.tags, item.notes])).toEqual([[[], []]]);
  },
);

test("a recapture killed after its PDF is placed is a paper without filing whose key is no longer removed", async () => {
  const { home, app } = await filedPaper();
  await app.stop();
  await killAtGate(home, "PDF_BUCKET_TEST_REMOVAL_TRASHED", (origin) =>
    send(origin, "DELETE", "/api/items/problem-set"),
  );
  await killAtGate(home, "PDF_BUCKET_TEST_CAPTURE_PLACED", (origin) => {
    const form = new FormData();
    form.set("pdf", new File([problemSet], "problem-set.pdf", { type: "application/pdf" }));
    form.set("pdf_url", "https://example.org/problem-set.pdf");
    form.set("title_hint", "Problem set");
    return fetch(new URL("/capture-bytes", origin), { method: "POST", body: form });
  });

  const restarted = await serve(home);

  const { items, missing } = await library(restarted);
  expect(items.map((item) => [item.id, item.tags, item.notes])).toEqual([["problem-set", [], []]]);
  expect(missing).toEqual([]);
  expect(removedKeys(home.root)).toEqual([]);
});

test("a forget killed before its commit did not occur, and a completed one stays complete", async () => {
  const { home, app } = await filedPaper();
  await app.stop();
  rmSync(join(home.root, "problem-set"), { recursive: true });
  const missing = async (app: Bucket) => (await library(app)).missing.map((item) => item.key);
  const forget = (origin: string) => send(origin, "DELETE", "/api/missing/problem-set");

  await killAtGate(home, "PDF_BUCKET_TEST_RECORDS_CHANGED", forget);
  const interrupted = await serveBucket(home);
  expect(await missing(interrupted)).toEqual(["problem-set"]);
  expect(readOrganization(home.root).items["problem-set"]?.tags).toEqual(["E8"]);

  expect((await forget(interrupted.origin)).status).toBe(200);
  await interrupted.stop();
  const restarted = await serve(home);
  expect(await missing(restarted)).toEqual([]);
  expect(readOrganization(home.root).items).toEqual({});
});

test("a collection deletion keeps or removes its subcollections, memberships, activity and saved search together", async () => {
  const { home, app } = await filedPaper();
  const parent = await sends(app, "POST", "/api/collections", { name: "Lattices" });
  const child = await sends(app, "POST", "/api/collections", { name: "Even", parentId: parent.id });
  await sends(app, "POST", "/api/bulk/collections", {
    keys: ["problem-set"],
    add: [child.id],
    remove: [],
  });
  await sends(app, "POST", "/api/saved-searches", {
    name: "Even lattices",
    match: "all",
    rules: [{ field: "collection", operator: "is", value: child.id }],
  });
  const before = readOrganization(home.root);
  await app.stop();

  await killAtGate(home, "PDF_BUCKET_TEST_RECORDS_CHANGED", (origin) =>
    send(origin, "DELETE", `/api/collections/${parent.id}`),
  );
  expect(readOrganization(home.root)).toEqual(before);

  const restarted = await serve(home);
  await sends(restarted, "DELETE", `/api/collections/${parent.id}`);
  const after = readOrganization(home.root);
  expect(after.collections).toEqual([]);
  expect(after.savedSearches).toEqual([]);
  expect(after.items["problem-set"]).toMatchObject({ tags: ["E8"], collections: [] });
  expect(after.activity).toEqual(before.activity);
});

test("two processes that change the tags and the notes of one paper keep both changes", async () => {
  const { home, app } = await filedPaper();
  running.push(app);
  const other = await serve(home);
  const numbers = Array.from({ length: 10 }, (_, index) => index);

  await Promise.all(
    numbers.flatMap((number) => [
      sends(app, "POST", "/api/bulk/tags", {
        keys: ["problem-set"],
        add: [`tag-${number}`],
        remove: [],
      }),
      sends(other, "POST", "/api/items/problem-set/notes", { note: `note ${number}` }),
    ]),
  );

  const [item] = (await library(app)).items;
  expect(item?.tags.toSorted()).toEqual(["E8", ...numbers.map((number) => `tag-${number}`)]);
  expect(item?.notes.map((note) => note.note).toSorted()).toEqual([
    "The bound is in section 5.",
    ...numbers.map((number) => `note ${number}`),
  ]);
});

test("an export killed before it settles the removed keys is complete, and the next one settles them", async () => {
  const { home, app } = await filedPaper();
  const filing = readOrganization(home.root);
  await app.stop();
  rmSync(join(home.root, "problem-set"), { recursive: true });
  legacyStore(home.root, filing);
  writeFileSync(
    join(home.root, "removed.json"),
    JSON.stringify({ version: 1, keys: ["problem-set"] }),
  );

  await killAtGate(home, "PDF_BUCKET_TEST_RECORDS_CHANGED");
  expect(readIndexExport(home.indexExport)?.items).toEqual([]);
  expect(removedKeys(home.root)).toEqual(["problem-set"]);

  const restarted = await serve(home);
  await capture(restarted, lectureNotes, "lecture-notes.pdf");
  await exported(restarted, ["lecture-notes"]);
  expect(readOrganization(home.root).items).toEqual({});
  while (removedKeys(home.root).length > 0) {
    await Bun.sleep(20);
  }
});

test("a change that names a PDF the bucket lacks is refused and changes no record", async () => {
  const { home, app } = await filedPaper();
  running.push(app);
  const collection = await sends(app, "POST", "/api/collections", { name: "Lattices" });
  const provenance = (await library(app)).items[0]?.provenance;
  const before = readOrganization(home.root);
  const refused = [
    await send(app.origin, "POST", "/api/bulk/tags", { keys: ["absent"], add: ["x"], remove: [] }),
    await send(app.origin, "POST", "/api/bulk/collections", {
      keys: ["problem-set", "absent"],
      add: [collection.id],
      remove: [],
    }),
    await send(app.origin, "POST", "/api/items/absent/notes", { note: "x" }),
    await send(app.origin, "PUT", "/api/items/absent/reading", {
      page: 1,
      pages: 2,
      zoom: 1,
      edition: provenance,
    }),
  ];

  for (const response of refused) {
    expect(response.status).toBe(404);
    expect(ApiErrorSchema.parse(await response.json()).error.kind).toBe("unknown_item");
  }
  expect(readOrganization(home.root)).toEqual(before);
});

const at = "2026-01-02T03:04:05.000Z";
const FILING: Organization = {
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
        { id: "note-2", note: "Second", dateAdded: at, dateModified: at },
        { id: "note-1", note: "First", dateAdded: at, dateModified: "2026-01-03T03:04:05.000Z" },
      ],
      reading: { status: "viewed", page: 2, pages: 3, zoom: 1.25, viewedAt: at },
      sourceCheck: { status: "unchecked" },
      mirrors: [
        { url: "https://b.example.org/p.pdf", check: { status: "unchecked" } },
        { url: "https://a.example.org/p.pdf", check: { status: "unchecked" } },
      ],
      modifiedAt: at,
      zotero: {
        itemKey: "ABCD2345",
        sentAt: at,
        method: "page_metadata",
        steps: [{ step: "fields" }, { step: "pdf", attachmentKey: "EFGH6789" }],
        pendingReplacement: { attachmentKey: "JKLM2345", replacedKey: "EFGH6789" },
      },
    },
    lost: { ...unfiled({ captured_at: at }), tags: ["kept without its PDF"] },
  },
  activity: [
    { kind: "created", at, collectionId: "forms" },
    { kind: "filed", at, collectionId: "deleted-earlier", count: 2 },
    { kind: "tagged", at, collectionId: "forms", count: 1, tags: ["z"] },
  ],
  preferences: { outlineOnOpen: true, theme: "dark", readerNightMode: true },
};
const session = (id: string, key: string): ReadingSession => ({
  id,
  key,
  openedAt: at,
  lastSeenAt: at,
  pages: [{ page: 1, seconds: 42 }],
  item: {
    title: key,
    authors: [],
    year: null,
    abstract: null,
    pdfUrl: "https://example.org/a.pdf",
  },
});
const SESSIONS = [
  session("8a6f0b1e-2c1d-4d5e-9f00-1a2b3c4d5e6f", "deleted-earlier"),
  session("1a6f0b1e-2c1d-4d5e-9f00-1a2b3c4d5e6f", "problem-set"),
];

async function legacyHome() {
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

const LEGACY_FILES = ["organization.json", "reading-sessions.json", "removed.json"];
const bytesIn = (directory: string) =>
  Object.fromEntries(
    LEGACY_FILES.map((name) => [name, readFileSync(join(directory, name), "utf8")]),
  );

async function sessionsOf(app: Bucket) {
  return ReadingSessionSchema.array().parse(await sends(app, "GET", "/api/reading-sessions"));
}

test.each([
  ["no gate", undefined],
  ["PDF_BUCKET_TEST_IMPORT_READY", "PDF_BUCKET_TEST_IMPORT_READY"],
  ["PDF_BUCKET_TEST_IMPORT_COMMITTED", "PDF_BUCKET_TEST_IMPORT_COMMITTED"],
])(
  "the import keeps each JSON record and the original files, with a kill at %s",
  async (_, gate) => {
    const home = await legacyHome();
    const originals = bytesIn(home.root);
    const pdf = readFileSync(pdfOf(home.root, "problem-set"));

    if (gate !== undefined) {
      await killAtGate(home, gate);
    }
    const app = await serve(home);

    expect(readOrganization(home.root)).toEqual(FILING);
    expect(removedKeys(home.root)).toEqual(["gone"]);
    expect((await sessionsOf(app)).toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(
      SESSIONS.toSorted((a, b) => a.id.localeCompare(b.id)),
    );
    expect(bytesIn(join(home.root, "legacy-records"))).toEqual(originals);
    expect(LEGACY_FILES.filter((name) => existsSync(join(home.root, name)))).toEqual([]);
    expect(readFileSync(pdfOf(home.root, "problem-set"))).toEqual(pdf);
    const [item] = (await library(app)).items;
    expect(item).toMatchObject({
      tags: ["z", "a"],
      collections: FILING.items["problem-set"]?.collections,
    });
  },
);

test.each([
  ["organization.json", "{not json"],
  ["reading-sessions.json", '{"version":1,"sessions":[{}]}'],
  ["removed.json", '{"version":1,"keys":[3]}'],
])(
  "a start stops at an invalid %s and changes nothing until it is corrected",
  async (name, text) => {
    const home = await legacyHome();
    const file = join(home.root, name);
    const correct = readFileSync(file, "utf8");
    writeFileSync(file, text);
    const before = bytesIn(home.root);

    const printed = await failedStart(home);

    expect(printed).toStartWith(`pdf-bucket: legacy records: ${file}: `);
    expect(printed.trimEnd().split("\n")).toHaveLength(1);
    expect(bytesIn(home.root)).toEqual(before);
    expect(readdirSync(home.root).sort()).toEqual([...LEGACY_FILES, "problem-set"].sort());

    writeFileSync(file, correct);
    await serve(home);
    expect(readOrganization(home.root)).toEqual(FILING);
  },
);

test("a JSON record file that differs from the imported one stops the start and stays", async () => {
  const home = await legacyHome();
  await (await serveBucket(home)).stop();
  const file = join(home.root, "organization.json");
  writeFileSync(file, JSON.stringify(NO_FILING));

  expect(await failedStart(home)).toBe(
    `pdf-bucket: legacy records: ${file}: differs from the imported file; move it away to start\n`,
  );
  expect(readFileSync(file, "utf8")).toBe(JSON.stringify(NO_FILING));
  expect(readOrganization(home.root)).toEqual(FILING);
});

test("a database of a later schema version stops the start and does not change", async () => {
  const { home, app } = await filedPaper();
  await app.stop();
  onRecords(home.root, (records) => {
    records.run("PRAGMA user_version = 2");
    records.run("PRAGMA wal_checkpoint(TRUNCATE)");
  });
  const file = recordsFile(home.root);
  const before = readFileSync(file);

  expect(await failedStart(home)).toBe(
    `pdf-bucket: ${file}: schema version 2 is later than version 1 of this program\n`,
  );
  expect(readFileSync(file)).toEqual(before);
});

function loseRecords(root: string) {
  for (const name of readdirSync(root)) {
    if (name.startsWith("bucket.sqlite")) {
      unlinkSync(join(root, name));
    }
  }
}

test("a lost database comes back from the PDFs and the index export in one start", async () => {
  const { home, app } = await filedPaper();
  await sends(app, "POST", "/api/reading-sessions", {
    id: "8a6f0b1e-2c1d-4d5e-9f00-1a2b3c4d5e6f",
    key: "problem-set",
    openedAt: at,
    lastSeenAt: at,
    pages: [{ page: 1, seconds: 42 }],
  });
  const before = { library: await library(app), sessions: await sessionsOf(app) };
  while (readIndexExport(home.indexExport)?.sessions.length !== 1) {
    await Bun.sleep(20);
  }
  await app.stop();
  const exportBefore = readFileSync(home.indexExport, "utf8");
  loseRecords(home.root);

  const restarted = await serve(home);

  expect({ library: await library(restarted), sessions: await sessionsOf(restarted) }).toEqual(
    before,
  );
  const again = join(home.home, "again.json");
  expect((await bucketCommand(home.home, ["export-index", again])).exitCode).toBe(0);
  expect(readFileSync(again, "utf8")).toBe(exportBefore);
});

test("filing that has no JSON file comes from the export, and sessions from their own file", async () => {
  const { home, app } = await filedPaper();
  await app.stop();
  loseRecords(home.root);
  writeFileSync(
    join(home.root, "reading-sessions.json"),
    JSON.stringify({ version: 1, sessions: SESSIONS }),
  );

  const restarted = await serve(home);

  await expectKept(restarted);
  expect(await sessionsOf(restarted)).toHaveLength(2);
});

test("a start that needs an invalid index export stops, and one start after the correction restores the filing", async () => {
  const { home, app } = await filedPaper();
  await app.stop();
  loseRecords(home.root);
  const correct = readFileSync(home.indexExport, "utf8");
  writeFileSync(home.indexExport, '{"version":3}');

  const printed = await failedStart(home);

  expect(printed).toStartWith(`pdf-bucket: index export: ${home.indexExport}: `);
  expect(readFileSync(home.indexExport, "utf8")).toBe('{"version":3}');
  expect(readdirSync(home.root)).toEqual(["problem-set"]);

  writeFileSync(home.indexExport, correct);
  await expectKept(await serve(home));
});

test("PDFs without any record are in the library with their embedded data and no filing", async () => {
  const { home, app } = await filedPaper();
  const before = (await library(app)).items[0];
  await app.stop();
  loseRecords(home.root);
  rmSync(home.indexExport);

  const { items } = await library(await serve(home));

  expect(
    items.map((item) => [item.id, item.title, item.provenance, item.tags, item.notes]),
  ).toEqual([["problem-set", before?.title, before?.provenance, [], []]]);
});

test("import-index as the first command keeps the JSON filing and refuses the export", async () => {
  const { home, app } = await filedPaper();
  await app.stop();
  const file = join(home.home, "other.json");
  renameSync(home.indexExport, file);
  legacyStore(home.root, FILING);

  const refused = await bucketCommand(home.home, ["import-index", file]);

  expect(refused.exitCode).toBe(1);
  expect(refused.stderr).toContain(recordsFile(home.root));
  expect(readOrganization(home.root)).toEqual(FILING);
});

test("import-index restores the filing and sessions of its file into a directory without records", async () => {
  const { home, app } = await filedPaper();
  await app.stop();
  const file = join(home.home, "other.json");
  renameSync(home.indexExport, file);
  const filing = readOrganization(home.root);
  rmSync(home.root, { recursive: true });

  expect((await bucketCommand(home.home, ["import-index", file])).exitCode).toBe(0);
  expect(readOrganization(home.root)).toEqual(filing);
});

async function twoPapers() {
  const home = bucketHome();
  const app = await serve(home);
  const problems = await capture(app, problemSet, "problem-set.pdf");
  const lectures = await capture(app, lectureNotes, "lecture-notes.pdf");
  await sends(app, "POST", "/api/bulk/tags", { keys: ["problem-set"], add: ["E8"], remove: [] });
  return { home, app, problems, lectures };
}

const titles = async (app: Bucket) =>
  (await library(app)).items.map((item) => [item.id, item.title]);

test("a paper opens and is found by its digest while the directories of the other papers are closed", async () => {
  const { home, app, problems } = await twoPapers();
  const other = join(home.root, "lecture-notes");
  chmodSync(other, 0o000);
  try {
    expect((await app.request("/read/problem-set")).status).toBe(200);
    const pdf = await app.request("/pdf/problem-set.pdf");
    expect(new Uint8Array(await pdf.arrayBuffer())).toEqual(
      new Uint8Array(readFileSync(pdfOf(home.root, "problem-set"))),
    );
    const again = await capture(app, problemSet, "another-name.pdf");
    expect([again.key, again.existing, again.stored_sha256]).toEqual([
      "problem-set",
      true,
      problems.stored_sha256,
    ]);
  } finally {
    chmodSync(other, 0o755);
  }
});

test("a start shows the PDFs that another program changed, added and removed, and reads no other PDF", async () => {
  const { home, app } = await twoPapers();
  const added = bucketHome();
  const elsewhere = await serve(added);
  const thirdPaper = new Uint8Array(
    readFileSync(join(import.meta.dir, "fixtures/outlined-notes.pdf")),
  );
  await capture(elsewhere, thirdPaper, "outlined-notes.pdf");
  await capture(app, new Uint8Array([...problemSet, 10]), "removed.pdf");
  const [problems] = (await library(app)).items.filter((item) => item.id === "problem-set");
  await app.stop();
  await recordMetadata(home.root, "lecture-notes", "manual", {
    title: "Lectures on quadratic forms",
    authors: ["R. Borcherds"],
    year: 1998,
  });
  cpSync(join(added.root, "outlined-notes"), join(home.root, "outlined-notes"), {
    recursive: true,
  });
  rmSync(join(home.root, "removed"), { recursive: true });
  chmodSync(pdfOf(home.root, "problem-set"), 0o000);

  const restarted = await serve(home);

  expect((await restarted.request("/read/removed")).status).toBe(404);
  const found = await capture(restarted, thirdPaper, "another-name.pdf");
  expect([found.key, found.existing]).toEqual(["outlined-notes", true]);
  const listed = await library(restarted);
  expect(listed.unreadable).toEqual([]);
  expect(listed.items.map((item) => item.id)).toEqual([
    "lecture-notes",
    "outlined-notes",
    "problem-set",
  ]);
  expect(listed.items[0]?.title).toBe("Lectures on quadratic forms");
  expect(listed.items[2]).toEqual(problems);
});

test("rebuild-catalog makes the catalog equal to the PDFs and keeps the filing", async () => {
  const { home, app } = await twoPapers();
  const before = await library(app);
  onRecords(home.root, (records) =>
    records.run("UPDATE catalog SET record = json_set(record, '$.title.text', 'Stale title')"),
  );
  expect(await titles(app)).toEqual([
    ["lecture-notes", "Stale title"],
    ["problem-set", "Stale title"],
  ]);

  const rebuilt = await bucketCommand(home.home, ["rebuild-catalog"]);

  expect(rebuilt).toEqual({ stdout: "catalogued 2 items\n", stderr: "", exitCode: 0 });
  expect(await library(app)).toEqual(before);
});

test("rebuild-catalog names each PDF that it cannot read and catalogues the others", async () => {
  const { home, app } = await twoPapers();
  mkdirSync(join(home.root, "broken"));
  writeFileSync(pdfOf(home.root, "broken"), "%PDF-1.7\nno objects");

  const rebuilt = await bucketCommand(home.home, ["rebuild-catalog"]);

  expect(rebuilt.exitCode).toBe(1);
  expect(rebuilt.stdout).toBe("catalogued 2 items\n");
  const [unreadable] = (await library(app)).unreadable;
  expect(rebuilt.stderr).toBe(`broken: ${unreadable?.message}\n`);
});

test("a promoted paper whose PDF is gone stays in the missing list, the catalog and the next export", async () => {
  const { home, app, problems } = await twoPapers();
  const lineage = {
    originalKey: "problem-set",
    originalProvenance: {
      ...problems.provenance,
      pdf_url: "https://example.org/the-first-source.pdf",
    },
    preferredKey: "problem-set",
    discoveredSourceUrl: problems.provenance.pdf_url,
    promotedAt: at,
  };
  await embedLineage(home.root, "problem-set", lineage);
  const [, promoted] = (await library(app)).items;
  expect(promoted?.sourceLineage).toEqual(lineage);
  await exported(app, ["lecture-notes", "problem-set"]);
  unlinkSync(pdfOf(home.root, "problem-set"));

  const missing = async () => {
    const listed = await library(app);
    return [listed.items.map((item) => item.id), listed.missing.map((item) => item.key)];
  };
  expect(await missing()).toEqual([["lecture-notes"], ["problem-set"]]);
  const rebuilt = await bucketCommand(home.home, ["rebuild-catalog"]);
  expect(rebuilt).toEqual({ stdout: "catalogued 1 items\n", stderr: "", exitCode: 0 });
  expect(await missing()).toEqual([["lecture-notes"], ["problem-set"]]);

  const file = join(home.home, "next.json");
  expect((await bucketCommand(home.home, ["export-index", file])).exitCode).toBe(0);
  const entry = readIndexExport(file)?.items.find((item) => item.key === "problem-set");
  expect(entry?.provenance).toEqual(problems.provenance);
  expect(entry?.filing.sourceLineage).toEqual(lineage);
  expect(entry?.filing.tags).toEqual(["E8"]);
});

const LINEAGE_AT = "2026-02-02T03:04:05.000Z";
const token = (key: string) =>
  `${Buffer.from(key).toString("hex")}-00000000-0000-4000-8000-000000000001`;
const TAGGED: Organization = {
  ...NO_FILING,
  items: { "problem-set": { ...unfiled({ captured_at: at }), tags: ["E8"] } },
};

async function storedProvenance(root: string, key: string) {
  const [item] = await listItems(root, [key]);
  if (item === undefined) {
    throw new Error(`${key} is not stored`);
  }
  return item.provenance;
}

async function unfinishedReplacement(preferredKey = "problem-set") {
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

const directoriesOf = (root: string) =>
  readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

test.each(["before", "after"])(
  "the import settles a source replacement that the JSON version left %s its exchange",
  async (moment) => {
    const { home, old, replacement, sourceUrl, hide } = await unfinishedReplacement();
    const exchanged = moment === "after";
    hide(`.replacement-${token("problem-set")}`, "problem-set.pdf", exchanged ? old : replacement);
    if (exchanged) {
      writeFileSync(pdfOf(home.root, "problem-set"), replacement);
    }

    const app = await serve(home);

    const { items } = await library(app);
    expect(items.map((item) => [item.id, item.tags, item.provenance.pdf_url])).toEqual([
      ["problem-set", ["E8"], exchanged ? sourceUrl : "https://example.org/problem-set.pdf"],
    ]);
    expect(items[0]?.sourceLineage?.promotedAt).toBe(exchanged ? LINEAGE_AT : undefined);
    expect(readFileSync(pdfOf(home.root, "problem-set"))).toEqual(exchanged ? replacement : old);
    expect(directoriesOf(home.root)).toEqual(["legacy-records", "problem-set"]);
  },
);

test.each(["before", "after"])(
  "the import settles a linked arXiv item that the JSON version hid %s the exchange",
  async (moment) => {
    const { home, old, replacement, linked, hide } = await unfinishedReplacement("linked");
    const exchanged = moment === "after";
    hide(`.linked-retired-${token("linked")}`, "linked.pdf", linked);
    if (exchanged) {
      writeFileSync(pdfOf(home.root, "problem-set"), replacement);
    }

    const app = await serve(home);

    const { items } = await library(app);
    expect(items.map((item) => item.id)).toEqual(
      exchanged ? ["problem-set"] : ["linked", "problem-set"],
    );
    expect(readFileSync(pdfOf(home.root, "problem-set"))).toEqual(exchanged ? replacement : old);
    if (!exchanged) {
      expect(readFileSync(pdfOf(home.root, "linked"))).toEqual(linked);
    }
    expect(directoriesOf(home.root)).toEqual(
      exchanged ? ["legacy-records", "problem-set"] : ["legacy-records", "linked", "problem-set"],
    );
  },
);

test.each([
  ["key", "# Previous\n"],
  ["restored", "# Current\n"],
])(
  "the import settles an extraction whose rollback directory has the file %s",
  async (marker, expected) => {
    const { home, hide } = await unfinishedReplacement();
    const markdown = join(home.root, "problem-set", "problem-set.md");
    writeFileSync(markdown, "# Current\n");
    writeFileSync(join(home.root, "problem-set", "my-notes.txt"), "independent paper data");
    hide(".extraction-rollback", marker, "problem-set");
    if (marker === "key") {
      hide(".extraction-rollback", "markdown", "# Previous\n");
      hide(".extraction-rollback", "no-artifacts", "");
    }

    const app = await serve(home);

    expect((await library(app)).items.map((item) => item.id)).toEqual(["problem-set"]);
    expect(readFileSync(markdown, "utf8")).toBe(expected);
    expect(readFileSync(join(home.root, "problem-set", "my-notes.txt"), "utf8")).toBe(
      "independent paper data",
    );
    expect(directoriesOf(home.root)).toEqual(["legacy-records", "problem-set"]);
  },
);

test("the import keeps a promoted paper of the JSON version whose PDF is gone", async () => {
  const { home, replacement, sourceUrl, hide } = await unfinishedReplacement();
  const promotion = `.promotion-${token("problem-set")}`;
  hide(promotion, "source.pdf", replacement);
  rmSync(join(home.root, "problem-set"), { recursive: true });

  const app = await serve(home);

  const { items, missing } = await library(app);
  expect(items).toEqual([]);
  expect(missing.map((item) => [item.key, item.provenance.pdf_url])).toEqual([
    ["problem-set", sourceUrl],
  ]);
  await exported(app, ["problem-set"]);
  const entry = readIndexExport(app.indexExport)?.items[0];
  expect(entry?.filing.tags).toEqual(["E8"]);
  expect(entry?.filing.sourceLineage).toMatchObject({
    originalKey: "problem-set",
    promotedAt: LINEAGE_AT,
  });
  expect(directoriesOf(home.root)).toEqual(["legacy-records"]);
  expect(readFileSync(join(home.root, "legacy-records", promotion, "source.pdf"))).toEqual(
    replacement,
  );
});

test("a hidden directory that the import cannot classify stays, is named, and hides no paper", async () => {
  const { home, hide } = await unfinishedReplacement();
  const unknown = {
    [`.promotion-${token("damaged")}`]: "source.pdf",
    [`.replacement-${token("unrelated")}`]: "pending.pdf",
    [`.linked-retired-${token("unrelated")}`]: "notes.txt",
  };
  for (const [directory, name] of Object.entries(unknown)) {
    hide(directory, name, "user data");
  }

  for (const start of ["import", "restart"]) {
    const app = await serveBucket(home);
    const { items, unreadable } = await library(app);
    await app.stop();
    expect(
      items.map((item) => item.id),
      start,
    ).toEqual(["problem-set"]);
    expect(unreadable.map((entry) => entry.file).sort(), start).toEqual(
      Object.keys(unknown).sort(),
    );
    for (const [directory, name] of Object.entries(unknown)) {
      expect(readFileSync(join(home.root, directory, name), "utf8")).toBe("user data");
    }
  }
});
