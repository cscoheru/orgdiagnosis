"""量表生成与计分的回归测试。"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.survey.scale_generator import generate_scale, summarize  # noqa: E402
from app.services.survey.scoring import aggregate, score_response  # noqa: E402

SECTIONS = [
    {"id": "sec_S", "title": "甄别与分层（2 题）"},
    {"id": "sec_A", "title": "现行激励：目标与规则是否讲得清（5 题）"},
]

QUESTIONS = [
    {"id": "S1", "type": "single", "section_id": "sec_S", "required": True,
     "options": [
         {"value": "1", "label": "片/战区负责人"},
         {"value": "4", "label": "总部职能"},
     ]},
    {"id": "A1", "type": "matrix", "section_id": "sec_A", "required": True,
     "rows": [{"value": "a", "label": "目标如何确定"}, {"value": "b", "label": "金额怎么算"}],
     "columns": [
         {"value": "1", "label": "完全不清楚"},
         {"value": "2", "label": "不太清楚"},
         {"value": "3", "label": "一般"},
         {"value": "4", "label": "比较清楚"},
         {"value": "5", "label": "非常清楚"},
         {"value": "6", "label": "不适用"},
     ]},
    {"id": "A5", "type": "multi", "section_id": "sec_A", "required": True, "max_select": 3,
     "options": [
         {"value": "1", "label": "目标下达依据"},
         {"value": "2", "label": "指标权重"},
         {"value": "3", "label": "不清楚"},
     ]},
    {"id": "A6", "type": "rank", "section_id": "sec_A", "required": True, "max_select": 3,
     "options": [{"value": str(i), "label": f"项{i}"} for i in range(1, 5)]},
]


def test_scale_max_excludes_unknown_column():
    scale = generate_scale(QUESTIONS, SECTIONS)
    dim = scale["dimensions"][0]
    assert dim["scale_max"] == 5.0, dim["scale_max"]
    assert dim["unknown_options"] == ["6"], dim["unknown_options"]


def test_dimension_groups_matrix_by_section():
    scale = generate_scale(QUESTIONS, SECTIONS)
    assert len(scale["dimensions"]) == 1
    assert scale["dimensions"][0]["questions"] == ["A1"]
    assert scale["dimensions"][0]["name"] == "现行激励"


def test_unknown_ratio_indicator_created():
    scale = generate_scale(QUESTIONS, SECTIONS)
    keys = [i["key"] for i in scale["indicators"]]
    assert "I_A5_unknown" in keys, keys
    assert "I_A1_unknown" in keys, keys


def test_prevalence_and_rank_indicators():
    scale = generate_scale(QUESTIONS, SECTIONS)
    types = {i["key"]: i["type"] for i in scale["indicators"]}
    assert types["I_A5"] == "prevalence"
    assert types["I_A6"] == "rank_mean"


def test_segments_from_segmentation_question():
    scale = generate_scale(QUESTIONS, SECTIONS)
    assert scale["segments"][0]["by"] == "S1"
    assert set(scale["segments"][0]["groups"]) == {"片/战区负责人", "总部职能"}


def test_validity_uses_unconditional_required_questions():
    scale = generate_scale(QUESTIONS, SECTIONS)
    assert set(scale["validity"]["required_questions"]) == {"S1", "A1", "A5", "A6"}


def test_summarize_counts():
    scale = generate_scale(QUESTIONS, SECTIONS)
    s = summarize(scale)
    assert s["dimensions"] == 1
    assert s["indicator_count"] if "indicator_count" in s else s["indicators"] >= 4


def test_score_response_excludes_unknown_column():
    scale = generate_scale(QUESTIONS, SECTIONS)
    answers = {"A1": {"a": "4", "b": "6"}}   # b 选了“不适用”，不能拉低均分
    scored = score_response(QUESTIONS, scale, answers)
    assert scored["dimensions"]["D_sec_A"] == 4.0, scored["dimensions"]


def test_score_response_reverse_coding():
    scale = generate_scale(QUESTIONS, SECTIONS)
    scale["dimensions"][0]["reverse"] = ["A1"]
    answers = {"A1": {"a": "1", "b": "2"}}
    scored = score_response(QUESTIONS, scale, answers)
    # 5 分制反向：1→5, 2→4，均值 4.5
    assert scored["dimensions"]["D_sec_A"] == 4.5, scored["dimensions"]


def test_prevalence_rates():
    scale = generate_scale(QUESTIONS, SECTIONS)
    r1 = score_response(QUESTIONS, scale, {"A5": ["1", "2"]}, response_key="r1")
    r2 = score_response(QUESTIONS, scale, {"A5": ["1"]}, response_key="r2")
    agg = aggregate([r1, r2], scale)
    rates = agg["indicators"]["I_A5"]["rates"]
    assert rates["1"] == 1.0
    assert rates["2"] == 0.5


def test_unknown_ratio_mean():
    scale = generate_scale(QUESTIONS, SECTIONS)
    r1 = score_response(QUESTIONS, scale, {"A5": ["3"]}, response_key="r1")
    r2 = score_response(QUESTIONS, scale, {"A5": ["1", "2"]}, response_key="r2")
    agg = aggregate([r1, r2], scale)
    assert agg["indicators"]["I_A5_unknown"]["mean"] == 0.5


def test_aggregate_by_segment():
    scale = generate_scale(QUESTIONS, SECTIONS)
    r1 = score_response(QUESTIONS, scale, {"A1": {"a": "5", "b": "5"}}, response_key="r1")
    r2 = score_response(QUESTIONS, scale, {"A1": {"a": "1", "b": "1"}}, response_key="r2")
    agg = aggregate(
        [r1, r2], scale,
        segments={"r1": {"S1": "业务"}, "r2": {"S1": "职能"}},
    )
    assert agg["by_segment"]["S1::业务"]["D_sec_A"]["mean"] == 5.0
    assert agg["by_segment"]["S1::职能"]["D_sec_A"]["mean"] == 1.0


def test_low_end_scale_point_is_not_dropped():
    """“完全不清楚”是量表最低档，不是放弃作答；剔除它会静默抬高均分。"""
    scale = generate_scale(QUESTIONS, SECTIONS)
    dim = scale["dimensions"][0]
    assert dim["unknown_options"] == ["6"], dim["unknown_options"]
    scored = score_response(QUESTIONS, scale, {"A1": {"a": "1", "b": "1"}})
    assert scored["dimensions"]["D_sec_A"] == 1.0, scored["dimensions"]


ORIENTATION_SECTIONS = [{"id": "sec_F", "title": "F　机制取向"}]

ORIENTATION_QUESTIONS = [
    {"id": "F2", "type": "matrix", "section_id": "sec_F", "required": True,
     "rows": [{"value": "a", "label": "回款达成率"}],
     "columns": [
         {"value": "1", "label": "应明显提高"},
         {"value": "2", "label": "应略提高"},
         {"value": "3", "label": "维持现状"},
         {"value": "4", "label": "应降低"},
         {"value": "5", "label": "应取消"},
         {"value": "6", "label": "说不清"},
     ]},
    {"id": "F7", "type": "matrix", "section_id": "sec_F", "required": True,
     "rows": [{"value": "r1", "label": "季度激励"}],
     "columns": [
         {"value": "1", "label": "即时业绩与动作执行"},
         {"value": "2", "label": "阶段经营结果"},
         {"value": "3", "label": "全年经营结果与利润质量"},
     ]},
]


def test_mixed_column_sets_split_into_separate_dimensions():
    """1..5 的取向题和 1..3 的取向题不能合成一个维度求均分。"""
    scale = generate_scale(ORIENTATION_QUESTIONS, ORIENTATION_SECTIONS)
    assert [d["key"] for d in scale["dimensions"]] == ["D_sec_F", "D_sec_F_2"]
    assert all(d["method"] == "distribution" for d in scale["dimensions"])
    assert {o["question"] for o in scale["open_items"]} == {"F2", "F7"}


def test_distribution_dimension_is_not_averaged():
    scale = generate_scale(ORIENTATION_QUESTIONS, ORIENTATION_SECTIONS)
    scored = score_response(
        ORIENTATION_QUESTIONS, scale,
        {"F2": {"a": "1"}, "F7": {"r1": "3"}},
        response_key="r1",
    )
    assert scored["dimensions"] == {}
    assert scored["distributions"] == {"F2": {"1": 1}, "F7": {"3": 1}}
    agg = aggregate([scored], scale)
    assert agg["distributions"]["F7"]["rates"]["3"] == 1.0


def test_likert_matrix_still_averaged():
    scale = generate_scale(QUESTIONS, SECTIONS)
    assert scale["dimensions"][0]["method"] == "mean"


def test_missing_answers_do_not_crash():
    scale = generate_scale(QUESTIONS, SECTIONS)
    scored = score_response(QUESTIONS, scale, {})
    assert scored["dimensions"] == {}
    assert scored["indicators"]["I_A5"] == {"1": 0, "2": 0, "3": 0}


if __name__ == "__main__":
    failed = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"PASS {name}")
            except AssertionError as exc:
                failed += 1
                print(f"FAIL {name}: {exc}")
            except Exception as exc:  # noqa: BLE001
                failed += 1
                print(f"ERROR {name}: {type(exc).__name__}: {exc}")
    sys.exit(1 if failed else 0)
