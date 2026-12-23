import io
import json
import os
import re
import signal
import stat
import subprocess
import sys
import threading
import time
import zipfile
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Literal
from urllib.parse import unquote

import mineru as mineru_sdk
import pikepdf
import pytest

from pdfbucket_extractors import mineru_precise
from pdfbucket_extractors.chunks import ExtractionError, Progress, chunk_results

FIXTURES = Path(__file__).resolve().parent / "fixtures"
MINERU = FIXTURES / "mineru-ten-page-notes"
CROSS_PAGE = FIXTURES / "mineru-cross-page"
TEN_PAGE_NOTES = FIXTURES / "ten-page-notes.pdf"
LONG_NOTES = FIXTURES / "long-notes.pdf"
PLUGIN = Path(sys.executable).with_name("pdfbucket-mineru-precise")
ANCHOR = re.compile(r"<!-- page (\d+) -->")


def result_zip(result: Path, batch: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name in ("full.md", "content_list.json", "layout.json"):
            archive.write(result / name, f"result/{name}")
        for image in sorted(result.glob("images/*")):
            archive.write(image, f"result/images/{image.name}")
        archive.writestr(f"result/images/{batch}.jpg", f"image of {batch}")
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


def page_sections(output: Path) -> list[tuple[int, str]]:
    lines = (output / "extraction.md").read_text().splitlines(keepends=True)
    entries = json.loads((output / "artifacts" / "pages.json").read_text())
    return [(entry["page"], "".join(lines[entry["first_line"] - 1 : entry["last_line"]])) for entry in entries]


def first_pages(pdf: Path, count: int) -> Path:
    with pikepdf.open(TEN_PAGE_NOTES) as source, pikepdf.new() as document:
        document.pages.extend(source.pages[:count])
        document.save(pdf)
    return pdf


def repeated_notes(directory: Path, count: int) -> Path:
    directory.mkdir()
    blocks = json.loads((MINERU / "content_list.json").read_text())
    layout = json.loads((MINERU / "layout.json").read_text())
    starts = range(0, count, len(layout["pdf_info"]))
    (directory / "content_list.json").write_text(json.dumps([{**block, "page_idx": block["page_idx"] + start} for start in starts for block in blocks]))
    layout["pdf_info"] = [{**page, "page_idx": page["page_idx"] + start} for start in starts for page in layout["pdf_info"]]
    (directory / "layout.json").write_text(json.dumps(layout))
    (directory / "full.md").write_text("")
    return directory


@dataclass
class MinerU:
    """A stand-in for MinerU's batch API that records what the plugin asks of it."""

    origin: str = ""
    result: Path = MINERU
    chunk_results: dict[str, Path] = field(default_factory=dict)
    fail_first_batch_of: set[str] = field(default_factory=set)
    busy_first_poll: bool = False
    busy_first_download: bool = False
    interruption: Literal["none", "killed before it lands", "killed after it lands", "answer lost"] = "none"
    interrupted_upload: int = 1
    upload_urls_expired: bool = False
    lose_first_batch_answer: bool = False
    refuse_token: bool = False
    refused_tokens: int = 0
    refuse_downloads: bool = False
    refused_creations: int = 0
    broken_creation: bool = False
    broken_creations: int = 0
    stalled_upload_seconds: float = 0
    unfinished_polls: int = 0
    plugin: subprocess.Popen[str] | None = None
    submissions: list[str] = field(default_factory=list)
    uploads: set[str] = field(default_factory=set)
    upload_requests: list[str] = field(default_factory=list)
    polls: Counter[str] = field(default_factory=Counter)
    downloads: Counter[str] = field(default_factory=Counter)

    def kill_plugin(self) -> None:
        assert self.plugin is not None
        self.plugin.kill()
        self.plugin.wait()

    def pages(self, batch: str) -> str:
        return self.submissions[int(batch.removeprefix("batch-"))].split("-pages-")[1]

    def batch_state(self, batch: str) -> dict[str, str]:
        data_id = self.submissions[int(batch.removeprefix("batch-"))]
        pages = self.pages(batch)
        if pages in self.fail_first_batch_of and self.submissions.count(data_id) == 1:
            return {"state": "failed", "err_msg": "file parsing failed"}
        if batch not in self.uploads:
            assert self.interruption == "killed before it lands", f"{batch} polled before its upload"
            return {"state": "waiting-file"}
        if self.polls.total() <= self.unfinished_polls:
            return {"state": "running"}
        return {"state": "done", "full_zip_url": f"{self.origin}/zip/{batch}?signature=download-secret"}


def handler(mineru: MinerU) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def answer(self, status: int, body: bytes, content_type: str = "application/json", retry_after: int | None = None) -> None:
            self.send_response(status)
            if retry_after is not None:
                self.send_header("Retry-After", str(retry_after))
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def envelope(self, data: dict[str, str | list[str] | list[dict[str, str]]]) -> None:
            self.answer(200, json.dumps({"code": 0, "msg": "ok", "data": data}).encode())

        def do_POST(self) -> None:
            assert self.path == "/api/v4/file-urls/batch"
            assert self.headers["Authorization"] == "Bearer test-token"
            if mineru.refuse_token:
                mineru.refused_tokens += 1
                self.answer(401, b'{"msgCode":"A0202","msg":"user authenticate failed"}')
                return
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if mineru.refused_creations:
                mineru.refused_creations -= 1
                self.answer(429, b"too many requests", "text/plain", retry_after=1)
                return
            if mineru.broken_creation:
                mineru.broken_creations += 1
                self.answer(500, b"internal error", "text/plain")
                return
            batch = f"batch-{len(mineru.submissions)}"
            mineru.submissions.append(request["files"][0]["data_id"])
            if mineru.lose_first_batch_answer and batch == "batch-0":
                self.close_connection = True
                return
            self.envelope({"batch_id": batch, "file_urls": [f"{mineru.origin}/upload/{batch}?signature=upload-secret"]})

        def do_PUT(self) -> None:
            assert "Authorization" not in self.headers
            body = self.rfile.read(int(self.headers["Content-Length"]))
            assert body.startswith(b"%PDF-")
            batch = self.path.removeprefix("/upload/").removesuffix("?signature=upload-secret")
            mineru.upload_requests.append(batch)
            if mineru.stalled_upload_seconds and len(mineru.upload_requests) == 1:
                time.sleep(mineru.stalled_upload_seconds)
                self.close_connection = True
                return
            interruption = mineru.interruption if len(mineru.upload_requests) == mineru.interrupted_upload else "none"
            if interruption == "killed before it lands":
                mineru.kill_plugin()
                return
            if mineru.upload_urls_expired and batch == "batch-0":
                self.answer(403, b"Request has expired", "text/plain")
                return
            mineru.uploads.add(batch)
            if interruption == "killed after it lands":
                mineru.kill_plugin()
                return
            if interruption == "answer lost":
                self.close_connection = True
                return
            self.answer(200, b"", "text/plain")

        def do_GET(self) -> None:
            if self.path.startswith("/zip/"):
                batch = self.path.removeprefix("/zip/").removesuffix("?signature=download-secret")
                mineru.downloads[batch] += 1
                if mineru.refuse_downloads:
                    self.answer(403, b"Request has expired", "text/plain")
                    return
                if mineru.busy_first_download and mineru.downloads.total() == 1:
                    self.answer(503, b"busy", "text/plain")
                    return
                self.answer(200, result_zip(mineru.chunk_results.get(mineru.pages(batch), mineru.result), batch), "application/zip")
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
def mineru(tmp_path: Path) -> Iterator[MinerU]:
    fake = MinerU(chunk_results={"0001-0200": repeated_notes(tmp_path / "long-notes-result", 200)})
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(fake))
    fake.origin = f"http://127.0.0.1:{server.server_address[1]}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield fake
    server.shutdown()


