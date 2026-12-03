#!/usr/bin/env python3
"""WG01: deterministic, read-only audit of repository evidence; never contacts production."""
import argparse
import hashlib
import json
import re
from collections import Counter, defaultdict
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

NS = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
DATA = Path("演示数据")
REQ_DOC = Path("青白江疾控系统功能需求整理.docx")
SYSTEMS = [
    ("传染病监测预警系统（※推断）", 149),
    ("慢病监测与信息管理综合系统", 31),
    ("智慧疾控健康危害因素综合监测与管理系统", 37),
    ("数据共享与交换", 11),
    ("系统集成", 13),
    ("数据基座与分析", 12),
]

def check(condition, message):
    if not condition:
        raise ValueError(message)

def read_json(root, relative):
    return json.loads((root / relative).read_text(encoding="utf-8-sig"))

def unique_index(rows, key, label):
    result = {}
    for row in rows:
        value = row.get(key)
        check(isinstance(value, str) and bool(value.strip()), label + ": missing identifier")
        check(value not in result, label + ": duplicate " + value)
        result[value] = row
    return result

def text_cell(cell):
    return "".join(x.text or "" for x in cell.findall(".//w:t", NS)).strip()

def extract_requirements(path):
    with ZipFile(path) as archive:
        doc = ET.fromstring(archive.read("word/document.xml"))
    rows = []
    for tr in doc.findall(".//w:tr", NS):
        cells = [text_cell(tc) for tc in tr.findall("w:tc", NS)]
        if not cells or not re.fullmatch(r"REQ-\d{3}", cells[0]):
            continue
        check(len(cells) == 7, "unexpected requirement row: " + cells[0])
        req_id, function, subfunction, category, description, source, excerpt = cells
        check(category in {"明显", "潜在"}, "unknown category: " + req_id)
        check(re.fullmatch(r"工作表1!D\d+", source) is not None and description, "missing source/description: " + req_id)
        rows.append({"id": req_id, "function": function, "subfunction": subfunction,
                     "category": category, "description": description, "source_cell": source})
    check([x["id"] for x in rows] == [f"REQ-{n:03d}" for n in range(1, 254)],
          "requirements not exactly REQ-001 through REQ-253 in source order")
    check(Counter(x["category"] for x in rows) == {"明显": 238, "潜在": 15}, "requirement category totals differ")
    check({x["source_cell"] for x in rows} == {f"工作表1!D{n}" for n in range(3, 120)}, "requirement source coverage differs")
    offset = 0
    for system, count in SYSTEMS:
        for row in rows[offset:offset + count]:
            row["system"] = system
        offset += count
    return rows

# Explicit aliases are only navigation hints, never proof of implementation or coverage.
ALIASES = {
    "病例录入": ("病例信息", "病例记录", "病例管理", "病例数据库", "病例登记"),
    "病人基础信息": ("患者信息", "病人信息", "人口学特征"),
    "开展流调": ("流行病学调查", "流调"),
    "密接名单": ("密切接触者", "密接"),
    "次密名单": ("次密接触者", "次密"),
    "应急物资库": ("应急物资", "物资库存"),
    "应急队伍": ("应急队伍", "应急人员"),
    "事件管理": ("公共卫生事件", "突发事件"),
    "病症库": ("症状库", "病症字典"),
    "协查任务": ("协查",),
    "应急预案管理": ("应急预案", "处置预案"),
}

def candidate_models(requirement, models):
    haystack = " ".join(requirement[k] for k in ("function", "subfunction", "description"))
    candidates = []
    for menu in models:
        if menu["name"] in haystack or any(term in haystack for term in ALIASES.get(menu["name"], ())):
            candidates.append(menu["model_id"])
    return sorted(set(candidates))

