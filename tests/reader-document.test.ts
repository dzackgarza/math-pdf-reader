import { expect, test } from "bun:test";
import { PdfAnnotationSubtype } from "@embedpdf/models";
import type {
  AnnotationPlugin,
  EmbedPdfContainer,
  SearchPlugin,
  SelectionPlugin,
} from "@embedpdf/react-pdf-viewer";
import type { ConsoleMessage, HTTPRequest } from "puppeteer-core";
import { z } from "zod";
import { CaptureResponseSchema } from "../src/contract/capture";
import {
  bucket,
  byRole,
  firstPageCorner,
  fixture,
  inViewer,
  leaveReader,
  libraryPayload,
  libraryWindow,
  organization,
  page,
  published,
  readerButton,
  readerLoaded,
  readerOf,
  row,
  rowKeys,
  scrollBy,
  scrollOf,
  scrollSettled,
  shot,
  showsPage,
  viewerOf,
} from "./library-window";

libraryWindow();

const ACTIVE = ".bg-interactive-selected";

test("a PDF with no outline and no text shows an empty outline and finds nothing, without an error", async () => {
  const form = new FormData();
  form.set("pdf", new File([fixture("image-only.pdf")], "image-only.pdf"));
  form.set("pdf_url", published("/~author/image-only.pdf"));
  form.set("title_hint", "A scanned page without text");
  const captured = await fetch(`${bucket.origin}/capture-bytes`, {
    method: "POST",
    body: form,
  });
  expect(captured.status).toBe(200);
  const key = CaptureResponseSchema.parse(await captured.json()).key;
  const errors: string[] = [];
  const onConsole = (message: ConsoleMessage) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  };
  page.on("console", onConsole);
  try {
    await page.goto(`${bucket.origin}/read/${key}`);
    await readerLoaded(key);
    await page.click(inViewer(key, '[data-epdf-i="sidebar-button"] button'));
    await page.waitForSelector(inViewer(key, '[role="tab"]'));
    const [, outlineTab] = await page.$$(inViewer(key, '[role="tab"]'));
    await outlineTab?.click();
    const outlineEmpty = await page
      .waitForFunction(
        (css) =>
          document.querySelector(css)?.shadowRoot?.textContent?.includes("No outline available") ===
          true,
        { timeout: 5000 },
        viewerOf(key),
      )
      .then(() => true)
      .catch(() => false);
    expect(outlineEmpty).toBe(true);

    await page.keyboard.down("Control");
    await page.keyboard.press("f");
    await page.keyboard.up("Control");
    await page.waitForFunction(
      (css) =>
        document
          .querySelector(css)
          ?.shadowRoot?.activeElement?.matches(
            '[data-sidebar-id="search-panel"] input[type="text"]',
          ) === true,
      {},
      viewerOf(key),
    );
    await page.keyboard.type("lattice");
    const searched = await page
      .waitForFunction(
        async (css) => {
          const registry = await document.querySelector<EmbedPdfContainer>(css)?.registry;
          const state = registry?.getPlugin<SearchPlugin>("search")?.provides().getState();
          return (
            state !== undefined &&
            state.query === "lattice" &&
            !state.loading && { total: state.total }
          );
        },
        { timeout: 5000 },
        viewerOf(key),
      )
      .then(async (handle) => await handle.jsonValue())
      .catch(() =>
        page.evaluate(async (css) => {
          const viewer = document.querySelector<EmbedPdfContainer>(css);
          const { query, loading, total } =
            (await viewer?.registry)?.getPlugin<SearchPlugin>("search")?.provides().getState() ??
            {};
          return { query, loading, total };
        }, viewerOf(key)),
      );
    expect(searched).toEqual({ total: 0 });
    await shot("reader-no-outline-no-text");
    expect({
      status: await page.$eval(
        `${readerOf(key)} [role="status"]`,
        (element) => element.textContent,
      ),
      alert: await page.$(`${readerOf(key)} [role="alert"]`),
      errors,
    }).toEqual({ status: "", alert: null, errors: [] });
  } finally {
    page.off("console", onConsole);
    await fetch(`${bucket.origin}/api/items/${key}`, { method: "DELETE" });
  }
});

