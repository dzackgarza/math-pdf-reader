import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  badge,
  browser,
  bucket,
  captureBrowser,
  captureInPlace,
  capturePageTab,
  captureState,
  details,
  downloads,
  type Engine,
  followLink,
  followLinkToFailure,
  openedTab,
  openStatus,
  page,
  provenance,
  SETTLE_MS,
  sha256,
  shot,
  shotCapturePage,
  site,
  subscribeToCaptures,
  tabGone,
  text,
  urlBecomes,
} from "./capture-browser";
import { pdfBytes } from "./fixture-site";
import { cases } from "./weekly";

const servedTypes: [served: string, pagePath: string, key: string, pdfPath: string][] = [
  ["binary/octet-stream on a .pdf path", "/scan.html", "scan", "/objects/scan.pdf"],
  ["application/force-download on a .pdf path", "/handout.html", "handout", "/files/handout.pdf"],
  ["no Content-Type on a .pdf path", "/untyped.html", "untyped", "/files/untyped.pdf"],
  ["application/x-pdf", "/legacy.html", "legacy", "/papers/legacy"],
  ["application/pdf ;version=1.7", "/spaced.html", "spaced", "/papers/spaced"],
];

describe.each<Engine>(["chrome", "firefox"])("capture in %s", (engine) => {
  captureBrowser(engine);

  test.if(engine === "chrome")(
    "a download whose worker stops before the bucket answers is captured by the next worker",
    async () => {
      await page.goto(`${site.origin}/held.html`);
      const newestWorker = () =>
        browser
          .targets()
          .filter((candidate) => candidate.type() === "service_worker")
          .at(-1);
      const target = await browser.waitForTarget((candidate) => candidate === newestWorker());
      const worker = await target.worker();
      if (worker === null) {
        throw new Error("the extension service worker target has no worker");
      }
      const posted = new Promise<void>((resolve) => {
        worker.client.once("Fetch.requestPaused", () => resolve());
      });
      await worker.client.send("Fetch.enable", {
        patterns: [{ urlPattern: "*/capture-download", requestStage: "Request" }],
      });
      await page.click("a#pdf");
      await posted;
      await worker.close();

      await followLink("/teaching.html");
      while (!bucket.files().includes("held/held.pdf")) {
        await Bun.sleep(50);
      }
      while (readdirSync(downloads).length > 0) {
        await Bun.sleep(50);
      }
      const stored = await provenance("held");
      expect(stored.pdf_url).toBe(`${site.origin}/notes/held.pdf`);
      expect(stored.original_sha256).toBe(sha256(pdfBytes("/notes/held.pdf")));
    },
  );

  test.if(engine === "firefox")(
    "an interrupted delivery restored at its retry limit names Math PDF Reader and the saved file",
    async () => {
      await openStatus("ready");
      const pdfUrl = `${site.origin}/open/pdf/2402.00002`;
      await page.evaluate(`(async () => {
        const id = await browser.downloads.download({
          url: ${JSON.stringify(pdfUrl)},
          filename: "retained.pdf",
        });
        for (;;) {
          const [download] = await browser.downloads.search({ id });
          if (download.state === "complete") break;
          if (download.state === "interrupted") throw Error(download.error);
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        await browser.storage.session.set({ pdfDownloads: {
          [id]: { pdf_url: ${JSON.stringify(pdfUrl)}, content_disposition: null, frame: null, deliveries: 2 },
        } });
        (await browser.runtime.getBackgroundPage()).location.reload();
      })()`);
      const failure = await page.waitForFunction(
        `(() => {
        const tab = browser.extension.getViews({ type: "tab" }).find(view =>
          view.document.querySelector("main#capture[data-state='failed']")
        );
        if (!tab) return false;
        return { detail: tab.document.querySelector("#details").textContent, url: tab.document.querySelector("#open-natively").href };
      })()`,
        { timeout: 6000, polling: 100 },
      );
      const rendered = z
        .object({ detail: z.string(), url: z.string() })
        .parse(await failure.jsonValue());
      expect(rendered.detail).toContain(
        `the browser stopped Math PDF Reader's extension each time before Math PDF Reader answered; Math PDF Reader may hold the PDF; the browser saved the PDF at ${join(downloads, "retained.pdf")}`,
      );
      expect(rendered.url).toBe(pdfUrl);
    },
  );

  test.each(
    engine === "chrome" ? servedTypes : cases(servedTypes.slice(0, 1), servedTypes.slice(1)),
  )("a PDF served as %s is captured", async (_served, pagePath, key, pdfPath) => {
    expect(await captureInPlace(pagePath)).toBe(`${bucket.origin}/read/${key}`);
    const stored = await provenance(key);
    expect(stored.pdf_url).toBe(`${site.origin}${pdfPath}`);
    expect(stored.original_sha256).toBe(sha256(pdfBytes(pdfPath)));
  });

  test.if(engine === "firefox")(
    "a PDF URL entered in a tab showing the browser's start page is captured, and that tab closes",
    async () => {
      await page.goto(`${site.origin}/teaching.html`);
      const captures = await subscribeToCaptures(bucket.origin);
      const tab = await browser.newPage();
      await tab.goto("about:home");
      await tab.goto(`${site.origin}/notes/typed.pdf`);
      expect(await captures.next()).toBe(`${bucket.origin}/read/typed`);
      while (!(await tabGone(tab))) {
        await Bun.sleep(50);
      }
    },
  );

  test("with the bucket stopped, the capture page shows the failure and opens the PDF natively on request", async () => {
    const before = bucket.files();
    const pdfPath = "/notes/lecture-notes.pdf";
    const fetches = () => site.requests.filter((request) => request.path === pdfPath).length;
    await bucket.stop();

    await followLinkToFailure("/teaching.html");
    await shotCapturePage("bucket-down");

    const beforeNativeOpen = fetches();
    await page.$eval("#open-natively", (link) => {
      if (link instanceof HTMLAnchorElement) {
        link.click();
      }
    });
    await urlBecomes(page, `${site.origin}${pdfPath}`);
    await Bun.sleep(SETTLE_MS);
    await shot("opened-natively");
    expect(fetches()).toBe(beforeNativeOpen + 1);
    expect(bucket.files()).toEqual(before);
  });

  test("with the bucket stopped, the status page says it is unreachable and the badge shows !", async () => {
    await bucket.stop();
    await openStatus("unreachable");
    await shotCapturePage("status-unreachable");

    expect(await text("#bucket-origin")).toBe(bucket.origin);
    expect(await badge()).toBe("!");
  });

  test("while Math PDF Reader has not answered, the status page says it is checking Math PDF Reader", async () => {
    await bucket.stop();
    const silent = Bun.serve({
      hostname: "127.0.0.1",
      port: bucket.port,
      fetch: () => new Promise<Response>(() => undefined),
    });
    try {
      await openStatus("checking");
      expect(await text("#connection-heading")).toBe("Checking Math PDF Reader…");
    } finally {
      await silent.stop(true);
    }
  });

  test("with Math PDF Reader stopped, the status page says to open it from the application menu", async () => {
    await bucket.stop();
    await openStatus("unreachable");

    expect(await details()).toMatchObject({
      Address: bucket.origin,
      "Start it": "Open Math PDF Reader from the application menu",
    });
  });

  test("with the bucket stopped, a PDF link that opens a new tab leaves a tab with the failure", async () => {
    await page.goto(`${site.origin}/reading-list.html`);
    const opened = engine === "chrome" ? capturePageTab() : openedTab();
    await page.click("a#pdf");
    const tab = await opened;
    await captureState(tab, "failed");
    await Bun.sleep(SETTLE_MS);

    expect(await tabGone(tab)).toBe(false);
    await tab.close();
  });

  test("with another service answering on the bucket's port, the badge shows ! and a capture reports the foreign answer", async () => {
    const other = Bun.serve({
      hostname: "127.0.0.1",
      port: bucket.port,
      fetch: () =>
        new Response("<!doctype html><title>Another service</title>", {
          headers: { "Content-Type": "text/html" },
        }),
    });
    try {
      await openStatus("unreachable");
      expect(await text("#connection-details")).toContain("not a Math PDF Reader status report");
      expect(await badge()).toBe("!");

      await followLinkToFailure("/abs/2401.00001");
      expect(await text("#details")).toContain("not with a capture response");
    } finally {
      await other.stop(true);
    }
  });
});
