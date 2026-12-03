#!/usr/bin/env python3
"""WG07 isolated, evidence-producing data governance test harness.

No live CDC endpoint, patient data, existing database, or privileged credentials are used.
Each audit/API/backup receipt is appended only AFTER the corresponding test operation.
"""

import argparse
import hashlib
import json
import platform
import sqlite3
import threading
import urllib.error
import urllib.request
from collections import OrderedDict
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

TASKS = OrderedDict([
    ("07-01", 500), ("07-02", 500), ("07-03", 1000),
    ("07-04", 100), ("07-05", 500), ("07-06", 2000),
    ("07-07", 200), ("07-08", 500), ("07-09", 2000),
    ("07-10", 100), ("07-11", 500), ("07-12", 300),
])
TEST_TOKEN = "wg07-isolated-loopback-test-only"


def now():
    return datetime.now(timezone.utc).isoformat()


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                     separators=(",", ":")).encode("utf-8")).hexdigest()


def file_digest(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def record_event(db, task, n, operation, observed, details):
    db.execute("INSERT INTO evidence(task_id, sequence, operation, observed_result, details_json, executed_at) "
               "VALUES(?, ?, ?, ?, ?, ?)",
               (task, n, operation, observed,
                json.dumps(details, sort_keys=True, ensure_ascii=False), now()))


def authorize(role, level):
    return role == "steward" or (role == "reader" and level <= 2)


def mask_email(value):
    local, domain = value.split("@", 1)
    return local[0] + "***@" + domain


class LocalAPI(BaseHTTPRequestHandler):
    """Only loopback. This is not the CDC production API."""

    def do_GET(self):
        self.server.calls += 1
        try:
            record_id = int(self.path.removeprefix("/records/"))
        except ValueError:
            record_id = -1
        row = self.server.rows.get(record_id)
        token_ok = self.headers.get("X-Local-Test-Token") == TEST_TOKEN
        role = self.headers.get("X-Role", "")
        allowed = bool(row and token_ok and authorize(role, row["classification"]))
        status = 200 if allowed else 403
        body = ({"record_id": record_id, "risk_group": row["risk_group"]}
                if allowed else {"error": "forbidden"})
        encoded = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def log_message(self, _format, *args):
        return


def run(output_dir):
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    ledger = output_dir / "wg07-evidence.sqlite"
    exchange = output_dir / "wg07-exchange.sqlite"
    receipt = output_dir / "wg07-receipt.json"
    require(not any(p.exists() for p in (ledger, exchange, receipt)),
            "Refusing to overwrite existing WG07 evidence; use a fresh output directory")
    start = now()
    db = sqlite3.connect(ledger)
    dest = sqlite3.connect(exchange)
    try:
        db.execute("CREATE TABLE source_records (record_id INTEGER PRIMARY KEY, name TEXT NOT NULL, "
                   "risk_group TEXT NOT NULL, classification INTEGER NOT NULL, contact_email TEXT NOT NULL)")
        db.execute("CREATE TABLE evidence (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, "
                   "sequence INTEGER NOT NULL, operation TEXT NOT NULL, observed_result TEXT NOT NULL, "
                   "details_json TEXT NOT NULL, executed_at TEXT NOT NULL, UNIQUE(task_id, sequence))")
        dest.execute("CREATE TABLE exchanged (record_id INTEGER PRIMARY KEY, payload TEXT NOT NULL)")
        dest.execute("CREATE TABLE synced (record_id INTEGER PRIMARY KEY, payload_hash TEXT NOT NULL)")
        group_names = ("low", "medium", "high", "restricted")
        for i in range(1, 1201):
            cls = (i % 4) + 1
            db.execute("INSERT INTO source_records VALUES (?, ?, ?, ?, ?)",
                       (i, f"SYNTH-{i:05d}", group_names[cls - 1], cls,
                        f"sample{i:04d}@example.invalid"))
        db.commit()
        rows = {r[0]: {"record_id": r[0], "name": r[1], "risk_group": r[2],
                       "classification": r[3], "contact_email": r[4]}
                for r in db.execute("SELECT * FROM source_records")}

        # 07-01: Execute 500 authorized local reads. No claim of external sharing.
        for n in range(1, 501):
            row = db.execute("SELECT name, classification FROM source_records WHERE record_id=?", (n,)).fetchone()
            require(row is not None and authorize("steward", row[1]), "Local sharing read failed")
            record_event(db, "07-01", n, "authorized_local_share_read", "allowed",
                         {"source_id": n, "local_destination": "sandbox", "payload_sha256": digest(row)})

        # 07-02: Serialize, insert into a distinct SQLite database and read back.
        for n in range(1, 501):
            payload = json.dumps(rows[n], sort_keys=True)
            dest.execute("INSERT INTO exchanged VALUES (?, ?)", (n, payload))
            actual = dest.execute("SELECT payload FROM exchanged WHERE record_id=?", (n,)).fetchone()[0]
            require(json.loads(actual) == rows[n], "Exchange round-trip mismatch")
            record_event(db, "07-02", n, "sqlite_to_sqlite_exchange", "verified",
                         {"source_id": n, "payload_sha256": digest(json.loads(actual))})
        dest.commit()

        # 07-03: Perform and read back 1,000 distinct mirror upserts.
        for n in range(1, 1001):
            check = digest(rows[n])
            dest.execute("INSERT INTO synced VALUES (?, ?) ON CONFLICT(record_id) "
                         "DO UPDATE SET payload_hash=excluded.payload_hash", (n, check))
            actual = dest.execute("SELECT payload_hash FROM synced WHERE record_id=?", (n,)).fetchone()
            require(actual and actual[0] == check, "Sync read-back mismatch")
            record_event(db, "07-03", n, "mirror_upsert_and_readback", "verified",
                         {"source_id": n, "payload_sha256": check})
        dest.commit()

        # 07-04: Exercise 100 mapping configurations against source records.
        for n in range(1, 101):
            config = {"record_id": "record_id", "sensitivity": "classification",
                      f"risk_{n % 10}": "risk_group"}
            mapped = {target: rows[n][source] for target, source in config.items()}
            require(mapped["record_id"] == n and mapped["sensitivity"] in range(1, 5),
                    "Mapping assertion failed")
            record_event(db, "07-04", n, "mapping_transform_test", "verified",
                         {"mapping": config, "result_sha256": digest(mapped)})

        # 07-05: Run 500 real rule evaluations, retaining invalid findings.
        for n in range(1, 501):
            candidate = rows[n]["name"] if n % 5 else ""
            valid = bool(candidate and candidate.startswith("SYNTH-") and len(candidate) == 11)
            require(valid == (n % 5 != 0), "Quality negative-control failed")
            record_event(db, "07-05", n, "nonempty_source_code_rule", "evaluated",
                         {"source_id": n, "valid": valid, "expected_invalid": n % 5 == 0})

        # 07-06: Check access policy 2,000 times and capture decisions as audit evidence.
        for n in range(1, 2001):
            row = rows[(n - 1) % 1200 + 1]
            role = "reader" if n % 2 else "steward"
            granted = authorize(role, row["classification"])
            record_event(db, "07-06", n, "access_policy_decision", "granted" if granted else "denied",
                         {"source_id": row["record_id"], "principal": f"synthetic-{role}",
                          "classification": row["classification"]})

        # 07-07: Apply and verify 200 deterministic classification rules.
        for n in range(1, 201):
            row = rows[n]
            computed = group_names.index(row["risk_group"]) + 1
            require(computed == row["classification"], "Classification rule mismatch")
            record_event(db, "07-07", n, "risk_classification_rule", "verified",
                         {"source_id": n, "classification": computed})

        # 07-08: Execute masking and verify original artificial identifiers are absent.
        for n in range(1, 501):
            original = rows[n]["contact_email"]
            masked = mask_email(original)
            require(masked != original and original not in masked and "@example.invalid" in masked,
                    "Masking leaked original synthetic email")
            record_event(db, "07-08", n, "synthetic_email_masking", "verified",
                         {"source_id": n, "masked": masked})

        # 07-09: Make 2,000 actual HTTP requests to a temporary loopback service.
        server = HTTPServer(("127.0.0.1", 0), LocalAPI)
        server.calls = 0
        server.rows = rows
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        http_success = 0
        http_denied = 0
        try:
            for n in range(1, 2001):
                row = rows[(n - 1) % 1200 + 1]
                role = "reader" if n % 2 else "steward"
                expected = 200 if authorize(role, row["classification"]) else 403
                request = urllib.request.Request(
                    f"http://127.0.0.1:{server.server_port}/records/{row['record_id']}",
                    headers={"X-Local-Test-Token": TEST_TOKEN, "X-Role": role})
                try:
                    with urllib.request.urlopen(request, timeout=5) as response:
                        status = response.status
                        result = json.load(response)
                except urllib.error.HTTPError as error:
                    status = error.code
                    result = json.load(error)
                require(status == expected, f"Unexpected loopback HTTP response at call {n}")
                if status == 200:
                    require(result.get("record_id") == row["record_id"], "HTTP response mismatch")
                    http_success += 1
                else:
                    require(result.get("error") == "forbidden", "HTTP denial response mismatch")
                    http_denied += 1
                record_event(db, "07-09", n, "real_loopback_http_get", "observed",
                             {"source_id": row["record_id"], "http_status": status, "role": role})
        finally:
            server.shutdown()
            thread.join(timeout=5)
            server.server_close()
        require(server.calls == 2000 and http_success and http_denied, "Missing HTTP server calls or negative coverage")

        # 07-10: 100 genuine SQLite backup -> restore -> read-back verifications.
        for n in range(1, 101):
            db.commit()
            snapshot_path = output_dir / f"wg07-temp-snapshot-{n:03d}.sqlite"
            try:
                snapshot = sqlite3.connect(snapshot_path)
                try:
                    db.backup(snapshot)
                    restored = sqlite3.connect(":memory:")
                    try:
                        snapshot.backup(restored)
                        integrity = restored.execute("PRAGMA integrity_check").fetchone()[0]
                        source_count = restored.execute("SELECT COUNT(*) FROM source_records").fetchone()[0]
                        event_count = restored.execute("SELECT COUNT(*) FROM evidence").fetchone()[0]
                        live_count = db.execute("SELECT COUNT(*) FROM evidence").fetchone()[0]
                        require(integrity == "ok" and source_count == 1200 and event_count == live_count,
                                "Backup/restore verification failed")
                    finally:
                        restored.close()
                finally:
                    snapshot.close()
                checksum = file_digest(snapshot_path)
                record_event(db, "07-10", n, "sqlite_backup_restore_verified", "verified",
                             {"snapshot_sha256": checksum, "restored_events": event_count,
                              "integrity_check": integrity, "restored_source_rows": source_count})
            finally:
                snapshot_path.unlink(missing_ok=True)

        # 07-11: Run 500 real grouped SQL analytical queries.
        for n in range(1, 501):
            lower = (n * 7) % 1100 + 1
            upper = lower + 75
            groups = dict(db.execute("SELECT risk_group, COUNT(*) FROM source_records "
                                     "WHERE record_id BETWEEN ? AND ? GROUP BY risk_group", (lower, upper)))
            actual = db.execute("SELECT COUNT(*) FROM source_records "
                                "WHERE record_id BETWEEN ? AND ?", (lower, upper)).fetchone()[0]
            require(sum(groups.values()) == actual, "Statistical aggregation mismatch")
            record_event(db, "07-11", n, "executed_grouped_sql_analysis", "verified",
                         {"range": [lower, upper], "counts": groups, "count": actual})

        # 07-12: Build 300 chart-ready datasets from executed SQL, not random chart values.
        for n in range(1, 301):
            lower = (n * 11) % 1050 + 1
            upper = lower + 100
            groups = dict(db.execute("SELECT risk_group, COUNT(*) FROM source_records "
                                     "WHERE record_id BETWEEN ? AND ? GROUP BY risk_group", (lower, upper)))
            chart = {"type": ("bar", "line", "pie")[(n - 1) % 3],
                     "labels": list(groups), "values": list(groups.values()),
                     "source": "executed_sql_query", "synthetic_only": True}
            actual = db.execute("SELECT COUNT(*) FROM source_records "
                                "WHERE record_id BETWEEN ? AND ?", (lower, upper)).fetchone()[0]
            require(sum(chart["values"]) == actual and all(v >= 0 for v in chart["values"]),
                    "Chart dataset not tied to actual query")
            record_event(db, "07-12", n, "sql_derived_visualization_dataset", "verified",
                         {"range": [lower, upper], "chart": chart})

        db.commit()
        measured = dict(db.execute("SELECT task_id, COUNT(*) FROM evidence GROUP BY task_id"))
        require(measured == dict(TASKS), f"Task coverage mismatch: {measured}")
        require(db.execute("PRAGMA integrity_check").fetchone()[0] == "ok", "Ledger corrupt")
        require(dest.execute("SELECT COUNT(*) FROM exchanged").fetchone()[0] == 500,
                "Exchange destination row count mismatch")
        require(dest.execute("SELECT COUNT(*) FROM synced").fetchone()[0] == 1000,
                "Sync destination row count mismatch")
        require(sum(measured.values()) == 8200, "Total count mismatch")
        db.close()
        dest.close()
        summary = {
            "workgroup": "WG07", "scope": "isolated-local-integration-test-only",
            "production_system_verified": False, "original_platform_modified": False,
            "source_records": "synthetic, generated locally; no actual patient records",
            "started_at_utc": start, "finished_at_utc": now(),
            "python_version": platform.python_version(), "tasks_executed": measured,
            "executed_evidence_records": sum(measured.values()),
            "http_actual_calls": server.calls, "http_200": http_success,
            "http_403": http_denied, "sqlite_integrity_check": "ok",
            "destination_exchanged_rows": 500, "destination_synced_rows": 1000,
            "evidence_ledger_sha256": file_digest(ledger),
            "exchange_db_sha256": file_digest(exchange),
            "production_awaits": ["official data dictionary and model mapping",
                                  "permissioned staging or production API integration",
                                  "real platform access audit source",
                                  "infrastructure-managed backup and restore verification"],
        }
        receipt.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return summary
    finally:
        # Closing an already closed sqlite3 connection is harmless.
        db.close()
        dest.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", required=True,
                        help="new or empty directory for isolated SQLite evidence and receipt")
    args = parser.parse_args()
    print(json.dumps(run(args.output_dir), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
