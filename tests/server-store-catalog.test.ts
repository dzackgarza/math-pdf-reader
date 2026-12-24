import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Bucket } from "./bucket";
import {
  bucketCommand,
  bucketHome,
  capture,
  library,
  onRecords,
  pdfOf,
  problemSet,
  recordMetadata,
  removeHomes,
  serve,
  twoPapers,
} from "./store";

setDefaultTimeout(30_000);
afterAll(removeHomes);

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
