use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use std::path::Path;

use axum::http::StatusCode;
use rusqlite::{params, Connection, Row, Transaction};
use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::config::ACTIVITY_KEPT;
use crate::contract::{
    from_json, Activity, ApiErrorErrorKind, Collection, CollectionUpdateRequest, Contract,
    ItemFiling, ItemNote, Mirror, NonEmpty, Organization, Preferences, Reading, Rule,
    RuleCollectionOperator, SavedSearch, SavedSearchMatch, SourceCheck, SourceLineage, Theme,
    Timestamp, Trimmed, ZoteroRecord,
};
use crate::error::{AppError, AppResult};

pub fn no_collection(id: &str) -> AppError {
    AppError::api(
        StatusCode::NOT_FOUND,
        ApiErrorErrorKind::UnknownCollection,
        format!("no collection has id {id}"),
    )
}

pub fn no_saved_search(id: &str) -> AppError {
    AppError::api(
        StatusCode::NOT_FOUND,
        ApiErrorErrorKind::UnknownSavedSearch,
        format!("no saved search has id {id}"),
    )
}

fn unknown_note(item: &str, note_id: &str) -> AppError {
    AppError::api(
        StatusCode::NOT_FOUND,
        ApiErrorErrorKind::UnknownNote,
        format!("item {item} has no note {note_id}"),
    )
}

pub fn empty_organization() -> Organization {
    Organization {
        version: 2.try_into().expect("2 is the filing document's version"),
        collections: Vec::new(),
        saved_searches: Vec::new(),
        items: BTreeMap::new(),
        activity: Vec::new(),
        preferences: Preferences {
            outline_on_open: false,
            theme: Theme::System,
            reader_night_mode: false,
        },
    }
}

pub fn holds_filing(org: &Organization) -> bool {
    !(org.collections.is_empty()
        && org.saved_searches.is_empty()
        && org.items.is_empty()
        && org.activity.is_empty())
}

pub fn unfiled(captured_at: &Timestamp) -> ItemFiling {
    ItemFiling {
        tags: Vec::new(),
        collections: Vec::new(),
        notes: Vec::new(),
        reading: Reading::Unread,
        source_check: SourceCheck::Unchecked,
        mirrors: Vec::new(),
        source_lineage: None,
        modified_at: captured_at.clone(),
        zotero: None,
    }
}

pub fn has_own_filing(filing: &ItemFiling) -> bool {
    let mut empty = unfiled(&filing.modified_at);
    empty.source_lineage = filing.source_lineage.clone();
    *filing != empty
}

pub fn non_empty(text: &str) -> NonEmpty {
    text.try_into()
        .expect("callers pass keys, ids and trimmed values, which are never empty")
}

pub fn column<T: DeserializeOwned>(text: &str) -> AppResult<T> {
    Ok(serde_json::from_str(text)?)
}

pub fn text_column(value: &impl Serialize) -> AppResult<String> {
    Ok(serde_json::to_string(value)?)
}

fn invalid_column(error: impl std::fmt::Display) -> AppError {
    AppError::internal(error)
}

