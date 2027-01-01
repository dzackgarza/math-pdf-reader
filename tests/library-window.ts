import { afterAll, afterEach, beforeAll, beforeEach, setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  AnnotationPlugin,
  DocumentManagerPlugin,
  EmbedPdfContainer,
  ScrollPlugin,
  ViewportPlugin,
  ZoomPlugin,
} from "@embedpdf/react-pdf-viewer";
import puppeteer, {
  type Browser,
  type BrowserContext,
  type HTTPRequest,
  type Page,
} from "puppeteer-core";
import { z } from "zod";
import { LibraryPayloadSchema } from "../src/contract/library";
import { closedPortUrl, EXTRACTIONS_MANIFEST, requireTestRuntime, serveBucket } from "./bucket";
import { SCREENSHOT_ROOT } from "./preload";
import { readOrganization } from "./store";

export const fixtures = join(import.meta.dir, "fixtures");

export const screenshots = join(SCREENSHOT_ROOT, "pdf-bucket-library-e2e");

export const viewport = { width: 1400, height: 900 };

export const fixture = (file: string) => new Uint8Array(readFileSync(join(fixtures, file)));

const readingCopy = new Uint8Array([
  ...fixture("ten-page-notes.pdf"),
  ...new TextEncoder().encode("% the reading copy\n"),
]);

export const CAPTURES = [
  ["lattices", fixture("lecture-notes.pdf"), "Lectures on integral lattices"],
  ["problems", fixture("problem-set.pdf"), "Problem set on quadratic forms"],
  ["notes", fixture("ten-page-notes.pdf"), "Ten lectures on lattice theory"],
  ["reading", readingCopy, "Ten lectures, the reading copy"],
  ["outlined", fixture("outlined-notes.pdf"), "Ten lectures with an outline"],
] as const;

function executable(name: string): string {
  const path = Bun.which(name);
  if (path === null) {
    throw new Error(`${name} is not on PATH; the library suite drives the real browser`);
  }
  return path;
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export const served = new Map<string, Uint8Array<ArrayBuffer>>();

const publishCaptures = () => {
  served.clear();
  for (const [key, bytes] of CAPTURES) {
    served.set(`/~author/${key}.pdf`, bytes);
  }
};

let publisher: ReturnType<typeof startPublisher>;
const startPublisher = () =>
  Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const bytes = served.get(new URL(request.url).pathname);
      return bytes === undefined
        ? new Response("not found", { status: 404 })
        : new Response(bytes, { headers: { "Content-Type": "application/pdf" } });
    },
  });

export const published = (path: string) => new URL(path, publisher.url).href;

export async function serveLibrary(root: string, indexExport: string) {
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: EXTRACTIONS_MANIFEST,
    indexExport,
  });
  return { root, origin: app.origin, indexExport, stop: app.stop };
}

async function captureLibrary() {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-captured-"));
  const indexExport = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-export-")),
    "index.json",
  );
  const bucket = await serveLibrary(root, indexExport);
  for (const [key, bytes, linkText] of CAPTURES) {
    const form = new FormData();
    form.set("pdf", new File([bytes], `${key}.pdf`));
    form.set("pdf_url", published(`/~author/${key}.pdf`));
    form.set("title_hint", linkText);
    const response = await fetch(`${bucket.origin}/capture-bytes`, {
      method: "POST",
      body: form,
    });
    if (!response.ok) {
      throw new Error(`capture of ${key} failed: ${response.status} ${await response.text()}`);
    }
  }
  await bucket.stop();
  for (const [key] of CAPTURES) {
    rmSync(join(root, key, ".enrichment-error"), { force: true });
  }
  rmSync(dirname(indexExport), { recursive: true, force: true });
  return root;
}

export async function startBucket() {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-"));
  cpSync(capturedLibrary, root, { recursive: true });
  const indexExport = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-export-")),
    "index.json",
  );
  return serveLibrary(root, indexExport);
}

export let bucket: Awaited<ReturnType<typeof startBucket>>;

export let context: BrowserContext;

export let page: Page;

export const shot = async (name: string) => {
  mkdirSync(screenshots, { recursive: true });
  await page.waitForFunction(() => [...document.images].every((image) => image.complete));
  await page.screenshot({ path: join(screenshots, `${name}.png`) });
};

export const organization = async () => readOrganization(bucket.root);

