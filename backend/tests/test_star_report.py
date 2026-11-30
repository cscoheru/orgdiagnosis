"""STAR 报告组装必须读新流程的 star_cases。"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.assessment_service import assemble_report_slides  # noqa: E402


def test_report_reads_star_cases_and_target():
    slides = assemble_report_slides(
        session_name="测试",
        client_name="客户",
        star_assessments=[{
            "properties": {
                "employee_name": "张三",
                "position": "经理",
                "star_cases": [{
                    "title": "案例1",
                    "selected_for_report": True,
                    "star_elements": {
                        "situation": "情境",
                        "target": "目标",
                        "action": "行动",
                        "result": "结果",
                    },
                }],
                "management_capabilities": {},
                "potential_qualities": {},
            },
        }],
        opi_profiles=[],
    )
    bullets = [b for slide in slides for b in slide.get("bullets", [])]
    assert any(b.startswith("S: 情境") for b in bullets)
    assert any(b.startswith("T: 目标") for b in bullets)
    assert any(b.startswith("A: 行动") for b in bullets)
    assert any(b.startswith("R: 结果") for b in bullets)
