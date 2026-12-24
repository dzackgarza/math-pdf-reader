"""The one extraction of a PDF in chunks, for every provider: staging, reuse, retry, progress and failure.

A provider supplies the calls to its service and names the kind of each of its errors. The
complete result of a finished chunk stays in the store that the caller names, under the SHA-256
of the PDF, until the caller has used the results of the whole PDF. A failed run keeps it, and a
rerun fetches only the chunks that have no complete result.
"""

from __future__ import annotations

import shutil
import signal
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from functools import partial
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from types import FrameType
from typing import Literal

import httpx
from tenacity import RetryCallState, Retrying, retry_if_exception

from pdfbucket_extractors.pages import split_pdf

type Kind = Literal["rate_limit", "transient", "empty", "auth", "fatal", "unknown"]
type Event = Literal["started", "reused", "submitted", "uploading", "uploaded", "polled", "downloaded", "retrying", "finished", "failed"]

WAITS: dict[Kind, tuple[int, ...]] = {"rate_limit": (15, 20, 25), "transient": (2, 5, 10), "empty": (5, 15)}
TOTAL_WAIT_SECONDS = 60


class ExtractionError(RuntimeError):
    """A chunk or the whole PDF has no result.

    RETRY_AFTER is the wait in seconds that the service named, and STATUS its HTTP status.
    """

    def __init__(self, message: str, kind: Kind = "fatal", *, retry_after: float | None = None, status: int | None = None) -> None:
        super().__init__(message)
        self.kind = kind
        self.retry_after = retry_after
        self.status = status


class SpentJobError(ExtractionError):
    """The service has ended the job without a usable result, so only a new job can help."""


type Classify = Callable[[Exception], ExtractionError | None]


def named_wait(headers: httpx.Headers) -> float | None:
    """The seconds of a `Retry-After` header, which holds a number or a date."""
    value = headers.get("retry-after")
    if value is None or value.isdigit():
        return None if value is None else float(value)
    return max(0.0, (parsedate_to_datetime(value) - datetime.now(UTC)).total_seconds())


def http_failure(response: httpx.Response) -> ExtractionError:
    """The failure that an HTTP error status states; its text holds no URL, because a URL can be signed."""
    status = response.status_code
    kind: Kind = "fatal"
    if status == httpx.codes.TOO_MANY_REQUESTS:
        kind = "rate_limit"
    elif status >= httpx.codes.INTERNAL_SERVER_ERROR:
        kind = "transient"
    elif status in (httpx.codes.UNAUTHORIZED, httpx.codes.FORBIDDEN) and "authorization" in response.request.headers:
        kind = "auth"
    return ExtractionError(f"HTTP {status} from {response.url.host}: {response.text[:500]}", kind, retry_after=named_wait(response.headers), status=status)


@contextmanager
def deadline(seconds: float, message: str) -> Iterator[None]:
    """End the block with a transient failure after SECONDS; only the main thread can use it."""

    def expire(_signal: int, _frame: FrameType | None) -> None:
        raise ExtractionError(message, "transient")

    previous = signal.signal(signal.SIGALRM, expire)
    signal.setitimer(signal.ITIMER_REAL, seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)


def with_retries[T](call: Callable[[], T], classify: Classify, waiting: Callable[[ExtractionError, float], None], *, job: Literal["same", "new"] = "same") -> T:
    """The answer of CALL, repeated after a failure whose kind has a wait.

    With JOB "same" CALL is repeated for the same job, and with "new" only after a failure that ended the job.
    """

    def classified() -> T:
        try:
            return call()
        except ExtractionError:
            raise
        except Exception as error:
            failure = classify(error)
            if failure is None:
                raise
            raise failure from None

    def failure(state: RetryCallState) -> ExtractionError:
        assert state.outcome is not None
        error = state.outcome.exception()
        assert isinstance(error, ExtractionError)
        return error

    def wait(state: RetryCallState) -> float:
        error = failure(state)
        waits = WAITS[error.kind]
        return waits[min(state.attempt_number, len(waits)) - 1] if error.retry_after is None else error.retry_after

    return Retrying(
        retry=retry_if_exception(lambda error: isinstance(error, ExtractionError) and error.kind in WAITS and isinstance(error, SpentJobError) == (job == "new")),
        wait=wait,
        stop=lambda state: state.attempt_number > len(WAITS[failure(state).kind]) or state.idle_for + state.upcoming_sleep > TOTAL_WAIT_SECONDS,
        before_sleep=lambda state: waiting(failure(state), state.upcoming_sleep),
        reraise=True,
    )(classified)


@dataclass(frozen=True)
class Progress:
    """One step of one chunk; pages and chunks count from 1.

    JOB is the ID that the service gave to the batch or the uploaded file, and STATE the service's
    word for the state of the batch, ELAPSED_SECONDS after its first query in this run. No step
    holds a credential or a signed URL.
    """

    event: Event
    provider: str
    first_page: int
    last_page: int
    chunk: int
    chunks: int
    error: ExtractionError | None = None
    wait_seconds: float | None = None
    job: str | None = None
    state: str | None = None
    elapsed_seconds: float | None = None
    size_bytes: int | None = None


type Report = Callable[[Progress], None]


