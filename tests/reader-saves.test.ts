import { expect, test } from "bun:test";
import { chmodSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type {
  DocumentManagerPlugin,
  EmbedPdfContainer,
  ScrollPlugin,
} from "@embedpdf/react-pdf-viewer";
import { LibraryPayloadSchema } from "../src/contract/library";
import {
  bucket,
  libraryWindow,
  notesOnFirstPage,
  openLibrary,
  openNewPage,
  openTabKeys,
  page,
  pressInDialog,
  readerButton,
  readerLoaded,
  readerOf,
  row,
  screenshots,
  sha256,
  shot,
  shownReader,
  shows,
  tab,
  viewerOf,
  writeNote,
} from "./library-window";

libraryWindow();

const quitOutcome = () =>
  page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const pending: Promise<void>[] = [];
        window.dispatchEvent(
          new CustomEvent("pdf-bucket-quit", {
            detail: {
              waitUntil: (settled: Promise<void>) => pending.push(settled),
            },
          }),
        );
        Promise.all(pending).then(
          () => resolve("settled"),
          () => resolve("failed"),
        );
      }),
  );

test("closing a PDF's tab right after a note is written saves the note into the PDF first", async () => {
  console.info("reader note-close test", { stage: "open-library" });
  await openLibrary();
  await page.click(row("outlined"), { count: 2 });
  console.info("reader note-close test", { stage: "wait-reader" });
  await shownReader("outlined");
  const note = `Closed at once ${Date.now()}`;
  console.info("reader note-close test", { stage: "write-note" });
  await writeNote("outlined", note);
  console.info("reader note-close test", { stage: "close-tab" });
  await page.click(`${tab("outlined")} button[aria-label^="Close"]`);
  console.info("reader note-close test", { stage: "wait-library" });
  await page
    .waitForSelector(row("outlined"), { visible: true, timeout: 15_000 })
    .catch(async () => {
      const shown = await page.evaluate(() => ({
        tabs: [...document.querySelectorAll("[data-tab-key]")].map((element) => element.outerHTML),
        dialogs: [...document.querySelectorAll('[role="alertdialog"], [role="alert"]')].map(
          (element) => element.textContent,
        ),
      }));
      throw new Error(`closing the tab did not show the library: ${JSON.stringify(shown)}`);
    });
  expect(await openTabKeys()).toEqual([]);
  console.info("reader note-close test", { stage: "tab-closed" });

  await page.goto(`${bucket.origin}/read/outlined`);
  console.info("reader note-close test", { stage: "standalone-opened" });
  await readerLoaded("outlined");
  console.info(
    "reader note-close reopened state",
    await page.evaluate(async (css) => {
      const viewer = document.querySelector<EmbedPdfContainer>(css);
      const registry = await viewer?.registry;
      const documents = registry?.getPlugin<DocumentManagerPlugin>("document-manager")?.provides();
      const scroll = registry?.getPlugin<ScrollPlugin>("scroll")?.provides();
      const active = documents?.getActiveDocumentId();
      return {
        active,
        order: documents?.getDocumentOrder(),
        visibility:
          active === undefined || active === null
            ? null
            : scroll?.forDocument(active).getMetrics().pageVisibilityMetrics,
        images: viewer?.shadowRoot?.querySelectorAll(
          'div[style*="transform-origin"][style*="background-color"] img',
        ).length,
      };
    }, viewerOf("outlined")),
  );
  expect(await notesOnFirstPage("outlined")).toContain(note);
  console.info("reader note-close test", { stage: "note-found" });
});

test("a note saved over a PDF changed elsewhere shows the conflict, and closing its tab asks first until the copy is saved over it", async () => {
  await openLibrary();
  await page.click(row("reading"), { count: 2 });
  await shownReader("reading");
  const stored = await fetch(`${bucket.origin}/pdf/reading.pdf`);
  const tag = stored.headers.get("ETag");
  if (tag === null) {
    throw new Error("the stored PDF carries no entity tag");
  }
  const elsewhere = new Uint8Array([
    ...new Uint8Array(await stored.arrayBuffer()),
    ...new TextEncoder().encode("\n% saved in another window\n"),
  ]);
  const other = await fetch(`${bucket.origin}/api/items/reading/pdf`, {
    method: "PUT",
    headers: { "Content-Type": "application/pdf", "If-Match": tag },
    body: elsewhere,
  });
  expect(other.status).toBe(200);

  const refused = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/items/reading/pdf") && response.request().method() === "PUT",
  );
  const note = `Written over a stale PDF ${Date.now()}`;
  await writeNote("reading", note);
  expect((await refused).status()).toBe(412);
  const conflict = `${readerOf("reading")} [role="alert"]`;
  await page.waitForSelector(conflict, { visible: true });
  await shot("reader-save-conflict");

  await page.click(`${tab("reading")} button[aria-label^="Close"]`);
  const ask = await page.waitForSelector('[role="alertdialog"]', {
    visible: true,
  });
  expect(await ask?.evaluate((element) => element.textContent)).toContain("changed elsewhere");
  await pressInDialog("Cancel");
  await page.waitForSelector('[role="alertdialog"]', { hidden: true });
  await page.waitForSelector(`${tab("reading")}[data-state="active"]`);
  expect(await openTabKeys()).toContain("reading");
  expect(await quitOutcome()).toBe("failed");

  const kept = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/items/reading/pdf") && response.request().method() === "PUT",
  );
  await page.click(`${conflict} button::-p-text(Save my copy over it)`);
  expect((await kept).status()).toBe(200);
  await page.waitForSelector(conflict, { hidden: true });
  expect(await quitOutcome()).toBe("settled");
  await page.click(`${tab("reading")} button[aria-label^="Close"]`);
  await page.waitForFunction(`!document.querySelector('${tab("reading")}')`);

  await page.goto(`${bucket.origin}/read/reading`);
  expect(await notesOnFirstPage("reading")).toContain(note);
});

