import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { $ } from "bun";
import { z } from "zod";
import { STORE_COMMAND } from "../src/contract/config";
import { type BucketItem, LibraryPayloadSchema } from "../src/contract/library";
import {
  api,
  bucket,
  byRole,
  CAPTURES,
  fileInto,
  fixture,
  libraryPayload,
  libraryWindow,
  markViewed,
  menuItem,
  openLibrary,
  openRoot,
  organization,
  page,
  published,
  row,
  rowKeys,
  serveAgain,
  served,
  sha256,
  shot,
  shownReader,
  shows,
} from "./library-window";

libraryWindow();

const storeCapturedAt = async (
  root: string,
  key: string,
  bytes: Uint8Array<ArrayBuffer>,
  capturedAt: string,
) => {
  const source = join(mkdtempSync(join(tmpdir(), "pdf-bucket-old-")), "in.pdf");
  writeFileSync(source, bytes);
  mkdirSync(join(root, key));
  await $`${STORE_COMMAND} embed-provenance --pdf-url ${published(`/~author/${key}.pdf`)} --captured-at ${capturedAt} --original-sha256 ${sha256(bytes)} --title-hint ${key} -- ${source} ${join(root, key, `${key}.pdf`)}`.quiet();
  rmSync(dirname(source), { recursive: true, force: true });
};

test("the grid view shows each PDF's first page, and a double-click opens the reader in a tab", async () => {
  await openLibrary();
  const keys = (await rowKeys()).sort();
  await page.click('button[aria-label="Grid view"]');
  await page.waitForFunction(
    (count) =>
      document.querySelectorAll("[data-card-id] img").length === count &&
      [...document.querySelectorAll<HTMLImageElement>("[data-card-id] img")].every(
        (image) => image.complete && image.naturalWidth > 0,
      ),
    {},
    keys.length,
  );
  await shot("library-grid");
  expect(
    (
      await page.$$eval("[data-card-id]", (cards) =>
        cards.map((card) => card.getAttribute("data-card-id")),
      )
    ).sort(),
  ).toEqual(keys);

  await page.click('[data-card-id="reading"]');
  await page.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>('aside img[alt="First page"]');
    return image !== null && image.naturalWidth > 0;
  });
  await page.click('[data-card-id="reading"]', { count: 2 });
  await shownReader("reading");

  await openRoot();
  await page.waitForSelector('[data-card-id="reading"]');
  await page.click('button[aria-label="List view"]');
  await page.waitForSelector(row("reading"));
});

test("rows chosen with their checkboxes are tagged and filed together", async () => {
  await api("POST", "/api/collections", { name: "Quadratic forms" });
  await openLibrary();
  const chosen = ["problems", "lattices"];
  for (const key of chosen) {
    await page.click(`${row(key)} input[type="checkbox"]`);
  }
  await page.waitForSelector("::-p-text(2 selected)");
  await shot("library-selection");

  await page.click('button[aria-label="Tag selected"]');
  await page.type('[role="dialog"] input', "survey");
  await page.keyboard.press("Enter");
  for (const key of chosen) {
    await shows(row(key), "survey");
  }
  await page.click('button[aria-label="File selected"]');
  const filed = page.waitForResponse((response) =>
    response.url().endsWith("/api/bulk/collections"),
  );
  await (await menuItem("Quadratic forms")).click();
  expect((await filed).status()).toBe(200);
  await page.waitForFunction(() => document.querySelector('[role="menu"]') === null);

  const org = await organization();
  const forms = org.collections.find((collection) => collection.name === "Quadratic forms");
  for (const key of chosen) {
    expect(org.items[key]?.tags).toContain("survey");
    expect(org.items[key]?.collections).toContain(forms?.id ?? "");
  }
  expect(org.items.reading?.tags ?? []).not.toContain("survey");
  await page.click('button[aria-label="Clear selection"]');
  await page.waitForFunction(() => !document.body.textContent?.includes("selected"));
});

