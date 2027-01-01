import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AiSessionSchema } from "../src/contract/ai";
import { CaptureResponseSchema } from "../src/contract/capture";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { LibraryPayloadSchema } from "../src/contract/library";
import { storedBucket } from "./assistant-bucket";
import { freePort } from "./assistant-turn";
import { closedPortUrl, EXTRACTIONS_MANIFEST, serveBucket } from "./bucket";
import {
  api,
  bucket,
  byRole,
  CAPTURES,
  fixture,
  fixtures,
  libraryPayload,
  libraryWindow,
  openLibrary,
  openRoot,
  page,
  published,
  readerKeys,
  row,
  rowKeys,
  served,
  sha256,
  shot,
  shownReader,
  shows,
} from "./library-window";
import { recordMetadata } from "./store";

libraryWindow();

test("opening the assistant loads the PDF chat without a server sign-in", async () => {
  const home = mkdtempSync(join(tmpdir(), "pdf-bucket-pairing-"));
  const binary = loadAppConfig(CONFIG_PATH).ai.binary;
  const app = await storedBucket(binary, undefined, freePort(), EXTRACTIONS_MANIFEST, {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local/share"),
  });
  try {
    const key = "long-notes";
    const opened = await app.request("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key }),
    });
    const chat = new URL(AiSessionSchema.parse(await opened.json()).sessionUrl);
    const messages = `${chat.origin}/api/session/${chat.pathname.split("/").at(-1)}/message`;
    await page.goto(app.origin);
    await page.waitForSelector(row(key));
    await page.click(row(key), { count: 2 });
    await shownReader(key);
    const [loaded] = await Promise.all([
      page.waitForResponse((response) => response.url().split("?")[0] === messages, {
        timeout: 15_000,
      }),
      page.click('button[aria-label="Open the assistant"]'),
    ]);
    expect(loaded.status()).toBe(200);
  } finally {
    await app.stop();
  }
});

test("arXiv replacement keeps the current PDF on failure and shows the new PDF on success", async () => {
  let downloadFails = true;
  const arxiv = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/api/query") {
        return new Response(
          "<feed><entry><id>http://arxiv.org/abs/1234.5678v1</id><title>Promotion Notes</title><author><name>An Author</name></author></entry></feed>",
          { headers: { "Content-Type": "application/atom+xml" } },
        );
      }
      if (downloadFails) {
        return new Response("source unavailable", { status: 503 });
      }
      return new Response(fixture("problem-set.pdf"), {
        headers: { "Content-Type": "application/pdf" },
      });
    },
  });
  const endpoint = (path: string) => new URL(path, arxiv.url).href;
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-arxiv-ui-"));
  const config = loadAppConfig(CONFIG_PATH);
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: EXTRACTIONS_MANIFEST,
    config: {
      ...config,
      arxiv: {
        api_url: endpoint("/api/query"),
        abs_url: endpoint("/abs/"),
        pdf_url: endpoint("/pdf/"),
        e_print_url: endpoint("/e-print/"),
        request_interval_seconds: 0,
      },
    },
  });
  try {
    const form = new FormData();
    form.set("pdf", new File([fixture("lecture-notes.pdf")], "original.pdf"));
    form.set("pdf_url", published("/~author/lattices.pdf"));
    form.set("title_hint", "Promotion Notes");
    const capture = await app.request("/capture-bytes", {
      method: "POST",
      body: form,
    });
    expect(capture.ok).toBe(true);
    await recordMetadata(root, "original", "resolver", {
      title: "Promotion Notes",
      authors: ["An Author"],
      year: 2024,
    });

    await page.goto(`${app.origin}/`);
    await page.waitForSelector(row("original"));
    await page.click(row("original"));
    const originalThumbnail = await page.$eval(
      'aside[aria-label="Item details"] img[alt="First page"]',
      (image) => (image as HTMLImageElement).src,
    );
    await (await byRole("button", "Find on arXiv")).click();
    await shows('aside[aria-label="Item details"]', "arXiv:1234.5678v1");
    const panel = await page.$eval(
      'aside[aria-label="Item details"]',
      (element) => element.textContent,
    );
    expect(panel).toContain("A failed download keeps the current PDF.");
    expect(panel).toContain("Replace with arXiv PDF");
    await (await byRole("button", "Replace with arXiv PDF")).click();
    await shows(
      'aside[aria-label="Item details"] [role="alert"]',
      "The current PDF remains available.",
    );
    expect(await rowKeys()).toEqual(["original"]);
    const failedSourceLinks = await page.$$eval('aside[aria-label="Item details"] a', (anchors) =>
      anchors.map((anchor) => (anchor as HTMLAnchorElement).href),
    );
    expect(failedSourceLinks).toContain(published("/~author/lattices.pdf"));
    await (
      await byRole("button", "Replace with arXiv PDF")
    ).evaluate((button) => button.scrollIntoView({ block: "center" }));
    await shot("arxiv-replacement-failed");

    await (await byRole("button", "Open")).click();
    await shownReader("original");
    await (await byRole("tab", "Library")).click();
    expect(await readerKeys()).toContain("original");
    downloadFails = false;
    await (await byRole("button", "Replace with arXiv PDF")).click();
    await shows("body", "Replaced the PDF with the arXiv version.");
    expect(await readerKeys()).toEqual([]);
    const library = LibraryPayloadSchema.parse(await (await app.request("/api/library")).json());
    expect(library.items).toHaveLength(1);
    expect(library.items[0]?.provenance.pdf_url).toBe("https://arxiv.org/pdf/1234.5678v1");
    expect(library.items[0]?.sourceLineage?.originalProvenance.pdf_url).toBe(
      published("/~author/lattices.pdf"),
    );
    await shows('aside[aria-label="Item details"]', "arxiv.org");
    const promotedPanel = await page.$eval(
      'aside[aria-label="Item details"]',
      (element) => element.textContent,
    );
    expect(promotedPanel).toContain("Original capture");
    const sourceLinks = await page.$$eval('aside[aria-label="Item details"] a', (anchors) =>
      anchors.map((anchor) => (anchor as HTMLAnchorElement).href),
    );
    expect(sourceLinks).toContain("https://arxiv.org/pdf/1234.5678v1");
    expect(sourceLinks).toContain(published("/~author/lattices.pdf"));
    const preferredThumbnail = await page.$eval(
      'aside[aria-label="Item details"] img[alt="First page"]',
      (image) => (image as HTMLImageElement).src,
    );
    expect(preferredThumbnail).not.toBe(originalThumbnail);
    await shot("arxiv-replacement");
  } finally {
    await app.stop();
    arxiv.stop(true);
  }
}, 120_000);

