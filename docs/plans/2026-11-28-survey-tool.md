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
4. **邮件不作为主通道**：后端有 SMTP 实现，但客户端明确反馈 resend+gmail 投递不稳定、链接容易被拦。发放中心把「导出链接清单（txt）」作为主按钮，邮件面板标注「可选，不稳定」，未做「只重发失败」。
   链接清单每人一块（姓名/部门 + 链接），可直接整段贴进微信，或只选中某人的两块逐人发送；匿名问卷导出的是那一条共享链接。
5. **企业微信通道未做**：微信只交付「文案 + 逐人链接」的半自动方式。
6. **AI 兜底解析（L2）未接入**：当前是纯规则解析 + 置信度展示，低置信度时需要人工在题目编辑器里补。
7. **OPI 统计面板未重构**：`OPIStatsTab` / `TeamAnalysis` / `OPIReportViewer` 保持原样，通用问卷以并列面板形式加在同一 tab 下，避免影响存量 OPI 报告。
8. **`/autoplan` 未按要求先跑**：gstack 解析到的 git 根是家目录而非本仓库，计划直接写入本文件；已向用户披露。

### /review 加固（第二轮，2026-11-28）

8 个 specialist + Red Team 共提出 63 项发现（15 critical / 48 informational），按 Fix-First 修复：

**正确性**
- `_iter_objects()` 统一分页：原 `list_participants / list_responses / get_participant_by_token / _find_response / list_surveys / find_survey_by_share_token / list_opi_profiles / list_star_assessments` 都用固定 `limit=200/500`，第 501 人的邀请链接直接 404、统计漏算、重复建作答。
- `create_or_update_response()` 增加 submitted 终态保护：晚到的 autosave 不再把已提交作答降级为 in_progress 并清空已评分答案。
- `submit_opi` 读取不存在的 `normalized_scores` 导致 KeyError 500 → 与 `/opi/analyze` 共用 `_persist_opi_profile()`。
- STAR `star_review / star_score` 给 `update_object` 传 dict（应为 `ObjectUpdate`）→ AttributeError 500。
- 生产启动只跑 `upgrade_meta_models()`，模型不存在时全部跳过 → demo/production 都先 `seed_all_meta_models()` 再 upgrade。
- `OPI_Profile` 元模型补 `positive_scores / negative_scores / consistency / converted_scores`：未声明字段被白名单静默丢弃，导致 `/opi/report` 缺 converted_scores、团队统计为空。
- 反向计分只按矩阵分支生效且键是选项值 → 前后端统一改为**题目 id**，非矩阵题同样执行 `scale_max + 1 - value`。
- 矩阵题完成度：后端 `completion()` 与前端 `isAnswered` 统一为「所有行都有值」。
- 公共填写草稿问卷可作答 → named public get/save/submit 统一走 `_load_public_survey()` 状态守卫（closed → 410，非 published → 403）。
- `ImportWizard` 空 custom 问卷已有 key 时不再重复建第二份问卷。
- OPI 填写页完成数按 most/least 都选齐计算，未完成时给出提示而非静默 return。
- `SurveyDetailPage` 加载失败显示错误 + 重试，不再永久 spinner。
- `send_survey_emails()` 每封发送后重读 participant 再追加 `send_log`，不再用循环开头的旧 props 快照整字典回写覆盖并发更新。

**安全**
- `AUTH_ENABLED=true` 时受访者被 401 → 新增精确前缀白名单 `/api/v1/assessment/surveys/public/`，后台名单/发送/导出仍在鉴权内。
- CSV/XLSX 公式注入：`= + - @ TAB CR` 开头的字符串统一加 `'` 中和；XLSX 链接列只认 http(s)。
- DOCX/XLSX 是 ZIP，压缩体积限制挡不住解压炸弹 → 新增 `survey/uploads.py`，解析前按 central directory 检查解压体积（64MB）与条目数（5000）。
- 名单读取改为流式 + 原始行数上限 10000，不再先把整个 sheet 物化；`.xls` 明确拒绝并提示另存为 xlsx。
- 邮件头注入：`to_addr / subject / sender_name` 去除 CR/LF。
- 匿名提交只保留问卷在 `collect_identity` 中声明的身份字段。
- `api_get_response` / `api_delete_participant` 校验路径 survey key 与对象的 `survey_id` 一致，堵住跨问卷读取/删除。

