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
import { Connection } from "puppeteer-core";
import { LONG_FRAME_PDF, pdfBytes } from "./fixture-site";

const trace: string[] = [];
const wire = Connection.prototype as unknown as {
  onMessage(message: string): Promise<void>;
};
const receive = wire.onMessage;
wire.onMessage = function (this: Connection, message: string) {
  if (/"method":"(Target|Page|Runtime\.execution|Inspector)/.test(message)) {
    trace.push(`${performance.now().toFixed(1)} ${message.slice(0, 420)}`);
  }
  return receive.call(this, message);
};
const describeFrames = () =>
  page.frames().map((frame) => {
    const known = frame as unknown as { _id: string; client: { id(): string; detached: boolean } };
    return `${known._id} ${frame.url()} session ${known.client?.id()} closed ${known.client?.detached}`;
  });
const traced = async (label: string, work: () => Promise<void>) => {
  trace.length = 0;
  await work().then(
    () => console.log(`TRACE ${label} passed\n${trace.map((line) => `PASSED ${line}`).join("\n")}`),
    async (error: unknown) => {
      trace.push(`${performance.now().toFixed(1)} FAILED ${String(error)}`, ...describeFrames());
      await Bun.sleep(1000);
      trace.push("one second later", ...describeFrames());
      console.log(`TRACE ${label} failed\n${trace.map((line) => `TRACE ${line}`).join("\n")}`);
      throw error;
    },
  );
};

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

  const framedByPage = async () => {
    const before = bucket.files();
    const pdfPath = "/private/statement.pdf";
    await page.goto(`${site.origin}/teaching.html`);
    trace.push(`${performance.now().toFixed(1)} goto done`, ...describeFrames());
    await page.evaluate(`{
      const frame = document.createElement("iframe");
      frame.src = ${JSON.stringify(`${extensionOrigin}/capture.html?${site.origin}${pdfPath}`)};
      frame.style = "width: 1000px; height: 700px";
      document.body.append(frame);
    }`);
    const frame = await page.waitForFrame(
      (candidate) =>
        candidate.parentFrame() === page.mainFrame() &&
        (engine === "firefox" || candidate.url().startsWith(extensionOrigin)),
    );
    trace.push(`${performance.now().toFixed(1)} chosen ${frame.url()}`, ...describeFrames());
    await captureState(frame, "failed");
    expect(bucket.files()).toEqual(before);
  };

  test("a web page that frames the capture page with a PDF URL gets a failure and no capture", async () => {
    if (engine === "firefox") return framedByPage();
    await traced("case", framedByPage);
  });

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

const rounds = Array.from({ length: Number(process.env.CI === undefined ? 1 : 40) }, (_, round) => round);
describe.each(rounds)("round %d", (_round) => {
  const engine: Engine = "chrome";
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

  const framedByPage = async () => {
    const before = bucket.files();
    const pdfPath = "/private/statement.pdf";
    await page.goto(`${site.origin}/teaching.html`);
    trace.push(`${performance.now().toFixed(1)} goto done`, ...describeFrames());
    await page.evaluate(`{
      const frame = document.createElement("iframe");
      frame.src = ${JSON.stringify(`${extensionOrigin}/capture.html?${site.origin}${pdfPath}`)};
      frame.style = "width: 1000px; height: 700px";
      document.body.append(frame);
    }`);
    const frame = await page.waitForFrame(
      (candidate) =>
        candidate.parentFrame() === page.mainFrame() &&
        (engine === "firefox" || candidate.url().startsWith(extensionOrigin)),
    );
    trace.push(`${performance.now().toFixed(1)} chosen ${frame.url()}`, ...describeFrames());
    await captureState(frame, "failed");
    expect(bucket.files()).toEqual(before);
  };

  test("a web page that frames the capture page with a PDF URL gets a failure and no capture", async () => {
    if (engine === "firefox") return framedByPage();
    await traced("case", framedByPage);
  });

});

