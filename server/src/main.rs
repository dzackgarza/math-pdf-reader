use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use clap::{Parser, Subcommand};
use pdf_bucket::config::{self, BucketConfig, ProcessEnv};
use pdf_bucket::contract::{from_json, AppConfig, ContractViolation, RebuildOutcome};
use pdf_bucket::database::Database;
use pdf_bucket::error::AppError;
use pdf_bucket::export::{
    export_index, forget_missing, import_index, rebuild_cache, ExportOutcome,
};
use pdf_bucket::legacy::Source;
use pdf_bucket::python::Python;
use pdf_bucket::store::Store;
use tokio::sync::Notify;

#[derive(Parser)]
#[command(name = "pdf-bucket", version, about = "The Math PDF Reader server")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    #[command(
        about = "Serve a bucket root on a free port and print its origin, until standard input closes"
    )]
    Serve {
        root: PathBuf,
        zotero_url: String,
        extractions_manifest: PathBuf,
        #[arg(long, help = "Rewrite this index export after every change")]
        index_export: PathBuf,
        #[arg(
            long,
            help = "The app config (the schema of pdf-bucket.config.json) this server runs with"
        )]
        config: PathBuf,
        #[arg(
            long,
            help = "The capture extension builds this server offers; a directory without them offers none"
        )]
        extensions: PathBuf,
        #[arg(
            long,
            help = "The directory holding the app build's stamp and the launcher's rebuild record"
        )]
        app_build: PathBuf,
        #[arg(
            long,
            help = "The checkout whose source the app build's stamp is compared with"
        )]
        checkout: PathBuf,
    },
    #[command(about = "Write the index export: every stored item's provenance and filing")]
    ExportIndex { file: Option<PathBuf> },
    #[command(
        about = "Restore the filing and reading sessions from an index export into a data root whose records hold no filing"
    )]
    ImportIndex { file: Option<PathBuf> },
    #[command(about = "Re-download every PDF the index export lists and the data root lacks")]
    RebuildCache { file: Option<PathBuf> },
    #[command(about = "Read every stored PDF again and write the catalog from what they say")]
    RebuildCatalog,
    #[command(
        about = "Forget an item the index export lists whose PDF the data root lost: drop its filing and write the export without it"
    )]
    Forget { key: String, file: Option<PathBuf> },
}

fn export_file(file: Option<PathBuf>) -> PathBuf {
    match file {
        Some(file) => file,
        None => config::index_export_file(),
    }
}

fn configured_store(source: Source) -> Store {
    let root = config::data_root();
    let python = Python::new(
        config::python_bin(&config::checkout()),
        ProcessEnv::new(),
        Duration::from_secs(config::app_config().store.command_timeout_seconds.get()),
    );
    let records = Arc::new(Database::new(
        root,
        source,
        python.clone(),
        Arc::new(Notify::new()),
    ));
    Store::new(records, python)
}

async fn prepared_store(source: Source) -> Result<Store, Failure> {
    let store = configured_store(source);
    tokio::fs::create_dir_all(store.root()).await?;
    pdf_bucket::layout::migrate(store.root())?;
    Ok(store)
}

enum Failure {
    Io(std::io::Error),
    Server(tokio::task::JoinError),
    Bucket(AppError),
    Json(serde_json::Error),
    Config(PathBuf, ContractViolation),
    Refused(PathBuf, Vec<String>),
}

impl From<std::io::Error> for Failure {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<AppError> for Failure {
    fn from(error: AppError) -> Self {
        Self::Bucket(error)
    }
}

impl std::fmt::Display for Failure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(error) => write!(formatter, "{error}"),
            Self::Server(error) => write!(formatter, "the server stopped: {error}"),
            Self::Bucket(error) => write!(formatter, "{error}"),
            Self::Json(error) => write!(formatter, "{error}"),
            Self::Config(file, violation) => write!(formatter, "{}: {violation}", file.display()),
            Self::Refused(file, missing) => write!(
                formatter,
                "{} lists {}, which have no PDF in the store; run `just rebuild-cache`, or \
                 `just forget <key>` for an item removed on purpose",
                file.display(),
                missing.join(", ")
            ),
        }
    }
}