const detailValue = async (label: string) => {
  const terms = 'aside[aria-label="Item details"] dt';
  await page.waitForSelector(terms);
  return page.$$eval(
    terms,
    (found, wanted) =>
      found
        .find((term) => term.textContent?.trim() === wanted)
        ?.nextElementSibling?.textContent?.trim() ?? null,
    label,
  );
};

test("an extraction past its time limit shows the limit and that nothing was written", async () => {
  const config = loadAppConfig(CONFIG_PATH);
  const manifest = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-manifest-")),
    "extractions.json",
  );
  writeFileSync(
    manifest,
    JSON.stringify({
      plugins: [
        {
          id: "hang",
          name: "Slow extractor",
          source_kind: "document_structure",
          authoritative: true,
          command: ["sh", join(fixtures, "plugins/extractor.sh"), "hang", "$pdf", "$output"],
          accepted_inputs: [{ kind: "pdf", id: "pdf", label: "PDF", limits: [] }],
        },
      ],
    }),
  );
  const slow = await serveBucket({
    root: mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-slow-")),
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifest,
    config: {
      ...config,
      plugins: { ...config.plugins, extraction_timeout_seconds: 1 },
    },
  });
  try {
    const form = new FormData();
    form.set("pdf", new File([fixture("problem-set.pdf")], "problems.pdf"));
    form.set("pdf_url", published("/~author/problems.pdf"));
    form.set("title_hint", "Problem set on quadratic forms");
    const response = await slow.request("/capture-bytes", {
      method: "POST",
      body: form,
    });
    expect(response.status).toBe(200);
    const { key } = CaptureResponseSchema.parse(await response.json());
    await page.goto(`${slow.origin}/`);
    await page.waitForSelector(row(key));
    await page.click(row(key));
    const finished = page
      .waitForResponse(
        (response) =>
          response.url().endsWith(`/api/items/${key}/extractions/hang`) &&
          response.request().method() === "POST",
      )
      .then(() => performance.now());
    await page.click('summary[aria-label="Extraction options"]');
    await page.click('button[aria-label="Run extraction"]');
    await shows(`${row(key)} [role="status"]`, "Extracting");
    const completedAt = await finished;
    await page.waitForSelector('summary[aria-label="Extraction options"]');
    await page.click('summary[aria-label="Extraction options"]');
    await shows(
      "aside [role='alert']",
      "Slow extractor ran past its 1 s limit and was stopped; nothing was written",
    );
    expect(performance.now() - completedAt).toBeLessThan(10_000);
    await shot("extraction-timed-out");
  } finally {
    await slow.stop();
  }
});