def audit(root):
    report = read_json(root, DATA / "_入库核验报告.json")
    generation = read_json(root, DATA / "_生成清单.json")
    summary = read_json(root, DATA / "数据模板" / "_模板汇总.json")
    reports = unique_index(report["明细"], "菜单", "historical counts")
    generated = unique_index(generation["清单"], "菜单名", "generation")
    summaries = unique_index(summary["模板"], "菜单名", "template summary")
    check(set(reports) == set(generated) == set(summaries), "menu sets do not match")
    check(len(reports) == generation["文件数"] == summary["总数"] == 39, "unexpected menu cardinality")
    models, table_to_models = [], defaultdict(list)
    for name in sorted(reports):
        row, gen, sm = reports[name], generated[name], summaries[name]
        path = DATA / "数据模板" / sm["模板文件"]
        t = read_json(root, path)
        check(t["菜单名"] == name, "template name mismatch: " + name)
        check(len(t["字段"]) == t["字段总数"] == sm["字段数"], "field mismatch: " + name)
        check(len(t["关联关系"]) == sm["关联数"], "relation mismatch: " + name)
        for k in ("目标", "实际"):
            check(type(row[k]) is int and row[k] >= 0, "invalid count: " + name)
        check(row["目标"] == gen["条数"], "target mismatch: " + name)
        check((root / DATA / gen["CSV文件"]).is_file(), "missing CSV: " + name)
        check((root / DATA / "模拟数据JSON" / gen["JSON文件"]).is_file(), "missing demo JSON: " + name)
        fields = t["字段"]
        tables = sorted({f["表名"] for f in fields if f.get("表名")})
        check(tables and t["模型ID"] and t["菜单ID"], "missing model/table identifier: " + name)
        actual, target = row["实际"], row["目标"]
        status = "empty" if actual == 0 and target > 0 else ("partial" if actual < target else "at_or_above_target")
        models.append({"name": name, "parent_menu": t.get("父菜单"), "menu_id": t["菜单ID"],
                       "model_id": t["模型ID"], "workflow_enabled": t.get("启用流程"),
                       "template": path.as_posix(), "fields": fields,
                       "relations": t["关联关系"], "tables": tables, "target": target,
                       "historical_visible_count": actual, "historical_status": status,
                       "shortfall": max(target-actual, 0), "excess": max(actual-target, 0),
                       "live_visible_count": None, "live_status": "UNKNOWN",
                       "source": (DATA / "_入库核验报告.json").as_posix()})
        for table in tables:
            table_to_models[table].append(t["模型ID"])
    unique_index(models, "model_id", "models")
    unique_index(models, "menu_id", "menus")
    totals = {"menus": len(models), "fields": sum(len(m["fields"]) for m in models),
              "relation_fields": sum(len(m["relations"]) for m in models),
              "configured_table_names": len(table_to_models),
              "target": sum(m["target"] for m in models),
              "historical_visible_sum": sum(m["historical_visible_count"] for m in models),
              "shortfall": sum(m["shortfall"] for m in models), "excess": sum(m["excess"] for m in models)}
    statuses = Counter(m["historical_status"] for m in models)
    check(totals["target"] == report["目标总条数"] == generation["总条数"], "target total mismatch")
    check(totals["historical_visible_sum"] == report["服务器实际总条数"], "historical total mismatch")
    check(statuses["empty"] == report["空菜单数"] and statuses["partial"] == report["部分菜单数"]
          and statuses["at_or_above_target"] == report["达标菜单数"], "historical status totals mismatch")
    requirements = extract_requirements(root / REQ_DOC)
    for req in requirements:
        req["candidate_model_ids"] = candidate_models(req, models)
        req["mapping_status"] = "CANDIDATE_UNVERIFIED" if req["candidate_model_ids"] else "UNMAPPED"
        req["acceptance_status"] = "NOT_VERIFIED"
    return {"schema_version": 1, "scope": "REPOSITORY_HISTORICAL_ONLY", "production_verified": False,
            "historical_captured_at": report["核验时间"], "historical_timezone": "UNSPECIFIED",
            "requirement_document": REQ_DOC.as_posix(),
            "requirement_document_sha256": hashlib.sha256((root / REQ_DOC).read_bytes()).hexdigest(),
            "totals": totals, "historical_status_counts": dict(statuses),
            "requirements_total": len(requirements),
            "requirement_mapping_counts": dict(Counter(r["mapping_status"] for r in requirements)),
            "models": models, "table_to_models": dict(sorted(table_to_models.items())),
            "requirements": requirements,
            "tasks": {
                "01-01": "PARTIAL_REPOSITORY_MODELS_ONLY", "01-02": "PARTIAL_REPOSITORY_TEMPLATES_ONLY",
                "01-03": "BLOCKED_LIVE_WORKFLOW_DEFINITIONS", "01-04": "PARTIAL_CONFIGURED_TABLE_NAMES_ONLY",
                "01-05": "BLOCKED_LIVE_REPORT_DEFINITIONS", "01-06": "BLOCKED_LIVE_COUNTS",
                "01-07": "PARTIAL_HISTORICAL_EMPTY_ONLY", "01-08": "PARTIAL_REQUIREMENT_INVENTORY_AND_CANDIDATES",
                "01-09": "PARTIAL_HISTORICAL_SSOT"
            }}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("."))
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = audit(args.root)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: result[k] for k in ("scope", "production_verified", "totals", "historical_status_counts",
                                             "requirements_total", "requirement_mapping_counts", "tasks")}, ensure_ascii=False))

if __name__ == "__main__":
    main()
