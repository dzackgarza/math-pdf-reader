import { expect, test } from "bun:test";
import type {
  DocumentManagerPlugin,
  EmbedPdfContainer,
  ZoomPlugin,
} from "@embedpdf/react-pdf-viewer";
import { CaptureResponseSchema } from "../src/contract/capture";
import {
  bucket,
  byRole,
  documentOrder,
  documentsOpen,
  fallsAsleep,
  fixture,
  goToPage,
  holdPdf,
  inViewer,
  keysReach,
  libraryWindow,
  menuItem,
  openLibrary,
  openRows,
  openTabKeys,
  page,
  published,
  readerKeys,
  row,
  scrollBy,
  scrollOf,
  shot,
  shownReader,
  showsPage,
  tab,
  tabMenu,
  viewerOf,
  zoomOf,
  zoomTo,
} from "./library-window";
import { WEEKLY } from "./weekly";

libraryWindow();

test("past five PDF tabs the one shown longest ago sleeps, its PDF closed in the viewer, and wakes at the same place and zoom when shown; Sleep Tab in a tab's menu puts that tab to sleep, showing the tab to its right in place of the one shown", async () => {
  const captureTab = async (source: string, ordinal: string) => {
    const form = new FormData();
    const bytes = new Uint8Array([
      ...fixture(source),
      ...new TextEncoder().encode(`% the ${ordinal} tab\n`),
    ]);
    form.set("pdf", new File([bytes], `${ordinal}-tab.pdf`));
    form.set("pdf_url", published(`/~author/${ordinal}-tab.pdf`));
    form.set("title_hint", `The ${ordinal} tab`);
    const response = await fetch(`${bucket.origin}/capture-bytes`, {
      method: "POST",
      body: form,
    });
    expect(response.status).toBe(200);
    return CaptureResponseSchema.parse(await response.json()).key;
  };
  const [first, ...later] = await Promise.all([
    captureTab("long-notes.pdf", "first"),
    ...["second", "third", "fourth", "fifth", "sixth"].map((ordinal) =>
      captureTab("problem-set.pdf", ordinal),
    ),
  ]);
  const [second, third] = later;
  const asleep = async (key: string) => {
    await page.waitForSelector(`${tab(key)}[data-asleep="true"]`);
    await page.waitForFunction(
      async (closed) => {
        const viewer = document.querySelector<EmbedPdfContainer>("embedpdf-container");
        const documents = (await viewer?.registry)
          ?.getPlugin<DocumentManagerPlugin>("document-manager")
          ?.provides();
        return documents?.getDocumentOrder().includes(closed) === false;
      },
      {},
      key,
    );
  };

  await openLibrary();
  await page.click(row(first), { count: 2 });
  await shownReader(first);
  await goToPage(first, 3);
  const unzoomed = await zoomOf(first);
  await page.click(inViewer(first, 'button[aria-label="Zoom In"]'));
  await page.waitForFunction(
    async (css, before) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const zoom = (await viewer?.registry)?.getPlugin<ZoomPlugin>("zoom")?.provides();
      return zoom !== undefined && zoom.getState().zoomLevel !== before;
    },
    {},
    viewerOf(first),
    unzoomed,
  );
  const zoomed = await zoomOf(first);
  const within3 = await scrollBy(first, 120);
  for (const key of later) {
    await (await byRole("tab", "Library")).click();
    await page.click(row(key));
    await page.keyboard.press("Enter");
    await shownReader(key);
  }
  await asleep(first);
  expect(await readerKeys()).toEqual([...later].sort());
  await shot("tabs-asleep");

  await page.click(`${tab(first)} [role="tab"]`);
  await shownReader(first);
  await showsPage(first, 3);
  expect(await zoomOf(first)).toBe(zoomed);
  const woken = await scrollOf(first);
  expect(woken.top).toBeCloseTo(within3.top, 0);
  expect(woken.left).toBeCloseTo(within3.left, 0);
  await keysReach(first);
  await asleep(second);
  expect(await readerKeys()).not.toContain(second);

  await page.click(tab(third), { button: "right" });
  await (await menuItem("Sleep Tab")).click();
  await asleep(third);
  expect(await readerKeys()).not.toContain(third);

  await page.click(tab(first), { button: "right" });
  await (await menuItem("Sleep Tab")).click();
  await asleep(first);
  await shownReader(second);
  expect(await readerKeys()).toEqual(later.filter((key) => key !== third).sort());

  for (const key of [first, ...later]) {
    const deleted = await fetch(`${bucket.origin}/api/items/${key}`, {
      method: "DELETE",
    });
    expect(deleted.ok).toBe(true);
  }
}, 60_000);

