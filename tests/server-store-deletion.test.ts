import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { killAtGate } from "./bucket";
import {
  bucketHome,
  capture,
  expectKept,
  filedPaper,
  legacyStore,
  library,
  pdfOf,
  problemSet,
  readOrganization,
  removedKeys,
  removeHomes,
  sendJson,
  serve,
  unfiled,
} from "./store";

setDefaultTimeout(30_000);
afterAll(removeHomes);

const REMOVAL_GATES = [
  ["PDF_BUCKET_TEST_RECORDS_CHANGED", false],
  ["PDF_BUCKET_TEST_REMOVAL_INTENDED", false],
  ["PDF_BUCKET_TEST_REMOVAL_TRASHED", true],
] as const;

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

test.each(REMOVAL_GATES)(
  "a deletion killed at %s is complete or did not occur",
  async (gate, gone) => {
    const { home, app } = await filedPaper();
    const bytes = readFileSync(pdfOf(home.root, "problem-set"));
    await app.stop();

    await killAtGate(home, gate, (origin) => sendJson(origin, "DELETE", "/api/items/problem-set"));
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
    sendJson(origin, "DELETE", "/api/items/problem-set"),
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
