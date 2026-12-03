# WG13 平台字段映射表

把「关联修复版_V2_仅演示」数据集的规范字段名，映射到青白江疾控平台实际表单的物理列。

**状态：离线只读映射，不执行任何写入。** 本目录不连接生产系统 `222.212.85.176:16100`，
不写 `ods_qingbaijiang`，不写 `qbj_demo_v2_import`。仅读取平台配置表与物理表结构。

## 输出

| 文件 | 内容 |
|---|---|
| `field_mapping.csv` | 逐字段映射明细（675 行） |
| `menu_summary.csv` | 28 个菜单的汇总（模型 ID、主表、V2 来源、映射率、谓词证据） |
| `model_inventory.csv` | 模型定位清单：选中/候选模型 ID、视觉名称、主表、选择状态与选择依据 |
| `generate_mapping.py` | 生成器，含 `--self-test` 离线自检 |

`field_mapping.csv` 每行一个平台字段，列含义：

- `菜单` / `模型ID` / `模型类型` / `视图谓词` / `谓词证据`：菜单与视觉模型的对应关系
- `表角色` / `物理表` / `物理表行数`：目标落点
- `关联主表` / `外键字段`：子表与其父表关系
- `平台列名` / `平台列标签` / `平台列类型`：平台侧字段定义
- `物理表含该列`：该列是否真实存在于物理表
- `V2行来源表` / `V2关联键` / `V2行数`：V2 数据来源及其关联键
- `V2列名` / `匹配方式` / `取值来源`：映射结论
- `状态`：已映射 / 关联回填 / 派生取值 / 菜单常量 / 平台管理 / V2无该字段 / 无来源 / 列不存在

## 模型定位方式

与仓库 `platform_repair` 一致，使用 **model_id 驱动**，而不是按菜单名匹配：

1. 从 `base_module.f_property_json.moduleId` 取菜单的视觉模型 ID；
2. 用该 ID 查 `base_visual_dev.f_id`；
3. 菜单自身的 `f_id` **不等于** 视觉模型 ID，不能拿来查。

同名菜单可能有多个 moduleId。选择规则依次为：

1. 主表以 `ei_` 开头的业务模型优先；
2. 视觉模型名称与菜单名一致；
3. 保持原序。

所有候选都会写入 `model_inventory.csv`，并附「选择依据」。当前 28 个菜单全部唯一确定
（`28/28`），其中 2 个存在多候选，已用库内证据复核：

| 菜单 | 选中 | 候选 | 复核结论 |
|---|---|---|---|
| 事件管理 | `565820472139186629` / `ei_event` | `469065268790880645` / `mt294090217118276613`（31 字段） | 采用 `ei_event`。其 8 条列绑定全部指向 `ei_event` 且启用，物理表 1,352 行；另一候选主表 0 行，31 个标签是 OA 药品差错示例（上报部门/药剂科分部门/差错人员/药品名称），且无任何表单或列绑定，属模板遗留。 |
| 应急物资出库单 | `624166358782915141` / `ei_outbound_shipments` | `642374192393619909`（`.关联表单`） | 两模型字段名与类型完全一致（主表 15 列 + 子表 18 列），差异仅审计字段的中文标签为空，选择结果不影响映射。 |

`ei_event` 视觉配置含 15 个字段，其中 11 个是主键/审计/流程列，进入映射的 4 个业务字段为
`f_event_name`、`f_event_time`、`f_event_status`、`f_event_explain`。

## 取值来源的七种判定

| 取值来源 | 含义 | 写入方式 |
|---|---|---|
| 直接取值 | V2 行来源表有同名列 | 一对一写入 |
| 关联回填 | 平台列为外键或冗余快照 | 按外键关联其他表回填 |
| 派生取值 | 平台列需从 V2 的 JSON 明细解析 | 解析 JSON 后取值，不是同名列 |
| 菜单常量 | 平台按菜单写入固定值 | 写入常量或反查字典主键 |
| 平台管理 | 审计/流程列或子表父键 | 由平台在写入时生成，不从 V2 取 |
| V2无该字段 | 平台列有语义，V2 已脱敏或不含该属性 | 保持空值或用既有数据 |
| 无来源 | 需人工补齐或确认业务规则 | 不得臆造 |