fn rows<T>(
    connection: &Connection,
    statement: &str,
    parameters: impl rusqlite::Params,
    read: impl Fn(&Row<'_>) -> AppResult<T>,
) -> AppResult<Vec<T>> {
    let mut statement = connection.prepare_cached(statement)?;
    let mut found = statement.query(parameters)?;
    let mut values = Vec::new();
    while let Some(row) = found.next()? {
        values.push(read(row)?);
    }
    Ok(values)
}

fn text(row: &Row<'_>, index: usize) -> AppResult<String> {
    Ok(row.get(index)?)
}

fn named(row: &Row<'_>, index: usize) -> AppResult<NonEmpty> {
    NonEmpty::try_from(text(row, index)?).map_err(invalid_column)
}

fn trimmed(row: &Row<'_>, index: usize) -> AppResult<Trimmed> {
    Trimmed::try_from(text(row, index)?).map_err(invalid_column)
}

fn timestamp(row: &Row<'_>, index: usize) -> AppResult<Timestamp> {
    Timestamp::try_from(text(row, index)?).map_err(invalid_column)
}

fn json<T: DeserializeOwned>(row: &Row<'_>, index: usize) -> AppResult<T> {
    column(&text(row, index)?)
}

pub fn preferences(connection: &Connection) -> AppResult<Preferences> {
    let value: String =
        connection.query_row("SELECT value FROM preferences", [], |row| row.get(0))?;
    column(&value)
}

pub fn set_preferences(transaction: &Transaction<'_>, preferences: &Preferences) -> AppResult<()> {
    transaction.execute(
        "INSERT INTO preferences (single, value) VALUES (1, ?1)
         ON CONFLICT (single) DO UPDATE SET value = excluded.value",
        [text_column(preferences)?],
    )?;
    Ok(())
}

pub fn collections(connection: &Connection) -> AppResult<Vec<Collection>> {
    rows(
        connection,
        "SELECT id, name, parent, description, pinned, keep_offline
         FROM collections ORDER BY position",
        [],
        |row| {
            Ok(Collection {
                id: named(row, 0)?,
                name: trimmed(row, 1)?,
                parent_id: row
                    .get::<_, Option<String>>(2)?
                    .map(NonEmpty::try_from)
                    .transpose()
                    .map_err(invalid_column)?,
                description: text(row, 3)?,
                pinned: row.get(4)?,
                keep_offline: row.get(5)?,
            })
        },
    )
}

pub fn saved_searches(connection: &Connection) -> AppResult<Vec<SavedSearch>> {
    rows(
        connection,
        "SELECT id, name, match, rules FROM saved_searches ORDER BY position",
        [],
        |row| {
            Ok(SavedSearch {
                id: named(row, 0)?,
                name: trimmed(row, 1)?,
                match_: json(row, 2)?,
                rules: json(row, 3)?,
            })
        },
    )
}

fn activity(connection: &Connection) -> AppResult<Vec<Activity>> {
    rows(
        connection,
        "SELECT entry FROM activity ORDER BY sequence",
        [],
        |row| json(row, 0),
    )
}

fn filings(
    connection: &Connection,
    item: Option<&str>,
) -> AppResult<BTreeMap<NonEmpty, ItemFiling>> {
    let scope = match item {
        Some(_) => "item = ?1",
        None => "?1 IS NULL",
    };
    let mut filed: BTreeMap<NonEmpty, ItemFiling> = rows(
        connection,
        &format!(
            "SELECT item, modified_at, reading, source_check, source_lineage, record
             FROM (SELECT * FROM filings WHERE {scope}) LEFT JOIN zotero_records USING (item)"
        ),
        [item],
        |row| {
            Ok((
                named(row, 0)?,
                ItemFiling {
                    tags: Vec::new(),
                    collections: Vec::new(),
                    notes: Vec::new(),
                    mirrors: Vec::new(),
                    modified_at: timestamp(row, 1)?,
                    reading: json(row, 2)?,
                    source_check: json(row, 3)?,
                    source_lineage: row
                        .get::<_, Option<String>>(4)?
                        .map(|lineage| column(&lineage))
                        .transpose()?,
                    zotero: row
                        .get::<_, Option<String>>(5)?
                        .map(|record| column(&record))
                        .transpose()?,
                },
            ))
        },
    )?
    .into_iter()
    .collect();
    let member = |row: &Row<'_>| Ok((named(row, 0)?, named(row, 1)?));
    for (item, tag) in rows(
        connection,
        &format!("SELECT item, value FROM filing_tags WHERE {scope} ORDER BY item, position"),
        [item],
        member,
    )? {
        filed_row(&mut filed, &item).tags.push(tag);
    }
    for (item, id) in rows(
        connection,
        &format!(
            "SELECT item, value FROM filing_collections WHERE {scope} ORDER BY item, position"
        ),
        [item],
        member,
    )? {
        filed_row(&mut filed, &item).collections.push(id);
    }
    for (item, note) in rows(
        connection,
        &format!(
            "SELECT item, id, note, date_added, date_modified
             FROM notes WHERE {scope} ORDER BY item, position"
        ),
        [item],
        |row| {
            Ok((
                named(row, 0)?,
                ItemNote {
                    id: named(row, 1)?,
                    note: trimmed(row, 2)?,
                    date_added: timestamp(row, 3)?,
                    date_modified: timestamp(row, 4)?,
                },
            ))
        },
    )? {
        filed_row(&mut filed, &item).notes.push(note);
    }
    for (item, mirror) in rows(
        connection,
        &format!(
            "SELECT item, url, source_check FROM mirrors WHERE {scope} ORDER BY item, position"
        ),
        [item],
        |row| {
            Ok((
                named(row, 0)?,
                Mirror {
                    url: text(row, 1)?,
                    check: json(row, 2)?,
                },
            ))
        },
    )? {
        filed_row(&mut filed, &item).mirrors.push(mirror);
    }
    Ok(filed)
}

fn filed_row<'a>(
    filed: &'a mut BTreeMap<NonEmpty, ItemFiling>,
    item: &NonEmpty,
) -> &'a mut ItemFiling {
    filed
        .get_mut(item)
        .expect("a filing's rows reference its filing row")
}

