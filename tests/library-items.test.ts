import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CaptureResponseSchema } from "../src/contract/capture";
import { LibraryPayloadSchema } from "../src/contract/library";
import {
  api,
  bucket,
  byRole,
  fileInto,
  fixture,
  libraryWindow,
  menuItem,
  openLibrary,
  openTabKeys,
  organization,
  page,
  published,
  row,
  rowKeys,
  sha256,
  shot,
  shownReader,
  shows,
  tab,
  viewport,
} from "./library-window";
import { SCRATCH_DATA_HOME } from "./preload";

libraryWindow();

const typeInDialogOfMenu = async (text: string) => {
  const input = '[role="dialog"] input';
  await page.waitForFunction(() => document.querySelector('[role="menu"]') === null);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  await page.waitForFunction((css) => document.activeElement?.matches(css) === true, {}, input);
  await page.type(input, text);
};

test("typing a new collection name in the details files the item into that new collection", async () => {
  await openLibrary();
  await page.click(row("lattices"));
  await page.click('button[aria-label="Add to collection"]');
  await page.type('input[aria-label="Collection"]', "Birational geometry");
  await shot("details-new-collection");
  await page.keyboard.press("Enter");
  await shows("aside", "Birational geometry");
  await shot("details-filed");

  const org = await organization();
  const created = org.collections.filter((collection) => collection.name === "Birational geometry");
  expect(org.items.lattices?.collections).toEqual(created.map((collection) => collection.id));
  expect(created).toHaveLength(1);
});

test("the details pane edits bibliographic metadata and shows the saved values after reload", async () => {
  const form = new FormData();
  const bytes = new Uint8Array([
    ...fixture("lecture-notes.pdf"),
    ...new TextEncoder().encode("% metadata editor fixture\n"),
  ]);
  form.set("pdf", new File([bytes], "manual-edit.pdf"));
  form.set("pdf_url", published("/~author/manual-edit.pdf"));
  form.set("title_hint", "Download PDF");
  const response = await fetch(`${bucket.origin}/capture-bytes`, {
    method: "POST",
    body: form,
  });
  expect(response.status).toBe(200);
  const captured = CaptureResponseSchema.parse(await response.json());
  expect(captured.key).toBe("manual-edit");
  try {
    await openLibrary();
    await page.click(row(captured.key));
    await page.click('button[aria-label="Edit metadata"]');
    await page.waitForSelector('input[aria-label="Title"]');
    await page.waitForFunction(() => {
      const image = document.querySelector<HTMLImageElement>('aside img[alt="First page"]');
      return image?.complete === true && image.naturalWidth > 0;
    });
    await shot("details-metadata-edit");
    await page.setViewport({ width: 700, height: 900 });
    await shot("details-metadata-edit-narrow");
    await page.setViewport(viewport);

    await page.click('input[aria-label="Title"]', { count: 3 });
    await page.keyboard.press("Backspace");
    await page.type('input[aria-label="Title"]', "Corrected title from the paper");
    await page.type(
      'textarea[aria-label="Authors, one per line"]',
      "Ada Researcher\nBenoit Scholar",
    );
    await page.type('input[aria-label="Year"]', "2024");
    await page.type('textarea[aria-label="Abstract"]', "A corrected abstract.");
    await shot("details-metadata-filled");
    await (await byRole("button", "Save metadata")).click();
    await shows("aside h2", "Corrected title from the paper");
    await shot("details-metadata-saved");

    await openLibrary();
    await page.click(row(captured.key));
    expect(await page.$eval("aside h2", (heading) => heading.textContent)).toBe(
      "Corrected title from the paper",
    );
    expect(await page.$eval("aside header", (header) => header.textContent)).toContain(
      "Ada Researcher, Benoit Scholar · 2024",
    );
    const payload = LibraryPayloadSchema.parse(
      await (await fetch(`${bucket.origin}/api/library`)).json(),
    );
    expect(payload.items.find((item) => item.id === captured.key)).toMatchObject({
      titleSource: "manual",
      abstract: "A corrected abstract.",
    });
  } finally {
    await fetch(`${bucket.origin}/api/items/${captured.key}`, {
      method: "DELETE",
    });
  }
});

