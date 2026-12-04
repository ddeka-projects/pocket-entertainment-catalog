from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pocket_entertainment_catalog.service import DeletedEntry, InvalidRequest
from pocket_entertainment_catalog.storage import CatalogConflict
from pocket_entertainment_catalog.task_service import TaskService
from pocket_entertainment_catalog.work_storage import WorkStore


class TaskTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "editing.sqlite3"
        self.store = WorkStore(self.path)
        self.service = TaskService(self.store)

    def test_completion_reopening_and_trash_keep_the_task_details(self):
        task = self.service.create({"title": " Clip trailer ", "notes": " https://youtu.be/clip "})[
            "entry"
        ]
        record = task["record"]
        task_id = record["id"]
        self.assertEqual(
            {"id", "title", "notes", "status", "created_at", "updated_at", "deleted_at"},
            set(record),
        )
        self.assertEqual("Clip trailer", record["title"])
        self.assertEqual("https://youtu.be/clip", record["notes"])
        self.assertEqual("ready", record["status"])
        self.assertEqual(record["created_at"], record["updated_at"])
        done = self.service.update(task_id, {"status": "done"}, expected_etag=task["etag"])["entry"]
        self.assertGreater(done["record"]["updated_at"], record["updated_at"])
        self.assertEqual([done], self.service.catalog({"status": "done"})["entries"])
        with self.assertRaises(CatalogConflict):
            self.service.update(task_id, {"status": "ready"}, expected_etag=task["etag"])
        removed = self.service.delete(task_id, expected_etag=done["etag"])["entry"]
        self.assertEqual("done", removed["record"]["status"])
        self.assertEqual([removed], self.service.catalog({"status": "trash"})["entries"])
        with self.assertRaises(DeletedEntry):
            self.service.update(task_id, {"status": "ready"}, expected_etag=removed["etag"])
        restored = self.service.restore(task_id, expected_etag=removed["etag"])["entry"]
        self.assertEqual([restored], self.service.catalog({"status": "done"})["entries"])
        reopened = self.service.update(
            task_id, {"status": "ready"}, expected_etag=restored["etag"]
        )["entry"]
        self.assertEqual(
            record | {"updated_at": reopened["record"]["updated_at"]}, reopened["record"]
        )
        self.assertEqual([reopened], self.service.catalog({})["entries"])
        self.assertEqual([], self.store.catalog({})["entries"])
        backup = self.path.with_name("both-profiles.sqlite3")
        self.store.backup(backup)
        self.assertEqual(reopened, TaskService(WorkStore(backup)).entry(task_id)["entry"])

    def test_tasks_reject_project_fields_and_statuses(self):
        task = self.service.create({"title": "Trailer"})["entry"]
        for field in (
            "status",
            "category_id",
            "unit_title",
            "source_ongoing",
            "created_at",
            "sequence",
        ):
            with self.subTest(create=field), self.assertRaises(InvalidRequest):
                self.service.create({"title": "Trailer", field: None})
        for payload in ({"status": "paused"}, {"dates": {}}, {"deleted_at": None}):
            with self.subTest(update=payload), self.assertRaises(InvalidRequest):
                self.service.update(task["record"]["id"], payload, expected_etag=task["etag"])
        self.assertEqual([task], self.service.catalog({})["entries"])

    def test_task_order_search_and_pagination_use_task_fields(self):
        with patch(
            "pocket_entertainment_catalog.task_service.utc_timestamp",
            side_effect=[
                "2020-01-01T00:00:00.000Z",
                "2020-01-02T00:00:00.000Z",
                "2020-01-03T00:00:00.000Z",
            ],
        ):
            first = self.service.create({"title": "Zebra"})["entry"]
            last = self.service.create({"title": "A clip", "notes": "Anime scene"})["entry"]
            edited = self.service.update(
                first["record"]["id"], {"notes": "Edited"}, expected_etag=first["etag"]
            )["entry"]
        self.assertEqual([last, edited], self.service.catalog({})["entries"])
        self.assertEqual(
            [last, edited], self.service.catalog({"sort": "title", "direction": "asc"})["entries"]
        )
        self.assertEqual([edited, last], self.service.catalog({"sort": "updated"})["entries"])
        page = self.service.catalog({"page": "2", "page_size": "1"})
        self.assertEqual([edited], page["entries"])
        self.assertEqual({"ready": 2}, page["counts"])
        self.assertEqual([last], self.service.catalog({"search": "anime"})["entries"])
