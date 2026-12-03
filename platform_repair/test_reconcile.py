import copy
import json
import sqlite3
import unittest
from pathlib import Path
from reconcile import *

def meta(table,cols,kind=1,parent="",pk=None,fk=None):
    return {"table":table,"typeId":kind,"relationTable":parent,"tableField":pk,"relationField":fk,
            "fields":[{"field":k,"fieldName":v} for k,v in cols.items()]}

def fixture():
    c=sqlite3.connect(":memory:")
    c.execute("PRAGMA foreign_keys=ON")
    c.executescript("""
    CREATE TABLE demo_marker(name TEXT PRIMARY KEY,value TEXT);
    INSERT INTO demo_marker VALUES('scope','SYNTHETIC_FIXTURE');
    CREATE TABLE base_visual_dev(f_id TEXT PRIMARY KEY,f_tables_data TEXT);
    CREATE TABLE base_module_form(f_id TEXT PRIMARY KEY);
    CREATE TABLE ei_case_type(f_id TEXT PRIMARY KEY,f_casetype TEXT,f_casetype_description TEXT);
    CREATE TABLE ei_diseas(f_id TEXT PRIMARY KEY);
    CREATE TABLE ei_investigative_task(f_id TEXT PRIMARY KEY);
    CREATE TABLE demo_material(f_id TEXT PRIMARY KEY);
    """)
    patient_defs=",".join(ident(x)+" TEXT" for x in PATIENT_FIELDS)
    c.execute("CREATE TABLE ei_patients(f_id TEXT PRIMARY KEY,"+patient_defs+")")
    c.execute("CREATE TABLE ei_case_entry(f_id TEXT PRIMARY KEY,"+",".join(ident(x)+" TEXT" for x in BASE_FIELDS)+","+patient_defs+")")
    names=["无症状感染者","确诊病例","DEMO-类型3","DEMO-类型4","DEMO-类型5","DEMO-类型6","DEMO-类型7"]
    descriptions={n:"DEMO-DESC-"+str(i) for i,n in enumerate(names)}
    for i,n in enumerate(names):
        c.execute("INSERT INTO ei_case_type VALUES(?,?,?)",("DEMO-T"+str(i),n,descriptions[names[(i+1)%7]]))
    for table,rid in (("ei_diseas","DEMO-D1"),("ei_investigative_task","DEMO-TASK1"),("demo_material","DEMO-MAT1")):
        c.execute("INSERT INTO "+table+" VALUES(?)",(rid,))
    patient_map={}
    for i in range(2600):
        pid="DEMO-P"+str(i);token="DEMO-TOKEN"+str(i);patient_map[token]=pid
        c.execute("INSERT INTO ei_patients VALUES("+",".join("?" for _ in range(10))+")",(pid,*["DEMO-VALUE-"+str(i)+"-"+str(j) for j in range(9)]))
    menu=[]
    def add(name,model,tables):
        c.execute("INSERT INTO base_visual_dev VALUES(?,?)",(model,json.dumps(tables,ensure_ascii=False)))
        menu.append({"menu":name,"model_id":model})
    for i,name in enumerate(SOURCES):
        add(name,"DEMO-MODEL-S"+str(i),[meta(CASE_TABLE,{"f_id":"主键","f_case_type":"病例类型","f_status":"状态","f_case_type_id":"病例类型ID"})])
    for i in range(30):
        main="mtDemo"+str(i)
        c.execute("CREATE TABLE "+main+"(f_id TEXT PRIMARY KEY,inputField2478f2 TEXT)")
        cols={"f_id":"主键","inputField2478f2":"演示字段"}
        if i<2:
            child="ctDemo"+str(i)
            c.execute("CREATE TABLE "+child+"(f_id TEXT PRIMARY KEY,parentRef TEXT,inputFieldqty INTEGER,inputFieldmat TEXT,FOREIGN KEY(parentRef) REFERENCES "+main+"(f_id))")
            for j in range(302):c.execute("INSERT INTO "+main+" VALUES(?,?)",("DEMO-ORDER"+str(i)+"-"+str(j),"DEMO"))
            c.execute("INSERT INTO "+child+" VALUES(?,?,?,?)",("DEMO-LINE"+str(i)+"-0","DEMO-ORDER"+str(i)+"-0",1,"DEMO-MAT1"))
            add(["应急物资入库单","应急物资出库单"][i],"DEMO-MODEL-D"+str(i),[meta(main,cols),meta(child,{"f_id":"明细主键","parentRef":"父键","inputFieldqty":"数量","inputFieldmat":"物资ID"},0,main,"f_id","parentRef")])
        else:add("DEMO-动态菜单"+str(i),"DEMO-MODEL-D"+str(i),[meta(main,cols)])
    for item in menu[:9]:c.execute("INSERT INTO base_module_form VALUES(?)",(item["model_id"],))
    approvals={"scope":"SYNTHETIC_FIXTURE","case_rows":[],"patient_token_map":patient_map,"view_claims":[],"source_map":{},"order_details":{}}
    # Same reported sizes, fully invented fixture IDs and approved synthetic classifications.
    for i in range(4600):
        rid="DEMO-CASE"+str(i)
        typ="是" if i<1595 else "否" if i<3200 else names[1]
        status="是" if i<847 else "否" if i<1741 else "DEMO-已完成"
        task="DEMO-MISSING"+str(i) if i<2441 else None
        c.execute("INSERT INTO ei_case_entry(f_id,f_case_type,f_status,f_investigative_task_id) VALUES(?,?,?,?)",(rid,typ,status,task))
        approvals["case_rows"].append({"id":rid,"patient_token":"DEMO-TOKEN"+str(i%2600),"disease_id":"DEMO-D1","case_type":names[0] if i==0 else names[1],"status":"DEMO-已完成","task_id":"DEMO-TASK1" if i<2441 else None})
    rules={k:{"kind":"unfiltered","evidence":"SYNTHETIC_TEST_PREDICATE"} for k in SOURCES}
    for k,v in FIXED_KNOWN.items():rules[k]={"kind":"fixed","value":v,"evidence":"SYNTHETIC_TEST_PREDICATE"}
    for view_menu,source,sid,rid in [("病例录入","cases","DEMO-S1","DEMO-CASE0"),("密接名单","contacts","DEMO-S2","DEMO-CASE0"),("病例录入","cases","DEMO-S3","DEMO-CASE1"),("确诊名单","confirmed","DEMO-S4","DEMO-CASE1")]:
        approvals["view_claims"].append({"menu":view_menu,"source":source,"source_id":sid,"physical_id":rid})
        approvals["source_map"][source+":"+sid]=rid
    for i,menu_name in enumerate(("应急物资入库单","应急物资出库单")):
        approvals["order_details"][menu_name]=[{"id":"DEMO-LINE"+str(i)+"-"+str(j),"parent_id":"DEMO-ORDER"+str(i)+"-"+str(j),"material_id":"DEMO-MAT1","qty":1} for j in range(302)]
    contract={"environment":"SYNTHETIC_FIXTURE","inventory":menu,"approved_descriptions":descriptions,"view_rules":rules,"allowed_status":["DEMO-已完成"]}
    c.commit()
    return c,contract,approvals