pub fn organization(connection: &Connection) -> AppResult<Organization> {
    Ok(Organization {
        collections: collections(connection)?,
        saved_searches: saved_searches(connection)?,
        items: filings(connection, None)?,
        activity: activity(connection)?,
        preferences: preferences(connection)?,
        ..empty_organization()
    })
}

pub fn stored_filing(connection: &Connection, item: &str) -> AppResult<Option<ItemFiling>> {
    Ok(filings(connection, Some(item))?.into_values().next())
}

pub fn removed_keys(connection: &Connection) -> AppResult<BTreeSet<String>> {
    Ok(
        rows(connection, "SELECT item FROM removed_keys", [], |row| {
            text(row, 0)
        })?
        .into_iter()
        .collect(),
    )
}

pub fn insert_organization(
    transaction: &Transaction<'_>,
    organization: &Organization,
) -> AppResult<()> {
    set_preferences(transaction, &organization.preferences)?;
    for collection in &organization.collections {
        add_collection(transaction, collection)?;
    }
    for search in &organization.saved_searches {
        add_saved_search(transaction, search)?;
    }
    for entry in &organization.activity {
        insert_activity(transaction, entry)?;
    }
    for (item, filing) in &organization.items {
        insert_filing(transaction, item, filing)?;
    }
    Ok(())
}

fn insert_filing(transaction: &Transaction<'_>, item: &str, filing: &ItemFiling) -> AppResult<()> {
    transaction.execute(
        "INSERT INTO filings (item, modified_at, reading, source_check, source_lineage)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            item,
            filing.modified_at.as_str(),
            text_column(&filing.reading)?,
            text_column(&filing.source_check)?,
            filing
                .source_lineage
                .as_ref()
                .map(text_column)
                .transpose()?,
        ],
    )?;
    for tag in &filing.tags {
        append(transaction, Membership::Tag, item, tag)?;
    }
    for id in &filing.collections {
        append(transaction, Membership::Collection, item, id)?;
    }
    for note in &filing.notes {
        insert_note(transaction, item, note)?;
    }
    for mirror in &filing.mirrors {
        insert_mirror(transaction, item, mirror)?;
    }
    if let Some(record) = &filing.zotero {
        insert_zotero_record(transaction, item, record)?;
    }
    Ok(())
}

#[derive(Clone, Copy)]
pub enum Membership {
    Tag,
    Collection,
}

impl Membership {
    fn table(self) -> &'static str {
        match self {
            Self::Tag => "filing_tags",
            Self::Collection => "filing_collections",
        }
    }
}

fn append(
    transaction: &Transaction<'_>,
    membership: Membership,
    item: &str,
    value: &str,
) -> AppResult<()> {
    let table = membership.table();
    transaction
        .prepare_cached(&format!(
            "INSERT INTO {table} (item, value, position) SELECT ?1, ?2,
             COALESCE(MAX(position) + 1, 0) FROM {table} WHERE item = ?1"
        ))?
        .execute([item, value])?;
    Ok(())
}

fn change_members(
    transaction: &Transaction<'_>,
    membership: Membership,
    item: &str,
    add: &[NonEmpty],
    remove: &[NonEmpty],
) -> AppResult<()> {
    let table = membership.table();
    for value in remove {
        transaction
            .prepare_cached(&format!(
                "DELETE FROM {table} WHERE item = ?1 AND value = ?2"
            ))?
            .execute([item, value.as_str()])?;
    }
    for value in add {
        if !holds_member(transaction, membership, item, value)? {
            append(transaction, membership, item, value)?;
        }
    }
    Ok(())
}

