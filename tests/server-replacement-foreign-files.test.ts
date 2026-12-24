import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { ArxivPromotionResponseSchema } from "../src/contract/library";
import { EXTRACTIONS_MANIFEST } from "./bucket";
import {
  arxivPublisher,
  bucket,
  discoveredCandidate,
  lectureNotes,
  problemSet,
  waitForFile,
  workingDirectories,
} from "./store";

setDefaultTimeout(30_000);

const publisher = arxivPublisher();
const { at, served } = publisher;
afterAll(publisher.stop);

test("replacement does not touch a different paper directory named after the arXiv candidate", async () => {
  served.set("/pdf/1234.5678v1", problemSet);
  const config = loadAppConfig(CONFIG_PATH);
  const localArxiv = {
    ...config,
    arxiv: {
      api_url: at("/api/query"),
      abs_url: at("/abs/"),
      pdf_url: at("/pdf/"),
      e_print_url: at("/e-print/"),
      request_interval_seconds: 0,
    },
  };
  const { root, request, capture } = await bucket(null, localArxiv);
  await capture(
    lectureNotes,
    "sidecar-original",
    at("/notes/sidecar-original.pdf"),
  );
  const candidate = await discoveredCandidate(
    root,
    "sidecar-original",
    request,
  );
  const document = join(root, "1234.5678v1");
  const markdown = join(document, "1234.5678v1.md");
  const extraction = join(document, "1234.5678v1.extraction");
  mkdirSync(document);
  writeFileSync(markdown, "preserve this markdown");
  mkdirSync(extraction);
  writeFileSync(join(extraction, "artifact"), "preserve this artifact");
  const response = await request(
    "POST",
    "/api/items/sidecar-original/arxiv/promote",
    candidate,
  );
  expect(response.status).toBe(200);
  expect(ArxivPromotionResponseSchema.parse(await response.json()).key).toBe(
    "sidecar-original",
  );
  expect(readFileSync(markdown, "utf8")).toBe("preserve this markdown");
  expect(readFileSync(join(extraction, "artifact"), "utf8")).toBe(
    "preserve this artifact",
  );
});

test("replacement keeps a paper artifact added before publication", async () => {
  served.set("/pdf/1234.5678v1", problemSet);
  const config = loadAppConfig(CONFIG_PATH);
  const localArxiv = {
    ...config,
    arxiv: {
      api_url: at("/api/query"),
      abs_url: at("/abs/"),
      pdf_url: at("/pdf/"),
      e_print_url: at("/e-print/"),
      request_interval_seconds: 0,
    },
  };
  const gate = join(mkdtempSync(join(tmpdir(), "pdf-bucket-gate-")), "before");
  const { root, request, capture, library } = await bucket(
    null,
    localArxiv,
    EXTRACTIONS_MANIFEST,
    { PDF_BUCKET_TEST_PROMOTION_BEFORE: gate },
  );
  await capture(
    lectureNotes,
    "concurrent-sidecar",
    at("/notes/concurrent-sidecar.pdf"),
  );
  const candidate = await discoveredCandidate(
    root,
    "concurrent-sidecar",
    request,
  );
  const promotion = request(
    "POST",
    "/api/items/concurrent-sidecar/arxiv/promote",
    candidate,
  );
  await waitForFile(`${gate}.ready`);
  const document = join(root, "concurrent-sidecar");
  const sidecar = join(document, "new-observation.txt");
  writeFileSync(sidecar, "new sidecar");
  writeFileSync(`${gate}.release`, "release");
  expect((await promotion).status).toBe(200);
  expect(readFileSync(sidecar, "utf8")).toBe("new sidecar");
  expect((await library()).items.map((item) => item.id)).toEqual([
    "concurrent-sidecar",
  ]);
});

test("replacement does not overwrite a PDF changed by another writer", async () => {
  served.set("/pdf/1234.5678v1", problemSet);
  const config = loadAppConfig(CONFIG_PATH);
  const localArxiv = {
    ...config,
    arxiv: {
      api_url: at("/api/query"),
      abs_url: at("/abs/"),
      pdf_url: at("/pdf/"),
      e_print_url: at("/e-print/"),
      request_interval_seconds: 0,
    },
  };
  const gate = join(mkdtempSync(join(tmpdir(), "pdf-bucket-gate-")), "before");
  const { root, request, capture } = await bucket(
    null,
    localArxiv,
    EXTRACTIONS_MANIFEST,
    { PDF_BUCKET_TEST_PROMOTION_BEFORE: gate },
  );
  await capture(
    lectureNotes,
    "replacement-original",
    at("/notes/replacement-original.pdf"),
  );
  const candidate = await discoveredCandidate(
    root,
    "replacement-original",
    request,
  );
  const original = readFileSync(
    join(root, "replacement-original", "replacement-original.pdf"),
  );
  const promotion = request(
    "POST",
    "/api/items/replacement-original/arxiv/promote",
    candidate,
  );
  await waitForFile(`${gate}.ready`);
  const target = join(root, "replacement-original", "replacement-original.pdf");
  const changed = Buffer.concat([
    original,
    Buffer.from("\n% external writer\n"),
  ]);
  writeFileSync(target, changed);
  writeFileSync(`${gate}.release`, "release");
  expect((await promotion).status).toBeGreaterThanOrEqual(500);
  expect(readFileSync(target)).toEqual(changed);
  expect(workingDirectories(root)).toEqual([]);
});
