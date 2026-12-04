"""Local SQLite storage. Each request owns a connection and a short transaction."""

from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime
import logging
import math
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
from typing import Any, Callable, Iterator

from .model import DATE_FIELDS, STATUSES, new_record_id, record_etag, utc_timestamp
from .service import InvalidRequest
from .storage import CatalogBusy, CatalogConflict, CatalogNotFound, StorageError, StoredRecord
from .work_model import TASK_STATUSES, TASK_TITLE_LIMIT, UNCATEGORIZED, category_name, validate_work


SCHEMA_VERSION = 4
BASE_SCHEMA = (
    "CREATE TABLE metadata (revision INTEGER NOT NULL)",
    "INSERT INTO metadata VALUES (0)",
    """CREATE TABLE categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE
    )""",
    """CREATE TRIGGER protect_default_delete BEFORE DELETE ON categories
    WHEN OLD.id = 'uncategorized' BEGIN SELECT RAISE(ABORT, 'Uncategorized is reserved.'); END""",
    """CREATE TRIGGER protect_default_update BEFORE UPDATE ON categories
    WHEN OLD.id = 'uncategorized' BEGIN SELECT RAISE(ABORT, 'Uncategorized is reserved.'); END""",
)
PROJECTS_TABLE = """
CREATE TABLE projects (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    work_title TEXT NOT NULL CHECK(length(trim(work_title)) BETWEEN 1 AND 300),
    unit_title TEXT CHECK(unit_title IS NULL OR length(trim(unit_title)) BETWEEN 1 AND 200),
    category_id TEXT NOT NULL REFERENCES categories(id),
    status TEXT NOT NULL CHECK(status IN ('investigate','planned','ongoing','paused','completed','discontinued')),
    release_year INTEGER CHECK(release_year IS NULL OR (typeof(release_year)='integer' AND release_year BETWEEN 1000 AND 9999)),
    notes TEXT CHECK(notes IS NULL OR length(notes) <= 20000),
    investigated_on TEXT, planned_on TEXT, started_on TEXT, ended_on TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL CHECK(updated_at >= created_at),
    deleted_at TEXT CHECK(deleted_at IS NULL OR (deleted_at >= created_at AND deleted_at <= updated_at)),
    legacy_history INTEGER NOT NULL DEFAULT 0 CHECK(legacy_history IN (0,1)),
    source_ongoing INTEGER NOT NULL DEFAULT 0 CHECK(source_ongoing IN (0,1)),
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
)
"""
TASKS_TABLE = f"""
CREATE TABLE tasks (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND {TASK_TITLE_LIMIT}),
    notes TEXT CHECK(notes IS NULL OR length(notes) <= 20000),
    status TEXT NOT NULL DEFAULT 'ready' CHECK(status IN ('ready','done')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL CHECK(updated_at >= created_at),
    deleted_at TEXT CHECK(deleted_at IS NULL OR (deleted_at >= created_at AND deleted_at <= updated_at))
)
"""
EDITING_INDEXES = (
    "CREATE INDEX projects_status ON projects(deleted_at, status)",
    "CREATE INDEX projects_category ON projects(category_id)",
    "CREATE INDEX projects_updated ON projects(updated_at)",
    "CREATE INDEX tasks_status ON tasks(deleted_at, status, created_at)",
)
PROJECT_COLUMNS = (
    "id",
    "work_title",
    "unit_title",
    "source_ongoing",
    "category_id",
    "status",
    "release_year",
    "notes",
    *DATE_FIELDS,
    "created_at",
    "updated_at",
    "deleted_at",
    "legacy_history",
)
TASK_COLUMNS = ("id", "title", "notes", "status", "created_at", "updated_at", "deleted_at")


