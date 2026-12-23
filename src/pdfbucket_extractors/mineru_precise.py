"""MinerU precise extraction: page-anchored Markdown, MinerU's `content_list.json` and `layout.json`, and the images.

The MinerU SDK owns the protocol. A long PDF goes in chunks (`chunks.py`), and the chunk results
are joined with their page indexes shifted back to the whole document. The command reads
`MINERU_API_TOKEN` from the environment; the API base URL is its third argument.

Each chunk's receipt (batch id, upload URL and its expiry) is stored before the chunk is uploaded, and a rerun
on the same PDF uses the batches that it can still use. A result that does not cover every page
of its chunk is a failure.

The Markdown is written from the joined `content_list.json` and `layout.json`, and
`pages.json` holds the lines of each page: the line
`<!-- page N -->` heads the body blocks of PDF page N, and
`<!-- page N continues the last text paragraph before this anchor -->` follows the anchor of
a page whose first paragraph MinerU merged into an earlier page.
"""

from __future__ import annotations

import os
import shutil
import time
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Annotated, Literal

import httpx
from cyclopts import App
from mineru import AuthError, ExtractResult, FileParam, MinerU, MinerUError
from platformdirs import user_cache_path
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, TypeAdapter

from pdfbucket_extractors.chunks import Chunk, ExtractionError, Kind, Provider, chunk_results, deadline, http_failure
from pdfbucket_extractors.pages import page_count, page_ranges, pages_within_bytes, published_link, write_pages

MODEL_VERSION = "vlm"
MAX_PAGES = 200
MAX_UPLOAD_BYTES = 4 * 1024 * 1024
POLL_INTERVAL_SECONDS = 5
POLL_TIMEOUT_SECONDS = 600
UPLOAD_TIMEOUT_SECONDS = 600
UPLOAD_URL_LIFETIME = timedelta(hours=24)
RATE_LIMIT_CODES = frozenset({"-60018"})
TRANSIENT_CODES = frozenset({"-10001", "-60001", "-60007", "-60009", "-60010", "-60020", "-60021", "-60022"})
UNFINISHED_STATES = frozenset({"waiting-file", "pending", "running", "converting"})

app = App(help="MinerU precise extraction plugin")


class Receipt(BaseModel):
    batch_id: str
    upload_url: str
    upload_url_expires: AwareDatetime


class ContentBlock(BaseModel):
    """One `content_list.json` entry; every other field passes through unchanged."""

    model_config = ConfigDict(extra="allow")

    page_idx: int


class Illustration(BaseModel):
    img_path: str = ""


class LayoutPage(BaseModel):
    model_config = ConfigDict(extra="allow")

    page_idx: int


class Layout(BaseModel):
    model_config = ConfigDict(extra="allow")

    pdf_info: list[LayoutPage]


ContentList = TypeAdapter(list[ContentBlock])


class ParaBlock(BaseModel):
    type: str
    lines_deleted: bool = False


class PageBlocks(BaseModel):
    page_idx: int
    para_blocks: list[ParaBlock]


class TextBlock(BaseModel):
    type: Literal["text"]
    text: str
    text_level: int | None = None


class PlainBlock(BaseModel):
    type: Literal["ref_text", "phonetic", "equation"]
    text: str


class ListBlock(BaseModel):
    type: Literal["list"]
    list_items: list[str]


class ImageBlock(BaseModel):
    type: Literal["image"]
    img_path: str
    content: str
    image_caption: list[str]
    image_footnote: list[str]


class ChartBlock(BaseModel):
    type: Literal["chart"]
    img_path: str
    content: str
    chart_caption: list[str]
    chart_footnote: list[str]


class TableBlock(BaseModel):
    type: Literal["table"]
    img_path: str
    table_caption: list[str]
    table_body: str = ""
    table_footnote: list[str]


class CodeBlock(BaseModel):
    type: Literal["code"]
    code_caption: list[str]
    code_body: str = ""