### 导入阻塞修复（F9 题组抬头，2026-11-28）

**现象**：导入《泸州特曲 V3.3》后点「保存并进入问卷」，报 `[F9] 缺少选项`，问卷被回滚删除，进不了编辑器。

**根因**：F9 是题组抬头（`F9　片/战区负责人轮换与归属`，下辖 F9a/F9b/F9c）。解析器已按前缀规则把它标成 `is_group_heading: true`，但下游没有一处读这个标记：

- `check_questionnaire` 只看 `options`，把抬头当成缺选项的单选题；
- 导入路由把它当硬门禁 400 返回，前端 `ImportWizard` 删除刚建的问卷 —— 用户连修的机会都没有；
- 即便放行，抬头 `required` 默认 true，会让 `validate_answers` 判「必答未填」、`completion` 分母多一，填答人永远交不上来、进度到不了 100%；
- 填写页会把它渲染成一个没有选项的单选控件。

**修法**（三处协同，不再各说各话）：

1. 解析器：抬头强制 `required = False`。
2. `question_types.py` 新增 `is_group_heading()`；`_validate_one` 跳过、`completion` 排除分母；`conditions.ts` 同步（前后端口径必须一致，否则一边藏题一边要求作答）。
3. `check_questionnaire` 跳过抬头的题型/选项检查；**导入不再 400**，结构问题写进 `import_warnings` 交给编辑器，硬门禁移到 `publish_survey`（自定义问卷发布前跑同一套体检）和 `PATCH /questions`。
4. 填写页把抬头渲染成分段标题；题目编辑器显示「题组标题」徽标并隐藏题型/必答/选项控件。

**验证**：真实 V3.3 解析出 41 条（40 题 + 1 个题组抬头），F9 标记为抬头、`required=false`，`check_questionnaire` 返回空；除抬头外全部作答时完成度 36/36、`validate_answers` 无错误。

**对抗式审查追补**（同一轮修复，避免"抬头"语义只做一半）：

- **前缀规则收紧**：原判据 `o.id.startswith(q.id)` 会把 `A1` 与 `A10` 判成父子，把一道真题目静默改成抬头（无告警、导入发布全过）。改为只认"抬头 + 单个小写字母"（`^F9[a-z]$`）。
- **发布门禁不再看 `template`**：`template` 是可 PATCH 改写的普通字段，拿它当开关等于门禁可选。改为"只要带 questions 就体检"。
- **补上两条绕过路径**：`PATCH /assessment/surveys/{key}` 直接写 questions 现在也过 `check_questionnaire`；已发布问卷重新导入必须结构完整（草稿仍只告警）。
- **口径对齐**：`scale_generator` 的矩阵维度循环跳过抬头（否则出 n=0 幽灵维度）；导出 `total_questions`、公共填答 `total_questions`、解析 `stats.questions` 一律排除抬头；填写页题号不再被抬头占位。
- **可见性**：`import_warnings` 从"只显示条数"改为在问卷详情页列出前 8 条 —— 结构问题降级为告警后，这里是唯一核对入口。
- **删除提示**：编辑器删题（含抬头）明确提示会让已收作答变成"旧版本"被排除统计。


### 删除口径与题号显示（2026-11-28 第二轮）

**一、已发布问卷零作答可删**

原 `delete_survey` 只看 `status == draft`。后果是误点发布之后再也删不掉：`status` 不在 `SURVEY_UPDATABLE_FIELDS` 里，PATCH 改不回去，列表里只能留一条死问卷（验证时清理测试问卷就卡在这里）。

