import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  badge,
  badgeBecomes,
  browser,
  bucket,
  buildWithVersion,
  captureBrowser,
  captureInPlace,
  chromeReloadedFor,
  details,
  type Engine,
  extension,
  flipCaptureSwitch,
  followLink,
  followLinkToFailure,
  loadedVersion,
  manifestVersion,
  openedTab,
  openStatus,
  otherBuilds,
  page,
  provenance,
  replaceLoadedBuild,
  SETTLE_MS,
  sha256,
  shotCapturePage,
  site,
  statusPageReloadsChromeExtension,
  subscribeToCaptures,
  tabGone,
  text,
  toolbarTitle,
} from "./capture-browser";
import { pdfBytes } from "./fixture-site";
import { cases } from "./weekly";

describe.each<Engine>(cases(["chrome"], ["firefox"]))("capture in %s", (engine) => {
  captureBrowser(engine);

  test("an arXiv /pdf/ URL without .pdf is captured with its link text, and the tab returns to the page that holds the link", async () => {
    const readerUrl = await captureInPlace("/abs/2401.00001");

    expect(readerUrl).toBe(`${bucket.origin}/read/2401.00001`);
    expect(bucket.files()).toEqual(["2401.00001/2401.00001.pdf"]);
    const stored = await provenance("2401.00001");
    expect(stored.pdf_url).toBe(`${site.origin}/pdf/2401.00001`);
    expect(stored.title_hint).toBe("Sphere packing in dimension 8 (PDF)");
    expect(stored.original_sha256).toBe(sha256(pdfBytes("/pdf/2401.00001")));
  });

  test("the status page shows the connected bucket and the last capture, and the badge says ON", async () => {
    await openStatus("ready");
    await shotCapturePage("status-ready");

    expect(await text("#bucket-origin")).toBe(bucket.origin);
    expect(await text("#bucket-version")).toBe("1.0.0");
    expect(await text("#bucket-root")).toBe(bucket.root);
    expect(await text("#last-capture a")).toBe("Sphere packing in dimension 8 (PDF)");
    expect(await page.$eval("#last-capture a", (link) => link.getAttribute("href"))).toBe(
      `${bucket.origin}/read/2401.00001`,
    );
    expect(await badge()).toBe("ON");
  });

  test("the status page and the badge name Math PDF Reader, and the status page says no build of this extension is provisioned", async () => {
    await openStatus("ready");

    expect(await page.title()).toBe("Math PDF Reader");
    expect(await details()).toMatchObject({
      Address: bucket.origin,
      Provisioned:
        "none: Math PDF Reader offers no build of this extension, so it cannot replace this one when it changes",
    });
    expect(await toolbarTitle()).toBe("Math PDF Reader: PDF links open in the app");
  });

  test("a build other than the provisioned one shows OLD with its replacement and refuses a PDF link and Send tabs; the link is stored once the provisioned build is the loaded one", async () => {
    const own = manifestVersion(extension ?? "");
    if (engine === "chrome") {
      await chromeReloadedFor("0.0.1");
    }
    bucket.provision("0.0.1");
    try {
      await openStatus("stale");
      await shotCapturePage("status-stale");

      const stale = `Math PDF Reader was provisioned with version 0.0.1 of this extension, which is version ${own}; it captures nothing until it is replaced: `;
      const replacement =
        engine === "chrome"
          ? "Chromium loads this extension from another directory; load it unpacked from the installed app's extensions/chrome-mv3"
          : "Firefox installs it from Math PDF Reader at its next add-on update check, within a few minutes";
      expect(await details()).toEqual({
        Address: bucket.origin,
        "This build": own,
        Provisioned: "0.0.1",
        Replacement: replacement,
      });
      expect(await badge()).toBe("OLD");
      expect(await toolbarTitle()).toBe(`${stale}${replacement}`);

      const before = bucket.files();
      await followLinkToFailure("/abs/2401.00001");
      expect(await page.title()).toBe("Not saved · Math PDF Reader");
      expect(await text("#details")).toContain(`${stale}${replacement}`);
      expect(bucket.files()).toEqual(before);

      await openStatus("stale");
      await page.$eval("#send-tabs", (button) => {
        if (button instanceof HTMLButtonElement) {
          button.click();
        }
      });
      await page.waitForSelector('#tabs[data-state="failed"]');
      expect(await text("#sent-tabs")).toBe(`Not sent: ${stale}${replacement}`);
      expect(bucket.files()).toEqual(before);

      bucket.provision(own);
      expect(await captureInPlace("/abs/2401.00001")).toBe(`${bucket.origin}/read/2401.00001`);
      expect(bucket.files()).toContain("2401.00001/2401.00001.pdf");
    } finally {
      bucket.unprovision();
    }
  });

  test("with the provisioned version unchanged, a loaded build of another version refuses a PDF link; after the provisioned build is loaded, the same link is stored and its reader opens", async () => {
    const provisioned = manifestVersion(extension ?? "");
    const provisionedBuild = buildWithVersion(extension ?? "", provisioned);
    const other = buildWithVersion(provisionedBuild, "0.0.1");
    otherBuilds.push(provisionedBuild, other);
    await replaceLoadedBuild(other);
    bucket.provision(provisioned);
    if (engine === "chrome") {
      await statusPageReloadsChromeExtension();
    }
    try {
      await openStatus("stale");
      expect(await loadedVersion()).toBe("0.0.1");
      expect(await badge()).toBe("OLD");
      expect(await details()).toEqual({
        Address: bucket.origin,
        "This build": "0.0.1",
        Provisioned: provisioned,
        Replacement:
          engine === "chrome"
            ? "Chromium loads this extension from another directory; load it unpacked from the installed app's extensions/chrome-mv3"
            : "Firefox installs it from Math PDF Reader at its next add-on update check, within a few minutes",
      });

      const before = bucket.files();
      await followLinkToFailure("/teaching.html");
      expect(await text("#details")).toContain("it captures nothing until it is replaced");
      expect(bucket.files()).toEqual(before);

      await replaceLoadedBuild(provisionedBuild);
      await openStatus("ready");
      expect(await loadedVersion()).toBe(provisioned);
      await badgeBecomes("ON");

      const readerUrl = await captureInPlace("/teaching.html");
      expect(readerUrl).toBe(`${bucket.origin}/read/lecture-notes`);
      expect(bucket.files()).toEqual([...before, "lecture-notes/lecture-notes.pdf"].sort());
      await page.goto(readerUrl);
      await page.waitForSelector("embedpdf-container");
      await page.goto("about:blank");
    } finally {
      bucket.unprovision();
    }
  });

  test("Send tabs stores the PDF a tab's page names and closes that tab; a tab whose page names none stays and is listed", async () => {
    const captures = await subscribeToCaptures(bucket.origin);
    const abstract = await browser.newPage();
    await abstract.goto(`${site.origin}/open/abs/2402.00002`);
    const noPdf = await browser.newPage();
    await noPdf.goto(`${site.origin}/teaching.html`);
    await openStatus("ready");

    await page.$eval("#send-tabs", (button) => {
      if (button instanceof HTMLButtonElement) {
        button.click();
      }
    });
    await page.waitForSelector('#tabs[data-state="done"]');

    expect(await captures.next()).toBe(`${bucket.origin}/read/2402.00002`);
    const stored = await provenance("2402.00002");
    expect(stored.pdf_url).toBe(`${site.origin}/open/pdf/2402.00002`);
    expect(stored.title_hint).toBe("Even unimodular lattices");
    expect(stored.original_sha256).toBe(sha256(pdfBytes("/open/pdf/2402.00002")));
    while (!(await tabGone(abstract))) {
      await Bun.sleep(50);
    }
    expect(await tabGone(noPdf)).toBe(false);
    expect(await text(`#not-sent li[data-url="${site.origin}/teaching.html"]`)).toContain(
      "names no PDF",
    );
    const tabs = engine === "chrome" ? "chrome.tabs" : "browser.tabs";
    await page.evaluate(
      `${tabs}.getCurrent().then((tab) => ${tabs}.update(tab.id, { active: true }))`,
    );
    await shotCapturePage("status-sent-tabs");
    await noPdf.close();
  });

  test("with capture turned off a PDF link opens in the browser; turned back on, it is captured", async () => {
    await openStatus("ready");
    await flipCaptureSwitch();
    await badgeBecomes("OFF");
    await shotCapturePage("status-off");

    const pdfUrl = `${site.origin}/pdf/2401.00001`;
    const fetches = () => site.requests.filter((request) => request.path === "/pdf/2401.00001");
    const before = fetches().length;
    await followLink("/abs/2401.00001");
    await Bun.sleep(SETTLE_MS);
    expect(page.url()).toBe(pdfUrl);
    expect(fetches().length).toBe(before + 1);

    await openStatus("ready");
    const checked = await page.$eval("#capture-enabled", (box) =>
      box instanceof HTMLInputElement ? box.checked : null,
    );
    expect(checked).toBe(false);
    await flipCaptureSwitch();
    await badgeBecomes("ON");
    expect(await captureInPlace("/abs/2401.00001")).toBe(`${bucket.origin}/read/2401.00001`);
  });

  test("a PDF link that opens a new tab is captured, and that tab closes", async () => {
    await page.goto(`${site.origin}/reading-list.html`);
    const captures = await subscribeToCaptures(bucket.origin);
    const tabsBefore = (await browser.pages()).length;
    const opened = engine === "chrome" ? undefined : openedTab();
    await page.click("a#pdf");
    expect(await captures.next()).toBe(`${bucket.origin}/read/survey`);
    if (opened === undefined) {
      while ((await browser.pages()).length !== tabsBefore) {
        await Bun.sleep(50);
      }
    } else {
      const tab = await opened;
      while (!(await tabGone(tab))) {
        await Bun.sleep(50);
      }
    }

    expect(page.url()).toBe(`${site.origin}/reading-list.html`);
    const stored = await provenance("survey");
    expect(stored.title_hint).toBe("A survey of lattices");
  });

  test("a .pdf URL is captured once; navigating to it again opens the existing item", async () => {
    expect(await captureInPlace("/teaching.html")).toBe(`${bucket.origin}/read/lecture-notes`);
    const stored = await provenance("lecture-notes");
    expect(stored.title_hint).toBe("Lecture notes on lattices");
    expect(stored.original_sha256).toBe(sha256(pdfBytes("/notes/lecture-notes.pdf")));
    const storedBytes = sha256(
      readFileSync(join(bucket.root, "lecture-notes", "lecture-notes.pdf")),
    );

    expect(await captureInPlace("/teaching.html")).toBe(`${bucket.origin}/read/lecture-notes`);
    expect(bucket.files()).toEqual([
      "2401.00001/2401.00001.pdf",
      "2402.00002/2402.00002.pdf",
      "lecture-notes/lecture-notes.pdf",
      "survey/survey.pdf",
    ]);
    expect(sha256(readFileSync(join(bucket.root, "lecture-notes", "lecture-notes.pdf")))).toBe(
      storedBytes,
    );
  });
});
