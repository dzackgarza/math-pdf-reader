import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { ArxivPromotionResponseSchema } from "../src/contract/library";
import {
  arxivPublisher,
  bucket,
  discoveredCandidate,
  lectureNotes,
  onRecords,
  outlinedNotes,
  problemSet,
  readIndexExport,
} from "./store";

setDefaultTimeout(30_000);

const publisher = arxivPublisher();
const { at, served } = publisher;
afterAll(publisher.stop);

function unfinishedOperations(root: string): string[] {
  const recorded = onRecords(root, (records) =>
    records
      .query<{ item: string }, []>("SELECT item FROM publications")
      .all()
      .map((row) => row.item),
  );
  return [
    ...recorded,
    ...readdirSync(root).filter((name) => name.startsWith(".replacement-")),
  ];
}

test("a deleted preferred item leaves no unfinished operation", async () => {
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
    "delete-original",
    at("/notes/delete-original.pdf"),
  );
  const candidate = await discoveredCandidate(root, "delete-original", request);
  const promoted = ArxivPromotionResponseSchema.parse(
    await (
      await request(
        "POST",
        "/api/items/delete-original/arxiv/promote",
        candidate,
      )
    ).json(),
  );
  const response = await request("DELETE", `/api/items/${promoted.key}`);
  expect(response.status).toBe(200);
  expect((await library()).items).toHaveLength(0);
  expect(unfinishedOperations(root)).toEqual([]);
});

test("a forgotten preferred item leaves no unfinished operation", async () => {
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
  const exportFile = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-promotion-export-")),
    "index.json",
  );
  const { root, request, capture, library } = await bucket(
    exportFile,
    localArxiv,
  );
  await capture(
    lectureNotes,
    "forget-original",
    at("/notes/forget-original.pdf"),
  );
  const candidate = await discoveredCandidate(root, "forget-original", request);
  const promoted = ArxivPromotionResponseSchema.parse(
    await (
      await request(
        "POST",
        "/api/items/forget-original/arxiv/promote",
        candidate,
      )
    ).json(),
  );
  const deadline = Date.now() + 10_000;
  while (
    !readIndexExport(exportFile)?.items.some(
      (entry) =>
        entry.key === promoted.key &&
        entry.provenance.pdf_url === "https://arxiv.org/pdf/1234.5678v1",
    )
  ) {
    if (Date.now() > deadline)
      throw new Error("the preferred item's export did not arrive");
    await Bun.sleep(50);
  }
  const away = mkdtempSync(join(tmpdir(), "pdf-bucket-forget-away-"));
  renameSync(
    join(root, promoted.key, `${promoted.key}.pdf`),
    join(away, `${promoted.key}.pdf`),
  );
  expect((await request("DELETE", `/api/missing/${promoted.key}`)).status).toBe(
    200,
  );
  expect((await library()).items).toHaveLength(0);
  expect(unfinishedOperations(root)).toEqual([]);
});

test("reusing a deleted original key does not link the new PDF to the old promotion", async () => {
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
  const { root, request, capture, item } = await bucket(null, localArxiv);
  await capture(lectureNotes, "reused-original", at("/notes/old.pdf"));
  const candidate = await discoveredCandidate(root, "reused-original", request);
  const preferred = ArxivPromotionResponseSchema.parse(
    await (
      await request(
        "POST",
        "/api/items/reused-original/arxiv/promote",
        candidate,
      )
    ).json(),
  );
  expect((await request("DELETE", "/api/items/reused-original")).status).toBe(
    200,
  );
  await capture(outlinedNotes, "reused-original", at("/notes/new.pdf"));
  expect((await item("reused-original")).sourceLineage).toBeUndefined();
  expect(preferred.key).toBe("reused-original");
});