class RepairTests(unittest.TestCase):
    def test_full_transaction_and_replay(self):
        c,k,a=fixture()
        try:
            before=audit(c,k)
            self.assertEqual(before["dynamic_menu_count"],30)
            self.assertEqual(before["shared_case_menu_count"],12)
            self.assertEqual(count(c,"SELECT COUNT(*) FROM base_module_form"),9)
            self.assertEqual(before["counts"]["patient_master_count"],2600)
            for fld,n in REPORTED.items():self.assertEqual(before["counts"][fld],n,fld)
            self.assertEqual(before["counts"]["inbound_headers_without_details"],301)
            self.assertEqual(before["counts"]["outbound_headers_without_details"],301)
            ops=plan_demo(c,k,a)
            self.assertEqual(len(ops),7+4600+602)
            receipt=apply_demo(c,ops,k)
            after=audit(c,k)["counts"]
            self.assertEqual(after["patient_master_count"],2600)
            self.assertEqual(after["physical_cases"],4600)
            self.assertEqual(after["inbound_details"],302)
            self.assertEqual(after["outbound_details"],302)
            self.assertEqual(after["inbound_headers"],302)
            self.assertEqual(after["outbound_headers"],302)
            for key in ("case_type_yes","case_type_no","status_yes","status_no","triple_missing","dangling_task","case_type_descriptions_shifted","inbound_headers_without_details","outbound_headers_without_details"):self.assertEqual(after[key],0,key)
            self.assertEqual(plan_demo(c,k,a),[])
            self.assertEqual(apply_demo(c,[],k)["committed_operations"],0)
            print(json.dumps({"scope":"SYNTHETIC_FIXTURE","before":before["counts"],"after":after,
                              "operations":receipt["committed_operations"],"replay_operations":0,"production_accepted":False},ensure_ascii=False,sort_keys=True))
        finally:c.close()
    def test_fault_rollback_and_stale_cas(self):
        c,k,a=fixture()
        try:
            old=audit(c,k)["counts"];ops=plan_demo(c,k,a)
            with self.assertRaises(Blocked):apply_demo(c,ops,k,fail_after=100)
            self.assertEqual(audit(c,k)["counts"],old)
            c.execute("UPDATE ei_case_type SET f_casetype_description='DEMO-NEW' WHERE f_id=?",(ops[0]["id"],));c.commit()
            old2=audit(c,k)["counts"]
            with self.assertRaises(Blocked):apply_demo(c,ops,k)
            self.assertEqual(audit(c,k)["counts"],old2)
        finally:c.close()
    def test_missing_and_ambiguous_metadata(self):
        c,k,a=fixture()
        try:
            models=load_models(c,k["inventory"])
            self.assertEqual(resolve_label(models["应急物资入库单"],"ctDemo0","数量"),"inputFieldqty")
            raw=meta("mtDemo2",{"f_id":"主键","inputField2478f2":"同名","another":"同名"})
            model=parse_visual([raw])
            with self.assertRaises(Blocked):resolve_label(model,"mtDemo2","同名")
            with self.assertRaises(Blocked):parse_visual([meta("mtDemo2",{"f_id":"主键"}),meta("ctDemo2",{"f_id":"主键"},0,"mtMissing","f_id","parentRef")])
            c.execute("DELETE FROM base_visual_dev WHERE f_id=?",(k["inventory"][-1]["model_id"],));c.commit()
            with self.assertRaises(Blocked):load_models(c,k["inventory"])
        finally:c.close()
    def test_shared_conflict_and_no_duplicate_insert(self):
        c,k,a=fixture()
        try:
            models=load_models(c,k["inventory"])
            grouped=group_claims(c,models,a["view_claims"],k["view_rules"],a["source_map"])
            self.assertEqual(len(grouped),2)
            self.assertEqual(len(grouped["DEMO-CASE0"]["sources"]),2)
            bad=copy.deepcopy(a);bad["view_claims"][-1]["physical_id"]="DEMO-CASE0";bad["source_map"]["confirmed:DEMO-S4"]="DEMO-CASE0"
            with self.assertRaises(Blocked):group_claims(c,models,bad["view_claims"],k["view_rules"],bad["source_map"])
            bad=copy.deepcopy(a);bad["view_claims"][1]["source"]="cases"
            with self.assertRaises(Blocked):group_claims(c,models,bad["view_claims"],k["view_rules"],bad["source_map"])
            bad=copy.deepcopy(a);bad["view_claims"].append(bad["view_claims"][0])
            with self.assertRaises(Blocked):group_claims(c,models,bad["view_claims"],k["view_rules"],bad["source_map"])
            bad=copy.deepcopy(k);bad["view_rules"]["密接名单"]["value"]="是"
            with self.assertRaises(Blocked):group_claims(c,models,a["view_claims"],bad["view_rules"],a["source_map"])
        finally:c.close()
    def test_no_guessed_ids_or_enums(self):
        c,k,a=fixture()
        try:
            for mutate in (lambda x:x["patient_token_map"].pop("DEMO-TOKEN0"),
                           lambda x:x["case_rows"][0].update(status="是"),
                           lambda x:x["case_rows"][0].update(disease_id="DEMO-UNKNOWN"),
                           lambda x:x["case_rows"][0].update(task_id="DEMO-UNKNOWN"),
                           lambda x:x["case_rows"][0].update(case_type="确诊病例"),
                           lambda x:x["order_details"]["应急物资入库单"][1].update(parent_id="DEMO-UNKNOWN"),
                           lambda x:x["order_details"]["应急物资入库单"][0].update(qty=99)):
                bad=copy.deepcopy(a);mutate(bad)
                with self.assertRaises(Blocked):plan_demo(c,k,bad)
            bad=copy.deepcopy(k);bad["environment"]="PRODUCTION"
            with self.assertRaises(Blocked):plan_demo(c,bad,a)
            with self.assertRaises(Blocked):apply_demo(c,[],bad)
        finally:c.close()
    def test_v2_file_inventory(self):
        root=Path(__file__).resolve().parents[1]
        r=read_v2(root)
        self.assertEqual(len(r["source_tables"]),12)
        self.assertEqual(len(r["patient_platform_fields_absent"]),9)
        self.assertEqual(r["patients"],3000)
        self.assertFalse(r["allow_new_patient"])
        self.assertFalse(r["production_accepted"])

if __name__=="__main__":unittest.main()