test("the row context menu adds a tag and files into a new collection", async () => {
  await openLibrary();
  await page.click(row("problems"), { button: "right" });
  await shot("row-context-menu");
  await (await menuItem("Add to Collection")).hover();
  await (await menuItem("New Collection…")).click();
  await typeInDialogOfMenu("Quadratic forms");
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () =>
      document.querySelector('[role="menu"]') === null &&
      document.querySelector('[role="dialog"]') === null,
  );

  await page.click(row("problems"), { button: "right" });
  await (await menuItem("Add Tag…")).click();
  await typeInDialogOfMenu("exercises");
  await page.keyboard.press("Enter");
  await shows(row("problems"), "exercises");

  const org = await organization();
  const quadratic = org.collections.filter((collection) => collection.name === "Quadratic forms");
  expect(quadratic).toHaveLength(1);
  expect(org.items.problems?.collections).toEqual(quadratic.map((collection) => collection.id));
  expect(org.items.problems?.tags).toEqual(["exercises"]);
});

test("a PDF tab's context menu holds its item's menu: Add Tag… there tags the item", async () => {
  await openLibrary();
  await page.click(row("notes"), { count: 2 });
  await shownReader("notes");
  await page.click(tab("notes"), { button: "right" });
  await (await menuItem("Send to Zotero")).hover();
  await shot("tab-context-menu");
  await (await menuItem("Add Tag…")).click();
  await typeInDialogOfMenu("from-tab");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector('[role="dialog"]') === null);
  expect((await organization()).items.notes?.tags).toContain("from-tab");
  await page.click(tab("notes"), { button: "right" });
  await (await menuItem("Close Tab")).click();
  await page.waitForSelector(tab("notes"), { hidden: true });
});

test("Delete in the row context menu moves the PDF to the trash and drops the item", async () => {
  await openLibrary();
  const pdf = join(bucket.root, "notes", "notes.pdf");
  const bytes = sha256(readFileSync(pdf));
  await page.click(row("notes"), { button: "right" });
  await (await menuItem("Delete…")).click();
  await shot("delete-confirm");
  await (await byRole("button", "Delete")).click();
  await page.waitForFunction(
    (selector) => document.querySelector(selector) === null,
    {},
    row("notes"),
  );

  expect(await rowKeys()).not.toContain("notes");
  expect(existsSync(pdf)).toBe(false);
  const trash = join(SCRATCH_DATA_HOME, "Trash", "files");
  const trashed = readdirSync(trash, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("notes"))
    .map((entry) => sha256(readFileSync(join(trash, entry.name, "notes.pdf"))));
  expect(trashed).toContain(bytes);
  expect((await organization()).items.notes).toBeUndefined();
});

test("an item deleted elsewhere while its row menu is open closes the menu and leaves the library", async () => {
  const form = new FormData();
  const bytes = new Uint8Array([
    ...fixture("problem-set.pdf"),
    ...new TextEncoder().encode("% deleted while its menu is open\n"),
  ]);
  form.set("pdf", new File([bytes], "menu-open.pdf"));
  form.set("pdf_url", published("/~author/menu-open.pdf"));
  form.set("title_hint", "Deleted while its menu is open");
  const response = await fetch(`${bucket.origin}/capture-bytes`, {
    method: "POST",
    body: form,
  });
  expect(response.status).toBe(200);
  const { key } = CaptureResponseSchema.parse(await response.json());
  await openLibrary();
  await page.click(row(key), { button: "right" });
  await menuItem("Guess Metadata");

  const deleted = await fetch(`${bucket.origin}/api/items/${key}`, {
    method: "DELETE",
  });
  expect(deleted.ok).toBe(true);
  await page.waitForFunction((selector) => document.querySelector(selector) === null, {}, row(key));

  expect(await page.evaluate(() => document.body.innerText)).not.toContain(
    "The library failed to render",
  );
  expect(await page.$('[role="menu"]')).toBeNull();
  expect(await rowKeys()).toContain("lattices");
});

