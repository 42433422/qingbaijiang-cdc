# 平台真实模型适配与存量数据修复门禁

## 交付范围与严格边界
本提交不访问线上数据库、不包含凭据或患者资料。用户提供的 30 动态菜单、9 个 base_module_form 覆盖、12 个共享病例视图及各异常数量是待回源确认的观察值。当前仓库没有实际数据库连接器/完整配置导出。不得把同规模合成夹具的前后计数冒充真实库修复。

## 物理模型映射
仅使用 base_visual_dev.f_tables_data；按 typeId=1 主表、typeId=0 子表及 relationTable 建立父子关系，交叉校验实际 SQLite 快照的物理表与列。匿名列由配置中的中文标签唯一解析，缺字段、歧义、缺子表键、缺物理列时拒绝。base_module_form 不参与解析。当前默认键 table/typeId/relationTable/tableField/relationField/fields/field/fieldName 是明确的输入合同，尚未取得真实 JSON 原样，因此支持通过 contract.dialect 显式适配，绝不自动猜键。完整菜单 inventory 必须来自授权导出，不能用已有 39 模板替代。动态数30和共享数12为待核对的独立口径。

## 共享底表及主数据
十二个菜单的 V2 来源固定分离于真实视图谓词，密接名单（用户亦称密切名单）=无症状感染者、确诊名单=确诊病例；其他十项必须提供真实谓词证据，不将未知分类假设为已确认。固定分类按 ei_case_type.f_casetype 唯一反查 f_id。已批准源记录→物理 f_id 映射为前提，按物理 ID 聚合，跨视图冲突拒绝，无逐菜单 INSERT。contacts/secondary_contacts 的 source_case_id 是接触来源，不是联系人本人的物理病例键。V2 patients 不含平台九个身份字段；禁止生成/猜配/插入病人，需人工核准稳定 token→现有 f_id 映射；合成事务测试从已有病人主表复制字段，不输出个体记录。

## 只读核验
```sh
python platform_repair/reconcile.py v2-inventory --root .
python platform_repair/reconcile.py audit --snapshot /path/to/authorized-readonly.sqlite --contract /path/to/contract.json
```
第二条仅支持授权的 SQLite 快照，使用 mode=ro/query_only，不是线上 MySQL/PostgreSQL 执行器。contract 示例为结构示意，须填写完整真实 inventory 及权威配置，不能直接用示例验证生产。
审计输出仅配置与聚合计数，包括非法是/否、三个FK同时为空、各FK悬空、名称/ID一致性、任务悬空、子表缺失/孤儿、字典描述错位（无权威描述时为 null）。不得提交真实数据或行级映射文件。

## 实际修复器验证
```sh
python -m unittest discover -s platform_repair -p 'test_*.py' -v
```
以 in-memory SQLite 合成夹具重现用户报告的规模：42个菜单(30动态+12共享)、9个旧表配置、2600已有合成病人、4600病例、2441悬空任务、7个错位描述、两组302单各1子表行。显式批准合成字典、状态、病人、病种、任务和子表明细；事务按稳定物理ID更新而非新建病例/患者，补齐602条合成明细，逐行CAS和回读，事务内全局门禁，重复规划0新增，故障注入整笔回滚。合成映射只为测试，不得用于线上。

## 真实闭环剩余门槛
1. 获取真实数据库类型、完整可视化配置与物理schema（含父子键及租户/软删除语义），独立只读统计，确认菜单数和每个实际过滤谓词。
2. 权威审核七条字典描述、每个病例及状态的正式枚举、2600现有病人稳定映射、病种/任务真实主键、每份单据完整明细与库存过账事实。不能按数量或名称硬配。V2另400个新对象无真实身份映射，不允许导入。
3. 在经授权的隔离演示库中实现正式数据库适配器与事务、备份/恢复、唯一键及并发锁；用独立回读验证真实表/视图/报表，不得因离线CI通过签发真实修复回执。
4. 保存固定快照、批准映射及前后聚合差异（敏感资料不入仓），逐条关闭异常；真实库写入目前 BLOCKED，未知值不得猜测。生产状态始终未验收。
