import json
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from mineru import MinerU

from pdfbucket_extractors import mineru_flash
from pdfbucket_extractors.chunks import ExtractionError

TEN_PAGE_NOTES = Path(__file__).resolve().parent / "fixtures" / "ten-page-notes.pdf"
MARKDOWN = "# Ten Lectures on Integral Lattices\n\nA lattice is a free $\\mathbb{Z}$-module.\n"


@dataclass
class Flash:
    """A stand-in for MinerU's Flash API, which takes no token."""

    origin: str = ""
    failure: str | None = None
    rate_limited: int = 0
    requests: list[dict[str, str | bool]] = field(default_factory=list)
    uploads: list[bytes] = field(default_factory=list)


def handler(flash: Flash) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def answer(self, status: int, body: bytes, content_type: str = "application/json") -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def envelope(self, data: dict[str, str]) -> None:
            self.answer(200, json.dumps({"code": 0, "msg": "ok", "data": data}).encode())

        def do_POST(self) -> None:
            assert self.path == "/api/v1/agent/parse/file"
            assert "Authorization" not in self.headers
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if flash.rate_limited:
                flash.rate_limited -= 1
                self.answer(429, b"too many requests", "text/plain")
                return
            flash.requests.append(request)
            self.envelope({"task_id": "task-1", "file_url": f"{flash.origin}/upload/task-1"})

        def do_PUT(self) -> None:
            assert self.path == "/upload/task-1"
            flash.uploads.append(self.rfile.read(int(self.headers["Content-Length"])))
            self.answer(200, b"", "text/plain")

        def do_GET(self) -> None:
            if self.path == "/result/task-1.md":
                self.answer(200, MARKDOWN.encode(), "text/markdown; charset=utf-8")
                return
            assert self.path == "/api/v1/agent/parse/task-1"
            if flash.failure is None:
                self.envelope({"task_id": "task-1", "state": "done", "markdown_url": f"{flash.origin}/result/task-1.md"})
            else:
                self.envelope({"task_id": "task-1", "state": "failed", "err_msg": flash.failure})

        def log_message(self, fmt: str, *args: str | int) -> None:
            return

    return Handler


@pytest.fixture
def flash() -> Iterator[Flash]:
    fake = Flash()
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(fake))
    fake.origin = f"http://127.0.0.1:{server.server_address[1]}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield fake
    server.shutdown()


def markdown(flash: Flash, waits: list[tuple[str, float]]) -> str:
    with MinerU(flash_base_url=f"{flash.origin}/api/v1/agent") as client:
        return mineru_flash.markdown(client, TEN_PAGE_NOTES, language="en", reading="ocr", seconds=30, waiting=lambda error, seconds: waits.append((error.kind, seconds)))


def test_the_markdown_of_flash_is_returned_unchanged_without_a_token(flash: Flash, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("MINERU_TOKEN", raising=False)

    assert markdown(flash, []) == MARKDOWN
    assert flash.requests == [{"file_name": "ten-page-notes.pdf", "language": "en", "is_ocr": True}]
    assert flash.uploads == [TEN_PAGE_NOTES.read_bytes()]


def test_a_failed_flash_task_is_reported_with_its_reason(flash: Flash) -> None:
    flash.failure = "file page count exceeds the limit"

    with pytest.raises(ExtractionError, match="file page count exceeds the limit"):
        markdown(flash, [])


def test_a_rate_limited_flash_request_is_repeated_after_a_wait(flash: Flash) -> None:
    flash.rate_limited = 1
    waits: list[tuple[str, float]] = []

    assert markdown(flash, waits) == MARKDOWN
    assert waits == [("rate_limit", 15)]
    assert len(flash.requests) == 1
