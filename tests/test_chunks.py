from dataclasses import dataclass, field
from functools import partial
from pathlib import Path
from typing import Literal

import pikepdf
import pymupdf
import pytest

from pdfbucket_extractors.chunks import Chunk, ExtractionError, Progress, Provider, SpentJobError, chunk_results
from pdfbucket_extractors.pages import page_count, page_ranges

FIXTURES = Path(__file__).resolve().parent / "fixtures"
LONG_NOTES = FIXTURES / "long-notes.pdf"
TEN_PAGE_NOTES = FIXTURES / "ten-page-notes.pdf"
FIRST, SECOND = "pages-0001-0200", "pages-0201-0210"
WHOLE = "pages-0001-0010"


@dataclass
class TextLayer:
    """A provider that reads the text layer of a chunk and first raises the FAILURES of that chunk."""

    failures: dict[str, list[ExtractionError]] = field(default_factory=dict)
    retried: bool = False
    requests: list[str] = field(default_factory=list)
    received: list[bytes] = field(default_factory=list)

    def text(self, chunk: Chunk) -> str:
        self.requests.append(chunk.pdf.stem)
        self.received.append(chunk.pdf.read_bytes())
        if planned := self.failures.get(chunk.pdf.stem):
            raise planned.pop(0)
        with pymupdf.open(chunk.pdf) as document:
            return "\f".join(page.get_text() for page in document)

    def fetch(self, chunk: Chunk, directory: Path) -> None:
        read = partial(self.text, chunk)
        (directory / "text.txt").write_text(chunk.retried(read) if self.retried else read())

    def check(self, chunk: Chunk, directory: Path) -> None:
        assert (directory / "text.txt").read_text().count("\f") + 1 == chunk.page_total

    def empty(self, _: Chunk, directory: Path) -> bool:
        return not (directory / "text.txt").read_text().strip()

    def provider(self) -> Provider:
        return Provider("text-layer", "text", self.fetch, self.check, self.empty, lambda _: None)


def two_ranges(pdf: Path = LONG_NOTES) -> list[tuple[int, int]]:
    return page_ranges(page_count(pdf), 200)


def texts(chunks: list[Chunk]) -> list[str]:
    return [(chunk.result / "text.txt").read_text() for chunk in chunks]


def test_a_caller_sees_each_step_and_a_later_run_reuses_the_finished_chunk(tmp_path: Path) -> None:
    service = TextLayer(failures={SECOND: [ExtractionError("the service refused the file")]})
    steps: list[Progress] = []

    with pytest.raises(ExtractionError) as failure, chunk_results(service.provider(), LONG_NOTES, two_ranges(), tmp_path, report=steps.append):
        pass

    assert str(failure.value) == "1 of 2 chunks failed; a rerun extracts only the rest\npages 201-210: the service refused the file"
    assert [(step.event, step.first_page, step.last_page, step.chunk, step.chunks) for step in steps] == [
        ("started", 1, 200, 1, 2),
        ("finished", 1, 200, 1, 2),
        ("started", 201, 210, 2, 2),
        ("failed", 201, 210, 2, 2),
    ]

    steps.clear()
    with chunk_results(service.provider(), LONG_NOTES, two_ranges(), tmp_path, report=steps.append) as chunks:
        pages = [page for text in texts(chunks) for page in text.split("\f")]

    with pymupdf.open(LONG_NOTES) as document:
        assert pages == [page.get_text() for page in document]
    assert [(step.event, step.chunk) for step in steps] == [("reused", 1), ("started", 2), ("finished", 2)]
    assert service.requests == [FIRST, SECOND, SECOND]


def test_a_failure_while_the_results_are_used_keeps_them(tmp_path: Path) -> None:
    service = TextLayer()

    with pytest.raises(OSError, match="disk full"), chunk_results(service.provider(), LONG_NOTES, two_ranges(), tmp_path):
        raise OSError("disk full")
    with chunk_results(service.provider(), LONG_NOTES, two_ranges(), tmp_path) as chunks:
        assert len(chunks) == 2

    assert service.requests == [FIRST, SECOND]


