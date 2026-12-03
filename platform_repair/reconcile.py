#!/usr/bin/env python3
"""Platform data reconciliation. External snapshots are READ ONLY; writes exist only for synthetic SQLite integration fixtures."""
import argparse
import hashlib
import json
import re
import sqlite3
from collections import Counter, defaultdict
from pathlib import Path

class Blocked(ValueError):
    pass

def need(condition, message):
    if not condition:
        raise Blocked(message)

def ident(s):
    need(isinstance(s, str) and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", s), "unsafe SQL identifier")
    return '"' + s + '"'

def json_value(value):
    if isinstance(value, str):
        try:
            return json.loads(value)
        except json.JSONDecodeError as exc:
            raise Blocked("invalid f_tables_data JSON") from exc
    return value

def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))

def digest(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()

PATIENT_FIELDS = (
    "f_patient_name", "f_patient_gender", "f_patient_age",
    "f_patient_telephon_number", "f_patient_certificate_type",
    "f_patient_certificate_number", "f_patient_career",
    "f_patient_address", "f_patient_domicile",
)
SOURCES = {
    "病例录入": "cases", "初筛阳性名单": "screening",
    "密接名单": "contacts", "次密名单": "secondary_contacts",
    "确诊名单": "confirmed", "开展流调": "investigations",
    "信息采集": "information_collection", "流调完成情况": "investigation_completed",
    "协查任务": None, # task master is NOT a shared case view
    "协查病例录入": "cooperation_cases", "本区协查": "local_assignments",
    "外区协查": "external_assignments", "协查病例流调": "cooperation_investigations",
}
SOURCES = {k:v for k,v in SOURCES.items() if v is not None}
FIXED_KNOWN = {"密接名单": "无症状感染者", "确诊名单": "确诊病例"}
CASE_TABLE = "ei_case_entry"
CASE_TYPE = "ei_case_type"
PATIENT = "ei_patients"
DISEASE = "ei_diseas"
TASK = "ei_investigative_task"
FK = {"f_patient_id":PATIENT, "f_disease_id":DISEASE,
      "f_case_type_id":CASE_TYPE, "f_investigative_task_id":TASK}
BAD_ENUM = ("是","否")
BASE_FIELDS = ("f_case_type","f_status",*FK)
# These are reported observations, NOT measured by this program or a live receipt.
REPORTED = {"case_type_descriptions_shifted":7,"case_type_yes":1595,"case_type_no":1605,
            "status_yes":847,"status_no":894,"triple_missing":4600,"dangling_task":2441,
            "inbound_headers":302,"outbound_headers":302,"inbound_details":1,"outbound_details":1}
DEFAULT_DIALECT = {"table":"table","kind":"typeId","parent":"relationTable",
                   "parent_key":"tableField","child_key":"relationField","fields":"fields",
                   "column":"field","label":"fieldName"}
def require_table(conn, name):
    ident(name)
    row=conn.execute("SELECT type FROM sqlite_master WHERE name=? AND type='table'",(name,)).fetchone()
    need(row is not None, "physical table missing: "+name)
    return {r[1] for r in conn.execute("PRAGMA table_info("+ident(name)+")")}

def require_cols(conn, table, columns):
    need(set(columns)<=require_table(conn,table),"physical columns missing: "+table)

def physical_pk(conn,table,column):
    require_cols(conn,table,[column])
    pk=[r[1] for r in conn.execute("PRAGMA table_info("+ident(table)+")") if r[5]]
    need(pk==[column],"single physical primary key required: "+table)

def parse_visual(raw, dialect=DEFAULT_DIALECT):
    # A specific source shape is required. No fallback to base_module_form or guessed labels.
    need(set(dialect)==set(DEFAULT_DIALECT) and all(isinstance(x,str) and x for x in dialect.values()), "explicit visual metadata dialect required")
    raw=json_value(raw)
    need(isinstance(raw,list) and raw,"f_tables_data must be a nonempty table list")
    tables={}
    for item in raw:
        need(isinstance(item,dict),"invalid visual table")
        table=item.get(dialect["table"]); ident(table)
        kind=str(item.get(dialect["kind"]))
        need(kind in ("0","1") and table not in tables,"unknown typeId or duplicate visual table")
        cols={}; labels=defaultdict(list)
        fields=json_value(item.get(dialect["fields"]))
        need(isinstance(fields,list) and fields,"missing visual field list")
        for f in fields:
            need(isinstance(f,dict),"invalid visual field")
            col=f.get(dialect["column"]); ident(col)
            label=f.get(dialect["label"])
            need(isinstance(label,str) and label.strip() and col not in cols,"unknown label or duplicate physical column")
            cols[col]=label;labels[label].append(col)
        parent=item.get(dialect["parent"]) or ""
        if kind=="0": ident(parent)
        else: need(not parent,"main table cannot have a parent")
        pk=item.get(dialect["parent_key"]) or None
        fk=item.get(dialect["child_key"]) or None
        if pk:ident(pk)
        if fk:ident(fk)
        tables[table]={"kind":kind,"columns":cols,"labels":dict(labels),"parent":parent,"parent_key":pk,"child_key":fk}
    main=[t for t,x in tables.items() if x["kind"]=="1"]
    need(len(main)==1,"one main table required")
    for t,x in tables.items():
        if x["kind"]=="0":
            need(x["parent"] in tables and x["parent"]!=t,"unknown child parent")
            need(x["child_key"] and x["parent_key"],"child/parent join keys not present in visual configuration")
            seen={t};p=x["parent"]
            while p!=main[0]:
                need(p in tables and p not in seen and tables[p]["kind"]=="0","invalid parent chain")
                seen.add(p);p=tables[p]["parent"]
    return {"main":main[0],"tables":tables}

def resolve_label(model,table,label):
    need(table in model["tables"],"unknown table in visual config")
    choices=model["tables"][table]["labels"].get(label,[])
    need(len(choices)==1,"missing or ambiguous visual label")
    return choices[0]

def load_models(conn,inventory,dialect=DEFAULT_DIALECT,visual_id_col="f_id"):
    # inventory must originate from a complete, authorized menu export; this checks coverage of that export.
    need(isinstance(inventory,list) and inventory,"menu inventory missing")
    require_cols(conn,"base_visual_dev",[visual_id_col,"f_tables_data"])
    models={}; seen=set()
    for item in inventory:
        need(isinstance(item,dict),"invalid menu")
        name=item.get("menu");model=item.get("model_id")
        need(isinstance(name,str) and name and name not in models and isinstance(model,str) and model,"invalid/duplicate menu")
        row=conn.execute("SELECT f_tables_data FROM base_visual_dev WHERE "+ident(visual_id_col)+"=?",(model,)).fetchall()
        need(len(row)==1,"missing or ambiguous visual model")
        parsed=parse_visual(row[0][0],dialect)
        for table,x in parsed["tables"].items():
            require_cols(conn,table,x["columns"])
            if x["kind"]=="0":
                require_cols(conn,table,[x["child_key"]])
                require_cols(conn,x["parent"],[x["parent_key"]])
        if name in SOURCES:need(parsed["main"]==CASE_TABLE,"shared case menu points to wrong table")
        models[name]={"model_id":model,**parsed};seen.add(model)
    return models

def count(conn,sql,args=()):
    return conn.execute(sql,args).fetchone()[0]

def blank(col,alias="c"):
    return "("+alias+"."+ident(col)+" IS NULL OR TRIM(CAST("+alias+"."+ident(col)+" AS TEXT))='')"

def child_audit(conn,model):
    main=model["main"];out=[]
    for table,x in model["tables"].items():
        if x["kind"]!="0":continue
        parent=x["parent"];pk=x["parent_key"];fk=x["child_key"]
        require_cols(conn,parent,[pk]);require_cols(conn,table,[fk])
        physical_pk(conn,parent,pk)
        P=ident(parent);C=ident(table);p=ident(pk);f=ident(fk)
        out.append({"parent_table":parent,"child_table":table,"parent_count":count(conn,"SELECT COUNT(*) FROM "+P),
                    "child_count":count(conn,"SELECT COUNT(*) FROM "+C),
                    "parents_without_children":count(conn,f"SELECT COUNT(*) FROM {P} p WHERE NOT EXISTS(SELECT 1 FROM {C} c WHERE c.{f}=p.{p})"),
                    "orphan_children":count(conn,f"SELECT COUNT(*) FROM {C} c WHERE NOT EXISTS(SELECT 1 FROM {P} p WHERE p.{p}=c.{f})")})
    return out

def audit(conn,contract):
    models=load_models(conn,contract["inventory"],contract.get("dialect",DEFAULT_DIALECT),contract.get("visual_id_col","f_id"))
    need(set(SOURCES)<=set(models),"not all twelve shared menus inventoried")
    physical_pk(conn,CASE_TABLE,"f_id")
    require_cols(conn,CASE_TABLE,BASE_FIELDS)
    require_cols(conn,CASE_TYPE,["f_id","f_casetype","f_casetype_description"])
    for table in set(FK.values()):physical_pk(conn,table,"f_id")
    c=ident(CASE_TABLE)
    stats={"physical_cases":count(conn,"SELECT COUNT(*) FROM "+c),
           "patient_master_count":count(conn,"SELECT COUNT(*) FROM "+ident(PATIENT))}
    for fld,prefix in (("f_case_type","case_type"),("f_status","status")):
        for value,suffix in (("是","yes"),("否","no")):
            stats[prefix+"_"+suffix]=count(conn,f"SELECT COUNT(*) FROM {c} WHERE {ident(fld)}=?",(value,))
    stats["triple_missing"]=count(conn,f"SELECT COUNT(*) FROM {c} c WHERE "+" AND ".join(blank(k) for k in ("f_patient_id","f_disease_id","f_case_type_id")))
    for fld,parent in FK.items():
        p=ident(parent);f=ident(fld)
        stats[fld+"_missing"]=count(conn,f"SELECT COUNT(*) FROM {c} c WHERE "+blank(fld))
        stats[fld+"_dangling"]=count(conn,f"SELECT COUNT(*) FROM {c} c WHERE NOT {blank(fld)} AND NOT EXISTS(SELECT 1 FROM {p} p WHERE p.f_id=c.{f})")
    stats["dangling_task"]=stats["f_investigative_task_id_dangling"]
    stats["case_type_name_id_mismatch"]=count(conn,f"SELECT COUNT(*) FROM {c} c JOIN {ident(CASE_TYPE)} d ON d.f_id=c.f_case_type_id WHERE c.f_case_type IS NULL OR c.f_case_type<>d.f_casetype")
    dict_rows=conn.execute("SELECT f_casetype,f_casetype_description FROM ei_case_type").fetchall()
    expected=contract.get("approved_descriptions")
    stats["dictionary_count"]=len(dict_rows)
    stats["dictionary_duplicate_names"]=sum(v-1 for v in Counter(r[0] for r in dict_rows).values())
    stats["case_type_descriptions_shifted"]=None
    if expected is not None:
        need(isinstance(expected,dict) and set(expected)=={r[0] for r in dict_rows} and all(isinstance(x,str) and x.strip() for x in expected.values()) and stats["dictionary_duplicate_names"]==0,"approved descriptions do not cover exact unique dictionary")
        stats["case_type_descriptions_shifted"]=sum(r[1]!=expected[r[0]] for r in dict_rows)
    children={name:child_audit(conn,models[name]) for name in ("应急物资入库单","应急物资出库单") if name in models}
    for name,prefix in (("应急物资入库单","inbound"),("应急物资出库单","outbound")):
        if name in children:
            direct=[x for x in children[name] if x["parent_table"]==models[name]["main"]]
            if len(direct)==1:
                stats[prefix+"_headers"]=direct[0]["parent_count"];stats[prefix+"_details"]=direct[0]["child_count"]
                stats[prefix+"_headers_without_details"]=direct[0]["parents_without_children"]
                stats[prefix+"_orphan_details"]=direct[0]["orphan_children"]
    dynamic=[name for name,x in models.items() if re.fullmatch(r"(?:mt|ct)[A-Za-z0-9_]*",x["main"],re.I)]
    shared=[name for name,x in models.items() if x["main"]==CASE_TABLE]
    return {"scope":"READ_ONLY_SNAPSHOT","menu_count":len(models),"dynamic_menu_count":len(dynamic),
            "shared_case_menu_count":len(shared),"dynamic_count_matches_reported":len(dynamic)==30,
            "shared_count_matches_reported":len(shared)==12,"all_twelve_shared":set(shared)==set(SOURCES),
            "models":{name:{"model_id":m["model_id"],"main_table":m["main"],"tables":m["tables"]} for name,m in models.items()},
            "counts":stats,"children":children,"reported_observations_not_live_receipts":REPORTED,
            "missing_V2_patient_fields":list(PATIENT_FIELDS),"production_accepted":False}

def lookup_id(conn,table,key,value):
    require_cols(conn,table,["f_id",key])
    rows=conn.execute(f"SELECT f_id FROM {ident(table)} WHERE {ident(key)}=?",(value,)).fetchall()
    need(len(rows)==1,"missing or ambiguous reference in "+table)
    return rows[0][0]

def group_claims(conn,models,claims,rules,approved_mapping):
    # Mapping is approved outside this library; never infer by name, position or source_case_id.
    need(set(rules)==set(SOURCES),"all twelve actual view predicates must be supplied")
    need(isinstance(approved_mapping,dict),"approved physical identity map missing")
    for name,r in rules.items():
        need(isinstance(r,dict) and r.get("kind") in ("fixed","unfiltered") and isinstance(r.get("evidence"),str) and r["evidence"].strip(),"missing predicate evidence")
        if name in FIXED_KNOWN:need(r["kind"]=="fixed" and r.get("value")==FIXED_KNOWN[name],"fixed case type mismatch")
        if r["kind"]=="fixed":need(isinstance(r.get("value"),str) and r["value"].strip() and r["value"] not in BAD_ENUM,"invalid fixed classification")
        else:need(r.get("value") is None,"unfiltered view cannot assign a case type")
    out={}; seen=set()
    for claim in claims:
        menu=claim.get("menu");source=claim.get("source");sid=claim.get("source_id");physical=claim.get("physical_id")
        need(menu in SOURCES and source==SOURCES[menu] and models[menu]["main"]==CASE_TABLE and isinstance(sid,str) and sid,"invalid source/menu/table contract")
        key=source+":"+sid
        need(key not in seen and approved_mapping.get(key)==physical and isinstance(physical,str) and physical,"missing approved stable row mapping or duplicate claim")
        seen.add(key)
        need(count(conn,"SELECT COUNT(*) FROM ei_case_entry WHERE f_id=?",(physical,))==1,"physical case not found")
        current=out.setdefault(physical,{"sources":[],"fixed":None})
        current["sources"].append((menu,source,sid))
        rule=rules[menu]
        if rule["kind"]=="fixed":
            v=rule["value"];type_id=lookup_id(conn,CASE_TYPE,"f_casetype",v)
            pair=(v,type_id)
            need(current["fixed"] in (None,pair),"conflicting view classifications for one physical case; no insert or overwrite")
            current["fixed"]=pair
    return out

def read_v2(root):
    # Only read file-backed canonical demo data. No names or actual patient credentials.
    folder=Path(root)/"演示数据"/"关联修复版_V2_仅演示"/"JSON"
    def read(name):
        raw=json.loads((folder/(name+".json")).read_text(encoding="utf-8"))
        cols=raw["columns"];rows=raw["rows"]
        need(len(cols)==len(set(cols)) and all(len(r)==len(cols) for r in rows),"malformed canonical V2")
        data=[dict(zip(cols,r)) for r in rows]
        need(all(r.get("data_class")=="SYNTHETIC_DEMO_ONLY" and isinstance(r.get("id"),str) and r["id"].startswith("DEMO-") for r in data),"not isolated V2 data")
        need(len({r["id"] for r in data})==len(data),"duplicate V2 ID")
        return data
    cases=read("cases");patients=read("patients")
    physical_claims=[]
    for menu,source in SOURCES.items():
        rows=read(source)
        physical_claims.append({"menu":menu,"source":source,"rows":len(rows),
            "explicit_physical_mapping_required":True,
            "source_case_is_not_contact_identity":source in ("contacts","secondary_contacts")})
    need(not any(set(PATIENT_FIELDS)&set(p) for p in patients),"V2 patient schema changed; reevaluate")
    return {"scope":"V2_SYNTHETIC_SOURCE_INVENTORY","cases":len(cases),"patients":len(patients),
            "source_tables":physical_claims,"patient_platform_fields_absent":list(PATIENT_FIELDS),
            "allow_new_patient":False,"allow_per_menu_case_insert":False,"production_accepted":False}

def snapshot_rows(conn,table,pk,fields,ids):
    physical_pk(conn,table,pk);require_cols(conn,table,fields)
    out={}
    for rid in ids:
        row=conn.execute("SELECT "+",".join(map(ident,fields))+" FROM "+ident(table)+" WHERE "+ident(pk)+"=?",(rid,)).fetchone()
        need(row is not None,"approved existing row missing")
        out[rid]=dict(zip(fields,row))
    return out

def update_op(table,pk,rid,before,after):
    need(set(before)==set(after) and before!=after,"invalid update delta")
    return {"kind":"update","table":table,"pk":pk,"id":rid,"before":before,"after":after}

def plan_demo(conn,contract,approvals):
    # Only called on a generated in-memory DEMO fixture. Never exposed as external write CLI.
    need(contract.get("environment")=="SYNTHETIC_FIXTURE" and approvals.get("scope")=="SYNTHETIC_FIXTURE","writes limited to generated fixture")
    models=load_models(conn,contract["inventory"],contract.get("dialect",DEFAULT_DIALECT))
    before=audit(conn,contract);need(before["all_twelve_shared"] and before["dynamic_count_matches_reported"],"incomplete synthetic inventory")
    need(before["counts"]["dictionary_duplicate_names"]==0,"duplicate dictionary")
    grouped=group_claims(conn,models,approvals["view_claims"],contract["view_rules"],approvals["source_map"])
    ops=[]
    for name,desc in contract["approved_descriptions"].items():
        rid=lookup_id(conn,CASE_TYPE,"f_casetype",name)
        old=snapshot_rows(conn,CASE_TYPE,"f_id",["f_casetype_description"],[rid])[rid]
        new={"f_casetype_description":desc}
        if old!=new:ops.append(update_op(CASE_TYPE,"f_id",rid,old,new))
    rows=approvals["case_rows"]
    need(isinstance(rows,list) and len({r["id"] for r in rows})==len(rows),"duplicate case approval")
    patient_map=approvals["patient_token_map"]
    need(len(set(patient_map.values()))==len(patient_map),"patient token mapping not one-to-one")
    require_cols(conn,PATIENT,PATIENT_FIELDS)
    allowed=set(contract["allowed_status"])
    need(allowed and not allowed.intersection(BAD_ENUM),"invalid status dictionary")
    for entry in rows:
        rid=entry["id"];token=entry["patient_token"]
        need(rid.startswith("DEMO-") and token.startswith("DEMO-") and token in patient_map,"missing approved patient token map")
        pid=patient_map[token];need(pid.startswith("DEMO-"),"nonfixture patient")
        pat=snapshot_rows(conn,PATIENT,"f_id",PATIENT_FIELDS,[pid])[pid]
        did=entry["disease_id"];need(did.startswith("DEMO-"),"nonfixture disease")
        need(count(conn,"SELECT COUNT(*) FROM ei_diseas WHERE f_id=?",(did,))==1,"disease does not exist")
        label=entry["case_type"];need(label not in BAD_ENUM,"display-only case type")
        type_id=lookup_id(conn,CASE_TYPE,"f_casetype",label)
        if rid in grouped and grouped[rid]["fixed"] is not None:
            need(grouped[rid]["fixed"]==(label,type_id),"case approval conflicts with fixed view")
        status=entry["status"];need(status in allowed,"status not authorized")
        task=entry.get("task_id")
        if task is not None:need(task.startswith("DEMO-") and count(conn,"SELECT COUNT(*) FROM ei_investigative_task WHERE f_id=?",(task,))==1,"missing stable task")
        new={"f_patient_id":pid,"f_disease_id":did,"f_case_type_id":type_id,"f_case_type":label,"f_status":status,"f_investigative_task_id":task,**pat}
        old=snapshot_rows(conn,CASE_TABLE,"f_id",list(new),[rid])[rid]
        need(old["f_patient_id"] in (None,"",pid),"existing patient conflict")
        need(old["f_disease_id"] in (None,"",did),"existing disease conflict")
        # Existing valid nonempty references are never silently replaced.
        for fk,table in FK.items():
            prior=old[fk]
            if prior not in (None,"",new[fk]) and count(conn,f"SELECT COUNT(*) FROM {ident(table)} WHERE f_id=?",(prior,)):
                raise Blocked("existing valid reference conflicts with approved repair")
        if old!=new:ops.append(update_op(CASE_TABLE,"f_id",rid,old,new))
    need(set(grouped)<=set(r["id"] for r in rows),"unapproved view target")
    for menu,entries in approvals["order_details"].items():
        need(menu in ("应急物资入库单","应急物资出库单"),"unexpected order source")
        model=models[menu]
        children=[(k,v) for k,v in model["tables"].items() if v["kind"]=="0" and v["parent"]==model["main"]]
        need(len(children)==1,"ambiguous detail table")
        table,x=children[0];parent=x["parent"];pkey=x["parent_key"];fk=x["child_key"]
        qty=resolve_label(model,table,"数量");mat=resolve_label(model,table,"物资ID")
        physical_pk(conn,table,"f_id");physical_pk(conn,parent,pkey)
        require_cols(conn,table,[fk,qty,mat])
        seen=set()
        for r in entries:
            rid=r["id"];pid=r["parent_id"];mid=r["material_id"]
            need(all(isinstance(k,str) and k.startswith("DEMO-") for k in (rid,pid,mid)) and rid not in seen and isinstance(r["qty"],int) and r["qty"]>0,"invalid approved detail")
            seen.add(rid)
            need(count(conn,f"SELECT COUNT(*) FROM {ident(parent)} WHERE {ident(pkey)}=?",(pid,))==1,"unknown order parent")
            need(count(conn,"SELECT COUNT(*) FROM demo_material WHERE f_id=?",(mid,))==1,"unknown fixture material")
            after={fk:pid,qty:r["qty"],mat:mid}
            existing=conn.execute("SELECT "+",".join(map(ident,after))+" FROM "+ident(table)+" WHERE f_id=?",(rid,)).fetchone()
            if existing is None:ops.append({"kind":"insert","table":table,"pk":"f_id","id":rid,"after":after})
            else:need(dict(zip(after,existing))==after,"existing detail conflicts; no blind overwrite")
    keys=[(o["table"],o["id"]) for o in ops];need(len(keys)==len(set(keys)),"duplicate physical operation")
    return ops

def apply_demo(conn,ops,contract,fail_after=None):
    # Actual transaction + CAS. No arbitrary production executor. No PII or row payloads in returned receipt.
    need(contract.get("environment")=="SYNTHETIC_FIXTURE" and conn.execute("PRAGMA database_list").fetchone()[2]=="","in-memory synthetic fixture required")
    need(conn.execute("SELECT value FROM demo_marker WHERE name='scope'").fetchone()==("SYNTHETIC_FIXTURE",),"fixture marker missing")
    need(not conn.in_transaction,"unexpected open transaction")
    conn.execute("BEGIN IMMEDIATE")
    try:
        for i,o in enumerate(ops):
            table=o["table"];pk=o["pk"];rid=o["id"];after=o["after"]
            need(rid.startswith("DEMO-") and table!=PATIENT,"no patient insert/update or non-demo target")
            physical_pk(conn,table,pk);require_cols(conn,table,after)
            fields=list(after);qtable=ident(table);qpk=ident(pk)
            if o["kind"]=="update":
                before=o["before"];need(set(before)==set(after),"invalid before-image")
                pred=" AND ".join(ident(k)+" IS ?" for k in fields)
                sql="UPDATE "+qtable+" SET "+",".join(ident(k)+"=?" for k in fields)+" WHERE "+qpk+"=? AND "+pred
                cur=conn.execute(sql,tuple(after[k] for k in fields)+(rid,)+tuple(before[k] for k in fields))
                need(cur.rowcount==1,"stale before-image; rollback")
            elif o["kind"]=="insert":
                need(count(conn,f"SELECT COUNT(*) FROM {qtable} WHERE {qpk}=?",(rid,))==0,"duplicate insert; rollback")
                conn.execute("INSERT INTO "+qtable+" ("+",".join(map(ident,[pk,*fields]))+") VALUES ("+",".join("?" for _ in range(len(fields)+1))+")",(rid,*[after[k] for k in fields]))
            else:raise Blocked("unknown operation")
            need(snapshot_rows(conn,table,pk,fields,[rid])[rid]==after,"post-write verification failed")
            if fail_after is not None and i+1==fail_after:raise Blocked("injected transaction fault")
        # Verify the whole repaired domain while transaction is still open.
        verified=audit(conn,contract)["counts"]
        for key in ("case_type_yes","case_type_no","status_yes","status_no","triple_missing","dangling_task","case_type_name_id_mismatch","case_type_descriptions_shifted","inbound_headers_without_details","outbound_headers_without_details","inbound_orphan_details","outbound_orphan_details","f_patient_id_missing","f_disease_id_missing","f_case_type_id_missing","f_patient_id_dangling","f_disease_id_dangling","f_case_type_id_dangling"):
            need(verified.get(key)==0,"post-apply gate failed: "+key)
        conn.commit()
    except BaseException:
        conn.rollback();raise
    return {"scope":"SYNTHETIC_FIXTURE","committed_operations":len(ops),"counts":verified,"production_accepted":False}

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    p=ap.add_subparsers(dest="cmd",required=True)
    a=p.add_parser("audit");a.add_argument("--snapshot",required=True);a.add_argument("--contract",required=True)
    v=p.add_parser("v2-inventory");v.add_argument("--root",default=".")
    args=ap.parse_args()
    if args.cmd=="audit":
        contract=json.loads(Path(args.contract).read_text(encoding="utf-8"))
        conn=sqlite3.connect(Path(args.snapshot).resolve().as_uri()+"?mode=ro",uri=True)
        try:
            conn.execute("PRAGMA query_only=ON")
            report=audit(conn,contract)
        finally:conn.close()
    else:report=read_v2(args.root)
    print(json.dumps(report,ensure_ascii=False,indent=2))
if __name__=="__main__":
    main()