type Body = Annotated[TextBlock | PlainBlock | ListBlock | ImageBlock | ChartBlock | TableBlock | CodeBlock, Field(discriminator="type")]
BodyBlock: TypeAdapter[Body] = TypeAdapter(Body)
TRANSPARENT_TYPES = frozenset({"image", "table", "chart", "code"})


class ChunkResult(BaseModel):
    content_list: list[ContentBlock]
    layout: Layout


def image_line(pdf: Path, path: str) -> str:
    return f"![]({published_link(pdf, path)})" if path else ""


def piece(pdf: Path, block: Body) -> str:
    """The Markdown of one body block, as the page-context spec's FR-018 states it."""
    match block:
        case TextBlock(text_level=None) | PlainBlock():
            lines = [block.text]
        case TextBlock(text_level=int(level)):
            lines = [f"{'#' * level} {block.text}"]
        case ListBlock():
            lines = ["".join(f"{item}  \n" for item in block.list_items)]
        case ImageBlock():
            lines = [image_line(pdf, block.img_path), block.content, *block.image_caption, *block.image_footnote]
        case ChartBlock():
            lines = [image_line(pdf, block.img_path), block.content, *block.chart_caption, *block.chart_footnote]
        case TableBlock():
            lines = [*block.table_caption, block.table_body or image_line(pdf, block.img_path), *block.table_footnote]
        case CodeBlock():
            lines = [*block.code_caption, block.code_body]
    return "\n".join(line for line in lines if line).strip()


def page_bodies(pdf: Path, result: ChunkResult) -> list[tuple[int, str]]:
    """The number and the Markdown of each page that `layout.json` lists."""
    blocks: defaultdict[int, list[ContentBlock]] = defaultdict(list)
    for block in result.content_list:
        blocks[block.page_idx].append(block)
    pages: list[tuple[int, str]] = []
    for page in (PageBlocks.model_validate(page.model_dump()) for page in result.layout.pdf_info):
        number = page.page_idx + 1
        parts: list[str] = []
        first_text = next((block for block in page.para_blocks if block.type not in TRANSPARENT_TYPES), None)
        if first_text is not None and first_text.lines_deleted:
            parts.append(f"<!-- page {number} continues the last text paragraph before this anchor -->")
        body = blocks[page.page_idx][: len(page.para_blocks)]
        parts.extend(text for text in (piece(pdf, BodyBlock.validate_python(block.model_dump())) for block in body) if text)
        pages.append((number, "\n\n".join(parts)))
    return pages


def kind_of(code: str) -> Kind:
    if code in RATE_LIMIT_CODES:
        return "rate_limit"
    return "transient" if code in TRANSIENT_CODES else "fatal"


def classify(error: Exception) -> ExtractionError | None:
    match error:
        case httpx.HTTPStatusError():
            return http_failure(error.response)
        case httpx.TransportError():
            return ExtractionError(str(error), "transient")
        case AuthError():
            return ExtractionError(f"MinerU {error}", "auth")
        case MinerUError():
            return ExtractionError(f"MinerU {error}", kind_of(error.code))
        case _:
            return None


def receipt_file(chunk: Chunk) -> Path:
    return chunk.state / "receipt.json"


def stored_receipt(chunk: Chunk) -> Receipt:
    return Receipt.model_validate_json(receipt_file(chunk).read_bytes())


def upload(client: MinerU, chunk: Chunk, upload_seconds: float) -> None:
    """Send the chunk to the upload URL of its receipt; each attempt has UPLOAD_SECONDS in total."""

    def send() -> None:
        with deadline(upload_seconds, f"the upload did not end within {upload_seconds:g}s"):
            client.upload_file(str(chunk.pdf), stored_receipt(chunk).upload_url)

    chunk.retried(send)
    chunk.progress("uploaded", job=stored_receipt(chunk).batch_id)


