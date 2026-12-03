#!/usr/bin/env python3
"""
WG13 平台字段映射表生成器（只读）

用途：把 V2 关联修复版演示数据集的规范字段名，映射到青白江疾控平台
      实际表单的物理列（含动态模型表的 inputField* 匿名列）。

数据来源（全部只读）：
  - ods_qingbaijiang.base_visual_dev / base_visual_release
      可视化配置，含 tables_data（主表/子表、relationTable、外键、字段标签）
  - ods_qingbaijiang.base_module_form / base_module_column
      平台表单与列定义，含 f_bind_table
  - information_schema
      物理表存在性与真实列清单
  - qbj_demo_v2_import（可选）
      V2 演示数据集的列名与行数

用法：
  python tools/wg13-field-mapping/generate_mapping.py
  需要环境变量 DB_HOST/DB_PORT/DB_USER/DB_PASSWORD，或使用 --self-test 离线自检。

退出码：
  0 = 生成成功且自检通过
  2 = 生成成功但存在未映射字段或缺失物理表（需人工确认）
  1 = 输入异常（连不上库 / 参数错误）
"""
import argparse
import csv
import json
import os
import re
import sys

OUT_DIR = os.path.dirname(os.path.abspath(__file__))

MENUS = [
    "病例录入", "初筛阳性名单", "密接名单", "次密名单", "确诊名单", "开展流调", "信息采集",
    "流调完成情况", "协查病例流调", "协查病例录入", "本区协查", "外区协查", "事件管理",
    "病例类型", "发现方式", "接触方式", "流调方式", "协查任务", "协查任务方式",
    "物资基础档案表", "应急物资库", "应急物资入库单", "应急物资出库单", "应急队伍",
    "应急队员信息表", "人员证书及经历库", "应急预案管理", "用户反馈",
]

DEMO_FOR_MENU = {
    "病例录入": "cases", "初筛阳性名单": "screening", "密接名单": "contacts",
    "次密名单": "secondary_contacts", "确诊名单": "confirmed", "开展流调": "investigations",
    "信息采集": "information_collection", "流调完成情况": "investigation_completed",
    "协查病例流调": "cooperation_investigations", "协查病例录入": "cooperation_cases",
    "本区协查": "local_assignments", "外区协查": "external_assignments", "事件管理": "events",
    "病例类型": None, "发现方式": None, "接触方式": None, "流调方式": None,
    "协查任务": "cooperation_tasks", "协查任务方式": None,
    "物资基础档案表": "materials", "应急物资库": "inventory",
    "应急物资入库单": "inbound_orders", "应急物资出库单": "outbound_orders",
    "应急队伍": "teams", "应急队员信息表": "members",
    "人员证书及经历库": "certificates_experience", "应急预案管理": "emergency_plans",
    "用户反馈": None,
}

# 平台 ei_case_entry 上的病例本体字段，需经 V2 行来源表的外键关联 cases 取得
CASE_REF_TABLES = ("cases",)

# 平台无表单/列定义、但物理表结构明确的字典型菜单，直接按物理列反推
DICT_MENU_TABLE = {
    "发现方式": "ei_discovery_method",
    "接触方式": "ei_contract_method",
    "流调方式": "ei_investigation_method",
    "协查任务方式": "ei_investigative_task_way",
    "密接名单": "ei_case_entry",
}

LABEL_TO_V2 = {
    "姓名": ["patient_name", "display_name", "member_name", "person_name"],
    "病人姓名": ["patient_name"], "患者姓名": ["patient_name"],
    "队员姓名": ["display_name", "member_name"], "成员名称": ["display_name", "member_name"],
    "性别": ["gender", "patient_gender"], "病人性别": ["patient_gender"],
    "年龄": ["age", "patient_age"], "病人年龄": ["patient_age"],
    "证件号码": ["certificate_number"], "证件号": ["certificate_number"],
    "证件类型": ["certificate_type"],
    "电话号码": ["phone", "telephone", "member_phone", "patient_telephon_number"],
    "联系电话": ["phone", "telephone", "contact_phone"],
    "居住地址": ["address", "patient_address"], "户籍所在地": ["domicile", "patient_domicile"],
    "病人职业": ["career", "patient_career"], "职业": ["career", "patient_career"],
    "病例编号": ["case_no", "case_number"], "编号": ["case_no", "id"],
    "病例类型": ["case_type"], "病例类型id": ["case_type_id"],
    "病例来源": ["case_source"],
    "登记日期": ["registered_date", "date"], "报告日期": ["date", "posted_date"],
    "发病日期": ["onset_date", "date"], "事件时间": ["event_date", "date"],
    "发生日期": ["event_date", "date"], "上报时间": ["posted_date", "date"],
    "事件编号": ["event_no"], "事件名称": ["event_name", "display_name"],
    "概述": ["event_explain", "description"], "事件状态": ["status"],
    "事件等级": ["level"], "事件级别": ["level"], "事件id": ["event_id"],
    "病症id": ["disease_id"], "病症名": ["disease_name"], "疾病id": ["disease_id"],
    "协查任务名称": ["task_name"], "协查任务id": ["primary_task_id", "task_id"],
    "协查任务方式名称": ["task_way_name"], "协查任务方式id": ["task_way_id"],
    "流调方式名称": ["investigation_method_name"], "流调方式id": ["investigation_method_id"],
    "病例id": ["id"], "病人id": ["patient_id"], "队员id": ["member_id"],
    "流调编号": ["investigation_id", "id"],
    "物资编号": ["material_code"], "物资编码": ["material_code"], "物资名称": ["material_name"],
    "规格型号": ["specification"], "计量单位": ["unit"], "单位": ["unit"],
    "品牌": ["brand"], "物资类别": ["category"], "批次号": ["batch_no"],
    "有效期": ["validity"], "供应商": ["supplier"], "单价": ["price"],
    "入库数量": ["qty"], "出库数量": ["qty"], "可用数量": ["opening_qty", "closing_qty"],
    "剩余数量": ["closing_qty"], "盘点数量": ["closing_qty"], "期初数量": ["opening_qty"],
    "期末数量": ["closing_qty"], "结存数量": ["closing_qty"],
    "在途数量": ["opening_qty"], "盈亏值": ["closing_qty"], "盈亏状态": ["status"],
    "仓库枚举值": ["warehouse_id", "warehouse"], "物资明细": ["details_json"],
    "所属队伍": ["team_id"], "队伍名称": ["team_name"], "队伍编号": ["team_no"],
    "岗位": ["team_id"], "任务状态": ["status"], "队员岗位": ["team_id"],
    "版本": ["version"], "区域": ["region"], "区划": ["region", "district"],
    "反馈内容": ["content", "description"], "反馈状态": ["status"], "反馈时间": ["date"],
    "预案名称": ["event_name", "plan_name"], "关联事件": ["event_id", "event_no"],
    "来源病例": ["source_case_id", "case_id"], "接触日期": ["contact_date"],
    "监测编号": ["monitor_id"], "实验室编号": ["lab_id"], "状态": ["status"],
    "是否病愈": ["status"], "隔离方式": ["isolation_form"], "隔离天数": ["isolation_days"],
    "医院": ["hospital"], "上传文件": ["upload_file"],
    "证件及经历明细": ["certificate_details_json", "experience_details_json"],
    "证书明细": ["certificate_details_json"], "经历明细": ["experience_details_json"],
    "关联病例": ["case_id"], "关联协查": ["primary_task_id"],
    "协查任务名称": ["task_name"],
    "协查任务id": ["primary_task_id", "task_id"],
    "流调方式名称": ["investigation_method_name"],
    "流调方式id": ["investigation_method_id"],
    "协查任务方式名称": ["task_way_name"],
    "协查任务方式id": ["task_way_id"],
    "病症名": ["disease_name"],
    "病症id": ["disease_id"],
    "编号": ["case_no", "id"],
    "事件等级": ["level"],
    "物资名称": ["material_name"],
    "品牌": ["brand"],
    "物资类别": ["category"],
    "批次号": ["batch_no"],
    "性别": ["gender", "patient_gender"],
    "年龄": ["age", "patient_age"],
}

