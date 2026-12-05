"""MinerU precise extraction: page-anchored Markdown plus MinerU's `content_list.json` and `layout.json`.

MinerU's batch API: request an upload URL, PUT the PDF, poll the batch until it is done,
download the result zip. Longer PDFs go in chunks; the chunk results are joined with their
page indexes shifted back to the whole document. Reads `MINERU_API_TOKEN` from the
environment; the API base URL is the third argument.

A submitted batch is a paid job, so a submission is never repeated: only the idempotent
calls (the upload PUT, each poll, the result download) are retried. Each chunk's batch id
and result zip are kept under the user cache directory, per PDF digest, as soon as MinerU
answers. A failed chunk does not stop the others; the run then fails naming every failed
chunk, and a rerun on the same PDF reuses the finished chunks, resumes polling the batches
already submitted, and submits only the chunks that have no batch. The cache for a PDF is
removed once its extraction is written.

The Markdown is written from the joined `content_list.json` and `layout.json`: the line
`<!-- page N -->` heads the body blocks of PDF page N, and
`<!-- page N continues the last text paragraph before this anchor -->` follows the anchor of
a page whose first paragraph MinerU merged into an earlier page.
"""

from __future__ import annotations

import io
import os
import shutil
import time
import zipfile
from collections import defaultdict
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Annotated, Literal

import httpx
from cyclopts import App
from platformdirs import user_cache_path
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_exponential

from pdfbucket_extractors.pages import page_count, page_ranges, split_pdf

MODEL_VERSION = "vlm"
MAX_PAGES = 200
MAX_UPLOAD_BYTES = 4 * 1024 * 1024
POLL_INTERVAL_SECONDS = 5
POLL_TIMEOUT_SECONDS = 600
RETRYABLE_CODES = frozenset({-10001, -60001, -60007, -60009, -60010, -60018, -60020, -60021, -60022})

app = App(help="MinerU precise extraction plugin")


class RetryableMinerUError(RuntimeError):
    """A failure MinerU documents as transient: busy, timed out, or rate limited."""


class MinerUError(RuntimeError):
    """A failure that repeating the request does not fix."""


class TaskFailedError(MinerUError):
    """MinerU finished a batch as failed; only a new submission can extract that chunk."""


class Envelope(BaseModel):
    code: int
    msg: str


class BatchCreated(BaseModel):
    batch_id: str
    file_urls: list[str]


class CreatedEnvelope(Envelope):
    data: BatchCreated


class TaskDone(BaseModel):
    state: Literal["done"]
    full_zip_url: str


class TaskFailed(BaseModel):
    state: Literal["failed"]
    err_msg: str


class TaskPending(BaseModel):
    state: Literal["waiting-file", "pending", "running", "converting"]


class BatchResults(BaseModel):
    extract_result: list[TaskDone | TaskFailed | TaskPending]


class PollEnvelope(Envelope):
    data: BatchResults


class ContentBlock(BaseModel):
    """One `content_list.json` entry; every other field passes through unchanged."""

    model_config = ConfigDict(extra="allow")

    page_idx: int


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


def image_line(path: str) -> str:
    return f"![]({path})" if path else ""


def piece(block: TextBlock | PlainBlock | ListBlock | ImageBlock | ChartBlock | TableBlock | CodeBlock) -> str:
    """The Markdown of one body block, as the page-context spec's FR-018 states it."""
    match block:
        case TextBlock(text_level=None) | PlainBlock():
            lines = [block.text]
        case TextBlock(text_level=level):
            lines = [f"{'#' * level} {block.text}"]
        case ListBlock():
            lines = ["".join(f"{item}  \n" for item in block.list_items)]
        case ImageBlock():
            lines = [image_line(block.img_path), block.content, *block.image_caption, *block.image_footnote]
        case ChartBlock():
            lines = [image_line(block.img_path), block.content, *block.chart_caption, *block.chart_footnote]
        case TableBlock():
            lines = [*block.table_caption, block.table_body or image_line(block.img_path), *block.table_footnote]
        case CodeBlock():
            lines = [*block.code_caption, block.code_body]
    return "\n".join(line for line in lines if line).strip()


