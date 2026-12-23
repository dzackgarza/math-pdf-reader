import base64
import io
import json
import os
import re
import subprocess
import sys
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

import pikepdf
import pytest

from pdfbucket_extractors import mistral_ocr
from pdfbucket_extractors.chunks import Progress, chunk_results

FIXTURES = Path(__file__).resolve().parent / "fixtures"
TEN_PAGE_NOTES = FIXTURES / "ten-page-notes.pdf"
LONG_NOTES = FIXTURES / "long-notes.pdf"
PLUGIN = Path(sys.executable).with_name("pdfbucket-mistral-ocr")


type OcrImage = dict[str, str | int | None]
type OcrPage = dict[str, int | str | None | list[OcrImage]]


def ocr_image(name: str, payload: bytes) -> OcrImage:
    data = f"data:image/jpeg;base64,{base64.b64encode(payload).decode()}"
    return {"id": name, "top_left_x": 0, "top_left_y": 0, "bottom_right_x": 10, "bottom_right_y": 10, "image_base64": data}


def ocr_page(index: int, markdown: str, images: list[OcrImage] | None = None) -> OcrPage:
    return {"index": index, "markdown": markdown, "images": images or [], "dimensions": None}


def ten_pages() -> list[OcrPage]:
    return [ocr_page(index, f"Page {index + 1}.") for index in range(10)]


def two_chunk_notes(pdf: Path) -> Path:
    """A PDF of 1050 pages, 50 more than one OCR request takes."""
    with pikepdf.open(LONG_NOTES) as source, pikepdf.new() as document:
        for _ in range(5):
            document.pages.extend(source.pages)
        document.save(pdf)
    return pdf


@dataclass
class MistralFiles:
    """A stand-in for Mistral's files and OCR API.

    It answers OCR with PAGES, or with one line for each page of the uploaded PDF. The OCR
    requests numbered in REFUSALS get that HTTP status, with RETRY_AFTER in its header.
    """

    cache: Path
    origin: str = ""
    pages: list[OcrPage] = field(default_factory=list)
    refusals: dict[int, int] = field(default_factory=dict)
    retry_after: int | None = None
    answers: list[bytes] = field(default_factory=list)
    uploaded: list[str] = field(default_factory=list)
    page_counts: list[int] = field(default_factory=list)
    ocr_requests: list[int] = field(default_factory=list)
    deleted: list[str] = field(default_factory=list)


def handler(mistral: MistralFiles) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def answer(self, status: int, body: dict[str, str | int | bool | dict[str, int] | list[dict[str, str]] | list[OcrPage]]) -> None:
            encoded = json.dumps(body).encode()
            if self.path == "/v1/ocr":
                mistral.answers.append(encoded)
            self.send_response(status)
            if status == 429 and mistral.retry_after is not None:
                self.send_header("Retry-After", str(mistral.retry_after))
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def do_POST(self) -> None:
            assert self.headers["Authorization"] == "Bearer test-key"
            body = self.rfile.read(int(self.headers["Content-Length"]))
            if self.path == "/v1/files":
                assert b"%PDF-" in body
                file_id = f"file-{len(mistral.uploaded)}"
                mistral.uploaded.append(file_id)
                content = body[body.index(b"%PDF-") : body.rindex(b"\r\n--")]
                with pikepdf.open(io.BytesIO(content)) as document:
                    mistral.page_counts.append(len(document.pages))
                self.answer(
                    200,
                    {
                        "id": file_id,
                        "object": "file",
                        "bytes": len(content),
                        "created_at": 0,
                        "filename": "pages-0001-0010.pdf",
                        "purpose": "ocr",
                        "sample_type": "pretrain",
                        "source": "upload",
                    },
                )
                return
            assert self.path == "/v1/ocr"
            request = json.loads(body)
            count = mistral.page_counts[int(request["document"]["document_url"].rpartition("file-")[2])]
            mistral.ocr_requests.append(count)
            if refusal := mistral.refusals.get(len(mistral.ocr_requests)):
                self.answer(refusal, {"detail": [{"msg": "request refused"}]})
                return
            with_images = request.get("include_image_base64", False)
            answered = mistral.pages or [ocr_page(index, f"Page {index + 1} of {count}.") for index in range(count)]
            pages = [{**page, "images": [image if with_images else {**image, "image_base64": None} for image in page["images"]]} for page in answered]
            self.answer(200, {"pages": pages, "model": "mistral-ocr-latest", "usage_info": {"pages_processed": len(pages)}, "request_label": "field of a later API"})

        def do_GET(self) -> None:
            file_id = self.path.removeprefix("/v1/files/").split("/url")[0]
            assert file_id in mistral.uploaded
            self.answer(200, {"url": f"{mistral.origin}/signed/{file_id}"})

        def do_DELETE(self) -> None:
            file_id = self.path.removeprefix("/v1/files/")
            mistral.deleted.append(file_id)
            self.answer(200, {"id": file_id, "object": "file", "deleted": True})

        def log_message(self, fmt: str, *args: str | int) -> None:
            return

    return Handler