SUFFIX_RULES = [
    (r"(姓名|name)$", ["patient_name", "display_name", "member_name", "name"]),
    (r"(性别|gender|sex)$", ["gender", "patient_gender"]),
    (r"(年龄|age)$", ["age", "patient_age"]),
    (r"(证件号码|身份证|id_?card|certificate)", ["certificate_number"]),
    (r"(电话|phone|mobile|tel)", ["phone", "telephone", "member_phone"]),
    (r"(地址|address)$", ["address", "patient_address"]),
    (r"(职业|career|job)", ["career", "patient_career"]),
    (r"(编号|号码|编码|_no$|^no$)", ["id", "case_no", "event_no", "task_no", "material_code"]),
    (r"(日期|date|时间|time)", ["date", "registered_date", "posted_date", "event_date"]),
    (r"(数量|qty|number)", ["qty", "number", "opening_qty", "closing_qty"]),
    (r"(规格|spec)", ["specification"]),
    (r"(单位|unit)", ["unit"]),
    (r"(品牌|brand)", ["brand"]),
    (r"(状态|status)", ["status"]),
    (r"(版本|version)", ["version"]),
    (r"(备注|remark|说明|描述)", ["description", "note"]),
    (r"(内容|content)", ["content", "description"]),
    (r"(类别|category)", ["category"]),
    (r"(等级|级别|level)", ["level"]),
    (r"(队伍|team)", ["team_id", "team_name"]),
]

SKIP = {"f_id", "f_creator_time", "f_creator_user_id", "f_last_modify_time",
        "f_last_modify_user_id", "f_delete_time", "f_delete_user_id", "f_delete_mark",
        "f_tenant_id", "f_flow_id", "f_flow_task_id", "f_version", "f_foreign_id",
        "f_flowid", "f_flow_yujing"}

# 平台冗余列：ei_case_entry 上的 f_patient_* 实际是 ei_patients 的快照，
# V2 数据集用规范化表表达，需通过外键关联回填，不能直接一对一映射。
# (来源物理表, 来源物理列, 平台外键列)
JOIN_BACK = {
    "f_patient_name": ("ei_patients", "f_patient_name", "f_patient_id"),
    "f_patient_gender": ("ei_patients", "f_patient_gender", "f_patient_id"),
    "f_patient_age": ("ei_patients", "f_patient_age", "f_patient_id"),
    "f_patient_certificate_type": ("ei_patients", "f_patient_certificate_type", "f_patient_id"),
    "f_patient_certificate_number": ("ei_patients", "f_patient_certificate_number", "f_patient_id"),
    "f_patient_telephon_number": ("ei_patients", "f_patient_telephon_number", "f_patient_id"),
    "f_patient_address": ("ei_patients", "f_patient_address", "f_patient_id"),
    "f_patient_career": ("ei_patients", "f_patient_career", "f_patient_id"),
    "f_patient_domicile": ("ei_patients", "f_patient_domicile", "f_patient_id"),
}

# 需要多跳或平台侧业务推导的列，明确记录处理方式，不伪造通过
NOTE_COLS = {
    "f_event": "需经 f_event_id 关联 ei_event.f_event_name 两跳取得",
    "f_disease_name": "需经 f_disease_id 关联 ei_diseas.f_diseas_name 两跳取得",
    "f_disease_id": "V2 无病症字典，需按业务规则补齐后关联 ei_diseas",
    "f_investigative_task": "需经 f_investigative_task_id 关联 ei_investigative_task 两跳取得",
    "f_investigative_task_way_name": "需经 f_investigative_task_way_id 关联字典表两跳取得",
    "f_investigation_method_name": "需经 f_investigation_method_id 关联字典表两跳取得",
    "f_upload_file": "附件字段，V2 演示数据集不含文件",
    "f_isolation_form": "V2 无隔离方式字段",
    "f_isolation_days": "V2 无隔离天数字段",
    "f_recover": "V2 无病愈标记字段",
    "f_hospital": "V2 无医院字段",
}

# V2 数据集已做脱敏：patients 只有 identity_token/source_object_id/cohort，
# 不含姓名/性别/证件等真实属性。平台 ei_patients 需要这些字段，
# 只能由演示批次已写入的真实行提供，V2 无法提供新值。
V2_PATIENTS_DEIDENTIFIED = {"patient_name", "gender", "age", "certificate_number",
                             "certificate_type", "telephone", "address", "career", "domicile"}

# 平台审计/流程列：导入时由平台写入，V2 不提供
PLATFORM_MANAGED = {
    "f_creator_user_id", "f_creator_time", "f_last_modify_user_id", "f_last_modify_time",
    "f_delete_user_id", "f_delete_time", "f_delete_mark", "f_tenant_id", "f_flow_id",
    "f_flow_task_id", "f_memberid", "f_member_id",
}

# 平台外键列 -> V2 外键列（V2 用规范化 id 表达关联）
FK_MAP = {
    "f_patient_id": ["patient_id"],
    "f_event_id": ["event_id"],
    "f_investigative_task_id": ["primary_task_id", "task_id"],
    "f_case_type_id": ["case_type_id"],
    "f_disease_id": ["disease_id"],
    "f_investigation_method_id": ["investigation_method_id"],
    "f_investigative_task_way_id": ["task_way_id"],
    "f_case_type": ["case_type"],
    "f_case_source": ["case_source"],
    "f_status": ["status"],
    "f_member_id": ["member_id"],
}

# 平台字典外键列：V2 无字典主键，只能按名称反查平台字典表
# (平台列, 字典表, 字典名称列)
DICT_LOOKUP = {
    "f_case_type_id": ("ei_case_type", "f_casetype"),
    "f_investigative_task_way_id": ("ei_investigative_task_way", "f_investigative_task_way_name"),
    "f_investigation_method_id": ("ei_investigation_method", "f_investigation_method"),
    "f_discovery_method_id": ("ei_discovery_method", "f_discovery_method_name"),
    "f_contract_method_id": ("ei_contract_method", "f_contract_method_name"),
}

# 平台 ei_case_entry 上 12 个菜单共用一张表，靠 f_case_type 的枚举值区分视图。
# 行来源是 V2 的子集表，病例本体字段需通过子集表的外键关联 cases 取得。
# 注意：库内 base_module_scheme 只存了「全部数据」，没有保存任何 f_case_type 过滤谓词。
# 因此除密接/确诊两项有外部依据外，其余菜单的分类一律留空，不假设。
# (菜单, 平台 f_case_type 固定值, V2 行来源表, 行来源表->cases 的外键列)
SHARED_BASE_VIEWS = {
    "病例录入": ("", "cases", None),
    "初筛阳性名单": ("", "screening", "case_id"),
    "密接名单": ("无症状感染者", "contacts", "source_case_id"),
    "次密名单": ("", "secondary_contacts", "source_case_id"),
    "确诊名单": ("确诊病例", "confirmed", "case_id"),
    "开展流调": ("", "investigations", "case_id"),
    "信息采集": ("", "information_collection", "case_id"),
    "流调完成情况": ("", "investigation_completed", "case_id"),
    "协查病例流调": ("", "cooperation_investigations", "case_id"),
    "协查病例录入": ("", "cooperation_cases", "case_id"),
    "本区协查": ("", "local_assignments", "case_id"),
    "外区协查": ("", "external_assignments", "case_id"),
}

# 有外部依据的固定分类（与仓库 platform_repair 的 FIXED_KNOWN 保持一致）；
# 其余菜单的真实视图谓词必须来自授权导出或后端配置，不得由名称推断。
FIXED_KNOWN = {"密接名单": "无症状感染者", "确诊名单": "确诊病例"}

# 同名菜单多个 moduleId 时，经只读查库复核后的结论与证据。
# 只有这里的菜单才从「需复核」转为「已定位」，其余多候选仍保持待复核。
MULTI_RESOLVED = {
    "事件管理":
        "ei_event 模型（565820472139186629）有 8 条启用列绑定，全部 f_bind_table=ei_event；"
        "ei_event 1,352 行。另一候选 469065268790880645 的主表 mt294090217118276613 为 0 行，"
        "31 个标签是 OA 药品差错示例（上报部门/药剂科分部门/差错人员/药品名称），"
        "且 base_module_form/base_module_column 无任何绑定，属模板遗留。",
    "应急物资出库单":
        "两候选视觉模型字段名与类型完全一致（ei_outbound_shipments 15 列 + "
        "ei_outbound_sub 18 列），差异仅审计字段的中文标签为空，选择结果不影响映射。",
}

