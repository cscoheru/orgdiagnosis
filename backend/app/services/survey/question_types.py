"""通用问卷引擎：题型定义、分支条件求值、作答校验。

设计约束
--------
1. **只有一套语义**：前端 `components/assessment/survey/conditions.ts` 是本模块
   的镜像实现，用于实时显隐（避免每答一题就往返一次服务端）。服务端在提交时
   用本模块重新求值，作为唯一可信来源 —— 前端绕过不影响数据正确性。
2. **题目 id 稳定，展示序号连续**：DOCX 用 S1/A1/F9a 这类业务题号做 id，
   条件跳转只引用 id；`seq` 只是渲染序号，发布时可以整体重排。
3. **不认识的条件一律视为"显示"**：宁可多显示一题让人工发现，也不要因为
   条件写错把必答题藏起来导致漏采数据。
"""
from __future__ import annotations

from typing import Any

# 题型
SINGLE = "single"     # 单选
MULTI = "multi"       # 多选
MATRIX = "matrix"     # 矩阵（行 × 列）
RANK = "rank"         # 排序（取前 N）
TEXT = "text"         # 主观题
GATE = "gate"         # 是/否/不确定 之类的门控题
SCALE = "scale"       # 单维度量表（一维 Likert）

QUESTION_TYPES = {SINGLE, MULTI, MATRIX, RANK, TEXT, GATE, SCALE}

# 条件运算符
OPS = {"in", "not_in", "eq", "ne", "gt", "gte", "lt", "lte", "answered", "unanswered"}


def is_group_heading(q: dict) -> bool:
    """题组抬头（如 F9：「片/战区负责人轮换与归属」，下辖 F9a/F9b/F9c）。

    它不是题目：没有选项、不接受作答、不计入完成度、不参与必答校验，
    只在填写页渲染成一个分段标题。导入后由用户在编辑器里决定保留还是删掉。
    """
    return bool(q.get("is_group_heading"))


# --------------------------------------------------------------------------
# 取值
# --------------------------------------------------------------------------
def get_answer(answers: dict, question_id: str) -> Any:
    """取某题的原始作答值。无作答返回 None。"""
    if not answers:
        return None
    return answers.get(question_id)


def _is_empty(value: Any) -> bool:
    if value is None:
        return True
    if isinstance(value, str):
        return value.strip() == ""
    if isinstance(value, (list, dict, tuple, set)):
        return len(value) == 0
    return False


def _as_number(value: Any) -> float | None:
    """尽力把作答值转数字。转换不了返回 None，让比较走 false 分支。"""
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value.strip())
        except ValueError:
            return None
    return None


def _selected_values(value: Any) -> list[str]:
    """把作答值归一成"被选中的选项值列表"，用于 in/not_in。"""
    if _is_empty(value):
        return []
    if isinstance(value, (list, tuple, set)):
        return [str(v) for v in value]
    if isinstance(value, dict):
        # matrix：{"row": "col"} —— 条件一般不会对矩阵用 in，但别炸
        return [str(v) for v in value.values() if v is not None]
    return [str(value)]


# --------------------------------------------------------------------------
# 条件求值
# --------------------------------------------------------------------------
def eval_condition(condition: dict | None, answers: dict) -> bool:
    """判断单个条件是否满足。

    condition 形如：
        {"question_id": "S1", "op": "in", "values": ["1", "2", "3"]}
        {"question_id": "F9a", "op": "gt", "value": 0}
        {"question_id": "D0", "op": "eq", "value": "no"}
        {"question_id": "D0", "op": "answered"}

    无条件 → True（整节/整题始终显示）。
    条件缺字段或不认识的 op → True（Fail-open：宁可多显示，不可藏题）。
    """
    if not condition:
        return True

    qid = condition.get("question_id")
    op = condition.get("op")
    if not qid:
        return True
    if op not in OPS:
        # 未知运算符：显示，让人工导入时在告警里看到
        return True

    actual = get_answer(answers, qid)

    if op == "answered":
        return not _is_empty(actual)
    if op == "unanswered":
        return _is_empty(actual)

    if op in ("in", "not_in"):
        wanted = condition.get("values")
        if wanted is None:
            wanted = [condition.get("value")]
        wanted = {str(v) for v in wanted if v is not None}
        hit = bool(wanted & set(_selected_values(actual)))
        return hit if op == "in" else (not hit)

    if op in ("eq", "ne"):
        expected = condition.get("value")
        got = _selected_values(actual)
        equal = bool(got) and str(expected) in got
        return equal if op == "eq" else (not equal)

    # 数值比较
    expected_num = _as_number(condition.get("value"))
    actual_num = _as_number(actual)
    if expected_num is None or actual_num is None:
        return False

    if op == "gt":
        return actual_num > expected_num
    if op == "gte":
        return actual_num >= expected_num
    if op == "lt":
        return actual_num < expected_num
    if op == "lte":
        return actual_num <= expected_num
    return True


