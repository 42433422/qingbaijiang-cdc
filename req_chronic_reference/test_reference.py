import csv
import json
import os
import sqlite3
from pathlib import Path
import pytest
from core import FIELDS,init,configure,run_import,filtered,aggregate,rate_ratio,regional_rates,history,tick
from backup import Vault
from models import train,association,ALGORITHMS

def write(path,rows):
    with path.open("w",newline="") as f:
        w=csv.DictWriter(f,fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)

def observations():
    return [dict(area=area,date=f"2026-{month:02d}-01",age_group="40-49",
                 disease="synthetic",factor="synthetic_factor",exposure=e,
                 cases=month+(2 if e=="yes" else 1),population=1000)
            for month in range(1,13) for area in ("A","B","C") for e in ("yes","no")]

@pytest.fixture
def workspace(tmp_path):
    path=tmp_path/"data.sqlite"
    init(path)
    f=tmp_path/"sample.csv"
    write(f,observations())
    configure(path,"n","national",f,"csv",{k:k for k in FIELDS},60)
    return path,f

def test_import_and_reconciliation(workspace):
    p,f=workspace
    assert tick(p)[0]["stored"]==72
    assert tick(p)==[]
    assert run_import(p,"n")["status"]=="success"
    rows=filtered(p,"n","synthetic","synthetic_factor")
    assert len(rows)==72
    assert len(aggregate(rows,["date"]))==12
    assert rate_ratio(rows)["rate_ratio"]>1
    assert len(regional_rates(rows,100))==3
    write(f,[observations()[0]]*2)
    assert run_import(p,"n")["status"]=="failed"
    assert len(filtered(p,"n","synthetic","synthetic_factor"))==72
    assert history(p)[0]["status"]=="failed"

def test_json_mapping(tmp_path):
    p=tmp_path/"data.sqlite"; init(p)
    f=tmp_path/"export.json"
    f.write_text(json.dumps([{k+"x":v for k,v in observations()[0].items()}]))
    configure(p,"ehr","ehr",f,"json",{k:k+"x" for k in FIELDS})
    assert run_import(p,"ehr")["stored"]==1

def test_encrypted_chain_and_drill(workspace,tmp_path):
    p,f=workspace
    run_import(p,"n")
    key=os.urandom(32)
    vault=Vault(tmp_path/"vault",key)
    remote=tmp_path/"remote";remote.mkdir()
    full=vault.backup(p,"full","test-site",remote)
    assert full["status"]=="success"
    assert full["replica_status"]=="verified_copy"
    rows=observations(); rows[0]["cases"]=50;write(f,rows);run_import(p,"n")
    inc=vault.backup(p,"incremental","test-site",remote)
    diff=vault.backup(p,"differential","test-site",remote)
    assert inc["status"]==diff["status"]=="success"
    assert vault.reconstruct(inc["id"])==vault.reconstruct(diff["id"])
    target=tmp_path/"restored.sqlite"
    assert vault.drill(diff["id"],target,60,3600)["status"]=="success"
    assert next(r for r in filtered(target,"n","synthetic","synthetic_factor") if r["area"]=="A" and r["date"]=="2026-01-01" and r["exposure"]=="yes")["cases"]==50
    assert (remote/(full["id"]+".enc")).exists()
    blob=vault.path(inc["id"])
    original=blob.read_bytes();blob.write_bytes(original[:-1]+bytes([original[-1]^1]))
    with pytest.raises(Exception):
        vault.reconstruct(inc["id"])
    with pytest.raises(Exception):
        Vault(tmp_path/"vault",os.urandom(32)).reconstruct(full["id"])

def test_backup_retry(workspace,tmp_path):
    p,_=workspace
    vault=Vault(tmp_path/"vault",os.urandom(32))
    vault.plan("i","incremental","daily")
    assert vault.tick(p)[0]["status"]=="failed"
    assert vault.tick(p)==[]
    vault.plan("f","full","weekly")
    assert vault.tick(p)[0]["status"]=="success"
    assert vault.list("jobs")[0]["kind"]=="full"

@pytest.mark.parametrize("algorithm",ALGORITHMS)
def test_six_algorithms(algorithm):
    result,metrics=train(observations(),algorithm,window=3,iterations=5)
    assert metrics["train"]>0 and metrics["test"]==len(result)>0
    assert result.date.min()==metrics["holdout_start"]
    assert result.predicted.notna().all()
    assert metrics["mae"]>=0

def test_association():
    rows=observations()
    other=[{**r,"factor":"other","cases":r["cases"]*2} for r in rows]
    corr=association(rows+other)
    assert corr.shape==(2,2)
    assert corr.loc["other","synthetic_factor"]==pytest.approx(1)