## 平台结构的关键事实

### 1. 12 个菜单共用一张底表

`ei_case_entry`（13,082 行）同时承载病例录入、初筛阳性名单、密接名单、次密名单、
确诊名单、开展流调、信息采集、流调完成情况、协查病例流调、协查病例录入、本区协查、
外区协查共 12 个菜单。

注意：真实库菜单名是「密接名单」，不是「密切名单」。两者不可互换，按名称取数时必须使用「密接名单」。

**库内未保存视图过滤谓词。** 核查 `base_module_scheme` 后确认：密接名单、确诊名单只有
「全部数据」方案（`all_data=1`、`condition_json` 为空）；初筛阳性名单、次密名单、病例录入
没有方案；`base_module_column` 的病例类型字段 `f_field_rule=0`、`f_property_json` 为空；
`base_module.f_property_json` 只有 69 字节且不含过滤条件。因此：

| 菜单 | `f_case_type` 固定值 | 依据 |
|---|---|---|
| 密接名单 | 无症状感染者 | 外部依据（与 `platform_repair` 的 `FIXED_KNOWN` 一致） |
| 确诊名单 | 确诊病例 | 外部依据（同上） |
| 初筛阳性名单 / 次密名单 / 其余 9 个 | 不指定 | 库内无谓词证据，需授权导出或后端配置 |

早期版本曾把初筛阳性名单设为「疑似病例」、次密名单设为「无症状感染者」，这两项没有任何库内证据，
已撤回。真实谓词必须来自授权导出或后端配置，不能按菜单名称推断。

因此「行来源」与「视图类型」必须分开确定：行来源是 V2 的子集表
（`screening` / `contacts` / `secondary_contacts` / `confirmed` / `investigations` …），
`f_case_type` 只有在取得谓词证据后才能赋值。

### 2. 动态模型表的匿名列

`mt*` / `ct*` 动态模型表的列名是 `inputField2478f2` 这类无语义 ID，
字段中文标签只存在于 `base_visual_dev.f_tables_data` 的 `fields` 数组里。
`f_tables_data` 中 `typeId` 是**字符串** `"1"`（主表）/ `"0"`（子表），
`relationTable` 指向父表，`tableField` 是子表外键列，`relationField` 是父表主键列。
这是平台表落点的唯一权威来源，`base_module_form` 不参与解析。

真实库 `base_visual_dev` 共 344 个模型：277 个能解析出主表，其中 143 个主表是 `mt*`/`ct*`，
16 个主表是 `ei_case_entry`，118 个是 `lims_*`、`test_*` 等其他表，另 25 个无法解析主表、
42 个 `f_tables_data` 为空。

16 个以 `ei_case_entry` 为主表的模型里，12 个是有效业务菜单，另有 4 个重复或废弃项：
`风险人员名单`、`流调完成情况-废`、`病例流调-新版本`、`开展流调.副本e822b`。
仓库 `platform_repair` 使用「30 动态 + 12 共享」口径，其中 30 与 12 均为待回源确认的报告观察值，
不是本目录实测结果；本目录的 28 菜单是另一组按业务用途选取的集合。

### 3. 演示批次已在库内

历史演示数据由 `f_creator_user_id=349057407209541`、`f_creator_time=2026-12-02` 标识：

| 物理表 | 演示批次 | 表总数 |
|---|---:|---:|
| `ei_case_entry` | 8,942 | 13,082 |
| `ei_event` | 1,350 | 1,352 |
| `ei_patients` | 2,600 | 2,600 |
| `ei_investigative_task` | 600 | 600 |
| `ei_transfer_management` | 600 | 600 |
| `ei_contingency_plan` | 260 | 355 |
| `ei_materials_basic_archives` | 400 | 404 |

历史报告里「病例录入 6501 / 流调完成 5391 / 协查病例录入 2441」等计数，是
`ei_case_entry` 上按不同非空条件统计的视图计数，与物理行数不可直接比较。
已复现：`f_event_id` 非空 = 6,501，`f_investigative_task_id` 非空 = 2,441。

## 当前映射结果

675 个平台字段中：

