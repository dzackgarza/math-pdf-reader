import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { EXTRACTIONS_MANIFEST, serveBucket } from "./bucket";
import {
  byRole,
  CAPTURES,
  fixtures,
  libraryWindow,
  menuItem,
  openLibrary,
  page,
  published,
  row,
  rowKeys,
  shot,
  shownReader,
  shows,
  tab,
  viewport,
} from "./library-window";
import { refusal, zoteroStub } from "./zotero-stub";

libraryWindow();

const inspectorAlert = 'aside[aria-label="Item details"] [role="alert"]';

const inspectorSend = () => byRole("button", "Send to Zotero");

const runCommand = async (name: string) => {
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await page.keyboard.press("p");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
  await page.keyboard.type(name);
  await page.keyboard.press("Enter");
};

test("a send while Zotero is not running shows why in the details, from every control, and the paper still opens", async () => {
  await openLibrary();
  await page.click(row("lattices"));
  await (await inspectorSend()).click();
  await shows(inspectorAlert, "Zotero is not running: start Zotero");
  await shot("send-zotero-not-running");
  expect(
    await (await inspectorSend()).evaluate((button) => (button as HTMLButtonElement).disabled),
  ).toBe(false);
  await (await byRole("button", "Open")).click();
  await shownReader("lattices");
  await page.click('[role="tab"]:first-of-type');

  await page.click(row("problems"), { button: "right" });
  await (await menuItem("Send to Zotero")).click();
  await page.click(row("problems"));
  await shows(inspectorAlert, "Zotero is not running: start Zotero");

  await page.click(row("notes"));
  await runCommand("Send Selected PDF to Zotero");
  await shows(inspectorAlert, "Zotero is not running: start Zotero");
  const keys = await rowKeys();
  for (const key of ["lattices", "problems", "notes"]) {
    expect(keys).toContain(key);
  }
});

test("each send control sends its way and names where the paper went in Zotero: the details menu, the details pane's button, the row and tab context menus and the palette", async () => {
  const zotero = zoteroStub();
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-send-ui-"));
  const manifest = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-send-ui-manifest-")),
    "extractions.json",
  );
  writeFileSync(
    manifest,
    JSON.stringify({
      plugins: ["quota", "broken"].map((id) => ({
        id,
        name: `Failing extractor ${id}`,
        source_kind: "document_structure",
        authoritative: true,
        command: ["sh", join(fixtures, "plugins/extractor.sh"), "fail", "$pdf", "$output"],
        accepted_inputs: [{ kind: "pdf", id: "pdf", label: "PDF", limits: [] }],
      })),
    }),
  );
  const config = loadAppConfig(CONFIG_PATH);
  const app = await serveBucket({
    root,
    zoteroUrl: zotero.url,
    extractionsManifest: manifest,
    config: {
      ...config,
      plugins: { ...config.plugins, send_extraction_chain: ["quota", "broken"] },
    },
  });
  try {
    for (const [key, bytes, linkText] of CAPTURES) {
      const form = new FormData();
      form.set("pdf", new File([bytes], `${key}.pdf`));
      form.set("pdf_url", published(`/~author/${key}.pdf`));
      form.set("title_hint", linkText);
      expect((await app.request("/capture-bytes", { method: "POST", body: form })).ok).toBe(true);
    }
    const message = (role: "alert" | "status") => `main > [role="${role}"]`;
    zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
    await page.goto(`${app.origin}/`);
    await page.waitForSelector(row("lattices"));

    await page.click(row("lattices"));
    await page.click('button[aria-label="Other sends"]');
    await (await menuItem("Send to Zotero and Extract")).click();
    const failed = "Sent to Zotero in the collection “Lattices”, but no plugin extracted the PDF";
    await shows(message("alert"), failed);
    await shows(message("alert"), "quota: exited with code 3");
    await shows(message("alert"), "broken: exited with code 3");
    await shot("send-extract-all-failed");
    await page.waitForSelector(row("lattices"), { hidden: true });

    await page.click(row("outlined"));
    await shows(message("alert"), failed);
    for (const width of [viewport.width, 1024]) {
      await page.setViewport({ ...viewport, width });
      for (const button of [await byRole("button", "Open"), await inspectorSend()]) {
        expect(
          await button.evaluate((element) => {
            const box = element.getBoundingClientRect();
            const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return hit !== null && element.contains(hit);
          }),
        ).toBe(true);
      }
      await shot(`send-extract-failed-inspector-usable-${width}`);
    }
    await page.setViewport(viewport);
    await (await inspectorSend()).click();
    await shows(message("status"), "Sent to Zotero in the collection “Lattices”");
    await page.waitForSelector(row("outlined"), { hidden: true });
    const outlined = [...zotero.items.values()].find(
      (item) => item.url === published("/~author/outlined.pdf"),
    );
    expect(outlined?.collections).toEqual(["LATT2345"]);

    zotero.selection = { kind: "collection", key: "FORM2345", name: "Quadratic forms" };
    await page.click(row("problems"), { button: "right" });
    await (await menuItem("Send PDF Only to Zotero")).click();
    await shows(
      message("status"),
      "Sent the PDF to Zotero as a standalone attachment in the collection “Quadratic forms”",
    );
    await page.waitForSelector(row("problems"), { hidden: true });

    zotero.selection = { kind: "library_root" };
    await page.click(row("notes"), { count: 2 });
    await shownReader("notes");
    await page.click(tab("notes"), { button: "right" });
    await (await menuItem("Send to Zotero")).click();
    await shows(message("status"), "Sent to Zotero in My Library");
    await page.waitForSelector(tab("notes"), { hidden: true });
    await page.waitForSelector(row("notes"), { hidden: true });

    zotero.refuse = (request) =>
      request.path === "/attach" && String(request.body?.file_name).endsWith(".pdf")
        ? refusal(500, "attach_file_to_item", "Disk full", request.body)
        : null;
    await page.click(row("reading"));
    await runCommand("Send Selected PDF to Zotero");
    await shows(inspectorAlert, "Disk full");
    zotero.refuse = null;
    await runCommand("Send Selected PDF to Zotero");
    await shows(message("status"), "Already in Zotero from an earlier send");
    await shot("send-earlier-send-named");
    await page.waitForSelector(row("reading"), { hidden: true });

    const items = [...zotero.items.values()];
    expect(items.map((held) => held.url).sort()).toEqual(
      ["lattices", "outlined", "notes", "reading"]
        .map((key) => published(`/~author/${key}.pdf`))
        .sort(),
    );
    for (const held of items) {
      expect(zotero.children(held.key).map((child) => child.data.contentType)).toEqual([
        "application/pdf",
      ]);
    }
    expect(zotero.standalone.map((child) => child.data.filename)).toHaveLength(1);
  } finally {
    await app.stop();
    zotero.stop();
  }
}, 120_000);

