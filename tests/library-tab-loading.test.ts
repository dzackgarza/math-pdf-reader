import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DocumentManagerPlugin, EmbedPdfContainer } from "@embedpdf/react-pdf-viewer";
import type { HTTPRequest } from "puppeteer-core";
import { z } from "zod";
import { CaptureResponseSchema } from "../src/contract/capture";
import { EXTRACTIONS_MANIFEST, serveBucket } from "./bucket";
import {
  bucket,
  byRole,
  context,
  documentOrder,
  documentsOpen,
  fallsAsleep,
  fixture,
  fixtures,
  goToPage,
  holdPdf,
  libraryWindow,
  notesOnFirstPage,
  openLibrary,
  openRows,
  openTabKeys,
  page,
  published,
  readerOf,
  row,
  scrollBy,
  scrollOf,
  shot,
  shownReader,
  shows,
  showsPage,
  tab,
  tabMenu,
  writeNote,
  zoomOf,
  zoomTo,
} from "./library-window";

libraryWindow();

const openerAlert = (key: string) =>
  page.evaluate(
    (css) => document.querySelector(css)?.textContent,
    `${readerOf(key)} [role="alert"]`,
  );

const failRequest = async (request: HTTPRequest) => {
  await request.abort("failed");
  await Bun.sleep(500);
};

test("a PDF request that fails after its tab was closed leaves the tab opened again for that PDF loading", async () => {
  await openLibrary();
  const pdf = await holdPdf("problems");
  try {
    await page.click(row("problems"), { count: 2 });
    const closed = await pdf.asked(0);
    await page.click(`${tab("problems")} button[aria-label^="Close"]`);
    await page.waitForSelector(row("problems"), { visible: true });
    expect(await openTabKeys()).toEqual([]);
    await page.click(row("problems"), { count: 2 });
    const current = await pdf.asked(1);

    await failRequest(closed);
    expect(await openerAlert("problems")).toBeUndefined();
    await current.continue();
    await shownReader("problems");
    expect(await openTabKeys()).toEqual(["problems"]);
    expect(await openerAlert("problems")).toBeUndefined();
  } finally {
    await pdf.end();
  }
}, 60_000);

test("a PDF request that fails after its tab was closed leaves the PDF opened again readable, and a note written then is saved", async () => {
  await openLibrary();
  const pdf = await holdPdf("outlined");
  try {
    await page.click(row("outlined"), { count: 2 });
    const closed = await pdf.asked(0);
    await page.click(`${tab("outlined")} button[aria-label^="Close"]`);
    await page.waitForSelector(row("outlined"), { visible: true });
    await page.click(row("outlined"), { count: 2 });
    await (await pdf.asked(1)).continue();
    await shownReader("outlined");

    await failRequest(closed);
    expect(await openerAlert("outlined")).toBeUndefined();
  } finally {
    await pdf.end();
  }
  const note = `Written after the stale failure ${Date.now()}`;
  await writeNote("outlined", note);
  await page.click(`${tab("outlined")} button[aria-label^="Close"]`);
  await page.waitForSelector(row("outlined"), { visible: true });
  await page.goto(`${bucket.origin}/read/outlined`);
  expect(await notesOnFirstPage("outlined")).toContain(note);
}, 60_000);

test("a tab closed while its PDF loads stays closed when the PDF arrives, and opened again it is one tab at the end; slept and shown at once, a tab opens its PDF once", async () => {
  await openLibrary();
  await openRows(["notes"]);
  const pdf = await holdPdf("problems");
  try {
    await (await byRole("tab", "Library")).click();
    await page.click(row("problems"), { count: 2 });
    const closed = await pdf.asked(0);
    await openRows(["lattices"]);
    expect(await openTabKeys()).toEqual(["notes", "problems", "lattices"]);
    await page.click(`${tab("problems")} button[aria-label^="Close"]`);
    await page.waitForSelector(tab("problems"), { hidden: true });
    await closed.continue();
    await Bun.sleep(500);
    expect(await openTabKeys()).toEqual(["notes", "lattices"]);
    expect(await documentOrder()).toEqual(["notes", "lattices"]);

    await (await byRole("tab", "Library")).click();
    await page.click(row("problems"), { count: 2 });
    await (await pdf.asked(1)).continue();
    await shownReader("problems");
  } finally {
    await pdf.end();
  }
  expect(await openTabKeys()).toEqual(["notes", "lattices", "problems"]);

  await tabMenu("lattices", "Sleep Tab");
  await fallsAsleep("lattices");
  await page.click(`${tab("lattices")} [role="tab"]`);
  await shownReader("lattices");
  expect(await openTabKeys()).toEqual(["notes", "lattices", "problems"]);
  expect(await documentOrder()).toEqual(["notes", "lattices", "problems"]);
}, 60_000);

