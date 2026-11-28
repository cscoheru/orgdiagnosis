"""分支求值内核的回归测试。

用例直接取自《泸州特曲中长期激励诊断 - 员工调研问卷 V3.3》的真实分支：
- S1 岗位类别 1-3 = 业务管理序列，4-5 = 职能序列
- D0 门控题回答"否/不确定"时整节 D1-D4 跳过
- F9 仅业务管理序列中的 S1=1 作答；F9b 仅在 F9a > 0 时出现
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.survey import question_types as qt  # noqa: E402


SECTIONS = [
    {"id": "sec_base", "title": "基本信息"},
    {"id": "sec_A", "title": "整体认知"},
    {"id": "sec_B", "title": "薪酬激励"},
    {"id": "sec_D", "title": "考核"},
    {"id": "sec_F", "title": "中长期激励"},
]

QUESTIONS = [
    {"id": "S1", "type": "single", "section_id": "sec_base", "required": True,
     "options": [{"value": str(i), "label": f"岗位{i}"} for i in range(1, 6)]},
    {"id": "S2", "type": "single", "section_id": "sec_base", "required": True,
     "options": [{"value": "1", "label": "1年以内"}, {"value": "2", "label": "1-3年"}]},
    {"id": "A1", "type": "matrix", "section_id": "sec_A", "required": False,
     "rows": [{"value": "r1", "label": "收入"}, {"value": "r2", "label": "福利"}],
     "columns": [{"value": "5", "label": "非常同意"}, {"value": "1", "label": "很不同意"}]},

    # 业务管理序列专属
    {"id": "B1", "type": "single", "section_id": "sec_B", "required": True,
     "condition": {"question_id": "S1", "op": "in", "values": ["1", "2", "3"]},
     "options": [{"value": "1", "label": "有"}, {"value": "2", "label": "无"}]},
    {"id": "B2", "type": "multi", "section_id": "sec_B", "required": False,
     "condition": {"question_id": "S1", "op": "in", "values": ["1", "2", "3"]},
     "max_select": 2,
     "options": [{"value": "1", "label": "a"}, {"value": "2", "label": "b"}, {"value": "3", "label": "c"}]},
    # 职能序列专属
    {"id": "B4", "type": "single", "section_id": "sec_B", "required": True,
     "condition": {"question_id": "S1", "op": "in", "values": ["4", "5"]},
     "options": [{"value": "1", "label": "有"}, {"value": "2", "label": "无"}]},

    # D 节门控
    {"id": "D0", "type": "gate", "section_id": "sec_D", "required": True,
     "options": [{"value": "yes", "label": "是"}, {"value": "no", "label": "否"},
                 {"value": "unsure", "label": "不确定"}]},
    {"id": "D1", "type": "single", "section_id": "sec_D", "required": True,
     "condition": {"question_id": "D0", "op": "in", "values": ["yes"]},
     "options": [{"value": "1", "label": "x"}, {"value": "2", "label": "y"}]},

    # F9 嵌套
    {"id": "F9", "type": "single", "section_id": "sec_F", "required": True,
     "condition": {"question_id": "S1", "op": "eq", "value": "1"},
     "options": [{"value": "1", "label": "有"}, {"value": "2", "label": "无"}]},
    {"id": "F9a", "type": "single", "section_id": "sec_F", "required": True,
     "condition": {"question_id": "F9", "op": "eq", "value": "1"},
     "options": [{"value": "0", "label": "0"}, {"value": "3", "label": "3"}]},
    {"id": "F9b", "type": "single", "section_id": "sec_F", "required": True,
     "condition": {"question_id": "F9a", "op": "gt", "value": 0},
     "options": [{"value": "1", "label": "x"}]},
]


def ids(s):
    return [q["id"] for q in s]


def test_business_series_sees_business_questions():
    answers = {"S1": "2"}
    v = ids(qt.visible_questions(QUESTIONS, SECTIONS, answers))
    assert "B1" in v and "B2" in v
    assert "B4" not in v


def test_function_series_sees_function_questions():
    answers = {"S1": "5"}
    v = ids(qt.visible_questions(QUESTIONS, SECTIONS, answers))
    assert "B4" in v
    assert "B1" not in v and "B2" not in v


def test_gate_skips_section():
    for gate in ("no", "unsure"):
        v = ids(qt.visible_questions(QUESTIONS, SECTIONS, {"S1": "1", "D0": gate}))
        assert "D1" not in v, gate
    v = ids(qt.visible_questions(QUESTIONS, SECTIONS, {"S1": "1", "D0": "yes"}))
    assert "D1" in v


def test_nested_condition_chain():
    v = ids(qt.visible_questions(QUESTIONS, SECTIONS, {"S1": "1"}))
    assert "F9" in v and "F9a" not in v and "F9b" not in v

    v = ids(qt.visible_questions(QUESTIONS, SECTIONS, {"S1": "1", "F9": "1"}))
    assert "F9a" in v and "F9b" not in v

    v = ids(qt.visible_questions(QUESTIONS, SECTIONS, {"S1": "1", "F9": "1", "F9a": "0"}))
    assert "F9a" in v and "F9b" not in v

    v = ids(qt.visible_questions(QUESTIONS, SECTIONS, {"S1": "1", "F9": "1", "F9a": "3"}))
    assert "F9b" in v


def test_hidden_required_question_does_not_block_submit():
    # 职能序列不答 B1，但 B1 在业务序列是必答；不应报错
    errors = qt.validate_answers(QUESTIONS, SECTIONS,
                                 {"S1": "5", "S2": "1", "B4": "1", "D0": "no"})
    assert errors == [], errors


def test_missing_required_is_reported():
    errors = qt.validate_answers(QUESTIONS, SECTIONS, {"S1": "2", "S2": "1"})
    assert any("[B1]" in e for e in errors), errors


def test_multi_max_select_enforced():
    ok = qt.validate_answers(QUESTIONS, SECTIONS,
                             {"S1": "2", "S2": "1", "B1": "1", "D0": "no"})
    assert ok == [], ok

    bad = qt.validate_answers(QUESTIONS, SECTIONS,
                              {"S1": "2", "S2": "1", "B1": "1", "D0": "no",
                               "B2": ["1", "2", "3"]})
    assert any("最多选 2 项" in e for e in bad), bad


def test_matrix_requires_all_rows_when_required():
    q = {"id": "M", "type": "matrix", "required": True,
         "rows": [{"value": "r1"}, {"value": "r2"}],
         "columns": [{"value": "5"}, {"value": "1"}]}
    errs = qt.validate_answers([q], [], {"M": {"r1": "5"}})
    assert any("未选" in e for e in errs), errs

    errs = qt.validate_answers([q], [], {"M": {"r1": "5", "r2": "1"}})
    assert errs == [], errs


def test_unknown_operator_fails_open():
    cond = {"question_id": "S1", "op": "wat"}
    assert qt.eval_condition(cond, {}) is True


def test_completion_counts_only_visible():
    answered, total = qt.completion(QUESTIONS, SECTIONS, {"S1": "5", "S2": "1"})
    # 可见：S1 S2 A1 B4 D0 F9?（S1=5 时 F9 隐藏）→ 5 题；已答 2
    assert answered == 2
    assert total == 5, total


def test_fingerprint_is_stable_and_structural():
    a = qt.fingerprint(QUESTIONS)
    b = qt.fingerprint([dict(q) for q in QUESTIONS])
    assert a == b

    mutated = [dict(q) for q in QUESTIONS]
    mutated[0]["title"] = "换了措辞"
    assert qt.fingerprint(mutated) == a, "只改标题不应改变指纹"

    mutated[0]["options"] = mutated[0]["options"][:2]
    assert qt.fingerprint(mutated) != a, "改选项必须改变指纹"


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
    sys.exit(1 if failed else 0)