def run_plugin(mineru: MinerU, output: Path, cache: Path, pdf: Path = LONG_NOTES) -> subprocess.CompletedProcess[str]:
    output.mkdir()
    command = [PLUGIN, pdf, output, f"{mineru.origin}/api/v4"]
    env = {**os.environ, "MINERU_API_TOKEN": "test-token", "XDG_CACHE_HOME": str(cache)}
    with subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as plugin:
        mineru.plugin = plugin
        stdout, stderr = plugin.communicate()
    return subprocess.CompletedProcess(command, plugin.returncode, stdout, stderr)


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
    assert anchors(markdown) == list(range(1, 211))
    assert list((cache / "pdfbucket" / "mineru-precise").iterdir()) == []


def test_every_failed_chunk_is_reported(mineru: MinerU, tmp_path: Path) -> None:
    mineru.fail_first_batch_of = {"0001-0200", "0201-0210"}

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache")

    assert completed.returncode != 0
    assert "2 of 2 chunks failed" in completed.stderr
    assert "pages 1-200: MinerU task failed: file parsing failed" in completed.stderr
    assert "pages 201-210: MinerU task failed: file parsing failed" in completed.stderr


def test_a_transient_poll_failure_resumes_polling_the_submitted_batch(mineru: MinerU, tmp_path: Path) -> None:
    mineru.busy_first_poll = True

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache")

    assert completed.returncode == 0, completed.stderr
    assert len(mineru.submissions) == 2
    assert mineru.polls == {"batch-0": 2, "batch-1": 2}
    assert (tmp_path / "output" / "artifacts" / "layout.json").is_file()


