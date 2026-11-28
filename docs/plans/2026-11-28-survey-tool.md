# 问卷测评工具 — 实施计划

日期：2026-11-28
范围：`协作工具 → OPI 测评` 扩展为「问卷测评」，支持导入 DOCX → 自动生成量表 → 编辑 → 发送 → 追踪 → 导出 → 与统计分析 / 团队分析 / 报告中心整合。

---

## 0. 现状与差距

| 能力 | 现状 | 差距 |
|------|------|------|
| 问卷结构 | `Assessment_Survey.template` 硬枚举 `opi\|likert\|360`，题目写死在前端 | 需要 `questions` 数据化 |
| 填写页 | `app/survey/[invite_token]/page.tsx` 277 行，写死「最像我 / 最不像我」五选二 | 需要通用题型渲染器 + 分支 |
| 匿名 | `anonymous` 字段存在但**全链路未使用** | 需要共享链接模式 |
| 名单 | `add_participants(names, department)` 只有姓名 | 需要姓名/部门/邮箱/微信/工号 + 文件导入 |
| 导出 | 无 | 需要 CSV/XLSX |
| 发送 | 无（后端无任何邮件/微信代码） | 需要 SMTP + 企业微信（可选） |
| 统计 | `compute_survey_stats` / `OPIStatsTab` 全 OPI 专用 | 需要通用维度统计 |
| 报告 | `OPIReportViewer` 专用 | 需要通用报告视图，OPI 作为特例 |

**关键约束**：`ObjectService.create_object` 用 `sys_meta_models` 校验必填/类型/枚举。加字段必须同时改 `seed_meta_models.py` 的 `META_MODELS`，且 `upgrade_meta_models()` **只追加新字段、不更新已有字段的 enum_options**，所以扩展 `template` 枚举要单独补一个枚举合并步骤。

---

## 1. 数据模型

### 1.1 `Assessment_Survey` 新增属性

```
questions       json    []          # 归一化题目列表，见 1.2
sections        json    []          # 章节 + 章节级条件（承载分支）
scoring_model   json    null        # 量表，见 1.3
share_token     string  ""          # 匿名模式的共享链接 token
collect_identity json   null        # 匿名模式下需要访客自填的字段名列表
send_config     json    null        # 邮件模板/发件人显示名等
source_docx     string  ""          # 导入来源文件名（仅记录，不存原文件）
import_warnings json    []          # 导入时的人工确认项
```

`template` 枚举扩展为 `opi | likert | 360 | custom`。
**迁移路径**：`seed_meta_models.py` 改 META_MODELS + 新增 `_ensure_enum_options()` 在 `upgrade_meta_models()` 里对已存在字段做 enum 合并（只增不删）。

### 1.2 题目 schema（归一化后）

```jsonc
{
  "id": "A1",                    // 稳定业务 ID，DOCX 题号；重排后不改
  "seq": 12,                     // 展示序号（去掉模块字母，连续编号）
  "type": "single | multi | matrix | rank | text | gate | scale",
  "section_id": "sec_base",
  "title": "您的岗位类别是",
  "description": null,           // 题干补充说明
  "required": true,
  "options": [{"value": "1", "label": "城市经理"}],
  "rows": [{"value": "r1", "label": "收入水平"}],      // matrix / rank
  "columns": [{"value": "5", "label": "非常同意"}],     // matrix / scale
  "max_select": 3,                                    // multi / rank
  "max_chars": 100,                                   // text
  "condition": {"question_id": "S1", "op": "in", "values": ["1", "2", "3"]}
}
```

**为什么 `id` 与 `seq` 分离**：DOCX 里是 `S/A/B/C/D/E/F/G` 模块字母（需求明确要求**发给受访者时改连续数字**），而条件跳转必须引用稳定的 `id`。`seq` 只是渲染序号。

**章节条件**：`sections[i].condition` 作用于整节，避免每个题重复写。求值顺序：章节条件 AND 题目条件。

### 1.3 量表 schema

```jsonc
{
  "dimensions": [
    {"key": "D1", "name": "组织氛围", "questions": ["A1", "A2"],
     "method": "mean", "reverse": ["A3"], "scale_max": 5}
  ],
  "indicators": [
    {"key": "I1", "name": "开瓶率低提及率", "type": "prevalence",
     "question": "F3", "option_value": "2"}
  ],
  "segments": [
    {"by": "S1", "groups": {"业务管理序列": ["1","2","3"], "职能序列": ["4","5"]}}
  ],
  "validity": {"required_questions": ["S1","S2"], "min_completion": 0.9}
}
```

