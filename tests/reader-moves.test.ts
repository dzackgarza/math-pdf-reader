import { expect, test } from "bun:test";
import type {
  DocumentManagerPlugin,
  EmbedPdfContainer,
  ScrollPlugin,
  ViewportPlugin,
  ZoomPlugin,
} from "@embedpdf/react-pdf-viewer";
import { z } from "zod";
import {
  bucket,
  goToPage,
  inViewer,
  libraryWindow,
  page,
  pageInput,
  readerButton,
  readerLoaded,
  row,
  scrollBy,
  scrolledFrom,
  scrollOf,
  scrollSettled,
  shot,
  showsPage,
  viewerOf,
  viewport,
} from "./library-window";

libraryWindow();

const DISABLED = ".cursor-not-allowed";

test("a Next Page press survives the zoom refit that a viewport resize brings before the press's scroll is drawn", async () => {
  await page.goto(`${bucket.origin}/read/reading#page=1`);
  await readerLoaded("reading");
  await scrollSettled("reading");
  await page.evaluate(
    async (css, next) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const zoom = (await viewer?.registry)?.getPlugin<ZoomPlugin>("zoom")?.provides();
      const button = viewer?.shadowRoot?.querySelector(next);
      if (zoom === undefined || !(button instanceof HTMLButtonElement)) {
        throw new Error(`${css} has no zoom plugin or Next Page button`);
      }
      button.click();
      zoom.requestZoom(zoom.getState().zoomLevel);
    },
    viewerOf("reading"),
    "[data-epdf-i='bucket-page-controls'] button[aria-label='Next Page']",
  );
  await scrollSettled("reading");
  const shown = await page.evaluate(async (css) => {
    const viewer = document.querySelector<EmbedPdfContainer>(css);
    const scroll = (await viewer?.registry)?.getPlugin<ScrollPlugin>("scroll")?.provides();
    if (scroll === undefined) {
      throw new Error(`${css} has no scroll plugin`);
    }
    return {
      page: scroll.getCurrentPage(),
      top: scroll.getMetrics().visiblePages[0],
    };
  }, viewerOf("reading"));
  expect(shown).toEqual({ page: 2, top: 2 });
});

