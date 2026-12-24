import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { SendAndExtractResponseSchema, SendResponseSchema } from "../src/contract/library";
import {
  addHighlight,
  attachesPdf,
  capture,
  errorKind,
  heldPdfs,
  LATER_STEPS,
  libraryItem,
  localPaper,
  paper,
  refusesCollectionName,
  sendPdfOnly,
  stubbedBucket,
  unnamedStandalone,
  zoteroFile,
} from "./zotero-stub";

test("highlights added before Send PDF Only names its collection reach Zotero with the send that removes the paper", async () => {
  const { bucket, zotero } = await stubbedBucket({ quota: "fail" });
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  await capture(bucket, "k3-surfaces", paper);
  zotero.refuse = refusesCollectionName;
  expect(await errorKind(await sendPdfOnly(bucket, "k3-surfaces"))).toBe("zotero_failed");
  await addHighlight(bucket, "k3-surfaces");
  const { served } = await localPaper(bucket, "k3-surfaces");
  zotero.refuse = null;

  const retried = await sendPdfOnly(bucket, "k3-surfaces");

  expect(retried.status).toBe(200);
  expect(await libraryItem(bucket, "k3-surfaces")).toBeUndefined();
  expect(zotero.standalone).toHaveLength(1);
  expect(await zoteroFile(zotero, zotero.standalone[0]?.key ?? "")).toBe(served);
}, 30_000);

test("an accepted Send PDF Only whose paper is extracted before the next one finishes with the later highlights", async () => {
  const { bucket, zotero, sentFirst } = await unnamedStandalone();
  await LATER_STEPS.markdown.prepare(bucket);
  const { served } = await localPaper(bucket, "k3-surfaces");

  const retried = await sendPdfOnly(bucket, "k3-surfaces");

  expect(retried.status).toBe(200);
  const [held] = zotero.standalone;
  expect(zotero.standalone).toHaveLength(1);
  expect(held?.key).not.toBe(sentFirst);
  expect(await zoteroFile(zotero, held?.key ?? "")).toBe(served);
  expect(SendResponseSchema.parse(await retried.json())).toEqual({
    itemKey: held?.key ?? "",
    created: true,
    performed: ["pdf"],
    kept: false,
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  expect(await libraryItem(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);

test("a highlight added while the plugins of Send to Zotero and Extract run reaches Zotero when every plugin fails", async () => {
  const { bucket, zotero } = await stubbedBucket({ slow: "fail-on-release" });
  await capture(bucket, "k3-surfaces", paper);
  const attached = Promise.withResolvers<void>();
  zotero.refuse = (request) => {
    if (attachesPdf(request)) {
      attached.resolve();
    }
    return null;
  };

  const sending = bucket.request("/api/items/k3-surfaces/zotero/extracted", { method: "POST" });
  await attached.promise;
  await addHighlight(bucket, "k3-surfaces");
  const { served } = await localPaper(bucket, "k3-surfaces");
  writeFileSync(join(bucket.root, "extraction-release"), "release");
  const response = await sending;

  expect(response.status).toBe(200);
  const { send: sent, extractions } = SendAndExtractResponseSchema.parse(await response.json());
  expect(extractions.map((outcome) => outcome.status)).toEqual(["failed"]);
  expect(sent.performed).toEqual(["fields", "pdf"]);
  const held = heldPdfs(zotero, sent.itemKey);
  expect(held).toHaveLength(1);
  expect(await zoteroFile(zotero, held[0] ?? "")).toBe(served);
  expect(await libraryItem(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);