改成以「有没有收到作答」为判据：

- 零作答一律可删，含已发布、已关闭；
- 有作答一律不删，报错文案指向「关闭问卷」，数据保留；
- 删问卷时一并删掉它的参与者：零作答的名单只是待发出的链接，问卷没了这些 token 永远指向 404，留着只是库里的死行。按 `survey_id` 精确过滤，不碰别的问卷。

前端 `SurveyList` 的删除按钮不再只对草稿显示；有作答时后端拒绝，前端弹后端返回的原因。

**二、题号显示方式（`numbering`）**

Word 底稿里的 `A1`/`A2`/`F9a` 是作者分类用的。原实现在填写页**同时**显示 id 徽标和连续序号，等于两种编号都露给受访者。改为问卷级显式设置：

- `sequential`（默认）：填写页只显示连续编号 `1. 2. 3.`，不露内部 id；
- `original`：填写页只显示原题号 `A1`/`F9a`，不再叠加序号。

三个关键点：

1. **只影响显示，不动数据。** 题目 `id` 是分支条件、量表维度、作答记录的索引键，删掉它等于把已收作答变成孤儿。落成 `Assessment_Survey.numbering` 字段（元模型 enum，默认 `sequential`）。
2. **导入时询问。** 导入向导预览页给「连续编号 / 保留原题号」二选一，随 payload 写入；重新导入时沿用当前值（`initialNumbering`），避免用户没动它也把口径改回默认。
3. **之后能改。** 题目编辑器顶部有同一个开关，走 `PATCH /surveys/{key}`；写失败会回滚界面状态并报错，不能显示成已生效。

校验放在写入端（`update_survey` 和 `apply_docx_import` 各挡一次）：枚举值非法时报一句人话，而不是让填写页拿到不认识的值后静默按连续编号渲染。

**三、审查后的修正**

| 编号 | 问题 | 修法 |
|------|------|------|
| P1 | 删掉 `status != draft` 守卫后，`DELETE /surveys/{response_key}` 能硬删一份作答（作答没有 `list_responses` 命中，守卫不会触发） | `delete_survey` 先校验 `model_key == "Assessment_Survey"`，非问卷直接 400 |
| P2 | 署名链接页 `app/survey/[invite_token]/page.tsx` 逐字段白名单映射丢了 `numbering`，永远连续编号 | 改成 `...data.survey` 整体展开 + 类型补字段；白名单漏字段会静默失效，这种写法不会再犯 |
| P2 | 连续编号在每个 section 重置，出现重复题号 | 编号提到表单级 `useMemo`，基于整份 `active` 列表算，抬头与被隐藏题不占号 |
| P2 | `QuestionEditor` 的 `numbering` 存在组件本地 state，切子页签重挂载后读回旧值 | 加 `onNumberingSaved`，写库成功后让父级 `refresh()` |
| P3 | 题号开关连点两次会发出两个绝对赋值的 PATCH，后到的胜出，界面与库可能不一致 | `numberingSaving` 守卫 + 按钮 `disabled` |
| P3 | `apiFetch` 丢弃后端 `detail`，删除有作答的问卷只弹 "API error: 400 Bad Request" | 抽出 `lib/api/http-error.ts` 的 `readApiError`，`assessment-api` 与 `survey-tools-api` 共用 |

**已知限制（不假装原子）**：`delete_survey` 是 check-then-delete，与并发提交之间存在窗口——校验完「零作答」之后、真正删除之前，如果有人在填答页提交，会删掉问卷而作答变孤儿。这个代码库整体没有事务，为这一处引入事务并不现实。判据本身（收到作答即拒删）是对的，窗口极窄，记录在案而不修复。