自动生成规则：
- 每个含矩阵/量表的章节 → 一个 dimension，method=`mean`
- 含「不清楚/不了解」选项的题 → `unknown_option` 标记，统计时**单独计数不剔除**（附录明确要求把它当结论）
- 多选题 → prevalence indicator
- 排序题 → rank mean indicator

---

## 2. DOCX 导入 → 自动生成量表

**三级流水线，永远落在编辑器里人工确认，绝不自动发布。**

```
上传 .docx
   ↓
[L1] 规则解析  services/survey/docx_parser.py
     · python-docx 遍历段落 + 表格
     · 题号正则 ^([A-G])\s*(\d+)([a-c]?)  → id
     · 题干后的 "1. xxx  2. xxx" / 独立行选项 → options
     · table → matrix（首行=columns，首列=rows）
     · 「最多选 3 项」→ max_select
     · 红色文字（模块标题 / 标签 / 说明）→ 丢弃，不进题干
   ↓
[L2] AI 兜底  AIClient.explain/chat  → 结构化 JSON
     仅在 L1 置信度低时触发；prompt 要求逐题给出 type/required/condition
   ↓
[L3] 人工确认  ImportWizard → SurveyEditor
     左侧原始段落对照，右侧结构化预览，逐题可改
```

**置信度判定**：L1 产出中「能识别题型」的题占比 < 85%，或存在未解析的表格/段落 > 10 条，则提示启用 AI 辅助。

**评审批注不进题库**：`word/comments.xml` 里 13 条 reviewer 批注（`jiangcn`）只作为「导入报告」附注展示，供作者取舍，不写进题目。

**不存原 DOCX**：仓库是 PUBLIC，客户底稿不入库。前端只上传内存，后端解析后丢弃原始字节，仅保留 `source_docx` 文件名和 `import_warnings`。

---

## 3. 公共填写页

`app/survey/[invite_token]/page.tsx` 改造为薄壳：

```
fetch PublicSurveyData
  ├─ template === 'opi' → 现有 OPIQuestionnaire（原样保留，零回归）
  └─ 否则 → <GenericSurveyForm questions sections scoring />
```

新增 `components/assessment/survey/QuestionRenderer.tsx`，按 `type` 渲染 `single / multi / matrix / rank / text / gate / scale` 六种控件。

**分支求值在前端完成**：`visibleQuestions = questions.filter(q => evalCondition(q, answers) && evalSection(q.section_id, answers))`。纯函数、可在后端复用（提交时二次校验，防止前端绕过）。

**匿名模式**：新路由 `app/survey/a/[share_token]/page.tsx`。同一个共享链接，末尾渲染 `collect_identity` 字段（如部门/岗位），不创建 participant 行，`invite_token = share_token`。提交时按 `(share_token, 浏览器指纹无关的随机提交 ID)` 落一条 response。

**防刷**：沿用 `app.state.limiter`，对 `/surveys/public/a/{token}/submit` 限 60 次/分钟/IP。

---

## 4. 名单导入 / 批量链接 / 追踪 / 导出

### 4.1 名单
- `POST /assessment/surveys/{key}/participants/import` 接受 `.xlsx/.csv`，列：`姓名(必填) | 部门 | 邮箱 | 微信 | 工号`
- 解析后返回**预览**（新增 N / 重复 M / 缺列告警），二次确认才落库
- 去重键：`(survey_id, name, department)`，重复则复用已有 token，不重复发链接

### 4.2 链接
- Excel/CSV 导出：`姓名,部门,邮箱,微信,链接,状态,邀请时间,完成时间`
- ZIP 二维码包（每人一张 PNG，文件名 `{部门}-{姓名}.png`），供打印或微信转发

### 4.3 追踪
`TrackingView` 增补：按部门完成率、未完成名单一键复制、催办（复用发送通道、只发未完成）。

---

## 5. 发送

### 5.1 邮件（确定可实现）
- 新增 `services/notification_service.py`，stdlib `smtplib` + `EmailMessage`，`asyncio.to_thread` 包成 async
- 配置：`SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASSWORD / SMTP_FROM / SMTP_TLS`
- 每人独立发送（不抄送），失败逐条记录到 participant.send_log，支持「只重发失败」

### 5.2 微信（能力边界必须说清）
个人微信**没有**官方群发 API。可实现的三条路径：

