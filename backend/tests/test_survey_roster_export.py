"""名单导入 / 导出的回归测试（不依赖数据库）。"""
import io
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.survey.exporter import build_tracking_rows, to_csv, to_xlsx  # noqa: E402
from app.services.survey.ops import check_questionnaire  # noqa: E402
from app.services.survey.roster import parse_roster  # noqa: E402


def _xlsx(rows: list[list]) -> bytes:
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    for row in rows:
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_csv_with_alias_headers():
    data = "员工姓名,所属机构,电子邮箱,微信号,员工编号\n张三,华东片区,zhang@example.com,zhangsan,1001\n".encode()
    result = parse_roster(data, "roster.csv")
    assert result["errors"] == []
    row = result["rows"][0]
    assert row["name"] == "张三"
    assert row["department"] == "华东片区"
    assert row["email"] == "zhang@example.com"
    assert row["wechat"] == "zhangsan"
    assert row["employee_id"] == "1001"
    assert row["row_no"] == 2


def test_xlsx_roster_and_numeric_employee_id():
    data = _xlsx([["姓名", "部门", "工号"], ["李四", "总部", 2001]])
    result = parse_roster(data, "名单.xlsx")
    assert result["rows"][0]["employee_id"] == "2001"


def test_headerless_csv_assumes_first_two_columns():
    data = "王五,城市公司\n赵六,区县\n".encode()
    result = parse_roster(data, "roster.csv")
    assert [r["name"] for r in result["rows"]] == ["王五", "赵六"]
    assert result["rows"][0]["department"] == "城市公司"


def test_gbk_csv_is_decoded():
    data = "姓名,部门\n孙七,片区\n".encode("gb18030")
    result = parse_roster(data, "roster.csv")
    assert result["rows"][0]["name"] == "孙七"


def test_missing_name_reported_not_dropped_silently():
    data = "姓名,部门\n,华东\n周八,华南\n".encode()
    result = parse_roster(data, "roster.csv")
    assert len(result["rows"]) == 1
    assert result["errors"] == [{"row_no": 2, "reason": "姓名为空"}]


def test_bad_email_reported_and_cleared():
    data = "姓名,邮箱\n吴九,not-an-email\n".encode()
    result = parse_roster(data, "roster.csv")
    assert result["rows"][0]["email"] == ""
    assert any("邮箱格式异常" in e["reason"] for e in result["errors"])


def test_duplicate_names_reported_not_merged():
    data = "姓名,部门\n张伟,华东\n张伟,华东\n张伟,华南\n".encode()
    result = parse_roster(data, "roster.csv")
    assert len(result["rows"]) == 3
    assert len(result["duplicates"]) == 1
    assert result["duplicates"][0]["rows"] == [2, 3]


def test_missing_name_column_returns_editable_rows():
    """认不出姓名列时不再硬拒绝：返回可编辑行 + 告警，让用户在预览里补。"""
    data = "部门,邮箱\n华东,a@b.com\n".encode()
    result = parse_roster(data, "roster.csv")
    assert result["warnings"]
    assert result["rows"] and result["rows"][0]["name"] == ""
    assert any("姓名" in err["reason"] for err in result["errors"])


def test_tracking_rows_link_and_completion():
    participants = [
        {"_key": "p1", "properties": {
            "name": "张三", "department": "华东", "invite_token": "tok1",
            "status": "completed", "employee_id": "1001", "email": "z@e.com",
            "wechat": "", "last_sent_at": "2026-11-20T10:00:00",
        }},
        {"_key": "p2", "properties": {
            "name": "李四", "invite_token": "tok2", "status": "invited",
        }},
    ]
    responses = {"p1": {"properties": {
        "status": "submitted", "answers": {"S1": "1", "A1": {"a": "2"}},
        "total_count": 4, "started_at": "2026-11-21T09:00:00",
        "submitted_at": "2026-11-21T09:10:00",
    }}}
    rows = build_tracking_rows(participants, "https://5d.example.com/", responses, 4)
    assert rows[0]["link"] == "https://5d.example.com/survey/tok1"
    assert rows[0]["status"] == "已完成"
    assert rows[0]["answered"] == 2
    assert rows[0]["completion"] == "50%"
    assert rows[1]["completion"] == "0%"
    assert rows[1]["status"] == "待作答"


def test_csv_export_has_bom_and_headers():
    rows = [{"index": 1, "name": "张三", "link": "https://x/survey/t", "status": "待作答"}]
    content = to_csv(rows)
    assert content.startswith(b"\xef\xbb\xbf")
    text = content.decode("utf-8-sig")
    assert text.splitlines()[0].startswith("序号,姓名,部门")
    assert "https://x/survey/t" in text


