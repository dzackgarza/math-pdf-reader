import { afterAll, beforeAll, setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import puppeteer, {
  type Browser,
  type Frame,
  type Page,
  ProtocolError,
  type Target,
  TargetCloseError,
} from "puppeteer-core";
import { build } from "wxt";
import { z } from "zod";
import { OpenReaderSchema } from "../src/contract/capture";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { pdfCaptureRules } from "../src/extension/interception";
import { extensionDefine } from "../wxt.config";
import { closedPortUrl, EXTRACTIONS_MANIFEST, serveBucket } from "./bucket";
import { startFixtureSite } from "./fixture-site";
import { SCREENSHOT_ROOT } from "./preload";
import { listItems } from "./store";

export type Engine = "chrome" | "firefox";

const repo = join(import.meta.dir, "..");

const config = loadAppConfig(CONFIG_PATH);

const screenshots = join(SCREENSHOT_ROOT, "pdf-bucket-capture-e2e");

const viewport = { width: 1280, height: 900 };

const narrowViewport = { width: 400, height: 760 };

export const SETTLE_MS = 1_500;

function executable(name: string): string {
  const path = Bun.which(name);
  if (path === null) {
    throw new Error(`${name} is not on PATH; the capture suite drives the real browser`);
  }
  return path;
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function startBucket() {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-e2e-store-"));
  const extensions = mkdtempSync(join(tmpdir(), "pdf-bucket-e2e-extensions-"));
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: EXTRACTIONS_MANIFEST,
    extensions,
  });
  return {
    root,
    extensions,
    provision: (version: string) => {
      for (const build of ["chrome-mv3", "firefox-mv2"]) {
        mkdirSync(join(extensions, build), { recursive: true });
        writeFileSync(join(extensions, build, "manifest.json"), JSON.stringify({ version }));
      }
    },
    unprovision: () => {
      rmSync(extensions, { recursive: true, force: true });
      mkdirSync(extensions);
    },
    port: Number(new URL(app.origin).port),
    origin: app.origin,
    files: () =>
      readdirSync(root, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".pdf"))
        .sort(),
    stop: app.stop,
  };
}

async function buildExtension(engine: Engine, bucketPort: number): Promise<string> {
  const outDir = mkdtempSync(join(tmpdir(), `pdf-bucket-e2e-${engine}-`));
  const server = { host: "127.0.0.1", port: bucketPort };
  await build({
    root: repo,
    browser: engine,
    mode: "production",
    outDir,
    vite: () => ({ define: extensionDefine({ ...config, server }) }),
  });
  return join(outDir, engine === "chrome" ? "chrome-mv3" : "firefox-mv2");
}

export function manifestVersion(extension: string): string {
  return z
    .object({ version: z.string() })
    .parse(JSON.parse(readFileSync(join(extension, "manifest.json"), "utf8"))).version;
}

export function buildWithVersion(extension: string, version: string): string {
  const own = manifestVersion(extension);
  const copy = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-e2e-other-build-")),
    basename(extension),
  );
  cpSync(extension, copy, { recursive: true });
  for (const name of readdirSync(copy, { recursive: true, encoding: "utf8" })) {
    if (name.endsWith(".js") || name === "manifest.json") {
      const path = join(copy, name);
      writeFileSync(path, readFileSync(path, "utf8").replaceAll(own, version));
    }
  }
  return copy;
}

const FIREFOX_EXTENSION_UUID = "5d1c2a8e-3f47-4b6e-9a0d-7c41e2b9f613";

function launch(
  engine: Engine,
  extension: string,
  downloads: string,
  profile: string,
): Promise<Browser> {
  if (engine === "chrome") {
    mkdirSync(join(profile, "Default"));
    writeFileSync(
      join(profile, "Default", "Preferences"),
      JSON.stringify({ extensions: { ui: { developer_mode: true } } }),
    );
    return puppeteer.launch({
      browser: "chrome",
      executablePath: executable("chromium"),
      headless: true,
      enableExtensions: [extension],
      userDataDir: profile,
      defaultViewport: viewport,
      dumpio: true,
    });
  }
  return puppeteer.launch({
    browser: "firefox",
    executablePath: executable("firefox"),
    headless: true,
    defaultViewport: viewport,
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
    extraPrefsFirefox: {
      "extensions.webextensions.uuids": JSON.stringify({
        "pdf-bucket@dzackgarza.com": FIREFOX_EXTENSION_UUID,
      }),
      "browser.download.dir": downloads,
      "browser.download.folderList": 2,
      "browser.download.useDownloadDir": true,
      "browser.download.always_ask_before_handling_new_types": false,
    },
  });
}

