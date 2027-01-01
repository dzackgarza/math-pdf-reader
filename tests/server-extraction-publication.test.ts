import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ApiErrorSchema, LibraryPayloadSchema } from "../src/contract/library";
import {
  bucketWithExtractors,
  closedPortUrl,
  EXTRACTIONS_MANIFEST,
  serveBucket,
  sha256,
  TEN_PAGE_NOTES,
} from "./bucket";
import { SCRATCH_DATA_HOME } from "./preload";
import { documentsIn } from "./store";

const EXTRACTED = "# Extracted by the markdown mode\n";
const workingDirectories = (root: string) =>
  readdirSync(root).filter((name) => name.startsWith("."));

function trashed(root: string, name: string): string {
  const trash = join(SCRATCH_DATA_HOME, "Trash");
  const matches = readdirSync(join(trash, "info")).filter((info) => {
    const line = readFileSync(join(trash, "info", info), "utf8")
      .split("\n")
      .find((entry) => entry.startsWith("Path="));
    const path = decodeURI(line?.slice("Path=".length) ?? "");
    return path.startsWith(`${root}/`) && basename(path) === name;
  });
  if (matches.length !== 1) {
    throw new Error(`${matches.length} trash entries named ${name} came from ${root}`);
  }
  return join(trash, "files", matches[0]!.slice(0, -".trashinfo".length));
}

test("publication failure preserves the complete extraction after restart", async () => {
  const { root, app } = await bucketWithExtractors([
    { mode: "record", maxPages: 20 },
    { mode: "read-only-output", maxPages: 20 },
  ]);
  const extract = (mode: string) =>
    app.request(`/api/items/lattices/extractions/${mode}`, { method: "POST" });
  expect((await extract("record")).status).toBe(200);
  const document = join(root, "lattices");
  const markdown = join(document, "lattices.md");
  const previous = readFileSync(markdown, "utf8");
  expect((await extract("read-only-output")).status).toBe(500);
  await app.stop();
  const restarted = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: EXTRACTIONS_MANIFEST,
  });
  try {
    expect(readFileSync(markdown, "utf8")).toBe(previous);
    expect(readFileSync(join(document, "lattices.extraction", "source.pdf"))).toEqual(
      readFileSync(join(document, "lattices.pdf")),
    );
    expect(readdirSync(root).filter((name) => name.startsWith(".extracting-"))).toEqual([]);
  } finally {
    await restarted.stop();
  }
});

test.each(["PUBLISH", "RECORDED"] as const)(
  "an extraction publication killed at %s leaves one complete extraction",
  async (phase) => {
    const { app, root, manifestPath } = await bucketWithExtractors([
      { mode: "record", maxPages: 20 },
      { mode: "markdown", maxPages: 20 },
    ]);
    const record = await app.request("/api/items/lattices/extractions/record", { method: "POST" });
    expect(record.status).toBe(200);
    const document = join(root, "lattices");
    const markdown = join(document, "lattices.md");
    const original = readFileSync(markdown, "utf8");
    writeFileSync(join(document, "my-notes.txt"), "independent paper data");
    await app.stop();
    const options = { root, zoteroUrl: closedPortUrl(), extractionsManifest: manifestPath };
    const gate = join(mkdtempSync(join(tmpdir(), "pdf-bucket-publication-")), "gate");
    const publishing = await serveBucket({
      ...options,
      env: { [`PDF_BUCKET_TEST_EXTRACTION_${phase}`]: gate },
    });
    const request = publishing
      .request("/api/items/lattices/extractions/markdown", { method: "POST" })
      .catch(() => undefined);
    try {
      const deadline = performance.now() + 15000;
      while (!existsSync(`${gate}.ready`) && performance.now() < deadline) {
        await Bun.sleep(20);
      }
      expect(existsSync(`${gate}.ready`)).toBe(true);
      expect(readFileSync(markdown, "utf8")).toBe(phase === "PUBLISH" ? original : EXTRACTED);
      expect(readdirSync(join(document, "lattices.extraction"))).toEqual(["metadata.json"]);
    } finally {
      await publishing.stop();
      await request;
    }
    const restarted = await serveBucket(options);
    try {
      if (phase === "PUBLISH") {
        expect(readFileSync(markdown, "utf8")).toBe(original);
        expect(readFileSync(join(document, "lattices.extraction", "source.pdf"))).toEqual(
          readFileSync(join(document, "lattices.pdf")),
        );
      } else {
        expect(readFileSync(markdown, "utf8")).toBe(EXTRACTED);
        expect(readdirSync(join(document, "lattices.extraction"))).toEqual(["metadata.json"]);
      }
      expect(readFileSync(join(document, "my-notes.txt"), "utf8")).toBe("independent paper data");
      expect(workingDirectories(root)).toEqual([]);
    } finally {
      await restarted.stop();
    }
  },
  30000,
);