class WorkStore:
    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self._ready = False
        self._backup_lock = threading.Lock()
        if self.path.is_symlink():
            raise StorageError("Work database must not be a symbolic link.")
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connection(write=True) as db:
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version == 0:
                for statement in BASE_SCHEMA:
                    db.execute(statement)
                self._install_revision_triggers(db, "categories")
                db.execute(
                    "INSERT INTO categories VALUES ('uncategorized','Uncategorized','uncategorized')"
                )
            elif version not in (1, 2, 3, SCHEMA_VERSION):
                raise StorageError("Unsupported Work database version.")
            if version != SCHEMA_VERSION:
                db.execute(PROJECTS_TABLE)
                db.execute(TASKS_TABLE)
                if version:
                    self._split_works(db, version)
                for statement in EDITING_INDEXES:
                    db.execute(statement)
                for table in ("projects", "tasks"):
                    self._install_revision_triggers(db, table)
                db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        self._ready = True

    @staticmethod
    def _install_revision_triggers(db: sqlite3.Connection, table: str) -> None:
        for action in ("INSERT", "UPDATE", "DELETE"):
            db.execute(
                f"CREATE TRIGGER revision_{table}_{action} AFTER {action} ON {table} "
                "BEGIN UPDATE metadata SET revision = revision + 1; END"
            )

    @staticmethod
    def _split_works(db: sqlite3.Connection, version: int) -> None:
        sequence = db.execute("SELECT seq FROM sqlite_sequence WHERE name = 'works'").fetchone()
        columns = ("sequence", *PROJECT_COLUMNS)
        source_columns = ("0" if c == "source_ongoing" and version == 1 else c for c in columns)
        db.execute(
            f"INSERT INTO projects ({', '.join(columns)}) "
            f"SELECT {', '.join(source_columns)} FROM works WHERE kind = 'project'"
        )
        db.execute(
            """INSERT INTO tasks (id, title, notes, status, created_at, updated_at, deleted_at)
               SELECT id, work_title || COALESCE(' — ' || unit_title, ''), notes,
                      CASE WHEN status = 'completed' THEN 'done' ELSE 'ready' END,
                      created_at, updated_at,
                      CASE WHEN status = 'discontinued' THEN COALESCE(deleted_at, updated_at)
                           ELSE deleted_at END
               FROM works WHERE kind = 'task'"""
        )
        # Preserve the project insertion order and the previous sequence high-water mark.
        db.execute("DELETE FROM sqlite_sequence WHERE name = 'projects'")
        if sequence is not None:
            db.execute("INSERT INTO sqlite_sequence (name, seq) VALUES ('projects', ?)", sequence)
        db.execute("DROP TABLE works")
        db.execute("UPDATE metadata SET revision = revision + 1")

    @contextmanager
    def connection(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        db = None
        try:
            db = sqlite3.connect(self.path, timeout=5, isolation_level=None)
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys = ON")
            db.create_function("fold", 1, lambda s: (s or "").casefold(), deterministic=True)
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db
            db.commit()
            if write and self._ready:
                # A backup error must not report a committed mutation as a failed
                # save. The primary database remains authoritative.
                try:
                    self._daily_backup(db)
                except (OSError, sqlite3.Error):
                    logging.getLogger(__name__).exception("Work saved, but its daily backup failed")
        except sqlite3.IntegrityError as error:
            raise InvalidRequest("The change violates a Work data constraint.") from error
        except sqlite3.OperationalError as error:
            if "locked" in str(error).lower() or "busy" in str(error).lower():
                raise CatalogBusy("Another Work writer is active. Try again shortly.") from error
            raise StorageError("The Work database could not be accessed.") from error
        except sqlite3.DatabaseError as error:
            raise StorageError("The Work database could not be accessed safely.") from error
        finally:
            if db is not None:
                db.close()  # Rolls back an unfinished transaction on every failure.

    @staticmethod
    def revision(db: sqlite3.Connection) -> str:
        return str(db.execute("SELECT revision FROM metadata").fetchone()[0])

    @staticmethod
    def _stored(row: sqlite3.Row) -> StoredRecord:
        value = {column: row[column] for column in PROJECT_COLUMNS if column not in DATE_FIELDS}
        value["legacy_history"] = bool(value["legacy_history"])
        value["source_ongoing"] = bool(value["source_ongoing"])
        value["dates"] = {field: row[field] for field in DATE_FIELDS}
        return StoredRecord(value, record_etag(value))

    def _get(self, db: sqlite3.Connection, record_id: str) -> StoredRecord:
        row = db.execute("SELECT * FROM projects WHERE id = ?", (record_id,)).fetchone()
        if row is None:
            raise CatalogNotFound("This project does not exist.")
        return self._stored(row)

    def get(self, record_id: str) -> StoredRecord:
        with self.connection() as db:
            return self._get(db, record_id)

    @staticmethod
    def _values(record: dict[str, Any]) -> list[Any]:
        return [record["dates"][c] if c in DATE_FIELDS else record[c] for c in PROJECT_COLUMNS]

    @staticmethod
    def _require_category(db: sqlite3.Connection, category_id: str) -> None:
        if db.execute("SELECT 1 FROM categories WHERE id = ?", (category_id,)).fetchone() is None:
            raise InvalidRequest("Choose an existing category. Manage categories separately.")

    def create(self, record: dict[str, Any]) -> StoredRecord:
        record = validate_work(record)
        with self.connection(write=True) as db:
            self._require_category(db, record["category_id"])
            db.execute(
                f"INSERT INTO projects ({','.join(PROJECT_COLUMNS)}) VALUES ({','.join('?' for _ in PROJECT_COLUMNS)})",
                self._values(record),
            )
            return self._get(db, record["id"])

    def mutate(
        self,
        record_id: str,
        expected_etag: str,
        operation: Callable[[dict[str, Any]], dict[str, Any]],
    ) -> StoredRecord:
        with self.connection(write=True) as db:
            current = self._get(db, record_id)
            if current.etag != expected_etag:
                raise CatalogConflict(
                    "This project changed after it was opened. Reload before saving."
                )
            updated = validate_work(operation(deepcopy(current.value)))
            self._require_category(db, updated["category_id"])
            if updated != current.value:
                db.execute(
                    f"UPDATE projects SET {','.join(c + ' = ?' for c in PROJECT_COLUMNS)} WHERE id = ?",
                    [*self._values(updated), record_id],
                )
            return self._get(db, record_id)

    @staticmethod
    def categories(db: sqlite3.Connection) -> list[dict[str, Any]]:
        return [
            dict(row) | {"etag": record_etag({"id": row["id"], "name": row["name"]})}
            for row in db.execute(
                "SELECT c.id, c.name, COUNT(p.id) AS work_count FROM categories c "
                "LEFT JOIN projects p ON p.category_id = c.id GROUP BY c.id "
                "ORDER BY c.id <> 'uncategorized', c.name_key, c.id"
            )
        ]

    def change_category(
        self,
        name: Any = None,
        *,
        category_id: str | None = None,
        expected_etag: str | None = None,
        delete: bool = False,
    ) -> dict[str, Any]:
        normalized = None if delete else category_name(name)
        with self.connection(write=True) as db:
            if category_id is not None:
                row = db.execute(
                    "SELECT id,name FROM categories WHERE id = ?", (category_id,)
                ).fetchone()
                if row is None:
                    raise CatalogNotFound("This category does not exist.")
                if category_id == UNCATEGORIZED:
                    raise InvalidRequest("Uncategorized cannot be renamed or deleted.")
                if record_etag(dict(row)) != expected_etag:
                    raise CatalogConflict("This category changed. Reopen Categories before saving.")
            if delete:
                for row in db.execute(
                    "SELECT id,updated_at FROM projects WHERE category_id = ?", (category_id,)
                ).fetchall():
                    db.execute(
                        "UPDATE projects SET category_id = ?, updated_at = ? WHERE id = ?",
                        (UNCATEGORIZED, utc_timestamp(after=row["updated_at"]), row["id"]),
                    )
                db.execute("DELETE FROM categories WHERE id = ?", (category_id,))
            else:
                display, key = normalized
                duplicate = db.execute(
                    "SELECT id FROM categories WHERE name_key = ?", (key,)
                ).fetchone()
                if duplicate is not None and duplicate["id"] != category_id:
                    raise InvalidRequest("A category with that name already exists.")
                if category_id is None:
                    category_id = new_record_id(display, utc_timestamp())
                    db.execute("INSERT INTO categories VALUES (?,?,?)", (category_id, display, key))
                else:
                    db.execute(
                        "UPDATE categories SET name = ?, name_key = ? WHERE id = ?",
                        (display, key, category_id),
                    )
            return {"categories": self.categories(db), "catalog_revision": self.revision(db)}

    def catalog(self, query: dict[str, str]) -> dict[str, Any]:
        allowed = {
            "status",
            "category",
            "source_ongoing",
            "search",
            "sort",
            "direction",
            "page",
            "page_size",
        }
        if set(query) - allowed:
            raise InvalidRequest("Unknown Project filter.")
        status = query.get("status", "all")
        if status not in (*STATUSES, "all", "trash"):
            raise InvalidRequest("Invalid status filter.")
        clauses = []
        args: list[Any] = []
        category = query.get("category", "all")
        if category != "all":
            categories = list(dict.fromkeys(category.split(",")))
            clauses.append(f"p.category_id IN ({','.join('?' for _ in categories)})")
            args.extend(categories)
        source_ongoing = query.get("source_ongoing", "all")
        if source_ongoing not in {"all", "true", "false"}:
            raise InvalidRequest("Invalid source_ongoing filter.")
        if source_ongoing != "all":
            clauses.append("p.source_ongoing = ?")
            args.append(1 if source_ongoing == "true" else 0)
        search = query.get("search", "").strip()
        if len(search) > 1000:
            raise InvalidRequest("Search is too long.")
        if search:
            clauses.append(
                "instr(fold(p.work_title || ' ' || coalesce(p.unit_title,'') || ' ' || "
                "coalesce(p.notes,'') || ' ' || c.name || ' ' || "
                "coalesce(p.release_year,'')), ?) > 0"
            )
            args.append(search.casefold())
        sort = query.get("sort", "journey")
        sorts = {
            "journey": "p.sequence",
            "title": "fold(p.work_title)",
            "updated": "p.updated_at",
        }
        direction = query.get("direction", "desc")
        if sort not in sorts or direction not in {"asc", "desc"}:
            raise InvalidRequest("Invalid Project sort.")
        page, page_size = self._page_parameters(query)
        filtered = "FROM projects p JOIN categories c ON c.id = p.category_id WHERE "
        filtered += " AND ".join(clauses) or "1"
        with self.connection() as db:
            counts = {
                row["bucket"]: row["n"]
                for row in db.execute(
                    "SELECT CASE WHEN p.deleted_at IS NOT NULL THEN 'trash' ELSE p.status END AS bucket, "
                    f"COUNT(*) AS n {filtered} GROUP BY bucket",
                    args,
                )
            }
            counts["all"] = sum(n for bucket, n in counts.items() if bucket != "trash")
            total = counts.get(status, 0)
            pages = max(1, math.ceil(total / page_size))
            page = min(page, pages)
            if status == "trash":
                filtered += " AND p.deleted_at IS NOT NULL"
            else:
                filtered += " AND p.deleted_at IS NULL"
            if status not in {"all", "trash"}:
                filtered += " AND p.status = ?"
                args.append(status)
            order = sorts[sort] + " " + direction
            if sort == "title":
                order += ", fold(coalesce(p.unit_title,'')) " + direction
            rows = db.execute(
                f"SELECT p.* {filtered} ORDER BY "
                + order
                + ", p.sequence "
                + direction
                + " LIMIT ? OFFSET ?",
                [*args, page_size, (page - 1) * page_size],
            ).fetchall()
            return {
                "entries": [{"record": s.value, "etag": s.etag} for s in map(self._stored, rows)],
                "categories": self.categories(db),
                "counts": counts,
                "total": total,
                "page": page,
                "pages": pages,
                "page_size": page_size,
                "catalog_revision": self.revision(db),
            }

    @staticmethod
    def _page_parameters(query: dict[str, str]) -> tuple[int, int]:
        try:
            page, page_size = int(query.get("page", "1")), int(query.get("page_size", "48"))
        except ValueError as error:
            raise InvalidRequest("Invalid page.") from error
        if page < 1 or not 1 <= page_size <= 100:
            raise InvalidRequest("Invalid page or page size.")
        return page, page_size

    @staticmethod
    def _stored_task(row: sqlite3.Row) -> StoredRecord:
        value = dict(row)
        return StoredRecord(value, record_etag(value))

    def _get_task(self, db: sqlite3.Connection, task_id: str) -> StoredRecord:
        row = db.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if row is None:
            raise CatalogNotFound("This task does not exist.")
        return self._stored_task(row)

    def get_task(self, task_id: str) -> StoredRecord:
        with self.connection() as db:
            return self._get_task(db, task_id)

    def create_task(self, record: dict[str, Any]) -> StoredRecord:
        with self.connection(write=True) as db:
            columns = ", ".join(TASK_COLUMNS)
            values = ", ".join(f":{column}" for column in TASK_COLUMNS)
            db.execute(f"INSERT INTO tasks ({columns}) VALUES ({values})", record)
            return self._get_task(db, record["id"])

    def mutate_task(
        self,
        task_id: str,
        expected_etag: str,
        operation: Callable[[dict[str, Any]], dict[str, Any]],
    ) -> StoredRecord:
        with self.connection(write=True) as db:
            current = self._get_task(db, task_id)
            if current.etag != expected_etag:
                raise CatalogConflict(
                    "This task changed after it was opened. Reload before saving."
                )
            updated = operation(dict(current.value))
            if updated != current.value:
                db.execute(
                    "UPDATE tasks SET title = :title, notes = :notes, status = :status, "
                    "updated_at = :updated_at, deleted_at = :deleted_at WHERE id = :id",
                    updated,
                )
            return self._get_task(db, task_id)

    def task_catalog(self, query: dict[str, str]) -> dict[str, Any]:
        if set(query) - {"status", "search", "sort", "direction", "page", "page_size"}:
            raise InvalidRequest("Unknown Task filter.")
        status = query.get("status", "ready")
        if status not in (*TASK_STATUSES, "trash"):
            raise InvalidRequest("Invalid Task status filter.")
        clauses = (
            ["deleted_at IS NOT NULL"]
            if status == "trash"
            else ["deleted_at IS NULL", "status = ?"]
        )
        args = [] if status == "trash" else [status]
        search = query.get("search", "").strip()
        if len(search) > 1000:
            raise InvalidRequest("Search is too long.")
        if search:
            clauses.append("instr(fold(title || ' ' || coalesce(notes, '')), ?) > 0")
            args.append(search.casefold())
        sorts = {
            "created": ("created_at", "id"),
            "title": ("fold(title)", "created_at", "id"),
            "updated": ("updated_at", "created_at", "id"),
        }
        sort = query.get("sort", "created")
        direction = query.get("direction", "desc")
        if sort not in sorts or direction not in {"asc", "desc"}:
            raise InvalidRequest("Invalid Task sort.")
        page, page_size = self._page_parameters(query)
        where = " AND ".join(clauses)
        order = ", ".join(f"{column} {direction}" for column in sorts[sort])
        with self.connection() as db:
            total = db.execute(f"SELECT COUNT(*) FROM tasks WHERE {where}", args).fetchone()[0]
            pages = max(1, math.ceil(total / page_size))
            page = min(page, pages)
            rows = db.execute(
                f"SELECT * FROM tasks WHERE {where} ORDER BY {order} LIMIT ? OFFSET ?",
                [*args, page_size, (page - 1) * page_size],
            ).fetchall()
            counts = {
                row["bucket"]: row["n"]
                for row in db.execute(
                    "SELECT CASE WHEN deleted_at IS NOT NULL THEN 'trash' ELSE status END AS bucket, "
                    "COUNT(*) AS n FROM tasks GROUP BY bucket"
                )
            }
            return {
                "entries": [
                    {"record": s.value, "etag": s.etag} for s in map(self._stored_task, rows)
                ],
                "counts": counts,
                "total": total,
                "page": page,
                "pages": pages,
                "page_size": page_size,
                "catalog_revision": self.revision(db),
            }

    def state(self) -> dict[str, Any]:
        with self.connection() as db:
            return {"catalog_revision": self.revision(db)}

    def export(self) -> dict[str, Any]:
        with self.connection() as db:
            return {
                "schema_version": SCHEMA_VERSION,
                "categories": [
                    dict(row)
                    for row in db.execute("SELECT id,name FROM categories ORDER BY name_key")
                ],
                "projects": [
                    self._stored(row).value
                    for row in db.execute("SELECT * FROM projects ORDER BY sequence")
                ],
                "tasks": [
                    dict(row) for row in db.execute("SELECT * FROM tasks ORDER BY created_at, id")
                ],
            }

    def backup(self, destination: Path) -> None:
        """SQLite's backup API also produces a consistent copy while the app runs."""
        with self.connection() as source:
            target = sqlite3.connect(destination)
            try:
                source.backup(target)
            finally:
                target.close()

    def _daily_backup(self, source: sqlite3.Connection) -> None:
        with self._backup_lock:
            directory = self.path.parent / "work-backups"
            day = datetime.now().astimezone().date().isoformat()
            destination = directory / f"{self.path.stem}-{day}.sqlite3"
            if destination.exists():
                return
            directory.mkdir(parents=True, exist_ok=True)
            descriptor, filename = tempfile.mkstemp(prefix=".backup-", dir=directory)
            os.close(descriptor)
            temporary = Path(filename)
            try:
                target = sqlite3.connect(temporary)
                try:
                    source.backup(target)
                finally:
                    target.close()
                os.replace(temporary, destination)
            finally:
                temporary.unlink(missing_ok=True)
            snapshots = sorted(
                p for p in directory.glob("*.sqlite3") if p.name.startswith(self.path.stem + "-")
            )
            for old in snapshots[:-7]:
                old.unlink()
