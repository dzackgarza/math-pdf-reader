import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import {
  bucket,
  captureBrowser,
  captureState,
  downloads,
  type Engine,
  extensionOrigin,
  page,
  provenance,
  SETTLE_MS,
  served,
  sha256,
  shot,
  site,
  urlBecomes,
} from "./capture-browser";
import { LONG_FRAME_PDF, pdfBytes } from "./fixture-site";

describe.each<Engine>(["chrome", "firefox"])("capture in %s", (engine) => {
  captureBrowser(engine);

  test("a sub-frame large enough to read in is captured", async () => {
    await page.goto(`${site.origin}/frame-large.html`);
    const frame = await page.waitForFrame(
      (candidate) =>
        candidate.parentFrame() === page.mainFrame() &&
        (engine === "firefox" || candidate.url().startsWith(extensionOrigin)),
    );
    await captureState(frame, "stored");
    await shot("large-frame");

    const stored = await provenance("chapter");
    expect(stored.pdf_url).toBe(`${site.origin}/frames/chapter.pdf`);
    expect(stored.original_sha256).toBe(sha256(pdfBytes("/frames/chapter.pdf")));
  });

  test("a single-use PDF in a sub-frame is captured from the browser's one request", async () => {
    const pdfPath = "/once/framed-ticket.pdf";
    await page.goto(`${site.origin}/frame-ticket.html`);
    const frame = await page.waitForFrame(
      (candidate) =>
        candidate.parentFrame() === page.mainFrame() &&
        (engine === "firefox" || candidate.url().startsWith(extensionOrigin)),
    );
    await captureState(frame, "stored");

    const stored = await provenance("framed-ticket");
    expect(stored.pdf_url).toBe(`${site.origin}${pdfPath}`);
    expect(stored.original_sha256).toBe(sha256(pdfBytes(pdfPath)));
    expect(site.requests.filter((request) => request.path === pdfPath).length).toBe(1);
    while (readdirSync(downloads).length > 0) {
      await Bun.sleep(50);
    }
  });

  const refusesPageFrame = async (width: number, height: number) => {
    const before = bucket.files();
    const pdfPath = "/private/statement.pdf";
    await page.goto(`${site.origin}/teaching.html`);
    await page.evaluate(`{
      const frame = document.createElement("iframe");
      frame.src = ${JSON.stringify(`${extensionOrigin}/capture.html?${site.origin}${pdfPath}`)};
      frame.style = "width: ${width}px; height: ${height}px";
      document.body.append(frame);
    }`);
    const frame = await page.waitForFrame(
      (candidate) =>
        candidate.parentFrame() === page.mainFrame() &&
        (engine === "firefox" || candidate.url().startsWith(extensionOrigin)),
    );
    await captureState(frame, "failed");

    expect(served()).not.toContain(`GET ${pdfPath}`);
    expect(bucket.files()).toEqual(before);
  };

  test("a web page that frames the capture page with a PDF URL gets a failure and no capture", async () => {
    await refusesPageFrame(1000, 700);
  });

  test.if(engine === "chrome")(
    "a web page that frames the capture page below the minimum frame size gets a failure and no capture",
    async () => {
      await refusesPageFrame(300, 200);
    },
  );

  test("an inline <embed> of a PDF is left to the browser", async () => {
    const before = bucket.files();
    await page.goto(`${site.origin}/embed.html`);
    await Bun.sleep(SETTLE_MS);

    expect(served()).toContain("GET /embedded/figure.pdf");
    expect(page.url()).toBe(`${site.origin}/embed.html`);
    expect(bucket.files()).toEqual(before);
  });

  test("a sub-frame below the minimum frame size is handed back to the browser's viewer", async () => {
    const before = bucket.files();
    await page.goto(`${site.origin}/frame-small.html`);
    await Bun.sleep(SETTLE_MS);

    const frames = page.frames().map((frame) => frame.url());
    expect(frames).toContain(`${site.origin}/frames/preview.pdf`);
    expect(bucket.files()).toEqual(before);
  });

  test("a PDF returned by a POST form is left to the browser", async () => {
    const before = bucket.files();
    await page.goto(`${site.origin}/form.html`);
    await page.click("#generate");
    await urlBecomes(page, `${site.origin}/generate`);
    await Bun.sleep(SETTLE_MS);

    expect(served()).toContain("POST /generate");
    expect(served()).not.toContain("GET /generate");
    expect(bucket.files()).toEqual(before);
  });

  test("the bucket's own PDF URLs are not intercepted", async () => {
    const before = bucket.files();
    const own = `${bucket.origin}/pdf/lecture-notes.pdf`;
    await page.goto(own);
    await Bun.sleep(SETTLE_MS);
    expect(page.url()).toBe(own);
    expect(bucket.files()).toEqual(before);
  });

  test("two sub-frames below the minimum frame size are both handed back to the browser's viewer", async () => {
    const before = bucket.files();
    await page.goto(`${site.origin}/frames-small-pair.html`);
    await Bun.sleep(SETTLE_MS);

    const frames = page.frames().map((frame) => frame.url());
    expect(frames).toContain(`${site.origin}/frames/preview.pdf`);
    expect(frames).toContain(`${site.origin}/frames/appendix.pdf`);
    expect(bucket.files()).toEqual(before);
  });

  test("a sub-frame below the minimum frame size is handed back even when its PDF URL is several KB long", async () => {
    const before = bucket.files();
    await page.goto(`${site.origin}/frame-small-signed.html`);
    await Bun.sleep(SETTLE_MS);

    const frames = page.frames().map((frame) => frame.url());
    expect(frames).toContain(`${site.origin}${LONG_FRAME_PDF}`);
    expect(bucket.files()).toEqual(before);
  });
});
