use pdf_bucket::contract::{
    from_json, GuessMetadataResult, PdfRecord, Provenance, ReadOutcomeList, SourceLineage,
    StoreFailure,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize)]
struct Case {
    name: String,
    schema: String,
    value: Value,
    accepted_by: Vec<String>,
}

fn read_back<T: DeserializeOwned + Serialize>(value: &Value) -> Option<Value> {
    serde_json::from_str::<T>(&value.to_string())
        .ok()
        .map(|document| serde_json::to_value(document).expect("a contract type is JSON"))
}

#[test]
fn generated_types_give_the_verdict_and_keep_the_document() {
    let cases: Vec<Case> = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../tests/fixtures/wire-contract.json"
    )))
    .expect("the fixture lists the cases");

    for case in &cases {
        let read = match case.schema.as_str() {
            "GuessMetadataResult" => {
                from_json::<GuessMetadataResult>(case.value.to_string().as_bytes())
                    .ok()
                    .map(|guess| serde_json::to_value(guess).expect("a contract type is JSON"))
            }
            "PdfRecord" => read_back::<PdfRecord>(&case.value),
            "Provenance" => read_back::<Provenance>(&case.value),
            "ReadOutcomeList" => read_back::<ReadOutcomeList>(&case.value),
            "SourceLineage" => read_back::<SourceLineage>(&case.value),
            "StoreFailure" => read_back::<StoreFailure>(&case.value),
            schema => panic!("{schema} has no Rust reader"),
        };
        let accepted = case.accepted_by.iter().any(|consumer| consumer == "rust");
        assert_eq!(
            read,
            accepted.then(|| case.value.clone()),
            "{}: {}",
            case.schema,
            case.name
        );
    }
}
