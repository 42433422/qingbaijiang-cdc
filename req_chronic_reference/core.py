"""Offline, aggregate-only integration reference. No live endpoints or credentials."""
import csv
import datetime as dt
import json
import sqlite3
from pathlib import Path
from contextlib import contextmanager

KINDS = ("national", "sichuan", "chengdu", "ehr", "lims", "other")
FIELDS = ("area", "date", "age_group", "disease", "factor", "exposure", "cases", "population")

def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")

@contextmanager
def db(path):
    con = sqlite3.connect(path, timeout=30)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys=ON")
    try:
        with con:
            yield con
    finally:
        con.close()

def init(path):
    with db(path) as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS sources(
            id TEXT PRIMARY KEY, kind TEXT NOT NULL, path TEXT NOT NULL,
            format TEXT NOT NULL, mapping TEXT NOT NULL, seconds INTEGER NOT NULL,
            enabled INTEGER NOT NULL, next_due TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS records(
            source TEXT NOT NULL REFERENCES sources(id),
            area TEXT NOT NULL, date TEXT NOT NULL, age_group TEXT NOT NULL,
            disease TEXT NOT NULL, factor TEXT NOT NULL, exposure TEXT NOT NULL,
            cases INTEGER NOT NULL, population INTEGER NOT NULL,
            PRIMARY KEY(source,area,date,age_group,disease,factor,exposure));
        CREATE TABLE IF NOT EXISTS imports(
            id INTEGER PRIMARY KEY, source TEXT NOT NULL, started TEXT NOT NULL,
            finished TEXT NOT NULL, status TEXT NOT NULL,
            received INTEGER NOT NULL, stored INTEGER NOT NULL, message TEXT NOT NULL);
        """)

def configure(path, source_id, kind, file, format, mapping, seconds=3600, enabled=True):
    if kind not in KINDS or format not in ("csv","json") or seconds < 60:
        raise ValueError("invalid source configuration")
    if not source_id.strip() or set(mapping) != set(FIELDS) or len(set(mapping.values())) != len(FIELDS):
        raise ValueError("mapping must specify eight distinct aggregate fields")
    with db(path) as c:
        c.execute("""INSERT INTO sources VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,path=excluded.path,
        format=excluded.format,mapping=excluded.mapping,seconds=excluded.seconds,
        enabled=excluded.enabled,next_due=excluded.next_due""",
        (source_id,kind,str(Path(file).expanduser().resolve()),format,json.dumps(mapping),int(seconds),int(enabled),now()))

def sources(path):
    with db(path) as c:
        return [dict(r) for r in c.execute("""SELECT s.*,
        (SELECT status FROM imports i WHERE i.source=s.id ORDER BY i.id DESC LIMIT 1) AS last_status
        FROM sources s ORDER BY id""")]

def read_rows(source):
    p = Path(source["path"])
    if source["format"] == "csv":
        with p.open(encoding="utf-8-sig", newline="") as f:
            return list(csv.DictReader(f))
    value = json.loads(p.read_text(encoding="utf-8-sig"))
    if not isinstance(value,list):
        raise ValueError("JSON must be an array of aggregate records")
    return value

def normalize(row, mapping):
    vals = [row[mapping[k]] for k in FIELDS]
    area,day,age,disease,factor,exposure = [str(v).strip() if v is not None else "" for v in vals[:6]]
    if not all((area,day,age,disease,factor,exposure)) or exposure not in ("yes","no"):
        raise ValueError("missing aggregate dimensions or invalid exposure")
    day = dt.date.fromisoformat(day).isoformat()
    def count(v):
        if isinstance(v,bool) or not str(v).isdigit():
            raise ValueError("counts must be non-negative integers")
        return int(v)
    cases,pop = map(count,vals[6:])
    if not 0 <= cases <= pop or pop <= 0:
        raise ValueError("invalid cases/population")
    return area,day,age,disease,factor,exposure,cases,pop

def run_import(path, source_id, due_only=False):
    started=now()
    received=0
    # Serializes manual imports and overlapping scheduler invocations.
    with db(path) as c:
        c.execute("BEGIN IMMEDIATE")
        s=c.execute("SELECT * FROM sources WHERE id=?",(source_id,)).fetchone()
        if not s:
            raise ValueError("source not configured")
        if due_only and (not s["enabled"] or s["next_due"]>started):
            return {"status":"skipped"}
        try:
            raw=read_rows(s)
            received=len(raw)
            if not received:
                raise ValueError("empty source export")
            rows=[normalize(r,json.loads(s["mapping"])) for r in raw]
            if len({r[:6] for r in rows})!=received:
                raise ValueError("duplicate aggregate keys")
            c.execute("SAVEPOINT replace_snapshot")
            try:
                c.execute("DELETE FROM records WHERE source=?",(source_id,))
                c.executemany("INSERT INTO records VALUES(?,?,?,?,?,?,?,?,?)",
                              [(source_id,*r) for r in rows])
                stored=c.execute("SELECT count(*) FROM records WHERE source=?",(source_id,)).fetchone()[0]
                if stored!=received:
                    raise ValueError("reconciliation failed")
                c.execute("RELEASE replace_snapshot")
            except Exception:
                c.execute("ROLLBACK TO replace_snapshot")
                c.execute("RELEASE replace_snapshot")
                raise
            status,msg="success","received=validated=stored"
        except Exception as e:
            stored=0
            status,msg="failed",type(e).__name__ # do not leak payloads or paths
        finished=now()
        delay=s["seconds"] if status=="success" else min(300,s["seconds"])
        next_due=(dt.datetime.fromisoformat(finished)+dt.timedelta(seconds=delay)).isoformat(timespec="seconds")
        c.execute("UPDATE sources SET next_due=? WHERE id=?",(next_due,source_id))
        c.execute("INSERT INTO imports(source,started,finished,status,received,stored,message) VALUES(?,?,?,?,?,?,?)",
                  (source_id,started,finished,status,received,stored,msg))
    return {"status":status,"received":received,"stored":stored,"message":msg}

def tick(path):
    return [run_import(path,s["id"],due_only=True) for s in sources(path)
            if s["enabled"] and s["next_due"]<=now()]

def history(path):
    with db(path) as c:
        return [dict(r) for r in c.execute("SELECT * FROM imports ORDER BY id DESC")]

def filtered(path, source, disease, factor, age=None, start=None, end=None):
    # Never sum overlapping platforms or multiple risk-factor stratifications.
    sql="SELECT * FROM records WHERE source=? AND disease=? AND factor=?"
    args=[source,disease,factor]
    for column,value,op in (("age_group",age,"="),("date",start,">="),("date",end,"<=")):
        if value:
            sql+=f" AND {column}{op}?"
            args.append(value)
    with db(path) as c:
        return [dict(r) for r in c.execute(sql+" ORDER BY date,area,age_group,exposure",args)]

def aggregate(rows, dimensions):
    totals={}
    for r in rows:
        key=tuple(r[d] for d in dimensions)
        entry=totals.setdefault(key,[0,0])
        entry[0]+=r["cases"]
        entry[1]+=r["population"]
    return [{**dict(zip(dimensions,k)),"cases":v[0],"population":v[1],
             "rate_per_100k":100000*v[0]/v[1]} for k,v in sorted(totals.items())]

def rate_ratio(rows):
    # Crude rate ratio, not a causal estimate. Uses independent disjoint strata.
    a={r["exposure"]:r for r in aggregate(rows,["exposure"])}
    if not {"yes","no"}<=a.keys() or not a["no"]["cases"] or not a["yes"]["cases"]:
        return None
    import math
    rr=a["yes"]["rate_per_100k"]/a["no"]["rate_per_100k"]
    se=math.sqrt(1/a["yes"]["cases"]+1/a["no"]["cases"])
    return {"rate_ratio":rr,"ci95_lower":math.exp(math.log(rr)-1.96*se),
            "ci95_upper":math.exp(math.log(rr)+1.96*se)}

def regional_rates(rows, threshold):
    if threshold<0:
        raise ValueError("invalid threshold")
    return [{**r,"high_risk":r["rate_per_100k"]>=threshold}
            for r in aggregate(rows,["area"])]