test("a tab closed while the viewer loads its PDF, and opened again at once, shows the PDF once and saves a note", async () => {
  await openLibrary();
  await openRows(["notes"]);
  const loadingWhenClosed = page.evaluate(
    async (close) => {
      const viewer = document.querySelector<EmbedPdfContainer>("embedpdf-container");
      const documents = (await viewer?.registry)
        ?.getPlugin<DocumentManagerPlugin>("document-manager")
        ?.provides();
      if (documents === undefined) {
        throw new Error("the window's viewer has no document manager");
      }
      return new Promise<string | undefined>((resolve) => {
        const stop = documents.onDocumentOrderChanged(({ order }) => {
          if (order.includes("reading")) {
            stop();
            const status = documents.getDocumentState("reading")?.status;
            document.querySelector<HTMLElement>(close)?.click();
            resolve(status);
          }
        });
      });
    },
    `${tab("reading")} button[aria-label^="Close"]`,
  );
  await (await byRole("tab", "Library")).click();
  await page.click(row("reading"), { count: 2 });
  expect(await loadingWhenClosed).toBe("loading");
  await page.waitForSelector(tab("reading"), { hidden: true });
  await openRows(["reading"]);
  expect(await openTabKeys()).toEqual(["notes", "reading"]);
  expect(await documentOrder()).toEqual(["notes", "reading"]);
  const note = `Written after a close while loading ${Date.now()}`;
  await writeNote("reading", note);
  await page.click(`${tab("reading")} button[aria-label^="Close"]`);
  await page.waitForSelector(tab("reading"), { hidden: true });
  await documentsOpen(["notes"]);
  await openRows(["reading"]);
  expect(await notesOnFirstPage("reading")).toContain(note);
}, 60_000);

test("a title that arrives while one tab sleeps and another loads shows in both, and stays when they open", async () => {
  const { promise: answered, resolve: answer } = Promise.withResolvers<void>();
  const zotero = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const headers = { "Content-Type": "application/json" };
      if (request.method === "GET") {
        return new Response(readFileSync(join(fixtures, "zotero/version.json")), { headers });
      }
      await answered;
      return new Response(readFileSync(join(fixtures, "zotero/resolve-arxiv.json")), { headers });
    },
  });
  const app = await serveBucket({
    root: mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-titles-")),
    zoteroUrl: zotero.url.origin,
    extractionsManifest: EXTRACTIONS_MANIFEST,
  });
  const capture = async (file: string, pdfUrl: string, title: string) => {
    const form = new FormData();
    form.set("pdf", new File([fixture(file)], file));
    form.set("pdf_url", pdfUrl);
    form.set("title_hint", title);
    const response = await app.request("/capture-bytes", { method: "POST", body: form });
    expect(response.status).toBe(200);
    const { key } = CaptureResponseSchema.parse(await response.json());
    await shownReader(key);
    return key;
  };
  try {
    await page.goto(`${app.origin}/`);
    await page.waitForSelector(
      '[role="status"][aria-label="Zotero is running with its local write API 3.7.0"]',
    );
    const loads = await capture("lecture-notes.pdf", "https://arxiv.org/pdf/2609.21174v1", "First");
    const sleeps = await capture("problem-set.pdf", "https://arxiv.org/pdf/2609.30001v1", "Second");
    await tabMenu(loads, "Sleep Tab");
    await fallsAsleep(loads);
    await documentsOpen([sleeps]);
    const pdf = await holdPdf(loads);
    const title = "On The Cyclicity of Algebraic Lattices";
    try {
      await tabMenu(sleeps, "Sleep Tab");
      await fallsAsleep(sleeps);
      const loading = await pdf.asked(0);
      answer();
      await shows(tab(loads), title);
      await shows(tab(sleeps), title);
      expect(await openTabKeys()).toEqual([loads, sleeps]);
      await loading.continue();
      await shownReader(loads);
    } finally {
      await pdf.end();
    }
    await page.click(`${tab(sleeps)} [role="tab"]`);
    await shownReader(sleeps);
    for (const key of [loads, sleeps]) {
      expect(await page.$eval(tab(key), (element) => element.textContent)).toContain(title);
    }
    expect(await openTabKeys()).toEqual([loads, sleeps]);
  } finally {
    answer();
    zotero.stop(true);
    await app.stop();
  }
}, 60_000);

