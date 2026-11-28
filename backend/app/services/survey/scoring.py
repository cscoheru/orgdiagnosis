"""按 scoring_model 计算单份作答得分，并做群体聚合。

只做确定性计算：不做插补、不做剔除、不做“智能纠偏”。缺答就是缺答，
由上层按 validity 口径决定这份作答是否计入，而不是在这里静默补值。
"""
from __future__ import annotations

from typing import Any


def _numeric(value: Any) -> float | None:
    try:
        return float(str(value).strip())
    except (TypeError, ValueError):
        return None


def _values_of(answer: Any) -> list[str]:
    if answer is None:
        return []
    if isinstance(answer, dict):
        return [str(v) for v in answer.values() if v is not None]
    if isinstance(answer, (list, tuple, set)):
        return [str(v) for v in answer]
    return [str(answer)]


def score_response(
    questions: list[dict],
    scale: dict,
    answers: dict,
    response_key: str | None = None,
) -> dict:
    """返回 {"dimensions": {...}, "dimension_detail": {...}, "indicators": {...}}。"""
    by_id = {q["id"]: q for q in questions}
    dimensions: dict[str, float] = {}
    dimension_detail: dict[str, dict] = {}
    distributions: dict[str, dict[str, int]] = {}
    indicators: dict[str, Any] = {}

    for dim in scale.get("dimensions", []):
        key = dim["key"]

        # 取向型矩阵（F2/F7：列是“该奖什么”而不是刻度）不计均分，只记分布。
        if dim.get("method") == "distribution":
            for qid in dim.get("questions", []):
                counts = distributions.setdefault(qid, {})
                for value in _values_of(answers.get(qid)):
                    counts[value] = counts.get(value, 0) + 1
            continue

        unknown = {str(v) for v in dim.get("unknown_options", [])}
        reverse = set(dim.get("reverse", []))

        cells: list[float] = []
        per_question: dict[str, float | None] = {}

        for qid in dim.get("questions", []):
            q = by_id.get(qid)
            if not q:
                continue
            raw = answers.get(qid)

            if q.get("type") == "matrix":
                row_scores = []
                for value in _values_of(raw):
                    if value in unknown:
                        continue
                    num = _numeric(value)
                    if num is None:
                        continue
                    if qid in reverse and dim.get("scale_max"):
                        num = dim["scale_max"] + 1 - num
                    row_scores.append(num)
                per_question[qid] = round(sum(row_scores) / len(row_scores), 3) if row_scores else None
                cells.extend(row_scores)
            else:
                nums = []
                for value in _values_of(raw):
                    if value in unknown:
                        continue
                    num = _numeric(value)
                    if num is None:
                        continue
                    # 反向计分按题目 id 命中，对任何数值型作答都生效，不只矩阵：
                    # 单选/量表题标了反向却不翻转，整份维度分会静默反向。
                    if qid in reverse and dim.get("scale_max"):
                        num = dim["scale_max"] + 1 - num
                    nums.append(num)
                per_question[qid] = round(sum(nums) / len(nums), 3) if nums else None
                cells.extend(nums)

        if cells:
            dimensions[key] = round(sum(cells) / len(cells), 3)
        dimension_detail[key] = per_question

    for ind in scale.get("indicators", []):
        key = ind["key"]
        qid = ind.get("question")
        raw = answers.get(qid)
        itype = ind.get("type")

        if itype == "prevalence":
            selected = set(_values_of(raw))
            wanted = [str(o) for o in ind.get("options", [])] or sorted(selected)
            indicators[key] = {opt: (1 if opt in selected else 0) for opt in wanted}

        elif itype == "unknown_ratio":
            wanted = {str(v) for v in ind.get("values", [])}
            values = _values_of(raw)
            if not values:
                indicators[key] = None
            else:
                indicators[key] = round(
                    sum(1 for v in values if v in wanted) / len(values), 3
                )

        elif itype == "rank_mean":
            ranked = _values_of(raw)
            indicators[key] = (
                {opt: idx + 1 for idx, opt in enumerate(ranked)} if ranked else None
            )

        else:
            indicators[key] = raw

    return {
        "response_key": response_key,
        "dimensions": dimensions,
        "dimension_detail": dimension_detail,
        "distributions": distributions,
        "indicators": indicators,
    }


def aggregate(scored: list[dict], scale: dict, segments: dict[str, dict] | None = None) -> dict:
    """把多份 score_response 结果聚合成群体统计。

    segments: {response_key: {segment_key: group_label}}，用于分层比较。
    """
    dim_keys = [d["key"] for d in scale.get("dimensions", [])]
    dim_names = {d["key"]: d.get("name", d["key"]) for d in scale.get("dimensions", [])}

    def _mean_block(items: list[dict]) -> dict:
        out = {}
        for key in dim_keys:
            vals = [i["dimensions"][key] for i in items if key in i.get("dimensions", {})]
            out[key] = {
                "name": dim_names.get(key, key),
                "mean": round(sum(vals) / len(vals), 3) if vals else None,
                "n": len(vals),
            }
        return out

    overall = _mean_block(scored)

    grouped: dict[str, dict[str, dict]] = {}
    if segments:
        by_key = {s.get("response_key"): s for s in scored if s.get("response_key")}
        buckets: dict[str, list[dict]] = {}
        for response_key, seg_map in segments.items():
            item = by_key.get(response_key)
            if not item:
                continue
            for seg_key, group_label in seg_map.items():
                buckets.setdefault(f"{seg_key}::{group_label}", []).append(item)
        for bucket_key, items in buckets.items():
            if items:
                grouped[bucket_key] = _mean_block(items)

    # 指标分布
    indicator_dist: dict[str, Any] = {}
    for ind in scale.get("indicators", []):
        key = ind["key"]
        collected = [s["indicators"].get(key) for s in scored if key in s.get("indicators", {})]
        collected = [c for c in collected if c is not None]

        if ind.get("type") == "prevalence":
            total = len(collected)
            merged: dict[str, int] = {}
            for item in collected:
                for opt, hit in item.items():
                    merged[opt] = merged.get(opt, 0) + int(hit)
            indicator_dist[key] = {
                "name": ind.get("name", key),
                "type": "prevalence",
                "n": total,
                "rates": {opt: round(count / total, 3) if total else 0 for opt, count in merged.items()},
            }
        elif ind.get("type") == "unknown_ratio":
            indicator_dist[key] = {
                "name": ind.get("name", key),
                "type": "unknown_ratio",
                "n": len(collected),
                "mean": round(sum(collected) / len(collected), 3) if collected else None,
            }
        else:
            indicator_dist[key] = {
                "name": ind.get("name", key),
                "type": ind.get("type"),
                "n": len(collected),
            }

    # 取向型矩阵的选项分布
    dist: dict[str, dict] = {}
    for item in scored:
        for qid, counts in (item.get("distributions") or {}).items():
            bucket = dist.setdefault(qid, {"n": 0, "counts": {}})
            for value, count in counts.items():
                bucket["counts"][value] = bucket["counts"].get(value, 0) + count
            bucket["n"] += sum(counts.values())
    for bucket in dist.values():
        n = bucket["n"]
        bucket["rates"] = {
            value: round(count / n, 3) if n else 0
            for value, count in bucket["counts"].items()
        }

    return {
        "n": len(scored),
        "dimensions": overall,
        "by_segment": grouped,
        "distributions": dist,
        "indicators": indicator_dist,
    }