async function extensionReady(
  engine: Engine,
  browser: Browser,
  extension: string,
  downloads: string,
): Promise<string> {
  if (engine === "chrome") {
    const target = await browser.waitForTarget(
      (candidate) => candidate.type() === "service_worker",
    );
    const worker = await target.worker();
    if (worker === null) {
      throw new Error("the extension service worker target has no worker");
    }
    const registered = async () =>
      z
        .number()
        .parse(
          await worker.evaluate(
            "chrome.declarativeNetRequest.getDynamicRules().then((rules) => rules.length)",
          ),
        );
    while ((await registered()) < pdfCaptureRules("").length) {
      await Bun.sleep(50);
    }
    const workerUrl = new URL(target.url());
    const session = await browser.target().createCDPSession();
    await session.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: downloads,
      eventsEnabled: true,
    });
    return `${workerUrl.protocol}//${workerUrl.host}`;
  }
  await browser.installExtension(extension);
  return `moz-extension://${FIREFOX_EXTENSION_UUID}`;
}

export async function subscribeToCaptures(bucketOrigin: string) {
  const response = await fetch(`${bucketOrigin}/api/events`);
  if (response.body === null) {
    throw new Error("the bucket's event stream has no body");
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  return {
    async next(): Promise<string> {
      let received = "";
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) {
          throw new Error("the bucket's event stream ended before a capture was announced");
        }
        received += chunk.value;
        const announced = /event: open-reader\ndata: (.+)\n/.exec(received)?.[1];
        if (announced !== undefined) {
          await reader.cancel();
          return OpenReaderSchema.parse(JSON.parse(announced)).reader_url;
        }
      }
    },
  };
}

export async function captureState(frame: Frame | Page, state: "stored" | "failed"): Promise<void> {
  await frame.waitForSelector(`main#capture[data-state="${state}"]`);
}

function lostItsSession(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error instanceof TargetCloseError || lostItsSession(error.cause);
}

/**
 * The capture page inside the page's frame, once it shows `state`. Chrome moves the frame to the
 * extension's process while it opens; a wait that began before the move loses its session, and
 * begins again in the frame as it is now.
 */
export async function framedCaptureState(state: "stored" | "failed"): Promise<Frame> {
  while (true) {
    const frame = await page.waitForFrame(
      (candidate) =>
        candidate.parentFrame() === page.mainFrame() &&
        (engine === "firefox" || candidate.url().startsWith(extensionOrigin)),
    );
    try {
      await captureState(frame, state);
      return frame;
    } catch (error) {
      if (!lostItsSession(error)) {
        throw error;
      }
    }
  }
}

export async function urlBecomes(page: Page, url: string): Promise<void> {
  while (page.url() !== url) {
    await Bun.sleep(50);
  }
}

let engine: Engine;
export let site: Awaited<ReturnType<typeof startFixtureSite>>;

export let bucket: Awaited<ReturnType<typeof startBucket>>;

export let browser: Browser;

export let extensionOrigin: string;

export let downloads: string;

let profile: string;

export let extension: string | null = null;

export const otherBuilds: string[] = [];

export let page: Page;

const workerConsole: string[] = [];

const pageConsole: string[] = [];

const followWorker = async (target: Target) => {
  if (target.type() !== "service_worker") {
    return;
  }
  const worker = await target.worker();
  if (worker === null) {
    return;
  }
  workerConsole.push(`[started ${target.url()}]`);
  worker.on("console", (message) => workerConsole.push(`${message.type()}: ${message.text()}`));
  worker.on("error", (error) => workerConsole.push(`error: ${String(error)}`));
};

const followPage = (tab: Page) => {
  tab.on("console", (message) =>
    pageConsole.push(`${tab.url()} ${message.type()}: ${message.text()}`),
  );
  tab.on("pageerror", (error) => pageConsole.push(`${tab.url()} pageerror: ${String(error)}`));
};

