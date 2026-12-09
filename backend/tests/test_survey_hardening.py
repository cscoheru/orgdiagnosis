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
    compute_survey_stats,
    create_or_update_response,
    delete_survey,
    get_participant_by_token,
    list_participants,
    publish_survey,
    reopen_survey,
    unpublish_survey,
    update_survey,
    SurveyStructureLocked,
)
from app.middleware.auth import is_public_path  # noqa: E402
from app.services.survey.docx_parser import parse_docx  # noqa: E402
from app.services.survey.exporter import to_csv, to_text, to_xlsx  # noqa: E402
from app.services.survey.ops import apply_docx_import, check_questionnaire, grade_submission  # noqa: E402
from app.api.v1.survey_tools import _clean_identity, _safe_public_base_url  # noqa: E402
from app.services.survey.question_types import completion, validate_answers  # noqa: E402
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

    def delete_object(self, key):
        return self.store.pop(key, None) is not None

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


def test_new_submitted_response_gets_submitted_at(install):
    """匿名首次提交是「创建即 submitted」，不经过更新分支，也必须写提交时间。"""
    install(FakeSvc([]))
    result = create_or_update_response(
        survey_key="S1", project_id="proj", participant_key="anon_abc",
        participant_name="匿名", template="custom",
        answers={"A1": "4"}, status="submitted",
    )
    assert result["properties"]["status"] == "submitted"
    assert result["properties"]["started_at"]
    assert result["properties"]["submitted_at"]


def test_stats_count_anonymous_submissions_separately(install):
    """匿名问卷没有参与者，完成情况必须从作答记录里算。"""
    install(FakeSvc([
        _obj("r1", "Assessment_Response", survey_id="S1",
             participant_key="anon_a", status="submitted"),
        _obj("r2", "Assessment_Response", survey_id="S1",
             participant_key="anon_b", status="in_progress"),
        _obj("r3", "Assessment_Response", survey_id="S2",
             participant_key="anon_c", status="submitted"),
        _obj("p1", "Assessment_Participant", survey_id="S1",
             name="张三", status="invited"),
    ]))
    stats = compute_survey_stats("S1")
    assert stats["total"] == 1                    # 人头口径
    assert stats["submitted_responses"] == 1      # 作答口径，只算本问卷
    assert stats["anonymous_submitted"] == 1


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


def test_roster_rejects_malformed_xls():
    with pytest.raises(ValueError, match="xls"):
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


# ---------------------------------------------------------------------------
# 题组抬头：F9 不是题目，不能把导入/作答卡死
# ---------------------------------------------------------------------------

def _heading(qid: str = "F9") -> dict:
    return {"id": qid, "type": "single", "title": "片/战区负责人轮换与归属",
            "required": False, "is_group_heading": True, "options": []}


def _single(qid: str) -> dict:
    return {"id": qid, "type": "single", "title": qid, "required": True,
            "options": [{"value": "1", "label": "有"}, {"value": "2", "label": "无"}]}


def test_group_heading_passes_structure_check():
    assert check_questionnaire([_heading(), _single("F9a"), _single("F9b")], []) == []


def test_optionless_real_question_still_rejected():
    broken = {"id": "F10", "type": "single", "title": "没有选项的真题目", "options": []}
    errors = check_questionnaire([broken], [])
    assert any("[F10] 缺少选项" in e for e in errors)


def test_group_heading_excluded_from_completion():
    questions = [_heading(), _single("F9a")]
    # 只答子题：抬头不该拉低完成度
    assert completion(questions, [], {"F9a": "1"}) == (1, 1)


def test_group_heading_never_required_on_submit():
    errors = validate_answers([_heading(), _single("F9a")], [], {"F9a": "2"})
    assert errors == []


def test_parser_marks_group_heading_not_required():
    from docx import Document

    doc = Document()
    for line in [
        "S　甄别与分层（1 题）",
        "S1　您的岗位类别：1　片/战区负责人　2　职能",
        "F　激励与轮换（3 题）",
        "F9　片/战区负责人轮换与归属",
        "【片/战区负责人｜单选 + 条件单选｜对应RP3】",
        "F9a　近五年您是否经历过跨片区轮换：1　没有　2　1 次",
    ]:
        doc.add_paragraph(line)
    buf = io.BytesIO()
    doc.save(buf)

    parsed = parse_docx(buf.getvalue())
    by_id = {q["id"]: q for q in parsed.questions}
    assert by_id["F9"]["is_group_heading"] is True
    assert by_id["F9"]["required"] is False
    assert by_id["F9a"]["options"], "F9a 的选项不该被抬头吃掉"
    assert check_questionnaire(parsed.questions, parsed.sections) == []


