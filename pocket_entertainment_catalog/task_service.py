"""Quick task entry, completion, and Trash in the editing database."""

from typing import Any, Mapping

from .model import new_record_id, utc_timestamp
from .service import CatalogService, InvalidRequest
from .storage import StoredRecord
from .work_model import TASK_STATUSES, TASK_TITLE_LIMIT
from .work_storage import WorkStore


class TaskService:
    def __init__(self, store: WorkStore) -> None:
        self.store = store

    @staticmethod
    def _public(stored: StoredRecord) -> dict[str, Any]:
        return {"entry": {"record": stored.value, "etag": stored.etag}}

    def catalog(self, query: dict[str, str]) -> dict[str, Any]:
        return self.store.task_catalog(query)

    def entry(self, task_id: str) -> dict[str, Any]:
        return self._public(self.store.get_task(task_id))

    def create(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        CatalogService._require_payload(payload, {"title", "notes"}, required={"title"})
        title = CatalogService._required_title(payload["title"], "title", TASK_TITLE_LIMIT)
        now = utc_timestamp()
        record = {
            "id": new_record_id(title, now),
            "title": title,
            "notes": CatalogService._notes(payload.get("notes")),
            "status": "ready",
            "created_at": now,
            "updated_at": now,
            "deleted_at": None,
        }
        return self._public(self.store.create_task(record))

    def update(
        self, task_id: str, payload: Mapping[str, Any], *, expected_etag: str
    ) -> dict[str, Any]:
        CatalogService._require_payload(payload, {"title", "notes", "status"}, required=set())
        changes = dict(payload)
        if "title" in changes:
            changes["title"] = CatalogService._required_title(
                changes["title"], "title", TASK_TITLE_LIMIT
            )
        if "notes" in changes:
            changes["notes"] = CatalogService._notes(changes["notes"])
        if "status" in changes and changes["status"] not in TASK_STATUSES:
            raise InvalidRequest("Task status must be Ready or Done.")

        def operation(record):
            CatalogService._require_active(record)
            updated = record | changes
            if updated != record:
                updated["updated_at"] = utc_timestamp(after=record["updated_at"])
            return updated

        return self._public(self.store.mutate_task(task_id, expected_etag, operation))

    def delete(self, task_id: str, *, expected_etag: str) -> dict[str, Any]:
        def operation(record):
            CatalogService._require_active(record)
            now = utc_timestamp(after=record["updated_at"])
            return record | {"deleted_at": now, "updated_at": now}

        return self._public(self.store.mutate_task(task_id, expected_etag, operation))

    def restore(self, task_id: str, *, expected_etag: str) -> dict[str, Any]:
        def operation(record):
            if record["deleted_at"] is None:
                raise InvalidRequest("This task is not in Trash.")
            return record | {
                "deleted_at": None,
                "updated_at": utc_timestamp(after=record["updated_at"]),
            }

        return self._public(self.store.mutate_task(task_id, expected_etag, operation))