@pytest.mark.parametrize(("on_failure", "requests"), [("stop", [FIRST]), ("continue", [FIRST, SECOND])])
def test_the_caller_chooses_whether_a_failed_chunk_stops_the_run(tmp_path: Path, on_failure: Literal["continue", "stop"], requests: list[str]) -> None:
    service = TextLayer(failures={FIRST: [ExtractionError("the service refused the file")]})

    with pytest.raises(ExtractionError, match="1 of 2 chunks failed"), chunk_results(service.provider(), LONG_NOTES, two_ranges(), tmp_path, on_failure=on_failure):
        pass

    assert service.requests == requests


def test_the_caller_chooses_whether_a_job_that_failed_for_a_passing_reason_gets_a_new_job_in_the_same_run(tmp_path: Path) -> None:
    def busy() -> TextLayer:
        return TextLayer(failures={WHOLE: [SpentJobError("the queue is full", "rate_limit", retry_after=0)]})

    waiting, failing = busy(), busy()
    with chunk_results(waiting.provider(), TEN_PAGE_NOTES, [(0, 10)], tmp_path / "waiting", after_spent_job="resubmit") as chunks:
        assert len(chunks) == 1
    with pytest.raises(ExtractionError) as failure, chunk_results(failing.provider(), TEN_PAGE_NOTES, [(0, 10)], tmp_path / "failing"):
        pass

    assert waiting.requests == [WHOLE] * 2
    assert failing.requests == [WHOLE]
    assert (str(failure.value), failure.value.kind) == ("pages 1-10: the queue is full", "rate_limit")


def test_the_caller_chooses_whether_a_result_without_text_is_a_failure(tmp_path: Path) -> None:
    blank = tmp_path / "blank.pdf"
    with pikepdf.new() as document:
        document.add_blank_page()
        document.save(blank)
    service = TextLayer()

    with chunk_results(service.provider(), blank, [(0, 1)], tmp_path / "store") as chunks:
        assert texts(chunks) == [""]
    with pytest.raises(ExtractionError) as failure, chunk_results(service.provider(), blank, [(0, 1)], tmp_path / "store", empty="refuse"):
        pass

    assert failure.value.kind == "empty"
    assert len(service.requests) == 2


def test_a_call_waits_as_long_as_the_service_names_but_not_more_than_a_minute_in_total(tmp_path: Path) -> None:
    steps: list[Progress] = []
    short = TextLayer(retried=True, failures={WHOLE: [ExtractionError("slow down", "rate_limit", retry_after=1)]})
    long = TextLayer(retried=True, failures={WHOLE: [ExtractionError("slow down", "rate_limit", retry_after=61)]})

    with chunk_results(short.provider(), TEN_PAGE_NOTES, [(0, 10)], tmp_path, report=steps.append):
        pass
    with pytest.raises(ExtractionError, match="slow down"), chunk_results(long.provider(), TEN_PAGE_NOTES, [(0, 10)], tmp_path):
        pass

    assert [(step.event, step.wait_seconds) for step in steps] == [("started", None), ("retrying", 1), ("finished", None)]
    assert (len(short.requests), len(long.requests)) == (2, 1)


def test_a_changed_pdf_does_not_reuse_the_chunks_of_the_earlier_one(tmp_path: Path) -> None:
    changed = tmp_path / "long-notes.pdf"
    with pikepdf.open(LONG_NOTES) as document:
        document.docinfo["/Title"] = "Second version"
        document.save(changed)
    service = TextLayer(failures={SECOND: [ExtractionError("the service refused the file")]})

    with pytest.raises(ExtractionError), chunk_results(service.provider(), LONG_NOTES, two_ranges(), tmp_path / "store"):
        pass
    with chunk_results(service.provider(), changed, two_ranges(), tmp_path / "store"):
        pass

    assert service.requests == [FIRST, SECOND, FIRST, SECOND]


def test_a_pdf_in_one_chunk_is_sent_with_its_original_bytes(tmp_path: Path) -> None:
    service = TextLayer()

    with chunk_results(service.provider(), TEN_PAGE_NOTES, [(0, 10)], tmp_path):
        pass

    assert service.received == [TEN_PAGE_NOTES.read_bytes()]
