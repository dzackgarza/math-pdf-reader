import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { ArxivSearchResponseSchema } from "../src/contract/library";
import { arxivPublisher, bucket, type FeedEntry, lectureNotes, recordMetadata } from "./store";

setDefaultTimeout(30_000);

const publisher = arxivPublisher();
const { at } = publisher;
afterAll(publisher.stop);

const discoveryCorpus: (FeedEntry & {
  captured: { title: string; authors: string[] };
})[] = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/arxiv-corpus.json"), "utf8"));
const distractors: FeedEntry[] = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures/arxiv-distractors.json"), "utf8"),
);

test("known arXiv papers rank first among the accepted results for their captured metadata", async () => {
  expect(discoveryCorpus.length).toBeGreaterThanOrEqual(20);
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
  await capture(lectureNotes, "corpus", at("/notes/corpus.pdf"));
  publisher.searchedEntries = [...discoveryCorpus, ...distractors];
  const missed: string[] = [];
  try {
    for (const entry of discoveryCorpus) {
      await recordMetadata(root, "corpus", "pdf-metadata", {
        ...entry.captured,
        year: 2024,
      });
      const response = await request("POST", "/api/items/corpus/arxiv");
      expect(response.status).toBe(200);
      const result = ArxivSearchResponseSchema.parse(await response.json());
      const expected = entry.id.split("/abs/")[1]?.replace(/v\d+$/, "");
      if (result.matches[0]?.id !== expected) {
        missed.push(entry.captured.title);
      }
    }
  } finally {
    publisher.searchedEntries = undefined;
  }
  expect(missed.length / discoveryCorpus.length, missed.join("\n")).toBeLessThanOrEqual(0.05);
}, 120_000);
