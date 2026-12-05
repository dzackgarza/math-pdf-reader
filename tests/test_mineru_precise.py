import io
import json
import os
import re
import subprocess
import sys
import threading
import zipfile
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

FIXTURES = Path(__file__).resolve().parent / "fixtures"
MINERU = FIXTURES / "mineru-ten-page-notes"
CROSS_PAGE = FIXTURES / "mineru-cross-page"
TEN_PAGE_NOTES = FIXTURES / "ten-page-notes.pdf"
LONG_NOTES = FIXTURES / "long-notes.pdf"
PLUGIN = Path(sys.executable).with_name("pdfbucket-mineru-precise")
ANCHOR = re.compile(r"<!-- page (\d+) -->")


def result_zip(result: Path) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name in ("full.md", "content_list.json", "layout.json"):
            archive.write(result / name, f"result/{name}")
    return buffer.getvalue()


def anchors(markdown: str) -> list[int]:
    return [int(match.group(1)) for line in markdown.splitlines() if (match := ANCHOR.fullmatch(line))]


def without_anchors(markdown: str) -> str:
    lines = markdown.splitlines()
    kept: list[str] = []
    index = 0
    while index < len(lines):
        if ANCHOR.fullmatch(lines[index]):
            index += 2
            continue
        kept.append(lines[index])
        index += 1
    return "\n".join(kept)


@dataclass
class MinerU:
    """A stand-in for MinerU's batch API that records what the plugin asks of it."""

    origin: str = ""
    result: Path = MINERU
    fail_first_batch_of: set[str] = field(default_factory=set)
    busy_first_poll: bool = False
    submissions: list[str] = field(default_factory=list)
    uploads: set[str] = field(default_factory=set)
    polls: Counter[str] = field(default_factory=Counter)

    def batch_state(self, batch: str) -> dict[str, str]:
        data_id = self.submissions[int(batch.removeprefix("batch-"))]
        pages = data_id.split("-pages-")[1]
        if pages in self.fail_first_batch_of and self.submissions.count(data_id) == 1:
            return {"state": "failed", "err_msg": "file parsing failed"}
        assert batch in self.uploads, f"{batch} polled before its upload"
        return {"state": "done", "full_zip_url": f"{self.origin}/zip/{batch}"}


def handler(mineru: MinerU) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def answer(self, status: int, body: bytes, content_type: str = "application/json") -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def envelope(self, data: dict[str, str | list[str] | list[dict[str, str]]]) -> None:
            self.answer(200, json.dumps({"code": 0, "msg": "ok", "data": data}).encode())

        def do_POST(self) -> None:
            assert self.path == "/api/v4/file-urls/batch"
            assert self.headers["Authorization"] == "Bearer test-token"
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            batch = f"batch-{len(mineru.submissions)}"
            mineru.submissions.append(request["files"][0]["data_id"])
            self.envelope({"batch_id": batch, "file_urls": [f"{mineru.origin}/upload/{batch}"]})

        def do_PUT(self) -> None:
            assert "Authorization" not in self.headers
            body = self.rfile.read(int(self.headers["Content-Length"]))
            assert body.startswith(b"%PDF-")
            mineru.uploads.add(self.path.removeprefix("/upload/"))
            self.answer(200, b"", "text/plain")

        def do_GET(self) -> None:
            if self.path.startswith("/zip/"):
                self.answer(200, result_zip(mineru.result), "application/zip")
                return
            batch = self.path.removeprefix("/api/v4/extract-results/batch/")
            mineru.polls[batch] += 1
            if mineru.busy_first_poll and mineru.polls[batch] == 1:
                self.answer(503, b"busy", "text/plain")
                return
            self.envelope({"batch_id": batch, "extract_result": [mineru.batch_state(batch)]})

        def log_message(self, fmt: str, *args: str | int) -> None:
            return

    return Handler


@pytest.fixture
def mineru() -> Iterator[MinerU]:
    fake = MinerU()
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(fake))
    fake.origin = f"http://127.0.0.1:{server.server_address[1]}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield fake
    server.shutdown()


def run_plugin(mineru: MinerU, output: Path, cache: Path, pdf: Path = LONG_NOTES) -> subprocess.CompletedProcess[str]:
    output.mkdir()
    return subprocess.run(
        [PLUGIN, pdf, output, f"{mineru.origin}/api/v4"],
        env={**os.environ, "MINERU_API_TOKEN": "test-token", "XDG_CACHE_HOME": str(cache)},
        capture_output=True,
        text=True,
        check=False,
    )


def test_a_failed_chunk_keeps_the_finished_chunk_and_a_rerun_submits_only_the_failed_one(mineru: MinerU, tmp_path: Path) -> None:
    mineru.fail_first_batch_of = {"0201-0210"}
    cache = tmp_path / "cache"

    first = run_plugin(mineru, tmp_path / "first", cache)

    assert first.returncode != 0
    assert "1 of 2 chunks failed" in first.stderr
    assert "pages 201-210: MinerU task failed: file parsing failed" in first.stderr
    assert list((tmp_path / "first").iterdir()) == []

    second = run_plugin(mineru, tmp_path / "second", cache)

    assert second.returncode == 0, second.stderr
    assert [data_id.split("-pages-")[1] for data_id in mineru.submissions] == ["0001-0200", "0201-0210", "0201-0210"]
    markdown = (tmp_path / "second" / "extraction.md").read_text()
    assert anchors(markdown) == [*range(1, 11), *range(201, 211)]
    assert list((cache / "pdfbucket" / "mineru-precise").iterdir()) == []


