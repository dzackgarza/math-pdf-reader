import { expect, test } from "bun:test";
import { ApiErrorSchema, SendResponseSchema } from "../src/contract/library";
import {
  attachesPdf,
  attachInZotero,
  citationOfK3Surfaces,
  errorKind,
  expectPaperKept,
  filePaper,
  heldPdfs,
  libraryItem,
  localPaper,
  paper,
  problemSetPath,
  refusal,
  refusedReplacement,
  send,
  stubbedBucket,
} from "./zotero-stub";

test("a send whose PDF attach fails keeps the Zotero item, and the next send attaches only the PDF", async () => {
  const { bucket, zotero } = await stubbedBucket(undefined, { existingPaper: true });
  await filePaper(bucket, "lattices");
  zotero.refuse = (request) =>
    attachesPdf(request)
      ? refusal(500, "attach_file_to_item", "Disk full", request.body)
      : null;
  const before = await localPaper(bucket, "lattices");

  const failed = await send(bucket, "lattices");

  expect(failed.status).toBe(502);
  expect(ApiErrorSchema.parse(await failed.json()).error).toEqual({
    kind: "zotero_failed",
    message: "Zotero refused attach_file_to_item (500 Internal Server Error): Disk full",
  });
  const [itemKey] = zotero.items.keys();
  const owed = (await libraryItem(bucket, "lattices"))?.zotero;
  expect(owed).toMatchObject({ status: "sent", record: { itemKey } });
  expect(owed?.status === "sent" && owed.pending).toContain("pdf");
  await expectPaperKept(bucket, "lattices", before);

  zotero.refuse = null;
  const retried = await send(bucket, "lattices");

  expect(retried.status).toBe(200);
  const retriedBody: unknown = await retried.json();
  expect(retriedBody).toMatchObject({ target: { kind: "earlier_send" } });
  expect(SendResponseSchema.parse(retriedBody)).toMatchObject({
    itemKey,
    created: false,
    performed: ["pdf", "notes"],
  });
  expect(zotero.writes().filter((write) => write === "import_from_url")).toHaveLength(1);
  expect(
    zotero.children(itemKey).filter((child) => child.data.contentType === "application/pdf"),
  ).toHaveLength(1);
  expect(await libraryItem(bucket, "lattices")).toBeUndefined();
}, 30_000);

test("a PDF from another client beside a refused replacement is refused and stays", async () => {
  const { bucket, zotero, itemKey, attached } = await refusedReplacement();
  const foreign = await attachInZotero(zotero, itemKey, problemSetPath);
  const before = await localPaper(bucket, "k3-surfaces");

  const retried = await send(bucket, "k3-surfaces");

  expect(retried.status).toBe(502);
  expect(await errorKind(retried)).toBe("zotero_failed");
  expect(heldPdfs(zotero, itemKey)).toEqual([attached, foreign]);
  await expectPaperKept(bucket, "k3-surfaces", before);
}, 30_000);

test("a send refuses a Zotero item that held several PDFs before it and changes none of them", async () => {
  const { bucket, zotero, itemKey } = await citationOfK3Surfaces();
  const held = [
    await attachInZotero(zotero, itemKey, paper),
    await attachInZotero(zotero, itemKey, problemSetPath),
  ];
  const before = await localPaper(bucket, "k3-surfaces");

  for (const response of [await send(bucket, "k3-surfaces"), await send(bucket, "k3-surfaces")]) {
    expect(response.status).toBe(502);
    expect(await errorKind(response)).toBe("zotero_failed");
  }

  expect(heldPdfs(zotero, itemKey)).toEqual(held);
  await expectPaperKept(bucket, "k3-surfaces", before);
}, 30_000);
