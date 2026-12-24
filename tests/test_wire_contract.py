import json
from pathlib import Path

import pytest
from pydantic import TypeAdapter, ValidationError

from pdfbucket import wire

type Json = str | int | float | bool | None | list[Json] | dict[str, Json]

CASES = json.loads((Path(__file__).parent / "fixtures/wire-contract.json").read_text())
ACCEPTED = [case for case in CASES if "python" in case["accepted_by"]]
REFUSED = [case for case in CASES if "python" not in case["accepted_by"]]


def name(case: dict[str, Json]) -> str:
    return f"{case['schema']}: {case['name']}"


@pytest.mark.parametrize("case", ACCEPTED, ids=name)
def test_a_document_that_the_contract_accepts_is_kept(case: dict[str, Json]) -> None:
    document = TypeAdapter(getattr(wire, case["schema"]))

    assert json.loads(document.dump_json(document.validate_json(json.dumps(case["value"])), by_alias=True)) == case["value"]


@pytest.mark.parametrize("case", REFUSED, ids=name)
def test_a_document_that_the_contract_refuses_is_refused(case: dict[str, Json]) -> None:
    document = TypeAdapter(getattr(wire, case["schema"]))

    with pytest.raises(ValidationError):
        document.validate_json(json.dumps(case["value"]))