#[tokio::main]
async fn main() -> ExitCode {
    match run(Cli::parse().command).await {
        Ok(code) => code,
        Err(failure) => {
            eprintln!("pdf-bucket: {failure}");
            ExitCode::FAILURE
        }
    }
}

async fn export(store: Store, file: PathBuf) -> Result<ExitCode, Failure> {
    match export_index(&store, &file).await? {
        ExportOutcome::Written(index) => {
            println!("exported {} items to {}", index.items.len(), file.display());
            Ok(ExitCode::SUCCESS)
        }
        ExportOutcome::Refused(missing) => Err(Failure::Refused(file, missing)),
    }
}

async fn run(command: Command) -> Result<ExitCode, Failure> {
    match command {
        Command::Serve {
            root,
            zotero_url,
            extractions_manifest,
            index_export,
            config: config_file,
            extensions,
            app_build,
            checkout,
        } => {
            let app: AppConfig = from_json(&tokio::fs::read(&config_file).await?)
                .map_err(|violation| Failure::Config(config_file, violation))?;
            let ai_root = index_export.with_file_name("ai");
            let bucket = BucketConfig {
                root,
                ai_root,
                web_dir: config::web_dir(&config::checkout()),
                cache_dir: config::cache_root(),
                zotero_url,
                extractions_manifest,
                index_export,
                extensions_dir: extensions,
                app_build_dir: app_build,
                checkout,
                python_bin: config::python_bin(&config::checkout()),
                process_env: ProcessEnv::new(),
                app: app.clone(),
            };
            let serving = pdf_bucket::serve(bucket, &app.server.host, 0).await?;
            println!("{}", serving.origin);
            let (mut stdin, mut sink) = (tokio::io::stdin(), tokio::io::sink());
            let stdin_closed = tokio::io::copy(&mut stdin, &mut sink);
            tokio::select! {
                served = serving.task => served.map_err(Failure::Server)??,
                closed = stdin_closed => {
                    closed?;
                }
            }
            Ok(ExitCode::SUCCESS)
        }
        Command::ExportIndex { file } => {
            let file = export_file(file);
            export(prepared_store(Source::Export(file.clone())).await?, file).await
        }
        Command::ImportIndex { file } => {
            let file = export_file(file);
            let store = prepared_store(Source::Import(file.clone())).await?;
            let filed = import_index(store.records(), &file).await?;
            println!(
                "imported the filing of {filed} items into {}",
                store.root().display()
            );
            Ok(ExitCode::SUCCESS)
        }
        Command::RebuildCache { file } => {
            let settings = config::app_config().rebuild;
            let file = export_file(file);
            let store = prepared_store(Source::Export(file.clone())).await?;
            let outcomes = rebuild_cache(&store, &file, &settings).await?;
            println!(
                "{}",
                serde_json::to_string_pretty(&outcomes).map_err(Failure::Json)?
            );
            let unrestored = outcomes
                .iter()
                .any(|outcome| matches!(outcome, RebuildOutcome::Unrestored { .. }));
            Ok(if unrestored {
                ExitCode::FAILURE
            } else {
                ExitCode::SUCCESS
            })
        }
        Command::RebuildCatalog => {
            let store = prepared_store(Source::Export(config::index_export_file())).await?;
            let library = store.rebuild_catalog().await?;
            println!("catalogued {} items", library.items.len());
            for unreadable in &library.unreadable {
                eprintln!("{}: {}", unreadable.key(), unreadable.message);
            }
            Ok(if library.unreadable.is_empty() {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            })
        }
        Command::Forget { key, file } => {
            let file = export_file(file);
            let store = prepared_store(Source::Export(file.clone())).await?;
            forget_missing(&store, &file, &key).await?;
            println!("forgot {key}");
            export(store, file).await
        }
    }
}
