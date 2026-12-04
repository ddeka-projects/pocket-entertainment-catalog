CREATE TABLE metadata (revision INTEGER NOT NULL);
INSERT INTO metadata VALUES (0);
CREATE TABLE categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE
);
CREATE TRIGGER protect_default_delete BEFORE DELETE ON categories
WHEN OLD.id = 'uncategorized' BEGIN SELECT RAISE(ABORT, 'Uncategorized is reserved.'); END;
CREATE TRIGGER protect_default_update BEFORE UPDATE ON categories
WHEN OLD.id = 'uncategorized' BEGIN SELECT RAISE(ABORT, 'Uncategorized is reserved.'); END;
CREATE TABLE works (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    work_title TEXT NOT NULL CHECK(length(trim(work_title)) BETWEEN 1 AND 300),
    unit_title TEXT CHECK(unit_title IS NULL OR length(trim(unit_title)) BETWEEN 1 AND 200),
    kind TEXT NOT NULL CHECK(kind IN ('project','task')),
    category_id TEXT NOT NULL REFERENCES categories(id),
    status TEXT NOT NULL CHECK(status IN ('investigate','planned','ongoing','paused','completed','discontinued')),
    priority TEXT,
    release_year INTEGER CHECK(release_year IS NULL OR (typeof(release_year)='integer' AND release_year BETWEEN 1000 AND 9999)),
    notes TEXT CHECK(notes IS NULL OR length(notes) <= 20000),
    investigated_on TEXT, planned_on TEXT, started_on TEXT, ended_on TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL CHECK(updated_at >= created_at),
    deleted_at TEXT CHECK(deleted_at IS NULL OR (deleted_at >= created_at AND deleted_at <= updated_at)),
    legacy_history INTEGER NOT NULL DEFAULT 0 CHECK(legacy_history IN (0,1)),
    CHECK((status = 'investigate' AND priority IS NULL) OR
          (status <> 'investigate' AND priority IS NOT NULL AND priority IN ('high','low'))),
    CHECK((legacy_history = 1 AND investigated_on IS NULL AND planned_on IS NULL AND started_on IS NULL AND ended_on IS NULL) OR
          (investigated_on IS NOT NULL AND
           (status = 'investigate' OR planned_on IS NOT NULL) AND
           (status IN ('investigate','planned') OR started_on IS NOT NULL) AND
           (status NOT IN ('completed','discontinued') OR ended_on IS NOT NULL))),
    CHECK(status <> 'investigate' OR (planned_on IS NULL AND started_on IS NULL AND ended_on IS NULL)),
    CHECK(status <> 'planned' OR (started_on IS NULL AND ended_on IS NULL)),
    CHECK(status IN ('completed','discontinued') OR ended_on IS NULL),
    CHECK(investigated_on IS NULL OR planned_on IS NULL OR investigated_on <= planned_on),
    CHECK(planned_on IS NULL OR started_on IS NULL OR planned_on <= started_on),
    CHECK(started_on IS NULL OR ended_on IS NULL OR started_on <= ended_on)
);
CREATE INDEX works_status ON works(deleted_at, status);
CREATE INDEX works_category ON works(category_id);
CREATE INDEX works_kind ON works(kind);
CREATE INDEX works_priority ON works(priority);
CREATE INDEX works_updated ON works(updated_at);
PRAGMA user_version = 1;
