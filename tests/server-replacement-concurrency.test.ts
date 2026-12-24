import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { ArxivPromotionResponseSchema } from "../src/contract/library";
import { closedPortUrl, EXTRACTIONS_MANIFEST, serveBucket } from "./bucket";
import {
  arxivPublisher,
  bucket,
  discoveredCandidate,
  lectureNotes,
  problemSet,
  waitForFile,
} from "./store";

setDefaultTimeout(30_000);

const publisher = arxivPublisher();
const { at, served } = publisher;
afterAll(publisher.stop);

test("simultaneous promotions from separate server processes reuse one preferred item", async () => {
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
  const { root, request, capture, library } = await bucket(null, localArxiv);
  await capture(lectureNotes, "cross-process", at("/notes/cross-process.pdf"));
  const candidate = await discoveredCandidate(root, "cross-process", request);
  const second = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: EXTRACTIONS_MANIFEST,
    config: localArxiv,
  });
  try {
    const [first, other] = await Promise.all([
      request("POST", "/api/items/cross-process/arxiv/promote", candidate),
      second.request("/api/items/cross-process/arxiv/promote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(candidate),
      }),
    ]);
    expect(first.status).toBe(200);
    expect(other.status).toBe(200);
    const results = [
      ArxivPromotionResponseSchema.parse(await first.json()),
      ArxivPromotionResponseSchema.parse(await other.json()),
    ];
    expect(results[0]?.key).toBe(results[1]?.key);
    expect(results.map((result) => result.existing).sort()).toEqual([
      false,
      true,
    ]);
    expect((await library()).items).toHaveLength(1);
  } finally {
    await second.stop();
  }
});

test.each(["BEFORE", "AFTER"] as const)(
  "a PDF answer at %s of a replacement has the bytes, entity tag and edition of one version",
  async (phase) => {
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
    const gate = join(mkdtempSync(join(tmpdir(), "pdf-bucket-gate-")), "gate");
    const { root, request, capture } = await bucket(
      null,
      localArxiv,
      EXTRACTIONS_MANIFEST,
      { [`PDF_BUCKET_TEST_PROMOTION_${phase}`]: gate },
    );
    await capture(lectureNotes, "versions", at("/notes/versions.pdf"));
    const candidate = await discoveredCandidate(root, "versions", request);
    const answered = async () => {
      const response = await request("GET", "/pdf/versions.pdf");
      expect(response.status).toBe(200);
      const edition = response.headers.get("x-pdf-edition");
      if (edition === null) {
        throw new Error("the PDF answer has no edition");
      }
      return {
        bytes: Buffer.from(await response.arrayBuffer()),
        tag: response.headers.get("etag"),
        pdfUrl: JSON.parse(Buffer.from(edition, "base64url").toString("utf8"))
          .pdf_url,
      };
    };
    const old = await answered();
    const promotion = request(
      "POST",
      "/api/items/versions/arxiv/promote",
      candidate,
    );
    await waitForFile(`${gate}.ready`);
    const during = await answered();
    writeFileSync(`${gate}.release`, "release");
    expect((await promotion).status).toBe(200);
    const replaced = await answered();

    expect(old.pdfUrl).toBe(at("/notes/versions.pdf"));
    expect(replaced.pdfUrl).toBe(candidate.pdfUrl);
    expect(replaced.tag).not.toBe(old.tag);
    expect(during).toEqual(phase === "BEFORE" ? old : replaced);
    expect(during.bytes).toEqual(
      phase === "BEFORE"
        ? old.bytes
        : readFileSync(join(root, "versions", "versions.pdf")),
    );
  },
);

test("library reads during promotion see only complete representations", async () => {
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
    "concurrent-reader",
    at("/notes/concurrent-reader.pdf"),
  );
  const candidate = await discoveredCandidate(
    root,
    "concurrent-reader",
    request,
  );
  const promotion = request(
    "POST",
    "/api/items/concurrent-reader/arxiv/promote",
    candidate,
  );
  await waitForFile(`${gate}.ready`);
  const during = await library();
  expect(during.items.map((item) => item.id)).toEqual(["concurrent-reader"]);
  expect(during.items[0]?.sourceLineage).toBeUndefined();
  writeFileSync(`${gate}.release`, "release");
  const promoted = ArxivPromotionResponseSchema.parse(
    await (await promotion).json(),
  );
  const after = await library();
  expect(after.items.map((item) => item.id)).toEqual(["concurrent-reader"]);
  expect(promoted.key).toBe("concurrent-reader");
  expect(after.items[0]?.sourceLineage).toEqual(promoted.sourceLineage);
  expect(after.items[0]?.provenance.pdf_url).toBe(candidate.pdfUrl);
});
