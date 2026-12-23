import json
import os
import shutil
import subprocess
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import httpx
from playwright.sync_api import sync_playwright

from scripts.connector_save import save


def test_connector_saves_bucket_title_and_pdf(tmp_path: Path) -> None:
    profile = tmp_path / "profile"
    data = tmp_path / "data"
    profile.mkdir()
    data.mkdir()
    (tmp_path / "bucket").mkdir()
    (profile / "user.js").write_text(
        f'user_pref("extensions.zotero.dataDir", {json.dumps(str(data))});\n'
        'user_pref("extensions.zotero.useDataDir", true);\n'
        'user_pref("extensions.zotero.httpServer.localAPI.enabled", true);\n'
        'user_pref("extensions.zotero.firstRun2", false);\n'
    )
    zotero = subprocess.Popen(["zotero", "-no-remote", "-profile", str(profile)])
    manifest = tmp_path / "extractions.json"
    manifest.write_text('{"plugins":[]}')
    server = subprocess.Popen([
        "target/debug/pdf-bucket", "serve", str(tmp_path / "bucket"), "http://127.0.0.1:23119",
        str(manifest), "--index-export", str(tmp_path / "export/index.json"),
        "--config", "pdf-bucket.config.json", "--extensions", str(tmp_path / "extensions"),
        "--app-build", str(tmp_path / "build"), "--checkout", str(Path.cwd()),
    ], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        assert server.stdout is not None
        origin = server.stdout.readline().strip()
        fixture = Path(__file__).parent / "fixtures/lecture-notes.pdf"
        captured = httpx.post(f"{origin}/capture-bytes", files={"pdf": ("notes.pdf", fixture.read_bytes(), "application/pdf")},
                              data={"pdf_url": "https://example.org/notes.pdf", "title_hint": "Connector notes"})
        captured.raise_for_status()
        deadline = time.monotonic() + 40
        while True:
            assert zotero.poll() is None
            try:
                if httpx.post("http://127.0.0.1:23119/connector/getTranslators", json={}, timeout=40).is_success:
                    break
            except httpx.ConnectError:
                pass
            assert time.monotonic() < deadline, "Zotero did not answer the Connector's translator request"
            time.sleep(0.25)
        chromium = shutil.which("chromium")
        assert chromium is not None
        save(f"{origin}/read/{captured.json()['key']}", tmp_path / "connector.png", Path(chromium), data / "storage")
    finally:
        server.terminate()
        zotero.terminate()
        server.wait()
        zotero.wait()


def test_inspector_sends_pdf_to_selected_zotero_collection(tmp_path: Path) -> None:
    class SourcePage(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            body = b'<html><head><meta name="citation_title" content="Inspector notes"><meta name="citation_author" content="Ada Lovelace"></head></html>'
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: str) -> None:
            pass

    source = ThreadingHTTPServer(("127.0.0.1", 0), SourcePage)
    Thread(target=source.serve_forever, daemon=True).start()
    profile = tmp_path / "profile"
    data = tmp_path / "data"
    extensions = profile / "extensions"
    extensions.mkdir(parents=True)
    data.mkdir()
    (tmp_path / "bucket").mkdir()
    xpi = Path(os.environ["ZOTERO_WRITE_API_XPI"])
    assert xpi.is_file(), f"write API add-on is missing: {xpi}"
    shutil.copyfile(xpi, extensions / "local-write-api@dzackgarza.com.xpi")
    (profile / "user.js").write_text(
        f'user_pref("extensions.zotero.dataDir", {json.dumps(str(data))});\n'
        'user_pref("extensions.zotero.useDataDir", true);\n'
        'user_pref("extensions.zotero.httpServer.localAPI.enabled", true);\n'
        'user_pref("extensions.zotero.firstRun2", false);\n'
        'user_pref("extensions.autoDisableScopes", 0);\n'
        'user_pref("extensions.enabledScopes", 15);\n'
    )
    zotero = subprocess.Popen(["zotero", "-no-remote", "-profile", str(profile)])
    manifest = tmp_path / "extractions.json"
    manifest.write_text('{"plugins":[]}')
    server = subprocess.Popen([
        "target/debug/pdf-bucket", "serve", str(tmp_path / "bucket"), "http://127.0.0.1:23119",
        str(manifest), "--index-export", str(tmp_path / "export/index.json"),
        "--config", "pdf-bucket.config.json", "--extensions", str(tmp_path / "extensions"),
        "--app-build", str(tmp_path / "build"), "--checkout", str(Path.cwd()),
    ], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        assert server.stdout is not None
        origin = server.stdout.readline().strip()
        fixture = Path(__file__).parent / "fixtures/lecture-notes.pdf"
        captured = httpx.post(f"{origin}/capture-bytes", files={"pdf": ("notes.pdf", fixture.read_bytes(), "application/pdf")},
                              data={"pdf_url": f"http://127.0.0.1:{source.server_port}/notes", "title_hint": "Inspector notes"})
        captured.raise_for_status()
        key = captured.json()["key"]
        deadline = time.monotonic() + 40
        while True:
            assert zotero.poll() is None
            try:
                response = httpx.get("http://127.0.0.1:23119/version")
                if response.is_success:
                    assert response.json()["version"] == "3.11.2"
                    break
            except httpx.ConnectError:
                pass
            assert time.monotonic() < deadline, "write API did not open in the disposable Zotero profile"
            time.sleep(0.25)
        collection = httpx.post("http://127.0.0.1:23119/write", json={"operation": "create_collection", "name": "Inspector transfer"}, timeout=20)
        collection.raise_for_status()
        while True:
            selected = httpx.post("http://127.0.0.1:23119/write", json={"operation": "get_selected_collection"})
            if selected.is_success:
                break
            assert time.monotonic() < deadline, f"collection was not selected: {selected.text}"
            time.sleep(0.25)
        collection_key = selected.json()["details"]["collection_key"]
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=shutil.which("chromium"), headless=True)
            page = browser.new_page()
            page.goto(origin)
            page.locator(f'tr[data-item-id="{key}"]').click()
            page.get_by_role("button", name="Send to Zotero", exact=True).click()
            page.get_by_text("Sent to Zotero", exact=False).wait_for(timeout=15000)
            browser.close()
        library = httpx.get(f"{origin}/api/library")
        library.raise_for_status()
        assert all(item["id"] != key for item in library.json()["items"])
        items = httpx.get("http://127.0.0.1:23119/api/users/0/items/top?format=json")
        items.raise_for_status()
        matching = [item["data"] for item in items.json() if collection_key in item["data"].get("collections", [])]
        assert len(matching) == 1
        children = httpx.get(f"http://127.0.0.1:23119/api/users/0/items/{matching[0]['key']}/children?format=json")
        children.raise_for_status()
        assert [item["data"]["contentType"] for item in children.json()].count("application/pdf") == 1
    finally:
        source.shutdown()
        server.terminate()
        zotero.terminate()
        server.wait()
        zotero.wait()