test("collection cards show counts and pins; a collection keeps a description, Keep offline and its activity; New Topic tags the chosen rows", async () => {
  const cards = () =>
    page.$$eval("[data-collection-id]", (entries) =>
      entries.map((entry) => entry.getAttribute("data-collection-name")),
    );
  await fileInto("Lattice theory", ["outlined"]);
  await fileInto("Quadratic forms", ["lattices", "problems"]);
  await page.goto(`${bucket.origin}/#/organization/collections`);
  await page.waitForSelector("[data-collection-id]");
  const org = await organization();
  const forms = org.collections.find((collection) => collection.name === "Quadratic forms");
  if (forms === undefined) {
    throw new Error("no Quadratic forms collection");
  }
  const held = Object.values(org.items).filter((filing) => filing.collections.includes(forms.id));
  const card = `[data-collection-id="${forms.id}"]`;
  expect(await page.$eval(card, (entry) => entry.textContent)).toContain(`${held.length} PDFs`);
  const unpinned = await cards();
  await page.click(`${card} button[aria-label="Pin"]`);
  await page.waitForSelector(`${card} button[aria-label="Unpin"]`);
  expect((await cards())[0]).toBe("Quadratic forms");
  expect(unpinned[0]).not.toBe("Quadratic forms");
  await shot("collections-cards");

  await page.click(card);
  await page.waitForFunction(
    (id) => location.hash === `#/organization/collections/${id}`,
    {},
    forms.id,
  );
  await page.click('button[aria-label="Edit description"]');
  await page.type('[role="dialog"] input', "Genus theory and the Hasse–Minkowski theorem");
  await page.keyboard.press("Enter");
  await shows("main", "Genus theory and the Hasse–Minkowski theorem");
  await page.click('button[role="switch"][aria-label="Keep offline"]');
  await page.waitForSelector(
    'button[role="switch"][aria-label="Keep offline"][aria-checked="true"]',
  );
  await page.waitForSelector("::-p-text(Kept offline)");
  expect(await page.$eval("main", (main) => main.textContent)).toContain(
    "Its PDFs stay in Math PDF Reader after Send to Zotero.",
  );

  const chosen = Object.keys(org.items).find((key) =>
    org.items[key]?.collections.includes(forms.id),
  );
  if (chosen === undefined) {
    throw new Error("Quadratic forms holds no PDF");
  }
  await page.click(`${row(chosen)} input[type="checkbox"]`);
  await page.click('button[aria-label="New Topic"]');
  await page.type('[role="dialog"] input', "Genus theory");
  await page.keyboard.press("Enter");
  await shows(row(chosen), "Genus theory");
  await shot("collection-page");

  const after = await organization();
  const saved = after.collections.find((collection) => collection.id === forms.id);
  expect([saved?.description, saved?.pinned, saved?.keepOffline]).toEqual([
    "Genus theory and the Hasse–Minkowski theorem",
    true,
    true,
  ]);
  expect(after.items[chosen]?.tags).toContain("topic:Genus theory");
  await page.click('button[aria-label="Clear selection"]');

  await page.click('button[aria-label="Edit description"]');
  await page.click('[role="dialog"] input', { count: 3 });
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  await shows("main", "No description");
  const cleared = (await organization()).collections.find(
    (collection) => collection.id === forms.id,
  );
  expect(cleared?.description).toBe("");
});

test("a smart collection built from rules lists the PDFs meeting all of them, and after an edit any of them", async () => {
  await fileInto("Quadratic forms", ["lattices", "problems"]);
  await markViewed("lattices", 2, 2);
  const payload = LibraryPayloadSchema.parse(
    await (await fetch(`${bucket.origin}/api/library`)).json(),
  );
  const forms = payload.collections.find((collection) => collection.name === "Quadratic forms");
  if (forms === undefined) {
    throw new Error("no Quadratic forms collection");
  }
  const inForms = (item: BucketItem) => item.collections.includes(forms.id);
  const unread = (item: BucketItem) => item.reading.status === "unread";
  const keys = (keep: (item: BucketItem) => boolean) =>
    payload.items
      .filter(keep)
      .map((item) => item.id)
      .sort();
  const both = keys((item) => inForms(item) && unread(item));
  const either = keys((item) => inForms(item) || unread(item));
  expect(either.length).toBeGreaterThan(both.length);

  await page.goto(`${bucket.origin}/#/organization/saved`);
  await (await page.waitForSelector('button[aria-label="Smart Collection"]'))?.click();
  await page.type('[role="dialog"] input[aria-label="Name"]', "Unread quadratic forms");
  await page.select('[role="dialog"] select[aria-label="Rule 1 field"]', "collection");
  await page.select('[role="dialog"] select[aria-label="Rule 1 value"]', forms.id);
  await page.click('[role="dialog"] button[aria-label="Add rule"]');
  await page.select('[role="dialog"] select[aria-label="Rule 2 field"]', "reading");
  await page.select('[role="dialog"] select[aria-label="Rule 2 value"]', "unread");
  await shot("dialog-smart-collection");
  await page.click('[role="dialog"] button[type="submit"]');
  await page.waitForFunction(() => location.hash.startsWith("#/organization/saved/"));
  const rowsNow = async (count: number) => {
    await page.waitForFunction(
      (wanted) => document.querySelectorAll("tr[data-item-id]").length === wanted,
      {},
      count,
    );
    return (await rowKeys()).sort();
  };
  expect(await rowsNow(both.length)).toEqual(both);
  await shot("smart-collection");

  await page.click('button[aria-label="Edit rules"]');
  await page.select('[role="dialog"] select[aria-label="Match"]', "any");
  await page.click('[role="dialog"] button[type="submit"]');
  expect(await rowsNow(either.length)).toEqual(either);
});