test("a failed annotation save still warns before leaving the reader page", async () => {
  await page.goto(`${bucket.origin}/read/lattices`);
  await readerLoaded("lattices");
  const path = join(bucket.root, "lattices", "lattices.pdf");
  const original = sha256(readFileSync(path));
  const mode = statSync(bucket.root).mode;
  await page.tracing.start({
    path: join(screenshots, "reader-failed-save.trace.json"),
    screenshots: true,
  });
  chmodSync(bucket.root, 0o500);
  try {
    const failed = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/items/lattices/pdf") && response.request().method() === "PUT",
    );
    await writeNote("lattices", "This note must survive a failed save", 480);
    expect((await failed).status()).toBe(500);
    await shows(readerOf("lattices"), "Not saved:");
    expect(sha256(readFileSync(path))).toBe(original);
    await shot("reader-failed-save");

    const outcome = new Promise<string>((resolve) => {
      page.once("dialog", (dialog) => {
        void dialog.dismiss().then(() => resolve(dialog.type()));
      });
      page.once("load", () => resolve("navigated"));
    });
    await page.evaluate(() => {
      location.href = "/";
    });
    const decision = await outcome;
    await shot("reader-failed-save-after-leaving");
    expect(decision).toBe("beforeunload");
    expect(new URL(page.url()).pathname).toBe("/read/lattices");
  } finally {
    chmodSync(bucket.root, mode);
    await page.tracing.stop();
    await page.close();
    await openNewPage();
  }
});

test("saving my copy can recover after another save changes an already conflicting PDF", async () => {
  await page.goto(`${bucket.origin}/read/reading`);
  await readerLoaded("reading");
  await page.tracing.start({
    path: join(screenshots, "reader-repeated-conflict.trace.json"),
    screenshots: true,
  });
  const saveElsewhere = async (comment: string) => {
    const stored = await fetch(`${bucket.origin}/pdf/reading.pdf`);
    const tag = stored.headers.get("ETag");
    if (tag === null) {
      throw new Error("the stored PDF carries no entity tag");
    }
    const response = await fetch(`${bucket.origin}/api/items/reading/pdf`, {
      method: "PUT",
      headers: { "Content-Type": "application/pdf", "If-Match": tag },
      body: new Uint8Array([
        ...new Uint8Array(await stored.arrayBuffer()),
        ...new TextEncoder().encode(`\n% ${comment}\n`),
      ]),
    });
    expect(response.status).toBe(200);
  };
  const nextSave = () =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/items/reading/pdf") && response.request().method() === "PUT",
    );
  try {
    await saveElsewhere("first external save");
    const refused = nextSave();
    const note = `Keep this note through repeated conflicts ${Date.now()}`;
    await writeNote("reading", note, 360);
    expect((await refused).status()).toBe(412);
    const button = `${readerOf("reading")} [role="alert"] button::-p-text(Save my copy over it)`;
    await page.waitForSelector(button, { visible: true });
    await saveElsewhere("second external save while the conflict is shown");

    const changedAgain = nextSave();
    await page.click(button);
    expect((await changedAgain).status()).toBe(412);
    await shows(readerOf("reading"), "Not saved:");
    await shot("reader-repeated-conflict");
    const kept = nextSave();
    await page.click(button);
    expect((await kept).status()).toBe(200);
    await page.waitForSelector(button, { hidden: true });
    await page.reload();
    expect(await notesOnFirstPage("reading")).toContain(note);
    await shot("reader-repeated-conflict-saved");
  } finally {
    await page.tracing.stop();
    await page.close();
    await openNewPage();
  }
});

test("a note saved after a metadata write to the open PDF keeps that metadata, and the next save is taken too", async () => {
  const saved = () =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/items/lattices/pdf") && response.request().method() === "PUT",
    );
  await page.goto(`${bucket.origin}/read/lattices`);
  await readerLoaded("lattices");
  const title = `Retitled while open ${Date.now()}`;
  const edited = await fetch(`${bucket.origin}/api/items/lattices/metadata`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title,
      authors: ["Ada Researcher"],
      year: 2024,
      abstract: null,
    }),
  });
  expect(edited.status).toBe(200);

  const first = `Saved over new metadata ${Date.now()}`;
  const firstSave = saved();
  await writeNote("lattices", first);
  expect((await firstSave).status()).toBe(200);
  const second = `Saved after the rebase ${Date.now()}`;
  const secondSave = saved();
  await writeNote("lattices", second, 320);
  expect((await secondSave).status()).toBe(200);
  await page.click(readerButton("lattices", "library"));
  await page.waitForSelector("nav a");

  await page.goto(`${bucket.origin}/read/lattices`);
  const notes = await notesOnFirstPage("lattices");
  expect(notes).toContain(first);
  expect(notes).toContain(second);
  const payload = LibraryPayloadSchema.parse(
    await (await fetch(`${bucket.origin}/api/library`)).json(),
  );
  expect(payload.items.find((item) => item.id === "lattices")).toMatchObject({
    title,
    authors: ["Ada Researcher"],
    year: 2024,
  });
});