def submit(client: MinerU, chunk: Chunk, upload_seconds: float) -> None:
    """Create a batch for the chunk, store its receipt, then upload the chunk to it."""

    def create() -> Receipt:
        requested = datetime.now(UTC)
        try:
            batch = client.create_upload_batch([str(chunk.pdf)], model=MODEL_VERSION, file_params={str(chunk.pdf): FileParam(data_id=chunk.job_name)})
        except httpx.ConnectError, httpx.ConnectTimeout:
            raise
        except httpx.TransportError as error:
            raise ExtractionError(f"the answer to the batch creation was lost, so its outcome is unknown; no file was sent ({error})", "unknown") from None
        except httpx.HTTPStatusError as error:
            if error.response.status_code < httpx.codes.INTERNAL_SERVER_ERROR:
                raise
            raise ExtractionError(f"the outcome of the batch creation is unknown; no file was sent ({http_failure(error.response)})", "unknown") from None
        return Receipt(batch_id=batch.batch_id, upload_url=batch.upload_urls[0], upload_url_expires=requested + UPLOAD_URL_LIFETIME)

    receipt = chunk.retried(create)
    unfinished = receipt_file(chunk).with_suffix(".partial")
    unfinished.touch(mode=0o600)
    unfinished.write_text(receipt.model_dump_json(), encoding="utf-8")
    unfinished.replace(receipt_file(chunk))
    chunk.progress("submitted", job=receipt.batch_id)
    upload(client, chunk, upload_seconds)


def upload_again(client: MinerU, chunk: Chunk, upload_seconds: float) -> None:
    """Upload the chunk to the batch that waits for it, or to a new batch when its upload URL expired."""
    if datetime.now(UTC) >= stored_receipt(chunk).upload_url_expires:
        submit(client, chunk, upload_seconds)
        return
    try:
        upload(client, chunk, upload_seconds)
    except ExtractionError as error:
        if error.status != httpx.codes.FORBIDDEN:
            raise
        submit(client, chunk, upload_seconds)


def finished(client: MinerU, chunk: Chunk, upload_seconds: float, poll_seconds: float) -> ExtractResult:
    """The done batch of the chunk: the one of its receipt, else a new one."""
    uploaded = not receipt_file(chunk).exists()
    if uploaded:
        submit(client, chunk, upload_seconds)
    start = time.monotonic()
    while time.monotonic() < start + poll_seconds:
        batch_id = stored_receipt(chunk).batch_id
        task = chunk.retried(partial(client.get_batch, batch_id))[0]
        chunk.progress("polled", job=batch_id, state=task.state, elapsed_seconds=time.monotonic() - start)
        if task.state == "done":
            return task
        if task.state == "failed":
            raise ExtractionError(f"MinerU task failed: {task.error}", kind_of(task.err_code), spent=True)
        if task.state not in UNFINISHED_STATES:
            raise ExtractionError(f"batch {batch_id} has the unknown state {task.state}")
        if task.state == "waiting-file" and not uploaded:
            upload_again(client, chunk, upload_seconds)
            uploaded = True
        else:
            time.sleep(POLL_INTERVAL_SECONDS)
    raise ExtractionError(f"batch {stored_receipt(chunk).batch_id} is still running after {poll_seconds:g}s; a rerun queries it again")


def fetch(client: MinerU, upload_seconds: float, poll_seconds: float, chunk: Chunk, directory: Path) -> None:
    finished(client, chunk, upload_seconds, poll_seconds).save_all(str(directory))
    chunk.progress("downloaded", job=stored_receipt(chunk).batch_id)


def result_file(result: Path, suffix: str) -> Path:
    matches = list(result.rglob(f"*{suffix}"))
    if len(matches) != 1:
        raise ExtractionError(f"MinerU's result holds {len(matches)} files *{suffix} instead of one", spent=True)
    return matches[0]


def chunk_result(result: Path) -> ChunkResult:
    return ChunkResult(
        content_list=ContentList.validate_json(result_file(result, "content_list.json").read_bytes()),
        layout=Layout.model_validate_json(result_file(result, "layout.json").read_bytes()),
    )