def test_publish_rejects_broken_custom_structure(install):
    install(FakeSvc([_obj(
        "s1", "Assessment_Survey", status="draft", template="custom",
        questions=[{"id": "F10", "type": "single", "title": "缺选项", "options": []}],
        sections=[],
    )]))
    with pytest.raises(ValueError, match="缺少选项"):
        publish_survey("s1")


def test_publish_allows_group_heading(install):
    fake = install(FakeSvc([_obj(
        "s1", "Assessment_Survey", status="draft", template="custom",
        questions=[_heading(), _single("F9a")], sections=[],
    )]))
    result = publish_survey("s1")
    assert result["properties"]["status"] == "published"
    assert len(fake.writes) == 1


def test_publish_gate_is_not_keyed_on_template(install):
    """template 是可 PATCH 改写的普通字段，不能拿它当门禁开关。"""
    install(FakeSvc([_obj(
        "s1", "Assessment_Survey", status="draft", template="likert",
        questions=[{"id": "F10", "type": "single", "title": "缺选项", "options": []}],
        sections=[],
    )]))
    with pytest.raises(ValueError, match="缺少选项"):
        publish_survey("s1")


def test_structure_check_rejects_non_list_sections():
    # 畸形 sections 不能让发布接口 500
    assert check_questionnaire([_single("A1")], 5) == ["sections 必须是数组"]


def test_a1_is_not_a_heading_for_a10():
    """A1 与 A10 同时存在时，A1 是真题目，不能被前缀规则吞成抬头。"""
    from docx import Document

    doc = Document()
    for line in [
        "A　现行激励（2 题）",
        "A1　请描述您所在岗位的目标下达方式",
        "A10　对当前激励方案的满意度：1　满意　2　不满意",
    ]:
        doc.add_paragraph(line)
    buf = io.BytesIO()
    doc.save(buf)

    parsed = parse_docx(buf.getvalue())
    by_id = {q["id"]: q for q in parsed.questions}
    assert by_id["A1"]["is_group_heading"] is False
    # 缺选项必须留成告警，而不是被静默当成抬头吞掉
    assert any("A1" in w and "未识别到选项" in w for w in parsed.warnings)


def test_scale_generator_skips_heading_matrix():
    from app.services.survey.scale_generator import generate_scale

    questions = [
        {"id": "A1", "type": "matrix", "is_group_heading": True, "section_id": "sec_A",
         "rows": [], "columns": []},
        _single("A10"),
    ]
    scale = generate_scale(questions, [{"id": "sec_A", "title": "激励"}])
    assert all("A1" not in dim["questions"] for dim in scale["dimensions"])


# ---------------------------------------------------------------------------
# 删除问卷：判据是「有没有作答」，不是 status
# ---------------------------------------------------------------------------

def test_delete_draft_survey(install):
    fake = install(FakeSvc([_obj("s1", "Assessment_Survey", status="draft")]))
    assert delete_survey("s1") is True
    assert "s1" not in fake.store


def test_delete_published_survey_without_responses(install):
    """误点发布后必须能撤回：status 改不回去，删除是唯一的退路。"""
    fake = install(FakeSvc([_obj("s1", "Assessment_Survey", status="published")]))
    assert delete_survey("s1") is True
    assert "s1" not in fake.store


def test_delete_closed_survey_without_responses(install):
    fake = install(FakeSvc([_obj("s1", "Assessment_Survey", status="closed")]))
    assert delete_survey("s1") is True
    assert "s1" not in fake.store


def test_delete_survey_with_responses_rejected(install):
    install(FakeSvc([
        _obj("s1", "Assessment_Survey", status="published"),
        _obj("r1", "Assessment_Response", survey_id="s1", status="submitted", answers={"A1": "1"}),
    ]))
    with pytest.raises(ValueError, match="1 份作答"):
        delete_survey("s1")


