import { expect, test } from "bun:test";
import type { ConsoleMessage } from "puppeteer-core";
import { z } from "zod";
import { ReadingRequestSchema } from "../src/contract/library";
import {
  api,
  bucket,
  byRole,
  goToPage,
  libraryPayload,
  libraryWindow,
  markViewed,
  openLibrary,
  page,
  readerButton,
  readerLoaded,
  readerOf,
  row,
  shot,
  shownReader,
  showsPage,
  zoomOf,
  zoomTo,
} from "./library-window";
import { recordTiming } from "./timings";

libraryWindow();

test("the reader records the last viewed page, the library shows it out of the page count, and the reader reopens there", async () => {
  await page.goto(`${bucket.origin}/read/reading`);
  await readerLoaded("reading");
  const recorded = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/items/reading/reading")) {
      return false;
    }
    const report = ReadingRequestSchema.safeParse(
      JSON.parse(response.request().postData() ?? "null"),
    );
    return report.success && report.data.page === 4 && report.data.pages === 10;
  });
  await goToPage("reading", 4);
  expect((await recorded).status()).toBe(200);

  await openLibrary();
  expect(await page.$eval(`${row("reading")} [data-reading]`, (cell) => cell.textContent)).toBe(
    "4 / 10",
  );
  expect(await page.$eval(`${row("lattices")} [data-reading]`, (cell) => cell.textContent)).toBe(
    "Unread",
  );
  await shot("library-reading");

  await page.goto(`${bucket.origin}/read/reading`);
  await readerLoaded("reading");
  await showsPage("reading", 4);
});

test("the reader records a change of zoom with the page shown, and opens again at that page and zoom", async () => {
  const reports: unknown[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/items/reading/reading")) {
      reports.push(JSON.parse(request.postData() ?? "null"));
    }
  });
  const reported = (wanted: (report: unknown) => boolean) =>
    page
      .waitForResponse(
        (response) =>
          response.url().endsWith("/api/items/reading/reading") &&
          wanted(JSON.parse(response.request().postData() ?? "null")),
        { timeout: 5000 },
      )
      .catch(() => undefined);
  await page.goto(`${bucket.origin}/read/reading`);
  await readerLoaded("reading");
  await Bun.sleep(2000);
  expect(reports).toEqual([]);
  const paged = reported((report) => z.object({ page: z.literal(4) }).safeParse(report).success);
  await goToPage("reading", 4);
  await paged;
  const zoomed = reported((report) => z.object({ zoom: z.literal(1.5) }).safeParse(report).success);
  await zoomTo("reading", 1.5);
  await zoomed;
  const last = reports.at(-1);
  expect(last).toMatchObject({ zoom: 1.5 });
  const { page: recorded } = z.object({ page: z.int() }).parse(last);

  await page.goto(`${bucket.origin}/read/reading`);
  await readerLoaded("reading");
  await showsPage("reading", recorded);
  expect(await zoomOf("reading")).toBe(1.5);
});

test("a page change made just before the window leaves is recorded", async () => {
  await page.goto(`${bucket.origin}/read/reading`);
  await readerLoaded("reading");
  await goToPage("reading", 7);
  await page.goto(`${bucket.origin}/`);
  const deadline = Date.now() + 3000;
  while ((await recordedPageOf("reading")) !== 7 && Date.now() < deadline) {
    await Bun.sleep(200);
  }
  expect(await recordedPageOf("reading")).toBe(7);
});

const recordedPageOf = async (key: string) => {
  const item = (await libraryPayload()).items.find((candidate) => candidate.id === key);
  return item?.reading.status === "viewed" ? item.reading.page : null;
};

test("a reader address with a page shows that page in under 5 s", async () => {
  await page.goto("about:blank");
  const started = performance.now();
  await page.goto(`${bucket.origin}/read/notes#page=6`);
  await readerLoaded("notes");
  await showsPage("notes", 6);
  const milliseconds = performance.now() - started;
  console.info("reader page from address timing", { milliseconds });
  recordTiming("library-e2e", "reader address to page shown", milliseconds, {
    key: "notes",
    page: 6,
  });
  expect(milliseconds).toBeLessThan(5000);
});