test("the Library entry counts the PDFs; each quick filter shows exactly the PDFs it names, says so when none match, and a second click clears it", async () => {
  await bucket.stop();
  await storeCapturedAt(bucket.root, "old", fixture("long-notes.pdf"), "2026-01-05T09:00:00Z");
  served.set("/~author/old.pdf", fixture("long-notes.pdf"));
  await serveAgain(bucket.root, bucket.indexExport);
  await fileInto("Quadratic forms", ["lattices"]);
  await markViewed("notes", 3, 10);
  served.delete("/~author/problems.pdf");
  await api("POST", "/api/items/problems/verify", {});
  const exported = () =>
    existsSync(bucket.indexExport) ? readFileSync(bucket.indexExport, "utf8") : "";
  while (!exported().includes('"key": "outlined"')) {
    await Bun.sleep(50);
  }
  const away = mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-away-"));
  renameSync(join(bucket.root, "outlined", "outlined.pdf"), join(away, "outlined.pdf"));

  const all = ["lattices", "notes", "old", "problems", "reading"];
  const filters = [
    {
      name: "Unread",
      hash: "#/unread",
      keys: ["lattices", "old", "problems", "reading"],
    },
    {
      name: "Unfiled",
      hash: "#/unfiled",
      keys: ["notes", "old", "problems", "reading"],
    },
    {
      name: "Added This Week",
      hash: "#/added-this-week",
      keys: ["lattices", "notes", "problems", "reading"],
    },
    { name: "Offline", hash: "#/offline", keys: ["problems"] },
  ];
  const sortedRows = async () => (await rowKeys()).sort();
  const rowCount = (count: number) =>
    page.waitForFunction(
      (wanted) => document.querySelectorAll("tr[data-item-id]").length === wanted,
      {},
      count,
    );
  const chip = (name: string) => `button[aria-label="${name}"]`;
  const pressed = (name: string) =>
    page.$eval(chip(name), (button) => button.getAttribute("aria-pressed"));
  const chipText = (name: string) => page.$eval(chip(name), (button) => button.textContent?.trim());
  const missingKeys = () =>
    page.$$eval("[data-missing-key]", (entries) =>
      entries.map((entry) => entry.getAttribute("data-missing-key")).sort(),
    );

  await openLibrary();
  await rowCount(all.length);
  expect(await page.$eval("nav a", (link) => link.textContent?.trim())).toBe(
    `Library${all.length}`,
  );
  for (const filter of filters) {
    expect(await chipText(filter.name)).toBe(`${filter.name}${filter.keys.length}`);
    await page.click(chip(filter.name));
    await page.waitForFunction((hash) => location.hash === hash, {}, filter.hash);
    await rowCount(filter.keys.length);
    expect(await sortedRows()).toEqual(filter.keys);
    expect(await pressed(filter.name)).toBe("true");
    expect(await page.$eval("nav a", (link) => link.getAttribute("aria-current"))).toBe("page");
  }
  expect(await chipText("Needs Re-fetch")).toBe("Needs Re-fetch1");
  await page.click(chip("Needs Re-fetch"));
  await page.waitForFunction(() => location.hash === "#/needs-refetch");
  await page.waitForSelector('[data-missing-key="outlined"]');
  expect(await missingKeys()).toEqual(["outlined"]);
  await shot("library-quick-filter");

  await page.click(chip("Needs Re-fetch"));
  await rowCount(all.length);
  expect(await sortedRows()).toEqual(all);
  expect(await pressed("Needs Re-fetch")).toBe("false");

  await bucket.stop();
  const emptyRoot = mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-"));
  await storeCapturedAt(emptyRoot, "old", fixture("long-notes.pdf"), "2026-01-05T09:00:00Z");
  rmSync(bucket.root, { recursive: true, force: true });
  rmSync(dirname(bucket.indexExport), { recursive: true, force: true });
  rmSync(away, { recursive: true, force: true });
  await serveAgain(
    emptyRoot,
    join(mkdtempSync(join(tmpdir(), "pdf-bucket-library-e2e-export-")), "index.json"),
  );
  await fileInto("Quadratic forms", ["old"]);
  await markViewed("old", 2, 210);
  await page.goto(`${bucket.origin}/`);
  await page.waitForSelector(row("old"));
  for (const filter of filters) {
    expect(await chipText(filter.name)).toBe(`${filter.name}0`);
    await page.click(chip(filter.name));
    await page.waitForFunction((hash) => location.hash === hash, {}, filter.hash);
    await rowCount(0);
    expect(await page.$eval("table tbody", (body) => body.textContent?.trim())).toBe(
      `No PDF matches ${filter.name}`,
    );
  }
  await shot("library-quick-filter-empty");
  await page.click(chip("Needs Re-fetch"));
  await page.waitForFunction(() => location.hash === "#/needs-refetch");
  await shows("main", "Every PDF is in the library.");
  expect(await missingKeys()).toEqual([]);
});