| 取值来源 | 数量 |
|---|---:|
| 直接取值 | 53 |
| 关联回填 | 63 |
| 派生取值 | 3 |
| 菜单常量 | 4 |
| 平台管理 | 38 |
| V2无该字段 | 457 |
| 无来源 | 57 |

其中 1 条同时标记为配置缺陷：应急物资库的 `f_outbound_shipments`（标签「出库数量」）
来自 `base_module_column` / `base_module_form`（模块 `623849416108880069`，2024-11-12 创建，
仍为启用状态），绑定物理表 `ei_contingency_plan`。该列在 `ods_qingbaijiang` 全库不存在，
视觉模型 `623537583774838789` 中也没有该字段，属遗留表单配置指向无效列，
状态为「列不存在」，不可据此写入。

合计 675。与早期按菜单名匹配的 701 行相比减少 26 行，原因是改用 model_id 后：
事件管理不再误取 OA 示例表的 30 个字段，只保留 `ei_event` 视觉配置的 4 个字段；
人员证书及经历库由子表改为主表，去掉了重复字段。

### 分域评审结论

本次对原有 386 条「无来源」逐域复核，其中 329 条确认 V2 确实不含该属性
（改为「V2无该字段」），57 条仍保留「无来源」。结论如下（未取得证据的一律保留「无来源」，
不改写为映射）。

**病例域（`ei_case_entry` 12 个菜单）**

- `f_event`：改为两跳关联回填。行来源自带 `event_id`（`cases` / `investigations`）时取
  `event_id -> events.display_name`；其余经 `case_id` / `source_case_id -> cases.event_id ->
  events.display_name`。
- `f_disease_id / f_disease_name / f_investigation_method_* / f_investigative_task_way_*`、
  隔离方式/天数/病愈/医院/附件：标记「V2无该字段」，V2 演示集不含这些属性。
- `f_case_type / f_case_type_id`：只有密接名单、确诊名单有外部依据，按「菜单常量」反查字典；
  其余 10 个菜单保留「无来源」，等待视图谓词证据。
- `f_case_source`：改为「无来源」。V2 的 `cohort` 是队列标识，不是病例来源字典，已从
  `FK_MAP` 中移除。
- `f_investigative_task / _id`：协查病例流调、协查病例录入、本区协查、外区协查的行来源
  （`cooperation_investigations` / `cooperation_cases` / `local_assignments` /
  `external_assignments`）有 `task_name`，按「直接取值」写入名称；其余 8 个菜单的 V2
  行来源表没有任务外键，保留「无来源」。
- 未建模的 4 张子表（`ei_historical_epidemiology` / `ei_history_sampling` / `ei_vaccination` /
  `ei_tracking`）：父键列（`f_case_entry_id` / `f_case_id`）标记「平台管理」（导入器写入子表
  父键），其余业务列标记「V2无该字段」。
- `f_son_foreign_id`：这是「二级明细-外键」，一级父键 `f_foreign_id` 在 `SKIP` 中不输出，
  按「平台管理」处理。

**物资域**

- 入库/出库明细的 V2 行来源不是单据头，而是独立子表 `inbound_lines` / `outbound_lines`
  （各 300 行），按表级覆盖（见下节）。
- 入库明细：`f_code -> material_code`、`f_number -> qty`、`f_unit -> unit`、
  `f_lot_number -> batch_no` 直接取值；`f_name / f_specification` 经 `material_id ->
  materials` 关联回填；有效期/供应商/单价/品牌/类别标记「V2无该字段」。
- 出库明细：`f_contingency_id -> lot_id -> inventory.id` 关联回填；`f_code / f_lot_number /
  f_out_number` 直接取值；`f_name` 关联回填；`f_available_quantity` 保留「无来源」
  （需按库存实时计算）；`f_outbound_id` 与 `f_order_id` 为「平台管理」。
- 单据头申请人、申请人科室、申请原因、单据头批次号：保留「无来源」；申请日期/栏目字段
  标记「V2无该字段」。
- 物资库：品牌/类别/流水号/在途数量/盈亏值/盈亏状态/有效期标记「V2无该字段」；
  `f_available_quantity -> inventory.closing_qty` 为**语义推断**（可用数量按期末结存），
  **需业务确认**；`f_outbound_shipments` 无来源且物理列不存在。