fn ensure(transaction: &Transaction<'_>, item: &str, captured_at: &Timestamp) -> AppResult<()> {
    let new = unfiled(captured_at);
    transaction
        .prepare_cached(
            "INSERT INTO filings (item, modified_at, reading, source_check)
             VALUES (?1, ?2, ?3, ?4) ON CONFLICT (item) DO NOTHING",
        )?
        .execute(params![
            item,
            new.modified_at.as_str(),
            text_column(&new.reading)?,
            text_column(&new.source_check)?,
        ])?;
    Ok(())
}

fn touch(transaction: &Transaction<'_>, item: &str, now: &Timestamp) -> AppResult<()> {
    ensure(transaction, item, now)?;
    transaction
        .prepare_cached("UPDATE filings SET modified_at = ?2 WHERE item = ?1")?
        .execute([item, now.as_str()])?;
    Ok(())
}

pub fn remove_preferred_lineage(
    transaction: &Transaction<'_>,
    preferred_key: &str,
) -> AppResult<()> {
    transaction.execute(
        "UPDATE filings SET source_lineage = NULL
         WHERE source_lineage ->> '$.preferredKey' = ?1",
        [preferred_key],
    )?;
    Ok(())
}

pub fn set_source_lineage(
    transaction: &Transaction<'_>,
    item: &str,
    lineage: &SourceLineage,
    now: &Timestamp,
) -> AppResult<()> {
    touch(transaction, item, now)?;
    transaction.execute(
        "UPDATE filings SET source_lineage = ?2 WHERE item = ?1",
        params![item, text_column(lineage)?],
    )?;
    Ok(())
}

pub fn filing<'a>(org: &'a Organization, item: &str) -> Option<&'a ItemFiling> {
    org.items.get(&non_empty(item))
}

pub fn filing_of(org: &Organization, item: &str, captured_at: &Timestamp) -> ItemFiling {
    match filing(org, item) {
        Some(filing) => filing.clone(),
        None => unfiled(captured_at),
    }
}

pub fn tags_of(values: &[Trimmed]) -> Vec<NonEmpty> {
    values.iter().map(|tag| non_empty(tag)).collect()
}

pub struct FilingDelta<'a> {
    pub add_tags: &'a [NonEmpty],
    pub remove_tags: &'a [NonEmpty],
    pub add_collections: &'a [NonEmpty],
    pub remove_collections: &'a [NonEmpty],
}

pub fn file_many(
    transaction: &Transaction<'_>,
    items: &[NonEmpty],
    change: &FilingDelta<'_>,
    now: &Timestamp,
) -> AppResult<()> {
    for item in items {
        touch(transaction, item, now)?;
        change_members(
            transaction,
            Membership::Tag,
            item,
            change.add_tags,
            change.remove_tags,
        )?;
        change_members(
            transaction,
            Membership::Collection,
            item,
            change.add_collections,
            change.remove_collections,
        )?;
    }
    Ok(())
}

fn insert_note(transaction: &Transaction<'_>, item: &str, note: &ItemNote) -> AppResult<()> {
    transaction.execute(
        "INSERT INTO notes (item, position, id, note, date_added, date_modified)
         SELECT ?1, COALESCE(MAX(position) + 1, 0), ?2, ?3, ?4, ?5 FROM notes WHERE item = ?1",
        params![
            item,
            note.id.as_str(),
            note.note.as_str(),
            note.date_added.as_str(),
            note.date_modified.as_str(),
        ],
    )?;
    Ok(())
}

pub fn add_note(transaction: &Transaction<'_>, item: &str, note: &ItemNote) -> AppResult<()> {
    touch(transaction, item, &note.date_added)?;
    insert_note(transaction, item, note)
}

pub fn delete_note(
    transaction: &Transaction<'_>,
    item: &str,
    note_id: &str,
    now: &Timestamp,
) -> AppResult<()> {
    let deleted = transaction.execute(
        "DELETE FROM notes WHERE item = ?1 AND id = ?2",
        [item, note_id],
    )?;
    if deleted == 0 {
        return Err(unknown_note(item, note_id));
    }
    touch(transaction, item, now)
}