def test_xlsx_export_roundtrip():
    from openpyxl import load_workbook

    rows = [{"index": 1, "name": "张三", "link": "https://x/survey/t", "answered": 3, "total": 4}]
    wb = load_workbook(io.BytesIO(to_xlsx(rows)))
    ws = wb.active
    assert ws["B1"].value == "姓名"
    assert ws["E1"].value == "层级"
    assert ws["F1"].value == "联系方式"
    assert ws["J1"].value == "测评链接"
    assert ws["B2"].value == "张三"
    assert ws["J2"].value == "https://x/survey/t"
    assert ws.freeze_panes == "A2"


def test_check_questionnaire_catches_structural_errors():
    questions = [
        {"id": "S1", "type": "single", "options": [{"value": "1", "label": "A"}]},
        {"id": "S1", "type": "single", "options": [{"value": "1", "label": "B"}]},
        {"id": "A1", "type": "matrix", "rows": [], "columns": []},
        {"id": "A2", "type": "nope"},
        {"id": "A3", "type": "single", "options": [{"value": "1", "label": "C"}],
         "condition": {"question_id": "Z9", "op": "eq", "value": "1"}},
        {"id": "A4", "type": "single", "options": [{"value": "1", "label": "D"}],
         "section_id": "sec_Z"},
    ]
    errors = check_questionnaire(questions, [{"id": "sec_A"}])
    joined = " | ".join(errors)
    assert "题号重复：S1" in joined
    assert "[A1] 矩阵题缺少行" in joined
    assert "[A2] 未知题型：nope" in joined
    assert "[A3] 分支条件指向不存在的题：Z9" in joined
    assert "[A4] 所属章节不存在：sec_Z" in joined


def test_check_questionnaire_accepts_valid_structure():
    questions = [
        {"id": "S1", "type": "single", "options": [{"value": "1", "label": "A"}],
         "section_id": "sec_S"},
        {"id": "A1", "type": "matrix", "rows": [{"value": "a", "label": "r"}],
         "columns": [{"value": "1", "label": "c"}], "section_id": "sec_S",
         "condition": {"question_id": "S1", "op": "eq", "value": "1"}},
    ]
    assert check_questionnaire(questions, [{"id": "sec_S"}]) == []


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


def test_level_header_alias():
    data = "姓名,片区,职级\n张三,华东,经理\n".encode()
    result = parse_roster(data, "roster.csv")
    assert result["header_found"] is True
    assert result["rows"][0]["zone"] == "华东"
    assert result["rows"][0]["level"] == "经理"


def test_headerless_detects_department_and_level():
    data = "张三,销售部,经理\n李四,销售部,主管\n王五,生产部,员工\n".encode()
    result = parse_roster(data, "roster.csv")
    assert result["header_found"] is False
    row = result["rows"][0]
    assert row["name"] == "张三"
    assert row["department"] == "销售部"
    assert row["level"] == "经理"


def test_header_with_suffix_and_title_row():
    """表头上方有标题行、姓名列带「（必填）」后缀也要能识别。"""
    data = (
        "泸州特曲员工名单\n"
        "工号,姓名（必填）,所属片区,部门,职级,联系方式\n"
        "A001,张三,华东片区,销售部,经理,13800000000\n"
        "A002,李四,华南片区,销售部,主管,13900000000\n"
    ).encode()
    result = parse_roster(data, "roster.csv")
    assert result["header_found"] is True
    assert result["errors"] == []
    first = result["rows"][0]
    assert first["name"] == "张三"
    assert first["zone"] == "华东片区"
    assert first["department"] == "销售部"
    assert first["level"] == "经理"
    assert first["phone"] == "13800000000"
    assert first["employee_id"] == "A001"


def test_header_row_without_name_detects_by_content():
    """表头能认出部门/职级但没有姓名列时，按内容把姓名列补上。"""
    data = "工号,人员,所属片区,职级\nA001,张三,华东片区,经理\nA002,李四,华南片区,主管\n".encode()
    result = parse_roster(data, "roster.csv")
    assert result["errors"] == []
    assert result["rows"][0]["name"] == "张三"
    assert result["rows"][0]["zone"] == "华东片区"


def test_multi_block_xlsx_with_merged_cells():
    """一个 sheet 里多块表 + 合并单元格（对象类别跨多行）要按块解析。"""
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    ws.append(["对象类别", "工号", "人员", "片区"])
    ws.append(["片区经理代表", 1, "张三", "华东片区"])
    ws.append([None, 2, "李四", "华南片区"])
    ws.merge_cells("A2:A3")
    ws.append([])
    ws.append(["对象类别", "工号", "姓名", "部门"])
    ws.append(["职能管理者", 3, "王五", "人资部"])
    buf = io.BytesIO()
    wb.save(buf)

    result = parse_roster(buf.getvalue(), "multi.xlsx")
    assert [row["name"] for row in result["rows"]] == ["张三", "李四", "王五"]
    assert result["rows"][0]["level"] == "片区经理代表"
    assert result["rows"][1]["level"] == "片区经理代表"
    assert result["rows"][0]["zone"] == "华东片区"
    assert result["rows"][2]["department"] == "人资部"
