import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ApiErrorSchema } from "../src/contract/library";
import { type Bucket, killAtGate, serveBucket } from "./bucket";
import {
  capture,
  exported,
  filedPaper,
  lectureNotes,
  legacyStore,
  library,
  readIndexExport,
  readOrganization,
  removedKeys,
  removeHomes,
  running,
  sendJson,
  sends,
  serve,
} from "./store";

setDefaultTimeout(30_000);
afterAll(removeHomes);

test("a forget killed before its commit did not occur, and a completed one stays complete", async () => {
  const { home, app } = await filedPaper();
  await app.stop();
  rmSync(join(home.root, "problem-set"), { recursive: true });
  const missing = async (app: Bucket) => (await library(app)).missing.map((item) => item.key);
  const forget = (origin: string) => sendJson(origin, "DELETE", "/api/missing/problem-set");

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
    sendJson(origin, "DELETE", `/api/collections/${parent.id}`),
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
    await sendJson(app.origin, "POST", "/api/bulk/tags", {
      keys: ["absent"],
      add: ["x"],
      remove: [],
    }),
    await sendJson(app.origin, "POST", "/api/bulk/collections", {
      keys: ["problem-set", "absent"],
      add: [collection.id],
      remove: [],
    }),
    await sendJson(app.origin, "POST", "/api/items/absent/notes", { note: "x" }),
    await sendJson(app.origin, "PUT", "/api/items/absent/reading", {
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