test.if(WEEKLY)("sleeping tabs that are not neighbours keep their places while one before them closes, while they wake in another order, and after a reload, each at its own page and zoom", async () => {
  await openLibrary();
  await openRows(["problems", "notes", "lattices", "reading", "outlined"]);
  await page.click(`${tab("notes")} [role="tab"]`);
  await shownReader("notes");
  await goToPage("notes", 3);
  await zoomTo("notes", 1.5);
  const inNotes = await scrollBy("notes", 90);
  await page.click(`${tab("reading")} [role="tab"]`);
  await shownReader("reading");
  await goToPage("reading", 5);
  await zoomTo("reading", 0.8);
  await page.click(`${tab("outlined")} [role="tab"]`);
  await shownReader("outlined");
  for (const key of ["notes", "reading"]) {
    await tabMenu(key, "Sleep Tab");
    await fallsAsleep(key);
  }
  expect(await openTabKeys()).toEqual(["problems", "notes", "lattices", "reading", "outlined"]);

  await page.click(`${tab("problems")} button[aria-label^="Close"]`);
  await page.waitForSelector(tab("problems"), { hidden: true });
  const places = ["notes", "lattices", "reading", "outlined"];
  expect(await openTabKeys()).toEqual(places);
  await documentsOpen(["lattices", "outlined"]);

  const pdf = await holdPdf("reading");
  try {
    await page.click(`${tab("reading")} [role="tab"]`);
    const waking = await pdf.asked(0);
    expect(await openTabKeys()).toEqual(places);
    await waking.continue();
    await shownReader("reading");
  } finally {
    await pdf.end();
  }
  await showsPage("reading", 5);
  expect(await zoomOf("reading")).toBe(0.8);
  expect(await openTabKeys()).toEqual(places);
  expect(await documentOrder()).toEqual(["lattices", "reading", "outlined"]);

  await page.click(`${tab("notes")} [role="tab"]`);
  await shownReader("notes");
  await showsPage("notes", 3);
  expect(await zoomOf("notes")).toBe(1.5);
  expect((await scrollOf("notes")).top).toBeCloseTo(inNotes.top, 0);
  expect(await openTabKeys()).toEqual(places);
  expect(await documentOrder()).toEqual(places);

  await tabMenu("lattices", "Sleep Tab");
  await fallsAsleep("lattices");
  await page.click(`${tab("lattices")} button[aria-label^="Close"]`);
  await page.waitForSelector(tab("lattices"), { hidden: true });
  await page.waitForSelector(`${tab("notes")}[data-state="active"]`);
  const left = ["notes", "reading", "outlined"];
  expect(await openTabKeys()).toEqual(left);

  await page.reload();
  await shownReader("notes");
  await showsPage("notes", 3);
  expect(await openTabKeys()).toEqual(left);
  await page.click(`${tab("outlined")} [role="tab"]`);
  await shownReader("outlined");
  await page.click(`${tab("reading")} [role="tab"]`);
  await shownReader("reading");
  await showsPage("reading", 5);
  expect(await zoomOf("reading")).toBe(0.8);
  expect(await openTabKeys()).toEqual(left);
  expect(await documentOrder()).toEqual(left);
}, 60_000);

test("a tab moved in the viewer takes its new place in the tab row, and a sleeping tab between keeps its own", async () => {
  await openLibrary();
  await openRows(["problems", "notes", "lattices"]);
  await tabMenu("notes", "Sleep Tab");
  await fallsAsleep("notes");
  await documentsOpen(["problems", "lattices"]);
  await page.evaluate(async () => {
    const viewer = document.querySelector<EmbedPdfContainer>("embedpdf-container");
    (await viewer?.registry)
      ?.getPlugin<DocumentManagerPlugin>("document-manager")
      ?.provides()
      .moveDocument("lattices", 0);
  });
  await documentsOpen(["lattices", "problems"]);
  expect(await openTabKeys()).toEqual(["lattices", "notes", "problems"]);
  await page.click(`${tab("notes")} [role="tab"]`);
  await shownReader("notes");
  expect(await openTabKeys()).toEqual(["lattices", "notes", "problems"]);
  expect(await documentOrder()).toEqual(["lattices", "notes", "problems"]);
}, 60_000);
