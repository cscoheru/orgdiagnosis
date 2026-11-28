"""从归一化题目自动生成量表（计分模型初稿）。

产出的是**可编辑的初稿**，不是最终口径：客户问卷里的计量规则往往写在内部分析
口径里（“不清楚比例本身是发现”“F2/F3 只用于说明接受度，不作为权重依据”），
这些语义不可能从排版中读出来，必须由顾问在量表编辑器里确认或改写。
"""
from __future__ import annotations

from collections import Counter
from typing import Any

# “不清楚/不了解”只有作为**独立的放弃作答选项**时才算无效值，判据是标签以它开头。
# 量表题的低端档位（“完全不清楚”“不太清楚”）是有序量表的一部分，不能剔除：
# 一旦剔除，选“完全不清楚”的人会从均分里消失，均分被静默抬高。
_UNKNOWN_PREFIXES = (
    "不清楚",
    "不了解",
    "不知道",
    "不确定",
    "说不清",
    "无法判断",
    "不适用",
)


def _is_unknown(label: str) -> bool:
    text = (label or "").strip().strip("。.、，,；;:： ")
    return text.startswith(_UNKNOWN_PREFIXES)


def _numeric(value: Any) -> float | None:
    try:
        return float(str(value).strip())
    except (TypeError, ValueError):
        return None


def _scale_max(question: dict) -> float | None:
    """量表上限：取矩阵列里最大的数值，排除“不适用/不清楚”这类非量表列。

    A1 的列是 1..6，其中 6 = 不适用；真正的量表是 1..5。
    把 6 算进量表上限会让所有均分被拉低 1/6。
    """
    pool = question.get("columns") or question.get("options") or []
    values = [
        n for col in pool
        if not _is_unknown(col.get("label", ""))
        for n in [_numeric(col.get("value"))]
        if n is not None
    ]
    return max(values) if values else None


def _unknown_values(question: dict) -> list[str]:
    pool = question.get("columns") or question.get("options") or []
    return [str(c.get("value")) for c in pool if _is_unknown(c.get("label", ""))]


def _section_name(section: dict) -> str:
    title = section.get("title") or section.get("id", "")
    return title.split("：")[0].split("（")[0].strip() or section.get("id", "")


def _is_likert_like(question: dict) -> bool:
    """列选项是否构成有序刻度。

    判据：多数非“不清楚”列的标签共享同一个语义尾巴（清楚 / 同意 / 满意 …）。
    像 F2“应明显提高 / 维持现状 / 应降低 / 应取消”、F7“即时业绩 / 阶段结果 /
    全年结果”这类取向题不是刻度，算均分没有意义，应改按分布统计。
    """
    labels = [
        (c.get("label") or "")
        for c in question.get("columns", [])
        if not _is_unknown(c.get("label") or "")
    ]
    if len(labels) < 3:
        return False
    tails = [label.strip()[-2:] for label in labels]
    _, count = Counter(tails).most_common(1)[0]
    return count * 2 >= len(labels)


