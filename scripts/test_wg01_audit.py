import unittest
from pathlib import Path
from wg01_audit import audit, candidate_models, unique_index

ROOT = Path(__file__).resolve().parent.parent

class WG01AuditTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = audit(ROOT)

    def test_historical_baseline(self):
        self.assertEqual(self.data["totals"]["menus"], 39)
        self.assertEqual(self.data["totals"]["fields"], 436)
        self.assertEqual(self.data["totals"]["relation_fields"], 29)
        self.assertEqual(self.data["totals"]["configured_table_names"], 34)
        self.assertEqual(self.data["totals"]["target"], 20002)
        self.assertEqual(self.data["totals"]["historical_visible_sum"], 23737)
        self.assertEqual(self.data["totals"]["shortfall"], 7613)
        self.assertEqual(self.data["totals"]["excess"], 11348)
        self.assertEqual(len(self.data["table_to_models"]["ei_case_entry"]), 12)
        self.assertEqual(self.data["historical_status_counts"]["empty"], 8)

    def test_requirements_are_inventory_not_acceptance(self):
        rows = self.data["requirements"]
        self.assertEqual(len(rows), 253)
        self.assertEqual(len({r["source_cell"] for r in rows}), 117)
        self.assertTrue(all(r["acceptance_status"] == "NOT_VERIFIED" for r in rows))
        self.assertTrue(all(r["mapping_status"] in {"CANDIDATE_UNVERIFIED", "UNMAPPED"} for r in rows))

    def test_no_online_claim_or_unverified_pass(self):
        self.assertFalse(self.data["production_verified"])
        self.assertTrue(all(m["live_visible_count"] is None and m["live_status"] == "UNKNOWN" for m in self.data["models"]))
        self.assertTrue(all(s.startswith(("PARTIAL", "BLOCKED")) for s in self.data["tasks"].values()))

    def test_duplicate_identifiers_fail_closed(self):
        with self.assertRaises(ValueError):
            unique_index([{"id": "x"}, {"id": "x"}], "id", "test")

    def test_missing_identifier_fails_closed(self):
        with self.assertRaises(ValueError):
            unique_index([{"id": ""}], "id", "test")

    def test_candidate_mapping_is_deterministic_and_does_not_invent_models(self):
        models = [{"name": "病例录入", "model_id": "m1"}, {"name": "应急队伍", "model_id": "m2"}]
        self.assertEqual(candidate_models({"function": "", "subfunction": "病例管理", "description": "病例信息记录"}, models), ["m1"])
        self.assertEqual(candidate_models({"function": "", "subfunction": "", "description": "接口密钥轮换"}, models), [])

if __name__ == "__main__":
    unittest.main()