test("a reload while a sleeping tab's PDF loads opens it at the page, zoom and scroll where it slept", async () => {
  await openLibrary();
  await openRows(["problems", "notes"]);
  await goToPage("notes", 3);
  await zoomTo("notes", 1.5);
  const slept = await scrollBy("notes", 90);
  await tabMenu("notes", "Sleep Tab");
  await fallsAsleep("notes");
  await documentsOpen(["problems"]);
  const pdf = await holdPdf("notes");
  try {
    await page.click(`${tab("notes")} [role="tab"]`);
    await pdf.asked(0);
    await page.reload();
  } finally {
    await pdf.end();
  }
  await shownReader("notes");
  await showsPage("notes", 3);
  expect(await zoomOf("notes")).toBe(1.5);
  expect((await scrollOf("notes")).top).toBeCloseTo(slept.top, 0);
  expect(await openTabKeys()).toEqual(["problems", "notes"]);
}, 60_000);

test("the status bar shows Zotero's state; a capture's reader opened before Retrieve metadata answers takes the title it resolves, in its tab and on its own page, and a source nothing identifies shows why", async () => {
  const arxivPdf = "https://arxiv.org/pdf/2609.21174v1";
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const zotero = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const headers = { "Content-Type": "application/json" };
      const { pathname } = new URL(request.url);
      if (request.method === "GET" && pathname === "/version") {
        return new Response(readFileSync(join(fixtures, "zotero/version.json")), { headers });
      }
      const { url } = z
        .strictObject({ operation: z.literal("resolve_url"), url: z.url() })
        .parse(await request.json());
      if (url === arxivPdf) {
        await answered;
        return new Response(readFileSync(join(fixtures, "zotero/resolve-arxiv.json")), {
          headers,
        });
      }
      return new Response(readFileSync(join(fixtures, "zotero/resolve-unidentified.json")), {
        status: 422,
        headers,
      });
    },
  });
  const app = await serveBucket({
    root: mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-zotero-")),
    zoteroUrl: zotero.url.origin,
    extractionsManifest: EXTRACTIONS_MANIFEST,
  });
  const capture = async (file: string, pdfUrl: string, titleHint: string) => {
    const form = new FormData();
    form.set("pdf", new File([fixture(file)], file));
    form.set("pdf_url", pdfUrl);
    form.set("title_hint", titleHint);
    const response = await app.request("/capture-bytes", {
      method: "POST",
      body: form,
    });
    expect(response.status).toBe(200);
    return CaptureResponseSchema.parse(await response.json()).key;
  };
  const own = await context.newPage();
  await page.bringToFront();
  try {
    await page.goto(`${app.origin}/`);
    await page.waitForSelector(
      '[role="status"][aria-label="Zotero is running with its local write API 3.7.0"]',
    );

    const key = await capture("lecture-notes.pdf", arxivPdf, "View PDF");
    await shownReader(key);
    expect(await page.$eval(tab(key), (element) => element.textContent)).toContain("View PDF");
    await own.goto(`${app.origin}/read/${key}`);
    await own.waitForSelector(readerOf(key));
    answer();
    const title = "On The Cyclicity of Algebraic Lattices";
    await shows(tab(key), title);
    await own.waitForFunction(
      (wanted) =>
        document.querySelector('meta[name="citation_title"]')?.getAttribute("content") === wanted &&
        document.title === wanted,
      {},
      title,
    );
    await shot("zotero-retitled-reader");

    await capture("problem-set.pdf", published("/~author/problems.pdf"), "Problem set");
    await shows('[role="alert"]', "Retrieve metadata for ");
    await shot("zotero-unidentified");

    zotero.stop(true);
    await page.waitForSelector('[role="status"][aria-label="Zotero is not running: start Zotero"]');
    await shot("zotero-not-running");
  } finally {
    await own.close();
    zotero.stop(true);
    await app.stop();
  }
});
