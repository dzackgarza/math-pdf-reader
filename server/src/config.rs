use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use percent_encoding::{AsciiSet, NON_ALPHANUMERIC};

use crate::contract::AppConfig;

pub const CHECKOUT: &str = env!("PDF_BUCKET_CHECKOUT");

const CONFIG_JSON: &str = include_str!("../../pdf-bucket.config.json");

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

pub const EVENT_KEEPALIVE: Duration = Duration::from_secs(5);

pub const ZOTERO_CHECK_INTERVAL: Duration = Duration::from_secs(5);

pub const QUIT_SAVE_WAIT: Duration = Duration::from_secs(30);

pub const ACTIVITY_KEPT: usize = 500;

pub const THUMBNAIL_RENDERS: usize = 2;

pub const NAME_MAX: usize = 255;

pub const EXTRACTION_SUFFIX: &str = ".extraction";

pub const MAX_KEY_BYTES: usize = NAME_MAX - EXTRACTION_SUFFIX.len();

pub const KEY_HASH_PREFIX: usize = 12;

pub const PDF_HEADER_WINDOW: usize = 1024;

pub const EXTRACTION_MARKDOWN: &str = "extraction.md";
pub const EXTRACTION_METADATA: &str = "metadata.json";
pub const ENRICHMENT_FAILURE: &str = ".enrichment-error";
pub const EXTRACTION_ARTIFACTS: &str = "artifacts";

pub const STORE_REFUSED_EXIT: i32 = 3;
pub const PAGE_OUT_OF_RANGE_EXIT: i32 = 4;

pub const THUMBNAIL_WIDTHS: std::ops::RangeInclusive<u32> = 16..=2000;

pub fn app_config() -> AppConfig {
    serde_json::from_str(CONFIG_JSON).expect("pdf-bucket.config.json matches its schema")
}

pub fn checkout() -> PathBuf {
    Path::new(CHECKOUT).to_path_buf()
}

pub fn installed() -> PathBuf {
    xdg_data_home().join("pdf-bucket-app")
}

pub fn web_dir(runtime: &Path) -> PathBuf {
    runtime.join("dist/web")
}

pub fn extensions_dir(runtime: &Path) -> PathBuf {
    runtime.join("extensions")
}

pub fn extractions_manifest(runtime: &Path) -> PathBuf {
    runtime.join("plugins/manifests/extractions.json")
}

pub fn python_bin(runtime: &Path) -> PathBuf {
    runtime.join(".venv/bin")
}

pub fn data_root() -> PathBuf {
    xdg_data_home().join("pdf-bucket")
}

pub fn index_export_file() -> PathBuf {
    xdg_data_home().join("pdf-bucket-export/index.json")
}

pub fn cache_root() -> PathBuf {
    dirs::cache_dir()
        .expect("the XDG cache directory is known: XDG_CACHE_HOME or HOME is set")
        .join("pdf-bucket")
}

pub fn ai_root() -> PathBuf {
    xdg_data_home().join("pdf-bucket-ai")
}

fn xdg_data_home() -> PathBuf {
    dirs::data_dir().expect("the XDG data directory is known: XDG_DATA_HOME or HOME is set")
}

pub type ProcessEnv = HashMap<String, Option<String>>;

#[derive(Clone, Debug)]
pub struct BucketConfig {
    pub root: PathBuf,
    pub web_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub ai_root: PathBuf,
    pub zotero_url: String,
    pub extractions_manifest: PathBuf,
    pub index_export: PathBuf,
    pub extensions_dir: PathBuf,
    pub app_build_dir: PathBuf,
    pub checkout: PathBuf,
    pub python_bin: PathBuf,
    pub app: AppConfig,
    pub process_env: ProcessEnv,
}

impl BucketConfig {
    pub fn configured(process_env: ProcessEnv) -> Self {
        let app = app_config();
        let runtime = installed();
        Self {
            root: data_root(),
            web_dir: web_dir(&runtime),
            cache_dir: cache_root(),
            ai_root: ai_root(),
            zotero_url: app.zotero.url.clone(),
            extractions_manifest: extractions_manifest(&runtime),
            index_export: index_export_file(),
            extensions_dir: extensions_dir(&runtime),
            app_build_dir: runtime.clone(),
            checkout: checkout(),
            python_bin: python_bin(&runtime),
            app,
            process_env,
        }
    }
}

pub const URI_COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');
