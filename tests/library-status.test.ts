import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { HTTPRequest } from "puppeteer-core";
import { CaptureResponseSchema } from "../src/contract/capture";
import { REPO_ROOT } from "../src/contract/config";
import { LibraryPayloadSchema } from "../src/contract/library";
import { closedPortUrl, EXTRACTIONS_MANIFEST, serveBucket } from "./bucket";
import {
  bucket,
  byRole,
  fixture,
  fixtures,
  libraryWindow,
  menuItem,
  openLibrary,
  openRoot,
  page,
  published,
  row,
  serveAgain,
  served,
  shot,
  shows,
  startBucket,
  viewport,
} from "./library-window";

libraryWindow();

test("a failure that a notice of the library shows is an error on the page's console", async () => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  await openRoot();
  const form = new FormData();
  form.set("pdf", new File([fixture("linked-notes.pdf")], "linked-notes.pdf"));
  form.set("pdf_url", published("/~author/linked-notes.pdf"));
  form.set("title_hint", "Linked notes");
  const captured = await fetch(`${bucket.origin}/capture-bytes`, { method: "POST", body: form });
  expect(captured.status).toBe(200);
  const { key } = CaptureResponseSchema.parse(await captured.json());
  const shown = await page.waitForSelector(
    `[role="alert"] span::-p-text(Retrieve metadata for ${key}: )`,
  );
  if (shown === null) {
    throw new Error("the library shows no notice");
  }
  expect(errors).toContain(await shown.evaluate((element) => element.textContent));
});

test("Guess Metadata in the menu of a row outside the checked rows guesses that row; in a checked row, every checked row", async () => {
  const guessed: string[] = [];
  const answerGuess = (request: HTTPRequest) => {
    const guess = /^\/api\/items\/([^/]+)\/guess-metadata$/.exec(new URL(request.url()).pathname);
    if (guess === null) {
      void request.continue();
      return;
    }
    guessed.push(decodeURIComponent(guess[1] ?? ""));
    void request.respond({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          kind: "metadata_guess_failed",
          message: "no model answers in this test",
        },
      }),
    });
  };
  const guessFrom = async (key: string) => {
    guessed.length = 0;
    await page.click(row(key), { button: "right" });
    await (await menuItem("Guess Metadata")).click();
    await shows('[role="alert"]', "no model answers in this test");
    await (await byRole("button", "Dismiss")).click();
    return [...guessed];
  };
  await openLibrary();
  await page.setRequestInterception(true);
  page.on("request", answerGuess);
  try {
    for (const key of ["problems", "lattices"]) {
      await page.click(`${row(key)} input[type="checkbox"]`);
    }
    await page.waitForSelector("::-p-text(2 selected)");

    expect(await guessFrom("reading")).toEqual(["reading"]);
    expect((await guessFrom("problems")).sort()).toEqual(["lattices", "problems"]);
  } finally {
    page.off("request", answerGuess);
    await page.setRequestInterception(false);
  }
});

test("Import URL and Add Folder in the toolbar add PDFs to the library", async () => {
  served.set(
    "/~author/imported.pdf",
    new Uint8Array(readFileSync(join(fixtures, "long-notes.pdf"))),
  );
  await openLibrary();
  await page.click('button[aria-label="Import URL"]');
  await page.type('[role="dialog"] input', published("/~author/imported.pdf"));
  await shot("dialog-import-url");
  await page.keyboard.press("Enter");
  await page.waitForSelector(row("imported"));
  await page.waitForFunction(() => document.querySelector('[role="dialog"]') === null);

  const folder = mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-folder-"));
  writeFileSync(
    join(folder, "folder notes.pdf"),
    new Uint8Array([
      ...fixture("problem-set.pdf"),
      ...new TextEncoder().encode("% the folder copy\n"),
    ]),
  );
  await page.click('button[aria-label="Add Folder"]');
  await page.type('[role="dialog"] input', folder);
  await page.keyboard.press("Enter");
  await page.waitForSelector(row("folder notes"));
  await shot("library-imported");
  const payload = LibraryPayloadSchema.parse(
    await (await fetch(`${bucket.origin}/api/library`)).json(),
  );
  const added = payload.items.find((item) => item.id === "folder notes");
  expect(added?.provenance.pdf_url).toBe(pathToFileURL(join(folder, "folder notes.pdf")).href);
});