def test_delete_survey_with_in_progress_response_rejected(install):
    """没提交也算「在填」：删掉等于让填答人手里的链接当场失效。

    删除判据是「有没有收到作答」而不是「有没有提交」，这一条锁的是判据本身。
    """
    fake = install(FakeSvc([
        _obj("s1", "Assessment_Survey", status="published"),
        _obj("r1", "Assessment_Response", survey_id="s1", status="in_progress", answers={"A1": "1"}),
    ]))
    with pytest.raises(ValueError, match="1 份作答"):
        delete_survey("s1")
    assert "s1" in fake.store


def test_delete_survey_rejects_non_survey_key(install):
    """接口 key 来自路径，可以是任何对象的 _key。

    不校验类型的话，传一份作答的 key 进来就会绕过「有作答不许删」的守卫，把作答硬删掉。
    """
    fake = install(FakeSvc([
        _obj("r1", "Assessment_Response", survey_id="s1", status="submitted", answers={"A1": "1"}),
    ]))
    with pytest.raises(ValueError, match="不是问卷"):
        delete_survey("r1")
    assert "r1" in fake.store, "作答不能被问卷接口删掉"


def test_delete_survey_removes_its_roster(install):
    """零作答的名单只是待发出的链接，问卷删了它们就永远指向 404。"""
    fake = install(FakeSvc([
        _obj("s1", "Assessment_Survey", status="published"),
        _obj("p1", "Assessment_Participant", survey_id="s1", invite_token="t1"),
        _obj("p2", "Assessment_Participant", survey_id="s1", invite_token="t2"),
        _obj("p3", "Assessment_Participant", survey_id="other", invite_token="t3"),
    ]))
    assert delete_survey("s1") is True
    assert "p1" not in fake.store and "p2" not in fake.store
    assert "p3" in fake.store, "别的问卷的名单不能被一起删掉"


# ---------------------------------------------------------------------------
# 题号显示方式：只影响排版，绝不动题目 id
# ---------------------------------------------------------------------------

def test_update_survey_rejects_unknown_numbering(install):
    install(FakeSvc([_obj("s1", "Assessment_Survey", status="draft")]))
    with pytest.raises(ValueError, match="sequential"):
        update_survey("s1", {"numbering": "roman"})


def _minimal_import_payload(**extra) -> dict:
    return {"questions": [_single("A1")], "sections": [], "title": "题号测试", **extra}


def test_import_persists_numbering(install):
    fake = install(FakeSvc([_obj("s1", "Assessment_Survey", status="draft", template="custom")]))
    apply_docx_import("s1", _minimal_import_payload(numbering="original"))
    props = fake.store["s1"]["properties"]
    assert props["numbering"] == "original"
    # 题号只是显示口径：题目 id 一个都不能变，否则条件跳转和已有作答全断
    assert [q["id"] for q in props["questions"]] == ["A1"]


def test_import_rejects_bad_numbering(install):
    install(FakeSvc([_obj("s1", "Assessment_Survey", status="draft", template="custom")]))
    with pytest.raises(ValueError, match="sequential"):
        apply_docx_import("s1", _minimal_import_payload(numbering="roman"))


# ---------------------------------------------------------------------------
# 条件隐藏题不计分 / 对外链接与匿名身份净化
# ---------------------------------------------------------------------------

def test_hidden_answers_are_dropped_before_scoring():
    """先答分支题、再改门控题把它藏掉，隐藏答案不能继续参与计分。"""
    questions = [
        {"id": "Q1", "type": "single", "title": "是否带团队", "required": True,
         "options": [{"value": "1", "label": "是"}, {"value": "2", "label": "否"}]},
        {"id": "Q2", "type": "single", "title": "团队规模", "required": False,
         "options": [{"value": "1", "label": "小"}, {"value": "2", "label": "大"}],
         "condition": {"question_id": "Q1", "op": "in", "values": ["1"]}},
    ]
    grade = grade_submission(questions, [], None, {"Q1": "2", "Q2": "2"})
    assert grade["errors"] == []
    assert grade["answers"] == {"Q1": "2"}


def test_public_base_url_rejects_unsafe_values():
    assert _safe_public_base_url("https://s.example.com") == "https://s.example.com"
    assert _safe_public_base_url("s.example.com") == "https://s.example.com"
    assert _safe_public_base_url("javascript:alert(1)") is None
    assert _safe_public_base_url("ftp://example.com") is None
    assert _safe_public_base_url("https://evil.com\r\nX-Injected: 1") is None
    assert _safe_public_base_url("https://user:pass@example.com") is None