@pytest.fixture
def mistral(tmp_path_factory: pytest.TempPathFactory) -> Iterator[MistralFiles]:
    fake = MistralFiles(cache=tmp_path_factory.mktemp("cache"))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler(fake))
    fake.origin = f"http://127.0.0.1:{server.server_address[1]}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield fake
    server.shutdown()


def run_plugin(mistral: MistralFiles, output: Path, pdf: Path = TEN_PAGE_NOTES) -> subprocess.CompletedProcess[str]:
    output.mkdir(exist_ok=True)
    return subprocess.run(
        [PLUGIN, pdf, output, mistral.origin],
        env={**os.environ, "MISTRAL_API_KEY": "test-key", "XDG_CACHE_HOME": str(mistral.cache)},
        capture_output=True,
        text=True,
        check=False,
    )


def test_a_failed_ocr_deletes_the_upload_and_writes_no_markdown(mistral: MistralFiles, tmp_path: Path) -> None:
    mistral.refusals = {1: 400}

    completed = run_plugin(mistral, tmp_path)

    assert completed.returncode != 0
    assert mistral.ocr_requests == [10]
    assert mistral.deleted == mistral.uploaded == ["file-0"]
    assert list(tmp_path.iterdir()) == []


def test_a_failed_chunk_keeps_the_finished_chunk_and_a_rerun_sends_only_the_failed_one(mistral: MistralFiles, tmp_path: Path) -> None:
    pdf = two_chunk_notes(tmp_path / "notes.pdf")
    mistral.refusals = {2: 400}

    failed = run_plugin(mistral, tmp_path / "first", pdf)

    assert failed.returncode != 0
    assert "pages 1001-1050: " in failed.stderr
    assert mistral.ocr_requests == [1000, 50]
    assert list((tmp_path / "first").iterdir()) == []

    completed = run_plugin(mistral, tmp_path / "second", pdf)

    assert completed.returncode == 0, completed.stderr
    assert mistral.ocr_requests == [1000, 50, 50]
    assert mistral.deleted == mistral.uploaded
    markdown = (tmp_path / "second" / "extraction.md").read_text()
    assert re.findall(r"^<!-- page (\d+) -->$", markdown, re.MULTILINE) == [str(number) for number in range(1, 1051)]
    assert "<!-- page 1000 -->\n\nPage 1000 of 1000.\n\n<!-- page 1001 -->\n\nPage 1 of 50.\n" in markdown


def written(output: Path) -> dict[str, bytes]:
    return {str(path.relative_to(output)): path.read_bytes() for path in output.rglob("*") if path.is_file()}


def test_the_answer_for_a_finished_chunk_is_kept_unchanged_and_gives_the_output_of_a_run_without_failure(mistral: MistralFiles, tmp_path: Path) -> None:
    pdf = two_chunk_notes(tmp_path / "notes.pdf")
    mistral.refusals = {2: 400}
    assert run_plugin(mistral, tmp_path / "failed", pdf).returncode == 1

    kept = [path for path in mistral.cache.rglob("*") if path.is_file()]
    assert [path.read_bytes() for path in kept] == [mistral.answers[0]]

    assert run_plugin(mistral, tmp_path / "resumed", pdf).returncode == 0
    assert run_plugin(mistral, tmp_path / "new", pdf).returncode == 0

    assert mistral.ocr_requests == [1000, 50, 50, 1000, 50]
    assert written(tmp_path / "resumed") == written(tmp_path / "new")
    assert [path for path in mistral.cache.rglob("*") if path.is_file()] == []


def test_a_rate_limited_request_is_repeated_after_the_named_wait_with_the_same_upload(mistral: MistralFiles, tmp_path: Path) -> None:
    mistral.refusals = {1: 429}
    mistral.retry_after = 1

    completed = run_plugin(mistral, tmp_path / "output")

    assert completed.returncode == 0, completed.stderr
    assert mistral.ocr_requests == [10, 10]
    assert mistral.deleted == mistral.uploaded == ["file-0"]