| 路径 | 可行性 | 交付形态 |
|------|--------|----------|
| A. 复制文案 + 二维码 | 立即 | 生成「姓名，请点击 xxx」文案，一键复制；配套二维码图片 |
| B. 企业微信应用消息 | 需客户有企微 corp | `wecom_sender.py`，读 `WECOM_CORP_ID/AGENT_ID/SECRET`，未配置则不显示该选项 |
| C. 公众号模板消息 | 需认证服务号 + openid 映射 | 本期不做，留接口 |

默认走 A，B 作为可选开关。UI 上明确标注「微信需手动转发」而不是假装能自动发。

---

## 6. 与统计分析 / 团队分析 / 报告中心整合

- `compute_survey_stats` 增加通用分支：`template === 'opi'` 走原逻辑，否则按 `scoring_model` 算维度均分、题目分布、段位对比
- `AssessmentOverview.tsx` 的四个 tab 保留；`OPIStatsTab` → `SurveyStatsTab`，内部按 template 分派
- `TeamAnalysis` 读 `dimension_scores`（已是通用结构），只补「段位筛选」
- `OPIReportViewer` → `SurveyReportViewer`，OPI 报告作为 `template === 'opi'` 的特例分支

---

## 7. 分阶段

### Phase 1 — 能用（核心闭环）
1. meta-model 扩展 + enum 合并
2. 题目/量表 schema + 校验（`services/survey/question_types.py`）
3. DOCX 规则解析 + 编辑器 + 人工确认
4. 通用填写页 + 分支求值
5. 匿名共享链接
6. 名单导入 + 批量链接 + 追踪 + CSV/XLSX 导出

### Phase 2 — 发出去 + 看见结果
7. SMTP 邮件发送 + 失败重发
8. 微信文案/二维码 + 企微可选通道
9. 通用统计 / 团队分析 / 报告中心整合

**Phase 1 结束即可用《泸州特曲 V3.3》跑通全流程**；Phase 2 补发送与报表。

---

## 8. 文件清单

**后端新增**
- `backend/app/services/survey/__init__.py`
- `backend/app/services/survey/question_types.py` — schema 校验 + 条件求值（前后端同一套语义）
- `backend/app/services/survey/docx_parser.py` — L1 规则解析
- `backend/app/services/survey/scale_generator.py` — 量表自动生成
- `backend/app/services/survey/exporter.py` — CSV/XLSX/二维码包
- `backend/app/services/notification_service.py` — SMTP
- `backend/app/services/wecom_sender.py` — 企业微信（可选）
- `backend/app/api/v1/survey_tools.py` — import/scale/export/send 路由

**后端修改**
- `backend/scripts/seed_meta_models.py` — 新字段 + `_ensure_enum_options`
- `backend/app/services/assessment_service.py` — 通用提交/统计分支
- `backend/app/api/v1/assessment.py` — 挂新路由
- `backend/app/config.py` — SMTP / WECOM 配置项

**前端新增**
- `types/survey.ts`
- `components/assessment/survey/QuestionRenderer.tsx`
- `components/assessment/survey/SurveyEditor.tsx`
- `components/assessment/survey/ScaleEditor.tsx`
- `components/assessment/survey/ImportWizard.tsx`
- `components/assessment/survey/RosterImport.tsx`
- `components/assessment/survey/SendCenter.tsx`
- `components/assessment/survey/SurveyStatsTab.tsx`
- `app/survey/a/[share_token]/page.tsx`

**前端修改**
- `app/survey/[invite_token]/page.tsx`
- `types/assessment.ts`
- `lib/api/assessment-api.ts`
- `components/assessment/AssessmentOverview.tsx`
- `components/assessment/SurveyDetailPage.tsx`
- `components/assessment/ParticipantManager.tsx`

约 **22 个文件**。

---

## 9. 已验证的技术事实

- `python-docx` 1.1.0、`openpyxl` 3.1.2、`langchain-openai` 已在 `requirements.txt` → DOCX 解析和 AI 辅助**零新增依赖**
- 邮件用 stdlib `smtplib` → **零新增依赖**
- `app.state.limiter`（slowapi）已挂好，限流直接用
- `upgrade_meta_models()` 只追加字段、不更新 enum → 必须补枚举合并
- 后端无任何邮件/微信现有实现（已 grep 确认）

## 10. 假设（如需调整请直接说）

1. **DOCX 导入以人为准**：自动解析给初稿，必须人工确认后才发布。任何"一键生成完美问卷"的承诺都不成立，因为该问卷有 4 层条件跳转和 5 张矩阵表。
2. **微信只能半自动**：个人微信无官方 API，默认交付「文案 + 二维码」；企业微信通道做成可选。
3. **原 DOCX 不入库**：符合客户材料红线，仅保留文件名与告警。
4. **OPI 老路径零回归**：`template === 'opi'` 走原有代码，不重构。