def test_clean_identity_keeps_only_declared_scalars():
    specs = [
        {"id": "dept", "options": ["销售部", "生产部"]},
        {"id": "name"},
    ]
    assert _clean_identity(
        {"dept": "销售部", "name": {"x": 1}, "phone": "13800000000"},
        specs,
    ) == {"dept": "销售部"}
    assert _clean_identity({"dept": "未知部门"}, specs) == {}


def test_response_meta_model_declares_submitted_at():
    """白名单会静默丢弃未声明字段：删掉声明时这条测试必须先红。"""
    from scripts.seed_meta_models import META_MODELS

    response = next(m for m in META_MODELS if m["model_key"] == "Assessment_Response")
    fields = {f["field_name"] for f in response["fields"]}
    assert "submitted_at" in fields


def test_chained_conditions_drop_downstream_answers():
    """Q1 隐藏 Q2 后，依赖 Q2 的 Q3 也必须一起视为不可见。"""
    questions = [
        {"id": "Q1", "type": "single", "title": "带团队", "required": True,
         "options": [{"value": "1", "label": "是"}, {"value": "2", "label": "否"}]},
        {"id": "Q2", "type": "single", "title": "团队规模", "required": False,
         "options": [{"value": "1", "label": "小"}, {"value": "2", "label": "大"}],
         "condition": {"question_id": "Q1", "op": "in", "values": ["1"]}},
        {"id": "Q3", "type": "single", "title": "管理年限", "required": False,
         "options": [{"value": "1", "label": "短"}, {"value": "2", "label": "长"}],
         "condition": {"question_id": "Q2", "op": "answered"}},
    ]
    grade = grade_submission(questions, [], None, {"Q1": "2", "Q2": "2", "Q3": "2"})
    assert grade["answers"] == {"Q1": "2"}


def test_stats_group_by_zone(install):
    """署名按名单部门分组，匿名按「所在片区」填空题分组。"""
    install(FakeSvc([
        _obj("s1", "Assessment_Survey", questions=[
            {"id": "S1", "type": "single", "title": "岗位"},
            {"id": "S1a", "type": "text", "title": "您所在的片区是"},
        ]),
        _obj("p1", "Assessment_Participant", survey_id="s1", name="张三",
             department="泸州片区", status="completed"),
        _obj("p2", "Assessment_Participant", survey_id="s1", name="李四",
             department="泸州片区", status="invited"),
        _obj("p3", "Assessment_Participant", survey_id="s1", name="王五",
             department="成都片区", status="completed"),
        _obj("r1", "Assessment_Response", survey_id="s1", participant_key="anon_a",
             status="submitted", answers={"S1a": "重庆片区"}),
        _obj("r2", "Assessment_Response", survey_id="s1", participant_key="p1",
             status="submitted", answers={}),
    ]))
    stats = compute_survey_stats("s1")
    assert stats["zone_question_id"] == "S1a"
    assert stats["by_zone"]["泸州片区"] == {"submitted": 1, "total": 2, "completed": 1}
    assert stats["by_zone"]["成都片区"] == {"submitted": 0, "total": 1, "completed": 1}
    assert stats["by_zone"]["重庆片区"] == {"submitted": 1, "total": 0, "completed": 0}


def test_stats_breakdown_by_single_question(install):
    """S1 这类单选题要能按选项实时计数，供「按人群看完成进度」。"""
    install(FakeSvc([
        _obj("s1", "Assessment_Survey",
             questions=[{
                 "id": "S1", "type": "single", "title": "岗位类别",
                 "options": [
                     {"value": "1", "label": "总经理/片区经理"},
                     {"value": "2", "label": "城市经理"},
                     {"value": "3", "label": "区县主管"},
                 ],
             }],
             scoring_model={"segments": [{"by": "S1", "groups": {"业务": ["1"]}}]}),
        _obj("r1", "Assessment_Response", survey_id="s1", participant_key="anon_a",
             status="submitted", answers={"S1": "1"},
             submitted_at="2026-12-08T09:00:00"),
        _obj("r2", "Assessment_Response", survey_id="s1", participant_key="anon_b",
             status="submitted", answers={"S1": "3"},
             submitted_at="2026-12-08T10:00:00"),
        _obj("r3", "Assessment_Response", survey_id="s1", participant_key="anon_c",
             status="submitted", answers={}, submitted_at="2026-12-09T08:00:00"),
        # 未提交的草稿不能进统计：否则「完成人数」会被中途退出的人虚增。
        _obj("r4", "Assessment_Response", survey_id="s1", participant_key="anon_d",
             status="in_progress", answers={"S1": "2"}),
    ]))
    stats = compute_survey_stats("s1")
    assert stats["segment_question_id"] == "S1"
    breakdown = stats["by_question"]["S1"]
    assert breakdown["total"] == 3
    assert [o["count"] for o in breakdown["options"]] == [1, 0, 1]
    assert breakdown["unanswered"] == 1
    assert stats["by_day"] == {"2026-12-08": 2, "2026-12-09": 1}