test("Ctrl+F searches the table, Ctrl+P goes to an item by fuzzy title, Ctrl+Shift+P runs a command", async () => {
  await openLibrary();
  await page.keyboard.down("Control");
  await page.keyboard.press("f");
  await page.keyboard.up("Control");
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  expect(focused).toBe("Search");
  await page.keyboard.type("quadratic");
  await page.waitForFunction(() => document.querySelectorAll("tr[data-item-id]").length === 1);
  expect(await rowKeys()).toEqual(["problems"]);
  await page.click('input[aria-label="Search"]', { count: 3 });
  await page.keyboard.press("Backspace");
  await page.waitForFunction(() => document.querySelectorAll("tr[data-item-id]").length > 1);

  await page.keyboard.down("Control");
  await page.keyboard.press("p");
  await page.keyboard.up("Control");
  await page.keyboard.type("intlat");
  await shot("palette-items");
  await page.keyboard.press("Enter");
  await page.waitForSelector("aside h2 ::-p-text(Lectures on integral lattices)");

  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await page.keyboard.press("p");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
  await page.keyboard.type("unfiled");
  await shot("palette-commands");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => location.hash === "#/unfiled");
});

test("Delete and Enter on a focused button act on that button, not on the selected PDF", async () => {
  await openLibrary();
  await page.click(row("lattices"));
  await page.waitForSelector(`${row("lattices")}[aria-selected="true"]`);
  const tabsBefore = await openTabKeys();
  const unfiled = 'button[aria-label="Unfiled"]';
  await page.focus(unfiled);

  await page.keyboard.press("Delete");
  expect(await page.$('[role="alertdialog"], [role="dialog"]')).toBeNull();
  await page.keyboard.press("Enter");
  expect(await page.$eval(unfiled, (button) => button.getAttribute("aria-pressed"))).toBe("true");
  expect(await openTabKeys()).toEqual(tabsBefore);

  await page.keyboard.press("Enter");
  await page.waitForSelector(`${unfiled}[aria-pressed="false"]`);
});

test("the Related tab lists the PDFs that share authors, collections, topics or tags with the selected one", async () => {
  await fileInto("Quadratic forms", ["problems", "lattices"]);
  await api("POST", "/api/bulk/tags", {
    keys: ["problems", "notes"],
    add: ["survey"],
    remove: [],
  });
  await openLibrary();
  const org = await organization();
  const filing = (key: string) => [
    ...(org.items[key]?.collections ?? []),
    ...(org.items[key]?.tags ?? []),
  ];
  const sharing = Object.keys(org.items).filter(
    (key) => key !== "problems" && filing(key).some((entry) => filing("problems").includes(entry)),
  );
  expect(sharing.length).toBeGreaterThan(0);

  await page.click(row("problems"));
  await (await byRole("tab", `Related (${sharing.length})`)).click();
  await shot("details-related");
  const related = await page.$$eval("[data-related-id]", (entries) =>
    entries.map((entry) => entry.getAttribute("data-related-id")),
  );
  expect([...related].sort()).toEqual([...sharing].sort());

  await page.click(`[data-related-id="${sharing[0]}"]`);
  await page.waitForSelector(`${row(sharing[0] ?? "")}[aria-selected="true"]`);
});

test("an unsent note outlives a tab switch and another selection; a note is deleted only once confirmed", async () => {
  await openLibrary();
  await page.click(row("outlined"));
  await (await byRole("tab", "Notes")).click();
  const draft = "Compare the outline with chapter 3";
  await page.type('textarea[aria-label="New note"]', draft);
  await (await byRole("tab", "Details")).click();
  await page.click(row("lattices"));
  await page.click(row("outlined"));
  await (await byRole("tab", "Notes")).click();
  const kept = await page.$eval('textarea[aria-label="New note"]', (field) => field.value);
  expect(kept).toBe(draft);

  await (await byRole("button", "Add note")).click();
  await shows("aside article", draft);
  expect(await page.$eval('textarea[aria-label="New note"]', (field) => field.value)).toBe("");
  expect((await organization()).items.outlined?.notes.map((note) => note.note)).toEqual([draft]);

  await page.click('button[aria-label="Delete note"]');
  await shot("note-delete-confirm");
  await (await byRole("button", "Cancel")).click();
  expect((await organization()).items.outlined?.notes).toHaveLength(1);
  await page.click('button[aria-label="Delete note"]');
  await (await byRole("button", "Delete note")).click();
  await page.waitForFunction(() => document.querySelector("aside article") === null);
  expect((await organization()).items.outlined?.notes).toEqual([]);
});