**验证**：后端问卷相关 `pytest -k survey` **103 passed**（删除类 +10：草稿/已发布/已关闭零作答可删、已提交与进行中作答拒删、非问卷 key 拒删、删问卷只删本问卷名单；`numbering` +3：`update_survey` 与 `apply_docx_import` 各挡非法值、导入持久化且题目 id 不变）；`tsc` 源码 0 报错（14 条全在 `tests/unit/` 历史文件）；`eslint` 对改动组件 0 error（`lib/api/assessment-api.ts` 的 6 条 `any` 是既有问题，不在本次改动行）。

### 线上验收（生产环境，2026-11-28）

部署 `b4d2d21` 后在 `https://org-diagnosis.3strategy.cc` 用探针问卷实测（项目 `probe-verify`，验收后全部删除，未留残留）：

| 用例 | 结果 |
|------|------|
| 导入 `numbering=original` → 详情返回 `original`，题目 id 仍为 `A1/A2` | 通过 |
| PATCH 切 `sequential` → 详情与公共作答页同时返回 `sequential`，id 不变 | 通过 |
| PATCH 非法枚举 `bogus` | 400「题号显示方式只能是 sequential 或 original，收到 'bogus'」 |
| 匿名共享链接 `/public/a/{share_token}` 带出 `numbering` | 通过（修复前该字段会被白名单丢弃） |
| 署名邀请链接 `/public/{invite_token}` 随 PATCH 在 `original ↔ sequential` 间切换 | 通过（P2 白名单漏字段的线上回归） |
| 已发布 + 零作答 + 2 名参与者：DELETE | 200 `{"deleted":true}`；问卷变 404，名单归零，项目下无残留 |
| 有作答拒删 | **未做线上测试**：会在生产留下不可删的测试作答。由 `test_survey_hardening.py` 的「已提交与进行中作答拒删」覆盖 |

探针记录：`25337`（匿名链接口径）、`26858`（署名链接口径），均已删除，`probe-verify` 项目 total=0。

### 验证口径

- 后端：5 个测试文件共 **103 passed**——原 52 + `test_survey_hardening.py` 51 条（分页跨 500、submitted 防降级、发布/关闭状态机、CSV/XLSX 公式中和、纯文本链接清单、单选反向计分、矩阵完成度、ZIP 解压与条目上限、原始行数上限、`.xls` 拒绝、公共路径鉴权白名单、题组抬头不计入必答与完成度、真正缺选项的题仍被发布门禁拦下、`A1`/`A10` 不被前缀规则误判、`template` 改不动门禁、畸形 sections 不 500、删除判据、`numbering` 校验）。全部 DB-free，用 FakeSvc 替身。
- 真实客户 DOCX：解析出 41 条（40 题 + 1 个抬头）/ 8 节 / 置信度 1.0 / 2 处人工确认项。
- 前端类型：`npx tsc --noEmit` 共 14 条报错，**全部落在 `tests/unit/` 历史测试文件**（本次未改动，`git diff -- tests/unit` 为空）；问卷/测评相关源码 **0 报错**。
- 前端 lint：对本轮 6 个改动文件跑 `npx eslint`，**0 error / 0 warning**（`refresh` 包 `useCallback([surveyId])` 修掉 exhaustive-deps）。
- 未做：**未跑 E2E**（本地未起后端+ArangoDB）；「可用 V3.3 跑通全流程」仍以真实环境手测为准。
- 遗留风险：`AUTH_ENABLED` 默认 false，后台 API 无项目级 ownership 校验；`_base_url()` 可能退回 `request.base_url`，部署须设 `FRONTEND_URL`；`backend/data/assessment/opi_questions.json` 与 `opi_report_mappings.json` 被 gitignore 未入库，缺失时代码会抛带部署指引的 RuntimeError，**部署必须单独 ship 这两个文件**；分页是正确性修复不是性能重构（过滤仍在 Python 侧）；response 查找/创建无数据库唯一约束，极端并发下仍可能重复。