def eval_all(conditions: list[dict] | None, answers: dict, mode: str = "all") -> bool:
    """求值一组条件。mode='all' 全部满足，mode='any' 任一满足。"""
    if not conditions:
        return True
    results = [eval_condition(c, answers) for c in conditions]
    return all(results) if mode == "all" else any(results)


# --------------------------------------------------------------------------
# 可见性
# --------------------------------------------------------------------------
def visible_questions(
    questions: list[dict],
    sections: list[dict] | None,
    answers: dict,
) -> list[dict]:
    """按当前作答计算应显示的题目列表（保持原顺序）。

    章节条件与题目条件是 AND 关系：章节不满足则整节隐藏，不再看题目条件。

    可见性要迭代到稳定：条件可以链式引用（Q3 依赖 Q2，而 Q2 被 Q1 隐藏）。
    只看原始 answers 会留下 Q3——它随后被计分，但详情页又因为 Q2 已不可见
    而把 Q3 隐藏，出现「计分了却看不见」。迭代时只把当前可见题的答案喂给
    条件求值，隐藏题的答案视为不存在。
    """
    section_by_id = {s["id"]: s for s in (sections or []) if s.get("id")}
    current_ids = {q["id"] for q in questions if q.get("id")}
    result = list(questions)

    # 正常 DAG 1~2 轮收敛；上限防止互相引用的畸形条件把请求拖死。
    for _ in range(len(questions) + 1):
        restricted = {k: v for k, v in answers.items() if k in current_ids}
        visible = []
        for q in questions:
            section = section_by_id.get(q.get("section_id"))
            if section and not eval_condition(section.get("condition"), restricted):
                continue
            if q.get("condition") and not eval_condition(q["condition"], restricted):
                continue
            visible.append(q)
        result = visible
        next_ids = {q["id"] for q in visible if q.get("id")}
        if next_ids == current_ids:
            break
        current_ids = next_ids

    return result


def visible_ids(questions: list[dict], sections: list[dict] | None, answers: dict) -> set[str]:
    return {q["id"] for q in visible_questions(questions, sections, answers) if q.get("id")}


