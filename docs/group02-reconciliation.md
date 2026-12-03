# 工作组02：演示数据只读核验与闭环门禁（P0）

## 基线与范围
- 源码基线：`3420b1f255703de66fdcd2c42385156c29faf66b`；仅仓库演示数据，禁止把模拟记录写入真实疾控业务环境。
- 历史报告时间：2026-12-02T16:04:03.005275；目标5620、历史列表可见0、历史接口报告成功5081（并非持久化证明）。
- 本仓库没有平台后端源码、数据库迁移、查询过滤配置或历史导入脚本实体。不能据此认定服务器修复完成。

## 执行
Node.js 18+，无需依赖或网络。执行：

```sh
node scripts/group02_audit.test.mjs
node scripts/group02_audit.mjs
node scripts/group02_audit.mjs --evidence /secure/local/group02-evidence.json
```
退出码：0=提交证据通过结构/身份/计数门禁（仍须独立验证来源）；2=尚未闭环（包括未提供实时证据）；1=输入或程序异常。脚本只读取本地文件、输出汇总，不发送请求、不修改数据库、不输出 CSV 个体记录。报告中 sourceErrors 为阻断项，sourceWarnings 为需在真实演示环境确认的字段值。仅在授权演示/测试环境采集证据。

## 已定位与实际处理顺序
|任务|实际数据结构/历史问题|后续动作|
|---|---|---|
|02-01 应急预案|ei_emergency_equipment；f_file 必填上传组件，f_event_type 为事件关联；120条新增失败|通过平台支持的真实演示附件上传流程取得有效文件引用，核对事件关联及字典编码，验证单条完整读回后再经授权分批处理。禁止伪造文件引用。|
|02-02~05 名单|同一底表 ei_case_entry；f_case_type_id 关系字段与 f_case_type 显示字段；历史接口报告成功4131，列表0|获取各模型的实际列表过滤条件和病例类型字典，核验已持久化记录的正确类别、权限及真实模型读回；次密19条网络失败必须先查身份再决定重试。禁止仅凭成功回执重导。|
|02-06~07 协查|同一底表 ei_case_entry；f_investigative_task_id 必填，任务方式名称/流调方式字段及两列病例类型；历史成功950、列表0|核验任务真实ID、任务方式及本区/外区过滤；模板中的病例类型与病例类型_2 分别映射 f_case_type_id 与 f_case_type。以权威协查病例录入模型和目标列表对照，不按菜单名称猜测归属。|
|02-08 用户反馈|主表 mt803536236462475013、子表 ct803536236470863621；姓名 roleSelect、处理明细 table；400条系统异常|核实角色选择器真实值结构、子表序列化契约及服务端异常日志；仅用演示角色与数据。|

先用只读查询核实底表、关联、租户/组织权限、实际过滤条件与统计口径；逐个核对 5620 个源身份，不得把存在但不可见的记录当缺失，也不得在共享底表重复计数。只有在得到授权且确认不存在的演示记录才进入另行审批的写入方案。生产数据、凭据、令牌及可识别健康信息不得出现在 PR、日志或证据文件中。

## 本地证据格式（示例，非真实回执）
```json
{
  "version": 1, "environment": "demo", "complete": true,
  "batch": "approved-demo-batch", "sourceRevision": "3420b1f255703de66fdcd2c42385156c29faf66b",
  "observedAt": "2026-12-03T00:00:00Z",
  "modules": [{
    "id": "02-01", "modelId": "623540675450843141", "complete": true,
    "storageRef": "local-audit-storage-reference", "listRef": "local-audit-list-reference",
    "statsRef": "local-audit-stats-reference", "identityRef": "local-identity-crosswalk",
    "mappingRef": "local-field-mapping-review", "filterRef": "local-filter-review",
    "listCount": 1, "statsCount": 1,
    "records": [{"sourceId": "example-source-id", "persisted": true, "visible": true, "recordRef": "example-opaque-demo-record-id"}]
  }]
}
```
实际证据必须含八个模块、全部源 CSV ID，及独立底表/列表/统计/身份映射/字段映射/过滤条件的本地证据引用；counts 均为本演示批次的独立核验数量，不是全表总数。recordRef 必须是同一物理表中的稳定不透明标识；禁止使用姓名、电话、证件号。persisted/visible 均为实际布尔结果，不允许未知状态伪装成 false；尚未完整观察时不要提交 complete=true。缺失项不允许 recordRef。证据文件只保存在受控本地，不提交 Git。门禁校验声明结构及一致性，不自行访问或认证远程证据；独立验收人员必须核对引用、sourceRevision、观察时间和批次归属后才可确认闭环。

## 当前验收
本次仅做仓库离线核验和测试：5620条CSV，12项程序检查通过。历史报告原样保留。缺少实时证据，八模块最终验收均未通过；不提交生产写入脚本，不虚构成功回执，不直接合入 main。