# 平台 f_case_type 的合法枚举（来自 ei_case_entry 实际分布）
CASE_TYPE_ENUM = ["输入性病例", "疑似病例", "聚集性病例", "本地病例", "复阳病例",
                  "境外输入", "无症状感染者", "确诊病例"]

# 平台列 -> 写入常量/推导方式（V2 数据集无对应列时）
# 平台列 -> (来源说明, V2 取值列或 None 表示常量)
CONST_COLS = {
    "f_case_type": ("V2 cases 表无病例类型列，需按业务规则补齐（取值限 ei_case_type 字典）", None),
    "f_case_type_id": ("按 f_case_type 名称反查 ei_case_type.f_id", None),
    "f_event_number": ("取 V2 cases.case_no", "case_no"),
    "f_registration_date": ("取 V2 cases.registered_date", "registered_date"),
    "f_status": ("取 V2 cases.status", "status"),
    "f_case_source": ("V2 cohort 为队列标识，与病例来源字典不同义，需业务确认", None),
    "f_upload_file": ("附件字段，演示数据不提供文件", None),
    "f_isolation_form": ("V2 无隔离方式字段", None),
    "f_isolation_days": ("V2 无隔离天数字段", None),
    "f_recover": ("V2 无病愈标记字段", None),
    "f_hospital": ("V2 无医院字段", None),
    "f_memberid": ("平台按登录用户自动填充", None),
}

# 分域评审结论（只读查库取证，依据见 README「分域评审结论」）--------------------

# 字典菜单：字典数据由平台维护，V2 演示集不含字典，导入器不写这些菜单
PLATFORM_DICT_MENUS = {"病例类型", "发现方式", "接触方式", "流调方式", "协查任务方式"}

# 病例域：V2 未建模的 4 张子表 -> 子表父键。父键由导入器写，其余属性 V2 无
CASE_SUBTABLES_UNMODELED = {
    "ei_historical_epidemiology": "f_case_entry_id",
    "ei_history_sampling": "f_case_id",
    "ei_vaccination": "f_case_entry_id",
    "ei_tracking": "f_case_entry_id",
}

# 二级明细外键：不是一级父键，由平台维护
SECOND_LEVEL_FK = "f_son_foreign_id"

# 病例域：V2 无字典/无该属性的列
CASE_DICT_COLS = {
    "f_disease_id", "f_disease_name", "f_investigation_method_id",
    "f_investigation_method_name", "f_investigative_task_way_id",
    "f_investigative_task_way_name",
}
CASE_ABSENT_COLS = {
    "f_upload_file", "f_isolation_form", "f_isolation_days", "f_recover", "f_hospital",
    "f_associated_caseid",
}

# 子表行来源覆盖：物理子表 -> (V2 行来源表, 输出用关联键)
SUB_ROW_SOURCES = {
    ("应急物资入库单", "ei_emergency_supplies_procurement_subtable"):
        ("inbound_lines", "order_id -> inbound_orders.id"),
    ("应急物资出库单", "ei_outbound_sub"):
        ("outbound_lines", "order_id -> outbound_orders.id"),
    ("应急队伍", "ct806899121339238149"):
        ("members", "team_id -> teams.id"),
}

# 逐列评审结论：(菜单, 物理表, 物理列) -> (V2列名, 匹配方式, 取值来源)
REVIEW_EXACT = {
    # 事件域
    ("事件管理", "ei_event", "f_event_status"):
        (None, "V2 events 只有编号/名称/日期，无事件状态", "V2无该字段"),
    ("事件管理", "ei_event", "f_event_explain"):
        (None, "V2 events 无概述字段", "V2无该字段"),
    # 协查任务
    ("协查任务", "ei_investigative_task", "f_investigative_task"):
        ("task_name", "取 cooperation_tasks.task_name", "直接取值"),
    ("协查任务", "ei_investigative_task", "f_inves_time"):
        (None, "V2 cooperation_tasks 无任务时间", "V2无该字段"),
    ("协查任务", "ei_investigative_task", "f_investigative_unit"):
        (None, "V2 cooperation_tasks 无任务单位", "V2无该字段"),
    ("协查任务", "ei_investigative_task", "f_inves_status"):
        (None, "V2 cooperation_tasks 无协查状态", "V2无该字段"),
    ("协查任务", "ei_investigative_task", "f_inves_explain"):
        (None, "V2 cooperation_tasks 无描述字段", "V2无该字段"),
    ("协查任务", "ei_investigative_task", "f_case_id"):
        (None, "任务-病例关系在 cooperation_cases.primary_task_id，任务表无病例标量列",
         "无来源"),
    # 物资档案
    ("物资基础档案表", "ei_materials_basic_archives", "f_brand"):
        (None, "V2 materials 无品牌", "V2无该字段"),
    ("物资基础档案表", "ei_materials_basic_archives", "f_category"):
        (None, "V2 materials 无物资类别", "V2无该字段"),
    # 物资库
    ("应急物资库", "ei_contingency_plan", "f_serial_number"):
        (None, "V2 inventory 无采购单流水号", "V2无该字段"),
    ("应急物资库", "ei_contingency_plan", "f_material_category"):
        (None, "V2 inventory 无物资类别", "V2无该字段"),
    ("应急物资库", "ei_contingency_plan", "f_brand"):
        (None, "V2 inventory 无品牌", "V2无该字段"),
    ("应急物资库", "ei_contingency_plan", "f_validity"):
        (None, "V2 inventory 无有效期", "V2无该字段"),
    ("应急物资库", "ei_contingency_plan", "f_transit_quantity"):
        (None, "V2 inventory 无在途数量", "V2无该字段"),
    ("应急物资库", "ei_contingency_plan", "f_profit_loss_quantity"):
        (None, "V2 inventory 无盈亏值", "V2无该字段"),
    ("应急物资库", "ei_contingency_plan", "f_profit_loss_status"):
        (None, "V2 inventory 无盈亏状态", "V2无该字段"),
    ("应急物资库", "ei_contingency_plan", "f_available_quantity"):
        ("closing_qty", "取 inventory.closing_qty（可用数量按期末结存推断，需业务确认）",
         "直接取值"),
    ("应急物资库", "ei_contingency_plan", "f_outbound_shipments"):
        (None, "平台配置列在物理表中不存在，V2 也无出库汇总字段", "无来源"),
    # 入库单头
    ("应急物资入库单", "ei_emergency_supplies_purchase_order", "f_proposer"):
        (None, "V2 inbound_orders 无申请人", "无来源"),
    ("应急物资入库单", "ei_emergency_supplies_purchase_order", "f_apply_for_department"):
        (None, "V2 inbound_orders 无申请人科室", "无来源"),
    ("应急物资入库单", "ei_emergency_supplies_purchase_order", "f_reason_for_applying"):
        (None, "V2 inbound_orders 无申请原因", "无来源"),
    ("应急物资入库单", "ei_emergency_supplies_purchase_order", "f_lot_number"):
        (None, "单据头批次号需按明细汇总，V2 只在行级存 batch_no", "无来源"),
    ("应急物资入库单", "ei_emergency_supplies_purchase_order", "f_application_date"):
        (None, "V2 只有 posted_date（入库日期），无申请日期", "V2无该字段"),
    ("应急物资入库单", "ei_emergency_supplies_purchase_order", "f_column"):
        (None, "备用字段，V2 无对应列", "V2无该字段"),
    # 入库明细
    ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_order_id"):
        (None, "导入器写入子表父键", "平台管理"),
    ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_code"):
        ("material_code", "取 inbound_lines.material_code", "直接取值"),
    ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_name"):
        ("material_id -> materials.material_name",
         "经 inbound_lines.material_id 关联 materials.material_name 回填", "关联回填"),
    ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_specification"):
        ("material_id -> materials.specification",
         "经 inbound_lines.material_id 关联 materials.specification 回填", "关联回填"),
    ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_number"):
        ("qty", "取 inbound_lines.qty", "直接取值"),
    ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_unit"):
        ("unit", "取 inbound_lines.unit", "直接取值"),
    ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_lot_number"):
        ("batch_no", "取 inbound_lines.batch_no", "直接取值"),
    ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_validity_time"):
        (None, "V2 inbound_lines 无有效期", "V2无该字段"),
    ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_supplier"):
        (None, "V2 inbound_lines 无供应商", "V2无该字段"),
    ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_price"):
        (None, "V2 inbound_lines 无单价", "V2无该字段"),
    ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_brand"):
        (None, "V2 inbound_lines 无品牌", "V2无该字段"),
    ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_category"):
        (None, "V2 inbound_lines 无物资类别", "V2无该字段"),
    # 出库单头
    ("应急物资出库单", "ei_outbound_shipments", "f_proposer"):
        (None, "V2 outbound_orders 无申请人", "无来源"),
    ("应急物资出库单", "ei_outbound_shipments", "f_apply_for_department"):
        (None, "V2 outbound_orders 无申请人科室", "无来源"),
    ("应急物资出库单", "ei_outbound_shipments", "f_application_date"):
        (None, "V2 只有 posted_date（出库日期），无申请日期", "V2无该字段"),
    ("应急物资出库单", "ei_outbound_shipments", "f_column"):
        (None, "备用字段，V2 无对应列", "V2无该字段"),
    # 出库明细
    ("应急物资出库单", "ei_outbound_sub", "f_outbound_id"):
        (None, "导入器写入子表父键", "平台管理"),
    ("应急物资出库单", "ei_outbound_sub", "f_contingency_id"):
        ("lot_id -> inventory.id", "经 outbound_lines.lot_id 关联 inventory.id 回填",
         "关联回填"),
    ("应急物资出库单", "ei_outbound_sub", "f_code"):
        ("material_code", "取 outbound_lines.material_code", "直接取值"),
    ("应急物资出库单", "ei_outbound_sub", "f_lot_number"):
        ("batch_no", "取 outbound_lines.batch_no", "直接取值"),
    ("应急物资出库单", "ei_outbound_sub", "f_name"):
        ("material_id -> materials.material_name",
         "经 outbound_lines.material_id 关联 materials.material_name 回填", "关联回填"),
    ("应急物资出库单", "ei_outbound_sub", "f_available_quantity"):
        (None, "出库可用数量需按库存实时计算，V2 无该值", "无来源"),
    ("应急物资出库单", "ei_outbound_sub", "f_out_number"):
        ("qty", "取 outbound_lines.qty", "直接取值"),
    # 应急队伍子表：按队伍展开成员
    ("应急队伍", "ct806899121339238149", "userSelectField8f8cb8"):
        ("display_name", "取 members.display_name（按 members.team_id 关联 teams.id 展开）",
         "关联回填"),
    ("应急队伍", "ct806899121339238149", "inputFieldb75b76"):
        (None, "V2 members 无岗位", "V2无该字段"),
    ("应急队伍", "ct806899121339238149", "selectField289a18"):
        (None, "V2 members 无任务状态", "V2无该字段"),
    # 队员信息
    ("应急队员信息表", "mt806898396055996165", "inputFieldc1d370"):
        (None, "V2 members 无职位", "V2无该字段"),
    ("应急队员信息表", "mt806898396055996165", "inputFieldd367e6"):
        (None, "V2 members 已脱敏，无身份证号码", "V2无该字段"),
    ("应急队员信息表", "mt806898396055996165", "inputField3c3495"):
        (None, "V2 members 无国籍", "V2无该字段"),
    ("应急队员信息表", "mt806898396055996165", "inputNumberFielde21bde"):
        (None, "V2 members 无任务次数", "V2无该字段"),
    ("应急队员信息表", "mt806898396055996165", "inputFieldf7523c"):
        (None, "V2 members 无任务完成数", "V2无该字段"),
    # 证书与经历
    ("人员证书及经历库", "ct806889173360314117", "inputField63e8b9"):
        ("certificate_details_json.type",
         "解析 certificate_details_json.type（演示集为类型代码）", "派生取值"),
    ("人员证书及经历库", "ct806889173360314117", "inputField3b72da"):
        (None, "V2 证书明细无等级", "V2无该字段"),
    ("人员证书及经历库", "ct806889173360314117", "datePickerFieldbd5750"):
        ("certificate_details_json.expires_date",
         "解析 certificate_details_json.expires_date", "派生取值"),
    ("人员证书及经历库", "ct806889173360314117", "uploadFileField19007d"):
        (None, "V2 演示集不含证书文件", "V2无该字段"),
    ("人员证书及经历库", "ct806889173360314118", "inputField1230c5"):
        ("experience_details_json.activity",
         "解析 experience_details_json.activity（演示集为活动代码）", "派生取值"),
    ("人员证书及经历库", "ct806889173360314118", "inputFieldc0b457"):
        (None, "V2 经历明细无培训内容", "V2无该字段"),
    ("人员证书及经历库", "ct806889173360314118", "inputField1a9e85"):
        (None, "V2 经历明细无培训分数", "V2无该字段"),
    ("人员证书及经历库", "mt806889173351925509", "userSelectField525e15"):
        ("member_id -> members.display_name",
         "经 member_id 关联 members.display_name 回填", "关联回填"),
}

