# Project and Task data contract

Project and Task share the local SQLite file configured by `POCKET_ENTERTAINMENT_CATALOG_WORK_DATA`, defaulting to `data/editing.sqlite3`. Schema version 4 has `projects`, `tasks`, `categories`, and a shared `metadata` revision. A fresh database starts with the reserved **Uncategorized** project category. Both profiles use Python's standard library, page control, and ETags.

## Upgrading a Work database

Versions 1 through 3 upgrade in one transaction on startup. The old `works` table is split by kind. Projects retain their IDs, fields, lifecycle dates, and insertion sequence. Version 1 projects start with `source_ongoing = false`.

Tasks retain their IDs, notes, and technical timestamps. A saved unit title is appended to the task title with ` — `. Completed becomes Done. Other active statuses become Ready, and Discontinued moves to Trash as Ready. Existing Trash is preserved. Task category assignments, release years, and lifecycle dates are discarded. The categories themselves remain available in Project.

## Projects

| Field | Contract |
| --- | --- |
| `id` | Server-owned title slug and creation-time ULID. Stable across renames. |
| `work_title` | Required single-line text, up to 300 characters. |
| `unit_title` | Optional single-line text, up to 200 characters. |
| `category_id` | References a project category. The form defaults to Uncategorized. |
| `source_ongoing` | Boolean, default false. Editable independently of status, including Completed and Discontinued. |
| `status` | `investigate`, `planned`, `ongoing`, `paused`, `completed`, or `discontinued`. |
| `release_year` | Optional integer from 1000 through 9999. |
| `notes` | Optional text, up to 20,000 characters. |
| `dates` | Four nullable `YYYY-MM-DD` milestones (`investigated_on`, `planned_on`, `started_on`, `ended_on`). SQLite stores these as columns. |
| `legacy_history` | Server-owned boolean. Explicit legacy creation allows all four dates to be unknown. |
| `created_at`, `updated_at`, `deleted_at` | Server-owned UTC timestamps with milliseconds. Trash is soft deletion. |

Project Work Order uses the internal monotonic `sequence`. Projects can share the same title and unit. Ordinary transitions follow Journey's sequential graph. Pause and resume preserve Started. Backdating that affects prerequisites requires `adjust_prior_dates: true`. **Correct History** saves the status and dates together. Known milestones must be chronological and complete through the selected status.

Categories store an ID, display name, and normalized unique name key. Deleting a category atomically moves its projects, including Trash, to Uncategorized and updates their versions. Uncategorized is reserved.

## Tasks

| Field | Contract |
| --- | --- |
| `id` | Server-owned title slug and creation-time ULID. Stable across renames. |
| `title` | Required single-line text, up to 600 characters. |
| `notes` | Optional text, up to 20,000 characters. |
| `status` | `ready` by default or `done`. Either status can change directly to the other. |
| `created_at`, `updated_at`, `deleted_at` | Server-owned UTC timestamps with milliseconds. Restoring clears `deleted_at` and returns the task to its saved status. |

Task Work Order uses `created_at`, with ID as a stable tiebreaker. Last Updated uses `updated_at`, which advances when the task changes. Ready and Done use the same record timestamps as any other edit.

## HTTP

Data routes require `X-Page-Id` and `X-Controller-Token`. Edits, status changes, deletion, and restoration require the current `If-Match` ETag. Writes check the ETag inside a `BEGIN IMMEDIATE` transaction. Project, task, and category changes advance the shared revision.

| Route | Behavior |
| --- | --- |
| `GET /api/work/catalog` | Filtered project page with counts, categories, and revision. |
| `GET /api/work/entries/{id}` | Project and ETag, including Trash. |
| `POST /api/work/entries` | Create a project in Investigate with today's local date. |
| `POST /api/work/legacy` | Backend backfill for historical projects with a supplied `status` and unknown milestone dates. |
| `PATCH /api/work/entries/{id}` | Edit project details. |
| `POST /api/work/entries/{id}/transition` | Sequential project status change, date, and optional notes. |
| `PUT /api/work/entries/{id}/history` | Correct project `dates` and optionally `status`. |
| `DELETE /api/work/entries/{id}` | Move the project to Trash. |
| `POST /api/work/entries/{id}/restore` | Restore with an empty JSON object. |
| `GET /api/work/categories` | Categories with project counts and ETags. |
| `POST /api/work/categories` | Create a category from `{name}`. |
| `PATCH /api/work/categories/{id}` | Rename a category from `{name}`. |
| `DELETE /api/work/categories/{id}` | Reassign projects and remove the category. |
| `GET /api/tasks/catalog` | Filtered task page with Ready, Done, and Trash counts and revision. |
| `GET /api/tasks/{id}` | Task and ETag, including Trash. |
| `POST /api/tasks` | Create a Ready task from `title` and optional `notes`. |
| `PATCH /api/tasks/{id}` | Edit `title`, `notes`, or `status`. Reopening sets `status` to `ready`. |
| `DELETE /api/tasks/{id}` | Move the task to Trash. |
| `POST /api/tasks/{id}/restore` | Restore with an empty JSON object. |
| `GET /api/work/state` | Lightweight revision for the editing database. |
| `GET /api/work/backup` | Consistent SQLite backup of both profiles. |
| `GET /api/work/export` | JSON snapshot with `schema_version: 4`, `projects`, `tasks`, and `categories`, including Trash. |

Both catalogs accept `search`, `direction` (`asc` or `desc`), `page`, and `page_size` (1–100, with 48 in the UI). Project adds `category` (`all` or comma-separated category IDs), `source_ongoing` (`all`, `true`, or `false`), `status` (`all`, `trash`, or a project status), and `sort` (`journey`, `title`, or `updated`). Project counts apply search, category, and source filters to every status bucket before pagination. Task accepts `status` (`ready`, `done`, or `trash`) and `sort` (`created`, `title`, or `updated`). Task counts cover the full status buckets. Pagination clamps after deletions or status changes.

## Backups

SQLite writes stay local. The first successful write each local day creates a consistent SQLite snapshot at `work-backups/<database-stem>-YYYY-MM-DD.sqlite3`. The latest seven snapshots are retained per database. Download backup takes a fresh snapshot of both profiles on demand.
