"""Run asynchronous browser-logic regression checks without frontend dependencies."""

from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
JSC = Path("/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc")


class FrontendTests(unittest.TestCase):
    def test_work_requests_keep_versions_and_editor_ownership_ordered(self):
        self.check_profile("work", "work_frontend_checks.js")

    def test_task_quick_add_details_and_undo(self):
        self.check_profile("task", "task_frontend_checks.js")

    def test_journey_filters_multiple_media_and_counts_search_matches(self):
        self.check_profile("journey", "journey_frontend_checks.js")

    def check_profile(self, profile, checks):
        runtime = shutil.which("node") or (str(JSC) if JSC.exists() else None)
        if runtime is None:
            self.skipTest("Node.js or JavaScriptCore is needed for frontend checks.")
        parts = [
            ROOT / "pocket_entertainment_catalog" / "static" / "work.js",
            ROOT / "pocket_entertainment_catalog" / "static" / "task.js",
            ROOT / "pocket_entertainment_catalog" / "static" / "app.js",
            ROOT / "tests" / checks,
        ]
        harness = (ROOT / "tests" / "work_frontend_harness.js").read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory() as directory:
            script = Path(directory) / "checks.js"
            script.write_text(
                "\n".join(
                    [harness, f'window.location.search = "?profile={profile}";']
                    + [path.read_text(encoding="utf-8") for path in parts]
                ),
                encoding="utf-8",
            )
            result = subprocess.run(
                [runtime, str(script)], capture_output=True, text=True, timeout=15
            )
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertIn("Frontend checks passed", result.stdout)
