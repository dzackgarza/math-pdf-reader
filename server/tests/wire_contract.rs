use pdf_bucket::contract::{
    from_json, GuessMetadataResult, PdfRecord, Provenance, ReadOutcomeList, SourceLineage,
    StoreFailure,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fmt::Debug;

#[derive(Deserialize)]
struct Case {
    name: String,
    schema: String,
    value: Value,
    accepted_by: Vec<String>,
}

impl Case {
    fn read<T: DeserializeOwned + Serialize>(&self) {
        self.check(serde_json::from_str::<T>(&self.value.to_string()));
    }

    fn check<T: Serialize, E: Debug>(&self, read: Result<T, E>) {
        let accepted = self.accepted_by.iter().any(|consumer| consumer == "rust");
        let (schema, name) = (&self.schema, &self.name);
        match read {
            Ok(document) => {
                assert!(accepted, "{schema}: {name}: read, not refused");
                let kept = serde_json::to_value(document).expect("a contract type is JSON");
                assert_eq!(kept, self.value, "{schema}: {name}");
            }
            Err(refusal) => assert!(!accepted, "{schema}: {name}: {refusal:?}"),
        }
    }
}

#[test]
fn generated_types_give_the_verdict_and_keep_the_document() {
    let cases: Vec<Case> = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../tests/fixtures/wire-contract.json"
    )))
    .expect("the fixture lists the cases");

    for case in &cases {
        match case.schema.as_str() {
            "GuessMetadataResult" => case.check(from_json::<GuessMetadataResult>(
                case.value.to_string().as_bytes(),
            )),
            "PdfRecord" => case.read::<PdfRecord>(),
            "Provenance" => case.read::<Provenance>(),
            "ReadOutcomeList" => case.read::<ReadOutcomeList>(),
            "SourceLineage" => case.read::<SourceLineage>(),
            "StoreFailure" => case.read::<StoreFailure>(),
            schema => panic!("{schema} has no Rust reader"),
        }
    }
}
