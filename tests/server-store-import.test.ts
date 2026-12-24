import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { killAtGate, serveBucket } from "./bucket";
import {
  bytesIn,
  directoriesOf,
  exported,
  FILING,
  LEGACY_FILES,
  LINEAGE_AT,
  legacyHome,
  library,
  operationToken,
  pdfOf,
  readIndexExport,
  readOrganization,
  removedKeys,
  removeHomes,
  SESSIONS,
  serve,
  sessionsOf,
  unfinishedReplacement,
} from "./store";

setDefaultTimeout(30_000);
afterAll(removeHomes);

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

test("the import keeps a promoted paper of the JSON version whose PDF is gone", async () => {
  const { home, replacement, sourceUrl, hide } = await unfinishedReplacement();
  const promotion = `.promotion-${operationToken("problem-set")}`;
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
    [`.promotion-${operationToken("damaged")}`]: "source.pdf",
    [`.replacement-${operationToken("unrelated")}`]: "pending.pdf",
    [`.linked-retired-${operationToken("unrelated")}`]: "notes.txt",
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
