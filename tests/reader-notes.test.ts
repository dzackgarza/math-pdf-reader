import { expect, test } from "bun:test";
import type { Dialog, HTTPRequest } from "puppeteer-core";
import { CaptureResponseSchema } from "../src/contract/capture";
import {
  bucket,
  firstPageCorner,
  fixture,
  inViewer,
  leaveReader,
  libraryWindow,
  notesOnFirstPage,
  page,
  published,
  readerButton,
  readerLoaded,
  shot,
  writeNote,
} from "./library-window";

libraryWindow();

test("a text note written on a page in the reader is saved into the PDF and is there after a reload", async () => {
  await page.goto(`${bucket.origin}/read/problems`);
  await readerLoaded("problems");
  const note = `Checked the Hasse–Minkowski step ${Date.now()}`;
  await writeNote("problems", note);
  await shot("reader-annotated");
  await page.click(readerButton("problems", "library"));
  await page.waitForSelector("nav a");

  await page.goto(`${bucket.origin}/read/problems`);
  expect(await notesOnFirstPage("problems")).toContain(note);
});

const captureCopy = async (name: string, title: string) => {
  const form = new FormData();
  const bytes = new Uint8Array([
    ...fixture("problem-set.pdf"),
    ...new TextEncoder().encode(`% ${name}\n`),
  ]);
  form.set("pdf", new File([bytes], `${name}.pdf`));
  form.set("pdf_url", published(`/~author/${name}.pdf`));
  form.set("title_hint", title);
  const captured = await fetch(`${bucket.origin}/capture-bytes`, { method: "POST", body: form });
  expect(captured.status).toBe(200);
  return CaptureResponseSchema.parse(await captured.json()).key;
};

const pickNote = async (key: string, down: number, clicks: 1 | 2) => {
  await page.click(inViewer(key, '[data-epdf-i="annotate-mode"] button'));
  await page.keyboard.press("Escape");
  const corner = await firstPageCorner(key);
  await page.mouse.click(corner.x + 128, corner.y + down + 6, { count: clicks });
};

test("a text note edited in the reader keeps its new text, and not the old, after a reload", async () => {
  const key = await captureCopy("edited-note", "A note to edit");
  try {
    await page.goto(`${bucket.origin}/read/${key}`);
    await readerLoaded(key);
    const before = `Before the edit ${Date.now()}`;
    await writeNote(key, before, 200);
    await leaveReader(key);

    await page.goto(`${bucket.origin}/read/${key}`);
    await readerLoaded(key);
    expect(await notesOnFirstPage(key)).toContain(before);
    const after = `After the edit ${Date.now()}`;
    await pickNote(key, 200, 2);
    await page.waitForSelector(inViewer(key, '[contenteditable="true"]'), { timeout: 5000 });
    await page.keyboard.down("Control");
    await page.keyboard.press("a");
    await page.keyboard.up("Control");
    await page.keyboard.type(after);
    await page.keyboard.press("Escape");
    await shot("reader-note-edited");
    await leaveReader(key);

    await page.goto(`${bucket.origin}/read/${key}`);
    const notes = await notesOnFirstPage(key);
    expect(notes).toContain(after);
    expect(notes).not.toContain(before);
  } finally {
    await fetch(`${bucket.origin}/api/items/${key}`, { method: "DELETE" });
  }
}, 60_000);

test("a text note deleted in the reader is gone from the PDF after a reload", async () => {
  const key = await captureCopy("deleted-note", "A note to delete");
  try {
    await page.goto(`${bucket.origin}/read/${key}`);
    await readerLoaded(key);
    const note = `To be deleted ${Date.now()}`;
    await writeNote(key, note, 200);
    await leaveReader(key);

    await page.goto(`${bucket.origin}/read/${key}`);
    expect(await notesOnFirstPage(key)).toContain(note);
    await pickNote(key, 200, 1);
    await page.keyboard.press("Delete");
    await shot("reader-note-deleted");
    await leaveReader(key);

    await page.goto(`${bucket.origin}/read/${key}`);
    expect(await notesOnFirstPage(key)).not.toContain(note);
  } finally {
    await fetch(`${bucket.origin}/api/items/${key}`, { method: "DELETE" });
  }
}, 60_000);

test("leaving the reader page at once after a note is written asks first, and the note is then saved", async () => {
  const key = await captureCopy("left-at-once", "A note left at once");
  const dialogs: string[] = [];
  const answer = (dialog: Dialog) => {
    dialogs.push(dialog.type());
    void dialog.dismiss();
  };
  page.on("dialog", answer);
  try {
    await page.goto(`${bucket.origin}/read/${key}`);
    await readerLoaded(key);
    const note = `Written just before leaving ${Date.now()}`;
    await writeNote(key, note, 200);
    await page.evaluate(() => {
      location.href = "/";
    });
    await page
      .waitForFunction(() => window.location.pathname === "/", { timeout: 3000 })
      .catch(() => undefined);
    expect(dialogs).toEqual(["beforeunload"]);
    await leaveReader(key);
    await page.goto(`${bucket.origin}/read/${key}`);
    expect(await notesOnFirstPage(key)).toContain(note);
  } finally {
    page.off("dialog", answer);
    await fetch(`${bucket.origin}/api/items/${key}`, { method: "DELETE" });
  }
}, 60_000);

test("leaving the reader page while a note is still being saved asks first, and once it is saved leaves at once", async () => {
  await page.goto(`${bucket.origin}/read/lattices`);
  await readerLoaded("lattices");
  const held: HTTPRequest[] = [];
  let holding = true;
  let saving = () => {};
  const started = new Promise<void>((resolve) => {
    saving = resolve;
  });
  let inFlight = 0;
  const isSave = (request: HTTPRequest) =>
    request.method() === "PUT" && request.url().endsWith("/api/items/lattices/pdf");
  const ended = (request: HTTPRequest) => {
    if (isSave(request)) {
      inFlight -= 1;
    }
  };
  const hold = (request: HTTPRequest) => {
    if (isSave(request)) {
      inFlight += 1;
    }
    if (holding && isSave(request)) {
      held.push(request);
      saving();
      return;
    }
    void request.continue();
  };
  const dialogs: string[] = [];
  const answer = (dialog: Dialog) => {
    dialogs.push(dialog.type());
    void dialog.dismiss();
  };
  page.on("dialog", answer);
  await page.setRequestInterception(true);
  page.on("request", hold);
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);
  try {
    await writeNote("lattices", `A note on leaving ${Date.now()}`, 480);
    await started;
    const asked = new Promise<void>((resolve) => page.once("dialog", () => resolve()));
    await page.evaluate(() => {
      location.href = "/";
    });
    await asked;
    expect(dialogs).toEqual(["beforeunload"]);
    expect(new URL(page.url()).pathname).toBe("/read/lattices");

    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/items/lattices/pdf") && response.request().method() === "PUT",
    );
    holding = false;
    for (const request of held.splice(0)) {
      await request.continue();
    }
    expect((await saved).status()).toBe(200);
    for (let quiet = 0; quiet < 4; quiet = inFlight === 0 ? quiet + 1 : 0) {
      await new Promise((resolve) => setTimeout(resolve, 125));
    }
    await page.evaluate(() => {
      location.href = "/";
    });
    await page.waitForSelector("nav a");
    expect(dialogs).toEqual(["beforeunload"]);
  } finally {
    page.off("request", hold);
    page.off("requestfinished", ended);
    page.off("requestfailed", ended);
    page.off("dialog", answer);
    await page.setRequestInterception(false);
  }
});
