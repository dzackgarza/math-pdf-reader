"""Mistral OCR extraction: Markdown with a `<!-- page N -->` anchor before every page, and the images.

A chunk is uploaded to Mistral's files API, OCR runs on its signed URL, and the upload is deleted
afterwards, whether OCR succeeded or failed. One OCR request takes at most 1000 pages, so longer
PDFs go in chunks (`chunks.py`). The stored result of a chunk is Mistral's answer, unchanged. A
result that does not cover every submitted page is a failure. The command reads
`MISTRAL_API_KEY` from the environment.
"""

from __future__ import annotations

import base64
import os
from collections.abc import Iterator
from contextlib import contextmanager
from functools import partial
from pathlib import Path

import httpx
from cyclopts import App
from mistralai.client import Mistral
from mistralai.client.errors import MistralError, NoResponseError
from mistralai.client.models import CreateFileResponse, OCRPageObject, OCRResponse
from platformdirs import user_cache_path

from pdfbucket_extractors.chunks import Chunk, ExtractionError, Provider, chunk_results, http_failure
from pdfbucket_extractors.pages import page_count, page_ranges, published_link, write_pages

MODEL = "mistral-ocr-latest"
MAX_PAGES = 1000
REQUEST_TIMEOUT_MS = 300_000
ANSWER = "ocr-response.json"

app = App(help="Mistral OCR extraction plugin")


def classify(error: Exception) -> ExtractionError | None:
    match error:
        case MistralError():
            failure = http_failure(error.raw_response)
            unseen_upload = failure.status == httpx.codes.NOT_FOUND and "no file matches the given query" in error.body.lower()
            return ExtractionError(str(failure), "transient") if unseen_upload else failure
        case NoResponseError() | httpx.TransportError():
            return ExtractionError(f"no answer from Mistral: {error}", "transient")
        case _:
            return None


@contextmanager
def uploaded(client: Mistral, chunk: Chunk) -> Iterator[str]:
    """The file ID of the chunk at Mistral, for the length of the block."""

    def upload() -> CreateFileResponse:
        with chunk.pdf.open("rb") as content:
            return client.files.upload(file={"file_name": chunk.pdf.name, "content": content}, purpose="ocr")

    chunk.progress("uploading", size_bytes=chunk.pdf.stat().st_size)
    file = chunk.retried(upload)
    try:
        chunk.progress("uploaded", job=file.id, size_bytes=file.size_bytes)
        yield file.id
    finally:
        chunk.retried(lambda: client.files.delete(file_id=file.id))


def fetch(api_key: str, api_base: str, chunk: Chunk, directory: Path) -> None:
    def keep(response: httpx.Response) -> None:
        if response.is_success and response.url.path.endswith("/v1/ocr"):
            (directory / ANSWER).write_bytes(response.read())

    with httpx.Client(follow_redirects=True, event_hooks={"response": [keep]}) as http:
        client = Mistral(api_key=api_key, server_url=api_base, client=http, timeout_ms=REQUEST_TIMEOUT_MS)
        with uploaded(client, chunk) as file_id:
            url = chunk.retried(lambda: client.files.get_signed_url(file_id=file_id)).url
            chunk.retried(lambda: client.ocr.process(model=MODEL, document={"type": "document_url", "document_url": url}, include_image_base64=True))


def answered_pages(directory: Path) -> list[OCRPageObject]:
    return OCRResponse.model_validate_json((directory / ANSWER).read_bytes()).pages


def page_images(page: OCRPageObject, number: int) -> dict[str, bytes]:
    """The bytes of each image of page NUMBER, by image ID."""
    images: dict[str, bytes] = {}
    for image in page.images:
        payload = base64.b64decode(image.image_base64.partition(",")[2]) if image.image_base64 else b""
        if not payload:
            raise ExtractionError(f"Mistral's result names the image {image.id} of page {number} without its data", spent=True)
        images[image.id] = payload
    return images


def check(chunk: Chunk, directory: Path) -> None:
    pages = answered_pages(directory)
    if [page.index for page in pages] != list(range(chunk.page_total)):
        raise ExtractionError("Mistral's result does not list each submitted page once, in order", spent=True)
    for number, page in enumerate(pages, start=chunk.start + 1):
        page_images(page, number)


def empty(_: Chunk, directory: Path) -> bool:
    return not any(page.markdown.strip() for page in answered_pages(directory))


def provider(api_key: str, api_base: str) -> Provider:
    """Mistral OCR at API_BASE for `chunk_results`."""
    return Provider("mistral-ocr", MODEL, partial(fetch, api_key, api_base), check, empty, classify)


def document_pages(chunks: list[Chunk]) -> list[OCRPageObject]:
    """Every page of the PDF, in order, with its index in the whole PDF."""
    return [page.model_copy(update={"index": page.index + chunk.start}) for chunk in chunks for page in answered_pages(chunk.result)]


def page_body(pdf: Path, page: OCRPageObject, number: int, images: dict[str, bytes], artifacts: Path) -> str:
    """The Markdown of page NUMBER of PDF, linked to IMAGES, which it writes under ARTIFACTS."""
    markdown = page.markdown
    for name, payload in images.items():
        path = Path("images") / f"page-{number:04d}" / Path(name).name
        (artifacts / path).parent.mkdir(parents=True, exist_ok=True)
        (artifacts / path).write_bytes(payload)
        markdown = markdown.replace(f"]({name})", f"]({published_link(pdf, str(path))})")
    return markdown


@app.default
def extract(pdf: Path, output: Path, api_base: str) -> None:
    """OCR PDF with the Mistral API at API_BASE and write OUTPUT/extraction.md and OUTPUT/artifacts/."""
    ranges = page_ranges(page_count(pdf), MAX_PAGES)
    try:
        with chunk_results(provider(os.environ["MISTRAL_API_KEY"], api_base), pdf, ranges, user_cache_path("pdfbucket")) as chunks:
            artifacts = output / "artifacts"
            artifacts.mkdir()
            numbered = [(page.index + 1, page) for page in document_pages(chunks)]
            write_pages(output, [(number, page_body(pdf, page, number, page_images(page, number), artifacts)) for number, page in numbered])
    except ExtractionError as error:
        raise SystemExit(str(error)) from None
