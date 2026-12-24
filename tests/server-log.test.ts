import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MetadataEventSchema } from "../src/contract/capture";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { FolderImportResponseSchema } from "../src/contract/library";
import {
  type Bucket,
  type BucketOptions,
  closedPortUrl,
  EXTRACTIONS_MANIFEST,
  serveBucket,
  subscribeEvents,
} from "./bucket";

setDefaultTimeout(30_000);

const config = loadAppConfig(CONFIG_PATH);
const fixtures = join(import.meta.dir, "fixtures");
const extractor = join(fixtures, "plugins/extractor.sh");
const zoteroVersion = readFileSync(join(fixtures, "zotero/version.json"), "utf8");

const refusingZotero = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request) =>
    new URL(request.url).pathname === "/version"
      ? new Response(zoteroVersion, { headers: { "Content-Type": "application/json" } })
      : new Response("the translators are still loading", { status: 503 }),
});
afterAll(() => refusingZotero.stop(true));

function extractorManifest(): string {
  const path = join(mkdtempSync(join(tmpdir(), "pdf-bucket-manifest-")), "extractions.json");
  const plugin = (id: string, mode: string, maxPages: number) => ({
    id,
    name: `Fixture extractor (${id})`,
    source_kind: "document_structure",
    authoritative: true,
    command: ["sh", extractor, mode, "$pdf", "$output"],
    accepted_inputs: [
      { kind: "pdf", id: "pdf", label: "PDF", limits: [{ kind: "max_pages", value: maxPages }] },
    ],
  });
  writeFileSync(
    path,
    JSON.stringify({ plugins: [plugin("fail", "fail", 20), plugin("short", "markdown", 5)] }),
  );
  return path;
}

async function loggedBucket(options: Partial<BucketOptions>) {
  const log = join(mkdtempSync(join(tmpdir(), "pdf-bucket-log-")), "stderr.log");
  const app = await serveBucket({
    root: mkdtempSync(join(tmpdir(), "pdf-bucket-logged-")),
    zoteroUrl: closedPortUrl(),
    extractionsManifest: EXTRACTIONS_MANIFEST,
    ...options,
    log,
  });
  const holds = async (...parts: string[]) => {
    const found = () =>
      readFileSync(log, "utf8")
        .split("\n")
        .find((line) => parts.every((part) => line.includes(part)));
    const deadline = Date.now() + 3000;
    while (found() === undefined && Date.now() < deadline) {
      await Bun.sleep(50);
    }
    expect(found(), `${parts.join(" + ")} in the log:\n${readFileSync(log, "utf8")}`).toBeDefined();
  };
  return { app, holds };
}

async function captureLattices(app: Bucket): Promise<void> {
  const form = new FormData();
  const bytes = readFileSync(join(fixtures, "ten-page-notes.pdf"));
  form.set("pdf", new File([bytes], "lattices.pdf", { type: "application/pdf" }));
  form.set("pdf_url", "https://www.math.example.edu/~author/lattices.pdf");
  form.set("title_hint", "Ten Lectures on Integral Lattices");
  const response = await app.request("/capture-bytes", { method: "POST", body: form });
  expect(response.status).toBe(200);
}

test("the log holds why a requested extraction failed or did not run", async () => {
  const { app, holds } = await loggedBucket({ extractionsManifest: extractorManifest() });
  await captureLattices(app);

  const failed = await app.request("/api/items/lattices/extractions/fail", { method: "POST" });
  expect(failed.status).toBe(502);
  await holds("lattices", "fail", "exit code 3", "provider quota exhausted for this token");

  const rejected = await app.request("/api/items/lattices/extractions/short", { method: "POST" });
  expect(rejected.status).toBe(422);
  await holds("lattices", "short", "max_pages", "10");
  await app.stop();
});

test("the log holds why the extraction that follows a capture failed", async () => {
  const { app, holds } = await loggedBucket({
    extractionsManifest: extractorManifest(),
    config: { ...config, plugins: { ...config.plugins, send_extraction_chain: ["fail"] } },
  });
  await captureLattices(app);

  await holds("lattices", "provider quota exhausted for this token");
  await app.stop();
});

test("the log holds why Retrieve metadata failed after a capture", async () => {
  const { app, holds } = await loggedBucket({ zoteroUrl: refusingZotero.url.origin });
  const events = await subscribeEvents(app);
  await captureLattices(app);

  const { outcome } = await events.next("metadata", MetadataEventSchema);
  if (outcome.status !== "error") {
    throw new Error(`the outcome is ${JSON.stringify(outcome)}`);
  }
  await holds("lattices", outcome.message);
  await app.stop();
});

test("the log holds why a paper could not be read after its Retrieve metadata", async () => {
  const asked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const zotero = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/version") {
        return new Response(zoteroVersion, { headers: { "Content-Type": "application/json" } });
      }
      asked.resolve();
      await release.promise;
      return new Response("the translators are still loading", { status: 503 });
    },
  });
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-logged-"));
  const { app, holds } = await loggedBucket({ root, zoteroUrl: zotero.url.origin });
  await captureLattices(app);
  await asked.promise;
  const folder = join(root, "lattices");
  chmodSync(folder, 0o000);
  release.resolve();

  try {
    await holds("lattices", "Retrieve metadata", "os error 13");
  } finally {
    chmodSync(folder, 0o755);
    await app.stop();
    await zotero.stop(true);
  }
});

test("the log holds why Add Folder could not store a file", async () => {
  const { app, holds } = await loggedBucket({});
  const folder = mkdtempSync(join(tmpdir(), "pdf-bucket-log-folder-"));
  const unreadable = join(folder, "notes.pdf");
  copyFileSync(join(fixtures, "lecture-notes.pdf"), unreadable);
  chmodSync(unreadable, 0o000);

  const response = await app.request("/api/import-folder", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: folder }),
  });
  const [file] = FolderImportResponseSchema.parse(await response.json()).files;
  if (file?.status !== "failed") {
    throw new Error(`the outcome is ${JSON.stringify(file)}`);
  }
  await holds("notes.pdf", file.message);
  await app.stop();
});

test("the log holds why the index export could not be written", async () => {
  const blocked = join(mkdtempSync(join(tmpdir(), "pdf-bucket-export-")), "not-a-folder");
  writeFileSync(blocked, "a file");
  const indexExport = join(blocked, "index.json");
  const { app, holds } = await loggedBucket({ indexExport });

  await holds(indexExport, "os error 20");
  await app.stop();
});