def test_a_transient_poll_failure_resumes_polling_the_submitted_batch(mineru: MinerU, tmp_path: Path) -> None:
    mineru.busy_first_poll = True

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache")

    assert completed.returncode == 0, completed.stderr
    assert len(mineru.submissions) == 2
    assert mineru.polls == {"batch-0": 2, "batch-1": 2}
    assert (tmp_path / "output" / "artifacts" / "layout.json").is_file()


def test_each_page_gets_its_anchor_and_the_markdown_without_anchors_is_minerus_full_md(mineru: MinerU, tmp_path: Path) -> None:
    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", TEN_PAGE_NOTES)

    assert completed.returncode == 0, completed.stderr
    markdown = (tmp_path / "output" / "extraction.md").read_text()
    assert anchors(markdown) == list(range(1, 11))
    sections = re.split(r"<!-- page \d+ -->\n\n", markdown)[1:]
    assert sections[1].startswith("## 2 Gram matrices\n")
    assert sections[9].startswith("## 10 Niemeier lattices\n")
    assert without_anchors(markdown).rstrip("\n") == (MINERU / "full.md").read_text().rstrip("\n")


def test_a_page_that_continues_a_paragraph_of_the_page_before_is_marked(mineru: MinerU, tmp_path: Path) -> None:
    mineru.result = CROSS_PAGE

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", TEN_PAGE_NOTES)

    assert completed.returncode == 0, completed.stderr
    markdown = (tmp_path / "output" / "extraction.md").read_text()
    assert anchors(markdown) == [1, 2]
    page_one, page_two = re.split(r"<!-- page \d+ -->\n\n", markdown)[1:]
    assert not page_one.startswith("<!-- page 1 continues")
    assert page_two.startswith("<!-- page 2 continues the last text paragraph before this anchor -->\n\n$$\n\\begin{array}{c c c c c} M _ {0} ^ {f}")
    assert page_one.rstrip().endswith("the spaces of (3.15.1) fit into the commutative diagram")
    marker = "<!-- page 2 continues the last text paragraph before this anchor -->\n\n"
    assert without_anchors(markdown.replace(marker, "")).rstrip("\n") == (CROSS_PAGE / "full.md").read_text().rstrip("\n")


def one_page_result(directory: Path, body: list[dict[str, str | int | list[str]]]) -> Path:
    directory.mkdir()
    discarded = [{"type": "page_number", "text": "1", "page_idx": 0}]
    (directory / "content_list.json").write_text(json.dumps(body + discarded))
    page = {"page_idx": 0, "para_blocks": [{"type": block["type"]} for block in body], "discarded_blocks": [{"type": "page_number"}]}
    (directory / "layout.json").write_text(json.dumps({"pdf_info": [page]}))
    (directory / "full.md").write_text("")
    return directory


def test_each_block_type_becomes_its_markdown_piece_and_discarded_blocks_are_left_out(mineru: MinerU, tmp_path: Path) -> None:
    mineru.result = one_page_result(
        tmp_path / "result",
        [
            {"type": "text", "text": "Title", "text_level": 1, "page_idx": 0},
            {"type": "text", "text": "Body.", "page_idx": 0},
            {"type": "ref_text", "text": "[1] A. Author.", "page_idx": 0},
            {"type": "phonetic", "text": "pin yin", "page_idx": 0},
            {"type": "equation", "text": "$$\nx = 1\n$$", "text_format": "latex", "page_idx": 0},
            {"type": "list", "sub_type": "text", "list_items": ["first", "second"], "page_idx": 0},
            {"type": "image", "img_path": "images/a.jpg", "content": "", "image_caption": ["Figure 1."], "image_footnote": [], "page_idx": 0},
            {"type": "chart", "img_path": "images/c.jpg", "content": "chart data", "chart_caption": [], "chart_footnote": ["Source."], "page_idx": 0},
            {"type": "table", "img_path": "images/t.jpg", "table_caption": ["Table 1."], "table_body": "<table><tr><td>1</td></tr></table>", "table_footnote": [], "page_idx": 0},
            {"type": "table", "img_path": "images/u.jpg", "table_caption": [], "table_footnote": [], "page_idx": 0},
            {"type": "code", "sub_type": "code", "code_caption": ["Listing 1."], "code_body": "```python\nprint(1)\n```", "page_idx": 0},
        ],
    )

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", TEN_PAGE_NOTES)

    assert completed.returncode == 0, completed.stderr
    assert (tmp_path / "output" / "extraction.md").read_text() == (
        "<!-- page 1 -->\n\n"
        "# Title\n\n"
        "Body.\n\n"
        "[1] A. Author.\n\n"
        "pin yin\n\n"
        "$$\nx = 1\n$$\n\n"
        "first  \nsecond\n\n"
        "![](images/a.jpg)\nFigure 1.\n\n"
        "![](images/c.jpg)\nchart data\nSource.\n\n"
        "Table 1.\n<table><tr><td>1</td></tr></table>\n\n"
        "![](images/u.jpg)\n\n"
        "Listing 1.\n```python\nprint(1)\n```\n"
    )


def test_a_body_block_of_an_unknown_type_stops_the_plugin_without_markdown(mineru: MinerU, tmp_path: Path) -> None:
    mineru.result = one_page_result(tmp_path / "result", [{"type": "sidebar", "text": "aside", "page_idx": 0}])

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", TEN_PAGE_NOTES)

    assert completed.returncode != 0
    assert "sidebar" in completed.stderr
    assert not (tmp_path / "output" / "extraction.md").exists()
