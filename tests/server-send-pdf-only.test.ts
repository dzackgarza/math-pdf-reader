import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ApiErrorSchema, SendResponseSchema, type ZoteroRecord } from "../src/contract/library";
import { recordZotero } from "./store";
import {
  capture,
  emptyBucket,
  errorKind,
  expectPaperKept,
  keepOffline,
  LATER_STEPS,
  libraryItem,
  localPaper,
  refusesCollectionName,
  sendPdfOnly,
  stubbedBucket,
  unnamedStandalone,
  type ZoteroStub,
} from "./zotero-stub";

const STANDALONE: ZoteroRecord = {
  itemKey: "QRST2345",
  sentAt: "2026-09-23T18:00:00.000Z",
  method: "standalone_attachment",
  steps: [{ step: "pdf", attachmentKey: "QRST2345" }],
};

function standaloneKey(zotero: ZoteroStub): string {
  const [child] = zotero.standalone;
  if (child === undefined) {
    throw new Error("Zotero holds no standalone PDF");
  }
  return child.key;
}

test("Send PDF Only refuses an item with notes or Markdown, which a standalone PDF cannot hold", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");
  await bucket.request("/api/items/lattices/notes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      note: "Lemma 2 needs the sign convention of section 1.",
    }),
  });
  writeFileSync(join(bucket.root, "lattices", "lattices.md"), "# Lattices and Quadratic Forms\n");
  const before = await localPaper(bucket, "lattices");

  const response = await bucket.request("/api/items/lattices/zotero/pdf-only", {
    method: "POST",
  });

  expect(ApiErrorSchema.parse(await response.json()).error).toMatchObject({
    kind: "pdf_only_refused",
    message:
      "lattices has a note and an extraction's Markdown, which a standalone PDF in Zotero cannot hold: send it to a Zotero item",
  });
  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({
    status: "unsent",
  });
  await expectPaperKept(bucket, "lattices", before);
});

test("Send PDF Only while Zotero is not running says to start Zotero and records nothing", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");

  const response = await bucket.request("/api/items/lattices/zotero/pdf-only", {
    method: "POST",
  });

  expect(await errorKind(response)).toBe("zotero_unavailable");
  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({
    status: "unsent",
  });
});

test("a standalone PDF in Zotero owes nothing more, and every send of it is refused", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");
  recordZotero(bucket.root, "lattices", STANDALONE);
  writeFileSync(join(bucket.root, "lattices", "lattices.md"), "# Lattices and Quadratic Forms\n");

  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: STANDALONE,
    pending: [],
  });
  const sends = await Promise.all(
    ["/zotero", "/zotero/extracted", "/zotero/pdf-only"].map((route) =>
      bucket.request(`/api/items/lattices${route}`, { method: "POST" }),
    ),
  );

  expect(await Promise.all(sends.map(errorKind))).toEqual([
    "already_sent",
    "already_sent",
    "already_sent",
  ]);
});

test("Send PDF Only retains the paper until the target collection can be named", async () => {
  const { bucket, zotero } = await stubbedBucket({ quota: "fail" });
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  await capture(bucket, "lattices");
  const before = await localPaper(bucket, "lattices");
  zotero.refuse = refusesCollectionName;

  const failed = await sendPdfOnly(bucket, "lattices");

  expect(failed.status).toBe(502);
  expect(await errorKind(failed)).toBe("zotero_failed");
  expect(zotero.standalone).toHaveLength(1);
  const attachmentKey = standaloneKey(zotero);
  await expectPaperKept(bucket, "lattices", before);
  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: {
      itemKey: attachmentKey,
      pendingCollectionKey: "LATT2345",
      sentAt: expect.any(String),
      method: "standalone_attachment",
      steps: [{ step: "pdf", attachmentKey }],
    },
    pending: [],
  });

  zotero.refuse = null;
  const response = await sendPdfOnly(bucket, "lattices");

  expect(response.status).toBe(200);
  expect(SendResponseSchema.parse(await response.json())).toEqual({
    itemKey: attachmentKey,
    created: false,
    performed: [],
    kept: false,
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  expect(zotero.standalone).toHaveLength(1);
  expect(await libraryItem(bucket, "lattices")).toBeUndefined();
  expect((await bucket.request("/read/lattices")).status).toBe(404);
});

test("a note added after an accepted Send PDF Only is not lost: the next one refuses and keeps the paper", async () => {
  const { bucket, zotero, sentFirst } = await unnamedStandalone();
  await LATER_STEPS.notes.prepare(bucket);
  const before = await localPaper(bucket, "k3-surfaces");

  const retried = await sendPdfOnly(bucket, "k3-surfaces");

  await expectPaperKept(bucket, "k3-surfaces", before);
  expect(retried.status).toBe(409);
  expect(ApiErrorSchema.parse(await retried.json()).error).toMatchObject({
    kind: "pdf_only_refused",
    message: `k3-surfaces has a note, which its standalone PDF ${sentFirst} in Zotero cannot hold: the paper stays in the library while it has a note`,
  });
  expect(zotero.standalone.map((child) => child.key)).toEqual([sentFirst]);

  const [note] = (await libraryItem(bucket, "k3-surfaces"))?.notes ?? [];
  await bucket.request(`/api/items/k3-surfaces/notes/${note?.id}`, { method: "DELETE" });
  const finished = await sendPdfOnly(bucket, "k3-surfaces");

  expect(finished.status).toBe(200);
  expect(await libraryItem(bucket, "k3-surfaces")).toBeUndefined();
  expect(zotero.standalone).toHaveLength(1);
}, 30_000);

test("Send PDF Only of a paper that Keep offline holds owes nothing once the target collection is named", async () => {
  const { bucket, zotero } = await stubbedBucket(undefined, { existingPaper: true });
  await keepOffline(bucket, "lattices");
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  const before = await localPaper(bucket, "lattices");
  zotero.refuse = refusesCollectionName;
  expect(await errorKind(await sendPdfOnly(bucket, "lattices"))).toBe("zotero_failed");
  const attachmentKey = standaloneKey(zotero);

  zotero.refuse = null;
  const response = await sendPdfOnly(bucket, "lattices");

  expect(SendResponseSchema.parse(await response.json())).toEqual({
    itemKey: attachmentKey,
    created: false,
    performed: [],
    kept: true,
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  expect(zotero.standalone).toHaveLength(1);
  await expectPaperKept(bucket, "lattices", before);
  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: {
      itemKey: attachmentKey,
      sentAt: expect.any(String),
      method: "standalone_attachment",
      steps: [{ step: "pdf", attachmentKey }],
    },
    pending: [],
  });
});

test("Send PDF Only names the collection selected in Zotero that holds the standalone PDF", async () => {
  const { bucket, zotero } = await stubbedBucket();
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  await capture(bucket, "lattices");

  const response = await sendPdfOnly(bucket, "lattices");

  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(body).toMatchObject({
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  expect(SendResponseSchema.parse(body).itemKey).toBe(standaloneKey(zotero));
});

test("Send PDF Only with the library root selected in Zotero names the library root", async () => {
  const { bucket, zotero } = await stubbedBucket();
  zotero.selection = { kind: "library_root" };
  await capture(bucket, "lattices");

  const response = await sendPdfOnly(bucket, "lattices");

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ target: { kind: "library" } });
  expect(zotero.standalone).toHaveLength(1);
});