# 整菜单评审结论：平台侧无 V2 对应属性
REVIEW_MENU = {
    "应急预案管理": (None, "V2 emergency_plans 只有事件/版本，平台预案表无预案属性且 0 行",
                     "V2无该字段"),
    "用户反馈": (None, "V2 演示集无用户反馈数据，平台反馈表 0 行", "V2无该字段"),
}


def review_match(menu, table, col, label, dcols, ref_join=None, row_tbl=None):
    """分域评审结论。命中返回 (V2列名, 匹配方式, 取值来源)，未覆盖返回 None。"""
    dcols = dcols or set()
    row_tbl = row_tbl or ""

    if menu in PLATFORM_DICT_MENUS:
        return None, "字典由平台维护，V2 演示集不含字典数据，导入器不写字典菜单", "V2无该字段"

    if table in CASE_SUBTABLES_UNMODELED:
        if col == CASE_SUBTABLES_UNMODELED[table]:
            return None, "导入器写入子表父键", "平台管理"
        return None, "V2 未建模该子表，无对应属性", "V2无该字段"

    if col == SECOND_LEVEL_FK:
        return None, "二级明细外键由平台管理", "平台管理"

    rule = REVIEW_EXACT.get((menu, table, col))
    if rule:
        return rule

    if menu in REVIEW_MENU:
        return REVIEW_MENU[menu]

    if table == "ei_case_entry":
        if col == "f_event":
            # 事件名称不在病例底表，需两跳：行来源 -> 事件 id -> events.display_name
            if "event_id" in dcols:
                return ("event_id -> events.display_name",
                        "经行来源 event_id 关联 events.display_name 两跳回填", "关联回填")
            if ref_join:
                return (f"{ref_join} -> cases.event_id -> events.display_name",
                        f"经 {ref_join} 关联 cases.event_id 再关联 events.display_name 两跳回填",
                        "关联回填")
        if col in CASE_DICT_COLS:
            return None, "V2 无病症/流调方式/协查任务方式字典字段", "V2无该字段"
        if col in CASE_ABSENT_COLS:
            return None, "V2 演示集不含该病例属性", "V2无该字段"
        if col == "f_investigative_task":
            if "task_name" in dcols:
                return "task_name", "取协查行来源 task_name", "直接取值"
            return None, "V2 行来源表无任务外键，任务名称无法回填", "无来源"
        if col == "f_investigative_task_id" and "task_id" not in dcols \
                and "primary_task_id" not in dcols:
            return None, "V2 行来源表无任务外键", "无来源"
        if col in ("f_case_type", "f_case_type_id") and menu not in FIXED_KNOWN:
            return None, "12 个菜单共享 ei_case_entry，库内无该菜单的视图谓词，病例类型不赋值", "无来源"
        if col == "f_case_source":
            return None, "V2 cohort 是队列标识，不是病例来源字典", "无来源"
    return None


def status_of(src):
    """取值来源 -> 状态列"""
    return {
        "直接取值": "已映射",
        "派生取值": "派生取值",
        "关联回填": "关联回填",
        "菜单常量": "菜单常量",
        "平台管理": "平台管理",
        "V2无该字段": "V2无该字段",
    }.get(src, "无来源")