test("the Sort menu orders the table by the chosen column and direction", async () => {
  await openLibrary();
  const titles = async () =>
    page.$$eval(`tr[data-item-id] td[data-column="title"]`, (cells) =>
      cells.map((cell) => cell.textContent?.trim() ?? ""),
    );
  const expected = [...(await titles())].sort((a, b) => a.localeCompare(b));

  await page.click('button[aria-label="Sort"]');
  await (await byRole("menuitemradio", "Title")).click();
  await page.waitForFunction(() => document.querySelector('[role="menu"]') === null);
  await page.click('button[aria-label="Sort"]');
  await (await byRole("menuitemradio", "Ascending")).click();
  await shot("library-sorted");
  expect(await titles()).toEqual(expected);

  await page.click('button[aria-label="Sort"]');
  await (await byRole("menuitemradio", "Descending")).click();
  expect(await titles()).toEqual([...expected].reverse());
});

const showView = async (hash: string, count: number) => {
  await page.evaluate((target) => {
    location.hash = target;
  }, hash);
  await page.waitForFunction(
    (target, wanted) =>
      location.hash === target && document.querySelectorAll("tr[data-item-id]").length === wanted,
    {},
    hash,
    count,
  );
  return (await rowKeys()).sort();
};

const tableText = () => page.$eval("table tbody", (body) => body.textContent?.trim());

const newSavedSearch = async (name: string, rule: Record<string, string>) =>
  z.object({ id: z.string() }).parse(
    await (
      await api("POST", "/api/saved-searches", {
        name,
        match: "all",
        rules: [rule],
      })
    ).json(),
  ).id;

test("smart collections with title, author and tag rules follow each edit made in the details pane", async () => {
  const byTitle = await newSavedSearch("Quadratic titles", {
    field: "title",
    operator: "contains",
    value: "quadratic",
  });
  const byAuthor = await newSavedSearch("By Noether", {
    field: "author",
    operator: "contains",
    value: "Noether",
  });
  const byTag = await newSavedSearch("Survey papers", {
    field: "tag",
    operator: "is",
    value: "survey",
  });
  const titled = (await libraryPayload()).items
    .filter((item) => item.title.toLowerCase().includes("quadratic"))
    .map((item) => item.id)
    .sort();
  expect(titled).not.toContain("lattices");
  const withLattices = [...titled, "lattices"].sort();

  await openLibrary();
  expect(await showView(`#/organization/saved/${byTitle}`, titled.length)).toEqual(titled);
  expect(await showView(`#/organization/saved/${byAuthor}`, 0)).toEqual([]);
  expect(await showView(`#/organization/saved/${byTag}`, 0)).toEqual([]);

  await showView("#/", CAPTURES.length);
  await page.click(row("lattices"));
  await page.click('button[aria-label="Edit metadata"]');
  await page.click('input[aria-label="Title"]', { count: 3 });
  await page.keyboard.press("Backspace");
  await page.type('input[aria-label="Title"]', "Quadratic forms on integral lattices");
  await (await byRole("button", "Save metadata")).click();
  await shows("aside h2", "Quadratic forms on integral lattices");
  expect(await showView(`#/organization/saved/${byTitle}`, withLattices.length)).toEqual(
    withLattices,
  );
  expect(await showView(`#/organization/saved/${byAuthor}`, 0)).toEqual([]);

  await showView("#/", CAPTURES.length);
  await page.click(row("lattices"));
  await page.click('button[aria-label="Edit metadata"]');
  await page.type('textarea[aria-label="Authors, one per line"]', "Emmy Noether");
  await (await byRole("button", "Save metadata")).click();
  await shows("aside header", "Emmy Noether");
  expect(await showView(`#/organization/saved/${byAuthor}`, 1)).toEqual(["lattices"]);

  await showView("#/", CAPTURES.length);
  await page.click(row("lattices"));
  await page.click('button[aria-label="Add tag"]');
  await page.type('input[aria-label="Tag"]', "survey");
  await page.keyboard.press("Enter");
  await page.waitForSelector('aside button[aria-label="Remove survey"]');
  expect(await showView(`#/organization/saved/${byTag}`, 1)).toEqual(["lattices"]);
  await shot("smart-collection-follows-edits");

  await showView("#/", CAPTURES.length);
  await page.click(row("lattices"));
  await page.click('aside button[aria-label="Remove survey"]');
  await page.waitForSelector('aside button[aria-label="Remove survey"]', {
    hidden: true,
  });
  expect(await showView(`#/organization/saved/${byTag}`, 0)).toEqual([]);
  expect(await tableText()).toBe("No PDF matches Survey papers");
}, 60_000);