fn insert_zotero_record(
    transaction: &Transaction<'_>,
    item: &str,
    record: &ZoteroRecord,
) -> AppResult<()> {
    transaction.execute(
        "INSERT INTO zotero_records (item, record) VALUES (?1, ?2)
         ON CONFLICT (item) DO UPDATE SET record = excluded.record",
        params![item, text_column(record)?],
    )?;
    Ok(())
}

pub fn set_zotero_record(
    transaction: &Transaction<'_>,
    item: &str,
    record: &ZoteroRecord,
    now: &Timestamp,
) -> AppResult<()> {
    touch(transaction, item, now)?;
    insert_zotero_record(transaction, item, record)
}

pub fn set_reading(
    transaction: &Transaction<'_>,
    item: &str,
    captured_at: &Timestamp,
    reading: &Reading,
) -> AppResult<()> {
    ensure(transaction, item, captured_at)?;
    transaction.execute(
        "UPDATE filings SET reading = ?2 WHERE item = ?1",
        params![item, text_column(reading)?],
    )?;
    Ok(())
}

fn insert_mirror(transaction: &Transaction<'_>, item: &str, mirror: &Mirror) -> AppResult<()> {
    transaction.execute(
        "INSERT INTO mirrors (item, url, position, source_check)
         SELECT ?1, ?2, COALESCE(MAX(position) + 1, 0), ?3 FROM mirrors WHERE item = ?1",
        params![item, mirror.url, text_column(&mirror.check)?],
    )?;
    Ok(())
}

pub fn add_mirror(
    transaction: &Transaction<'_>,
    item: &str,
    url: &str,
    now: &Timestamp,
) -> AppResult<()> {
    touch(transaction, item, now)?;
    let known: bool = transaction.query_row(
        "SELECT EXISTS (SELECT 1 FROM mirrors WHERE item = ?1 AND url = ?2)",
        [item, url],
        |row| row.get(0),
    )?;
    if known {
        return Ok(());
    }
    insert_mirror(
        transaction,
        item,
        &Mirror {
            url: url.to_string(),
            check: SourceCheck::Unchecked,
        },
    )
}

pub fn remove_mirror(
    transaction: &Transaction<'_>,
    item: &str,
    url: &str,
    now: &Timestamp,
) -> AppResult<()> {
    touch(transaction, item, now)?;
    transaction.execute(
        "DELETE FROM mirrors WHERE item = ?1 AND url = ?2",
        [item, url],
    )?;
    Ok(())
}

pub fn record_source_checks(
    transaction: &Transaction<'_>,
    item: &str,
    captured_at: &Timestamp,
    source_check: &SourceCheck,
    mirror_checks: &BTreeMap<String, SourceCheck>,
) -> AppResult<()> {
    ensure(transaction, item, captured_at)?;
    transaction.execute(
        "UPDATE filings SET source_check = ?2 WHERE item = ?1",
        params![item, text_column(source_check)?],
    )?;
    for (url, check) in mirror_checks {
        transaction.execute(
            "UPDATE mirrors SET source_check = ?3 WHERE item = ?1 AND url = ?2",
            params![item, url, text_column(check)?],
        )?;
    }
    Ok(())
}

pub fn remove_item(transaction: &Transaction<'_>, item: &str) -> AppResult<()> {
    transaction.execute("DELETE FROM filings WHERE item = ?1", [item])?;
    Ok(())
}

pub fn record_removed(transaction: &Transaction<'_>, item: &str) -> AppResult<()> {
    remove_item(transaction, item)?;
    remove_preferred_lineage(transaction, item)?;
    add_removed(transaction, item)
}

pub fn add_removed(transaction: &Transaction<'_>, item: &str) -> AppResult<()> {
    crate::catalog::forget(transaction, item)?;
    transaction.execute(
        "INSERT INTO removed_keys (item) VALUES (?1) ON CONFLICT (item) DO NOTHING",
        [item],
    )?;
    Ok(())
}

pub fn withdraw_removed(transaction: &Transaction<'_>, item: &str) -> AppResult<()> {
    transaction.execute("DELETE FROM removed_keys WHERE item = ?1", [item])?;
    Ok(())
}