- 物资基础档案：品牌/类别标记「V2无该字段」。

**事件域**

- `ei_event.f_event_status / f_event_explain`、应急预案 6 字段、队员岗位/任务状态/
  职位/身份证号/国籍/任务次数/任务完成数：标记「V2无该字段」。
- 协查任务：`f_investigative_task -> task_name` 直接取值；时间/单位/状态/描述标记
  「V2无该字段」；`f_case_id` 保留「无来源」——任务与病例的关系在
  `cooperation_cases.primary_task_id`，任务表没有病例标量列。
- 应急队伍子表：`队员名称 -> members.display_name`，按 `members.team_id -> teams.id` 展开，
  关联回填。
- 人员证书及经历库：`inputField63e8b9 -> certificate_details_json.type`、
  `datePickerFieldbd5750 -> certificate_details_json.expires_date`、
  `inputField1230c5 -> experience_details_json.activity` 为「派生取值」（解析 JSON）；
  等级/文件/内容/分数标记「V2无该字段」；主表 `member_id -> members.display_name` 关联回填。
- 用户反馈：11 个字段全部「V2无该字段」，V2 演示集无反馈数据，平台反馈表 0 行。
- 应急预案管理：6 个字段全部「V2无该字段」，V2 `emergency_plans` 只有事件/版本，
  与平台预案属性不对应，平台预案表 0 行。

**字典域**

- 病例类型、发现方式、接触方式、流调方式、协查任务方式 5 个字典菜单全部标记
  「V2无该字段」：字典由平台维护，V2 演示集不含字典数据，导入器不写字典菜单。
- `DICT_LOOKUP` 的字典列名已按物理表实测修正；同时修复空标签误配问题
  （`norm("")` 是任何串的子串，曾把无标签的字典外键误配成行来源表的 `id`）。

### V2 子表行来源

平台子表与 V2 行来源不是同名表，需按菜单显式覆盖：

| 菜单 | 平台子表 | V2 行来源表 | 关联键 |
|---|---|---|---|
| 应急物资入库单 | `ei_emergency_supplies_procurement_subtable` | `inbound_lines` | `order_id -> inbound_orders.id` |
| 应急物资出库单 | `ei_outbound_sub` | `outbound_lines` | `order_id -> outbound_orders.id` |
| 应急队伍 | `ct806899121339238149` | `members` | `team_id -> teams.id` |

其余菜单仍按主表 `DEMO_FOR_MENU` 的行来源取数；未建模的 4 张病例子表不设行来源
（`V2行来源表=无对应`）。关联覆盖率实测 100%：`inbound_lines.order_id`、
`outbound_lines.order_id`、`outbound_lines.lot_id`、`lines.material_id` 等均无悬空。

## 已确认的数据缺陷

导入前必须先修复，否则会把缺陷带进平台：

1. **`ei_case_type` 字典描述串位**：7 条记录的 `f_casetype_description` 全部错行
   （「聚集性病例 → 指确诊病例的判定与登记标准」），属导入时按序号错位写入。
2. **枚举字段被布尔值污染**：`ei_case_entry.f_case_type` 有 1,595 行「是」、1,605 行「否」；
   `f_status` 有 847 行「是」、894 行「否」。源 CSV 的 DISPLAY_ONLY 字段被当作枚举写入。
3. **关联缺失**：`ei_case_entry` 中 4,600 行同时缺 `f_patient_id`、`f_disease_id`、
   `f_case_type_id`（三者数量完全相等，为同一批写入）。
4. **外键悬空**：事件引用 4,402 条、病人引用 3,864 条、任务引用 2,441 条（后者为 100%）指向不存在的记录。
5. **单据缺明细**：入库单、出库单各 302 行，明细子表各仅 1 行，无法按「期初+入库-出库」对账。

## 阻断项

映射表已可支撑导入器编写，但以下条件未满足，**不得据此对生产库执行写入**：