test.each(["keep", "delete", "replace"] as const)(
  "a replaced extraction that cannot go to the trash, followed by %s before restart",
  async (action) => {
    const { app, root, manifestPath } = await bucketWithExtractors([
      { mode: "record", maxPages: 20 },
      { mode: "markdown", maxPages: 20 },
    ]);
    if (action !== "replace") {
      expect(
        (await app.request("/api/items/lattices/extractions/record", { method: "POST" })).status,
      ).toBe(200);
    }
    const document = join(root, "lattices");
    const markdown = join(document, "lattices.md");
    const artifact = join(document, "lattices.extraction", "source.pdf");
    await app.stop();

    const gate = join(mkdtempSync(join(tmpdir(), "pdf-bucket-retire-gate-")), "publication");
    const options = {
      root,
      indexExport: app.indexExport,
      zoteroUrl: closedPortUrl(),
      extractionsManifest: manifestPath,
    };
    const publishing = await serveBucket({
      ...options,
      env: { PDF_BUCKET_TEST_EXTRACTION_PUBLISH: gate },
    });
    const originalMode = statSync(root).mode & 0o777;
    const request = publishing.request("/api/items/lattices/extractions/markdown", {
      method: "POST",
    });
    try {
      const deadline = performance.now() + 15000;
      while (!existsSync(`${gate}.ready`) && performance.now() < deadline) {
        await Bun.sleep(20);
      }
      expect(existsSync(`${gate}.ready`)).toBe(true);
      chmodSync(root, 0o500);
      writeFileSync(`${gate}.release`, "go");
      expect((await request).status).toBe(200);
      expect(readFileSync(markdown, "utf8")).toBe(EXTRACTED);
      expect(readdirSync(dirname(artifact))).toEqual(["metadata.json"]);
      chmodSync(root, originalMode);
      if (action !== "keep") {
        expect((await publishing.request("/api/items/lattices", { method: "DELETE" })).status).toBe(
          200,
        );
      }
      if (action === "replace") {
        const form = new FormData();
        const replacement = readFileSync(join(import.meta.dir, "fixtures/lecture-notes.pdf"));
        form.set("pdf", new File([replacement], "lattices.pdf", { type: "application/pdf" }));
        form.set("pdf_url", "https://example.org/replacement.pdf");
        form.set("title_hint", "Replacement");
        const capture = await publishing.request("/capture-bytes", { method: "POST", body: form });
        expect(capture.status).toBe(200);
        expect((await capture.json()).key).toBe("lattices");
        writeFileSync(markdown, "# Replacement");
        mkdirSync(dirname(artifact));
        writeFileSync(artifact, replacement);
      }
    } finally {
      chmodSync(root, originalMode);
      await publishing.stop();
    }

    const restarted = await serveBucket(options);
    try {
      const response = await restarted.request("/api/library");
      expect(response.status).toBe(200);
      const library = LibraryPayloadSchema.parse(await response.json());
      expect(library.items.map((item) => item.id)).toEqual(action === "delete" ? [] : ["lattices"]);
      expect(workingDirectories(root)).toEqual([]);
      if (action === "keep") {
        expect(readFileSync(markdown, "utf8")).toBe(EXTRACTED);
        expect(readdirSync(dirname(artifact))).toEqual(["metadata.json"]);
      } else if (action === "replace") {
        expect(readFileSync(markdown, "utf8")).toBe("# Replacement");
        expect(readFileSync(artifact)).toEqual(
          readFileSync(join(import.meta.dir, "fixtures/lecture-notes.pdf")),
        );
      }
    } finally {
      await restarted.stop();
    }
  },
  30000,
);

