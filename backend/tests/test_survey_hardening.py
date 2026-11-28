"""问卷工具加固的回归测试（不依赖数据库）。

覆盖 /review 抓到的几类问题：limit 截断、已提交作答被打回草稿、导出公式注入、
反向计分只在矩阵生效、矩阵题完成度口径、上传解压炸弹、公共填写路径的鉴权放行。
"""
import io
import os
import sys
import zipfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import assessment_service as svc_module  # noqa: E402
from app.services.assessment_service import (  # noqa: E402
    _iter_objects,
    close_survey,
    create_or_update_response,
    get_participant_by_token,
    list_participants,
    publish_survey,
)
from app.middleware.auth import is_public_path  # noqa: E402
from app.services.survey.exporter import to_csv, to_text, to_xlsx  # noqa: E402
from app.services.survey.question_types import completion  # noqa: E402
from app.services.survey.roster import _bounded_rows, parse_roster  # noqa: E402
from app.services.survey.scoring import score_response  # noqa: E402
from app.services.survey.uploads import ensure_archive_within_limit  # noqa: E402


class FakeSvc:
    """最小 ObjectService 替身：内存里按 model_key 存对象，支持分页读取。"""

    def __init__(self, objects: list[dict]):
        self.store = {obj["_key"]: obj for obj in objects}
        self.writes: list[tuple[str, dict]] = []

    def list_objects(self, model_key=None, limit=100, offset=0):
        items = [o for o in self.store.values() if o.get("model_key") == model_key]
        items.sort(key=lambda o: o["_key"])
        return items[offset:offset + limit]

    def get_object(self, key):
        return self.store.get(key)

    def create_object(self, data):
        key = f"new_{len(self.store)}"
        obj = {"_key": key, "model_key": data.model_key, "properties": dict(data.properties)}
        self.store[key] = obj
        return obj

    class _Repo:
        def __init__(self, outer):
            self.outer = outer

        def update(self, key, payload):
            self.outer.writes.append((key, payload))
            self.outer.store[key]["properties"] = payload["properties"]

    @property
    def _object_repo(self):
        return FakeSvc._Repo(self)


def _obj(key: str, model_key: str, **props) -> dict:
    return {"_key": key, "model_key": model_key, "properties": props}


@pytest.fixture
def install(monkeypatch):
    def _install(fake: FakeSvc) -> FakeSvc:
        monkeypatch.setattr(svc_module, "_get_svc", lambda: fake)
        return fake
    return _install


# ---------------------------------------------------------------------------
# 分页：limit=500 截断
# ---------------------------------------------------------------------------

def test_iter_objects_pages_past_500():
    fake = FakeSvc([_obj(f"k{i:04d}", "Assessment_Participant") for i in range(1201)])
    assert len(list(_iter_objects(fake, "Assessment_Participant"))) == 1201


def test_iter_objects_stops_on_partial_page():
    fake = FakeSvc([_obj(f"k{i}", "Assessment_Survey") for i in range(3)])
    assert len(list(_iter_objects(fake, "Assessment_Survey"))) == 3


def test_list_participants_includes_501st(install):
    objects = [
        _obj(f"p{i:04d}", "Assessment_Participant", survey_id="S1", invite_token=f"t{i}")
        for i in range(700)
    ]
    install(FakeSvc(objects))
    assert len(list_participants("S1")) == 700


def test_get_participant_by_token_beyond_first_page(install):
    objects = [
        _obj(f"p{i:04d}", "Assessment_Participant", survey_id="S1", invite_token=f"t{i}")
        for i in range(600)
    ]
    install(FakeSvc(objects))
    found = get_participant_by_token("t599")
    assert found is not None and found["_key"] == "p0599"


# ---------------------------------------------------------------------------
# 已提交作答不可被打回草稿
# ---------------------------------------------------------------------------