# 物理列名 -> 中文标签，用于字典型菜单反推
COL_LABEL_HINTS = [
    (r"_name$", "名称"), (r"_id$", "id"), (r"_date$|_time$", "日期"),
    (r"_no$|_code$", "编号"), (r"_method$", "方式"), (r"_way$", "方式"),
    (r"_trait$", "特征"), (r"_number$", "数量"), (r"_description$|_explain$", "描述"),
    (r"_status$", "状态"), (r"_type$", "类型"), (r"_level$", "等级"),
    (r"_quantity$|_qty$", "数量"), (r"_name$", "名称"),
]


def norm(s):
    return re.sub(r"[\s\*\(\)（）:：,，]", "", str(s or "")).strip()


def match_v2(label, col, dcols, v2_all=None, ref_cols=None, ref_join=None):
    """返回 (V2列名, 匹配方式, 取值来源)

    dcols     - V2 行来源表的列
    ref_cols  - 可经外键关联取得的表（cases）的列
    ref_join  - 行来源表中指向 ref 表的外键列名

    取值来源：
      直接取值     - V2 行来源表同名列，一对一写入
      关联回填     - 平台列为外键或冗余快照，需按外键关联回填
      平台管理     - 审计/流程列，由平台在写入时生成
      菜单常量     - 平台按菜单写入固定值
      V2无该字段   - 平台列有语义，但 V2 数据集已脱敏或不含该属性
      无来源       - 其他情况，需人工确认
    """
    pl, pc = norm(label), (col or "").lower()
    v2_all = v2_all or set()
    ref_cols = ref_cols or set()

    if col in PLATFORM_MANAGED:
        return None, "平台管理列", "平台管理"

    # 平台外键列：V2 用规范化 id
    if col in FK_MAP:
        for c in FK_MAP[col]:
            if c in dcols:
                return c, "外键对应", "直接取值"
            if c in ref_cols and ref_join:
                return f"{ref_join} -> {c}", f"经 {ref_join} 关联 cases.{c}", "关联回填"

    # 平台字典外键列：按名称反查字典表主键
    if col in DICT_LOOKUP:
        dict_tbl, dict_col = DICT_LOOKUP[col]
        # 空标签不得参与包含匹配：norm("") 是任何串的子串，会把无标签的
        # 字典外键误配到行来源表的第一个候选列（实测曾误配成 id）
        for k, cands in LABEL_TO_V2.items():
            if pl and (norm(k) in pl or pl in norm(k)):
                for c in cands:
                    if c in dcols and c not in ("status",):
                        return c, f"取 {c} 后按名称反查 {dict_tbl}.{dict_col}", "关联回填"
        return None, f"V2 无对应名称列，需按 {dict_tbl}.{dict_col} 反查字典主键", "无来源"

    # 需多跳或平台推导的列：记录处理方式
    if col in NOTE_COLS:
        return None, NOTE_COLS[col], "无来源"

    # 平台列有常量/推导来源：V2 无同名列，但可由其他列推导
    if col in CONST_COLS:
        desc, v2col = CONST_COLS[col]
        if v2col and v2col in dcols:
            return v2col, desc, "直接取值"
        if v2col and v2col in ref_cols and ref_join:
            return f"{ref_join} -> {v2col}", f"{desc}（经 {ref_join} 关联 cases）", "关联回填"
        return None, desc, ("平台管理" if "自动填充" in desc else "无来源")

    # 平台冗余快照列：需通过外键回填
    if col in JOIN_BACK:
        src_tbl, src_col, fk = JOIN_BACK[col]
        fk_v2 = None
        for c in FK_MAP.get(fk, [fk]):
            if c in dcols:
                fk_v2 = c
                break
        if fk_v2 is None:
            for c in FK_MAP.get(fk, [fk]):
                if c in ref_cols and ref_join:
                    fk_v2 = f"{ref_join} -> {c}"
                    break
        if fk_v2 is None:
            return None, f"缺少关联键 {fk}", "无来源"
        sem = src_col[2:] if src_col.lower().startswith("f_") else src_col
        if src_tbl == "ei_patients" and sem in V2_PATIENTS_DEIDENTIFIED:
            return fk_v2, f"经 {fk_v2} 关联 {src_tbl}.{src_col} 回填（V2 已脱敏，无该属性）", "V2无该字段"
        if sem in v2_all or sem in dcols or sem in ref_cols:
            return fk_v2, f"经 {fk_v2} 关联 {src_tbl}.{src_col} 回填", "关联回填"
        return fk_v2, f"经 {fk_v2} 关联 {src_tbl}.{src_col} 回填（V2 无该属性）", "V2无该字段"

    for k, cands in LABEL_TO_V2.items():
        if pl == k:
            for c in cands:
                if c in dcols:
                    return c, "标签精确匹配", "直接取值"
            for c in cands:
                if c in ref_cols and ref_join:
                    return f"{ref_join} -> {c}", f"经 {ref_join} 关联 cases.{c}", "关联回填"
    for k, cands in LABEL_TO_V2.items():
        if k and k in pl:
            for c in cands:
                if c in dcols:
                    return c, "标签包含", "直接取值"
            for c in cands:
                if c in ref_cols and ref_join:
                    return f"{ref_join} -> {c}", f"经 {ref_join} 关联 cases.{c}", "关联回填"
    for pat, cands in SUFFIX_RULES:
        if re.search(pat, pc, re.I):
            for c in cands:
                if c in dcols:
                    return c, "列名规则", "直接取值"
            for c in cands:
                if c in ref_cols and ref_join:
                    return f"{ref_join} -> {c}", f"经 {ref_join} 关联 cases.{c}", "关联回填"
    for pat, cands in SUFFIX_RULES:
        if pl and re.search(pat, pl, re.I):
            for c in cands:
                if c in dcols:
                    return c, "标签规则", "直接取值"
            for c in cands:
                if c in ref_cols and ref_join:
                    return f"{ref_join} -> {c}", f"经 {ref_join} 关联 cases.{c}", "关联回填"
    base = pc[2:] if pc.startswith("f_") else pc
    if base in dcols:
        return base, "列名相同", "直接取值"
    if base in ref_cols and ref_join:
        return f"{ref_join} -> {base}", f"经 {ref_join} 关联 cases.{base}", "关联回填"
    return None, "未匹配", "无来源"


def guess_label(col):
    base = col[2:] if col.lower().startswith("f_") else col
    for pat, lab in COL_LABEL_HINTS:
        if re.search(pat, base, re.I):
            return f"{lab}({base})"
    return base