test("a later run moves the whole previous extraction to the trash; a failed run keeps it", async () => {
  const { root, app } = await bucketWithExtractors([
    { mode: "record", maxPages: 20 },
    { mode: "markdown", maxPages: 20 },
    { mode: "fail", maxPages: 20 },
  ]);
  await app.request(`/api/items/lattices/extractions/record`, {
    method: "POST",
  });
  const recorded = readFileSync(join(root, "lattices", "lattices.md"), "utf8");

  const later = await app.request(`/api/items/lattices/extractions/markdown`, {
    method: "POST",
  });

  expect(later.status).toBe(200);
  expect(documentsIn(root)).toEqual(["lattices"]);
  expect(readFileSync(join(root, "lattices", "lattices.md"), "utf8")).toBe(
    "# Extracted by the markdown mode\n",
  );
  expect(readFileSync(trashed(root, "lattices.md"), "utf8")).toBe(recorded);
  expect(sha256(readFileSync(join(trashed(root, "lattices.extraction"), "source.pdf")))).toBe(
    sha256(readFileSync(join(root, "lattices", "lattices.pdf"))),
  );

  const failed = await app.request(`/api/items/lattices/extractions/fail`, {
    method: "POST",
  });
  expect(failed.status).toBe(502);
  expect(readFileSync(join(root, "lattices", "lattices.md"), "utf8")).toBe(
    "# Extracted by the markdown mode\n",
  );
});

test("an extraction finishing after key reuse cannot publish into the replacement paper", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-stale-extraction-"));
  const manifestPath = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-manifest-")),
    "extractions.json",
  );
  writeFileSync(
    manifestPath,
    JSON.stringify({
      plugins: [
        {
          id: "await-recapture",
          name: "Wait for recapture",
          source_kind: "document_structure",
          authoritative: true,
          command: [
            "sh",
            join(import.meta.dir, "fixtures/plugins/await-recapture.sh"),
            "$pdf",
            "$output",
          ],
          accepted_inputs: [
            { kind: "pdf", id: "pdf", label: "PDF", limits: [{ kind: "max_pages", value: 20 }] },
          ],
        },
      ],
    }),
  );
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifestPath,
  });

  async function capture(path: string) {
    const form = new FormData();
    form.set("pdf", new File([readFileSync(path)], "lattices.pdf", { type: "application/pdf" }));
    form.set("pdf_url", `https://example.org/${basename(path)}`);
    form.set("title_hint", "Test paper");
    const response = await app.request("/capture-bytes", { method: "POST", body: form });
    expect(response.status).toBe(200);
    expect((await response.json()).key).toBe("lattices");
  }

  await capture(TEN_PAGE_NOTES);
  const running = app.request("/api/items/lattices/extractions/await-recapture", {
    method: "POST",
  });
  const deadline = Date.now() + 5000;
  while (!existsSync(join(root, "extraction-started")) && Date.now() < deadline) {
    await Bun.sleep(25);
  }
  expect(existsSync(join(root, "extraction-started"))).toBe(true);

  const removed = await app.request("/api/items/lattices", { method: "DELETE" });
  expect(removed.status).toBe(200);
  const replacement = join(import.meta.dir, "fixtures/lecture-notes.pdf");
  await capture(replacement);
  const replacementPdf = join(root, "lattices", "lattices.pdf");
  const storedReplacement = readFileSync(replacementPdf);
  writeFileSync(join(root, "extraction-release"), "release");

  const late = await running;
  expect(late.status).toBe(409);
  expect(ApiErrorSchema.parse(await late.json()).error.kind).toBe("store_failed");
  expect(readFileSync(replacementPdf)).toEqual(storedReplacement);
  expect(existsSync(join(root, "lattices", "lattices.md"))).toBe(false);
  await app.stop();
});