def test_a_transient_download_failure_does_not_submit_the_chunk_again(mineru: MinerU, tmp_path: Path) -> None:
    mineru.busy_first_download = True

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache")

    assert completed.returncode == 0, completed.stderr
    assert len(mineru.submissions) == 2
    assert mineru.downloads == {"batch-0": 2, "batch-1": 1}


def test_a_lost_upload_answer_repeats_the_upload_to_the_same_batch(mineru: MinerU, tmp_path: Path) -> None:
    mineru.interruption = "answer lost"

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", TEN_PAGE_NOTES)

    assert completed.returncode == 0, completed.stderr
    assert len(mineru.submissions) == 1
    assert mineru.upload_requests == ["batch-0", "batch-0"]


def test_a_run_killed_after_its_upload_landed_resumes_that_batch(mineru: MinerU, tmp_path: Path) -> None:
    mineru.interruption = "killed after it lands"
    mineru.interrupted_upload = 2
    cache = tmp_path / "cache"

    first = run_plugin(mineru, tmp_path / "first", cache)

    assert first.returncode == -signal.SIGKILL
    assert mineru.uploads == {"batch-0", "batch-1"}

    second = run_plugin(mineru, tmp_path / "second", cache)

    assert second.returncode == 0, second.stderr
    assert len(mineru.submissions) == 2
    assert mineru.upload_requests == ["batch-0", "batch-1"]
    assert mineru.downloads == {"batch-0": 1, "batch-1": 1}
    assert anchors((tmp_path / "second" / "extraction.md").read_text()) == list(range(1, 211))


def test_a_run_killed_before_its_upload_landed_uploads_to_that_batch(mineru: MinerU, tmp_path: Path) -> None:
    mineru.interruption = "killed before it lands"
    cache = tmp_path / "cache"

    first = run_plugin(mineru, tmp_path / "first", cache, TEN_PAGE_NOTES)

    assert first.returncode == -signal.SIGKILL
    assert mineru.uploads == set()
    assert [stat.S_IMODE(receipt.stat().st_mode) for receipt in cache.rglob("receipt.json")] == [0o600]

    second = run_plugin(mineru, tmp_path / "second", cache, TEN_PAGE_NOTES)

    assert second.returncode == 0, second.stderr
    assert len(mineru.submissions) == 1
    assert mineru.upload_requests == ["batch-0", "batch-0"]


def test_a_batch_whose_upload_url_expired_unused_is_replaced_in_the_same_run(mineru: MinerU, tmp_path: Path) -> None:
    mineru.interruption = "killed before it lands"
    mineru.upload_urls_expired = True
    cache = tmp_path / "cache"
    run_plugin(mineru, tmp_path / "first", cache, TEN_PAGE_NOTES)

    second = run_plugin(mineru, tmp_path / "second", cache, TEN_PAGE_NOTES)

    assert second.returncode == 0, second.stderr
    assert mineru.upload_requests == ["batch-0", "batch-0", "batch-1"]
    assert len(mineru.submissions) == 2
    assert mineru.uploads == {"batch-1"}


