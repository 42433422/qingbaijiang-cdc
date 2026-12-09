"""Encrypted, integrity-checked SQLite snapshots and block deltas."""
import base64
import hashlib
import json
import os
import sqlite3
import tempfile
import uuid
from pathlib import Path
from datetime import datetime, timedelta, timezone
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from core import db, now

BLOCK=4096
LIMIT=64*1024*1024
AAD=b"cdc-reference-backup-v1"

def key_from_env():
    key=base64.b64decode(os.environ["CDC_BACKUP_KEY"],validate=True)
    if len(key)!=32:
        raise ValueError("AES-256 requires a 32-byte base64 key")
    return key

def sha(data):
    return hashlib.sha256(data).hexdigest()

def atomic(path,data):
    path=Path(path)
    path.parent.mkdir(parents=True,exist_ok=True)
    f=tempfile.NamedTemporaryFile(dir=path.parent,delete=False)
    try:
        with f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(f.name,path)
    finally:
        Path(f.name).unlink(missing_ok=True)

class Vault:
    def __init__(self,root,key):
        self.root=Path(root)
        self.root.mkdir(parents=True,exist_ok=True)
        self.catalog=self.root/"catalog.sqlite"
        self.aes=AESGCM(key)
        with db(self.catalog) as c:
            c.executescript("""
            CREATE TABLE IF NOT EXISTS jobs(
                id TEXT PRIMARY KEY, kind TEXT, started TEXT, finished TEXT,
                status TEXT, parent TEXT, digest TEXT, replica_site TEXT, replica_status TEXT,
                message TEXT);
            CREATE TABLE IF NOT EXISTS drills(
                id TEXT PRIMARY KEY, backup_id TEXT, started TEXT, finished TEXT,
                status TEXT, rto_seconds REAL, rpo_seconds REAL, rto_target REAL,
                rpo_target REAL, message TEXT);
            CREATE TABLE IF NOT EXISTS plans(
                id TEXT PRIMARY KEY, kind TEXT, period TEXT, next_due TEXT,
                enabled INTEGER, site TEXT, replica_dir TEXT);
            """)
    def path(self,id):
        return self.root/(str(uuid.UUID(id))+".enc")
    def decode(self,id):
        blob=self.path(id).read_bytes()
        payload=json.loads(self.aes.decrypt(blob[:12],blob[12:],AAD))
        if payload["id"]!=id or not 0<payload["size"]<=LIMIT:
            raise ValueError("invalid backup metadata")
        return payload
    def reconstruct(self,id,seen=None):
        seen=set() if seen is None else seen
        if id in seen or len(seen)>=128:
            raise ValueError("invalid backup chain")
        seen.add(id)
        p=self.decode(id)
        parent=p["parent"]
        if p["kind"]=="full":
            if parent is not None:
                raise ValueError("full backup has a parent")
            data=bytearray(p["size"])
        else:
            if not parent:
                raise ValueError("delta missing parent")
            data=bytearray(self.reconstruct(parent,seen))
            data=data[:p["size"]]+bytearray(max(0,p["size"]-len(data)))
        for i,b in p["blocks"]:
            b=base64.b64decode(b,validate=True)
            if not 0<=i*BLOCK<p["size"] or len(b)!=min(BLOCK,p["size"]-i*BLOCK):
                raise ValueError("invalid block")
            data[i*BLOCK:i*BLOCK+len(b)]=b
        if sha(data)!=p["digest"]:
            raise ValueError("snapshot digest mismatch")
        return bytes(data)
    def snapshot(self,path):
        with tempfile.TemporaryDirectory() as d:
            target=Path(d)/"snapshot.sqlite"
            # Open only an existing SQLite database, never create an empty substitute.
            src=sqlite3.connect(Path(path).resolve().as_uri()+"?mode=ro",uri=True)
            dst=sqlite3.connect(target)
            try:
                src.backup(dst)
                if dst.execute("PRAGMA integrity_check").fetchone()[0]!="ok":
                    raise ValueError("invalid snapshot")
            finally:
                src.close()
                dst.close()
            if target.stat().st_size>LIMIT:
                raise ValueError("reference snapshot exceeds 64 MiB")
            return target.read_bytes()
    def backup(self,path,kind,site="",replica_dir=None):
        if kind not in ("full","incremental","differential"):
            raise ValueError("unknown backup type")
        if bool(site)!=bool(replica_dir):
            raise ValueError("site and replica directory must be configured together")
        id=str(uuid.uuid4())
        started=now()
        parent=None
        digest=""
        replica="not_configured"
        with db(self.catalog) as c:
            c.execute("BEGIN IMMEDIATE")
            try:
                data=self.snapshot(path)
                if kind!="full":
                    clause=" AND kind='full'" if kind=="differential" else ""
                    row=c.execute("SELECT id FROM jobs WHERE status='success'"+clause+
                                  " ORDER BY finished DESC,rowid DESC LIMIT 1").fetchone()
                    if not row:
                        raise ValueError("full backup required first")
                    parent=row[0]
                    before=self.reconstruct(parent)
                else:
                    before=b""
                blocks=[]
                for offset in range(0,len(data),BLOCK):
                    part=data[offset:offset+BLOCK]
                    if kind=="full" or part!=before[offset:offset+BLOCK]:
                        blocks.append([offset//BLOCK,base64.b64encode(part).decode()])
                digest=sha(data)
                payload={"id":id,"kind":kind,"parent":parent,"size":len(data),
                         "digest":digest,"created":started,"blocks":blocks}
                nonce=os.urandom(12)
                blob=nonce+self.aes.encrypt(nonce,json.dumps(payload).encode(),AAD)
                atomic(self.path(id),blob)
                if self.reconstruct(id)!=data:
                    raise ValueError("backup read-back failed")
                status,msg="success","snapshot verified"
                if site:
                    try:
                        dest=Path(replica_dir).resolve()
                        if dest==self.root.resolve() or not dest.is_dir():
                            raise ValueError("replica destination unavailable or same directory")
                        # Replicate the entire chain to make a delta recoverable at the replica.
                        item=id
                        while item:
                            content=self.path(item).read_bytes()
                            p=dest/(item+".enc")
                            atomic(p,content)
                            if sha(p.read_bytes())!=sha(content):
                                raise ValueError("replica digest mismatch")
                            item=self.decode(item)["parent"]
                        replica="verified_copy"
                    except Exception as e:
                        replica="failed"
                        msg+="; replica "+type(e).__name__
            except Exception as e:
                status,msg="failed",type(e).__name__
                self.path(id).unlink(missing_ok=True)
            c.execute("INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?,?,?)",
                      (id,kind,started,now(),status,parent,digest,site,replica,msg))
        return {"id":id,"status":status,"replica_status":replica,"message":msg}
    def drill(self,id,target,rto_target,rpo_target):
        if rto_target<=0 or rpo_target<=0:
            raise ValueError("targets must be positive seconds")
        target=Path(target)
        if target.exists():
            raise ValueError("restore drill requires a new destination")
        started=datetime.now(timezone.utc)
        rpo=None
        try:
            payload=self.decode(id)
            rpo=(started-datetime.fromisoformat(payload["created"])).total_seconds()
            data=self.reconstruct(id)
            target.parent.mkdir(parents=True,exist_ok=True)
            # Exclusive creation: never overwrite a live database.
            with target.open("xb") as f:
                f.write(data)
            with db(target) as c:
                if c.execute("PRAGMA integrity_check").fetchone()[0]!="ok":
                    raise ValueError("restore integrity failed")
                c.execute("SELECT count(*) FROM records").fetchone()
            status,msg="success","decrypt, replay, digest, database integrity and query verified"
        except Exception as e:
            status,msg="failed",type(e).__name__
        end=datetime.now(timezone.utc)
        elapsed=(end-started).total_seconds()
        if status=="success" and (elapsed>rto_target or rpo>rpo_target):
            status,msg="target_missed","restore succeeded but target missed"
        result={"status":status,"rto_seconds":elapsed,"rpo_seconds":rpo,"message":msg}
        with db(self.catalog) as c:
            c.execute("INSERT INTO drills VALUES(?,?,?,?,?,?,?,?,?,?)",
                      (str(uuid.uuid4()),id,started.isoformat(),end.isoformat(),status,
                       elapsed,rpo,rto_target,rpo_target,msg))
        return result
    def plan(self,id,kind,period,enabled=True,site="",replica_dir=""):
        if kind not in ("full","incremental","differential") or period not in ("daily","weekly","monthly"):
            raise ValueError("invalid backup plan")
        if bool(site)!=bool(replica_dir):
            raise ValueError("site and destination must both be configured")
        with db(self.catalog) as c:
            c.execute("INSERT OR REPLACE INTO plans VALUES(?,?,?,?,?,?,?)",
                      (id,kind,period,now(),int(enabled),site,replica_dir))
    def list(self,table):
        if table not in ("jobs","drills","plans"):
            raise ValueError("invalid table")
        with db(self.catalog) as c:
            return [dict(r) for r in c.execute("SELECT * FROM "+table+" ORDER BY rowid DESC")]
    def tick(self,path):
        import calendar
        results=[]
        # Separate lock database serializes scheduler instances (manual backups also serialize catalog).
        with db(self.root/"scheduler.sqlite") as lock:
            lock.execute("BEGIN IMMEDIATE")
            for p in self.list("plans"):
                if not p["enabled"] or p["next_due"]>now():
                    continue
                r=self.backup(path,p["kind"],p["site"],p["replica_dir"] or None)
                results.append(r)
                t=datetime.now(timezone.utc)
                if r["status"]!="success" or r["replica_status"]=="failed":
                    t+=timedelta(minutes=5)
                elif p["period"]=="monthly":
                    y,m=t.year+(t.month==12),t.month%12+1
                    t=t.replace(year=y,month=m,day=min(t.day,calendar.monthrange(y,m)[1]))
                else:
                    t+=timedelta(days=1 if p["period"]=="daily" else 7)
                with db(self.catalog) as c:
                    c.execute("UPDATE plans SET next_due=? WHERE id=?",(t.isoformat(timespec="seconds"),p["id"]))
        return results