pub fn add_collection(transaction: &Transaction<'_>, collection: &Collection) -> AppResult<()> {
    transaction.execute(
        "INSERT INTO collections
             (id, position, name, parent, description, pinned, keep_offline)
         SELECT ?1, COALESCE(MAX(position) + 1, 0), ?2, ?3, ?4, ?5, ?6 FROM collections",
        params![
            collection.id.as_str(),
            collection.name.as_str(),
            collection.parent_id.as_ref().map(|id| id.as_str()),
            collection.description,
            collection.pinned,
            collection.keep_offline,
        ],
    )?;
    Ok(())
}

pub fn update_collection(
    transaction: &Transaction<'_>,
    id: &str,
    update: &CollectionUpdateRequest,
) -> AppResult<()> {
    let changed = transaction.execute(
        "UPDATE collections SET
             name = COALESCE(?2, name),
             description = COALESCE(?3, description),
             pinned = COALESCE(?4, pinned),
             keep_offline = COALESCE(?5, keep_offline)
         WHERE id = ?1",
        params![
            id,
            update.name.as_ref().map(|name| name.as_str()),
            update.description,
            update.pinned,
            update.keep_offline,
        ],
    )?;
    if changed == 0 {
        return Err(no_collection(id));
    }
    Ok(())
}

fn insert_activity(transaction: &Transaction<'_>, entry: &Activity) -> AppResult<()> {
    transaction
        .prepare_cached("INSERT INTO activity (entry) VALUES (?1)")?
        .execute([text_column(entry)?])?;
    Ok(())
}

pub fn log_activity(transaction: &Transaction<'_>, entries: &[Activity]) -> AppResult<()> {
    for entry in entries {
        insert_activity(transaction, entry)?;
    }
    transaction.execute(
        "DELETE FROM activity WHERE sequence NOT IN
             (SELECT sequence FROM activity ORDER BY sequence DESC LIMIT ?1)",
        [i64::try_from(ACTIVITY_KEPT).map_err(AppError::internal)?],
    )?;
    Ok(())
}

fn collection_subtree(connection: &Connection, id: &str) -> AppResult<BTreeSet<String>> {
    Ok(rows(
        connection,
        "WITH RECURSIVE subtree (id) AS (
             SELECT ?1 UNION
             SELECT collections.id FROM collections JOIN subtree ON parent = subtree.id
         ) SELECT id FROM subtree",
        [id],
        |row| text(row, 0),
    )?
    .into_iter()
    .collect())
}

pub fn collections_holding(
    connection: &Connection,
    items: &[NonEmpty],
) -> AppResult<BTreeMap<NonEmpty, u64>> {
    let mut held = BTreeMap::new();
    for item in items {
        for id in rows(
            connection,
            "SELECT value FROM filing_collections WHERE item = ?1",
            [item.as_str()],
            |row| named(row, 0),
        )? {
            *held.entry(id).or_insert(0) += 1;
        }
    }
    Ok(held)
}

pub fn holds_member(
    connection: &Connection,
    membership: Membership,
    item: &str,
    value: &str,
) -> AppResult<bool> {
    let table = membership.table();
    Ok(connection
        .prepare_cached(&format!(
            "SELECT EXISTS (SELECT 1 FROM {table} WHERE item = ?1 AND value = ?2)"
        ))?
        .query_row([item, value], |row| row.get(0))?)
}

pub fn collection_exists(connection: &Connection, id: &str) -> AppResult<bool> {
    Ok(connection.query_row(
        "SELECT EXISTS (SELECT 1 FROM collections WHERE id = ?1)",
        [id],
        |row| row.get(0),
    )?)
}

fn settled(rule: &Rule, gone: &BTreeSet<String>) -> Option<bool> {
    match rule {
        Rule::Collection { operator, value } if gone.contains(value.as_str()) => {
            Some(matches!(operator, RuleCollectionOperator::IsNot))
        }
        _ => None,
    }
}