def silent(_: Progress) -> None:
    """Report nothing."""


@dataclass(frozen=True)
class Chunk:
    """The pages START to STOP (0-based, half-open) of a PDF as the file PDF, with its directory STATE in the store."""

    provider: str
    start: int
    stop: int
    number: int
    count: int
    pdf: Path
    state: Path
    job_name: str
    classify: Classify
    report: Report

    @property
    def result(self) -> Path:
        return self.state / "result"

    @property
    def page_total(self) -> int:
        return self.stop - self.start

    def progress(
        self,
        event: Event,
        *,
        error: ExtractionError | None = None,
        wait_seconds: float | None = None,
        job: str | None = None,
        state: str | None = None,
        elapsed_seconds: float | None = None,
        size_bytes: int | None = None,
    ) -> None:
        self.report(
            Progress(
                event,
                self.provider,
                self.start + 1,
                self.stop,
                self.number,
                self.count,
                error=error,
                wait_seconds=wait_seconds,
                job=job,
                state=state,
                elapsed_seconds=elapsed_seconds,
                size_bytes=size_bytes,
            )
        )

    def retried[T](self, call: Callable[[], T], *, job: Literal["same", "new"] = "same") -> T:
        """The answer of CALL, which is repeated as `with_retries` states."""
        return with_retries(call, self.classify, lambda error, seconds: self.progress("retrying", error=error, wait_seconds=seconds), job=job)


@dataclass(frozen=True)
class Provider:
    """What a provider adds to the extraction of chunks.

    IDENTITY names the model and every other option that changes the result. FETCH writes the
    service's complete answer for a chunk into an empty directory. CHECK raises unless a directory
    holds the complete result of a chunk, and EMPTY tells whether that result has no Markdown.
    CLASSIFY gives the failure of a provider's own error, or None for any other error.
    """

    name: str
    identity: str
    fetch: Callable[[Chunk, Path], None]
    check: Callable[[Chunk, Path], None]
    empty: Callable[[Chunk, Path], bool]
    classify: Classify


def obtain(provider: Provider, chunk: Chunk, *, empty: Literal["keep", "refuse"]) -> None:
    """Leave a complete result in the chunk's result directory: the stored one, else a new one."""

    def accept(directory: Path) -> None:
        provider.check(chunk, directory)
        if empty == "refuse" and provider.empty(chunk, directory):
            raise SpentJobError(f"{provider.name} returned no Markdown", "empty")

    try:
        if chunk.result.exists():
            accept(chunk.result)
            chunk.progress("reused")
            return
        chunk.progress("started")
        incomplete = chunk.state / "result.partial"
        if incomplete.exists():
            shutil.rmtree(incomplete)
        incomplete.mkdir(parents=True)
        provider.fetch(chunk, incomplete)
        accept(incomplete)
        incomplete.rename(chunk.result)
    except SpentJobError:
        shutil.rmtree(chunk.state)
        raise
    chunk.progress("finished")


@contextmanager
def chunk_results(
    provider: Provider,
    pdf: Path,
    ranges: list[tuple[int, int]],
    store: Path,
    *,
    report: Report = silent,
    on_failure: Literal["continue", "stop"] = "continue",
    after_spent_job: Literal["fail", "resubmit"] = "fail",
    empty: Literal["keep", "refuse"] = "keep",
) -> Iterator[list[Chunk]]:
    """The chunks of PDF at RANGES, each with a complete result under STORE.

    The results of PDF leave the store when the block ends without an error. A failed chunk does
    not stop the others unless ON_FAILURE is "stop"; a refused credential always stops the run.
    With AFTER_SPENT_JOB "resubmit" a chunk is repeated in the same run when the service ended its
    job with a failure that can pass. With EMPTY "refuse" a result without Markdown is a failure.
    The ExtractionError of a failed run names each failed chunk and has the kind of the last one.
    """
    digest = sha256(pdf.read_bytes()).hexdigest()
    state = store / provider.name / f"{provider.identity}-{digest}"
    chunks: list[Chunk] = []
    failures: list[str] = []
    kind: Kind = "fatal"
    with TemporaryDirectory() as scratch:
        for number, ((start, stop), path) in enumerate(zip(ranges, split_pdf(pdf, ranges, Path(scratch)), strict=True), start=1):
            chunk = Chunk(provider.name, start, stop, number, len(ranges), path, state / path.stem, f"pdfbucket-{digest[:16]}-{path.stem}", provider.classify, report)
            attempt = partial(obtain, provider, chunk, empty=empty)
            try:
                if after_spent_job == "resubmit":
                    chunk.retried(attempt, job="new")
                else:
                    attempt()
            except ExtractionError as error:
                chunk.progress("failed", error=error)
                kind = error.kind
                failures.append(f"pages {start + 1}-{stop}: {error}" + (" (authentication failure)" if kind == "auth" else ""))
                if on_failure == "stop" or kind == "auth":
                    break
            else:
                chunks.append(chunk)
    if failures:
        count = f"{len(failures)} of {len(ranges)} chunks failed" + ("; a rerun extracts only the rest" if chunks else "")
        raise ExtractionError("\n".join(failures if len(ranges) == 1 else [count, *failures]), kind)
    yield chunks
    shutil.rmtree(state)