test("a tag added by another window shows in the open library without a reload", async () => {
  await openLibrary();
  const response = await fetch(`${bucket.origin}/api/bulk/tags`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      keys: ["outlined"],
      add: ["from elsewhere"],
      remove: [],
    }),
  });
  expect(response.status).toBe(200);
  await shows(row("outlined"), "from elsewhere");
});

test("the library is titled Math PDF Reader, and an action it refuses, answers without its error document, or does not answer names Math PDF Reader", async () => {
  const downed = await startBucket();
  await page.goto(`${downed.origin}/`);
  await page.waitForSelector(row("lattices"));
  expect(await page.title()).toBe("Math PDF Reader");
  const verifyAll = async () => {
    await page.keyboard.down("Control");
    await page.keyboard.down("Shift");
    await page.keyboard.press("p");
    await page.keyboard.up("Shift");
    await page.keyboard.up("Control");
    await page.keyboard.type("Verify All Sources");
    await page.keyboard.press("Enter");
  };
  let answer: "refusal" | "proxy" = "refusal";
  const answerVerify = (request: HTTPRequest) => {
    if (!new URL(request.url()).pathname.endsWith("/verify")) {
      void request.continue();
      return;
    }
    void request.respond(
      answer === "refusal"
        ? {
            status: 502,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                kind: "metadata_guess_failed",
                message: "the test refuses",
              },
            }),
          }
        : { status: 502, contentType: "text/plain", body: "Bad gateway" },
    );
  };
  await page.setRequestInterception(true);
  page.on("request", answerVerify);
  const alertHeading = async () =>
    (await page.waitForSelector('[role="alert"] strong'))?.evaluate(
      (heading) => heading.textContent,
    );
  try {
    await verifyAll();
    expect(await alertHeading()).toBe("Math PDF Reader refused");
    await (await byRole("button", "Dismiss")).click();
    await page.waitForSelector('[role="alert"]', { hidden: true });
    answer = "proxy";
    await verifyAll();
    expect(await alertHeading()).toBe("Math PDF Reader answered HTTP 502");
    await (await byRole("button", "Dismiss")).click();
    await page.waitForSelector('[role="alert"]', { hidden: true });
  } finally {
    page.off("request", answerVerify);
    await page.setRequestInterception(false);
  }
  await downed.stop();
  await verifyAll();
  expect(await alertHeading()).toBe("Math PDF Reader did not answer");
  await shot("action-bucket-down");
});

test("a refused index export names the command that forgets an item", async () => {
  const lost = await startBucket();
  try {
    await page.goto(`${lost.origin}/`);
    await page.waitForSelector(row("lattices"));
    const folder = join(lost.root, "problems");
    const pdf = readdirSync(folder).find((name) => name.endsWith(".pdf"));
    if (pdf === undefined) {
      throw new Error("problems holds no PDF");
    }
    rmSync(join(folder, pdf));
    await fetch(`${lost.origin}/api/bulk/tags`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keys: ["lattices"], add: ["codes"], remove: [] }),
    });

    const refused = await page.waitForSelector(
      '[role="status"][aria-label^="The index export is not updated"]',
    );
    expect(await refused?.evaluate((status) => status.textContent)).toBe(
      "The index export is not updated: it lists problems, whose PDFs are gone. Rebuild them from Needs Re-fetch, or forget them with `just forget <key>`.",
    );
  } finally {
    await lost.stop();
  }
});