test("a link in the PDF to another page is a jump that back returns from, to the place it left", async () => {
  const form = new FormData();
  form.set("pdf", new File([fixture("linked-notes.pdf")], "linked-notes.pdf"));
  form.set("pdf_url", published("/~author/linked-notes.pdf"));
  form.set("title_hint", "Notes with a link");
  const captured = await fetch(`${bucket.origin}/capture-bytes`, {
    method: "POST",
    body: form,
  });
  expect(captured.status).toBe(200);
  const key = CaptureResponseSchema.parse(await captured.json()).key;

  await page.goto(`${bucket.origin}/read/${key}`);
  await readerLoaded(key);
  const corner = await firstPageCorner(key);
  const top = (await scrollOf(key)).top;
  const left = await scrollBy(key, 40);
  const scale = corner.width / 612;
  await page.mouse.click(corner.x + 249 * scale, corner.y - (left.top - top) + 165 * scale);
  await showsPage(key, 3);
  console.info("reader test jump", { stage: "arrived", left, at: await scrollSettled(key) });
  await page.click(readerButton(key, "back"));
  console.info("reader test jump", { stage: "sent back", at: await scrollSettled(key) });
  await shot("reader-link-back");
  await showsPage(key, 1);
  await scrollSettled(key);
  expect((await scrollOf(key)).top).toBeCloseTo(left.top, 0);

  const deleted = await fetch(`${bucket.origin}/api/items/${key}`, {
    method: "DELETE",
  });
  expect(deleted.ok).toBe(true);
});

test("the reader draws a font the PDF does not embed with a fallback font the bucket serves", async () => {
  const form = new FormData();
  form.set("pdf", new File([fixture("japanese-text.pdf")], "japanese.pdf"));
  form.set("pdf_url", published("/~author/japanese.pdf"));
  form.set("title_hint", "Lattice notes in Japanese");
  const response = await fetch(`${bucket.origin}/capture-bytes`, {
    method: "POST",
    body: form,
  });
  expect(response.status).toBe(200);
  const { key } = CaptureResponseSchema.parse(await response.json());
  const requested: string[] = [];
  const record = (request: HTTPRequest) => requested.push(request.url());
  page.on("request", record);
  try {
    const font = page.waitForRequest((request) => /\.(ttf|otf)$/.test(request.url()));
    await page.goto(`${bucket.origin}/read/${key}`);
    await readerLoaded(key);
    await font;
    const fonts = requested.filter((url) => /\.(ttf|otf)$/.test(url));
    expect(fonts.length).toBeGreaterThan(0);
    for (const url of fonts) {
      expect(url).toStartWith(`${bucket.origin}/fonts/jp/`);
      expect((await fetch(url)).status).toBe(200);
    }
  } finally {
    page.off("request", record);
    await fetch(`${bucket.origin}/api/items/${key}`, { method: "DELETE" });
  }
});

test("the reader link button copies the captured PDF URL", async () => {
  await page.goto(`${bucket.origin}/read/lattices`);
  await readerLoaded("lattices");
  await page.evaluate(() => navigator.clipboard.writeText("probe"));

  await page.click(readerButton("lattices", "copy-link"));
  await page.waitForSelector(`${readerOf("lattices")} [role="status"]::-p-text(PDF link copied)`);

  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    published("/~author/lattices.pdf"),
  );
});

test("a PDF that asks for its outline opens with the outline closed, unless the setting opens it", async () => {
  const outlineShown = (css: string) => {
    const viewer = document.querySelector(css);
    if (viewer === null || viewer.shadowRoot === null) {
      return false;
    }
    return [...viewer.shadowRoot.querySelectorAll("span")].some(
      (entry) => entry.textContent === "Gram matrices" && entry.checkVisibility(),
    );
  };
  const openOutlined = async () => {
    await page.goto(`${bucket.origin}/read/outlined`);
    await readerLoaded("outlined");
  };
  await openOutlined();
  expect(await page.evaluate(outlineShown, viewerOf("outlined"))).toBe(false);
  await shot("reader-outline-closed");

  const toggle = 'button[role="switch"][aria-label="Open the outline when a PDF opens"]';
  const openSettings = async () => {
    await page.goto(`${bucket.origin}/#/settings`);
    await page.waitForSelector(toggle);
  };
  await openSettings();
  await page.click(toggle);
  await page.waitForSelector(`${toggle}[aria-checked="true"]`);
  await openOutlined();
  await page.waitForFunction(outlineShown, {}, viewerOf("outlined"));
  await shot("reader-outline-open");

  await openSettings();
  await page.click(toggle);
  await page.waitForSelector(`${toggle}[aria-checked="false"]`);
});

test("the theme follows a dark system setting until Settings chooses Light, in the library and the reader", async () => {
  const LIBRARY = { light: "rgb(247, 248, 250)", dark: "rgb(15, 20, 27)" };
  const themeSelect = 'select[aria-label="Theme"]';
  const libraryBackground = async () => {
    await page.goto(`${bucket.origin}/#/settings`);
    await page.waitForSelector(themeSelect);
    return page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  };
  const viewerScheme = async () => {
    await page.goto(`${bucket.origin}/read/lattices`);
    await readerLoaded("lattices");
    return page.evaluate((css) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      if (viewer === null) {
        throw new Error(`no ${css}`);
      }
      return viewer.activeColorScheme;
    }, viewerOf("lattices"));
  };
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);

  expect(await libraryBackground()).toBe(LIBRARY.dark);
  expect(await viewerScheme()).toBe("dark");
  await shot("reader-dark");

  await libraryBackground();
  await page.select(themeSelect, "light");
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
    LIBRARY.light,
  );
  expect(await viewerScheme()).toBe("light");
  expect(await libraryBackground()).toBe(LIBRARY.light);

  await page.select(themeSelect, "system");
  await page.waitForFunction(() => document.documentElement.dataset.theme === "system");
  await page.emulateMediaFeatures();
});

