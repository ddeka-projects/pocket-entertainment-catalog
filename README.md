# Pocket Entertainment Catalog

A small, self-hosted catalog for tracking entertainment as journey units: a season, a movie, a game, a manga series, or any other continuous segment that makes sense at the time.

Switch between **Journey** for watching, reading, and gaming, **Project** for editing projects, and **Task** for quick edits and clips.

Tap multiple media chips in Journey or category chips in Project to see their entries together. Tap **All media** or **All categories** to reset that selection. Status counts reflect search and the active filters across all statuses.

Journey's database is [`data/catalog.jsonl`](data/catalog.jsonl), with automatic Git synchronization. Project and Task share a local SQLite database, created automatically on first startup. The application uses Python 3.11 or newer and only the standard library. Windows setup creates a repository-local `.venv`, matching the sibling apps.

## Project

Open **Add project** to give an editing project a work title, an optional unit title, and a category. Projects begin in Investigate and move through `Investigate → Planned → Ongoing ⇄ Paused → Completed / Discontinued`. Resume a paused project before finishing it. Project cards show the category, title, optional unit, status, and the current milestone date when known. Paused projects show the Started date.

Project details include notes, release year, and **Source Ongoing** for projects whose source material is still being released. The **Source** row filters that flag across all lifecycle statuses. Use **Manage categories** beside the category chips to create, rename, or delete categories. Deleting a category moves its projects, including Trash, to **Uncategorized**.

Use **Correct History** to correct a project's status and dates together or fill in milestones on a backfilled project. Saving clears milestones after the selected status.

## Task

Type a title and optional notes or link at the top of **Task**. Press Enter in the title field or tap **Add** to save it to **Ready**. Tap the checkmark to mark it **Done**, or tap **Undo** in the confirmation to bring it back. You can also reopen it at any time from **Done**.

Tap the task title for notes, links, editing, and record information. Tap the bin to send the task to **Trash**. Restoring it returns it to its previous status. Sort by **Work Order** (creation time), **Title**, or **Last Updated**. Task status changes use the ordinary update timestamp. Project **Work Order** follows the project's insertion sequence.

## Local editing data

Project and Task data lives in `data/editing.sqlite3` by default. **Local storage** offers a SQLite backup and a JSON export with both profiles, categories, and Trash. The first successful write each local day creates a snapshot under `data/work-backups/`, retaining the latest seven. Backup failures are logged separately from saves.

On startup, the database upgrades to version 4 and splits existing works into projects and tasks. Task notes and IDs carry over. A former task unit is appended to its title. Task category assignments and milestone dates are discarded.

To restore a SQLite backup, stop the server, replace the configured editing database with the backup, and restart. Keep a copy of the database you are replacing. [Editing data contract](docs/work-profile.md)

## First-time Windows setup

Use Windows PowerShell 5.1+ and Python 3.11 or newer. From the repository folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\bootstrap-windows.ps1
```

Bootstrap creates the repository-local `.venv`, prepares its requirements, and creates `.env` from [`.env.example`](.env.example) when missing. It preserves existing configuration and data. The defaults work without editing `.env`; see [Configuration](#configuration) for optional changes.

Confirm foreground operation from ordinary PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\run-dev.ps1
```

Open `http://127.0.0.1:8766/` on the PC or the printed LAN address, such as `http://192.168.1.20:8766/`, on your phone. Both devices must use the same private network. Keep the foreground terminal open; stop with `Ctrl+C`. Restart the foreground server after Python code changes.

## Start automatically at your logon

Stop any foreground instance, then install from ordinary PowerShell in the repository:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-startup-task.ps1
```

This installs and immediately starts **Pocket Entertainment Catalog** at your Windows user logon, with limited privileges and `.venv\Scripts\pythonw.exe`. It runs without a terminal, ignores duplicate task starts, has no runtime limit, and retries errors up to three times at one-minute intervals. The same Windows account supplies folder permissions, Git author configuration, and GitHub credentials. The PC must remain signed in and awake.

For first-time phone access or after changing the port, run from **PowerShell as Administrator using the same Windows account**:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-startup-task.ps1 -ConfigureFirewall
```

The optional firewall rule allows the configured TCP port only from `LocalSubnet` on the **Private** profile. Normal installation leaves firewall rules untouched. Keep the Windows network marked Private and use the PC's LAN address on the phone.

After updating application code, rerun bootstrap to apply any dependency changes, then double-click **`restart-server.cmd`** in the repository root. It stops the registered task, waits for it to stop, starts it, and verifies a fresh `/health` response from this app. It requests UAC elevation only if Windows denies task-management permission. Success, cancellation, and failures stay visible until you press Enter. Finish active saves first. Reinstall the task after changing startup scripts or moving the repository.