test("Settings and the status bar say whether the app build is current, old, or its rebuild failed, and which extension builds the app offers", async () => {
  const appBuild = mkdtempSync(join(tmpdir(), "pdf-bucket-app-build-"));
  const extensions = mkdtempSync(join(tmpdir(), "pdf-bucket-extensions-"));
  mkdirSync(join(extensions, "chrome-mv3"));
  writeFileSync(join(extensions, "chrome-mv3/manifest.json"), JSON.stringify({ version: "1.2.3" }));
  const stamp = join(appBuild, "source-fingerprint");
  writeFileSync(
    stamp,
    Bun.spawnSync([join(REPO_ROOT, "scripts/source-fingerprint")], {
      env: process.env,
    })
      .stdout.toString()
      .trim(),
  );
  const app = await serveBucket({
    root: mkdtempSync(join(tmpdir(), "pdf-bucket-app-build-root-")),
    zoteroUrl: closedPortUrl(),
    extractionsManifest: EXTRACTIONS_MANIFEST,
    extensions,
    appBuild,
  });
  const appBuildRow = () =>
    page.$$eval("dl > div", (rows) =>
      Object.fromEntries(
        rows.map((row) => [
          row.querySelector("dt")?.textContent,
          row.querySelector("dd")?.textContent,
        ]),
      ),
    );
  const shown = (text: string) =>
    page.waitForFunction(
      (expected) =>
        [...document.querySelectorAll("dl > div")].some(
          (row) =>
            row.querySelector("dt")?.textContent === "App build" &&
            row.querySelector("dd")?.textContent === expected,
        ),
      {},
      text,
    );
  const indicator = () =>
    page.$$eval(
      'footer [role="status"][aria-label^="Old build"], footer [role="status"][aria-label^="Rebuild failed"]',
      (found) => found.map((status) => [status.getAttribute("aria-label"), status.textContent]),
    );
  const refocus = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  try {
    await page.goto(`${app.origin}/#/settings`);
    await shown("Current: built from the source as it is now");
    const rows = await appBuildRow();
    expect(rows["Chrome extension"]).toBe("1.2.3");
    expect(rows["Firefox extension"]).toBe(
      "None: Math PDF Reader offers no build of this extension",
    );
    expect(await indicator()).toEqual([]);

    writeFileSync(stamp, "0".repeat(64));
    const hourAgo = new Date(Date.now() - 3_600_000);
    utimesSync(stamp, hourAgo, hourAgo);
    await refocus();
    const old =
      "Old build: the source changed after this build. Quit Math PDF Reader and open it again to rebuild.";
    await shown(old);
    expect(await indicator()).toEqual([[old, "Old build"]]);

    writeFileSync(join(appBuild, "rebuild.log"), "the build stopped\n");
    writeFileSync(join(appBuild, "rebuild-failure"), "3\n");
    await refocus();
    const failed = `Rebuild failed (exit 3): this window runs the previous build. The rebuild's output is in ${join(appBuild, "rebuild.log")}.`;
    await shown(failed);
    expect(await indicator()).toEqual([[failed, "Rebuild failed"]]);
    await shot("settings-rebuild-failed");
  } finally {
    await app.stop();
  }
});

test("the window's failure page says Math PDF Reader is not serving, with the reason", async () => {
  const failure = pathToFileURL(join(import.meta.dir, "..", "desktop/src/index.html"));
  failure.hash = encodeURIComponent(
    "Math PDF Reader could not serve http://127.0.0.1:8770: Address in use.",
  );
  await page.goto(failure.href);

  expect(await page.title()).toBe("Math PDF Reader");
  expect(await page.$eval("#failure h1", (heading) => heading.textContent)).toBe(
    "Math PDF Reader is not serving",
  );
  expect(await page.$eval("#report", (report) => report.textContent)).toBe(
    "Math PDF Reader could not serve http://127.0.0.1:8770: Address in use.",
  );
});

test("the library at a narrow width", async () => {
  await openLibrary();
  await page.click(row("lattices"));
  await page.setViewport({ width: 800, height: 900 });
  await shot("library-narrow");
  await page.setViewport(viewport);
  await shot("library");
});

test("a failed library load shows the alert with Reload; an empty library says No PDFs yet with no alert", async () => {
  let failing = true;
  const failLoad = (request: HTTPRequest) => {
    if (failing && new URL(request.url()).pathname === "/api/library") {
      void request.respond({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          error: { kind: "internal", message: "the store is unreadable in this test" },
        }),
      });
      return;
    }
    void request.continue();
  };
  await page.setRequestInterception(true);
  page.on("request", failLoad);
  try {
    await page.goto(`${bucket.origin}/`);
    await shows('[role="alert"] h1', "The library could not be loaded");
    await shot("library-load-failed");
    failing = false;
    await (await byRole("button", "Reload the library")).click();
    await page.waitForSelector(row("lattices"));
    expect(await page.$('[role="alert"]')).toBeNull();
  } finally {
    page.off("request", failLoad);
    await page.setRequestInterception(false);
  }

  await bucket.stop();
  rmSync(bucket.root, { recursive: true, force: true });
  rmSync(dirname(bucket.indexExport), { recursive: true, force: true });
  await serveAgain(
    mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-")),
    join(mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-export-")), "index.json"),
  );
  await page.goto(`${bucket.origin}/`);
  await shows("main", "No PDFs yet");
  expect(await page.$('[role="alert"]')).toBeNull();
  await shot("library-empty");
});