test("Verify marks a PDF whose URL no longer serves it Offline; a mirror that serves it keeps it Cached", async () => {
  served.delete("/~author/problems.pdf");
  await openLibrary();
  const status = () => page.$eval(`${row("problems")} [data-status]`, (cell) => cell.textContent);
  expect(await status()).toBe("Cached");
  await page.click(row("problems"));
  expect(await detailValue("Cache status")).toBe("Cached");
  const details = 'aside[aria-label="Item details"]';
  await page.click(`${details} button[aria-label="Verify sources"]`);
  await page.waitForFunction(
    (selector) => document.querySelector(selector)?.textContent === "Offline",
    {},
    `${row("problems")} [data-status]`,
  );
  expect(await detailValue("Cache status")).toBe("Offline");
  await page.click('button[aria-label="Offline"]');
  await page.waitForFunction(() => location.hash === "#/offline");
  expect(await rowKeys()).toEqual(["problems"]);
  await shot("details-offline");

  served.set(
    "/~author/mirror/problems.pdf",
    new Uint8Array(readFileSync(join(fixtures, "problem-set.pdf"))),
  );
  await page.click(row("problems"));
  await page.type(
    `${details} input[aria-label="Mirror URL"]`,
    published("/~author/mirror/problems.pdf"),
  );
  await page.keyboard.press("Enter");
  await page.waitForSelector(
    `${details} li a[href="${published("/~author/mirror/problems.pdf")}"]`,
  );
  await page.click(`${details} button[aria-label="Verify sources"]`);
  await page.waitForFunction(
    (selector) => document.querySelector(selector) === null,
    {},
    row("problems"),
  );
  await page.click('button[aria-label="Offline"]');
  await page.waitForSelector(row("problems"));
  expect(await status()).toBe("Cached");
  await page.click(row("problems"));
  expect(await detailValue("Cache status")).toBe("Cached");
  await shot("details-mirror");
});

test("the details show the selected PDF's first page", async () => {
  await openLibrary();
  const preview = 'aside[aria-label="Item details"] img[alt="First page"]';
  for (const [key] of CAPTURES) {
    await page.click(row(key));
    await page.waitForSelector(`${preview}[src*="/api/items/${key}/"]`);
    const started = performance.now();
    const drawn = await page
      .waitForFunction(
        (css) => {
          const image = document.querySelector<HTMLImageElement>(css);
          return image !== null && image.complete && image.naturalWidth > 0;
        },
        { timeout: 10_000 },
        preview,
      )
      .then(
        () => true,
        () => false,
      );
    console.info("first page preview", key, drawn, performance.now() - started);
    expect([key, drawn]).toEqual([key, true]);
  }
  await shot("details-first-page");
}, 90_000);

test("the details show the PDF's cache status, original SHA-256 and file path", async () => {
  await openLibrary();
  await page.click(row("lattices"));
  expect(await detailValue("Cache status")).toBe("Cached");
  expect(await detailValue("SHA-256")).toBe(sha256(fixture("lecture-notes.pdf")));
  expect(await detailValue("File path")).toBe(join(bucket.root, "lattices", "lattices.pdf"));
  await shot("details-identity");
});

test("the details header names each missing piece of metadata until it is recorded", async () => {
  const payload = await libraryPayload();
  const lattices = payload.items.find((item) => item.id === "lattices");
  expect([lattices?.authors, lattices?.year, lattices?.abstract]).toEqual([[], null, null]);
  await openLibrary();
  await page.click(row("lattices"));
  const header = 'aside[aria-label="Item details"] header';
  const headerText = () => page.$eval(header, (element) => element.textContent ?? "");
  expect(await headerText()).toContain("No authors · No year");
  expect(await headerText()).toContain("No abstract");
  await shot("details-missing-metadata");

  await api("PATCH", "/api/items/lattices/metadata", {
    title: "Lectures on integral lattices",
    authors: ["A. Author", "B. Author"],
    year: 2019,
    abstract: null,
  });
  await shows(header, "A. Author, B. Author · 2019");
  expect(await headerText()).not.toContain("No authors");
  expect(await headerText()).not.toContain("No year");
  expect(await headerText()).toContain("No abstract");
});

test("a lost PDF the export holds is listed under Needs Re-fetch until Rebuild restores it", async () => {
  const exported = async () =>
    existsSync(bucket.indexExport) ? readFileSync(bucket.indexExport, "utf8") : "";
  while (!(await exported()).includes('"key": "lattices"')) {
    await Bun.sleep(50);
  }
  const away = mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-away-"));
  renameSync(join(bucket.root, "lattices", "lattices.pdf"), join(away, "lattices.pdf"));

  await openRoot();
  await page.waitForSelector('button[aria-label="Needs Re-fetch"]');
  await page.click('button[aria-label="Needs Re-fetch"]');
  await page.waitForFunction(() => location.hash === "#/needs-refetch");
  await page.waitForSelector('[data-missing-key="lattices"]');
  await shot("library-needs-refetch");
  await page.click('[data-missing-key="lattices"] button[aria-label="Rebuild"]');
  await page.waitForFunction(
    () => document.querySelector('[data-missing-key="lattices"]') === null,
  );

  await openLibrary();
  expect(await rowKeys()).toContain("lattices");
  expect(existsSync(join(bucket.root, "lattices", "lattices.pdf"))).toBe(true);
});

