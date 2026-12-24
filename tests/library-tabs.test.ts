import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CaptureResponseSchema } from "../src/contract/capture";
import { LibraryPayloadSchema } from "../src/contract/library";
import {
  bucket,
  byRole,
  context,
  fixture,
  fixtures,
  goToPage,
  inViewer,
  keysReach,
  libraryWindow,
  openLibrary,
  openTabKeys,
  PAGE_BOX,
  page,
  pressInDialog,
  published,
  readerButton,
  readerLoaded,
  row,
  shot,
  shownReader,
  showsPage,
  tab,
  zoomOf,
  zoomTo,
} from "./library-window";
import { recordTiming } from "./timings";

libraryWindow();

test("each PDF opens in its own tab after the Library tab, which keeps its selection; opening an open PDF shows its tab; Ctrl+Tab steps through the tabs and Ctrl+W closes the one shown", async () => {
  const payload = LibraryPayloadSchema.parse(
    await (await fetch(`${bucket.origin}/api/library`)).json(),
  );
  const titleOf = (key: string) => {
    const item = payload.items.find((candidate) => candidate.id === key);
    if (item === undefined) {
      throw new Error(`the library holds no ${key}`);
    }
    return item.title;
  };
  await openLibrary();
  await page.click(row("problems"), { count: 2 });
  await page.waitForSelector(`${tab("problems")}[data-state="active"]`);
  await (await byRole("tab", "Library")).click();
  await page.waitForSelector(`${row("problems")}[aria-selected="true"]`, {
    visible: true,
  });
  expect(new URL(page.url()).pathname).toBe("/");
  await readerLoaded("problems");
  await page.click(row("problems"));
  await page.keyboard.press("Enter");
  await shownReader("problems");
  await keysReach("problems");
  expect(await openTabKeys()).toEqual(["problems"]);
  expect(await page.$eval(tab("problems"), (element) => element.textContent)).toBe(
    titleOf("problems"),
  );
  expect(await page.$(readerButton("problems", "library"))).toBeNull();
  await shot("tabs-reader");

  await (await byRole("tab", "Library")).click();
  await page.click(row("reading"));
  await page.keyboard.press("Enter");
  await shownReader("reading");
  expect(await openTabKeys()).toEqual(["problems", "reading"]);
  await shot("tabs-two");

  await page.click(inViewer("reading", PAGE_BOX));
  await page.keyboard.down("Control");
  await page.keyboard.press("Tab");
  await page.waitForSelector(row("reading"), { visible: true });
  await page.keyboard.down("Shift");
  await page.keyboard.press("Tab");
  await page.keyboard.up("Shift");
  await shownReader("reading");
  await page.keyboard.press("w");
  await page.keyboard.up("Control");
  await shownReader("problems");
  expect(await openTabKeys()).toEqual(["problems"]);

  await page.click(`${tab("problems")} button[aria-label^="Close"]`);
  await page.waitForSelector(row("problems"), { visible: true });
  expect(await openTabKeys()).toEqual([]);
});

test("two open PDFs keep their own page and zoom through switches between them and the Library, and each switch shows its PDF within 2 s", async () => {
  const at = {
    notes: { page: 3, zoom: 1.5 },
    reading: { page: 5, zoom: 0.8 },
  } as const;
  const keys = ["notes", "reading"] as const;
  await openLibrary();
  for (const key of keys) {
    await (await byRole("tab", "Library")).click();
    await page.click(row(key), { count: 2 });
    await shownReader(key);
    await zoomTo(key, at[key].zoom);
    await goToPage(key, at[key].page);
  }
  const switches: { to: string; milliseconds: number }[] = [];
  const switchTo = async (key: (typeof keys)[number]) => {
    const started = performance.now();
    await page.click(`${tab(key)} [role="tab"]`);
    await shownReader(key);
    await showsPage(key, at[key].page);
    switches.push({ to: key, milliseconds: performance.now() - started });
    expect(await zoomOf(key)).toBe(at[key].zoom);
  };
  await switchTo("notes");
  await switchTo("reading");
  await (await byRole("tab", "Library")).click();
  await page.waitForSelector(row("notes"), { visible: true });
  await switchTo("notes");
  await switchTo("reading");
  await shot("tabs-switched");
  console.info("reader switch timing", switches);
  for (const { to, milliseconds } of switches) {
    recordTiming("library-e2e", "tab switch to page shown", milliseconds, { key: to });
  }
  for (const { milliseconds } of switches) {
    expect(milliseconds).toBeLessThan(2000);
  }
}, 60_000);