def check(chunk: Chunk, directory: Path) -> None:
    """Raise unless the result in DIRECTORY holds every page, body block and image of the chunk."""
    pages = chunk.page_total
    result = chunk_result(directory)
    if [page.page_idx for page in result.layout.pdf_info] != list(range(pages)):
        raise ExtractionError(f"MinerU's result does not list each of the {pages} submitted pages once, in order", spent=True)
    blocks = Counter(block.page_idx for block in result.content_list)
    if blocks.keys() - set(range(pages)):
        raise ExtractionError(f"MinerU's result holds content outside the {pages} submitted pages", spent=True)
    for page in (PageBlocks.model_validate(page.model_dump()) for page in result.layout.pdf_info):
        if blocks[page.page_idx] < len(page.para_blocks):
            raise ExtractionError(
                f"MinerU's result holds {blocks[page.page_idx]} of the {len(page.para_blocks)} content blocks of submitted page {page.page_idx + 1}", spent=True
            )
    base = result_file(directory, "content_list.json").parent
    for path in (Illustration.model_validate(block.model_dump()).img_path for block in result.content_list):
        if path and not ((base / path).is_file() and (base / path).stat().st_size):
            raise ExtractionError(f"MinerU's result names the image {path} without its data", spent=True)


def empty(_: Chunk, directory: Path) -> bool:
    return not result_file(directory, ".md").read_text(encoding="utf-8").strip()


def provider(client: MinerU, *, upload_seconds: float = UPLOAD_TIMEOUT_SECONDS, poll_seconds: float = POLL_TIMEOUT_SECONDS) -> Provider:
    """MinerU Precise through CLIENT for `chunk_results`; its uploads need the main thread."""
    return Provider("mineru-precise", MODEL_VERSION, partial(fetch, client, upload_seconds, poll_seconds), check, empty, classify)


def copy_images(images: Path, target: Path) -> None:
    target.mkdir(exist_ok=True)
    for image in images.iterdir():
        copy = target / image.name
        if copy.exists() and copy.read_bytes() != image.read_bytes():
            raise ExtractionError(f"two chunks hold different images of the name {image.name}")
        shutil.copyfile(image, copy)


def joined(parts: list[tuple[int, ChunkResult]]) -> ChunkResult:
    """One result for the whole PDF from the start page and the result of each chunk."""
    return ChunkResult(
        content_list=[block.model_copy(update={"page_idx": block.page_idx + start}) for start, result in parts for block in result.content_list],
        layout=parts[0][1].layout.model_copy(
            update={"pdf_info": [page.model_copy(update={"page_idx": page.page_idx + start}) for start, result in parts for page in result.layout.pdf_info]}
        ),
    )


def document(chunks: list[Chunk]) -> ChunkResult:
    """One result for the whole PDF from the stored results of its chunks."""
    return joined([(chunk.start, chunk_result(chunk.result)) for chunk in chunks])


def publish(pdf: Path, output: Path, chunks: list[Chunk]) -> None:
    result = document(chunks)
    pages_markdown = page_bodies(pdf, result)
    artifacts = output / "artifacts"
    artifacts.mkdir()
    (artifacts / "content_list.json").write_text(ContentList.dump_json(result.content_list).decode("utf-8"), encoding="utf-8")
    (artifacts / "layout.json").write_text(result.layout.model_dump_json(), encoding="utf-8")
    for chunk in chunks:
        images = result_file(chunk.result, "content_list.json").with_name("images")
        if images.exists():
            copy_images(images, artifacts / "images")
    write_pages(output, pages_markdown)


@app.default
def extract(pdf: Path, output: Path, api_base: str) -> None:
    """Extract PDF with the MinerU API at API_BASE; write OUTPUT/extraction.md and OUTPUT/artifacts/."""
    total_pages = page_count(pdf)
    ranges = page_ranges(total_pages, pages_within_bytes(pdf.stat().st_size, total_pages, MAX_PAGES, MAX_UPLOAD_BYTES))
    try:
        with MinerU(os.environ["MINERU_API_TOKEN"], base_url=api_base) as client, chunk_results(provider(client), pdf, ranges, user_cache_path("pdfbucket")) as chunks:
            publish(pdf, output, chunks)
    except ExtractionError as error:
        raise SystemExit(str(error)) from None
