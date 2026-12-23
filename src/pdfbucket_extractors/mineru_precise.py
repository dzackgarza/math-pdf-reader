"""MinerU precise extraction: page-anchored Markdown, MinerU's `content_list.json` and `layout.json`, and the images.

The MinerU SDK owns the protocol. A long PDF goes in chunks, and the chunk results are joined
with their page indexes shifted back to the whole document. Reads `MINERU_API_TOKEN` from the
environment; the API base URL is the third argument.

Each chunk's receipt (batch id and upload URL) is kept under the user cache directory, per PDF
digest, before the chunk is uploaded, and its complete result as soon as MinerU has it. A failed
chunk does not stop the others; the run then fails naming every failed chunk. A rerun on the same
PDF reuses the finished chunks and the batches that it can still use. A result that does not
cover every page of its chunk is a failure. The cache for a PDF is
removed once its extraction is written.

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
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Annotated, Literal

import httpx
from cyclopts import App
from mineru import ExtractResult, FileParam, MinerU, MinerUError
from platformdirs import user_cache_path
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter
from tenacity import retry, retry_if_exception, stop_after_attempt, wait_exponential

from pdfbucket_extractors.pages import page_count, page_ranges, published_link, split_pdf, write_pages

MODEL_VERSION = "vlm"
MAX_PAGES = 200
MAX_UPLOAD_BYTES = 4 * 1024 * 1024
POLL_INTERVAL_SECONDS = 5
POLL_TIMEOUT_SECONDS = 600
RETRYABLE_CODES = frozenset({"-10001", "-60001", "-60007", "-60009", "-60010", "-60018", "-60020", "-60021", "-60022"})
UNFINISHED_STATES = frozenset({"waiting-file", "pending", "running", "converting"})

app = App(help="MinerU precise extraction plugin")


class ExtractionError(RuntimeError):
    """A chunk or the whole PDF has no result."""


class Receipt(BaseModel):
    batch_id: str
    upload_url: str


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


BodyBlock = TypeAdapter(Annotated[TextBlock | PlainBlock | ListBlock | ImageBlock | ChartBlock | TableBlock | CodeBlock, Field(discriminator="type")])
TRANSPARENT_TYPES = frozenset({"image", "table", "chart", "code"})


class ChunkResult(BaseModel):
    content_list: list[ContentBlock]
    layout: Layout


def image_line(pdf: Path, path: str) -> str:
    return f"![]({published_link(pdf, path)})" if path else ""


def piece(pdf: Path, block: TextBlock | PlainBlock | ListBlock | ImageBlock | ChartBlock | TableBlock | CodeBlock) -> str:
    """The Markdown of one body block, as the page-context spec's FR-018 states it."""
    match block:
        case TextBlock(text_level=None) | PlainBlock():
            lines = [block.text]
        case TextBlock(text_level=level):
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