def test_a_batch_whose_stored_url_expiry_has_passed_is_replaced_without_an_upload_to_it(mineru: MinerU, tmp_path: Path) -> None:
    mineru.interruption = "killed before it lands"
    cache = tmp_path / "cache"
    started = datetime.now(UTC)
    run_plugin(mineru, tmp_path / "first", cache, TEN_PAGE_NOTES)
    ended = datetime.now(UTC)
    [stored] = cache.rglob("receipt.json")
    receipt = json.loads(stored.read_text())

    assert "upload_url_expires" in receipt
    assert started <= datetime.fromisoformat(receipt["upload_url_expires"]) - timedelta(hours=24) <= ended

    stored.write_text(json.dumps({**receipt, "upload_url_expires": started.isoformat()}))
    second = run_plugin(mineru, tmp_path / "second", cache, TEN_PAGE_NOTES)

    assert second.returncode == 0, second.stderr
    assert mineru.upload_requests == ["batch-0", "batch-1"]
    assert mineru.uploads == {"batch-1"}


def test_a_refused_upload_is_reported_without_its_signed_url(mineru: MinerU, tmp_path: Path) -> None:
    mineru.upload_urls_expired = True

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", TEN_PAGE_NOTES)

    assert completed.returncode != 0
    assert "pages 1-10: HTTP 403 from 127.0.0.1: Request has expired" in completed.stderr
    assert "upload-secret" not in completed.stderr
    assert len(mineru.submissions) == 1


def test_a_refused_download_is_reported_without_its_signed_url(mineru: MinerU, tmp_path: Path) -> None:
    mineru.refuse_downloads = True

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", TEN_PAGE_NOTES)

    assert completed.returncode != 0
    assert "pages 1-10: HTTP 403 from 127.0.0.1: Request has expired" in completed.stderr
    assert "download-secret" not in completed.stderr
    assert len(mineru.submissions) == 1


def test_a_lost_batch_creation_answer_is_reported_as_unknown_and_not_repeated(mineru: MinerU, tmp_path: Path) -> None:
    mineru.lose_first_batch_answer = True
    cache = tmp_path / "cache"

    first = run_plugin(mineru, tmp_path / "first", cache, TEN_PAGE_NOTES)

    assert first.returncode != 0
    assert "pages 1-10: the answer to the batch creation was lost, so its outcome is unknown; no file was sent" in first.stderr
    assert len(mineru.submissions) == 1
    assert mineru.upload_requests == []

    second = run_plugin(mineru, tmp_path / "second", cache, TEN_PAGE_NOTES)

    assert second.returncode == 0, second.stderr
    assert len(mineru.submissions) == 2


def test_a_batch_creation_that_ends_in_a_server_error_is_reported_as_unknown_and_not_repeated(mineru: MinerU, tmp_path: Path) -> None:
    mineru.broken_creation = True

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", TEN_PAGE_NOTES)

    assert completed.returncode == 1
    assert "pages 1-10: the outcome of the batch creation is unknown; no file was sent (HTTP 500 from 127.0.0.1: internal error)" in completed.stderr
    assert mineru.broken_creations == 1
    assert mineru.upload_requests == []


def test_a_refused_token_is_reported_with_minerus_reason(mineru: MinerU, tmp_path: Path) -> None:
    mineru.refuse_token = True

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", TEN_PAGE_NOTES)

    assert completed.returncode != 0
    assert "pages 1-10: HTTP 401 from 127.0.0.1" in completed.stderr
    assert "user authenticate failed" in completed.stderr
    assert "test-token" not in completed.stderr


def test_a_failure_text_is_the_pages_and_the_reason_without_a_traceback(mineru: MinerU, tmp_path: Path) -> None:
    mineru.refuse_token = True

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", TEN_PAGE_NOTES)

    assert completed.returncode == 1
    assert completed.stderr == 'pages 1-10: HTTP 401 from 127.0.0.1: {"msgCode":"A0202","msg":"user authenticate failed"} (authentication failure)\n'


def test_a_rate_limited_batch_creation_is_repeated_after_the_named_wait(mineru: MinerU, tmp_path: Path) -> None:
    mineru.refused_creations = 1

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", TEN_PAGE_NOTES)

    assert completed.returncode == 0, completed.stderr
    assert mineru.refused_creations == 0
    assert len(mineru.submissions) == 1


