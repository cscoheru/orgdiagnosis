"""能力研讨最终模型保存的请求契约。

前端 l1_terms 是 {model_type: [term]}；后端曾声明成 List[str]，
导致所有保存请求 422。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.api.v1.competency import FinalModelRequest  # noqa: E402


def test_final_model_accepts_grouped_l1_terms():
    model = FinalModelRequest(
        l1_terms={"leadership": ["战略思维", "团队建设"]},
        l2_terms={},
        behaviors={},
    )
    assert model.l1_terms["leadership"] == ["战略思维", "团队建设"]


def test_final_model_l2_and_behaviors_default_to_empty():
    model = FinalModelRequest(l1_terms={"core": ["客户导向"]})
    assert model.l2_terms == {}
    assert model.behaviors == {}
    assert model.resources == []