class Platform:
    def __init__(self, host, port, user, password, db, demo_db):
        import pymysql
        self.db = db
        self.demo_db = demo_db
        self.conn = pymysql.connect(host=host, port=port, user=user, password=password,
                                    connect_timeout=8, read_timeout=300, charset="utf8mb4")
        self.cur = self.conn.cursor()
        self._rows = {}

    def rows_of(self, t):
        if t not in self._rows:
            try:
                self.cur.execute(f"SELECT COUNT(*) FROM `{self.db}`.`{t}`")
                self._rows[t] = self.cur.fetchone()[0]
            except Exception:
                self._rows[t] = None
        return self._rows[t]

    def cols_of(self, t):
        self.cur.execute(
            "SELECT column_name, data_type FROM information_schema.columns "
            "WHERE table_schema=%s AND table_name=%s ORDER BY ordinal_position", (self.db, t))
        return self.cur.fetchall()

    def demo_cols(self, t):
        if not t:
            return []
        self.cur.execute(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema=%s AND table_name=%s ORDER BY ordinal_position", (self.demo_db, t))
        return [r[0] for r in self.cur.fetchall()]

    def demo_rows(self, t):
        if not t:
            return 0
        try:
            self.cur.execute(f"SELECT COUNT(*) FROM `{self.demo_db}`.`{t}`")
            return self.cur.fetchone()[0]
        except Exception:
            return 0

    def query(self, sql, args=None):
        self.cur.execute(sql, args or ())
        return self.cur.fetchall()


def load_bind_tables(p, menus):
    q = ",".join(["%s"] * len(menus))
    out = {}
    for sql in (
        f"SELECT m.f_full_name, f.f_bind_table FROM `{p.db}`.base_module_form f "
        f"JOIN `{p.db}`.base_module m ON m.f_id=f.f_module_id "
        f"WHERE m.f_full_name IN ({q}) AND f.f_bind_table IS NOT NULL AND f.f_bind_table<>''",
        f"SELECT m.f_full_name, c.f_bind_table FROM `{p.db}`.base_module_column c "
        f"JOIN `{p.db}`.base_module m ON m.f_id=c.f_module_id "
        f"WHERE m.f_full_name IN ({q}) AND c.f_bind_table IS NOT NULL AND c.f_bind_table<>''",
    ):
        for m, b in p.query(sql, menus):
            out.setdefault(m, set()).add(b)
    return out


def load_menu_models(p, menus):
    """菜单名 -> {menu_id, model_id}，model_id = base_module.f_property_json.moduleId

    这是 platform_repair 使用的接口约定：菜单自身 f_id 不等于视觉模型 ID，
    必须用 moduleId 去查 base_visual_dev.f_id。

    同名菜单可能有多个 moduleId（如「事件管理」与「事件添加」）。
    选择规则：主表以 ei_ 开头的业务模型优先，其次视觉名称与菜单名一致，最后保持原序。
    所有候选与选中理由都会写入 model_inventory.csv，供人工复核。
    """
    q = ",".join(["%s"] * len(menus))
    rows = p.query(
        f"SELECT f_id, f_full_name, f_property_json FROM `{p.db}`.base_module "
        f"WHERE (f_delete_mark IS NULL OR f_delete_mark=0) AND f_full_name IN ({q})", menus)
    vis_names, vis_mains = {}, {}
    for fid, fname, td in p.query(
            f"SELECT f_id, f_full_name, f_tables_data FROM `{p.db}`.base_visual_dev"):
        fid = str(fid)
        vis_names[fid] = fname
        if not td:
            continue
        try:
            data = json.loads(td)
        except Exception:
            continue
        if not isinstance(data, list):
            continue
        mains = [t.get("table") for t in data
                 if str(t.get("typeId")) == "1" and t.get("table")]
        if mains:
            vis_mains[fid] = mains[0]

    out, candidates = {}, {}
    for menu_id, name, prop in rows:
        try:
            model_id = json.loads(prop or "{}").get("moduleId")
        except Exception:
            model_id = None
        if not model_id:
            continue
        model_id = str(model_id)
        if model_id not in candidates.setdefault(name, []):
            candidates[name].append(model_id)
    for name, cands in candidates.items():
        valid = [c for c in cands if c in vis_names]
        if not valid:
            continue
        valid.sort(key=lambda c: (0 if vis_mains.get(c, "").lower().startswith("ei_") else 1,
                                  0 if vis_names.get(c) == name else 1))
        chosen = valid[0]
        out[name] = {"menu_id": "", "model_id": chosen}
    return out, candidates, vis_names, vis_mains


def load_vis(p, menu_models):
    """按 model_id 精确取视觉模型，返回 菜单 -> [(model_id, 来源表, 表结构列表)]"""
    model_to_menu = {}
    for menu, info in menu_models.items():
        model_to_menu.setdefault(info["model_id"], menu)
    if not model_to_menu:
        return {}
    ids = list(model_to_menu)
    recs = {}
    for tbl in ("base_visual_dev", "base_visual_release"):
        for i in range(0, len(ids), 500):
            chunk = ids[i:i + 500]
            q = ",".join(["%s"] * len(chunk))
            for vid, td in p.query(
                    f"SELECT f_id, f_tables_data FROM `{p.db}`.`{tbl}` WHERE f_id IN ({q})", chunk):
                vid = str(vid)
                menu = model_to_menu.get(vid)
                if not menu or not td:
                    continue
                try:
                    data = json.loads(td)
                except Exception:
                    continue
                if not isinstance(data, list):
                    continue
                ents = []
                for t in data:
                    name = t.get("table")
                    if not name:
                        continue
                    kind = str(t.get("typeId"))
                    if kind not in ("0", "1"):
                        continue
                    ents.append((name, "主表" if kind == "1" else "子表",
                                 t.get("relationTable") or "", t.get("tableField") or "",
                                 t.get("tableName") or "", t.get("fields") or []))
                if ents:
                    recs.setdefault(menu, []).append((vid, tbl, ents))
    return recs


def load_form_fields(p, menus):
    q = ",".join(["%s"] * len(menus))
    out = {}
    for sql in (
        f"SELECT m.f_full_name, f.f_full_name, f.f_en_code, f.f_bind_table FROM `{p.db}`.base_module_form f "
        f"JOIN `{p.db}`.base_module m ON m.f_id=f.f_module_id WHERE m.f_full_name IN ({q})",
        f"SELECT m.f_full_name, c.f_full_name, c.f_en_code, c.f_bind_table FROM `{p.db}`.base_module_column c "
        f"JOIN `{p.db}`.base_module m ON m.f_id=c.f_module_id WHERE m.f_full_name IN ({q})",
    ):
        for m, full, enc, bind in p.query(sql, menus):
            if enc:
                out.setdefault(m, {}).setdefault(enc, (full or "", bind or ""))
    return out


def build(p, menus, demo_map):
    binds = load_bind_tables(p, menus)
    menu_models, model_candidates, vis_names, vis_mains = load_menu_models(p, menus)
    vis = load_vis(p, menu_models)
    forms = load_form_fields(p, menus)

    # V2 全部列名索引：用于判断平台冗余列的属性在 V2 中是否存在
    v2_all = set()
    for t in demo_map.values():
        if t:
            v2_all.update(p.demo_cols(t))

    # 关联参照表（cases）的列，供共享底表菜单回填病例本体字段
    ref_cols = set(p.demo_cols("cases"))

    rows, summary = [], []
    for menu in menus:
        demo = demo_map.get(menu)
        dcols = p.demo_cols(demo)
        drow = p.demo_rows(demo)
        # 共享底表视图：写入 ei_case_entry 时按菜单固定 f_case_type
        view_type, subset, ref_join = SHARED_BASE_VIEWS.get(menu, ("", demo, None))

        best = None
        for vid, vsrc, ents in vis.get(menu, []):
            mainrows = max([p.rows_of(e[0]) or 0 for e in ents if e[1] == "主表"] or [0])
            score = (mainrows, sum(p.rows_of(e[0]) or 0 for e in ents))
            if best is None or score > best[0]:
                best = (score, vsrc, ents)
        ventries = best[2] if best else []

        model_id = menu_models.get(menu, {}).get("model_id", "")
        tbl_info = {}
        for t, kind, rel_t, fk, tname, flds in ventries:
            tbl_info.setdefault(t, {"kind": kind, "rel": rel_t, "fk": fk,
                                    "name": tname, "fields": flds, "src": "可视化配置"})
        for b in sorted(binds.get(menu, set())):
            tbl_info.setdefault(b, {"kind": "平台绑定表", "rel": "", "fk": "", "name": "",
                                    "fields": [], "src": "base_module_form/column"})
        if not tbl_info and menu in DICT_MENU_TABLE:
            t = DICT_MENU_TABLE[menu]
            tbl_info[t] = {"kind": "字典表(按物理列反推)", "rel": "", "fk": "", "name": "",
                           "fields": [], "src": "物理表结构"}

        if not tbl_info:
            summary.append({"菜单": menu, "模型ID": model_id, "模型类型": "未解析",
                            "视图谓词": "", "谓词证据": "非共享底表",
                            "主表": "未找到", "主表行数": None, "主表来源": "",
                            "子表": "", "V2行来源表": demo or "无对应", "V2关联键": ref_join or "",
                            "V2行数": drow, "平台字段数": 0, "已映射": 0, "未匹配": 0,
                            "视图病例类型": view_type, "状态": "平台无该菜单的有效配置"})
            continue

        mains = [(t, p.rows_of(t) or 0) for t, i in tbl_info.items() if i["kind"] == "主表"]
        if not mains:
            mains = [(t, p.rows_of(t) or 0) for t in tbl_info]
        mains.sort(key=lambda x: -x[1])
        main_tbl, main_rows = mains[0][0], mains[0][1]
        subs = [f"{t}({p.rows_of(t)})" for t in tbl_info if t != main_tbl]

        if main_tbl == "ei_case_entry":
            model_kind = "共享病例底表"
        elif re.match(r"^(mt|ct)", main_tbl, re.I):
            model_kind = "动态模型表"
        else:
            model_kind = "其他业务表"
        # 视图谓词：只有密接/确诊有外部依据，其余库内无证据
        if menu in FIXED_KNOWN:
            predicate, predicate_evidence = f"f_case_type={FIXED_KNOWN[menu]}", "外部依据"
        elif menu in SHARED_BASE_VIEWS:
            predicate, predicate_evidence = "", "库内无谓词证据"
        else:
            predicate, predicate_evidence = "", "非共享底表"

        mapped = unmapped = 0
        emitted = set()
        for t, info in tbl_info.items():
            pcset = {c: dt for c, dt in p.cols_of(t)} if p.rows_of(t) is not None else {}
            # 子表行来源可能与菜单级 demo 不同；V2 未建模的子表没有行来源
            if (menu, t) in SUB_ROW_SOURCES:
                row_tbl, row_join = SUB_ROW_SOURCES[(menu, t)]
                tcols, join = p.demo_cols(row_tbl), None
            elif t in CASE_SUBTABLES_UNMODELED:
                row_tbl, row_join, tcols, join = "", "", set(), None
            else:
                row_tbl, row_join, tcols, join = demo, ref_join, dcols, ref_join
            trows = p.demo_rows(row_tbl) if row_tbl else 0
            flds = info["fields"]
            if not flds and p.rows_of(t) is not None:
                # 无可视化字段定义时，按物理表实际列反推
                flds = [{"field": c, "fieldName": guess_label(c)} for c, _ in p.cols_of(t)]
            for f in flds:
                fkey = f.get("field")
                label = f.get("fieldName")
                if not fkey or fkey in SKIP or fkey in emitted:
                    continue
                emitted.add(fkey)
                # 配置列名可能带 tableField 前缀，匹配时用物理列名
                match_col = fkey.split("-", 1)[1] if "-" in fkey else fkey
                if fkey == "f_case_type" and view_type:
                    # 菜单在共享底表上固定写入同一病例类型
                    v2, how, src = None, f"按菜单写入固定值「{view_type}」", "菜单常量"
                elif fkey == "f_case_type_id" and view_type:
                    # 病例类型主键按固定类型名反查 ei_case_type.f_id
                    v2, how, src = None, f"按固定类型「{view_type}」反查 ei_case_type.f_id", "菜单常量"
                else:
                    v2, how, src = (review_match(menu, t, match_col, label, tcols, join, row_tbl)
                                    or match_v2(label, match_col, tcols, v2_all, ref_cols, join))
                exists = fkey in pcset
                # 配置里的列名带 tableField 前缀（如 tableField160-f_code），
                # 物理表列名是 f_code，需要剥前缀再判定
                if not exists and "-" in fkey:
                    tail = fkey.split("-", 1)[1]
                    exists = tail in pcset
                if not exists:
                    v2, how, src = None, f"{how}；物理表无此列", "无来源"
                mapped += bool(v2)
                unmapped += (not v2)
                rows.append({
                    "菜单": menu, "模型ID": model_id, "模型类型": model_kind,
                    "视图谓词": predicate, "谓词证据": predicate_evidence,
                    "表角色": info["kind"], "物理表": t,
                    "物理表行数": p.rows_of(t), "关联主表": info["rel"], "外键字段": info["fk"],
                    "平台列名": fkey, "平台列标签": label or "",
                    "平台列类型": pcset.get(fkey, pcset.get(match_col, f.get("dataType") or "")),
                    "物理表含该列": "是" if exists else "否",
                    "V2行来源表": row_tbl or "无对应", "V2关联键": row_join or "",
                    "V2行数": trows,
                    "V2列名": v2 or "", "匹配方式": how, "取值来源": src,
                    "状态": ("列不存在" if not exists else status_of(src)),
                })
        for enc, (full, bind) in forms.get(menu, {}).items():
            if enc in SKIP or enc in emitted:
                continue
            emitted.add(enc)
            tbl = bind if bind and p.rows_of(bind) is not None else main_tbl
            pcset = {c: dt for c, dt in p.cols_of(tbl)} if p.rows_of(tbl) is not None else {}
            if (menu, tbl) in SUB_ROW_SOURCES:
                row_tbl, row_join = SUB_ROW_SOURCES[(menu, tbl)]
                tcols, join = p.demo_cols(row_tbl), None
            elif tbl in CASE_SUBTABLES_UNMODELED:
                row_tbl, row_join, tcols, join = "", "", set(), None
            else:
                row_tbl, row_join, tcols, join = demo, ref_join, dcols, ref_join
            trows = p.demo_rows(row_tbl) if row_tbl else 0
            # 表单配置列名可能带 tableField 前缀（tableField160-f_code），
            # 匹配与存在性判定都使用剥离后的物理列名
            match_col = enc.split("-", 1)[1] if "-" in enc else enc
            if re.fullmatch(r"tableField\d+", enc) and "f_id" in pcset:
                # 纯 tableFieldN 是子表主键占位，物理列为 f_id
                exists = True
                how, src = "子表主键别名（物理列 f_id）", "平台管理"
                v2 = None
            else:
                v2, how, src = (review_match(menu, tbl, match_col, full, tcols, join, row_tbl)
                                or match_v2(full, match_col, tcols, v2_all, ref_cols, join))
                exists = enc in pcset or match_col in pcset
            if not exists:
                v2, how, src = None, f"{how}；物理表无此列", "无来源"
            mapped += bool(v2)
            unmapped += (not v2)
            rows.append({
                "菜单": menu, "模型ID": model_id, "模型类型": model_kind,
                "视图谓词": predicate, "谓词证据": predicate_evidence,
                "表角色": "表单/列定义", "物理表": tbl,
                "物理表行数": p.rows_of(tbl), "关联主表": "", "外键字段": "",
                "平台列名": enc, "平台列标签": full or "",
                "平台列类型": pcset.get(enc, pcset.get(match_col, "")),
                "物理表含该列": "是" if exists else "否",
                "V2行来源表": row_tbl or "无对应", "V2关联键": row_join or "",
                "V2行数": trows,
                "V2列名": v2 or "", "匹配方式": how, "取值来源": src,
                "状态": ("列不存在" if not exists else status_of(src)),
            })

        summary.append({
            "菜单": menu, "模型ID": model_id, "模型类型": model_kind,
            "视图谓词": predicate, "谓词证据": predicate_evidence,
            "主表": main_tbl, "主表行数": main_rows,
            "主表来源": tbl_info[main_tbl]["src"], "子表": "; ".join(subs),
            "V2行来源表": demo or "无对应", "V2关联键": ref_join or "", "V2行数": drow,
            "平台字段数": mapped + unmapped, "已映射": mapped, "未匹配": unmapped,
            "视图病例类型": view_type, "状态": "",
        })

    inventory = []
    for menu in menus:
        info = menu_models.get(menu)
        cands = []
        for c in model_candidates.get(menu, []):
            if c not in cands:
                cands.append(c)
        chosen = info["model_id"] if info else ""
        multi = bool(chosen and len(cands) > 1)
        inventory.append({
            "菜单": menu,
            "选中模型ID": chosen,
            "选中视觉名称": vis_names.get(chosen, ""),
            "选中主表": vis_mains.get(chosen, ""),
            "候选模型ID": "; ".join(cands),
            "候选视觉名称": "; ".join(vis_names.get(c, "(缺失)") for c in cands),
            "候选主表": "; ".join(vis_mains.get(c, "(无)") for c in cands),
            "候选数": len(cands),
            "状态": ("已定位" if (chosen and (not multi or menu in MULTI_RESOLVED)) else
                     "多候选已择一，需复核" if multi else
                     "已定位" if chosen else
                     "候选均无视觉配置" if cands else "无moduleId"),
            "选择依据": (MULTI_RESOLVED.get(menu, "需人工确认") if multi else ""),
        })
    return rows, summary, inventory


def self_test():
    """离线自检：不连库，验证匹配规则与标签字典的行为"""
    dcols = ["id", "patient_name", "gender", "certificate_number", "phone", "address",
             "case_no", "case_type", "registered_date", "event_id", "patient_id",
             "material_code", "material_name", "specification", "unit", "qty", "status"]
    failed = []
    cases = [
        ("物资名称", "inputFieldabc123", "material_name", "标签精确匹配", "直接取值"),
        ("病人id", "f_patient_id", "patient_id", "外键对应", "直接取值"),
        ("事件id", "f_event_id", "event_id", "外键对应", "直接取值"),
        ("创建人", "f_creator_user_id", None, "平台管理列", "平台管理"),
        ("未知标签", "inputFieldzzz999", None, "未匹配", "无来源"),
    ]
    # 平台冗余列：V2 patients 已脱敏，标记 V2无该字段
    v2_all = {"patient_name", "gender", "certificate_number", "patient_id", "event_id"}
    got, how, src = match_v2("病人姓名", "f_patient_name", ["patient_id"], v2_all)
    if src != "V2无该字段":
        failed.append(("冗余列-已脱敏", got, how, src))
    # 平台常量列：V2 有对应列时直接取值
    got, how, src = match_v2("登记日期", "f_registration_date", ["registered_date"], v2_all)
    if (got, src) != ("registered_date", "直接取值"):
        failed.append(("常量列推导", got, how, src))
    # 平台常量列：V2 无对应列时标记无来源
    got, how, src = match_v2("隔离天数", "f_isolation_days", ["id"], v2_all)
    if src != "无来源":
        failed.append(("常量列缺失", got, how, src))
    # 共享底表：行来源表无病例字段时，经关联键回填 cases
    ref_cols = {"id", "patient_id", "event_id", "case_no", "registered_date", "status", "cohort"}
    got, how, src = match_v2("病例编号", "f_event_number", ["source_case_id"], v2_all,
                              ref_cols, "source_case_id")
    if src != "关联回填" or "source_case_id" not in (got or ""):
        failed.append(("共享底表回填", got, how, src))
    for label, col, want_col, want_how, want_src in cases:
        got, how, src = match_v2(label, col, dcols)
        if got != want_col or how != want_how or src != want_src:
            failed.append((label, col, want_col, want_how, want_src, got, how, src))
    assert len(MENUS) == 28, f"菜单数应为 28，实际 {len(MENUS)}"
    assert "密接名单" in MENUS and "密切名单" not in MENUS, "必须使用真实库菜单名「密接名单」"
    assert set(FIXED_KNOWN) <= set(SHARED_BASE_VIEWS), "固定分类必须属于共享底表菜单"
    assert set(MULTI_RESOLVED) <= set(MENUS), "多候选复核结论必须对应已登记菜单"
    for menu, value in FIXED_KNOWN.items():
        assert SHARED_BASE_VIEWS[menu][0] == value, f"{menu} 的固定分类与 SHARED_BASE_VIEWS 不一致"
    for m in ("病例录入", "密接名单", "用户反馈"):
        assert m in DEMO_FOR_MENU, f"{m} 缺少 V2 映射声明"
    # 分域评审：空标签的字典外键不得命中行来源表首列 id
    got, how, src = match_v2("", "f_case_type_id", ["id"], v2_all)
    if got == "id":
        failed.append(("空标签字典外键", got, how, src))
    # 分域评审：cohort 是队列标识，不是病例来源
    got, how, src = match_v2("病例来源", "f_case_source", ["cohort"], v2_all)
    if src != "无来源":
        failed.append(("病例来源-cohort", got, how, src))
    # 分域评审逐列结论
    review_cases = [
        ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_code", "物资编号",
         {"material_code"}, "", "inbound_lines", "material_code", "直接取值"),
        ("应急物资入库单", "ei_emergency_supplies_procurement_subtable", "f_name", "物资名称",
         {"material_id"}, "", "inbound_lines", "material_id -> materials.material_name", "关联回填"),
        ("应急物资库", "ei_contingency_plan", "f_outbound_shipments", "出库数量",
         {"opening_qty"}, None, "inventory", None, "无来源"),
        ("协查任务", "ei_investigative_task", "f_case_id", "协查关联病例id",
         {"id"}, None, "cooperation_tasks", None, "无来源"),
        ("应急队员信息表", "mt806898396055996165", "inputFieldd367e6", "身份证号码",
         {"id"}, None, "members", None, "V2无该字段"),
        ("人员证书及经历库", "ct806889173360314117", "inputField63e8b9", "证书名称",
         set(), None, "", "certificate_details_json.type", "派生取值"),
        ("人员证书及经历库", "ct806889173360314117", "f_son_foreign_id", "二级明细-外键",
         set(), None, "", None, "平台管理"),
        ("流调方式", "ei_investigation_method", "f_investigation_method", "流调方式名",
         set(), None, "", None, "V2无该字段"),
    ]
    for menu, table, col, label, dcols2, ref_join, row_tbl, want_col, want_src in review_cases:
        got, how, src = review_match(menu, table, col, label, dcols2, ref_join, row_tbl)
        if (got, src) != (want_col, want_src):
            failed.append((menu, table, col, want_col, want_src, got, how, src))
    # 事件名称两跳回填
    for menu, dcols2, ref_join, row_tbl, want in [
        ("病例录入", {"event_id"}, None, "cases", "event_id -> events.display_name"),
        ("信息采集", {"case_id"}, "case_id", "information_collection",
         "case_id -> cases.event_id -> events.display_name"),
    ]:
        got, how, src = review_match(menu, "ei_case_entry", "f_event", "事件名称", dcols2,
                                     ref_join, row_tbl)
        if src != "关联回填" or got != want:
            failed.append((menu, "f_event", want, got, how, src))
    # 未建模子表：父键平台管理，其余 V2无
    for col, want_src in [("f_case_id", "平台管理"), ("f_sampling_time", "V2无该字段")]:
        got, how, src = review_match("信息采集", "ei_history_sampling", col, "", set(), None, "")
        if src != want_src:
            failed.append(("未建模子表", col, want_src, got, how, src))
    if failed:
        for f in failed:
            print("FAIL", f)
        return 1
    print(f"self-test OK: {len(cases)} 条匹配规则 + 冗余列回填规则 + 菜单清单校验通过")
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default=os.environ.get("DB_HOST"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("DB_PORT", "3318")))
    ap.add_argument("--user", default=os.environ.get("DB_USER", "root"))
    ap.add_argument("--password", default=os.environ.get("DB_PASSWORD"))
    ap.add_argument("--db", default=os.environ.get("DB_NAME", "ods_qingbaijiang"))
    ap.add_argument("--demo-db", default=os.environ.get("DEMO_DB_NAME", "qbj_demo_v2_import"))
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if args.self_test:
        return self_test()
    if not args.host or args.password is None:
        print("需要 --host/--password 或 DB_HOST/DB_PASSWORD 环境变量", file=sys.stderr)
        return 1

    try:
        p = Platform(args.host, args.port, args.user, args.password, args.db, args.demo_db)
    except Exception as e:
        print(f"数据库连接失败: {e}", file=sys.stderr)
        return 1

    rows, summary, inventory = build(p, MENUS, DEMO_FOR_MENU)

    with open(os.path.join(OUT_DIR, "field_mapping.csv"), "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)
    with open(os.path.join(OUT_DIR, "menu_summary.csv"), "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(summary[0].keys()))
        w.writeheader()
        w.writerows(summary)
    with open(os.path.join(OUT_DIR, "model_inventory.csv"), "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(inventory[0].keys()))
        w.writeheader()
        w.writerows(inventory)

    total = sum(s["平台字段数"] for s in summary)
    by_src = {}
    by_state = {}
    for r in rows:
        by_src[r["取值来源"]] = by_src.get(r["取值来源"], 0) + 1
        by_state[r["状态"]] = by_state.get(r["状态"], 0) + 1
    print(f"映射行 {len(rows)}，菜单 {len(summary)}，平台字段 {total}")
    print("  按取值来源:", " / ".join(f"{k} {v}" for k, v in sorted(by_src.items())))
    print("  按状态:", " / ".join(f"{k} {v}" for k, v in sorted(by_state.items())))
    pending = [i["菜单"] for i in inventory if i["状态"] != "已定位"]
    print(f"  模型定位: {len(inventory) - len(pending)}/{len(inventory)} 唯一确定"
          + (f"；待复核 {pending}" if pending else ""))
    for s in summary:
        print(f"  {s['菜单']:<12} model={str(s['模型ID'])[:20]:<22} "
              f"{str(s['主表'])[:26]:<28} 字段={s['平台字段数']:<4} 已映射={s['已映射']:<4} "
              f"未匹配={s['未匹配']:<4} 证据={s['谓词证据']}")
    p.conn.close()
    # 无来源字段存在、或模型未唯一确定时，不宣告闭环
    if by_src.get("无来源", 0) != 0 or pending:
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