def test_stats_by_day_falls_back_to_started_at(install):
    """早期作答缺 submitted_at 时按开始日期归档，每日合计要等于已提交总数。"""
    install(FakeSvc([
        _obj("s1", "Assessment_Survey", questions=[]),
        # 历史数据：提交了，但当时还没写 submitted_at 字段。
        _obj("r1", "Assessment_Response", survey_id="s1", participant_key="anon_a",
             status="submitted", answers={}, submitted_at=None,
             started_at="2026-11-28T10:21:20"),
        _obj("r2", "Assessment_Response", survey_id="s1", participant_key="anon_b",
             status="submitted", answers={}, submitted_at="2026-12-08T09:00:00",
             started_at="2026-12-08T08:00:00"),
    ]))
    stats = compute_survey_stats("s1")
    assert stats["by_day"] == {"2026-11-28": 1, "2026-12-08": 1}
    assert sum(stats["by_day"].values()) == stats["submitted_responses"]


def test_stats_duration_buckets(install):
    """答题时长按桶统计；没有有效计时的作答不能被当成 0 秒。"""
    install(FakeSvc([
        _obj("s1", "Assessment_Survey", questions=[
            {"id": "S1", "type": "single", "title": "岗位", "options": [{"value": "1", "label": "A"}]},
        ]),
        _obj("r1", "Assessment_Response", survey_id="s1", participant_key="anon_a",
             status="submitted", answers={}, duration_seconds=60),
        _obj("r2", "Assessment_Response", survey_id="s1", participant_key="anon_b",
             status="submitted", answers={}, duration_seconds=240),
        _obj("r3", "Assessment_Response", survey_id="s1", participant_key="anon_c",
             status="submitted", answers={}, duration_seconds=600),
        _obj("r4", "Assessment_Response", survey_id="s1", participant_key="anon_d",
             status="submitted", answers={}),
    ]))
    duration = compute_survey_stats("s1")["duration"]
    assert duration["n"] == 3
    assert duration["unknown"] == 1
    assert duration["median_seconds"] == 240
    assert {b["key"]: b["count"] for b in duration["buckets"]} == {
        "lt2": 1, "2to5": 1, "5to10": 0, "10to20": 1, "gt20": 0,
    }


def test_duration_seconds_clamped():
    """前端计时可被篡改：只接受 30 秒—4 小时，越界一律按未计时处理。"""
    from app.api.v1.survey_tools import _duration_seconds

    assert _duration_seconds(29) is None
    assert _duration_seconds(30) == 30
    assert _duration_seconds(4 * 3600) == 4 * 3600
    assert _duration_seconds(4 * 3600 + 1) is None
    assert _duration_seconds("120") is None
    assert _duration_seconds(True) is None
    assert _duration_seconds(None) is None


def test_response_meta_model_declares_duration_seconds():
    """白名单会静默丢弃未声明字段：删掉声明时这条测试必须先红。"""
    from scripts.seed_meta_models import META_MODELS

    response = next(m for m in META_MODELS if m["model_key"] == "Assessment_Response")
    fields = {f["field_name"] for f in response["fields"]}
    assert "duration_seconds" in fields


def test_multi_requires_at_least_two():
    """多选题默认至少 2 项；显式 min_select=1 可放宽。"""
    q = {"id": "M1", "type": "multi", "title": "多选", "required": True,
         "options": [{"value": "1", "label": "A"}, {"value": "2", "label": "B"},
                     {"value": "3", "label": "C"}]}
    assert validate_answers([q], [], {"M1": ["1"]})
    assert validate_answers([q], [], {"M1": ["1", "2"]}) == []
    relaxed = {**q, "min_select": 1}
    assert validate_answers([relaxed], [], {"M1": ["1"]}) == []