### 手机端填写与 OPI / 问卷隔离（2026-11-28 第三轮）

**触发**：手机端完成匿名作答后，参与者列表看不到、结果表没有提交时间，点「查看」进了 OPI 报告；同时提出链接隐藏域名、一屏一题、大字号等手机端要求。

**根因与修法**

| 问题 | 根因 | 修法 |
|------|------|------|
| 匿名作答没有提交时间 | `create_or_update_response` 只在「更新已有作答」分支写 `submitted_at`；匿名首次提交走「创建即 submitted」分支 | 创建分支同样写入；历史数据由前端回退到 `started_at` 并标注 |
| 有 1 份作答却显示完成 0 | 统计只数 `Assessment_Participant`，匿名不建名单 | `compute_survey_stats` 增补 `submitted_responses` / `anonymous_submitted`；匿名问卷头部改看这两项 |
| 点作答进 OPI | `AssessmentOverview` 无条件渲染 OPI 统计/团队/报告，且点击固定调 `OPIReportViewer` | 只在项目存在 `template='opi'` 问卷时渲染 OPI 面板；自定义问卷走新的 `ResponseDetailView`；按**作答自身** `template` 分流 |
| 匿名问卷「完成追踪」恒 0% | `completion_rate` 基于参与者 | 匿名问卷直接隐藏「完成追踪」tab |
| 手机端一屏多题、需要滚动 | 长列表式表单 | `SurveyFillForm` 重写为分步：一屏一题、题干 18px、选项 16px、点击区 ≥44px；矩阵题列标题改图例 + 编号按钮，不再横向滚动；≥7 个选项自动收紧行高 |
| 时区偏 8 小时 | 后端 `utcnow().isoformat()` 无时区，前端按本地解析 | 新增 `lib/utils/datetime.ts`，无时区串按 UTC 解析；结果表、详情、追踪、问卷列表统一使用 |
| 链接暴露内部域名 | 链接根地址固定取 `FRONTEND_URL` | 新增 `PUBLIC_SURVEY_BASE_URL`（优先于 `FRONTEND_URL`），可指向中性短域名；同时校验 scheme/主机名/端口，可选 `PUBLIC_SURVEY_ALLOWED_HOSTS` 白名单 |

**数据正确性与隐私加固（审查后补）**

- 条件隐藏题的答案在 `grade_submission` 里按 `visible_ids` 裁掉后再校验/计分/落库。可见性改为**迭代到稳定**（前后端同一套算法）：Q3 依赖 Q2、Q2 被 Q1 隐藏时，Q3 也会一并隐藏，避免「计分了却在详情页看不见」；先答分支题再改门控题也不能再用隐藏答案影响维度分。
- 匿名身份字段只保留问卷声明项，强制为 ≤200 字符的字符串，并校验枚举选项；对象/数组/超长值不再进入 `participant_name`、导出或报表。
- 匿名共享链接强制要求 `anonymous=true`：署名问卷不能生成/使用共享链接，避免匿名作答污染署名问卷的完成度与分层。
- 匿名草稿改用 `sessionStorage`：共用设备换人/换标签页后不会看到前一个人的答案与身份。

**本轮验证**：后端 `pytest -k survey` **110 passed**（新增：创建即提交写入 `submitted_at`、匿名/人头两套统计口径、隐藏答案裁剪与链式条件、链接根地址非法值拒绝、匿名身份净化、元模型声明 `submitted_at`）；前端 `tsc` 源码 0 报错、改动文件 eslint 0 error。

**线上手机实测（iPhone 13，390×664）**：

- 首题与 5 行 × 6 列矩阵题均 `scrollHeight === innerHeight`，无横向滚动；矩阵题从 941px 压到 664px。
- 匿名作答在「作答结果」显示 `匿名 / 2026-11-28 18:21:20 / 已提交`，点「查看作答」进入题目级详情，不再进入 OPI 报告。
- 只有自定义问卷的项目：统计/团队/报告 tab 只渲染问卷面板，无 OPI 内容；匿名问卷不再显示「完成追踪」tab。

