"""Offline acceptance test: verifies observed operations, not invented success rows."""
import json
from contextlib import closing
import sqlite3
import tempfile
import unittest
from pathlib import Path

from run_validation import TASKS, authorize, mask_email, run


class WG07Acceptance(unittest.TestCase):
    def test_access_policy_and_masking_negative_cases(self):
        self.assertTrue(authorize("steward", 4))
        self.assertTrue(authorize("reader", 2))
        self.assertFalse(authorize("reader", 3))
        self.assertFalse(authorize("anonymous", 1))
        original = "sample0001@example.invalid"
        masked = mask_email(original)
        self.assertNotEqual(masked, original)
        self.assertNotIn(original, masked)

    def test_8200_observed_evidence_and_guardrails(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "sandbox"
            receipt = run(path)
            self.assertEqual(receipt["scope"], "isolated-local-integration-test-only")
            self.assertFalse(receipt["production_system_verified"])
            self.assertFalse(receipt["original_platform_modified"])
            self.assertEqual(receipt["tasks_executed"], dict(TASKS))
            self.assertEqual(receipt["executed_evidence_records"], 8200)
            self.assertEqual(receipt["http_actual_calls"], 2000)
            self.assertEqual(receipt["http_200"], 1500)
            self.assertEqual(receipt["http_403"], 500)
            self.assertEqual(receipt["sqlite_integrity_check"], "ok")
            self.assertEqual(json.loads((path / "wg07-receipt.json").read_text(encoding="utf-8")), receipt)
            with closing(sqlite3.connect(path / "wg07-evidence.sqlite")) as db:
                self.assertEqual(db.execute("SELECT COUNT(*) FROM evidence").fetchone()[0], 8200)
                self.assertEqual(db.execute("SELECT COUNT(*) FROM source_records").fetchone()[0], 1200)
                self.assertEqual(db.execute("SELECT COUNT(*) FROM evidence WHERE task_id='07-10' "
                                            "AND observed_result='verified'").fetchone()[0], 100)
                self.assertEqual(db.execute("SELECT COUNT(*) FROM evidence WHERE task_id='07-06' "
                                            "AND observed_result='denied'").fetchone()[0], 500)
                self.assertEqual(db.execute("SELECT COUNT(*) FROM evidence WHERE task_id='07-05' "
                                            "AND json_extract(details_json, '$.valid')=0").fetchone()[0], 100)
            with self.assertRaisesRegex(RuntimeError, "Refusing to overwrite"):
                run(path)


if __name__ == "__main__":
    unittest.main()