export const api = async (method: string, path: string, body: unknown) => {
  const response = await fetch(`${bucket.origin}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`${method} ${path} failed: ${response.status} ${await response.text()}`);
  }
  return response;
};

export const libraryPayload = async () =>
  LibraryPayloadSchema.parse(await (await fetch(`${bucket.origin}/api/library`)).json());

export const fileInto = async (name: string, keys: string[]) => {
  const created = z
    .object({ id: z.string() })
    .parse(await (await api("POST", "/api/collections", { name })).json());
  await api("POST", "/api/bulk/collections", {
    keys,
    add: [created.id],
    remove: [],
  });
  return created.id;
};

export const markViewed = async (key: string, pageNumber: number, pages: number) => {
  const item = (await libraryPayload()).items.find((candidate) => candidate.id === key);
  if (item === undefined) {
    throw new Error(`the library holds no ${key}`);
  }
  await api("PUT", `/api/items/${key}/reading`, {
    page: pageNumber,
    pages,
    zoom: "automatic",
    edition: item.provenance,
  });
};

export const row = (key: string) => `tr[data-item-id="${key}"]`;

export const rowKeys = () =>
  page.$$eval("tr[data-item-id]", (rows) => rows.map((tr) => tr.getAttribute("data-item-id")));

export const shows = (selector: string, text: string) =>
  page.waitForFunction(
    (css, wanted) =>
      [...document.querySelectorAll(css)].some((element) => element.textContent?.includes(wanted)),
    {},
    selector,
    text,
  );

export const byRole = async (role: string, label: string) => {
  const selector = `[role="${role}"], ${role}`;
  const text = (element: Element) => element.textContent?.trim();
  await page.waitForFunction(
    (css, wanted) =>
      [...document.querySelectorAll(css)].some((element) => element.textContent?.trim() === wanted),
    {},
    selector,
    label,
  );
  for (const element of await page.$$(selector)) {
    if ((await element.evaluate(text)) === label) {
      return element;
    }
  }
  throw new Error(`no ${role} ${label}`);
};

export const menuItem = (label: string) => byRole("menuitem", label);

export const openLibrary = async () => {
  await page.goto(`${bucket.origin}/`);
  await page.waitForSelector(row("lattices"));
};

export const openRoot = async () => {
  await page.goto(`${bucket.origin}/`);
  await page.waitForSelector("nav a");
};

export const tab = (key: string) => `[data-tab-key="${key}"]`;

export const pressInDialog = async (label: string) => {
  await page.waitForSelector('[role="alertdialog"]', { visible: true });
  for (const button of await page.$$('[role="alertdialog"] button')) {
    if ((await button.evaluate((element) => element.textContent)) === label) {
      await button.click();
      return;
    }
  }
  throw new Error(`the dialog has no button labelled ${label}`);
};

export const readerOf = (key: string) => `[data-reader-key="${key}"]`;

export const viewerOf = (key: string) => `${readerOf(key)} embedpdf-container`;

export const inViewer = (key: string, css: string) => `${viewerOf(key)} >>> ${css}`;

export const readerButton = (key: string, command: string) =>
  inViewer(key, `[data-epdf-i="bucket:${command}"] button`);

export const PAGE_BOX = 'div[style*="transform-origin"][style*="background-color"]';

export const openTabKeys = () =>
  page.$$eval("[data-tab-key]", (tabs) =>
    tabs.map((element) => element.getAttribute("data-tab-key")),
  );

export const readerKeys = async () =>
  (
    await page.evaluate(async () => {
      const viewer = document.querySelector<EmbedPdfContainer>("embedpdf-container");
      const documents = (await viewer?.registry)
        ?.getPlugin<DocumentManagerPlugin>("document-manager")
        ?.provides();
      if (documents === undefined) {
        throw new Error("the window's viewer has no document manager");
      }
      return documents.getDocumentOrder();
    })
  ).sort();

export const scrollOf = (key: string) =>
  page.evaluate(async (css) => {
    const viewer = document.querySelector<EmbedPdfContainer>(css);
    const viewport = (await viewer?.registry)?.getPlugin<ViewportPlugin>("viewport")?.provides();
    if (viewport === undefined) {
      throw new Error(`${css} has no viewport plugin`);
    }
    const metrics = viewport.getMetrics();
    return { top: metrics.scrollTop, left: metrics.scrollLeft };
  }, viewerOf(key));

export const scrollSettled = async (key: string) => {
  for (;;) {
    const before = await scrollOf(key);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const after = await scrollOf(key);
    if (after.top === before.top && after.left === before.left) {
      return after;
    }
  }
};

export const scrollBy = async (key: string, down: number) => {
  const from = await scrollSettled(key);
  await page.evaluate(
    async (css, to) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const viewport = (await viewer?.registry)?.getPlugin<ViewportPlugin>("viewport")?.provides();
      if (viewport === undefined) {
        throw new Error(`${css} has no viewport plugin`);
      }
      viewport.scrollTo({ ...to, behavior: "instant" });
    },
    viewerOf(key),
    { x: from.left, y: from.top + down },
  );
  await scrolledFrom(key, from.top);
  return scrollSettled(key);
};

export const scrolledFrom = (key: string, top: number) =>
  page.waitForFunction(
    async (css, from) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const viewport = (await viewer?.registry)?.getPlugin<ViewportPlugin>("viewport")?.provides();
      return viewport !== undefined && viewport.getMetrics().scrollTop !== from;
    },
    {},
    viewerOf(key),
    top,
  );

export const keysReach = async (key: string) => {
  const before = await zoomOf(key);
  await page.keyboard.down("Control");
  await page.keyboard.press("Equal");
  await page.keyboard.up("Control");
  await page.waitForFunction(
    async (css, unzoomed) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const zoom = (await viewer?.registry)?.getPlugin<ZoomPlugin>("zoom")?.provides();
      return zoom !== undefined && zoom.getState().zoomLevel !== unzoomed;
    },
    {},
    viewerOf(key),
    before,
  );
};

export const readerLoaded = async (key: string) => {
  console.info("reader test load", { key, stage: "document" });
  await page.waitForFunction(
    async (css, wanted) => {
      const registry = await document.querySelector<EmbedPdfContainer>(css)?.registry;
      const documents = registry?.getPlugin<DocumentManagerPlugin>("document-manager")?.provides();
      const scroll = registry?.getPlugin<ScrollPlugin>("scroll")?.provides();
      if (documents === undefined || scroll === undefined) {
        return false;
      }
      return (
        documents.getActiveDocumentId() === wanted &&
        scroll.forDocument(wanted).getMetrics().pageVisibilityMetrics.length > 0
      );
    },
    {},
    viewerOf(key),
    key,
  );
  console.info("reader test load", { key, stage: "image" });
  await page.waitForFunction(
    (css, box) => {
      const root = document.querySelector(css)?.shadowRoot;
      return (
        root !== null &&
        root !== undefined &&
        [...root.querySelectorAll(`${box} img`)].some(
          (image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
        )
      );
    },
    {},
    viewerOf(key),
    PAGE_BOX,
  );
  console.info("reader test load", { key, stage: "complete" });
};

export const pageInput = (key: string) => inViewer(key, 'input[inputmode="numeric"]');

export const showsPage = (key: string, pageNumber: number, readerPage = page) =>
  readerPage.waitForFunction(
    async (css, wanted) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const input = viewer?.shadowRoot?.querySelector('input[inputmode="numeric"]');
      const scroll = (await viewer?.registry)?.getPlugin<ScrollPlugin>("scroll")?.provides();
      return (
        input instanceof HTMLInputElement &&
        input.value === wanted &&
        scroll?.getMetrics().visiblePages.includes(Number(wanted)) === true
      );
    },
    {},
    viewerOf(key),
    String(pageNumber),
  );

export const goToPage = async (key: string, pageNumber: number) => {
  console.info("reader test page entry", {
    key,
    pageNumber,
    stage: "focus",
  });
  await page.click(pageInput(key), { count: 3 });
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  await page.keyboard.type(String(pageNumber));
  console.info("reader test page entry", {
    key,
    pageNumber,
    stage: "submit",
    value: await page.$eval(pageInput(key), (input) => (input as HTMLInputElement).value),
  });
  await page.keyboard.press("Enter");
  console.info("reader test page entry", {
    key,
    pageNumber,
    stage: "submitted",
    state: await page.evaluate(async (css) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const scroll = (await viewer?.registry)?.getPlugin<ScrollPlugin>("scroll")?.provides();
      const viewport = (await viewer?.registry)?.getPlugin<ViewportPlugin>("viewport")?.provides();
      if (scroll === undefined || viewport === undefined) {
        throw new Error(`${css} has no scroll or viewport plugin`);
      }
      return {
        page: scroll.getCurrentPage(),
        change: scroll.getPageChangeState(),
        visible: scroll.getMetrics().visiblePages,
        viewport: viewport.getMetrics(),
      };
    }, viewerOf(key)),
  });
  await showsPage(key, pageNumber);
  console.info("reader test page entry", {
    key,
    pageNumber,
    stage: "shown",
  });
  await scrollSettled(key);
  console.info("reader test page entry", {
    key,
    pageNumber,
    stage: "settled",
  });
};

export const firstPageCorner = async (key: string) => {
  await page.evaluate(async (css) => {
    const viewer = document.querySelector<EmbedPdfContainer>(css);
    const scroll = (await viewer?.registry)?.getPlugin<ScrollPlugin>("scroll")?.provides();
    if (scroll === undefined) {
      throw new Error(`${css} has no scroll plugin`);
    }
    scroll.scrollToPage({ pageNumber: 1, behavior: "instant" });
  }, viewerOf(key));
  const corner = async () =>
    z.object({ x: z.number(), y: z.number(), width: z.number() }).parse(
      await (
        await page.waitForFunction(
          (css, box) => {
            const root = document.querySelector(css)?.shadowRoot;
            if (root === null || root === undefined) {
              return false;
            }
            const tops = [...root.querySelectorAll(box)]
              .map((element) => element.getBoundingClientRect())
              .sort((one, other) => one.y - other.y);
            const first = tops[0];
            return (
              first !== undefined && first.y >= 0 && { x: first.x, y: first.y, width: first.width }
            );
          },
          {},
          viewerOf(key),
          PAGE_BOX,
        )
      ).jsonValue(),
    );
  for (let before = await corner(); ; ) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const after = await corner();
    if (after.x === before.x && after.y === before.y && after.width === before.width) {
      return after;
    }
    before = after;
  }
};

export const writeNote = async (key: string, note: string, down = 160) => {
  await page.click(inViewer(key, '[data-epdf-i="annotate-mode"] button'));
  const inHand = await page.evaluate(async (css) => {
    const viewer = document.querySelector<EmbedPdfContainer>(css);
    const annotations = (await viewer?.registry)
      ?.getPlugin<AnnotationPlugin>("annotation")
      ?.provides();
    if (annotations === undefined) {
      throw new Error(`${css} has no annotation plugin`);
    }
    const tool = annotations.getActiveTool();
    return tool === null ? null : tool.id;
  }, viewerOf(key));
  if (inHand !== "freeText") {
    await page.click(inViewer(key, '[data-epdf-i="add-text"] button'));
  }
  const corner = await firstPageCorner(key);
  console.info("reader test note", {
    key,
    stage: "corner",
    corner,
    existingEditor: (await page.$(inViewer(key, '[contenteditable="true"]'))) !== null,
  });
  if ((await page.$(inViewer(key, '[contenteditable="true"]'))) !== null) {
    await page.mouse.click(corner.x + 120, corner.y + down);
    await page.waitForSelector(inViewer(key, '[contenteditable="true"]'), {
      hidden: true,
    });
    console.info("reader test note", { key, stage: "old-editor-closed" });
  }
  await page.mouse.click(corner.x + 120, corner.y + down);
  await page.waitForSelector(inViewer(key, '[contenteditable="true"]'));
  console.info("reader test note", { key, stage: "editor-open" });
  await page.keyboard.type(note);
  console.info("reader test note", { key, stage: "text-entered" });
  await page.keyboard.press("Escape");
  console.info("reader test note", { key, stage: "complete" });
};

export const notesOnFirstPage = async (key: string) => {
  await readerLoaded(key);
  return z.array(z.string()).parse(
    await page.evaluate(async (css) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const annotations = (await viewer?.registry)
        ?.getPlugin<AnnotationPlugin>("annotation")
        ?.provides();
      if (annotations === undefined) {
        throw new Error(`${css} has no annotation plugin`);
      }
      return (await annotations.getPageAnnotations({ pageIndex: 0 }).toPromise()).flatMap(
        (annotation) => (annotation.contents === undefined ? [] : [annotation.contents]),
      );
    }, viewerOf(key)),
  );
};

export const zoomOf = async (key: string) =>
  z.union([z.number(), z.enum(["automatic", "fit-page", "fit-width"])]).parse(
    await page.evaluate(async (css) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const zoom = (await viewer?.registry)?.getPlugin<ZoomPlugin>("zoom")?.provides();
      if (zoom === undefined) {
        throw new Error(`${css} has no zoom plugin`);
      }
      return zoom.getState().zoomLevel;
    }, viewerOf(key)),
  );

export const zoomTo = async (key: string, level: number) => {
  await page.evaluate(
    async (css, wanted) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const zoom = (await viewer?.registry)?.getPlugin<ZoomPlugin>("zoom")?.provides();
      if (zoom === undefined) {
        throw new Error(`${css} has no zoom plugin`);
      }
      zoom.requestZoom(wanted);
    },
    viewerOf(key),
    level,
  );
  await page.waitForFunction(
    async (css, wanted) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const zoom = (await viewer?.registry)?.getPlugin<ZoomPlugin>("zoom")?.provides();
      return zoom?.getState().currentZoomLevel === wanted;
    },
    {},
    viewerOf(key),
    level,
  );
  await scrollSettled(key);
};

export const shownReader = async (key: string) => {
  await page.waitForSelector(`${tab(key)}[data-state="active"]`);
  await page.waitForSelector(readerOf(key), { visible: true });
  await readerLoaded(key);
};

let capturedLibrary: string;

let browser: Browser;

export const holdPdf = async (key: string) => {
  const held: HTTPRequest[] = [];
  const hold = (request: HTTPRequest) => {
    if (request.url().endsWith(`/pdf/${key}.pdf`)) {
      held.push(request);
      return;
    }
    void request.continue();
  };
  await page.setRequestInterception(true);
  page.on("request", hold);
  return {
    asked: async (ordinal: number) => {
      for (;;) {
        const request = held[ordinal];
        if (request !== undefined) {
          return request;
        }
        await Bun.sleep(20);
      }
    },
    end: async () => {
      page.off("request", hold);
      await page.setRequestInterception(false);
    },
  };
};

export const tabMenu = async (key: string, label: string) => {
  await page.click(tab(key), { button: "right" });
  await (await menuItem(label)).click();
};

export const fallsAsleep = (key: string) => page.waitForSelector(`${tab(key)}[data-asleep="true"]`);

export const documentOrder = () =>
  page.evaluate(async () => {
    const viewer = document.querySelector<EmbedPdfContainer>("embedpdf-container");
    const documents = (await viewer?.registry)
      ?.getPlugin<DocumentManagerPlugin>("document-manager")
      ?.provides();
    if (documents === undefined) {
      throw new Error("the window's viewer has no document manager");
    }
    return documents.getDocumentOrder();
  });

export const documentsOpen = (keys: string[]) =>
  page.waitForFunction(
    async (wanted) => {
      const viewer = document.querySelector<EmbedPdfContainer>("embedpdf-container");
      const documents = (await viewer?.registry)
        ?.getPlugin<DocumentManagerPlugin>("document-manager")
        ?.provides();
      return JSON.stringify(documents?.getDocumentOrder()) === wanted;
    },
    {},
    JSON.stringify(keys),
  );

export const openRows = async (keys: string[]) => {
  for (const key of keys) {
    await (await byRole("tab", "Library")).click();
    await page.click(row(key), { count: 2 });
    await shownReader(key);
  }
};

export const leaveReader = async (key: string) => {
  await page.click(readerButton(key, "library"));
  await page.waitForSelector("nav a");
};

export async function serveAgain(root: string, indexExport: string) {
  bucket = await serveLibrary(root, indexExport);
}

export async function openNewPage() {
  page = await context.newPage();
}

export function libraryWindow() {
  setDefaultTimeout(30_000);

  beforeAll(async () => {
    requireTestRuntime("web");
    publisher = startPublisher();
    capturedLibrary = await captureLibrary();
    browser = await puppeteer.launch({
      browser: "chrome",
      executablePath: executable("chromium"),
      headless: true,
      defaultViewport: viewport,
    });
  });

  beforeEach(async () => {
    publishCaptures();
    bucket = await startBucket();
    context = await browser.createBrowserContext();
    await context.overridePermissions(bucket.origin, [
      "clipboard-read",
      "clipboard-sanitized-write",
    ]);
    page = await context.newPage();
    page.on("console", (message) => {
      void Promise.all(message.args().map((argument) => argument.jsonValue().catch(String))).then(
        (values) => console.info("browser console", message.type(), JSON.stringify(values)),
      );
    });
  });

  afterEach(async () => {
    await context.close();
    await bucket.stop();
    rmSync(bucket.root, { recursive: true, force: true });
    rmSync(dirname(bucket.indexExport), { recursive: true, force: true });
  });

  afterAll(async () => {
    await browser.close();
    rmSync(capturedLibrary, { recursive: true, force: true });
    publisher.stop(true);
  });
}
