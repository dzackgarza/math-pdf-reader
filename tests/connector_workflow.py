import json
import shutil
import subprocess
import time
from pathlib import Path

import httpx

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
                if httpx.get("http://127.0.0.1:23119/api/users/0/items").is_success:
                    break
            except httpx.ConnectError:
                pass
            assert time.monotonic() < deadline, "Zotero did not open the disposable library"
            time.sleep(0.25)
        chromium = shutil.which("chromium")
        assert chromium is not None
        save(f"{origin}/read/{captured.json()['key']}", tmp_path / "connector.png", Path(chromium), data / "storage")
    finally:
        server.terminate()
        zotero.terminate()
        server.wait()
        zotero.wait()