test("night mode in the reader draws the PDF's pages light on dark, and turns off again", async () => {
  const pixelAt = async (point: { x: number; y: number }) => {
    const png = await page.screenshot({
      clip: { x: point.x, y: point.y, width: 1, height: 1 },
      encoding: "base64",
    });
    return z.array(z.int()).parse(
      await page.evaluate(async (data) => {
        const image = await createImageBitmap(
          await (await fetch(`data:image/png;base64,${data}`)).blob(),
        );
        const context = new OffscreenCanvas(1, 1).getContext("2d");
        if (context === null) {
          throw new Error("no 2d canvas");
        }
        context.drawImage(image, 0, 0);
        return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      }, png),
    );
  };
  const margin = async () => {
    await readerLoaded("lattices");
    const corner = await firstPageCorner("lattices");
    return { x: corner.x + 4, y: corner.y + 4 };
  };
  const nightMode = readerButton("lattices", "night-mode");
  const toggleNightMode = async (pressed: boolean) => {
    await page.click(nightMode);
    await page.waitForSelector(pressed ? `${nightMode}${ACTIVE}` : `${nightMode}:not(${ACTIVE})`);
  };
  await page.goto(`${bucket.origin}/read/lattices`);
  expect(await pixelAt(await margin())).toEqual([255, 255, 255]);

  await toggleNightMode(true);
  expect(await pixelAt(await margin())).toEqual([0, 0, 0]);
  expect((await organization()).preferences.readerNightMode).toBe(true);
  await shot("reader-night-mode");
  await page.reload();
  expect(await pixelAt(await margin())).toEqual([0, 0, 0]);

  await toggleNightMode(false);
  expect(await pixelAt(await margin())).toEqual([255, 255, 255]);
  expect((await organization()).preferences.readerNightMode).toBe(false);
});

test("a right-click on selected text keeps the selection, and the highlight in its menu highlights it", async () => {
  await page.goto(`${bucket.origin}/read/problems`);
  await readerLoaded("problems");
  const corner = await firstPageCorner("problems");
  const at = (x: number, y: number) => ({
    x: corner.x + (x * corner.width) / 595,
    y: corner.y + (y * corner.width) / 595,
  });
  const start = at(150, 241);
  const end = at(320, 241);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 10 });
  await page.mouse.up();
  const selected = async () =>
    page.evaluate(async (css) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const selection = (await viewer?.registry)
        ?.getPlugin<SelectionPlugin>("selection")
        ?.provides();
      if (selection === undefined) {
        throw new Error(`${css} has no selection plugin`);
      }
      return selection.getFormattedSelection().length;
    }, viewerOf("problems"));
  expect(await selected()).toBeGreaterThan(0);

  const inside = at(230, 241);
  await page.mouse.click(inside.x, inside.y, { button: "right" });
  expect(await selected()).toBeGreaterThan(0);
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/items/problems/pdf") && response.request().method() === "PUT",
  );
  await page.click(inViewer("problems", '[data-epdf-i="add-highlight"] button'));
  expect((await saved).status()).toBe(200);
  const highlights = () =>
    page.evaluate(
      async (css, highlight) => {
        const viewer = document.querySelector<EmbedPdfContainer>(css);
        const annotations = (await viewer?.registry)
          ?.getPlugin<AnnotationPlugin>("annotation")
          ?.provides();
        if (annotations === undefined) {
          throw new Error(`${css} has no annotation plugin`);
        }
        return (await annotations.getPageAnnotations({ pageIndex: 0 }).toPromise()).filter(
          (annotation) => annotation.type === highlight,
        ).length;
      },
      viewerOf("problems"),
      PdfAnnotationSubtype.HIGHLIGHT,
    );
  expect(await highlights()).toBe(1);
  await leaveReader("problems");
  await page.goto(`${bucket.origin}/read/problems`);
  await readerLoaded("problems");
  expect(await highlights()).toBe(1);
  await page.evaluate(
    async (css, subtype) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const annotations = (await viewer?.registry)
        ?.getPlugin<AnnotationPlugin>("annotation")
        ?.provides();
      if (!annotations) {
        throw new Error("Reader has no annotation plugin");
      }
      const highlight = (await annotations.getPageAnnotations({ pageIndex: 0 }).toPromise()).find(
        (entry) => entry.type === subtype,
      );
      if (!highlight) {
        throw new Error("Saved highlight missing");
      }
      annotations.deleteAnnotation(0, highlight.id);
    },
    viewerOf("problems"),
    PdfAnnotationSubtype.HIGHLIGHT,
  );
  await leaveReader("problems");
  await page.goto(`${bucket.origin}/read/problems`);
  await readerLoaded("problems");
  expect(await highlights()).toBe(0);
});

