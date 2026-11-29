"""公开填写接口的题目裁剪测试。

分享链接发给的是受访者，不是顾问。题目里的 notes、research_questions、
audience_raw 属于内部研究设计，不能出现在公开 JSON 里。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.survey.ops import public_question_view  # noqa: E402


def test_public_view_strips_internal_fields():
    question = {
        "id": "Q1",
        "type": "single",
        "title": "您所在片区",
        "description": "请选择",
        "section_id": "S1",
        "required": True,
        "options": [{"value": "1", "label": "华东"}],
        "condition": {"question_id": "S1", "op": "in", "values": ["经理"]},
        "max_select": 2,
        "min_select": 2,
        "max_chars": 200,
        "is_group_heading": False,
        # 以下都只在管理端使用
        "notes": "顾问备注：关注华东",
        "research_questions": "验证片区管理幅度假设",
        "audience_raw": "片区经理",
        "seq": 12,
        "compound": True,
        "conditional_on": ["S1"],
    }

    view = public_question_view([question])[0]

    assert view["id"] == "Q1"
    assert view["options"] == [{"value": "1", "label": "华东"}]
    assert view["condition"]["question_id"] == "S1"
    for internal in ("notes", "research_questions", "audience_raw", "seq", "compound", "conditional_on"):
        assert internal not in view


def test_public_view_preserves_order_and_skips_non_dicts():
    view = public_question_view([
        {"id": "Q1", "type": "single", "title": "第一题", "options": []},
        "junk",
        {"id": "Q2", "type": "text", "title": "第二题"},
    ])
    assert [q["id"] for q in view] == ["Q1", "Q2"]


def test_public_view_handles_none():
    assert public_question_view(None) == []