test("a tag on the Tags page lists exactly the PDFs that carry it", async () => {
  await api("POST", "/api/bulk/tags", {
    keys: ["lattices", "problems"],
    add: ["survey"],
    remove: [],
  });
  await api("POST", "/api/bulk/tags", {
    keys: ["notes"],
    add: ["exercises"],
    remove: [],
  });
  await page.goto(`${bucket.origin}/#/organization/tags`);
  await (await page.waitForSelector('a[href$="/organization/tags/survey"]'))?.click();
  await page.waitForFunction(() => location.hash === "#/organization/tags/survey");
  await page.waitForFunction(() => document.querySelectorAll("tr[data-item-id]").length === 2);
  expect((await rowKeys()).sort()).toEqual(["lattices", "problems"]);
  await shot("tag-page");
});

test("a PDF in two collections shows in both and not in Unfiled; once removed from both it shows in Unfiled", async () => {
  const algebra = await fileInto("Algebra", ["lattices"]);
  const geometry = await fileInto("Geometry", ["lattices"]);
  const unfiled = ["notes", "outlined", "problems", "reading"];
  await openLibrary();
  expect(await showView(`#/organization/collections/${algebra}`, 1)).toEqual(["lattices"]);
  expect(await showView(`#/organization/collections/${geometry}`, 1)).toEqual(["lattices"]);
  expect(await showView("#/unfiled", unfiled.length)).toEqual(unfiled);

  await showView("#/", CAPTURES.length);
  await page.click(row("lattices"));
  for (const name of ["Algebra", "Geometry"]) {
    await page.click(`aside button[aria-label="Remove ${name}"]`);
    await page.waitForSelector(`aside button[aria-label="Remove ${name}"]`, {
      hidden: true,
    });
  }
  expect(await showView(`#/organization/collections/${algebra}`, 0)).toEqual([]);
  expect(await tableText()).toBe("No PDF matches Algebra");
  const all = ["lattices", ...unfiled].sort();
  expect(await showView("#/unfiled", all.length)).toEqual(all);
});

test("a saved search whose tag left its last PDF stays and opens empty", async () => {
  await api("POST", "/api/bulk/tags", {
    keys: ["problems"],
    add: ["survey"],
    remove: [],
  });
  const search = await newSavedSearch("Survey papers", {
    field: "tag",
    operator: "is",
    value: "survey",
  });
  await openLibrary();
  expect(await showView(`#/organization/saved/${search}`, 1)).toEqual(["problems"]);
  await page.click(row("problems"));
  await page.click('aside button[aria-label="Remove survey"]');
  await page.waitForSelector('aside button[aria-label="Remove survey"]', {
    hidden: true,
  });
  expect(await showView(`#/organization/saved/${search}`, 0)).toEqual([]);
  expect(await tableText()).toBe("No PDF matches Survey papers");
  expect(await page.$('[role="alert"]')).toBeNull();
  await shot("saved-search-tag-gone");

  await page.reload();
  await shows("table tbody", "No PDF matches Survey papers");
  expect(await rowKeys()).toEqual([]);
  const kept = (await libraryPayload()).savedSearches.find((saved) => saved.id === search);
  expect(kept?.rules).toEqual([{ field: "tag", operator: "is", value: "survey" }]);
});