def test_a_batch_that_outlasts_the_time_limit_of_the_caller_is_queried_again_by_the_next_run(mineru: MinerU, tmp_path: Path) -> None:
    mineru.unfinished_polls = 1

    with mineru_sdk.MinerU("test-token", base_url=f"{mineru.origin}/api/v4") as client:
        with (
            pytest.raises(ExtractionError, match="batch batch-0 is still running after 1s"),
            chunk_results(mineru_precise.provider(client, poll_seconds=1), TEN_PAGE_NOTES, [(0, 10)], tmp_path),
        ):
            pass
        with chunk_results(mineru_precise.provider(client), TEN_PAGE_NOTES, [(0, 10)], tmp_path) as chunks:
            pages = mineru_precise.page_bodies(TEN_PAGE_NOTES, mineru_precise.document(chunks))

    assert [number for number, _ in pages] == list(range(1, 11))
    assert len(mineru.submissions) == 1
    assert mineru.upload_requests == ["batch-0"]


def test_an_upload_that_outlasts_the_time_limit_of_the_caller_is_repeated_to_the_same_batch(mineru: MinerU, tmp_path: Path) -> None:
    mineru.stalled_upload_seconds = 2

    with (
        mineru_sdk.MinerU("test-token", base_url=f"{mineru.origin}/api/v4") as client,
        chunk_results(mineru_precise.provider(client, upload_seconds=0.5), TEN_PAGE_NOTES, [(0, 10)], tmp_path) as chunks,
    ):
        assert len(chunks) == 1

    assert len(mineru.submissions) == 1
    assert mineru.upload_requests == ["batch-0", "batch-0"]


def test_a_caller_sees_each_step_of_a_batch_without_its_signed_urls(mineru: MinerU, tmp_path: Path) -> None:
    mineru.busy_first_poll = True
    steps: list[Progress] = []

    with (
        mineru_sdk.MinerU("test-token", base_url=f"{mineru.origin}/api/v4") as client,
        chunk_results(mineru_precise.provider(client), TEN_PAGE_NOTES, [(0, 10)], tmp_path, report=steps.append),
    ):
        pass

    assert [(step.event, step.job, step.state) for step in steps] == [
        ("started", None, None),
        ("submitted", "batch-0", None),
        ("uploaded", "batch-0", None),
        ("retrying", None, None),
        ("polled", "batch-0", "done"),
        ("downloaded", "batch-0", None),
        ("finished", None, None),
    ]
    assert {(step.provider, step.first_page, step.last_page) for step in steps} == {("mineru-precise", 1, 10)}
    waited = steps[4].elapsed_seconds
    assert waited is not None
    assert 2 <= waited < 60
    assert "signature=" not in repr(steps)
    assert "test-token" not in repr(steps)


def test_a_refused_token_stops_the_run_at_the_first_chunk(mineru: MinerU, tmp_path: Path) -> None:
    mineru.refuse_token = True

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache")

    assert completed.returncode != 0
    assert mineru.refused_tokens == 1
    assert "authentication" in completed.stderr


def test_a_two_chunk_result_keeps_every_block_page_and_image_across_a_rerun(mineru: MinerU, tmp_path: Path) -> None:
    mineru.fail_first_batch_of = {"0201-0210"}
    cache = tmp_path / "cache"
    assert run_plugin(mineru, tmp_path / "first", cache).returncode != 0

    completed = run_plugin(mineru, tmp_path / "output", cache)

    assert completed.returncode == 0, completed.stderr
    assert mineru.downloads == {"batch-0": 1, "batch-2": 1}
    artifacts = tmp_path / "output" / "artifacts"
    blocks = json.loads((MINERU / "content_list.json").read_text())
    assert json.loads((artifacts / "content_list.json").read_text()) == [{**block, "page_idx": block["page_idx"] + start} for start in range(0, 210, 10) for block in blocks]
    layout = json.loads((MINERU / "layout.json").read_text())
    pages = [{**page, "page_idx": page["page_idx"] + start} for start in range(0, 210, 10) for page in layout["pdf_info"]]
    assert json.loads((artifacts / "layout.json").read_text()) == {**layout, "pdf_info": pages}
    assert {image.name: image.read_text() for image in (artifacts / "images").iterdir()} == {
        "batch-0.jpg": "image of batch-0",
        "batch-2.jpg": "image of batch-2",
    }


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

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", first_pages(tmp_path / "two-pages.pdf", 2))

    assert completed.returncode == 0, completed.stderr
    markdown = (tmp_path / "output" / "extraction.md").read_text()
    assert anchors(markdown) == [1, 2]
    page_one, page_two = re.split(r"<!-- page \d+ -->\n\n", markdown)[1:]
    assert not page_one.startswith("<!-- page 1 continues")
    assert page_two.startswith("<!-- page 2 continues the last text paragraph before this anchor -->\n\n$$\n\\begin{array}{c c c c c} M _ {0} ^ {f}")
    assert page_one.rstrip().endswith("the spaces of (3.15.1) fit into the commutative diagram")
    marker = "<!-- page 2 continues the last text paragraph before this anchor -->\n\n"
    assert without_anchors(markdown.replace(marker, "")).rstrip("\n") == (CROSS_PAGE / "full.md").read_text().rstrip("\n")