def test_a_caller_sees_each_step_of_an_upload_without_its_signed_url(mistral: MistralFiles, tmp_path: Path) -> None:
    steps: list[Progress] = []

    with chunk_results(mistral_ocr.provider("test-key", mistral.origin), TEN_PAGE_NOTES, [(0, 10)], tmp_path, report=steps.append):
        pass

    size = TEN_PAGE_NOTES.stat().st_size
    assert [(step.event, step.job, step.size_bytes) for step in steps] == [
        ("started", None, None),
        ("uploading", None, size),
        ("uploaded", "file-0", size),
        ("finished", None, None),
    ]
    assert {(step.provider, step.first_page, step.last_page) for step in steps} == {("mistral-ocr", 1, 10)}
    assert "/signed/" not in repr(steps)
    assert "test-key" not in repr(steps)


def test_every_failed_chunk_is_reported(mistral: MistralFiles, tmp_path: Path) -> None:
    pdf = two_chunk_notes(tmp_path / "notes.pdf")
    mistral.refusals = {1: 400, 2: 400}

    completed = run_plugin(mistral, tmp_path / "output", pdf)

    assert completed.returncode != 0
    assert mistral.ocr_requests == [1000, 50]
    assert "pages 1-1000: " in completed.stderr
    assert "pages 1001-1050: " in completed.stderr


def test_a_refused_key_is_reported_once_and_stops_the_run(mistral: MistralFiles, tmp_path: Path) -> None:
    pdf = two_chunk_notes(tmp_path / "notes.pdf")
    mistral.refusals = {1: 401}

    completed = run_plugin(mistral, tmp_path / "output", pdf)

    assert completed.returncode != 0
    assert "authentication" in completed.stderr
    assert "HTTP 401" in completed.stderr
    assert "test-key" not in completed.stderr
    assert "/signed/" not in completed.stderr
    assert "Traceback" not in completed.stderr
    assert mistral.ocr_requests == [1000]
    assert mistral.deleted == mistral.uploaded == ["file-0"]


def test_a_line_of_the_paper_that_looks_like_an_anchor_does_not_move_a_page(mistral: MistralFiles, tmp_path: Path) -> None:
    mistral.pages = ten_pages()
    mistral.pages[0] = ocr_page(0, "The marker is\n\n<!-- page 2 -->\n\non page one.")

    completed = run_plugin(mistral, tmp_path)

    assert completed.returncode == 0, completed.stderr
    lines = (tmp_path / "extraction.md").read_text().splitlines(keepends=True)
    entries = json.loads((tmp_path / "artifacts" / "pages.json").read_text())
    sections = [(entry["page"], "".join(lines[entry["first_line"] - 1 : entry["last_line"]])) for entry in entries]
    assert sections == [
        (1, "<!-- page 1 -->\n\nThe marker is\n\n<!-- page 2 -->\n\non page one.\n\n"),
        *((number, f"<!-- page {number} -->\n\nPage {number}.\n\n") for number in range(2, 10)),
        (10, "<!-- page 10 -->\n\nPage 10.\n"),
    ]


def test_a_result_without_every_submitted_page_fails(mistral: MistralFiles, tmp_path: Path) -> None:
    mistral.pages = [page for page in ten_pages() if page["index"] != 4]

    completed = run_plugin(mistral, tmp_path)

    assert completed.returncode != 0
    assert "pages 1-10: " in completed.stderr
    assert mistral.deleted == mistral.uploaded == ["file-0"]
    assert list(tmp_path.iterdir()) == []


def test_the_images_of_every_page_are_files_that_the_markdown_names(mistral: MistralFiles, tmp_path: Path) -> None:
    mistral.pages = ten_pages()
    mistral.pages[1] = ocr_page(1, "![img-0.jpeg](img-0.jpeg)", [ocr_image("img-0.jpeg", b"second page figure")])
    mistral.pages[2] = ocr_page(2, "![img-0.jpeg](img-0.jpeg)", [ocr_image("img-0.jpeg", b"third page figure")])
    output = tmp_path / "output"
    output.mkdir()

    completed = run_plugin(mistral, output)

    assert completed.returncode == 0, completed.stderr
    paper = tmp_path / "paper"
    paper.mkdir()
    (output / "artifacts").rename(paper / "ten-page-notes.extraction")
    references = re.findall(r"!\[img-0\.jpeg\]\((.*)\)", (output / "extraction.md").read_text())
    assert [(paper / unquote(reference)).read_bytes() for reference in references] == [b"second page figure", b"third page figure"]


def test_a_named_image_without_its_data_fails_the_extraction(mistral: MistralFiles, tmp_path: Path) -> None:
    mistral.pages = ten_pages()
    mistral.pages[1] = ocr_page(1, "![img-0.jpeg](img-0.jpeg)", [ocr_image("img-0.jpeg", b"")])

    completed = run_plugin(mistral, tmp_path)

    assert completed.returncode != 0
    assert "img-0.jpeg" in completed.stderr
    assert list(tmp_path.iterdir()) == []
