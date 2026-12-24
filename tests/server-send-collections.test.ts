import { expect, test } from "bun:test";
import { join } from "node:path";
import { ApiErrorSchema, LibraryPayloadSchema, SendResponseSchema } from "../src/contract/library";
import {
  capture,
  lectureNotesPath,
  libraryItem,
  problemSetPath,
  send,
  sendJson,
  stubbedBucket,
} from "./zotero-stub";

const LATTICES_URL = "https://www.math.example.edu/~author/lattices.pdf";

test("Send to Zotero files the new Zotero item in the collection selected in Zotero", async () => {
  const { bucket, zotero } = await stubbedBucket();
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  await capture(bucket, "lattices");

  const response = await send(bucket, "lattices");

  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(body).toMatchObject({
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  const sent = SendResponseSchema.parse(body);
  expect(sent.created).toBe(true);
  expect(zotero.items.get(sent.itemKey)?.collections).toEqual(["LATT2345"]);
});

test("Send to Zotero files a work Zotero already holds in the selected collection", async () => {
  const { bucket, zotero } = await stubbedBucket();
  zotero.items.set("HELD2345", {
    key: "HELD2345",
    url: LATTICES_URL,
    collections: ["OLDC2345"],
    fields: {},
    deleted: false,
  });
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  await capture(bucket, "lattices");

  const response = await send(bucket, "lattices");

  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(body).toMatchObject({
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  expect(SendResponseSchema.parse(body)).toMatchObject({ itemKey: "HELD2345", created: false });
  expect(zotero.items.get("HELD2345")?.collections).toEqual([
    "OLDC2345",
    "LATT2345",
  ]);
});

test("Send to Zotero with the library root selected in Zotero files the item in no collection", async () => {
  const { bucket, zotero } = await stubbedBucket();
  zotero.selection = { kind: "library_root" };
  await capture(bucket, "lattices");

  const response = await send(bucket, "lattices");

  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(body).toMatchObject({ target: { kind: "library" } });
  const sent = SendResponseSchema.parse(body);
  expect(zotero.items.get(sent.itemKey)?.collections).toEqual([]);
  expect(zotero.writes()).toContain("get_selected_collection");
});

test("Send to Zotero with no Zotero window open says so and makes no Zotero item", async () => {
  const { bucket, zotero } = await stubbedBucket();
  zotero.selection = { kind: "no_window" };
  await capture(bucket, "lattices");

  const response = await send(bucket, "lattices");

  expect(response.status).toBe(502);
  expect(ApiErrorSchema.parse(await response.json()).error).toEqual({
    kind: "zotero_failed",
    message:
      "Zotero refused get_selected_collection (409 Conflict): No Zotero window is open, so no collection is selected.",
  });
  expect(zotero.writes()).not.toContain("import_from_url");
  expect(zotero.items.size).toBe(0);
  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({ status: "unsent" });
});

test("a send leaves a paper in the library when a Keep offline collection holds it, directly or through a subcollection, and removes any other paper", async () => {
  const { bucket } = await stubbedBucket();
  await capture(bucket, "direct", lectureNotesPath);
  await capture(bucket, "nested", problemSetPath);
  await capture(bucket, "outside", join(import.meta.dir, "fixtures/long-notes.pdf"));
  const offline = await (
    await sendJson(bucket, "POST", "/api/collections", { name: "Offline shelf" })
  ).json();
  const shelf = await (
    await sendJson(bucket, "POST", "/api/collections", {
      name: "Lower shelf",
      parentId: offline.id,
    })
  ).json();
  const other = await (
    await sendJson(bucket, "POST", "/api/collections", { name: "Elsewhere" })
  ).json();
  expect(
    (await sendJson(bucket, "PATCH", `/api/collections/${offline.id}`, { keepOffline: true }))
      .status,
  ).toBe(200);
  for (const [key, collection] of [
    ["direct", offline.id],
    ["nested", shelf.id],
    ["outside", other.id],
  ]) {
    await sendJson(bucket, "POST", "/api/bulk/collections", {
      keys: [key],
      add: [collection],
      remove: [],
    });
  }

  const kept = [];
  for (const key of ["direct", "nested", "outside"]) {
    const response = await send(bucket, key);
    expect(response.status).toBe(200);
    kept.push([key, SendResponseSchema.parse(await response.json()).kept]);
  }

  expect(kept).toEqual([
    ["direct", true],
    ["nested", true],
    ["outside", false],
  ]);
  const payload = LibraryPayloadSchema.parse(
    await (await bucket.request("/api/library")).json(),
  );
  expect(payload.items.map((candidate) => candidate.id).sort()).toEqual([
    "direct",
    "nested",
  ]);
  expect((await bucket.request("/read/direct")).status).toBe(200);
  expect((await bucket.request("/read/nested")).status).toBe(200);
  expect((await bucket.request("/read/outside")).status).toBe(404);
}, 30_000);