def test_find_response_by_participant(install):
    install(FakeSvc([
        _obj("r1", "Assessment_Response", survey_id="s1",
             participant_key="anon_dev1", status="submitted"),
    ]))
    from app.services.assessment_service import find_response_by_participant

    found = find_response_by_participant("s1", "anon_dev1")
    assert found and found["properties"]["status"] == "submitted"
    assert find_response_by_participant("s1", "anon_other") is None


def test_clone_survey_copies_structure_not_responses(install):
    fake = install(FakeSvc([
        _obj("s1", "Assessment_Survey", project_id="p", title="原问卷", status="published",
             share_token="tok", deadline="2026-01-01", anonymous=True,
             questions=[{"id": "Q1", "type": "single", "title": "题"}],
             sections=[{"id": "sec", "title": "节"}], scoring_model={"dimensions": []},
             numbering="original", collect_identity=[{"id": "dept", "label": "部门"}]),
        _obj("p1", "Assessment_Participant", survey_id="s1", name="张三"),
        _obj("r1", "Assessment_Response", survey_id="s1", status="submitted"),
    ]))
    from app.services.assessment_service import clone_survey

    cloned = clone_survey("s1")
    props = cloned["properties"]
    assert props["status"] == "draft"
    assert props["title"] == "原问卷（副本）"
    assert props["deadline"] is None
    assert "share_token" not in props
    assert props["questions"] == [{"id": "Q1", "type": "single", "title": "题"}]
    assert props["numbering"] == "original"
    # 参与者和作答一个都不复制
    assert len([o for o in fake.store.values() if o["model_key"] == "Assessment_Participant"]) == 1
    assert len([o for o in fake.store.values() if o["model_key"] == "Assessment_Response"]) == 1


def test_clone_survey_missing(install):
    import pytest as _pytest
    from app.services.assessment_service import clone_survey

    install(FakeSvc([]))
    with _pytest.raises(ValueError):
        clone_survey("nope")


def test_participant_meta_declares_level():
    """白名单会丢弃未声明字段：删掉 level 声明时这条必须先红。"""
    from scripts.seed_meta_models import META_MODELS

    participant = next(m for m in META_MODELS if m["model_key"] == "Assessment_Participant")
    fields = {f["field_name"] for f in participant["fields"]}
    assert "level" in fields


def test_reopen_closed_survey(install):
    fake = install(FakeSvc([
        _obj("s1", "Assessment_Survey", status="closed", closed_at="2026-11-01"),
    ]))
    obj = reopen_survey("s1")
    props = fake.store["s1"]["properties"]
    assert props["status"] == "published"
    assert "closed_at" not in props
    assert obj is not None


def test_published_survey_structure_is_locked(install):
    """发布后改题会让在线填答与已收作答处在两个版本，必须挡在写库口。"""
    install(FakeSvc([_obj(
        "s1", "Assessment_Survey", status="published", template="custom",
        questions=[_single("A1")], sections=[],
    )]))
    with pytest.raises(SurveyStructureLocked):
        update_survey("s1", {"questions": [_single("A1"), _single("A2")]})
    with pytest.raises(SurveyStructureLocked):
        update_survey("s1", {"scoring_model": {"version": 2}})


def test_published_survey_metadata_still_editable(install):
    """只锁结构：标题、截止时间这类不改作答语义的字段仍可更新。"""
    fake = install(FakeSvc([_obj(
        "s1", "Assessment_Survey", status="published", template="custom",
        questions=[_single("A1")], sections=[], title="旧标题",
    )]))
    update_survey("s1", {"title": "新标题"})
    assert fake.store["s1"]["properties"]["title"] == "新标题"


def test_unpublish_unlocks_structure_and_allows_republish(install):
    fake = install(FakeSvc([_obj(
        "s1", "Assessment_Survey", status="published", template="custom",
        questions=[_single("A1")], sections=[], published_at="2026-11-01",
    )]))
    unpublish_survey("s1")
    props = fake.store["s1"]["properties"]
    assert props["status"] == "draft"
    assert "published_at" not in props

    # 回到草稿后可以改结构，再发布；已收作答不在这个测试范围，由版本指纹兜底
    update_survey("s1", {"questions": [_single("A1"), _single("A2")]})
    assert len(fake.store["s1"]["properties"]["questions"]) == 2
    assert publish_survey("s1")["properties"]["status"] == "published"