def written_result(directory: Path, pages: list[list[dict[str, str | int | list[str]]]], images: dict[str, bytes]) -> Path:
    (directory / "images").mkdir(parents=True)
    content = [{**block, "page_idx": index} for index, body in enumerate(pages) for block in [*body, {"type": "page_number", "text": str(index + 1)}]]
    (directory / "content_list.json").write_text(json.dumps(content))
    layout = [
        {"page_idx": index, "para_blocks": [{"type": block["type"]} for block in body], "discarded_blocks": [{"type": "page_number"}]} for index, body in enumerate(pages)
    ]
    (directory / "layout.json").write_text(json.dumps({"pdf_info": layout}))
    (directory / "full.md").write_text("")
    for name, payload in images.items():
        (directory / "images" / name).write_bytes(payload)
    return directory


def test_each_block_type_becomes_its_markdown_piece_and_discarded_blocks_are_left_out(mineru: MinerU, tmp_path: Path) -> None:
    blocks: list[dict[str, str | int | list[str]]] = [
        {"type": "text", "text": "Title", "text_level": 1},
        {"type": "text", "text": "Body."},
        {"type": "ref_text", "text": "[1] A. Author."},
        {"type": "phonetic", "text": "pin yin"},
        {"type": "equation", "text": "$$\nx = 1\n$$", "text_format": "latex"},
        {"type": "list", "sub_type": "text", "list_items": ["first", "second"]},
        {"type": "image", "img_path": "images/a.jpg", "content": "", "image_caption": ["Figure 1."], "image_footnote": []},
        {"type": "chart", "img_path": "images/c.jpg", "content": "chart data", "chart_caption": [], "chart_footnote": ["Source."]},
        {"type": "table", "img_path": "images/t.jpg", "table_caption": ["Table 1."], "table_body": "<table><tr><td>1</td></tr></table>", "table_footnote": []},
        {"type": "table", "img_path": "images/u.jpg", "table_caption": [], "table_footnote": []},
        {"type": "code", "sub_type": "code", "code_caption": ["Listing 1."], "code_body": "```python\nprint(1)\n```"},
    ]
    mineru.result = written_result(tmp_path / "result", [blocks], {name: name.encode() for name in ("a.jpg", "c.jpg", "t.jpg", "u.jpg")})

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", first_pages(tmp_path / "one-page.pdf", 1))

    assert completed.returncode == 0, completed.stderr
    assert (tmp_path / "output" / "extraction.md").read_text() == (
        "<!-- page 1 -->\n\n"
        "# Title\n\n"
        "Body.\n\n"
        "[1] A. Author.\n\n"
        "pin yin\n\n"
        "$$\nx = 1\n$$\n\n"
        "first  \nsecond\n\n"
        "![](one-page.extraction/images/a.jpg)\nFigure 1.\n\n"
        "![](one-page.extraction/images/c.jpg)\nchart data\nSource.\n\n"
        "Table 1.\n<table><tr><td>1</td></tr></table>\n\n"
        "![](one-page.extraction/images/u.jpg)\n\n"
        "Listing 1.\n```python\nprint(1)\n```\n"
    )


def test_a_body_block_of_an_unknown_type_stops_the_plugin_without_markdown(mineru: MinerU, tmp_path: Path) -> None:
    mineru.result = written_result(tmp_path / "result", [[{"type": "sidebar", "text": "aside"}]], {})

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", first_pages(tmp_path / "one-page.pdf", 1))

    assert completed.returncode != 0
    assert "sidebar" in completed.stderr
    assert not (tmp_path / "output" / "extraction.md").exists()


def text(content: str) -> dict[str, str | int | list[str]]:
    return {"type": "text", "text": content}


def image(name: str) -> dict[str, str | int | list[str]]:
    return {"type": "image", "img_path": f"images/{name}", "content": "", "image_caption": [], "image_footnote": []}


