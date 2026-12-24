import json
from pathlib import Path

import pytest
from pydantic import TypeAdapter, ValidationError

from pdfbucket import wire

type Json = str | int | float | bool | None | list[Json] | dict[str, Json]

CASES = json.loads((Path(__file__).parent / "fixtures/wire-contract.json").read_text())


@pytest.mark.parametrize(
    ("schema", "value", "accepted"),
    [
        pytest.param(case["schema"], case["value"], "python" in case["accepted_by"], id=f"{case['schema']}: {case['name']}")
        for case in CASES
    ],
)
def test_generated_models_give_the_verdict_and_keep_the_document(schema: str, value: Json, accepted: bool) -> None:
    document = TypeAdapter(getattr(wire, schema))

    if not accepted:
        with pytest.raises(ValidationError):
            document.validate_json(json.dumps(value))
        return

    assert json.loads(document.dump_json(document.validate_json(json.dumps(value)), by_alias=True)) == value
