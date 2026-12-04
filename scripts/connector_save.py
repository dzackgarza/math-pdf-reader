# /// script
# requires-python = ">=3.14"
# dependencies = ["playwright>=1.55", "cyclopts>=4"]
# ///
"""Save a bucket reader page to Zotero with the unmodified Zotero Connector.

Unpacks the unmodified Chromium build of the Connector shipped in `tests/fixtures`, loads it
into a throwaway Chromium profile, opens the reader page, and runs the Connector's own
save-with-translator action (what its toolbar button runs once a translator has matched the
page). Prints the Zotero item that appeared, read back through Zotero's local API, and the
SHA-256 of its PDF attachment file. Writes a screenshot of the page with the Connector's
progress window.
"""

from __future__ import annotations

import json
import tempfile
import time
import zipfile
from hashlib import sha256
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit
from urllib.request import urlopen

from cyclopts import App
from playwright.sync_api import sync_playwright

app = App()
ZOTERO_ITEMS = "http://127.0.0.1:23119/api/users/0/items"
CONNECTOR_ZIP = Path(__file__).resolve().parents[1] / "tests/fixtures/zotero-connector-5.0.215-chromium.zip"


def zotero_json(path: str) -> list[dict[str, dict[str, str]]]:
    with urlopen(f"{ZOTERO_ITEMS}{path}") as response:
        return json.loads(response.read())


def top_items() -> list[dict[str, str]]:
    return [item["data"] for item in zotero_json("/top?limit=100&sort=dateAdded&direction=desc&format=json")]


@app.default
def save(reader_url: str, screenshot: Path, chromium: Path = Path("/usr/bin/chromium"), storage: Path = Path.home() / "Zotero/storage") -> None:
    before = {item["key"] for item in top_items()}
    key = unquote(urlsplit(reader_url).path.removeprefix("/read/"))
    with urlopen(urljoin(reader_url, "/api/library")) as response:
        paper = next(item for item in json.load(response)["items"] if item["id"] == key)
    pdf_url = urljoin(reader_url, f"/pdf/{urlsplit(reader_url).path.removeprefix('/read/')}.pdf")
    with urlopen(pdf_url) as response:
        expected_digest = sha256(response.read()).hexdigest()

    with tempfile.TemporaryDirectory(prefix="connector-save-") as scratch, sync_playwright() as playwright:
        work = Path(scratch)
        connector = work / "connector"
        zipfile.ZipFile(CONNECTOR_ZIP).extractall(connector)
        context = playwright.chromium.launch_persistent_context(
            work / "profile",
            executable_path=chromium,
            headless=True,
            args=[f"--disable-extensions-except={connector}", f"--load-extension={connector}"],
        )
        worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
        worker.evaluate(
            """async () => {
                await Zotero.initDeferred.promise;
                await Zotero.Translators.init();
            }"""
        )
        page = context.new_page()
        page.goto(reader_url, wait_until="load")
        worker.evaluate(
            """async (url) => {
                const [tab] = await chrome.tabs.query({ url });
                for (let i = 0; i < 100; i++) {
                    const info = Zotero.Connector_Browser.getTabInfo(tab.id);
                    if (info.translators && info.translators.length) {
                        return Zotero.Connector_Browser.saveWithTranslator(tab, 0, { fallbackOnFailure: true });
                    }
                    await new Promise((resolve) => setTimeout(resolve, 200));
                }
                throw new Error("no Zotero translator matched " + url);
            }""",
            reader_url,
        )
        deadline = time.monotonic() + 60
        while True:
            saved = [item for item in top_items() if item["key"] not in before and item["title"] == paper["title"]]
            if saved:
                break
            assert time.monotonic() < deadline, f"No new Zotero item with title {paper['title']!r}"
            time.sleep(1)
        item, = saved
        while True:
            children = zotero_json(f"/{item['key']}/children?format=json")
            attachments = [child["data"] for child in children if child["data"].get("contentType") == "application/pdf"]
            files = [file for a in attachments for file in (storage / a["key"]).glob("*.pdf")]
            if files and sha256(files[0].read_bytes()).hexdigest() == expected_digest:
                break
            assert time.monotonic() < deadline, f"Zotero item {item['key']} has no attachment matching {pdf_url}"
            time.sleep(1)
        page.screenshot(path=screenshot)
        context.close()

    print(
        json.dumps(
            {
                "item": {k: item[k] for k in ("key", "itemType", "title", "url", "accessDate", "dateAdded")},
                "attachments": [
                    {"key": a["key"], "title": a["title"], "url": a.get("url"), "sha256": sha256(f.read_bytes()).hexdigest()}
                    for a, f in zip(attachments, files, strict=True)
                ],
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    app()