def test_a_line_of_the_paper_that_looks_like_an_anchor_does_not_move_a_page(mineru: MinerU, tmp_path: Path) -> None:
    mineru.result = written_result(tmp_path / "result", [[text("The marker is"), text("<!-- page 2 -->"), text("on page one.")], [], [text("Page three.")]], {})

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", first_pages(tmp_path / "markers.pdf", 3))

    assert completed.returncode == 0, completed.stderr
    assert page_sections(tmp_path / "output") == [
        (1, "<!-- page 1 -->\n\nThe marker is\n\n<!-- page 2 -->\n\non page one.\n\n"),
        (2, "<!-- page 2 -->\n\n"),
        (3, "<!-- page 3 -->\n\nPage three.\n"),
    ]


def test_a_result_without_every_submitted_page_fails_and_a_rerun_submits_the_pages_again(mineru: MinerU, tmp_path: Path) -> None:
    pdf = first_pages(tmp_path / "short.pdf", 2)
    mineru.result = written_result(tmp_path / "short", [[text("Page one.")]], {})

    first = run_plugin(mineru, tmp_path / "first", tmp_path / "cache", pdf)

    assert first.returncode != 0
    assert "pages 1-2: " in first.stderr
    assert list((tmp_path / "first").iterdir()) == []

    mineru.result = written_result(tmp_path / "complete", [[text("Page one.")], [text("Page two.")]], {})
    second = run_plugin(mineru, tmp_path / "second", tmp_path / "cache", pdf)

    assert second.returncode == 0, second.stderr
    assert len(mineru.submissions) == 2
    assert [page for page, _ in page_sections(tmp_path / "second")] == [1, 2]


def test_a_result_that_lacks_a_content_block_of_a_page_fails(mineru: MinerU, tmp_path: Path) -> None:
    mineru.result = written_result(tmp_path / "result", [[text("First."), text("Second.")]], {})
    (mineru.result / "content_list.json").write_text(json.dumps([{**text("First."), "page_idx": 0}]))

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", first_pages(tmp_path / "one-page.pdf", 1))

    assert completed.returncode != 0
    assert "pages 1-1: " in completed.stderr
    assert list((tmp_path / "output").iterdir()) == []


def two_chunks_with_images(directory: Path, first: str, second: str) -> dict[str, Path]:
    blank: list[list[dict[str, str | int | list[str]]]] = [[] for _ in range(199)]
    return {
        "0001-0200": written_result(directory / "first", [[image(first)], *blank], {first: b"first figure"}),
        "0201-0210": written_result(directory / "second", [[image(second)], *blank[:9]], {second: b"second figure"}),
    }


def test_the_images_of_every_chunk_are_files_that_the_markdown_names(mineru: MinerU, tmp_path: Path) -> None:
    mineru.chunk_results = two_chunks_with_images(tmp_path / "results", "one.jpg", "two.jpg")

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache")

    assert completed.returncode == 0, completed.stderr
    paper = tmp_path / "paper"
    paper.mkdir()
    (tmp_path / "output" / "artifacts").rename(paper / "long-notes.extraction")
    references = re.findall(r"!\[\]\((.*)\)", (tmp_path / "output" / "extraction.md").read_text())
    assert [(paper / unquote(reference)).read_bytes() for reference in references] == [b"first figure", b"second figure"]


def test_two_chunks_with_different_images_of_one_name_fail_the_extraction(mineru: MinerU, tmp_path: Path) -> None:
    mineru.chunk_results = two_chunks_with_images(tmp_path / "results", "figure.jpg", "figure.jpg")

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache")

    assert completed.returncode != 0
    assert "figure.jpg" in completed.stderr
    assert not (tmp_path / "output" / "extraction.md").exists()


@pytest.mark.parametrize("images", [{}, {"figure.jpg": b""}], ids=["missing", "empty"])
def test_a_named_image_without_its_file_fails_the_extraction(mineru: MinerU, tmp_path: Path, images: dict[str, bytes]) -> None:
    mineru.result = written_result(tmp_path / "result", [[image("figure.jpg")]], images)

    completed = run_plugin(mineru, tmp_path / "output", tmp_path / "cache", first_pages(tmp_path / "one-page.pdf", 1))

    assert completed.returncode != 0
    assert "figure.jpg" in completed.stderr
    assert list((tmp_path / "output").iterdir()) == []