def test_submitted_response_is_not_downgraded(install):
    fake = install(FakeSvc([
        _obj("r1", "Assessment_Response", survey_id="S1", participant_key="p1",
             status="submitted", answers={"A1": "5"}, submitted_at="2026-11-01"),
    ]))
    result = create_or_update_response(
        survey_key="S1", project_id="proj", participant_key="p1", participant_name="张三",
        template="custom", answers={"A1": ""}, status="in_progress",
    )
    assert result["properties"]["status"] == "submitted"
    assert result["properties"]["answers"] == {"A1": "5"}
    assert fake.writes == []  # 连一次写库都不该发生


def test_in_progress_response_can_still_be_submitted(install):
    fake = install(FakeSvc([
        _obj("r1", "Assessment_Response", survey_id="S1", participant_key="p1",
             status="in_progress", answers={}),
    ]))
    result = create_or_update_response(
        survey_key="S1", project_id="proj", participant_key="p1", participant_name="张三",
        template="custom", answers={"A1": "4"}, status="submitted",
    )
    assert result["properties"]["status"] == "submitted"
    assert result["properties"]["answers"] == {"A1": "4"}
    assert result["properties"]["submitted_at"]
    assert len(fake.writes) == 1


# ---------------------------------------------------------------------------
# 发布 / 关闭状态机
# ---------------------------------------------------------------------------

def test_publish_custom_survey_without_questions_rejected(install):
    install(FakeSvc([_obj("s1", "Assessment_Survey", status="draft", template="custom", questions=[])]))
    with pytest.raises(ValueError, match="还没有题目"):
        publish_survey("s1")


def test_closed_survey_cannot_be_reopened(install):
    install(FakeSvc([_obj("s1", "Assessment_Survey", status="closed", template="opi")]))
    with pytest.raises(ValueError, match="已关闭"):
        publish_survey("s1")


def test_draft_survey_cannot_be_closed(install):
    install(FakeSvc([_obj("s1", "Assessment_Survey", status="draft", template="opi")]))
    with pytest.raises(ValueError, match="已发布"):
        close_survey("s1")


# ---------------------------------------------------------------------------
# 导出公式注入
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("value", ["=1+1", "+SUM(A1)", "-1", "@cmd", "\t1", "\r1"])
def test_csv_neutralizes_formula_cells(value):
    csv_text = to_csv([{"name": value, "index": 1}]).decode("utf-8-sig")
    # 危险字符不能出现在字段开头；前面必须多一个 ' 让它按文本解析
    assert f"'{value}" in csv_text or csv_text.count("'") >= 1
    assert f"\n{value}" not in csv_text


def test_xlsx_formula_cells_stay_text():
    from openpyxl import load_workbook

    content = to_xlsx([{"name": "=HYPERLINK(\"http://evil\")", "index": 1}])
    ws = load_workbook(io.BytesIO(content)).active
    cell = ws.cell(row=2, column=2)
    assert cell.data_type == "s", "以 = 开头的名单字段被写成了公式"
    assert cell.value.startswith("'")


def test_numeric_cells_stay_numeric():
    from openpyxl import load_workbook

    content = to_xlsx([{"name": "张三", "index": 7}])
    ws = load_workbook(io.BytesIO(content)).active
    assert ws.cell(row=2, column=1).value == 7


def test_text_export_is_one_block_per_person():
    rows = [
        {"name": "张三", "department": "生产中心", "link": "https://x.test/survey/t1"},
        {"name": "李四", "department": "", "link": "https://x.test/survey/t2"},
    ]
    text = to_text(rows, "员工调研").decode("utf-8")
    blocks = [b for b in text.strip().split("\n\n") if b]
    # 第一块是标题，后面每人一块
    assert blocks[0] == "【员工调研】填写链接清单"
    assert blocks[1] == "张三（生产中心）\nhttps://x.test/survey/t1"
    assert blocks[2] == "李四\nhttps://x.test/survey/t2"


def test_text_export_skips_participants_without_link():
    text = to_text([{"name": "王五", "department": "", "link": ""}], "").decode("utf-8")
    assert "王五" not in text