def page_markdown(result: ChunkResult) -> str:
    """Markdown with an anchor before the body blocks of each page that `layout.json` lists."""
    blocks: defaultdict[int, list[ContentBlock]] = defaultdict(list)
    for block in result.content_list:
        blocks[block.page_idx].append(block)
    parts: list[str] = []
    for page in (PageBlocks.model_validate(page.model_dump()) for page in result.layout.pdf_info):
        number = page.page_idx + 1
        parts.append(f"<!-- page {number} -->")
        first_text = next((block for block in page.para_blocks if block.type not in TRANSPARENT_TYPES), None)
        if first_text is not None and first_text.lines_deleted:
            parts.append(f"<!-- page {number} continues the last text paragraph before this anchor -->")
        body = blocks[page.page_idx][: len(page.para_blocks)]
        parts.extend(text for text in (piece(BodyBlock.validate_python(block.model_dump())) for block in body) if text)
    return "\n\n".join(parts) + "\n"


def pages_per_chunk(pdf_bytes: int, total_pages: int) -> int:
    """Pages per chunk within MinerU's page limit and the upload byte budget."""
    bytes_per_page = pdf_bytes / total_pages
    return max(1, min(MAX_PAGES, int(MAX_UPLOAD_BYTES // bytes_per_page)))


def checked(response: httpx.Response) -> httpx.Response:
    if response.status_code == 429 or response.status_code >= 500:
        raise RetryableMinerUError(f"HTTP {response.status_code} from {response.url.host}")
    if response.status_code >= 400:
        raise MinerUError(f"HTTP {response.status_code} from {response.url.host}: {response.text[:500]}")
    return response


def api_json(response: httpx.Response) -> bytes:
    envelope = Envelope.model_validate_json(checked(response).content)
    if envelope.code in RETRYABLE_CODES:
        raise RetryableMinerUError(f"MinerU {envelope.code}: {envelope.msg}")
    if envelope.code != 0:
        raise MinerUError(f"MinerU {envelope.code}: {envelope.msg}")
    return response.content


idempotent = retry(
    retry=retry_if_exception_type((RetryableMinerUError, httpx.TransportError)),
    stop=stop_after_attempt(4),
    wait=wait_exponential(multiplier=5, max=60),
    reraise=True,
)


@idempotent
def storage_request(storage: httpx.Client, method: Literal["GET", "PUT"], url: str, content: bytes | None = None) -> httpx.Response:
    """A request to a presigned object-storage URL, which carries its own credentials."""
    return checked(storage.request(method, url, content=content))


@idempotent
def poll(api: httpx.Client, api_base: str, batch_id: str) -> TaskDone | TaskFailed | TaskPending:
    return PollEnvelope.model_validate_json(api_json(api.get(f"{api_base}/extract-results/batch/{batch_id}"))).data.extract_result[0]


def await_zip_url(api: httpx.Client, api_base: str, batch_id: str) -> str:
    deadline = time.monotonic() + POLL_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        task = poll(api, api_base, batch_id)
        match task:
            case TaskDone():
                return task.full_zip_url
            case TaskFailed():
                raise TaskFailedError(f"MinerU task failed: {task.err_msg}")
            case TaskPending():
                time.sleep(POLL_INTERVAL_SECONDS)
    raise MinerUError(f"batch {batch_id} not done after {POLL_TIMEOUT_SECONDS}s; a rerun resumes polling it")


def zip_member(archive: zipfile.ZipFile, suffix: str) -> bytes:
    matches = [name for name in archive.namelist() if name.endswith(suffix)]
    assert len(matches) == 1, f"MinerU result zip must hold exactly one *{suffix}: {archive.namelist()}"
    return archive.read(matches[0])


def chunk_result(archive_bytes: bytes) -> ChunkResult:
    with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
        return ChunkResult(
            content_list=ContentList.validate_json(zip_member(archive, "content_list.json")),
            layout=Layout.model_validate_json(zip_member(archive, "layout.json")),
        )


def submit(api: httpx.Client, storage: httpx.Client, api_base: str, pdf: Path, data_id: str) -> str:
    """Create a batch for PDF, upload PDF to it, and return its id. Each call is a new paid job."""
    request = {"files": [{"name": pdf.name, "data_id": data_id}], "model_version": MODEL_VERSION}
    created = CreatedEnvelope.model_validate_json(api_json(api.post(f"{api_base}/file-urls/batch", json=request)))
    storage_request(storage, "PUT", created.data.file_urls[0], pdf.read_bytes())
    return created.data.batch_id


def extract_chunk(api: httpx.Client, storage: httpx.Client, api_base: str, pdf: Path, data_id: str, state: Path) -> ChunkResult:
    """The chunk's result from the zip kept in STATE, else from its recorded batch, else from a new batch.

    The batch id is recorded once the upload has landed, so a batch that never got its file is
    not resumed; a batch MinerU failed is forgotten, so a rerun submits the chunk again.
    """
    archive = state / "result.zip"
    if archive.exists():
        return chunk_result(archive.read_bytes())
    batch = state / "batch_id"
    if not batch.exists():
        state.mkdir(parents=True, exist_ok=True)
        batch.write_text(submit(api, storage, api_base, pdf, data_id), encoding="utf-8")
    try:
        zip_url = await_zip_url(api, api_base, batch.read_text(encoding="utf-8"))
    except TaskFailedError:
        batch.unlink()
        raise
    archive_bytes = storage_request(storage, "GET", zip_url).content
    result = chunk_result(archive_bytes)
    partial = state / "result.zip.partial"
    partial.write_bytes(archive_bytes)
    partial.replace(archive)
    return result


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
    """Extract PDF with the MinerU API at API_BASE; write OUTPUT/extraction.md and OUTPUT/artifacts/*.json."""
    headers = {"Authorization": f"Bearer {os.environ['MINERU_API_TOKEN']}"}
    total_pages = page_count(pdf)
    ranges = page_ranges(total_pages, pages_per_chunk(pdf.stat().st_size, total_pages))
    digest = sha256(pdf.read_bytes()).hexdigest()
    state = user_cache_path("pdfbucket") / "mineru-precise" / f"{MODEL_VERSION}-{digest}"
    timeout = httpx.Timeout(90, write=360)
    results: list[tuple[int, int, ChunkResult]] = []
    failures: list[str] = []
    with httpx.Client(headers=headers, timeout=timeout) as api, httpx.Client(timeout=timeout) as storage, TemporaryDirectory() as scratch:
        chunks = split_pdf(pdf, ranges, Path(scratch))
        for (start, stop), chunk in zip(ranges, chunks, strict=True):
            pages = f"pages-{start + 1:04d}-{stop:04d}"
            try:
                results.append((start, stop, extract_chunk(api, storage, api_base, chunk, f"pdfbucket-{digest[:16]}-{pages}", state / pages)))
            except (MinerUError, RetryableMinerUError, httpx.HTTPError) as error:
                failures.append(f"pages {start + 1}-{stop}: {error}")
    if failures:
        raise MinerUError(f"{len(failures)} of {len(ranges)} chunks failed; the finished chunks are kept in {state} and a rerun extracts only the rest\n" + "\n".join(failures))
    result = joined(results)
    markdown = page_markdown(result)
    artifacts = output / "artifacts"
    artifacts.mkdir()
    (artifacts / "content_list.json").write_text(ContentList.dump_json(result.content_list).decode("utf-8"), encoding="utf-8")
    (artifacts / "layout.json").write_text(result.layout.model_dump_json(), encoding="utf-8")
    (output / "extraction.md").write_text(markdown, encoding="utf-8")
    shutil.rmtree(state)