def generate_scale(
    questions: list[dict],
    sections: list[dict] | None,
    segmentation_question: str = "S1",
) -> dict:
    """生成 scoring_model 初稿。

    结构：
        dimensions  每个含矩阵/量表题的章节一个维度，method=mean
        indicators  多选题→提及率，排序题→平均位次，含“不清楚”的题→不清楚占比
        segments    分层变量（默认 S1 岗位类别）
        validity    有效性口径（完成甄别题 + 本序列必答题）
        open_items  需要顾问人工定夺的题（不自动计入任何维度）
    """
    sections = sections or []
    section_by_id = {s["id"]: s for s in sections}
    scale = {
        "version": 1,
        "dimensions": [],
        "indicators": [],
        "segments": [],
        "validity": {"required_questions": [], "min_completion": 0.9},
        "open_items": [],
    }

    # --- 维度：矩阵题按章节 + 列结构分组 ---
    # 同一章节里列结构不同的矩阵不能合成一个维度：A1 是 1..5 的清楚度刻度，
    # F7 是 1..3 的“该奖什么”取向选项，把两者的取值直接平均是错的。
    for section in sections:
        matrix_qs = [
            q for q in questions
            if q.get("section_id") == section["id"]
            and q.get("type") == "matrix"
            and not q.get("is_group_heading")  # 抬头没有行列，会造出一个 n=0 的幽灵维度
        ]
        if not matrix_qs:
            continue

        groups: dict[tuple[str, ...], list[dict]] = {}
        for q in matrix_qs:
            unknown = set(_unknown_values(q))
            signature = tuple(
                str(c.get("value")) for c in q.get("columns", [])
                if str(c.get("value")) not in unknown
            )
            groups.setdefault(signature, []).append(q)

        for idx, group in enumerate(groups.values()):
            likert = _is_likert_like(group[0])
            key = f"D_{section['id']}" if idx == 0 else f"D_{section['id']}_{idx + 1}"
            dimension = {
                "key": key,
                "name": _section_name(section) if idx == 0 else f"{_section_name(section)}（{group[0]['id']}）",
                "questions": [q["id"] for q in group],
                "method": "mean" if likert else "distribution",
                "scale_max": _scale_max(group[0]) if likert else None,
                "unknown_options": sorted({v for q in group for v in _unknown_values(q)}),
                "note": (
                    "需在量表编辑器中确认维度命名与是否反向计分"
                    if likert
                    else "列选项不是有序刻度，默认按分布统计，需确认是否计均分"
                ),
            }
            scale["dimensions"].append(dimension)
            if not likert:
                scale["open_items"].append({
                    "question": group[0]["id"],
                    "reason": "矩阵列选项为取向而非刻度，已按分布统计，需确认口径",
                })

    # --- 指标：单题类 ---
    for q in questions:
        if q.get("is_group_heading"):
            continue

        qtype = q.get("type")
        options = q.get("options") or []
        question_title = (q.get("title") or "")[:24]

        if qtype == "multi":
            scale["indicators"].append({
                "key": f"I_{q['id']}",
                "name": f"{question_title}｜提及率",
                "type": "prevalence",
                "question": q["id"],
                "options": [o["value"] for o in options if str(o["value"]) != "0"],
            })
        elif qtype == "rank":
            scale["indicators"].append({
                "key": f"I_{q['id']}",
                "name": f"{question_title}｜平均位次",
                "type": "rank_mean",
                "question": q["id"],
            })

        # 「不清楚/不了解比例本身是发现」——只要题里出现该选项就单独建指标，
        # 而不是在有效性校验里把这些作答剔除。
        unknown = _unknown_values(q)
        if unknown and qtype in ("single", "multi", "matrix"):
            scale["indicators"].append({
                "key": f"I_{q['id']}_unknown",
                "name": f"{question_title}｜不清楚占比",
                "type": "unknown_ratio",
                "question": q["id"],
                "values": unknown,
            })

    # --- 分层：默认用岗位类别 ---
    seg_q = next((q for q in questions if q.get("id") == segmentation_question), None)
    if seg_q and seg_q.get("options"):
        scale["segments"].append({
            "by": seg_q["id"],
            "label": (seg_q.get("title") or "")[:20],
            "groups": {o["label"]: [o["value"]] for o in seg_q["options"]},
            "note": "分组需按业务口径合并（如 1-3 业务管理序列 / 4-5 职能序列）",
        })

    # --- 有效性：甄别题 + 各分支的必答题 ---
    required = [
        q["id"] for q in questions
        if q.get("required") and not q.get("is_group_heading") and not q.get("condition")
    ]
    scale["validity"]["required_questions"] = required

    # --- 待人工定夺 ---
    for q in questions:
        if q.get("compound"):
            scale["open_items"].append({
                "question": q["id"],
                "reason": "复合题型，需拆成子题后再决定计分方式",
            })
        if q.get("research_questions", "").startswith("对应综合"):
            scale["open_items"].append({
                "question": q["id"],
                "reason": "主观题，按主题归类而非计分",
            })

    return scale


def summarize(scale: dict) -> dict:
    """量表初稿的可读摘要，用于导入向导里的确认页。"""
    return {
        "dimensions": len(scale.get("dimensions", [])),
        "indicators": len(scale.get("indicators", [])),
        "segments": len(scale.get("segments", [])),
        "required_questions": len(scale.get("validity", {}).get("required_questions", [])),
        "open_items": len(scale.get("open_items", [])),
    }