test("wheel reading keeps its position as pages render", async () => {
  await page.goto(`${bucket.origin}/read/reading#page=1`);
  await readerLoaded("reading");
  await scrollSettled("reading");
  const idleMoves = await page.evaluate(async () => {
    const viewer = document.querySelector<EmbedPdfContainer>("embedpdf-container");
    const registry = await viewer?.registry;
    const viewport = registry?.getPlugin<ViewportPlugin>("viewport");
    const documents = registry?.getPlugin<DocumentManagerPlugin>("document-manager")?.provides();
    const key = documents?.getActiveDocumentId();
    if (viewport === null || viewport === undefined || key === null || key === undefined) {
      throw new Error("the reader has no active viewport");
    }
    viewport.provides().forDocument(key).scrollTo({ x: 0, y: 400, behavior: "instant" });
    const destinations: { x: number; y: number }[] = [];
    const stop = viewport.onScrollRequest(key, ({ x, y }) => destinations.push({ x, y }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    stop();
    return destinations;
  });
  expect(idleMoves).toEqual([]);
  await page.mouse.move(900, 600);
  for (const delta of [...Array<number>(24).fill(240), ...Array<number>(24).fill(-240)]) {
    const before = await scrollOf("reading");
    await page.mouse.wheel({ deltaY: delta });
    await scrolledFrom("reading", before.top);
    const after = await scrollSettled("reading");
    expect(Math.abs(after.top - before.top - delta)).toBeLessThanOrEqual(1);
  }
});

test("reader back and forward walk the positions visited in the PDF and stay in it; on its own, the reader's Library returns to the view the library last showed", async () => {
  await page.goto(`${bucket.origin}/#/unfiled`);
  await page.waitForSelector(row("reading"));
  await page.goto(`${bucket.origin}/read/reading#page=1`);
  await readerLoaded("reading");
  const unscrolled = (await scrollOf("reading")).top;
  await page.keyboard.press("PageDown");
  await scrolledFrom("reading", unscrolled);
  expect((await scrollOf("reading")).top).toBeGreaterThan(unscrolled + 100);
  await page.keyboard.press("Home");
  await page.waitForFunction(
    async (css) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const viewport = (await viewer?.registry)?.getPlugin<ViewportPlugin>("viewport")?.provides();
      return viewport?.getMetrics().scrollTop === 0;
    },
    {},
    viewerOf("reading"),
  );
  await goToPage("reading", 7);
  await page.waitForFunction(() => location.hash === "#page=7");
  const within7 = await scrollBy("reading", 120);
  await goToPage("reading", 3);
  await page.waitForFunction(() => location.hash === "#page=3");
  await shot("reader");

  const back = readerButton("reading", "back");
  const forward = readerButton("reading", "forward");
  await page.click(back);
  await showsPage("reading", 7);
  expect((await scrollOf("reading")).top).toBeCloseTo(within7.top, 0);
  await page.click(back);
  await showsPage("reading", 1);
  await page.waitForSelector(`${back}${DISABLED}`);
  await page.keyboard.down("Alt");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.up("Alt");
  expect(new URL(page.url()).pathname).toBe("/read/reading");
  await showsPage("reading", 1);
  await page.keyboard.down("Alt");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Alt");
  await showsPage("reading", 7);
  await page.click(back);
  await showsPage("reading", 1);
  await page.click(forward);
  await showsPage("reading", 7);
  await page.waitForFunction(() => location.hash === "#page=7");
  const address = page.url();

  await page.click(readerButton("reading", "library"));
  await page.waitForSelector(row("reading"));
  expect(new URL(page.url()).hash).toBe("#/unfiled");

  await page.goto(address);
  await readerLoaded("reading");
  await showsPage("reading", 7);
  await page.setViewport({ width: 700, height: 900 });
  await shot("reader-narrow");
  await page.setViewport(viewport);
});

test("back returns to the place inside the page an outline entry or a search match left, and rapid back and forward end where they were sent", async () => {
  await page.goto(`${bucket.origin}/read/outlined`);
  await readerLoaded("outlined");
  const back = readerButton("outlined", "back");
  const forward = readerButton("outlined", "forward");

  await page.click(inViewer("outlined", '[data-epdf-i="sidebar-button"] button'));
  await page.waitForSelector(inViewer("outlined", '[role="tab"]'));
  const [, outlineTab] = await page.$$(inViewer("outlined", '[role="tab"]'));
  await outlineTab?.click();
  const scaleOf = () =>
    page.evaluate(async (css) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      return (await viewer?.registry)?.getPlugin<ZoomPlugin>("zoom")?.provides().getState()
        .currentZoomLevel;
    }, viewerOf("outlined"));
  for (let before = await scaleOf(); ; ) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const after = await scaleOf();
    if (after === before) {
      break;
    }
    before = after;
  }
  await goToPage("outlined", 2);
  const within2 = await scrollBy("outlined", 120);
  const entry = await page.waitForFunction(
    (css) => {
      const root = document.querySelector(css)?.shadowRoot;
      if (root === null || root === undefined) {
        return false;
      }
      const span = [...root.querySelectorAll("span")].find(
        (element) => element.textContent === "Dual lattices",
      );
      const box = span?.getBoundingClientRect();
      return (
        box !== undefined && {
          x: box.x + box.width / 2,
          y: box.y + box.height / 2,
        }
      );
    },
    {},
    viewerOf("outlined"),
  );
  const center = z.object({ x: z.number(), y: z.number() }).parse(await entry.jsonValue());
  await page.mouse.click(center.x, center.y);
  await showsPage("outlined", 3);
  await scrollSettled("outlined");
  await page.click(back);
  await showsPage("outlined", 2);
  await scrollSettled("outlined");
  expect((await scrollOf("outlined")).top).toBeCloseTo(within2.top, 0);

  await page.keyboard.down("Control");
  await page.keyboard.press("f");
  await page.keyboard.up("Control");
  await page.keyboard.type("unimodular");
  await showsPage("outlined", 6);
  await scrollSettled("outlined");
  await page.click(back);
  await showsPage("outlined", 2);
  await scrollSettled("outlined");
  expect((await scrollOf("outlined")).top).toBeCloseTo(within2.top, 0);

  await page.click(forward);
  await showsPage("outlined", 6);
  await scrollSettled("outlined");
  await page.click(back);
  await page.click(forward);
  await page.click(back);
  await showsPage("outlined", 2);
  await scrollSettled("outlined");
  expect((await scrollOf("outlined")).top).toBeCloseTo(within2.top, 0);
});

test("a scroll that follows a jump shows the number of the page it reaches", async () => {
  await page.goto(`${bucket.origin}/read/outlined`);
  await readerLoaded("outlined");
  await scrollSettled("outlined");
  await page.evaluate(async (css) => {
    const registry = await document.querySelector<EmbedPdfContainer>(css)?.registry;
    const scroll = registry?.getPlugin<ScrollPlugin>("scroll")?.provides();
    const viewport = registry?.getPlugin<ViewportPlugin>("viewport")?.provides();
    if (scroll === undefined || viewport === undefined) {
      throw new Error(`${css} has no scroll or viewport plugin`);
    }
    scroll.scrollToPage({ pageNumber: 3, behavior: "smooth" });
    while (!scroll.getMetrics().visiblePages.includes(3)) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    viewport.scrollTo({ x: 0, y: 0, behavior: "instant" });
    while (viewport.getMetrics().scrollTop !== 0) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }, viewerOf("outlined"));
  await scrollSettled("outlined");
  expect(
    await page.$eval(pageInput("outlined"), (input) => (input as HTMLInputElement).value),
  ).toBe("1");
});