def pages_per_chunk(pdf_bytes: int, total_pages: int) -> int:
    """Pages per chunk within MinerU's page limit and the upload byte budget."""
    bytes_per_page = pdf_bytes / total_pages
    return max(1, min(MAX_PAGES, int(MAX_UPLOAD_BYTES // bytes_per_page)))


def transient(error: BaseException) -> bool:
    match error:
        case httpx.HTTPStatusError():
            return error.response.status_code == 429 or error.response.status_code >= 500
        case MinerUError():
            return error.code in RETRYABLE_CODES
        case _:
            return isinstance(error, httpx.TransportError)


def reason(error: ExtractionError | MinerUError | httpx.HTTPError) -> str:
    """The failure text; the text of an HTTP status error would hold the signed URL."""
    match error:
        case httpx.HTTPStatusError():
            return f"HTTP {error.response.status_code} from {error.response.url.host}: {error.response.text[:500]}"
        case MinerUError():
            return f"MinerU {error}"
        case _:
            return str(error)


idempotent = retry(
    retry=retry_if_exception(transient),
    stop=stop_after_attempt(4),
    wait=wait_exponential(multiplier=5, max=60),
    reraise=True,
)


@idempotent
def upload(client: MinerU, pdf: Path, receipt: Receipt) -> None:
    client.upload_file(str(pdf), receipt.upload_url)


@idempotent
def query(client: MinerU, receipt: Receipt) -> ExtractResult:
    """The state of the batch's one file, with the downloaded result when it is done."""
    return client.get_batch(receipt.batch_id)[0]


def submit(client: MinerU, pdf: Path, data_id: str, receipt_file: Path) -> None:
    """Create a batch for PDF, keep its receipt in RECEIPT_FILE, then upload PDF to it."""
    try:
        batch = client.create_upload_batch([str(pdf)], model=MODEL_VERSION, file_params={str(pdf): FileParam(data_id=data_id)})
    except (httpx.ConnectError, httpx.ConnectTimeout):
        raise
    except httpx.TransportError as error:
        raise ExtractionError(f"the answer to the batch creation was lost, so its outcome is unknown; no file was sent ({error})") from error
    receipt = Receipt(batch_id=batch.batch_id, upload_url=batch.upload_urls[0])
    partial = receipt_file.with_suffix(".partial")
    partial.write_text(receipt.model_dump_json(), encoding="utf-8")
    partial.replace(receipt_file)
    upload(client, pdf, receipt)


def upload_again(client: MinerU, pdf: Path, data_id: str, receipt_file: Path) -> None:
    """Upload PDF to the batch that waits for it, or to a new batch when its upload URL expired."""
    try:
        upload(client, pdf, Receipt.model_validate_json(receipt_file.read_bytes()))
    except httpx.HTTPStatusError as error:
        if error.response.status_code != httpx.codes.FORBIDDEN:
            raise
        submit(client, pdf, data_id, receipt_file)


def finished(client: MinerU, pdf: Path, data_id: str, receipt_file: Path) -> ExtractResult:
    """The done batch of PDF: the one in RECEIPT_FILE, else a new one."""
    uploaded = not receipt_file.exists()
    if uploaded:
        submit(client, pdf, data_id, receipt_file)
    deadline = time.monotonic() + POLL_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        receipt = Receipt.model_validate_json(receipt_file.read_bytes())
        task = query(client, receipt)
        if task.state == "done":
            return task
        if task.state == "failed":
            receipt_file.unlink()
            raise ExtractionError(f"MinerU task failed: {task.error}")
        if task.state not in UNFINISHED_STATES:
            raise ExtractionError(f"batch {receipt.batch_id} has the unknown state {task.state}")
        if task.state == "waiting-file" and not uploaded:
            upload_again(client, pdf, data_id, receipt_file)
            uploaded = True
        else:
            time.sleep(POLL_INTERVAL_SECONDS)
    raise ExtractionError(f"batch {receipt.batch_id} is still running after {POLL_TIMEOUT_SECONDS}s; a rerun queries it again")


def result_file(result: Path, suffix: str) -> Path:
    matches = list(result.rglob(f"*{suffix}"))
    assert len(matches) == 1, f"MinerU's result must hold exactly one *{suffix}: {matches}"
    return matches[0]


def chunk_result(result: Path) -> ChunkResult:
    return ChunkResult(
        content_list=ContentList.validate_json(result_file(result, "content_list.json").read_bytes()),
        layout=Layout.model_validate_json(result_file(result, "layout.json").read_bytes()),
    )


def require_complete(directory: Path, pages: int) -> None:
    """Raise unless the result in DIRECTORY holds every page, body block and image of a chunk of PAGES pages."""
    result = chunk_result(directory)
    if [page.page_idx for page in result.layout.pdf_info] != list(range(pages)):
        raise ExtractionError(f"MinerU's result does not list each of the {pages} submitted pages once, in order")
    blocks = Counter(block.page_idx for block in result.content_list)
    if blocks.keys() - set(range(pages)):
        raise ExtractionError(f"MinerU's result holds content outside the {pages} submitted pages")
    for page in (PageBlocks.model_validate(page.model_dump()) for page in result.layout.pdf_info):
        if blocks[page.page_idx] < len(page.para_blocks):
            raise ExtractionError(f"MinerU's result holds {blocks[page.page_idx]} of the {len(page.para_blocks)} content blocks of submitted page {page.page_idx + 1}")
    base = result_file(directory, "content_list.json").parent
    for path in (Illustration.model_validate(block.model_dump()).img_path for block in result.content_list):
        if path and not ((base / path).is_file() and (base / path).stat().st_size):
            raise ExtractionError(f"MinerU's result names the image {path} without its data")


def require_complete_or_forget(directory: Path, pdf: Path, receipt_file: Path) -> None:
    """Raise unless DIRECTORY holds a complete result for PDF, and drop it so that a rerun submits PDF again."""
    try:
        require_complete(directory, page_count(pdf))
    except ExtractionError:
        receipt_file.unlink()
        shutil.rmtree(directory)
        raise


def copy_images(images: Path, target: Path) -> None:
    target.mkdir(exist_ok=True)
    for image in images.iterdir():
        copy = target / image.name
        if copy.exists() and copy.read_bytes() != image.read_bytes():
            raise ExtractionError(f"two chunks hold different images of the name {image.name}")
        shutil.copyfile(image, copy)


def extract_chunk(client: MinerU, pdf: Path, data_id: str, state: Path) -> Path:
    """The directory in STATE with MinerU's complete result for the chunk PDF."""
    result = state / "result"
    receipt_file = state / "receipt.json"
    if result.exists():
        require_complete_or_forget(result, pdf, receipt_file)
        return result
    state.mkdir(parents=True, exist_ok=True)
    task = finished(client, pdf, data_id, receipt_file)
    partial = state / "result.partial"
    if partial.exists():
        shutil.rmtree(partial)
    task.save_all(str(partial))
    require_complete_or_forget(partial, pdf, receipt_file)
    return partial.rename(result)


def joined(chunks: list[tuple[int, int, ChunkResult]]) -> ChunkResult:
    """One result for the whole PDF from chunk results that start at the given 0-based pages."""
    return ChunkResult(
        content_list=[block.model_copy(update={"page_idx": block.page_idx + start}) for start, _, result in chunks for block in result.content_list],
        layout=chunks[0][2].layout.model_copy(
            update={"pdf_info": [page.model_copy(update={"page_idx": page.page_idx + start}) for start, _, result in chunks for page in result.layout.pdf_info]}
        ),
    )


@app.default
def extract(pdf: Path, output: Path, api_base: str) -> None:
    """Extract PDF with the MinerU API at API_BASE; write OUTPUT/extraction.md and OUTPUT/artifacts/."""
    total_pages = page_count(pdf)
    ranges = page_ranges(total_pages, pages_per_chunk(pdf.stat().st_size, total_pages))
    digest = sha256(pdf.read_bytes()).hexdigest()
    state = user_cache_path("pdfbucket") / "mineru-precise" / f"{MODEL_VERSION}-{digest}"
    results: list[tuple[int, int, Path]] = []
    failures: list[str] = []
    with MinerU(os.environ["MINERU_API_TOKEN"], base_url=api_base) as client, TemporaryDirectory() as scratch:
        chunks = split_pdf(pdf, ranges, Path(scratch))
        for (start, stop), chunk in zip(ranges, chunks, strict=True):
            pages = f"pages-{start + 1:04d}-{stop:04d}"
            try:
                results.append((start, stop, extract_chunk(client, chunk, f"pdfbucket-{digest[:16]}-{pages}", state / pages)))
            except (ExtractionError, MinerUError, httpx.HTTPError) as error:
                failures.append(f"pages {start + 1}-{stop}: {reason(error)}")
    if failures:
        raise ExtractionError(f"{len(failures)} of {len(ranges)} chunks failed; the finished chunks are kept in {state} and a rerun extracts only the rest\n" + "\n".join(failures))
    result = joined([(start, stop, chunk_result(directory)) for start, stop, directory in results])
    pages_markdown = page_bodies(pdf, result)
    artifacts = output / "artifacts"
    artifacts.mkdir()
    (artifacts / "content_list.json").write_text(ContentList.dump_json(result.content_list).decode("utf-8"), encoding="utf-8")
    (artifacts / "layout.json").write_text(result.layout.model_dump_json(), encoding="utf-8")
    for _, _, directory in results:
        images = result_file(directory, "content_list.json").with_name("images")
        if images.exists():
            copy_images(images, artifacts / "images")
    write_pages(output, pages_markdown)
    shutil.rmtree(state)
