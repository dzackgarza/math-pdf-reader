import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SendAndExtractResponseSchema } from "../src/contract/library";
import {
  attachesPdf,
  capture,
  errorKind,
  keepOffline,
  libraryItem,
  refusal,
  stubbedBucket,
} from "./zotero-stub";

test("Send to Zotero and Extract with every plugin failing sends the PDF and no Markdown", async () => {
  const { bucket, zotero } = await stubbedBucket({ quota: "fail", broken: "fail" });
  await capture(bucket, "lattices");

  const response = await bucket.request("/api/items/lattices/zotero/extracted", {
    method: "POST",
  });

  expect(response.status).toBe(200);
  const sent = SendAndExtractResponseSchema.parse(await response.json());
  expect(sent.extractions.map((outcome) => [outcome.plugin_id, outcome.status])).toEqual([
    ["quota", "failed"],
    ["broken", "failed"],
  ]);
  expect(sent.send.performed).toEqual(["fields", "pdf"]);
  const children = zotero.children(sent.send.itemKey);
  expect(children.map((child) => child.data.contentType)).toEqual(["application/pdf"]);
}, 30_000);

test("Send to Zotero and Extract attaches the PDF before any plugin runs", async () => {
  const { bucket, zotero } = await stubbedBucket({ markdown: "markdown" }, { existingPaper: true });
  zotero.refuse = (request) =>
    attachesPdf(request) ? refusal(500, "attach_file_to_item", "Disk full", request.body) : null;

  const response = await bucket.request("/api/items/lattices/zotero/extracted", {
    method: "POST",
  });

  expect(await errorKind(response)).toBe("zotero_failed");
  expect((await libraryItem(bucket, "lattices"))?.extraction).toEqual({ status: "none" });
  expect(zotero.writes().filter((write) => write === "attach")).toHaveLength(1);
}, 30_000);

test("Send to Zotero and Extract on a paper with Markdown attaches that Markdown and runs no plugin", async () => {
  const { bucket, zotero } = await stubbedBucket({ markdown: "record" }, { existingPaper: true });
  const markdown = "# Lattices and Quadratic Forms\n\nThe user's own extraction.\n";
  writeFileSync(join(bucket.root, "lattices", "lattices.md"), markdown);

  const response = await bucket.request("/api/items/lattices/zotero/extracted", {
    method: "POST",
  });

  expect(response.status).toBe(200);
  const sent = SendAndExtractResponseSchema.parse(await response.json());
  expect(sent.extractions).toEqual([]);
  expect(sent.send.performed).toContain("markdown");
  const attached = zotero.requests.filter(
    (request) =>
      request.path === "/attach" && request.body?.file_name === `${sent.send.itemKey}_extracted.md`,
  );
  expect(attached).toHaveLength(1);
  expect(Buffer.from(String(attached[0]?.body?.file_bytes_base64), "base64").toString("utf8")).toBe(
    markdown,
  );
}, 30_000);

test("Send to Zotero and Extract attaches the downloaded arXiv source archive", async () => {
  const { bucket, zotero } = await stubbedBucket({ broken: "fail" });
  await capture(bucket, "lattices");
  const directory = join(bucket.root, "lattices", "lattices.extraction");
  mkdirSync(directory, { recursive: true });
  const archive = Bun.gzipSync(Buffer.from("Native TeX source"));
  writeFileSync(join(directory, "source.eprint"), archive);
  writeFileSync(
    join(directory, "metadata.json"),
    JSON.stringify({ sourceKind: "arxiv_latex", authoritative: true }),
  );
  const response = await bucket.request("/api/items/lattices/zotero/extracted", { method: "POST" });
  expect(response.status).toBe(200);
  const sent = SendAndExtractResponseSchema.parse(await response.json());
  expect(sent.extractions).toEqual([]);
  const attached = zotero.requests.filter(
    (request) => request.path === "/attach" && request.body?.file_name === "source.eprint",
  );
  expect(attached.map((request) => request.body?.file_bytes_base64)).toEqual([
    Buffer.from(archive).toString("base64"),
  ]);
}, 30_000);

test("Send to Zotero and Extract attaches the arXiv source archive that its chain downloads", async () => {
  const { bucket, zotero } = await stubbedBucket(
    { source: "source" },
    { arxivPlugin: "source", existingPaper: true },
  );
  await keepOffline(bucket, "lattices");
  expect((await libraryItem(bucket, "lattices"))?.extraction).toEqual({ status: "none" });

  const response = await bucket.request("/api/items/lattices/zotero/extracted", { method: "POST" });

  expect(response.status).toBe(200);
  const { send: sent, extractions } = SendAndExtractResponseSchema.parse(await response.json());
  expect(extractions.map((outcome) => [outcome.plugin_id, outcome.status])).toEqual([
    ["source", "succeeded"],
  ]);
  expect(sent.performed).toEqual(["fields", "pdf", "source"]);
  const [pdf, source] = zotero.children(sent.itemKey);
  expect(zotero.children(sent.itemKey).map((child) => child.data.filename)).toEqual([
    "lattices.pdf",
    "source.eprint",
  ]);
  const attached = zotero.requests.find(
    (request) => request.path === "/attach" && request.body?.file_name === "source.eprint",
  );
  expect(attached?.body?.file_bytes_base64).toBe(
    readFileSync(join(bucket.root, "lattices", "lattices.extraction", "source.eprint")).toString(
      "base64",
    ),
  );
  expect((await libraryItem(bucket, "lattices"))?.zotero).toMatchObject({
    status: "sent",
    record: {
      itemKey: sent.itemKey,
      steps: [
        { step: "fields" },
        { step: "pdf", attachmentKey: pdf?.key },
        { step: "source", attachmentKey: source?.key },
      ],
    },
    pending: [],
  });
  expect(zotero.items.size).toBe(1);
}, 30_000);

test("Send to Zotero and Extract reports source service failure before trying OCR", async () => {
  const { bucket, zotero } = await stubbedBucket(
    { ocr: "markdown", source: "fail" },
    { arxivPlugin: "source" },
  );
  await capture(bucket, "lattices");
  const response = await bucket.request("/api/items/lattices/zotero/extracted", { method: "POST" });
  expect(response.status).toBe(200);
  const sent = SendAndExtractResponseSchema.parse(await response.json());
  expect(sent.extractions.map((outcome) => [outcome.plugin_id, outcome.status])).toEqual([
    ["source", "failed"],
  ]);
  expect(zotero.children(sent.send.itemKey).map((child) => child.data.contentType)).toEqual([
    "application/pdf",
  ]);
}, 30_000);