test("the reader page shows no provenance or mirrors, and the viewer fills its width", async () => {
  await page.goto(`${bucket.origin}/read/lattices`);
  await readerLoaded("lattices");
  const item = (await libraryPayload()).items.find((candidate) => candidate.id === "lattices");
  if (item === undefined) {
    throw new Error("the library holds no lattices");
  }
  const shown = await page.evaluate(() => document.body.innerText);
  const widths = await page.evaluate(
    (reader, viewer) => ({
      window: document.documentElement.clientWidth,
      reader: document.querySelector(reader)?.getBoundingClientRect().width ?? 0,
      viewer: document.querySelector(viewer)?.getBoundingClientRect().width ?? 0,
    }),
    readerOf("lattices"),
    viewerOf("lattices"),
  );
  expect({
    pdfUrl: shown.includes(item.provenance.pdf_url),
    sha256: shown.includes(item.provenance.original_sha256),
    mirrors: /mirror|provenance|SHA-?256/i.test(shown),
    widths,
  }).toEqual({
    pdfUrl: false,
    sha256: false,
    mirrors: false,
    widths: { window: widths.window, reader: widths.window, viewer: widths.window },
  });
});

test("a PDF the viewer cannot open says so over the viewer, and its library row stays", async () => {
  const stored = await fetch(`${bucket.origin}/pdf/problems.pdf`);
  const headers = Object.fromEntries(
    ["ETag", "X-Pdf-Edition", "Content-Type"].map((name) => [name, stored.headers.get(name) ?? ""]),
  );
  const broken = (request: HTTPRequest) => {
    if (request.url().endsWith("/pdf/problems.pdf")) {
      void request.respond({ status: 200, headers, body: "%PDF-1.7 this is not a PDF" });
      return;
    }
    void request.continue();
  };
  await page.setRequestInterception(true);
  page.on("request", broken);
  try {
    await page.goto(`${bucket.origin}/#/unfiled`);
    await page.waitForSelector(row("problems"));
    await page.click(row("problems"), { count: 2 });
    const alert = `${readerOf("problems")} [role="alert"]`;
    await page
      .waitForFunction((css) => document.querySelector(css) !== null, { timeout: 10_000 }, alert)
      .catch(() => undefined);
    expect(await page.$eval(alert, (element) => element.textContent)).toStartWith(
      "The PDF could not be opened",
    );
    await shot("reader-unreadable");
    await (await byRole("tab", "Library")).click();
    await page.waitForSelector(row("problems"), { visible: true });
    expect(await rowKeys()).toContain("problems");
  } finally {
    page.off("request", broken);
    await page.setRequestInterception(false);
  }
}, 60_000);

test("in the reader Ctrl+F puts the cursor in the search field, and Enter and Shift+Enter step through the matches", async () => {
  await page.goto(`${bucket.origin}/read/reading`);
  await readerLoaded("reading");
  const field = inViewer("reading", '[data-sidebar-id="search-panel"] input[type="text"]');
  await page.keyboard.down("Control");
  await page.keyboard.press("f");
  await page.keyboard.up("Control");
  await page.waitForFunction(
    (css) => {
      const root = document.querySelector(css)?.shadowRoot;
      return root?.activeElement?.matches('[data-sidebar-id="search-panel"] input') === true;
    },
    {},
    viewerOf("reading"),
  );
  console.info("reader search test", { stage: "query" });
  await page.keyboard.type("unimodular");
  await showsPage("reading", 6);
  console.info("reader search test", { stage: "first-match", page: 6 });
  await page.keyboard.press("Enter");
  await showsPage("reading", 10);
  console.info("reader search test", { stage: "next-match", page: 10 });
  await page.keyboard.press("Enter");
  await showsPage("reading", 6);
  console.info("reader search test", { stage: "wrapped-match", page: 6 });
  await page.keyboard.down("Shift");
  await page.keyboard.press("Enter");
  await page.keyboard.up("Shift");
  await showsPage("reading", 10);
  console.info("reader search test", { stage: "previous-match", page: 10 });
  expect(await page.$eval(field, (input) => (input as HTMLInputElement).value)).toBe("unimodular");
});