To stop and remove automatic startup from ordinary PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\remove-startup-task.ps1
# Optional, from elevated PowerShell: also remove this app's firewall rule.
powershell -ExecutionPolicy Bypass -File .\scripts\remove-startup-task.ps1 -RemoveFirewall
```

Removal leaves firewall rules unless `-RemoveFirewall` is supplied. It keeps `.env`, `.venv`, logs, and catalog data.

Logs, including startup failures, go to `logs\server.log` beside the code. The file rotates at 5 MiB with three backups. If the PC URL fails, check this log, `.env`, task state, and whether another server already uses the data. If only phone access fails, check the active LAN address, network profile, and firewall rule.

## Features

- Use the same web app on your phone or desktop; explicitly take control when switching pages.
- Search, sort, and filter by lifecycle status or media type.
- Add a journey; only the work title needs to be typed. Media type defaults to the active filter or the last-used value.
- Move entries through `Investigate → Planned → Ongoing → Completed / Discontinued` with lifecycle dates, or pause an Ongoing journey and resume it later.
- Confirm automatic alignment of missing or later prerequisite dates when recording a backdated transition.
- Edit titles, flexible unit labels, media types, release years, notes/reviews, and terminal ratings.
- Correct backfilled lifecycle history when the normal sequential workflow is not appropriate.
- Soft-delete entries to Trash and restore them later.
- Preserve `id`, `created_at`, `updated_at`, and `deleted_at` as server-owned fields.
- Load valid external JSONL changes when returning to the page.

## One controlling page

The first page opened claims control before catalog data loads. Another tab or device shows **Take Control** and cannot browse or change data until you select it. Taking control revokes the previous page's requests; that page shows the same gate when it next contacts the server. A save already in progress finishes before control transfers.

There are no ownership heartbeats, timeouts, or polling. Closing an editing sheet or the Home Screen app keeps control; there is no manual release button. Refreshing creates a new page, so you may need to take control again. Switching profiles releases the old page first. Restarting the server clears ownership.

If a connection drops during a save, the app reports that confirmation was lost and asks you to check the catalog before repeating it. Saves are never automatically retried.

One server may use each configured data location at a time, even across different ports or checkouts. An operating-system guard releases automatically when the server exits or crashes. ETags, file locks, disk-change detection, atomic JSONL replacement, SQLite transactions, and Work backups continue to protect saved data.

## GitHub synchronization

When this folder is a Git repository with an `origin` remote, every successful catalog mutation:

1. atomically saves the JSONL;
2. commits only `data/catalog.jsonl`; and
3. pushes committed changes to `origin` in the background.

The save remains successful if the network is offline or GitHub rejects the push. The UI then shows **Sync issue**, and its status button retries the push. A restart also retries commits that are locally ahead of the configured upstream.

The app deliberately does not fetch, pull, auto-merge, or force-push. If the remote branch is changed independently, resolve that divergence explicitly rather than risking an automatic catalog merge. Git credentials must already work for the configured remote.

The app remains usable without Git; the header says **Local only** until the repository and `origin` are configured, then the server is restarted.

## Configuration

Bootstrap creates `.env` from [`.env.example`](.env.example). Edit it only when a default needs changing:

```dotenv
POCKET_ENTERTAINMENT_CATALOG_HOST=0.0.0.0
POCKET_ENTERTAINMENT_CATALOG_PORT=8766
POCKET_ENTERTAINMENT_CATALOG_PUBLIC_HOST=
POCKET_ENTERTAINMENT_CATALOG_DATA=data/catalog.jsonl
POCKET_ENTERTAINMENT_CATALOG_WORK_DATA=data/editing.sqlite3
```

`0.0.0.0` allows private-network devices to connect. `POCKET_ENTERTAINMENT_CATALOG_PUBLIC_HOST` only changes the address printed at startup and is normally discovered automatically.

`POCKET_ENTERTAINMENT_CATALOG_WORK_DATA` accepts a local SQLite path, relative to the project folder or absolute. Its parent directory is created automatically. Keep custom database paths and backups out of Git as well. The database belongs on the server's local disk; phones access it through HTTP.

`.env` is read as literal UTF-8 text (an optional BOM and matching quotes are accepted). Windows backslashes and `$` are preserved; variables are not expanded. Duplicate assignments are rejected. Real environment variables override the file. Relative data paths start at the repository root.

This is a trusted-LAN application without user accounts. It rejects non-private peers and cross-origin mutations, but the port should never be exposed to the public internet.

## Verify

Install development dependencies, including Black 25.1.0, then check formatting and run the suite:

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m black --check .
.\.venv\Scripts\python.exe -m unittest discover -v
```

Tests cover configuration, explicit ownership, safe storage, Work backups, frontend behavior, HTTP request checks, process guards, and Git synchronization. HTTP tests use only loopback with temporary data; they do not modify the checked-in catalog. Frontend checks use Node.js or JavaScriptCore when available.

Portable PowerShell tests exercise the real scripts with disposable OS adapters. They skip automatically if PowerShell is unavailable; `POCKET_TEST_POWERSHELL` can point to an installed executable. These checks do not register real tasks or change firewall rules. Actual Windows logon, console-free startup, UAC, firewall behavior, and phone access still require testing on the intended PC and device.

See [the application design](docs/design.md), [the Journey JSONL contract](docs/data-model.md), and [the editing data contract](docs/work-profile.md).
