import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { failedStart } from "./bucket";
import {
  bucketCommand,
  embedLineage,
  expectKept,
  exported,
  FILED_AT,
  FILING,
  filedPaper,
  legacyStore,
  library,
  pdfOf,
  readIndexExport,
  readOrganization,
  recordsFile,
  removeHomes,
  SESSIONS,
  sends,
  serve,
  sessionsOf,
  twoPapers,
} from "./store";

setDefaultTimeout(30_000);
afterAll(removeHomes);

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
    openedAt: FILED_AT,
    lastSeenAt: FILED_AT,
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
    promotedAt: FILED_AT,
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

test("a promoted paper whose PDF is gone is listed and can be forgotten while no index export exists", async () => {
  const { home, app, problems } = await twoPapers();
  await embedLineage(home.root, "problem-set", {
    originalKey: "problem-set",
    originalProvenance: problems.provenance,
    preferredKey: "problem-set",
    discoveredSourceUrl: problems.provenance.pdf_url,
    promotedAt: FILED_AT,
  });
  expect((await library(app)).items).toHaveLength(2);
  await app.stop();
  unlinkSync(pdfOf(home.root, "problem-set"));
  rmSync(home.indexExport);
  chmodSync(dirname(home.indexExport), 0o555);

  const restarted = await serve(home);

  const { items, missing } = await library(restarted);
  expect(items.map((item) => item.id)).toEqual(["lecture-notes"]);
  expect(missing.map((item) => [item.key, item.provenance.pdf_url])).toEqual([
    ["problem-set", problems.provenance.pdf_url],
  ]);
  await sends(restarted, "DELETE", "/api/missing/problem-set");
  expect((await library(restarted)).missing).toEqual([]);
});