const step = async <T>(
  label: string,
  work: Promise<T>,
  state: () => Promise<string> = async () => "",
): Promise<T> => {
  const limit = 8_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), limit);
  });
  const outcome = await Promise.race([work.then((value) => ({ value })), timedOut]);
  clearTimeout(timer);
  if (outcome !== "timeout") {
    return outcome.value;
  }
  const seen = await state().catch((error: unknown) => `(unreadable: ${String(error)})`);
  throw new Error(
    [
      `step "${label}" did not finish in ${limit} ms`,
      `state: ${seen}`,
      `service workers: ${
        browser
          .targets()
          .filter((target) => target.type() === "service_worker")
          .map((target) => target.url())
          .join(", ") || "(none)"
      }`,
      "service worker console:",
      ...(workerConsole.length > 0 ? workerConsole : ["(empty)"]),
      "page console:",
      ...(pageConsole.length > 0 ? pageConsole : ["(empty)"]),
    ].join("\n"),
  );
};

export const shot = async (name: string) => {
  await page.screenshot({ path: join(screenshots, `${engine}-${name}.png`) });
};

export const shotCapturePage = async (name: string) => {
  if (engine === "chrome") {
    await shot(name);
    await page.setViewport(narrowViewport);
    await shot(`${name}-narrow`);
    await page.setViewport(viewport);
    return;
  }
  const dataUrl = z
    .string()
    .startsWith("data:image/png;base64,")
    .parse(await page.evaluate("browser.tabs.captureVisibleTab()"));
  const png = Buffer.from(dataUrl.slice("data:image/png;base64,".length), "base64");
  await Bun.write(join(screenshots, `${engine}-${name}.png`), png);
};

export const followLink = async (pagePath: string) => {
  await page.goto(`${site.origin}${pagePath}`);
  await page.click("a#pdf");
};

export const capturePageTab = async () => {
  const target = await browser.waitForTarget((candidate) =>
    candidate.url().startsWith(`${extensionOrigin}/capture.html?`),
  );
  const tab = await target.page();
  if (tab === null) {
    throw new Error("the capture page tab has no page");
  }
  return tab;
};

export const followLinkToFailure = async (pagePath: string) => {
  if (engine === "firefox") {
    await followLink(pagePath);
    await captureState(page, "failed");
    return;
  }
  const failureTab = capturePageTab();
  await followLink(pagePath);
  const tab = await failureTab;
  await captureState(tab, "failed");
  await page.close();
  page = tab;
  await page.setViewport(viewport);
};

export const captureInPlace = async (pagePath: string) => {
  const captures = await subscribeToCaptures(bucket.origin);
  await followLink(pagePath);
  const readerUrl = await captures.next();
  await page.waitForFunction(`location.href === ${JSON.stringify(`${site.origin}${pagePath}`)}`);
  return readerUrl;
};

export const openedTab = () =>
  new Promise<Page>((resolve) => {
    const opened = (target: Target) => {
      if (target.type() !== "page") {
        return;
      }
      browser.off("targetcreated", opened);
      void target.page().then((tab) => {
        if (tab === null) {
          throw new Error("the tab the link opened has no page");
        }
        resolve(tab);
      });
    };
    browser.on("targetcreated", opened);
  });

export const tabGone = async (tab: Page) => {
  if (engine === "chrome" || tab.isClosed()) {
    return tab.isClosed();
  }
  return tab.evaluate("1").then(
    () => false,
    (error: unknown) => {
      if (error instanceof ProtocolError) {
        return true;
      }
      throw error;
    },
  );
};

const documentUrl = async () => z.string().parse(await page.evaluate("location.href"));

const scriptNavigate = async (url: string) => {
  await page.evaluate(`location.assign(${JSON.stringify(url)})`);
  while ((await documentUrl()) !== url) {
    await Bun.sleep(50);
  }
};

export const openStatus = async (state: "ready" | "unreachable" | "stale" | "checking") => {
  const status = `${extensionOrigin}/popup.html`;
  if (engine === "chrome") {
    await step("status page load", page.goto(status), async () => page.url());
    await step(
      `${state} status page`,
      page.waitForSelector(`#connection[data-state="${state}"]`, {
        timeout: 0,
      }),
      async () =>
        z
          .string()
          .parse(
            await page.evaluate(
              "`data-state=${document.querySelector('#connection')?.dataset.state} text=${document.querySelector('#connection')?.textContent}`",
            ),
          ),
    );
    return;
  }
  if (!(await documentUrl()).startsWith(extensionOrigin)) {
    await scriptNavigate(`${extensionOrigin}/capture.html`);
  }
  await scriptNavigate(status);
  await page.waitForSelector(`#connection[data-state="${state}"]`);
};

