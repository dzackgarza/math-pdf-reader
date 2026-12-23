import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CaptureResponseSchema } from "../src/contract/capture";
import { LibraryPayloadSchema } from "../src/contract/library";
import { type Bucket, closedPortUrl, killAtGate, serveBucket } from "./bucket";
import { NO_EXTRACTIONS_MANIFEST, unfiled, writeOrganization } from "./store";

setDefaultTimeout(30_000);

const problemSet = new Uint8Array(
  readFileSync(join(import.meta.dir, "fixtures/problem-set.pdf")),
);

const homes: string[] = [];
const running: Bucket[] = [];

afterAll(async () => {
  await Promise.all(running.map((app) => app.stop()));
  for (const home of homes) rmSync(home, { recursive: true });
});

function bucketHome() {
  const home = mkdtempSync(join(tmpdir(), "pdf-bucket-store-"));
  homes.push(home);
  const root = join(home, "pdf-bucket");
  mkdirSync(root);
  return {
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: NO_EXTRACTIONS_MANIFEST,
    indexExport: join(home, "pdf-bucket-export/index.json"),
  };
}

async function serve(home: ReturnType<typeof bucketHome>): Promise<Bucket> {
  const app = await serveBucket(home);
  running.push(app);
  return app;
}

async function capture(app: Bucket, bytes: Uint8Array<ArrayBuffer>, filename: string) {
  const form = new FormData();
  form.set("pdf", new File([bytes], filename, { type: "application/pdf" }));
  form.set("pdf_url", `https://example.org/${filename}`);
  form.set("title_hint", filename);
  const response = await app.request("/capture-bytes", { method: "POST", body: form });
  expect(response.status).toBe(200);
  return CaptureResponseSchema.parse(await response.json());
}

async function library(app: Bucket) {
  const response = await app.request("/api/library");
  expect(response.status).toBe(200);
  return LibraryPayloadSchema.parse(await response.json());
}

test("an interrupted deletion does not change the key of the next capture", async () => {
  const home = bucketHome();
  const { root } = home;
  writeOrganization(root, {
    version: 2,
    collections: [],
    savedSearches: [],
    items: {
      "problem-set": {
        ...unfiled({ captured_at: "2026-01-02T03:04:05.000Z" }),
        tags: ["from before the deletion"],
      },
    },
    activity: [],
    preferences: { outlineOnOpen: false, theme: "system", readerNightMode: false },
  });
  writeFileSync(join(root, "removed.json"), JSON.stringify({ version: 1, keys: ["problem-set"] }));

  await killAtGate(home, "PDF_BUCKET_TEST_RECORDS_CHANGED");
  const app = await serve(home);
  const captured = await capture(app, problemSet, "problem-set.pdf");

  expect(captured.key).toBe("problem-set");
  const { items } = await library(app);
  expect(items.map((item) => [item.id, item.tags])).toEqual([["problem-set", []]]);
});
