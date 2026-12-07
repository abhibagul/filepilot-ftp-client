pub mod connection_profiles;

use sqlx::sqlite::{SqlitePool, SqlitePoolOptions};
use std::path::Path;
use tracing::info;

/// Initialize the SQLite database, creating it if needed and running migrations.
pub async fn init_db(db_path: &Path) -> Result<SqlitePool, crate::error::FilePilotError> {
    // Ensure parent directory exists
    if let Some(parent) = db_path.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }

    let db_url = format!("sqlite:{}?mode=rwc", db_path.display());
    info!("Opening database at {}", db_url);

    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect(&db_url)
        .await
        .map_err(|e| crate::error::FilePilotError::Database(e.to_string()))?;

    // Run migrations
    run_migrations(&pool).await?;

    Ok(pool)
}

async fn run_migrations(pool: &SqlitePool) -> Result<(), crate::error::FilePilotError> {
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS connection_profiles (
            id          TEXT PRIMARY KEY,
            name        TEXT NOT NULL,
            protocol    TEXT NOT NULL,
            host        TEXT NOT NULL,
            port        INTEGER,
            username    TEXT,
            credential_id TEXT,
            options     TEXT NOT NULL DEFAULT '{}',
            folder      TEXT,
            tags        TEXT NOT NULL DEFAULT '[]',
            created_at  TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS transfer_history (
            id              TEXT PRIMARY KEY,
            profile_id      TEXT,
            direction       TEXT NOT NULL,
            local_path      TEXT NOT NULL,
            remote_path     TEXT NOT NULL,
            size_bytes      INTEGER,
            status          TEXT NOT NULL,
            started_at      TEXT NOT NULL,
            completed_at    TEXT,
            error_message   TEXT,
            FOREIGN KEY (profile_id) REFERENCES connection_profiles(id)
        );

        CREATE TABLE IF NOT EXISTS sync_jobs (
            id              TEXT PRIMARY KEY,
            name            TEXT NOT NULL,
            source_profile  TEXT,
            source_path     TEXT NOT NULL,
            dest_profile    TEXT,
            dest_path       TEXT NOT NULL,
            direction       TEXT NOT NULL DEFAULT 'one_way',
            schedule        TEXT,
            enabled         INTEGER NOT NULL DEFAULT 1,
            last_run        TEXT,
            created_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS app_settings (
            key             TEXT PRIMARY KEY,
            value           TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sync_file_states (
            job_id          TEXT NOT NULL,
            file_path       TEXT NOT NULL,
            last_sync_size  INTEGER NOT NULL,
            last_sync_mtime TEXT NOT NULL,
            PRIMARY KEY (job_id, file_path)
        );

        -- Last synced state of files in manual Folder Sync, per side (a
        -- server that cannot set file times gives the uploaded copy its own
        -- time, so one shared time would make one side look changed).
        CREATE TABLE IF NOT EXISTS manual_sync_states (
            job_id          TEXT NOT NULL,
            file_path       TEXT NOT NULL,
            local_size      INTEGER NOT NULL,
            local_mtime     TEXT,
            remote_size     INTEGER NOT NULL,
            remote_mtime    TEXT,
            PRIMARY KEY (job_id, file_path)
        );

        CREATE TABLE IF NOT EXISTS sync_conflicts (
            id              TEXT PRIMARY KEY,
            job_id          TEXT NOT NULL,
            file_path       TEXT NOT NULL,
            local_path      TEXT NOT NULL,
            remote_path     TEXT NOT NULL,
            local_size      INTEGER,
            local_mtime     TEXT,
            remote_size     INTEGER,
            remote_mtime    TEXT,
            resolved        INTEGER NOT NULL DEFAULT 0,
            created_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );
        "#,
    )
    .execute(pool)
    .await
    .map_err(|e| crate::error::FilePilotError::Database(format!("Migration: {}", e)))?;

    // Columns added after the first release. SQLite has no "ADD COLUMN IF
    // NOT EXISTS", so an error saying the column exists is expected.
    for sql in [
        // The destination copy's own time after a scheduled sync (a server
        // that cannot set file times gives it the upload time).
        "ALTER TABLE sync_file_states ADD COLUMN dest_mtime TEXT",
        "ALTER TABLE sync_file_states ADD COLUMN dest_size INTEGER",
        // Outcome of a scheduled job's last run.
        "ALTER TABLE sync_jobs ADD COLUMN last_status TEXT",
        "ALTER TABLE sync_jobs ADD COLUMN last_message TEXT",
        "ALTER TABLE sync_jobs ADD COLUMN last_duration_ms INTEGER",
        // Job options as JSON (filters, deletions, ...).
        "ALTER TABLE sync_jobs ADD COLUMN options TEXT NOT NULL DEFAULT '{}'",
    ] {
        if let Err(e) = sqlx::query(sql).execute(pool).await {
            if !e.to_string().contains("duplicate column") {
                return Err(crate::error::FilePilotError::Database(format!("Migration ({}): {}", sql, e)));
            }
        }
    }

    info!("Database migrations complete");
    Ok(())
}