**既有风险（本轮未修，需单独立项）**

1. **后台问卷接口无鉴权**：`AUTH_ENABLED` 默认 false，且前端 `apiFetch` 不带 JWT；任何人可直接枚举 `GET /assessment/surveys/{key}/responses` 读取姓名、身份与答案，`PATCH/DELETE` 同样开放。开启鉴权前不应把管理端暴露到公网。
2. **统计与列表全表扫描**：`compute_survey_stats` / `list_responses` 按 `model_key` 分页扫全表后在 Python 过滤；`_OBJECTS_MAX=100_000` 会静默截断，超大库下统计偏小，甚至让「有作答不许删」守卫失效。需要给 `sys_objects(survey_id)` 建索引并下推过滤。
3. **并发/重复提交无唯一约束**：`(survey_id, participant_key)` 没有唯一索引，双标签页或超时重试会产生重复作答；名单重复导入也会重复建人。
4. **截止日期只在页面展示**：服务端不拒绝过期提交，需在公共 GET/提交处比较 `deadline`。
5. **匿名可重复提交**：每次生成新的 `anon_*` key，限流只限次数不去重。

### 对外短域名上线（2026-11-28）

**目标**：发给受访者的链接不出现内部系统域名 `org-diagnosis.3strategy.cc`。浏览器地址栏无法隐藏域名，所以换一个中性短域名承载。

| 项 | 值 |
|----|----|
| 对外域名 | `https://s.3strategy.cc` |
| DNS | Cloudflare `A s -> 103.59.103.85`（Proxied） |
| 证书 | Let's Encrypt，`/etc/letsencrypt/live/s.3strategy.cc`，有效期至 2027-02-26 |
| nginx | `/opt/docker/nginx/conf.d/s.3strategy.cc.conf`，`/api/` 转 `org-diagnosis-api:8000`，其余转 `org-diagnosis-web:3000` |
| 续期 | `/etc/letsencrypt/renewal-hooks/deploy/s.3strategy.cc.sh` 续期后拷贝证书并 reload nginx |
| 后端配置 | `PUBLIC_SURVEY_BASE_URL=https://s.3strategy.cc`；`PUBLIC_SURVEY_ALLOWED_HOSTS=s.3strategy.cc,org-diagnosis.3strategy.cc,5d.3strategy.cc` |
| CORS | `CORS_ORIGINS` 已加入 `https://s.3strategy.cc` |

**验证**：`POST /surveys/14023/share` 返回 `https://s.3strategy.cc/survey/a/...`；手机视口（390×664）打开短域名，首题一屏、无控制台错误（跨域 API 正常）。旧域名链接继续可用，不影响已发出的链接。

**注意**：`PUBLIC_SURVEY_BASE_URL` 由 API 进程启动时读取，改完 `.env` 必须重启 `org-diagnosis-api` 容器；只 `docker compose up -d` 不会重建未变更的容器。

### 逐行答题、全称选项与设备码（2026-11-28 第四轮）

**需求**：矩阵题不能整块出现，必须一行一屏；选项写全称不用数字；必答/多选不合格不能进入下一题；多选题至少 2 项；扫码后记录终端识别码，支持断点续答，提交后不可再次作答。

**实现**

- 矩阵题按 `rows` 拆成独立步骤：每屏 = 题干 + 行标签 + 该行的全部列选项（全称）。作答结构仍是 `{行: 列}`，后端校验不变。
- 题号按屏幕连续编号（含矩阵每一行）；原题号模式显示 `A1` 等 id。
- 每步校验：必答未答、多选题不足 `min_select`（默认 2，可显式设 1）时「下一题」不放行并提示原因；提交时跳到第一个未完成步骤。
- 匿名问卷在浏览器生成随机 `device_id`（`localStorage`），`participant_key = anon_<device_id>`：
  - 草稿键包含设备码，同一手机刷新/关闭后可断点续答；
  - `GET /public/a/{token}?device_id=` 返回 `already_submitted`，已提交直接显示完成页；
  - 提交时服务端按 `(survey, anon_device)` 查已有 submitted 记录，重复提交返回 409。