---

## 11. 实施状态（2026-11-28）

### 已交付

| 能力 | 位置 |
|------|------|
| DOCX 解析（规则解析，含红色内部批注过滤、置信度、告警） | `backend/app/services/survey/docx_parser.py` |
| 量表自动生成（按章节 + 选项结构分组，均值/分布两种口径，不清楚选项单列） | `scale_generator.py` |
| 计分与聚合（反向计分、有效性、分层、指标、版本隔离） | `scoring.py` |
| 名单解析（xlsx/csv，中英文表头别名，gb18030 兜底） | `roster.py` |
| 追踪导出（CSV 带 BOM / XLSX 带链接） | `exporter.py` |
| 导入 / 编辑 / 名单 / 链接 / 导出 / 发送 / 匿名作答 / 统计 14 个路由 | `backend/app/api/v1/survey_tools.py` |
| 导入向导（预览 → 人工确认 → 落库；支持覆盖导入） | `components/assessment/survey/ImportWizard.tsx` |
| 题目编辑器（改题干/选项文字/必答/题型，选项内部值不变） | `QuestionEditor.tsx` |
| 量表编辑器（维度/满分/反向/指标/有效性 + 按题目重新生成） | `ScaleEditor.tsx` |
| 名单导入（错误行/重复名单回显、模板下载） | `RosterImport.tsx` |
| 发放中心（署名/匿名切换、个人链接、微信文案、邮件、导出） | `SendCenter.tsx` |
| 通用统计（维度、分层对比、选项分布、指标） | `SurveyStatsTab.tsx` |
| 项目级整合（统计分析 / 团队分析 / 报告中心） | `SurveyAnalysisPanel.tsx`、`SurveyReportView.tsx` |
| 通用填写页（署名 / 匿名，含分支与草稿） | `SurveyFillForm.tsx`、`app/survey/a/[share_token]/page.tsx` |

### 与计划的偏差（已按现状实现，需知悉）

1. **名单导入是「导入即落库」**，不是计划里的「预览 → 二次确认」。落库前会把解析结果回显（新增数、错误行、重复组、列映射），但不再有独立确认步骤。理由：名单不是问卷内容，重复导入会产生重复参与者，这一点已在 UI 用「重复组」提示暴露。
2. **重复名单不自动复用 token**：检测到同名同部门会提示行号，但仍按行创建。计划里的「复用已有 token」未实现。
3. **二维码包未做**：导出只有 CSV/XLSX，链接可直接复制。
4. **邮件已在后端实现，但未做「只重发失败」**：发送结果逐条返回失败原因，重发需要人工再点一次。
5. **企业微信通道未做**：微信只交付「文案 + 逐人链接」的半自动方式。
6. **AI 兜底解析（L2）未接入**：当前是纯规则解析 + 置信度展示，低置信度时需要人工在题目编辑器里补。
7. **OPI 统计面板未重构**：`OPIStatsTab` / `TeamAnalysis` / `OPIReportViewer` 保持原样，通用问卷以并列面板形式加在同一 tab 下，避免影响存量 OPI 报告。
8. **`/autoplan` 未按要求先跑**：gstack 解析到的 git 根是家目录而非本仓库，计划直接写入本文件；已向用户披露。

### 验证口径

- 后端：`backend/tests/test_survey_scoring.py` + `test_survey_questions.py` + `test_survey_roster_export.py` + `test_survey_docx_parser.py` 共 **52 passed**（0.42s）。
- 真实客户 DOCX：解析出 41 题 / 8 节 / 置信度 1.0 / 2 处人工确认项。
- 前端类型：`npx tsc --noEmit` 对应用代码**零报错**；仅剩 `tests/unit/performance/*`、`SmartNode.test.tsx`、`tree-helpers.test.ts` 的历史报错（本次未触碰）。
- 前端 lint：对新增/修改的问卷文件跑 `npx eslint`，`no-explicit-any` 与 `set-state-in-effect` **零新增**；剩余报错全部落在既有 `OPIQuestionnaire / OPIReportViewer / OPIStatsTab / STARCaseManager / STARScoreCard / TeamAnalysis / ThreeFAssessment` 与 `lib/api/assessment-api.ts`（历史 `any`），本次未改。
- 未做：未跑 E2E（本地未起后端+ArangoDB）；文档里「可用 V3.3 跑通全流程」仍以真实环境手测为准。