test("a PDF shown from its library row or from its tab is the one tab selected, the one PDF the viewer shows, at its own page, and the library rows show the pages left", async () => {
  const agree = async (key: string, pageNumber: number) => {
    expect(
      await page.$$eval('[data-tab-key][data-state="active"]', (tabs) =>
        tabs.map((element) => element.getAttribute("data-tab-key")),
      ),
    ).toEqual([key]);
    await shownReader(key);
    await showsPage(key, pageNumber);
  };
  const readingCell = (key: string, text: string) =>
    page.waitForFunction(
      (css, wanted) => document.querySelector(`${css} [data-reading]`)?.textContent === wanted,
      {},
      row(key),
      text,
    );
  await openLibrary();
  await page.click(row("notes"), { count: 2 });
  await agree("notes", 1);
  await goToPage("notes", 4);

  await (await byRole("tab", "Library")).click();
  await page.click(row("reading"));
  await page.keyboard.press("Enter");
  await agree("reading", 1);
  await goToPage("reading", 6);

  await page.click(`${tab("notes")} [role="tab"]`);
  await agree("notes", 4);
  await page.click(`${tab("reading")} [role="tab"]`);
  await agree("reading", 6);

  await (await byRole("tab", "Library")).click();
  await readingCell("notes", "4 / 10");
  await readingCell("reading", "6 / 10");
  await page.click(row("notes"), { count: 2 });
  await agree("notes", 4);
}, 60_000);

test("while a PDF's tab shows, the window's address is that PDF's reader at the page shown; the Library tab gives back the library's own address and view", async () => {
  const addressBecomes = async (wanted: string) => {
    await page
      .waitForFunction(
        (text) => window.location.pathname + window.location.hash === text,
        { timeout: 5000 },
        wanted,
      )
      .catch(() => undefined);
    const url = new URL(page.url());
    expect(url.pathname + url.hash).toBe(wanted);
  };
  await page.goto(`${bucket.origin}/#/unfiled`);
  await page.waitForSelector(row("notes"));
  await page.click(row("notes"), { count: 2 });
  await shownReader("notes");
  await addressBecomes("/read/notes#page=1");
  await goToPage("notes", 4);
  await addressBecomes("/read/notes#page=4");

  await (await byRole("tab", "Library")).click();
  await addressBecomes("/#/unfiled");
  await page.click(row("reading"));
  await page.keyboard.press("Enter");
  await shownReader("reading");
  await addressBecomes("/read/reading#page=1");
  await page.click(`${tab("notes")} [role="tab"]`);
  await shownReader("notes");
  await addressBecomes("/read/notes#page=4");
  await shot("tabs-address");

  const second = await context.newPage();
  try {
    await second.goto(page.url());
    await showsPage("notes", 4, second);
  } finally {
    await second.close();
    await page.bringToFront();
  }

  await (await byRole("tab", "Library")).click();
  await addressBecomes("/#/unfiled");
  await page.waitForSelector(`${row("reading")}[aria-selected="true"]`, {
    visible: true,
  });
  expect(
    await page.$eval('button[aria-label="Unfiled"]', (button) =>
      button.getAttribute("aria-pressed"),
    ),
  ).toBe("true");
  await page.click('button[aria-label="Unread"]');
  await addressBecomes("/#/unread");
  await page.waitForSelector('button[aria-label="Unread"][aria-pressed="true"]');
}, 60_000);