test("the details finish a Send PDF Only whose collection could not be named, and show a kept paper's complete send as In Zotero", async () => {
  const zotero = zoteroStub();
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  const app = await serveBucket({
    root: mkdtempSync(join(tmpdir(), "pdf-bucket-send-finish-")),
    zoteroUrl: zotero.url,
    extractionsManifest: EXTRACTIONS_MANIFEST,
  });
  const sendControls = () =>
    page.$$eval('aside[aria-label="Item details"] footer div div button', (buttons) =>
      buttons.map((button) => [button.ariaLabel ?? button.textContent, button.disabled]),
    );
  const sendPdfOnly = async () => {
    await page.click('button[aria-label="Other sends"]');
    await (await menuItem("Send PDF Only to Zotero")).click();
  };
  const json = async (
    method: string,
    path: string,
    body: Record<string, string | boolean | string[]>,
  ) => {
    const headers = { "Content-Type": "application/json" };
    const answer = await app.request(path, { method, headers, body: JSON.stringify(body) });
    expect(answer.ok).toBe(true);
    return answer;
  };
  try {
    for (const [key, bytes, linkText] of CAPTURES.slice(0, 2)) {
      const form = new FormData();
      form.set("pdf", new File([bytes], `${key}.pdf`));
      form.set("pdf_url", published(`/~author/${key}.pdf`));
      form.set("title_hint", linkText);
      expect((await app.request("/capture-bytes", { method: "POST", body: form })).ok).toBe(true);
    }
    const shelf = await (await json("POST", "/api/collections", { name: "Offline shelf" })).json();
    await json("PATCH", `/api/collections/${shelf.id}`, { keepOffline: true });
    await json("POST", "/api/bulk/collections", {
      keys: ["problems"],
      add: [shelf.id],
      remove: [],
    });
    zotero.refuse = ({ path }) =>
      path.includes("/collections/LATT2345") ? new Response("Unavailable", { status: 503 }) : null;
    await page.goto(`${app.origin}/`);
    await page.waitForSelector(row("lattices"));
    await page.click(row("lattices"));
    await sendPdfOnly();
    await shows(inspectorAlert, "503 Service Unavailable");
    await page.reload();
    await page.waitForSelector(row("lattices"));
    await page.click(row("lattices"));

    expect(await sendControls()).toEqual([
      ["Finish Send PDF Only", false],
      ["Other sends", true],
    ]);
    await shot("send-pdf-only-unfinished");
    zotero.refuse = null;
    await (await byRole("button", "Finish Send PDF Only")).click();
    await page.waitForSelector(row("lattices"), { hidden: true });
    expect(zotero.standalone).toHaveLength(1);

    await page.click(row("problems"));
    await sendPdfOnly();
    await byRole("button", "In Zotero");
    expect(await sendControls()).toEqual([
      ["In Zotero", true],
      ["Other sends", true],
    ]);
  } finally {
    await app.stop();
    zotero.stop();
  }
}, 60_000);