def test_unpublish_closed_survey_clears_closed_at(install):
    fake = install(FakeSvc([
        _obj("s1", "Assessment_Survey", status="closed", closed_at="2026-11-01"),
    ]))
    unpublish_survey("s1")
    props = fake.store["s1"]["properties"]
    assert props["status"] == "draft"
    assert "closed_at" not in props


def test_confirm_roster_does_not_shadow_survey_key(monkeypatch):
    """extra 字段循环变量不能覆盖路径里的 survey key（曾导致 survey_id='排名'）。"""
    from app.api.v1 import survey_tools
    from app.services import assessment_service as svc

    captured: dict = {}
    monkeypatch.setattr(svc, "get_survey", lambda key: {"properties": {"project_id": "p"}})

    def fake_add(survey_key, project_id, rows):
        captured["survey_key"] = survey_key
        captured["rows"] = rows
        return rows

    monkeypatch.setattr(svc, "add_participant_rows", fake_add)

    result = survey_tools.api_confirm_roster("S1", {
        "rows": [{"name": "张三", "extra": {"城市": "枣庄", "排名": "1"}}],
    })
    assert captured["survey_key"] == "S1"
    assert result["created"] == 1
    assert captured["rows"][0]["extra"] == {"城市": "枣庄", "排名": "1"}


# ---------------------------------------------------------------------------
# 匿名共享链接的访问口令
# ---------------------------------------------------------------------------

def test_access_code_hash_roundtrip():
    from app.services.survey import ops

    stored = ops.hash_access_code("泸州特曲2026")
    assert stored.startswith("pbkdf2_sha256$")
    assert "泸州特曲2026" not in stored          # 明文口令不落库
    assert ops.verify_access_code(stored, "泸州特曲2026")
    assert ops.verify_access_code(stored, "  泸州特曲2026  ")  # 粘贴带空格不算错
    assert not ops.verify_access_code(stored, "泸州特曲2025")
    assert not ops.verify_access_code(stored, "")
    assert not ops.verify_access_code(stored, None)


def test_access_code_is_salted():
    from app.services.survey import ops

    # 同口令两次哈希必须不同：否则拿到库就能用彩虹表反推一批问卷的口令
    assert ops.hash_access_code("same") != ops.hash_access_code("same")


def test_no_access_code_means_open():
    from app.services.survey import ops

    assert ops.verify_access_code("", "随便填")
    assert ops.verify_access_code(None, None)
    assert not ops.requires_access_code({})
    assert not ops.requires_access_code({"access_code_hash": ""})
    assert ops.requires_access_code({"access_code_hash": ops.hash_access_code("x")})


def test_corrupt_access_code_hash_fails_closed():
    from app.services.survey import ops

    # 库里存了脏数据时宁可把填答人挡在门外，也不要静默变成「没有口令」
    for stored in ("md5$1$aa$bb", "pbkdf2_sha256$notanint$aa$bb", "garbage", "a$b$c"):
        assert not ops.verify_access_code(stored, "x"), stored


def test_set_access_code_validates_and_clears(install):
    from app.services.survey import ops

    fake = install(FakeSvc([
        _obj("s1", "Assessment_Survey", questions=[_single("A1")], status="draft"),
    ]))
    with pytest.raises(ValueError):
        ops.set_access_code("s1", "x" * 65)

    ops.set_access_code("s1", "  口令  ")
    props = fake.store["s1"]["properties"]
    assert ops.requires_access_code(props)
    assert ops.verify_access_code(props["access_code_hash"], "口令")

    ops.set_access_code("s1", "")
    assert fake.store["s1"]["properties"]["access_code_hash"] == ""
    assert not ops.requires_access_code(fake.store["s1"]["properties"])


def _anon_survey(**extra) -> dict:
    props = {
        "anonymous": True, "status": "published", "title": "测试问卷",
        "description": "卷首说明", "questions": [_single("A1")],
        "sections": [], "collect_identity": [],
    }
    props.update(extra)
    return {"_key": "s1", "model_key": "Assessment_Survey", "properties": props}


