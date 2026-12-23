use std::fs::File;
use std::io::Read;
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use rusqlite::{Connection, Transaction, TransactionBehavior};
use tokio::sync::Notify;

use crate::error::{AppError, AppResult};
use crate::legacy;
use crate::publication;
use crate::python::Python;

pub const SCHEMA_VERSION: u32 = 1;
const SCHEMA: &str = include_str!("schema.sql");
const HEADER_MAGIC: &[u8; 16] = b"SQLite format 3\0";
const HEADER_USER_VERSION: u64 = 60;

pub fn records_file(root: &Path) -> PathBuf {
    root.join("bucket.sqlite")
}

pub struct Publishing<'a> {
    _turn: tokio::sync::MutexGuard<'a, ()>,
    _directory: File,
}

pub struct Database {
    root: PathBuf,
    source: legacy::Source,
    python: Python,
    connection: Mutex<Option<Connection>>,
    turn: tokio::sync::Mutex<()>,
    exported: AtomicBool,
    changed: Arc<Notify>,
}

impl Database {
    pub fn new(
        root: PathBuf,
        source: legacy::Source,
        python: Python,
        changed: Arc<Notify>,
    ) -> Self {
        Self {
            root,
            source,
            python,
            connection: Mutex::new(None),
            turn: tokio::sync::Mutex::new(()),
            exported: AtomicBool::new(false),
            changed,
        }
    }

    pub fn created_from_export(&self) -> AppResult<bool> {
        self.open()?;
        Ok(self.exported.load(Ordering::Relaxed))
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn open(&self) -> AppResult<()> {
        self.read(|_| Ok(()))
    }

    fn connected<T>(&self, work: impl FnOnce(&mut Connection) -> AppResult<T>) -> AppResult<T> {
        tokio::task::block_in_place(|| {
            let mut slot: MutexGuard<'_, Option<Connection>> = self
                .connection
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let connection = match slot.take() {
                Some(connection) => connection,
                None => {
                    let (connection, exported) = connect(&self.root, &self.source, &self.python)?;
                    self.exported.store(exported, Ordering::Relaxed);
                    connection
                }
            };
            work(slot.insert(connection))
        })
    }

    pub fn read<T>(&self, work: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        self.connected(|connection| work(&*connection.transaction()?))
    }

    pub fn derive<T>(&self, change: impl FnOnce(&Transaction<'_>) -> AppResult<T>) -> AppResult<T> {
        self.connected(|connection| {
            let transaction =
                connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let result = change(&transaction)?;
            transaction.commit()?;
            Ok(result)
        })
    }

    pub fn transact<T>(
        &self,
        change: impl FnOnce(&Transaction<'_>) -> AppResult<T>,
    ) -> AppResult<T> {
        self.derive(|transaction| {
            let result = change(transaction)?;
            #[cfg(feature = "arxiv-fixtures")]
            crate::store::test_gate("PDF_BUCKET_TEST_RECORDS_CHANGED")?;
            Ok(result)
        })
    }

    pub fn write<T>(&self, change: impl FnOnce(&Transaction<'_>) -> AppResult<T>) -> AppResult<T> {
        let result = self.transact(change)?;
        self.changed.notify_one();
        Ok(result)
    }

    pub async fn publishing(&self) -> AppResult<Publishing<'_>> {
        let turn = self.turn.lock().await;
        self.open()?;
        let root = self.root.clone();
        let directory = tokio::task::spawn_blocking(move || locked_directory(&root))
            .await
            .map_err(AppError::internal)??;
        let publishing = Publishing {
            _turn: turn,
            _directory: directory,
        };
        publication::recover(self, &publishing)?;
        Ok(publishing)
    }
}

fn locked_directory(root: &Path) -> AppResult<File> {
    let directory = File::open(root)?;
    directory.lock()?;
    Ok(directory)
}

fn stored_version(file: &Path) -> AppResult<u32> {
    let Some(file) = opened(file)? else {
        return Ok(0);
    };
    let mut magic = Vec::new();
    (&file)
        .take(HEADER_MAGIC.len() as u64)
        .read_to_end(&mut magic)?;
    if magic != HEADER_MAGIC {
        return Ok(0);
    }
    let mut version = [0; 4];
    file.read_exact_at(&mut version, HEADER_USER_VERSION)?;
    Ok(u32::from_be_bytes(version))
}

fn opened(file: &Path) -> AppResult<Option<File>> {
    match File::open(file) {
        Ok(file) => Ok(Some(file)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(AppError::internal(format!("{}: {error}", file.display()))),
    }
}

fn connect(root: &Path, source: &legacy::Source, python: &Python) -> AppResult<(Connection, bool)> {
    let file = records_file(root);
    refuse_later(&file)?;
    if stored_version(&file)? == SCHEMA_VERSION && !legacy::present(root)? {
        let connection = connection(&file)?;
        if version(&connection)? == SCHEMA_VERSION
            && legacy::imported_directories(root, &connection)?.is_empty()
        {
            return Ok((logged(connection)?, false));
        }
    }
    let _directory = locked_directory(root)?;
    refuse_later(&file)?;
    if stored_version(&file)? == SCHEMA_VERSION {
        let connection = connection(&file)?;
        if version(&connection)? == SCHEMA_VERSION {
            legacy::retire(root, &connection)?;
            return Ok((logged(connection)?, false));
        }
    }
    let records = legacy::read(root, source, python)?;
    let exported = records.filing_from_export();
    let mut connection = connection(&file)?;
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    transaction.execute_batch(SCHEMA)?;
    legacy::import(&transaction, root, records)?;
    transaction.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    #[cfg(feature = "arxiv-fixtures")]
    crate::store::test_gate("PDF_BUCKET_TEST_IMPORT_READY")?;
    transaction.commit()?;
    #[cfg(feature = "arxiv-fixtures")]
    crate::store::test_gate("PDF_BUCKET_TEST_IMPORT_COMMITTED")?;
    legacy::retire(root, &connection)?;
    Ok((logged(connection)?, exported))
}

fn refuse_later(file: &Path) -> AppResult<()> {
    let version = stored_version(file)?;
    if version > SCHEMA_VERSION {
        return Err(AppError::internal(format!(
            "{}: schema version {version} is later than version {SCHEMA_VERSION} of this program",
            file.display()
        )));
    }
    Ok(())
}

fn connection(file: &Path) -> AppResult<Connection> {
    let connection = Connection::open(file)?;
    connection.pragma_update(None, "synchronous", "FULL")?;
    connection.pragma_update(None, "foreign_keys", true)?;
    Ok(connection)
}

fn logged(connection: Connection) -> AppResult<Connection> {
    connection.pragma_update(None, "journal_mode", "WAL")?;
    Ok(connection)
}

fn version(connection: &Connection) -> AppResult<u32> {
    Ok(connection.query_row("PRAGMA user_version", [], |row| row.get(0))?)
}