1. **V2 `patients` 已脱敏**：只有 `id / identity_token / source_object_id / cohort / data_class`，
   不含姓名、性别、证件号、电话、地址、职业、住址。平台 `ei_patients` 与
   `ei_case_entry.f_patient_*` 共 9 个字段因此标记为「V2无该字段」，
   只能复用库内既有的 2,600 行真实数据，不能用 V2 产生新病人。
2. **字典主键缺失**：V2 无 `ei_case_type`、`ei_diseas`、`ei_discovery_method`、
   `ei_contract_method`、`ei_investigation_method` 的主键，需按名称反查，
   且名称必须落在平台字典的实际取值范围内。
3. **12 个菜单共享底表且视图谓词未知**：若各菜单独立导入，同一条病例会被重复写入并互相污染
   `f_case_type`。必须按菜单合并为一次写入。但库内没有保存任何 `f_case_type` 过滤谓词，
   除密接/确诊外，其余 10 个菜单的分类必须先从授权导出或后端配置取得证据，不得按名称推断。
   这也是剩余 57 条「无来源」的主因：病例域 49 条（病例来源 12、病例类型/ID 20、
   协查任务关联 16、协查任务 `f_case_id` 1），物资域 8 条（入库头申请人/科室/原因/批次号 4、
   出库头申请人/科室 2、出库明细可用数量 1、物资库出库数量 1）。导入时必须留空或由业务补录。
4. **无幂等与回滚机制**：平台侧无批次号、无原子唯一键、无回滚执行器。
   参考实现见 `tools/wg10/import_gate.cjs`，其 `executionAllowed` 恒为 `false`。
5. **事件表缺业务编号**：`ei_event` 无事件编号字段，1,352 行只有 151 个不同名称，
   事件无法唯一标识，跨表关联只能靠名称匹配。
6. **菜单名称必须以真实库为准**：真实库是「密接名单」，历史文档中出现的「密切名单」查不到。
   按名称建立 inventory 时，名称写错会直接导致模型加载失败。

## 与 `platform_repair` 的关系

仓库 `platform_repair/`（PR #17）与本目录解决不同层面的问题，二者互补：

| 维度 | `platform_repair` | 本目录 `wg13-field-mapping` |
|---|---|---|
| 目标 | 修复存量病例/字典/单据缺陷的门禁与事务 | V2 新数据到平台物理列的字段映射 |
| 模型定位 | 由 inventory 显式给 `model_id`，查 `base_visual_dev.f_id` | 同样由 `moduleId` 驱动，并输出全部候选供复核 |
| 共享底表 | 要求 12 个视图谓词全部有 evidence | 记录谓词缺失，只保留 2 个有依据的固定分类 |
| 病人 | 禁止生成/猜配，复用 2,600 行既有病人 | 标记 9 个身份字段为「V2无该字段」 |
| 写入 | 仅限内存 SQLite 合成夹具，事务 + CAS + 回滚 | 不执行任何写入 |

已验证的接口约定：菜单 `f_property_json.moduleId` 等于 `base_visual_dev.f_id`，
而菜单自身的 `f_id` 不等于该值。因此 `platform_repair` 用 `model_id` 查询的方式是正确的；
本目录按名称匹配也能命中，但按 `model_id` 更稳妥。

`platform_repair` 的单元测试在本机 6/6 通过；其合成夹具为 2,600 病人 + 4,600 病例，
只覆盖存在缺陷的那部分病例，不代表真实库 13,082 行全量。

## 复现

```bash
# 离线自检，不连库
python tools/wg13-field-mapping/generate_mapping.py --self-test

# 重新生成映射表（只读访问平台配置与结构）
export DB_HOST=192.168.31.2 DB_PORT=3318 DB_USER=root DB_PASSWORD=...
python tools/wg13-field-mapping/generate_mapping.py
```

退出码：`0` = 全部字段有来源且模型唯一确定；`2` = 存在「无来源」字段
（当前 57 条，另有 1 条物理列不存在）；`1` = 输入异常。

生成后会打印模型定位结果，当前为 `28/28 唯一确定`。

## 禁止事项

不得把本目录的映射表当作生产入库依据，不得据此写入
`222.212.85.176:16100` 或任何生产库。不得导入真实患者、身份信息、密码或生产连接串。