test("a reload of the library window gives back its tabs in order, the tab shown at its page and zoom, and the Library when it showed", async () => {
  const address = () => {
    const url = new URL(page.url());
    return url.pathname + url.hash;
  };
  const tabKeys = () =>
    page.$$eval("[data-tab-key]", (tabs) => tabs.map((tab) => tab.getAttribute("data-tab-key")));
  await page.goto(`${bucket.origin}/#/unfiled`);
  await page.waitForSelector(row("notes"));
  expect(await tabKeys()).toEqual([]);
  await page.click(row("notes"), { count: 2 });
  await shownReader("notes");
  await goToPage("notes", 3);
  await zoomTo("notes", 1.5);
  await (await byRole("tab", "Library")).click();
  await page.click(row("reading"));
  await page.keyboard.press("Enter");
  await shownReader("reading");
  await goToPage("reading", 5);
  await page.waitForFunction(
    () => window.location.pathname + window.location.hash === "/read/reading#page=5",
  );

  await page.reload();
  await page
    .waitForFunction(
      () =>
        document.querySelectorAll("[data-tab-key]").length === 2 &&
        window.location.pathname + window.location.hash === "/read/reading#page=5",
      { timeout: 10_000 },
    )
    .catch(() => undefined);
  expect({ tabs: await tabKeys(), address: address() }).toEqual({
    tabs: ["notes", "reading"],
    address: "/read/reading#page=5",
  });
  await shownReader("reading");
  await showsPage("reading", 5);
  await page.click(`${tab("notes")} [role="tab"]`);
  await shownReader("notes");
  await showsPage("notes", 3);
  expect(await zoomOf("notes")).toBe(1.5);

  await (await byRole("tab", "Library")).click();
  await page.waitForFunction(() => window.location.hash === "#/unfiled");
  await page.reload();
  await page.waitForSelector(row("notes"), { visible: true });
  await page.waitForSelector(tab("reading"), { timeout: 10_000 }).catch(() => undefined);
  expect({ tabs: await tabKeys(), address: address() }).toEqual({
    tabs: ["notes", "reading"],
    address: "/#/unfiled",
  });
  await shot("tabs-reloaded");
}, 90_000);

test("a capture made while the library is open opens its PDF in a tab", async () => {
  await openLibrary();
  const form = new FormData();
  form.set("pdf", new File([readFileSync(join(fixtures, "problem-set.pdf"))], "problems.pdf"));
  form.set("pdf_url", published("/~author/problems.pdf"));
  form.set("title_hint", "Problem set on quadratic forms");
  const response = await fetch(`${bucket.origin}/capture-bytes`, {
    method: "POST",
    body: form,
  });
  expect(response.status).toBe(200);
  await shownReader("problems");
  await readerLoaded("problems");
  await keysReach("problems");
});

test("a PDF tab whose item left the bucket closes once Close Without Saving confirms the reading it cannot record", async () => {
  await openLibrary();
  const form = new FormData();
  const bytes = new Uint8Array([
    ...fixture("problem-set.pdf"),
    ...new TextEncoder().encode("% sent away while open\n"),
  ]);
  form.set("pdf", new File([bytes], "sent-away.pdf"));
  form.set("pdf_url", published("/~author/sent-away.pdf"));
  form.set("title_hint", "Sent away while open");
  const captured = await fetch(`${bucket.origin}/capture-bytes`, {
    method: "POST",
    body: form,
  });
  expect(captured.status).toBe(200);
  const key = CaptureResponseSchema.parse(await captured.json()).key;
  await shownReader(key);
  await Bun.sleep(6000);
  const deleted = await fetch(`${bucket.origin}/api/items/${key}`, {
    method: "DELETE",
  });
  expect(deleted.ok).toBe(true);

  await page.click(`${tab(key)} button[aria-label^="Close"]`);
  const dialog = await page.waitForSelector('[role="alertdialog"]', {
    visible: true,
  });
  expect(await dialog?.evaluate((element) => element.textContent)).toContain(
    `no stored PDF has key ${key}`,
  );
  await pressInDialog("Cancel");
  await page.waitForSelector('[role="alertdialog"]', { hidden: true });
  expect(await openTabKeys()).toContain(key);

  await page.click(`${tab(key)} button[aria-label^="Close"]`);
  await pressInDialog("Close Without Saving");
  await page.waitForFunction(`!document.querySelector('${tab(key)}')`);
}, 30_000);
