import { expect, test } from "bun:test";
import { SendResponseSchema } from "../src/contract/library";
import {
  attachesPdf,
  capture,
  errorKind,
  expectPaperKept,
  heldPdfs,
  highlightedPaper,
  libraryItem,
  localPaper,
  paper,
  refusal,
  refusedReplacement,
  send,
  sendPdfOnly,
  stubbedBucket,
  unnamedStandalone,
  zoteroFile,
} from "./zotero-stub";

test("a send whose old Zotero PDF cannot be trashed keeps the paper, and the next send trashes only that PDF", async () => {
  const { bucket, zotero } = await stubbedBucket({ quota: "fail" });
  await capture(bucket, "k3-surfaces", paper);
  const { itemKey } = SendResponseSchema.parse(await (await send(bucket, "k3-surfaces")).json());
  const [replaced] = heldPdfs(zotero, itemKey);
  await capture(bucket, "k3-surfaces", highlightedPaper);
  const before = await localPaper(bucket, "k3-surfaces");
  zotero.refuse = (request) =>
    request.body?.operation === "trash_item"
      ? refusal(500, "trash_item", "Library is read-only", request.body)
      : null;

  const failed = await send(bucket, "k3-surfaces");

  expect(failed.status).toBe(502);
  expect(await errorKind(failed)).toBe("zotero_failed");
  await expectPaperKept(bucket, "k3-surfaces", before);
  const [, attached] = heldPdfs(zotero, itemKey);
  expect(heldPdfs(zotero, itemKey)).toEqual([replaced, attached]);
  const owed = (await libraryItem(bucket, "k3-surfaces"))?.zotero;
  expect(owed).toMatchObject({ status: "sent", record: { itemKey } });
  expect(owed?.status === "sent" && owed.pending).toContain("pdf");

  zotero.refuse = null;
  const retried = await send(bucket, "k3-surfaces");

  expect(await retried.json()).toMatchObject({
    itemKey,
    created: false,
    performed: ["pdf"],
    kept: false,
  });
  expect(heldPdfs(zotero, itemKey)).toEqual([attached]);
  expect(zotero.requests.filter(attachesPdf)).toHaveLength(2);
  expect(zotero.items.size).toBe(1);
  expect(zotero.writes().filter((write) => write === "import_from_url")).toHaveLength(2);
  expect(await libraryItem(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);

test("a standalone PDF that Zotero refuses to trash is trashed by the next Send PDF Only", async () => {
  const { bucket, zotero, sentFirst } = await unnamedStandalone();
  const before = await localPaper(bucket, "k3-surfaces");
  zotero.refuse = (request) =>
    request.body?.operation === "trash_item"
      ? refusal(500, "trash_item", "Library is read-only", request.body)
      : null;

  const refused = await sendPdfOnly(bucket, "k3-surfaces");

  expect(refused.status).toBe(502);
  expect(await errorKind(refused)).toBe("zotero_failed");
  await expectPaperKept(bucket, "k3-surfaces", before);
  expect(zotero.standalone).toHaveLength(2);
  const [, attached] = zotero.standalone;
  const owed = (await libraryItem(bucket, "k3-surfaces"))?.zotero;
  expect(owed).toMatchObject({
    status: "sent",
    record: { pendingReplacement: { attachmentKey: attached?.key, replacedKey: sentFirst } },
    pending: ["pdf"],
  });
  zotero.refuse = null;
  expect(await errorKind(await send(bucket, "k3-surfaces"))).toBe("already_sent");
  expect((await libraryItem(bucket, "k3-surfaces"))?.zotero).toEqual(owed);

  const retried = await sendPdfOnly(bucket, "k3-surfaces");

  expect(await retried.json()).toMatchObject({
    itemKey: attached?.key,
    created: false,
    performed: ["pdf"],
    kept: false,
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  expect(zotero.standalone.map((child) => child.key)).toEqual([attached?.key]);
  expect(await zoteroFile(zotero, attached?.key ?? "")).toBe(before.served);
  expect(zotero.requests.filter(attachesPdf)).toHaveLength(2);
  expect(await libraryItem(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);

test("the next send after a refused trash keeps the old Zotero PDF when it has more annotations", async () => {
  const { bucket, zotero, itemKey, replaced } = await refusedReplacement();
  zotero.refuse = ({ path }) =>
    path === `/api/users/0/items/${replaced}/children?itemType=annotation`
      ? Response.json([], { headers: { "Total-Results": "2" } })
      : null;

  const retried = await send(bucket, "k3-surfaces");

  expect(retried.status).toBe(200);
  expect(heldPdfs(zotero, itemKey)).toEqual([replaced]);
  expect(await libraryItem(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);