# --------------------------------------------------------------------------
# 校验
# --------------------------------------------------------------------------
def _validate_one(q: dict, value: Any) -> str | None:
    """校验单题作答。返回错误描述，通过返回 None。"""
    if is_group_heading(q):
        # 抬头没有选项、也没有答案，校验它只能得到假阳性
        return None
    qtype = q.get("type")
    qid = q.get("id", "?")
    title = (q.get("title") or "")[:24]

    if _is_empty(value):
        if q.get("required"):
            return f"[{qid}] 必答题未作答：{title}"
        return None

    if qtype in (SINGLE, GATE, SCALE):
        allowed = {str(o.get("value")) for o in (q.get("options") or [])}
        if isinstance(value, (list, dict)):
            return f"[{qid}] 单选/门控题应填单个值：{title}"
        if allowed and str(value) not in allowed:
            return f"[{qid}] 选项不在允许范围内：{value}"
        return None

    if qtype == MULTI:
        if not isinstance(value, list):
            return f"[{qid}] 多选题应填数组：{title}"
        allowed = {str(o.get("value")) for o in (q.get("options") or [])}
        if allowed:
            bad = [v for v in value if str(v) not in allowed]
            if bad:
                return f"[{qid}] 含非法选项：{bad}"
        max_select = q.get("max_select")
        if max_select and len(value) > int(max_select):
            return f"[{qid}] 最多选 {max_select} 项，实际 {len(value)} 项"
        # 多选题默认至少选 2 项；「最多选 1 项」的题放宽为 1，避免无解。
        raw_min = q.get("min_select")
        default_min = 1 if (max_select is not None and int(max_select) < 2) else 2
        min_select = int(raw_min) if raw_min is not None else default_min
        if min_select > 1 and len(set(map(str, value))) < min_select:
            return f"[{qid}] 至少选择 {min_select} 项，实际 {len(set(map(str, value)))} 项"
        return None

    if qtype == RANK:
        if not isinstance(value, list):
            return f"[{qid}] 排序题应填数组：{title}"
        allowed = {str(o.get("value")) for o in (q.get("options") or [])}
        if allowed:
            bad = [v for v in value if str(v) not in allowed]
            if bad:
                return f"[{qid}] 排序题含非法选项：{bad}"
        max_select = q.get("max_select")
        if max_select and len(value) > int(max_select):
            return f"[{qid}] 最多选 {max_select} 项，实际 {len(value)} 项"
        if len(set(map(str, value))) != len(value):
            return f"[{qid}] 排序题存在重复选项"
        return None

    if qtype == MATRIX:
        if not isinstance(value, dict):
            return f"[{qid}] 矩阵题应填对象 {{行: 列}}：{title}"
        rows = {str(r.get("value")) for r in (q.get("rows") or [])}
        cols = {str(c.get("value")) for c in (q.get("columns") or [])}
        unknown_rows = [r for r in value if rows and r not in rows]
        if unknown_rows:
            return f"[{qid}] 矩阵题含未知行：{unknown_rows}"
        bad_cols = [c for c in value.values() if cols and str(c) not in cols]
        if bad_cols:
            return f"[{qid}] 矩阵题含未知列：{bad_cols}"
        if q.get("required") and rows:
            missing = sorted(rows - {str(r) for r in value})
            if missing:
                return f"[{qid}] 矩阵题有 {len(missing)} 行未选：{title}"
        return None

    if qtype == TEXT:
        if not isinstance(value, str):
            return f"[{qid}] 主观题应填文本：{title}"
        max_chars = q.get("max_chars")
        if max_chars and len(value) > int(max_chars):
            return f"[{qid}] 超过 {max_chars} 字限制"
        return None

    return f"[{qid}] 未知题型：{qtype}"


def validate_answers(
    questions: list[dict],
    sections: list[dict] | None,
    answers: dict,
    identity: dict | None = None,
    collect_identity: list[dict] | None = None,
) -> list[str]:
    """按当前作答算出应答题集合，逐题校验。返回错误列表（空 = 通过）。

    注意：可见性依赖作答本身，所以先求可见集，再校验这个集合里的必答题。
    这样"因为条件被隐藏的题"不会被误判为漏答。
    """
    errors: list[str] = []
    active = visible_questions(questions, sections, answers)

    for q in active:
        err = _validate_one(q, get_answer(answers, q.get("id")))
        if err:
            errors.append(err)

    for spec in (collect_identity or []):
        field = spec.get("id") or spec.get("field")
        if not field:
            continue
        if spec.get("required") and _is_empty((identity or {}).get(field)):
            errors.append(f"需填写：{spec.get('label') or field}")

    return errors


def is_answered(q: dict, value: Any) -> bool:
    """这一题算不算“已答”。

    矩阵题必须**每一行**都选过才计入，与填写页 conditions.ts 的 isAnswered
    口径一致：只选一行就提交时，完成度不该显示 100%，validity 也不该放行。
    """
    if _is_empty(value):
        return False
    if q.get("type") == MATRIX and isinstance(value, dict):
        rows = [str(r.get("value")) for r in (q.get("rows") or [])]
        if rows:
            return all(not _is_empty(value.get(r)) for r in rows)
    return True


def completion(questions: list[dict], sections: list[dict] | None, answers: dict) -> tuple[int, int]:
    """返回 (已答题数, 应答题数)，用于有效性与完成度。"""
    # 抬头不算"应答题"，否则完成度永远到不了 100%
    active = [q for q in visible_questions(questions, sections, answers) if not is_group_heading(q)]
    answered = sum(
        1 for q in active if is_answered(q, get_answer(answers, q.get("id")))
    )
    return answered, len(active)


def fingerprint(questions: list[dict]) -> str:
    """题目结构指纹，写进 response.survey_version。

    问卷在收集期间被改动时，能据此判断哪些作答是旧版本口径，避免把
    不同版本的答案混在一起算维度分。
    """
    import hashlib
    import json

    material = json.dumps(
        [{k: q.get(k) for k in ("id", "type", "options", "rows", "columns")} for q in questions],
        ensure_ascii=False,
        sort_keys=True,
        default=str,
    )
    return hashlib.sha256(material.encode("utf-8")).hexdigest()[:16]