fn repaired(mut search: SavedSearch, gone: &BTreeSet<String>) -> Option<SavedSearch> {
    let deciding = matches!(search.match_, SavedSearchMatch::Any);
    if search
        .rules
        .iter()
        .any(|rule| settled(rule, gone) == Some(deciding))
    {
        return None;
    }
    search.rules.retain(|rule| settled(rule, gone).is_none());
    (!search.rules.is_empty()).then_some(search)
}

pub fn delete_collection(
    transaction: &Transaction<'_>,
    id: &str,
    now: &Timestamp,
) -> AppResult<()> {
    if !collection_exists(transaction, id)? {
        return Err(no_collection(id));
    }
    let gone = collection_subtree(transaction, id)?;
    for collection in &gone {
        transaction.execute(
            "UPDATE filings SET modified_at = ?2 WHERE item IN
                 (SELECT item FROM filing_collections WHERE value = ?1)",
            [collection.as_str(), now.as_str()],
        )?;
        transaction.execute(
            "DELETE FROM filing_collections WHERE value = ?1",
            [collection],
        )?;
        transaction.execute("DELETE FROM collections WHERE id = ?1", [collection])?;
    }
    for search in saved_searches(transaction)? {
        let id = search.id.clone();
        let rules = search.rules.len();
        match repaired(search, &gone) {
            Some(repaired) if repaired.rules.len() == rules => {}
            Some(repaired) => replace_saved_search(transaction, &repaired)?,
            None => delete_saved_search(transaction, &id)?,
        }
    }
    Ok(())
}

pub fn add_saved_search(transaction: &Transaction<'_>, search: &SavedSearch) -> AppResult<()> {
    transaction.execute(
        "INSERT INTO saved_searches (id, position, name, match, rules)
         SELECT ?1, COALESCE(MAX(position) + 1, 0), ?2, ?3, ?4 FROM saved_searches",
        params![
            search.id.as_str(),
            search.name.as_str(),
            text_column(&search.match_)?,
            text_column(&search.rules)?,
        ],
    )?;
    Ok(())
}

pub fn replace_saved_search(transaction: &Transaction<'_>, search: &SavedSearch) -> AppResult<()> {
    let changed = transaction.execute(
        "UPDATE saved_searches SET name = ?2, match = ?3, rules = ?4 WHERE id = ?1",
        params![
            search.id.as_str(),
            search.name.as_str(),
            text_column(&search.match_)?,
            text_column(&search.rules)?,
        ],
    )?;
    if changed == 0 {
        return Err(no_saved_search(&search.id));
    }
    Ok(())
}

pub fn delete_saved_search(transaction: &Transaction<'_>, id: &str) -> AppResult<()> {
    if transaction.execute("DELETE FROM saved_searches WHERE id = ?1", [id])? == 0 {
        return Err(no_saved_search(id));
    }
    Ok(())
}

pub fn kept_offline(connection: &Connection, item: &str) -> AppResult<bool> {
    Ok(connection.query_row(
        "WITH RECURSIVE offline (id) AS (
             SELECT id FROM collections WHERE keep_offline UNION
             SELECT collections.id FROM collections JOIN offline ON parent = offline.id
         ) SELECT EXISTS (SELECT 1 FROM filing_collections JOIN offline ON value = offline.id
                          WHERE item = ?1)",
        [item],
        |row| row.get(0),
    )?)
}

pub async fn read_document<T: Contract>(path: &Path) -> AppResult<Option<T>> {
    if !tokio::fs::try_exists(path).await? {
        return Ok(None);
    }
    let text = tokio::fs::read(path).await?;
    from_json(&text).map(Some).map_err(|error| {
        AppError::internal(format!("{} fails its schema: {error}", path.display()))
    })
}

pub async fn write_json(path: &Path, value: &impl serde::Serialize) -> AppResult<()> {
    let mut text = serde_json::to_string_pretty(value)?;
    text.push('\n');
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || -> std::io::Result<()> {
        let directory = path
            .parent()
            .expect("a document lies in a directory")
            .to_path_buf();
        let mut file = tempfile::NamedTempFile::new_in(&directory)?;
        file.write_all(text.as_bytes())?;
        file.as_file().sync_all()?;
        file.persist(&path).map_err(|error| error.error)?;
        std::fs::File::open(&directory)?.sync_all()
    })
    .await
    .map_err(AppError::internal)??;
    Ok(())
}
