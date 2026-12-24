import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { ApiErrorSchema, ArxivSearchResponseSchema } from "../src/contract/library";
import { EXTRACTIONS_MANIFEST } from "./bucket";
import {
  arxivPublisher,
  bucket,
  discoveredCandidate,
  lectureNotes,
  listItems,
  onRecords,
  problemSet,
  recordMetadata,
} from "./store";

setDefaultTimeout(30_000);

const publisher = arxivPublisher();
const { at, served } = publisher;
afterAll(publisher.stop);

test("a failed preferred-source fetch leaves the original item usable", async () => {
  served.set("/notes/promotion-failure.pdf", lectureNotes);
  served.delete("/pdf/1234.5678v1");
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
  const { root, request, capture, item, library } = await bucket(
    null,
    localArxiv,
  );
  await capture(
    lectureNotes,
    "original-failure",
    at("/notes/promotion-failure.pdf"),
  );
  const candidate = await discoveredCandidate(
    root,
    "original-failure",
    request,
  );
  const pdfPath = join(root, "original-failure", "original-failure.pdf");
  const extractionPath = join(root, "original-failure", "original-failure.md");
  const originalBytes = readFileSync(pdfPath);
  const originalEdition = (await listItems(root, ["original-failure"]))[0]
    ?.provenance;
  expect(originalEdition).toBeDefined();
  writeFileSync(extractionPath, "# Captured extraction\n");
  expect(
    (
      await request("POST", "/api/bulk/tags", {
        keys: ["original-failure"],
        add: ["saved"],
        remove: [],
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await request("PUT", "/api/items/original-failure/reading", {
        page: 1,
        pages: 2,
        zoom: "automatic",
        edition: originalEdition,
      })
    ).status,
  ).toBe(200);
  const response = await request(
    "POST",
    "/api/items/original-failure/arxiv/promote",
    candidate,
  );

  expect(response.status).toBe(422);
  expect(ApiErrorSchema.parse(await response.json()).error.kind).toBe(
    "no_pdf_at_url",
  );
  expect((await library()).items).toHaveLength(1);
  expect((await item("original-failure")).provenance.pdf_url).toBe(
    at("/notes/promotion-failure.pdf"),
  );
  expect((await item("original-failure")).tags).toContain("saved");
  expect((await item("original-failure")).reading).toMatchObject({
    status: "viewed",
    page: 1,
    pages: 2,
  });
  expect(readFileSync(pdfPath)).toEqual(originalBytes);
  expect(readFileSync(extractionPath, "utf8")).toBe("# Captured extraction\n");
});

test("promotion refuses a PDF redirect to a different origin", async () => {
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
  await capture(
    lectureNotes,
    "redirect-original",
    at("/notes/redirect-original.pdf"),
  );
  const candidate = await discoveredCandidate(
    root,
    "redirect-original",
    request,
  );
  publisher.pdfRedirect = at("/notes/redirect-target.pdf").replace(
    "127.0.0.1",
    "localhost",
  );
  try {
    const response = await request(
      "POST",
      "/api/items/redirect-original/arxiv/promote",
      candidate,
    );
    expect(response.status).toBe(422);
    expect((await library()).items.map((item) => item.id)).toEqual([
      "redirect-original",
    ]);
  } finally {
    publisher.pdfRedirect = undefined;
  }
});

test("filing read failure prevents publication of a preferred item", async () => {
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
  await capture(lectureNotes, "rollback", at("/notes/rollback.pdf"));
  const candidate = await discoveredCandidate(root, "rollback", request);
  onRecords(root, (records) => records.run("ALTER TABLE filings RENAME TO filings_away"));
  try {
    const response = await request(
      "POST",
      "/api/items/rollback/arxiv/promote",
      candidate,
    );
    expect(response.status).toBeGreaterThanOrEqual(500);
  } finally {
    onRecords(root, (records) => records.run("ALTER TABLE filings_away RENAME TO filings"));
  }
  expect((await library()).items.map((item) => item.id)).toEqual(["rollback"]);
});

test("metadata recording failure rolls back a newly captured preferred PDF", async () => {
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
  await capture(
    lectureNotes,
    "metadata-rollback",
    at("/notes/metadata-rollback.pdf"),
  );
  await recordMetadata(root, "metadata-rollback", "resolver", {
    title: "Promotion Notes",
    authors: [],
    year: 2024,
  });
  publisher.atomFeed = `<?xml version="1.0"?><feed><entry><id>http://arxiv.org/abs/1234.5678v1</id><title>Promotion Notes</title><author><name>Bad\u0000author</name></author></entry></feed>`;
  try {
    const search = ArxivSearchResponseSchema.parse(
      await (
        await request("POST", "/api/items/metadata-rollback/arxiv")
      ).json(),
    );
    const candidate = search.matches[0];
    if (candidate === undefined)
      throw new Error("the fixture candidate did not match");
    const response = await request(
      "POST",
      "/api/items/metadata-rollback/arxiv/promote",
      candidate,
    );
    expect(response.status).toBeGreaterThanOrEqual(500);
  } finally {
    publisher.atomFeed = undefined;
  }
  expect((await library()).items.map((item) => item.id)).toEqual([
    "metadata-rollback",
  ]);
});

test("lineage persistence failure never publishes a preferred PDF", async () => {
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
  const { root, request, capture, library } = await bucket(
    null,
    localArxiv,
    EXTRACTIONS_MANIFEST,
    {
      PDF_BUCKET_TEST_LINEAGE_SYNC_FAILURE: "1",
    },
  );
  await capture(
    lectureNotes,
    "lineage-failure",
    at("/notes/lineage-failure.pdf"),
  );
  const candidate = await discoveredCandidate(root, "lineage-failure", request);
  const published: string[] = [];
  const watcher = watch(root, (_event, filename) => {
    if (
      filename?.endsWith(".pdf") &&
      !filename.startsWith(".") &&
      filename !== "lineage-failure.pdf"
    )
      published.push(filename);
  });
  try {
    const response = await request(
      "POST",
      "/api/items/lineage-failure/arxiv/promote",
      candidate,
    );
    expect(response.status).toBe(500);
    expect(ApiErrorSchema.parse(await response.json()).error.message).toContain(
      "lineage sync failure",
    );
    await Bun.sleep(100);
    expect(published).toEqual([]);
    expect((await library()).items.map((item) => item.id)).toEqual([
      "lineage-failure",
    ]);
  } finally {
    watcher.close();
  }
});

test("a metadata failure never publishes the preferred PDF", async () => {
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
    "metadata-unpublished",
    at("/notes/metadata-unpublished.pdf"),
  );
  await recordMetadata(root, "metadata-unpublished", "resolver", {
    title: "Promotion Notes",
    authors: [],
    year: 2024,
  });
  publisher.atomFeed = `<?xml version="1.0"?><feed><entry><id>http://arxiv.org/abs/1234.5678v1</id><title>Promotion Notes</title><author><name>Bad\u0000author</name></author></entry></feed>`;
  const published: string[] = [];
  const watcher = watch(root, (_event, filename) => {
    if (filename?.endsWith(".pdf") && filename !== "metadata-unpublished.pdf")
      published.push(filename);
  });
  try {
    const search = ArxivSearchResponseSchema.parse(
      await (
        await request("POST", "/api/items/metadata-unpublished/arxiv")
      ).json(),
    );
    const candidate = search.matches[0];
    if (candidate === undefined)
      throw new Error("the fixture candidate did not match");
    const response = await request(
      "POST",
      "/api/items/metadata-unpublished/arxiv/promote",
      candidate,
    );
    expect(response.status).toBeGreaterThanOrEqual(500);
    await Bun.sleep(100);
    expect(published).toEqual([]);
  } finally {
    watcher.close();
    publisher.atomFeed = undefined;
  }
});