def test_anonymous_get_withholds_questions_until_code_matches(monkeypatch):
    from app.api.v1 import survey_tools
    from app.services.survey import ops

    monkeypatch.setattr(survey_tools.limiter, "enabled", False)
    monkeypatch.setattr(survey_tools.ops, "find_survey_by_share_token",
                        lambda token: _anon_survey(access_code_hash=ops.hash_access_code("特曲2026")))

    locked = survey_tools.api_anonymous_get(request=None, share_token="t",
                                                device_id=None, access_code=None, x_access_code=None)
    assert locked["requires_code"] is True
    # 题目、章节、身份字段、卷首说明一个都不给——否则前端缓存下来口令就形同虚设
    assert locked["questions"] == [] and locked["sections"] == []
    assert locked["collect_identity"] == []
    assert locked["survey"]["description"] == ""
    assert locked["survey"]["title"] == "测试问卷"   # 标题要留着，口令页才知道自己在填什么

    wrong = survey_tools.api_anonymous_get(request=None, share_token="t",
                                               device_id=None, access_code=None, x_access_code="猜的")
    assert wrong["requires_code"] is True and wrong["questions"] == []

    opened = survey_tools.api_anonymous_get(request=None, share_token="t",
                                                device_id=None, access_code=None, x_access_code="特曲2026")
    assert opened["requires_code"] is False
    assert [q["id"] for q in opened["questions"]] == ["A1"]
    assert opened["survey"]["description"] == "卷首说明"


def test_anonymous_get_without_code_setting_is_open(monkeypatch):
    from app.api.v1 import survey_tools

    monkeypatch.setattr(survey_tools.limiter, "enabled", False)
    monkeypatch.setattr(survey_tools.ops, "find_survey_by_share_token",
                        lambda token: _anon_survey())

    result = survey_tools.api_anonymous_get(request=None, share_token="t",
                                             device_id=None, access_code=None, x_access_code=None)
    assert result["requires_code"] is False
    assert [q["id"] for q in result["questions"]] == ["A1"]


def test_anonymous_submit_rechecks_code(monkeypatch):
    from fastapi import HTTPException

    from app.api.v1 import survey_tools
    from app.services.survey import ops

    monkeypatch.setattr(survey_tools.limiter, "enabled", False)
    monkeypatch.setattr(survey_tools.ops, "find_survey_by_share_token",
                        lambda token: _anon_survey(access_code_hash=ops.hash_access_code("特曲2026")))

    # 只卡读取是不够的：拿到 share_token 的人直接 POST 就能绕过
    for header_code, body_code in ((None, None), ("猜的", None), (None, "猜的")):
        data = {"answers": {"A1": "1"}}
        if body_code:
            data["access_code"] = body_code
        with pytest.raises(HTTPException) as exc:
            survey_tools.api_anonymous_submit(request=None, share_token="t",
                                              data=data, x_access_code=header_code)
        assert exc.value.status_code == 403


def test_anonymous_get_reports_finished_device_before_asking_for_code(monkeypatch):
    """做完问卷的人再扫码，应该直接看到「已完成」，而不是又被要一次口令。

    设备是否交过卷，必须在口令门之前判断：口令存在填答人的浏览器里，
    关了浏览器/清了缓存就没了，只有服务端这条作答记录是可靠的。
    """
    from app.api.v1 import survey_tools
    from app.services import assessment_service
    from app.services.survey import ops

    monkeypatch.setattr(survey_tools.limiter, "enabled", False)
    monkeypatch.setattr(survey_tools.ops, "find_survey_by_share_token",
                        lambda token: _anon_survey(access_code_hash=ops.hash_access_code("特曲2026")))

    seen = {}

    def fake_find(survey_key, participant_key):
        seen["args"] = (survey_key, participant_key)
        return {"properties": {"status": "submitted"}}

    monkeypatch.setattr(assessment_service, "find_response_by_participant", fake_find)

    locked = survey_tools.api_anonymous_get(request=None, share_token="t",
                                            device_id="device-abcdef12", access_code=None,
                                            x_access_code=None)
    assert locked["requires_code"] is True
    assert locked["already_submitted"] is True
    # 仍然不下发题目：交没交卷和能不能看题是两件事
    assert locked["questions"] == [] and locked["sections"] == []
    assert seen["args"] == ("s1", "anon_device-abcdef12")