# ---------------------------------------------------------------------------
# 反向计分：不只在矩阵题生效
# ---------------------------------------------------------------------------

def test_reverse_scoring_applies_to_single_choice():
    questions = [{"id": "A1", "type": "single",
                  "options": [{"value": str(i), "label": str(i)} for i in range(1, 6)]}]
    scale = {"dimensions": [{"key": "D1", "name": "氛围", "questions": ["A1"],
                             "method": "mean", "reverse": ["A1"], "scale_max": 5}]}
    scored = score_response(questions, scale, {"A1": "2"})
    assert scored["dimensions"]["D1"] == 4.0  # 5 + 1 - 2


def test_non_reverse_single_choice_is_unchanged():
    questions = [{"id": "A1", "type": "single",
                  "options": [{"value": str(i), "label": str(i)} for i in range(1, 6)]}]
    scale = {"dimensions": [{"key": "D1", "name": "氛围", "questions": ["A1"],
                             "method": "mean", "reverse": [], "scale_max": 5}]}
    assert score_response(questions, scale, {"A1": "2"})["dimensions"]["D1"] == 2.0


# ---------------------------------------------------------------------------
# 矩阵题完成度：必须每行都选
# ---------------------------------------------------------------------------

def _matrix() -> dict:
    return {
        "id": "M1", "type": "matrix", "required": True,
        "rows": [{"value": "r1", "label": "收入"}, {"value": "r2", "label": "晋升"}],
        "columns": [{"value": str(i), "label": str(i)} for i in range(1, 6)],
    }


def test_matrix_partial_answer_counts_as_unanswered():
    answered, total = completion([_matrix()], [], {"M1": {"r1": "4"}})
    assert (answered, total) == (0, 1)


def test_matrix_complete_answer_counts_as_answered():
    answered, total = completion([_matrix()], [], {"M1": {"r1": "4", "r2": "5"}})
    assert (answered, total) == (1, 1)


# ---------------------------------------------------------------------------
# 上传：解压炸弹与行数上限
# ---------------------------------------------------------------------------

def _zip_with(entries: int = 1, payload: bytes = b"x" * 4096) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as archive:
        for i in range(entries):
            archive.writestr(f"word/part{i}.xml", payload)
    return buf.getvalue()


def test_zip_bomb_rejected_before_parsing():
    data = _zip_with(payload=b"0" * 200_000)
    with pytest.raises(ValueError, match="上限"):
        ensure_archive_within_limit(data, max_uncompressed=1000)


def test_too_many_archive_entries_rejected():
    with pytest.raises(ValueError, match="文件数"):
        ensure_archive_within_limit(_zip_with(entries=5), max_entries=2)


def test_non_zip_content_passes_through():
    ensure_archive_within_limit(b"plain csv content")


def test_roster_rejects_legacy_xls():
    with pytest.raises(ValueError, match=".xls"):
        parse_roster(b"\xd0\xcf\x11\xe0", "roster.xls")


def test_bounded_rows_aborts_instead_of_materialising():
    with pytest.raises(ValueError, match="分批导入"):
        _bounded_rows(iter([[i] for i in range(50)]), limit=5)


# ---------------------------------------------------------------------------
# 鉴权：公共填写路径放行，后台路径不放行
# ---------------------------------------------------------------------------

def test_public_fill_paths_bypass_auth():
    assert is_public_path("/api/v1/assessment/surveys/public/abc")
    assert is_public_path("/api/v1/assessment/surveys/public/abc/submit")
    assert is_public_path("/api/v1/assessment/surveys/public/a/share-token")
    assert is_public_path("/health")


def test_admin_paths_still_require_auth():
    assert not is_public_path("/api/v1/assessment/surveys/s1/participants")
    assert not is_public_path("/api/v1/assessment/surveys/s1/participants/export")
    assert not is_public_path("/api/v1/assessment/surveys/s1/send/email")
    # 前缀不能靠“public”这个子串命中，必须是完整路径段
    assert not is_public_path("/api/v1/assessment/surveys/s1/publicity")