test("background extraction shows progress, offers recovery on failure and clears the assistant after success", async () => {
  const config = loadAppConfig(CONFIG_PATH);
  const manifest = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-manifest-")),
    "extractions.json",
  );
  writeFileSync(
    manifest,
    JSON.stringify({
      plugins: [
        {
          id: "slow",
          name: "Slow extractor",
          source_kind: "document_structure",
          authoritative: true,
          command: [
            "sh",
            join(fixtures, "plugins/extractor.sh"),
            "fail-on-release",
            "$pdf",
            "$output",
          ],
          accepted_inputs: [{ kind: "pdf", id: "pdf", label: "PDF", limits: [] }],
        },
        {
          id: "markdown",
          name: "Markdown extractor",
          source_kind: "document_structure",
          authoritative: true,
          command: ["sh", join(fixtures, "plugins/extractor.sh"), "markdown", "$pdf", "$output"],
          accepted_inputs: [{ kind: "pdf", id: "pdf", label: "PDF", limits: [] }],
        },
      ],
    }),
  );
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-extract-"));
  const bucket = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifest,
    config: {
      ...config,
      plugins: { ...config.plugins, send_extraction_chain: ["slow"] },
    },
  });
  try {
    const form = new FormData();
    form.set("pdf", new File([fixture("problem-set.pdf")], "problems.pdf"));
    form.set("pdf_url", published("/~author/problems.pdf"));
    form.set("title_hint", "Problem set on quadratic forms");
    const { key } = CaptureResponseSchema.parse(
      await (await bucket.request("/capture-bytes", { method: "POST", body: form })).json(),
    );
    await page.goto(`${bucket.origin}/`);
    await page.waitForSelector(row(key));
    await page.waitForSelector(`${row(key)} [role="status"]`, { visible: true, timeout: 5000 });
    await shows(row(key), "Extracting");
    const duplicate = await bucket.request(`/api/items/${key}/enrichment`, { method: "POST" });
    expect(duplicate.status).toBe(409);
    await page.click(row(key), { count: 2 });
    await shownReader(key);
    const sessions: string[] = [];
    page.on("request", (request) => {
      if (request.url() === `${bucket.origin}/api/ai/session`) {
        sessions.push(request.postData() ?? "");
      }
    });
    await page.click('button[aria-label="Open the assistant"]');
    const section = 'section[aria-label="Extraction"]';
    await shows(section, "Extracting");
    expect(await page.$(`${section} select`)).toBeNull();
    writeFileSync(join(root, "extraction-release"), "release");
    await shows(section, "Extraction failed");
    await shows(section, "Retry");
    const retried = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/items/${key}/enrichment`) &&
        response.request().method() === "POST",
    );
    await page.click(`${section} button[aria-label="Retry extraction"]`);
    expect((await retried).status()).toBe(204);
    await shows(section, "Extraction failed");
    await page.click(`${section} summary`);
    await shows(section, "Slow extractor");
    await page.select(`${section} select`, "markdown");
    const finished = page
      .waitForResponse(
        (response) =>
          response.url().endsWith(`/api/items/${key}/extractions/markdown`) &&
          response.request().method() === "POST",
      )
      .then(() => performance.now());
    await page.click('section[aria-label="Extraction"] button[aria-label="Run extraction"]');
    const completedAt = await finished;
    await page.waitForSelector(section, { hidden: true, timeout: 10_000 });
    expect(performance.now() - completedAt).toBeLessThan(10_000);
    expect(sessions.map((body) => JSON.parse(body))).toEqual([{ key }]);
    await shot("reader-extracted");

    await page.click('button[aria-label="Collapse the assistant"]');
    expect(await page.$('aside [role="status"][title="Extracted"]')).toBeNull();
    await page.click('[role="tab"]:first-of-type');
    await page.waitForSelector(`${row(key)} [data-extraction]`, {
      visible: true,
    });
    await page.click(row(key));
    await page.click('summary[aria-label="Extraction options"]');
    await shows('aside[aria-label="Item details"]', `${key}.md`);
    await shot("library-extracted");
  } finally {
    await bucket.stop();
  }
});