test("the page in the address wins over the recorded reading position, on open and on reload", async () => {
  await markViewed("reading", 3, 10);
  await page.goto(`${bucket.origin}/read/reading#page=7`);
  await readerLoaded("reading");
  await showsPage("reading", 7);
  expect(new URL(page.url()).hash).toBe("#page=7");
  await page.reload();
  await readerLoaded("reading");
  await showsPage("reading", 7);
  expect(new URL(page.url()).hash).toBe("#page=7");
});

test("a reader address with a page opens at that page with no jump to page 1 on the way, for a PDF read before at a fitted zoom", async () => {
  const item = (await libraryPayload()).items.find((candidate) => candidate.id === "reading");
  if (item === undefined) {
    throw new Error("the library holds no reading");
  }
  await api("PUT", "/api/items/reading/reading", {
    page: 1,
    pages: 10,
    zoom: "fit-page",
    edition: item.provenance,
  });
  const pages: number[] = [];
  const onConsole = async (message: ConsoleMessage) => {
    if (message.text().startsWith("reader page changed")) {
      const changed = z
        .object({ documentId: z.string(), pageNumber: z.number() })
        .parse(await message.args()[1]?.jsonValue());
      if (changed.documentId === "reading") {
        pages.push(changed.pageNumber);
      }
    }
  };
  await page.goto("about:blank");
  const listener = (message: ConsoleMessage) => void onConsole(message);
  page.on("console", listener);
  try {
    await page.goto(`${bucket.origin}/read/reading#page=7`);
    await readerLoaded("reading");
    await showsPage("reading", 7);
    await Bun.sleep(1500);
  } finally {
    page.off("console", listener);
  }
  expect({ pages, hash: new URL(page.url()).hash }).toEqual({ pages: [7], hash: "#page=7" });
});

test("a page outside the PDF, or a fragment that names no page, says so and opens and records page 1", async () => {
  for (const fragment of ["#page=99", "#page=abc"]) {
    await markViewed("reading", 4, 10);
    await page.goto("about:blank");
    await page.goto(`${bucket.origin}/read/reading${fragment}`);
    await readerLoaded("reading");
    const status = `${readerOf("reading")} [role="status"]`;
    await page
      .waitForFunction(
        (css) => (document.querySelector(css)?.textContent ?? "") !== "",
        { timeout: 5000 },
        status,
      )
      .catch(() => undefined);
    expect(await page.$eval(status, (element) => element.textContent)).toBe(
      fragment === "#page=99"
        ? "Page 99 is not in this PDF, which has 10 pages. The reader shows page 1."
        : `${fragment} names no page of this PDF. The reader shows page 1.`,
    );
    await showsPage("reading", 1);
    const deadline = Date.now() + 3000;
    while ((await recordedPageOf("reading")) !== 1 && Date.now() < deadline) {
      await Bun.sleep(200);
    }
    expect(await recordedPageOf("reading")).toBe(1);
  }
  await shot("reader-page-out-of-range");
}, 60_000);

test("the Timeline shows a reading session with the pages read for at least five seconds, and its title reopens the PDF in a tab", async () => {
  await page.goto(`${bucket.origin}/read/reading`);
  await readerLoaded("reading");
  for (const pageNumber of [1, 2]) {
    await goToPage("reading", pageNumber);
    await Bun.sleep(6000);
  }
  await goToPage("reading", 3);
  const reported = page.waitForResponse((response) =>
    response.url().endsWith("/api/reading-sessions"),
  );
  await page.click(readerButton("reading", "library"));
  expect((await reported).status()).toBe(200);
  await page.waitForSelector("nav a");

  await page.goto(`${bucket.origin}/#/timeline`);
  await page.waitForSelector('select[aria-label="Shortest reading"]');
  expect(await page.$('[data-timeline-key="reading"]')).toBeNull();
  await page.select('select[aria-label="Shortest reading"]', "5");
  const entry = await page.waitForSelector('[data-timeline-key="reading"]');
  expect(await entry?.evaluate((element) => element.textContent)).toContain("pp. 1–2");
  await shot("timeline");
  await page.click('[data-timeline-key="reading"] a');
  await shownReader("reading");
  expect(new URL(page.url()).pathname).toBe("/read/reading");
  await (await byRole("tab", "Library")).click();
  await page.waitForSelector('select[aria-label="Shortest reading"]', {
    visible: true,
  });
  expect(new URL(page.url()).pathname + new URL(page.url()).hash).toBe("/#/timeline");
});