- 署名问卷：个人链接对应的 participant 若已完成，页面直接显示完成页；`/save` 与 `/submit` 均返回 409，不能覆盖已提交作答。
- 设备码是浏览器随机 UUID，不采集硬件指纹；清除浏览器数据会被视为新设备（已知限制）。

**验证**：后端 `pytest -k survey` **113 passed**（新增多选题至少 2 项、设备码查重）；前端 `tsc` 与改动文件 eslint 通过。线上手机视口验收见下一节。

**审查后修正（同一轮）**

- 最后一题有身份步骤时必须先进入「补充信息」，不能直接提交（原实现会跳过可选身份字段）。
- 匿名提交强制携带 `device_id`；缺失返回 400，避免省略参数绕过「提交后不可再答」。设备码仍是浏览器随机值，清除浏览器数据会视为新设备。
- 提交去重增加进程内互斥锁，消除单进程内 check-then-create 的并发重复；多 worker 部署仍建议加数据库唯一索引。
- 「最多选 1 项」的多选题自动把 `min_select` 放宽为 1，避免出现永远无法提交的题。
- 二维码改为前端 `qrcode.react` 生成，不新增后端依赖；扫码后仍由页面生成设备码。

### 问卷复刻与并发加固（2026-11-28 第五轮）

**复刻问卷**：`POST /assessment/surveys/{key}/clone` + 列表页「复刻」按钮。

- 复制题目、章节、量表、身份字段、发放设置、题号口径；
- 不复制参与者、作答、`share_token`；状态强制 `draft`，截止日期清空；
- 新标题默认「原标题（副本）」，可传 `title` 覆盖。

**并发加固**（目标：几百人同时扫码作答不瘫）：

| 问题 | 原实现 | 修改 |
|------|--------|------|
| 提交锁 | 全局 `threading.Lock`，所有提交串行 | 按 `(survey_id, participant_key)` 分片锁，不同人可并行 |
| 查重/打开链接 | 每次全表扫描 `sys_objects` | 新增 `find_by_properties` / `list_by_properties` AQL 查询 + 持久化索引（survey_id、participant_key、invite_token、share_token） |
| API 进程 | 单 uvicorn worker | `--workers 2`（服务器 2 核） |
| 磁盘 | 根分区 32G，构建时打满 | LVM 在线扩到 38G（新增 5.7G） |

**已知边界**：进程内锁只在单进程内有效；多 worker 下同一设备毫秒级并发仍建议加数据库唯一索引。索引在启动时 `init_kernel_db()` 幂等创建。

### 放量前修复（2026-11-29）

- **匿名提交限流改为按设备分桶**：优先取 `X-Device-Id`（前端已带），缺失时退回 `IP + share_token`；额度由 `SURVEY_SUBMIT_LIMIT` 控制（默认 60/minute）。修复前 API 在 nginx 后拿到的 remote address 是网关容器 IP，等于全场共用一个 60/min 的桶。
- uvicorn 增加 `--proxy-headers --forwarded-allow-ips=*`，让兜底 IP 取真实访客。
- **署名问卷身份字段不再丢失**：前端把 `identity` 传给 `submitNamedSurvey`，后端用 `ops.clean_identity` 净化、校验必填并写入 `response.identity`。
- 新增 `supabase/migrations/20261129_lock_down_rls.sql`：收回 projects 及子表的 `USING(true)`，恢复属主策略。
- 已从 `backend/.env.hk.example`、`docs/deployment/*.md` 移除明文密钥；**git 历史仍包含旧值，必须轮换凭证**。
