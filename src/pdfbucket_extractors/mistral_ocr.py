"""Mistral OCR extraction: Markdown with a `<!-- page N -->` anchor before every page, and the images.

The PDF is uploaded to Mistral's files API, OCR runs on its signed URL, and the upload is
deleted afterwards, whether OCR succeeded or failed. One OCR request takes at most 1000
pages, so longer PDFs go in chunks. The SDK retries 429 and 5xx responses and dropped
connections. A result that does not cover every submitted page is a failure. Reads
`MISTRAL_API_KEY` from the environment.
"""

from __future__ import annotations

import base64
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from cyclopts import App
from mistralai.client import Mistral
from mistralai.client.models import OCRPageObject
from mistralai.client.utils import BackoffStrategy, RetryConfig

from pdfbucket_extractors.pages import page_count, page_ranges, published_link, split_pdf, write_pages

MODEL = "mistral-ocr-latest"
MAX_PAGES = 1000
REQUEST_TIMEOUT_MS = 300_000
RETRIES = RetryConfig("backoff", BackoffStrategy(2_000, 30_000, 2.0, 180_000), retry_connection_errors=True)

app = App(help="Mistral OCR extraction plugin")


class ExtractionError(RuntimeError):
    """Mistral's result does not cover the submitted PDF."""


def ocr_pages(client: Mistral, pdf: Path) -> list[OCRPageObject]:
    """The OCR result of every page of PDF, in order."""
    with pdf.open("rb") as content:
        uploaded = client.files.upload(file={"file_name": pdf.name, "content": content}, purpose="ocr")
    try:
        signed = client.files.get_signed_url(file_id=uploaded.id)
        response = client.ocr.process(model=MODEL, document={"type": "document_url", "document_url": signed.url}, include_image_base64=True)
    finally:
        client.files.delete(file_id=uploaded.id)
    return response.pages


def page_images(page: OCRPageObject, number: int) -> dict[str, bytes]:
    """The bytes of each image of page NUMBER, by image ID."""
    images: dict[str, bytes] = {}
    for image in page.images:
        payload = base64.b64decode(image.image_base64.partition(",")[2]) if image.image_base64 else b""
        if not payload:
            raise ExtractionError(f"Mistral's result names the image {image.id} of page {number} without its data")
        images[image.id] = payload
    return images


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
    client = Mistral(api_key=os.environ["MISTRAL_API_KEY"], server_url=api_base, retry_config=RETRIES, timeout_ms=REQUEST_TIMEOUT_MS)
    with TemporaryDirectory() as scratch:
        ranges = page_ranges(page_count(pdf), MAX_PAGES)
        chunks = split_pdf(pdf, ranges, Path(scratch))
        pages: list[OCRPageObject] = []
        for (start, stop), chunk in zip(ranges, chunks, strict=True):
            result = ocr_pages(client, chunk)
            if [page.index for page in result] != list(range(stop - start)):
                raise ExtractionError(f"pages {start + 1}-{stop}: Mistral's result does not list each submitted page once, in order")
            pages.extend(result)
    images = [page_images(page, number) for number, page in enumerate(pages, start=1)]
    artifacts = output / "artifacts"
    artifacts.mkdir()
    write_pages(output, [(number, page_body(pdf, page, number, images[number - 1], artifacts)) for number, page in enumerate(pages, start=1)])
