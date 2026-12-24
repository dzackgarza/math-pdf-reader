import { expect, test } from "bun:test";
import { SendResponseSchema } from "../src/contract/library";
import { sha256 } from "./bucket";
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
  refusal,
  refusedReplacement,
  send,
  stubbedBucket,
  zoteroFile,
} from "./zotero-stub";

async function sendRefusedAfterPdf(step: keyof typeof LATER_STEPS) {
  const { prepare, isWrite } = LATER_STEPS[step];
  const { bucket, zotero } = await stubbedBucket({ quota: "fail" });
  await capture(bucket, "k3-surfaces", paper);
  await prepare(bucket);
  zotero.refuse = (request) =>
    isWrite(request) ? refusal(500, "write", "Library is read-only", request.body) : null;
  expect(await errorKind(await send(bucket, "k3-surfaces"))).toBe("zotero_failed");
  const [itemKey = ""] = zotero.items.keys();
  expect(heldPdfs(zotero, itemKey)).toHaveLength(1);
  expect((await libraryItem(bucket, "k3-surfaces"))?.zotero).toMatchObject({ pending: [step] });
  zotero.refuse = null;
  const accepted = zotero.requests.length;
  const doneOnce = () => zotero.requests.slice(accepted).filter(isWrite).length === 1;
  return { bucket, zotero, itemKey, doneOnce };
}

test("highlights added after a refused trash reach Zotero with the next send", async () => {
  const { bucket, zotero, itemKey, replaced, attached } = await refusedReplacement();
  await addHighlight(bucket, "k3-surfaces");
  const { served } = await localPaper(bucket, "k3-surfaces");

  const retried = await send(bucket, "k3-surfaces");

  expect(retried.status).toBe(200);
  const held = heldPdfs(zotero, itemKey);
  expect(held).toHaveLength(1);
  expect([replaced, attached]).not.toContain(held[0]);
  const bytes = String(zotero.requests.filter(attachesPdf).at(-1)?.body?.file_bytes_base64);
  expect(sha256(Buffer.from(bytes, "base64"))).toBe(served);
  expect(await libraryItem(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);

test.each(["markdown", "source", "notes"] as const)(
  "highlights added after Zotero refused the %s step reach Zotero with the send that removes the paper",
  async (step) => {
    const { bucket, zotero, itemKey, doneOnce } = await sendRefusedAfterPdf(step);
    await addHighlight(bucket, "k3-surfaces");
    const { served } = await localPaper(bucket, "k3-surfaces");

    const retried = await send(bucket, "k3-surfaces");

    expect(retried.status).toBe(200);
    expect(await libraryItem(bucket, "k3-surfaces")).toBeUndefined();
    const held = heldPdfs(zotero, itemKey);
    expect(held).toHaveLength(1);
    expect(await zoteroFile(zotero, held[0] ?? "")).toBe(served);
    expect(SendResponseSchema.parse(await retried.json()).performed).toEqual(["pdf", step]);
    expect(doneOnce()).toBe(true);
    expect(zotero.items.size).toBe(1);
    expect(zotero.writes().filter((write) => write === "import_from_url")).toHaveLength(1);
  },
  30_000,
);

test("a send that finishes a refused step of a paper without new highlights attaches no second PDF", async () => {
  const { bucket, zotero, itemKey, doneOnce } = await sendRefusedAfterPdf("notes");
  const held = heldPdfs(zotero, itemKey);

  const retried = await send(bucket, "k3-surfaces");

  expect(SendResponseSchema.parse(await retried.json()).performed).toEqual(["notes"]);
  expect(heldPdfs(zotero, itemKey)).toEqual(held);
  expect(zotero.requests.filter(attachesPdf)).toHaveLength(1);
  expect(doneOnce()).toBe(true);
  expect(await libraryItem(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);