export const flipCaptureSwitch = async () => {
  await page.$eval("#capture-enabled", (box) => {
    if (box instanceof HTMLInputElement) {
      box.click();
    }
  });
};

export const text = async (selector: string) =>
  z.string().parse(await page.$eval(selector, (node) => node.textContent));

export const badge = async () =>
  z
    .string()
    .parse(
      await page.evaluate(
        engine === "chrome"
          ? "chrome.action.getBadgeText({})"
          : "browser.browserAction.getBadgeText({})",
      ),
    );

export const badgeBecomes = async (expected: string) => {
  while ((await badge()) !== expected) {
    await Bun.sleep(50);
  }
};

export const toolbarTitle = async () =>
  z
    .string()
    .parse(
      await page.evaluate(
        engine === "chrome" ? "chrome.action.getTitle({})" : "browser.browserAction.getTitle({})",
      ),
    );

export const details = async () =>
  z
    .record(z.string(), z.string())
    .parse(
      await page.$$eval("#connection-details dt", (terms) =>
        Object.fromEntries(
          terms.map((term) => [term.textContent, term.nextElementSibling?.textContent]),
        ),
      ),
    );

export const chromeReloadedFor = async (version: string) => {
  await openStatus("ready");
  await page.evaluate(`chrome.storage.local.set({ reloadedFor: ${JSON.stringify(version)} })`);
};

export const provenance = async (key: string) =>
  (await listItems(bucket.root, [key]))[0]?.provenance;

export const served = () => site.requests.map((request) => `${request.method} ${request.path}`);

export const statusPageReloadsChromeExtension = async () => {
  const restarted = new Promise<void>((resolve) => {
    const started = (target: Target) => {
      if (target.type() === "service_worker") {
        browser.off("targetcreated", started);
        resolve();
      }
    };
    browser.on("targetcreated", started);
  });
  const session = await browser.target().createCDPSession();
  await session.send("Target.createTarget", {
    url: `${extensionOrigin}/popup.html`,
  });
  await step("extension reload", restarted);
  await session.detach();
};

export const replaceLoadedBuild = async (build: string) => {
  if (engine === "firefox") {
    await browser.installExtension(build);
    page = await browser.newPage();
    return;
  }
  await page.goto("about:blank");
  cpSync(build, extension ?? "", { recursive: true });
  await statusPageReloadsChromeExtension();
};

export const loadedVersion = async () =>
  z
    .string()
    .parse(
      await page.evaluate(
        engine === "chrome"
          ? "chrome.runtime.getManifest().version"
          : "browser.runtime.getManifest().version",
      ),
    );

export function captureBrowser(selected: Engine) {
  setDefaultTimeout(30_000);

  beforeAll(async () => {
    engine = selected;
    extension = null;
    otherBuilds.length = 0;
    workerConsole.length = 0;
    pageConsole.length = 0;
    mkdirSync(screenshots, { recursive: true });
    site = await startFixtureSite();
    bucket = await startBucket();
    extension = await buildExtension(engine, bucket.port);
    downloads = mkdtempSync(join(tmpdir(), "pdf-bucket-e2e-downloads-"));
    profile = mkdtempSync(join(tmpdir(), "pdf-bucket-e2e-profile-"));
    browser = await launch(engine, extension, downloads, profile);
    extensionOrigin = await extensionReady(engine, browser, extension, downloads);
    page = await browser.newPage();
    if (engine === "chrome") {
      await Promise.all(browser.targets().map(followWorker));
      browser.on("targetcreated", (target: Target) => void followWorker(target));
      followPage(page);
    }
  }, 60_000);

  afterAll(async () => {
    site.stop();
    await bucket.stop();
    await browser.close();
    rmSync(downloads, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true });
    rmSync(bucket.extensions, { recursive: true, force: true });
    for (const build of otherBuilds) {
      rmSync(dirname(build), { recursive: true, force: true });
    }
    if (extension !== null) {
      rmSync(dirname(extension), { recursive: true, force: true });
    }
  });
}
