"""
人才测评 API

OPI职业个性测评 + STAR行为面谈四四五评估 + PPTX报告生成
"""

from fastapi import APIRouter, Query, HTTPException
from typing import Optional

from app.kernel.database import get_db
from app.models.kernel.meta_model import ObjectUpdate
from app.services.assessment_service import (
    load_opi_questions,
    analyze_opi,
    extract_star,
    extract_star_for_case,
    score_four_five,
    assemble_report_slides,
    generate_profile_report,
    generate_competency_report,
    # Survey management
    create_survey, get_survey, list_surveys, update_survey,
    clone_survey, SurveyStructureLocked,
    publish_survey, close_survey, reopen_survey, unpublish_survey, delete_survey,
    add_participants, list_participants, get_participant_by_token,
    get_participant,
    delete_participant,
    create_or_update_response, submit_response_opi,
    get_response, list_responses,
    compute_survey_stats,
)

router = APIRouter(tags=["人才测评"])


# ──────────────────────────────────────────────
# OPI
# ──────────────────────────────────────────────

@router.get("/assessment/opi/questions", summary="获取OPI问卷")
def get_opi_questions():
    data = load_opi_questions()
    return {"total": data["total_questions"], "questions": data["questions"]}


@router.post("/assessment/opi/submit", summary="提交OPI作答并评分")
def submit_opi(data: dict):
    """Legacy entry point kept for the old client; delegates to the same
    scoring + persistence path as /opi/analyze so both store identical props."""
    project_id = data.get("project_id")
    employee_name = data.get("employee_name")
    responses = data.get("responses", {})

    if not project_id or not employee_name:
        raise HTTPException(400, "project_id and employee_name required")
    if not isinstance(responses, dict):
        raise HTTPException(422, "responses 必须是 {题号: {most, least}} 结构")

    obj, result = _persist_opi_profile(project_id, employee_name, responses)
    return {"profile": obj, "scores": result}


def _persist_opi_profile(project_id: str, employee_name: str, responses: dict):
    """Score an OPI submission and store it as an OPI_Profile object.

    Single source of truth for the OPI props shape: /opi/submit used to build a
    narrower dict than /opi/analyze and read a key score_opi() never returns.
    """
    from app.services.kernel.object_service import ObjectService
    from app.models.kernel.meta_model import ObjectCreate

    questions_data = load_opi_questions()
    questions = questions_data["questions"]

    try:
        result = analyze_opi(responses, questions)
    except (ValueError, KeyError, TypeError) as exc:
        raise HTTPException(422, f"作答数据无法解析：{exc}") from exc

    svc = ObjectService(get_db())
    props = {
        "project_id": project_id,
        "employee_name": employee_name,
        "status": "completed",
        "responses": responses,
        "dimension_scores": result["dimension_scores"],
        "positive_scores": result["positive_scores"],
        "negative_scores": result["negative_scores"],
        "consistency": result["consistency"],
        "converted_scores": result["converted_scores"],
        "normalized_scores": result["converted_scores"],
        "ts_category_score": result["ts_category"],
        "fe_category_score": result["fe_category"],
        "rp_category_score": result["rp_category"],
        "completed_at": __import__("datetime").datetime.utcnow().isoformat(),
    }

    obj = svc.create_object(ObjectCreate(model_key="OPI_Profile", properties=props))
    return obj, result


@router.post("/assessment/opi/analyze", summary="提交OPI作答：评分+一致性统计+TANH转化")
def analyze_opi_endpoint(data: dict):
    project_id = data.get("project_id")
    employee_name = data.get("employee_name")
    responses = data.get("responses", {})

    if not project_id or not employee_name:
        raise HTTPException(400, "project_id and employee_name required")
    if not isinstance(responses, dict):
        raise HTTPException(422, "responses 必须是 {题号: {most, least}} 结构")

    obj, result = _persist_opi_profile(project_id, employee_name, responses)
    return {"profile": obj, "analysis": result}


@router.get("/assessment/opi/profiles", summary="列出OPI档案")
def list_opi_profiles(project_id: str = Query(...)):
    from app.services.kernel.object_service import ObjectService
    from app.services.assessment_service import _iter_objects
    svc = ObjectService(get_db())
    filtered = [
        p for p in _iter_objects(svc, "OPI_Profile")
        if p.get("properties", {}).get("project_id") == project_id
    ]
    return {"items": filtered, "total": len(filtered)}


@router.post("/assessment/opi/report", summary="生成OPI报告(Profile/能力报告)")
def generate_opi_report(data: dict):
    profile_key = data.get("profile_key")
    report_types = data.get("report_types", ["profile"])

    if not profile_key:
        raise HTTPException(400, "profile_key required")

    from app.services.kernel.object_service import ObjectService
    db = get_db()
    svc = ObjectService(db)
    obj = svc.get_object(profile_key)
    if not obj:
        raise HTTPException(404, "Profile not found")

    props = obj.get("properties", {})
    converted = props.get("converted_scores", {})
    consistency = props.get("consistency", {})

    if not converted:
        # Fallback: re-compute from raw scores if converted not stored
        raise HTTPException(400, "Profile has no converted scores. Submit via /opi/analyze first.")

    reports = {}
    for rt in report_types:
        if rt == "profile":
            reports["profile"] = generate_profile_report(converted, consistency)
        elif rt in ("universal", "sales", "leadership"):
            reports[rt] = generate_competency_report(converted, rt)

    return {"profile_key": profile_key, "employee_name": props.get("employee_name", ""), "reports": reports}


# ──────────────────────────────────────────────
# STAR
# ──────────────────────────────────────────────

@router.post("/assessment/star/create", summary="创建STAR评估记录")
def star_create(data: dict):
    project_id = data.get("project_id")
    employee_name = data.get("employee_name", "")
    if not project_id or not employee_name:
        raise HTTPException(400, "project_id and employee_name required")

    from app.services.kernel.object_service import ObjectService
    from app.models.kernel.meta_model import ObjectCreate

    db = get_db()
    svc = ObjectService(db)
    props = {
        "project_id": project_id,
        "employee_name": employee_name,
        "department": data.get("department", ""),
        "position": data.get("position", ""),
        "initial_level": data.get("initial_level", ""),
        "status": "extracting",
        "star_cases": [],
    }
    obj = svc.create_object(ObjectCreate(model_key="STAR_Assessment", properties=props))
    return {"assessment": obj}


@router.post("/assessment/star/{key}/extract-case", summary="AI提取单个STAR案例")
async def star_extract_case(key: str, data: dict):
    transcript_text = data.get("transcript_text", "")
    if not transcript_text.strip():
        raise HTTPException(400, "transcript_text required")

    case_result = await extract_star_for_case(transcript_text)

    case_result["title"] = data.get("title", f"案例{len(case_result)}")
    case_result["transcript_text"] = transcript_text
    case_result["selected_for_report"] = True

    from app.services.kernel.object_service import ObjectService
    db = get_db()
    svc = ObjectService(db)
    existing = svc.get_object(key)
    if not existing:
        raise HTTPException(404, "Assessment not found")

    props = existing.get("properties", {})
    cases = props.get("star_cases", [])

    if not case_result.get("title") or case_result["title"] == f"案例{len(case_result)}":
        case_result["title"] = f"案例{len(cases) + 1}"

    cases.append(case_result)
    props["star_cases"] = cases
    props["status"] = "review"

    svc._object_repo.update(key, {"properties": props})
    updated = svc.get_object(key)
    return {"assessment": updated, "case": case_result}


@router.patch("/assessment/star/{key}/case/{case_id}", summary="修改单个案例")
def star_update_case(key: str, case_id: str, data: dict):
    from app.services.kernel.object_service import ObjectService
    db = get_db()
    svc = ObjectService(db)
    existing = svc.get_object(key)
    if not existing:
        raise HTTPException(404, "Assessment not found")

    props = existing.get("properties", {})
    cases = props.get("star_cases", [])
    found = False
    for c in cases:
        if c.get("id") == case_id:
            if "star_elements" in data:
                c["star_elements"] = data["star_elements"]
            if "title" in data:
                c["title"] = data["title"]
            if "selected_for_report" in data:
                c["selected_for_report"] = data["selected_for_report"]
            found = True
            break
    if not found:
        raise HTTPException(404, "Case not found")

    props["star_cases"] = cases
    svc._object_repo.update(key, {"properties": props})
    updated = svc.get_object(key)
    return {"assessment": updated}


@router.delete("/assessment/star/{key}/case/{case_id}", summary="删除单个案例")
def star_delete_case(key: str, case_id: str):
    from app.services.kernel.object_service import ObjectService
    db = get_db()
    svc = ObjectService(db)
    existing = svc.get_object(key)
    if not existing:
        raise HTTPException(404, "Assessment not found")

    props = existing.get("properties", {})
    cases = props.get("star_cases", [])
    props["star_cases"] = [c for c in cases if c.get("id") != case_id]

    svc._object_repo.update(key, {"properties": props})
    updated = svc.get_object(key)
    return {"assessment": updated, "deleted_case_id": case_id}


# Legacy endpoint kept for backward compatibility
@router.post("/assessment/star/extract", summary="AI提取STAR要素(旧版)")
async def star_extract_legacy(data: dict):
    project_id = data.get("project_id")
    employee_name = data.get("employee_name", "")
    transcript_text = data.get("transcript_text", "")

    if not project_id or not transcript_text:
        raise HTTPException(400, "project_id and transcript_text required")

    star = await extract_star(transcript_text)

    from app.services.kernel.object_service import ObjectService
    from app.models.kernel.meta_model import ObjectCreate

    db = get_db()
    svc = ObjectService(db)
    import uuid
    props = {
        "project_id": project_id,
        "employee_name": employee_name,
        "department": data.get("department", ""),
        "position": data.get("position", ""),
        "initial_level": data.get("initial_level", ""),
        "status": "review",
        "star_cases": [{
            "id": str(uuid.uuid4())[:8],
            "title": "案例1",
            "transcript_text": transcript_text,
            "star_elements": star,
            "selected_for_report": True,
        }],
    }
    obj = svc.create_object(ObjectCreate(model_key="STAR_Assessment", properties=props))
    return {"assessment": obj}


@router.patch("/assessment/star/{key}/review", summary="顾问修改STAR元素")
def star_review(key: str, data: dict):
    from app.services.kernel.object_service import ObjectService
    db = get_db()
    svc = ObjectService(db)

    existing = svc.get_object(key)
    if not existing:
        raise HTTPException(404, "Assessment not found")

    props = existing.get("properties", {})
    props["star_elements"] = data.get("star_elements", props.get("star_elements", {}))

    updated = svc.update_object(key, ObjectUpdate(properties=props))
    return {"assessment": updated}


@router.post("/assessment/star/{key}/score", summary="AI四四五评分")
async def star_score(key: str):
    from app.services.kernel.object_service import ObjectService
    db = get_db()
    svc = ObjectService(db)

    existing = svc.get_object(key)
    if not existing:
        raise HTTPException(404, "Assessment not found")

    props = existing.get("properties", {})
    star_elements = props.get("star_elements") or {}
    # 新流程把 STAR 拆成多个 star_cases；评分要读案例，否则永远 400。
    cases = props.get("star_cases") or []
    if cases:
        star_elements = {}
        for index, case in enumerate(cases, start=1):
            if not isinstance(case, dict) or not case.get("selected_for_report", True):
                continue
            star_elements[case.get("title") or f"案例{index}"] = case.get("star_elements") or {}
    employee_name = props.get("employee_name", "")
    position = props.get("position", "")

    if not star_elements:
        raise HTTPException(400, "STAR elements not found, run extract first")

    scoring = await score_four_five(star_elements, employee_name, position)

    props.update({
        "status": "scored",
        "management_level": scoring.get("management_level", ""),
        "management_capabilities": scoring.get("management_capabilities", {}),
        "potential_qualities": scoring.get("potential_qualities", {}),
        "talent_type": scoring.get("talent_type", ""),
        "position_match": scoring.get("position_match", ""),
        "competency_level": scoring.get("competency_level", ""),
        "evaluation_opinion": scoring.get("evaluation_opinion", ""),
        "deployment_suggestion": scoring.get("deployment_suggestion", ""),
        "scored_at": __import__("datetime").datetime.utcnow().isoformat(),
    })

    updated = svc.update_object(key, ObjectUpdate(properties=props))
    return {"assessment": updated, "scoring": scoring}


@router.get("/assessment/star/assessments", summary="列出STAR评估")
def list_star_assessments(project_id: str = Query(...)):
    from app.services.kernel.object_service import ObjectService
    from app.services.assessment_service import _iter_objects
    svc = ObjectService(get_db())
    filtered = [
        a for a in _iter_objects(svc, "STAR_Assessment")
        if a.get("properties", {}).get("project_id") == project_id
    ]
    return {"items": filtered, "total": len(filtered)}


@router.get("/assessment/star/{key}", summary="获取单个STAR评估")
def get_star_assessment(key: str):
    from app.services.kernel.object_service import ObjectService

    obj = ObjectService(get_db()).get_object(key)
    if not obj or obj.get("model_key") != "STAR_Assessment":
        raise HTTPException(404, "Assessment not found")
    return {"assessment": obj}


# ──────────────────────────────────────────────
# Session & Report
# ──────────────────────────────────────────────

@router.post("/assessment/sessions", summary="创建测评会话")
def create_session(data: dict):
    from app.services.kernel.object_service import ObjectService
    from app.models.kernel.meta_model import ObjectCreate
    db = get_db()
    svc = ObjectService(db)

    project_id = data.get("project_id")
    session_name = data.get("session_name")
    if not project_id or not session_name:
        raise HTTPException(400, "project_id and session_name required")

    props = {
        "project_id": project_id,
        "session_name": session_name,
        "status": "active",
        "opi_count": 0,
        "star_count": 0,
    }
    obj = svc.create_object(ObjectCreate(model_key="Assessment_Session", properties=props))
    return {"session": obj}


@router.get("/assessment/sessions", summary="列出测评会话")
def list_sessions(project_id: str = Query(...)):
    from app.services.kernel.object_service import ObjectService
    db = get_db()
    svc = ObjectService(db)
    items = svc.list_objects("Assessment_Session", limit=50)
    filtered = [s for s in items if s.get("properties", {}).get("project_id") == project_id]
    return {"items": filtered, "total": len(filtered)}


@router.get("/assessment/team-summary", summary="团队汇总统计")
def team_summary(project_id: str = Query(...), session_id: Optional[str] = None):
    from app.services.kernel.object_service import ObjectService
    db = get_db()
    svc = ObjectService(db)

    star_items = svc.list_objects("STAR_Assessment", limit=200)
    star_filtered = [a for a in star_items if a.get("properties", {}).get("project_id") == project_id]

    opi_items = svc.list_objects("OPI_Profile", limit=200)
    opi_filtered = [p for p in opi_items if p.get("properties", {}).get("project_id") == project_id]

    talent_dist = {}
    level_dist = {}
    for a in star_filtered:
        p = a.get("properties", {})
        if p.get("talent_type"):
            talent_dist[p["talent_type"]] = talent_dist.get(p["talent_type"], 0) + 1
        if p.get("management_level"):
            level_dist[p["management_level"]] = level_dist.get(p["management_level"], 0) + 1

    return {
        "star_count": len(star_filtered),
        "opi_count": len(opi_filtered),
        "talent_distribution": talent_dist,
        "level_distribution": level_dist,
    }


@router.post("/assessment/reports/generate", summary="生成PPTX报告")
async def generate_report(data: dict):
    from app.services.kernel.object_service import ObjectService
    db = get_db()
    svc = ObjectService(db)
    from app.models.kernel.meta_model import ObjectCreate

    project_id = data.get("project_id")
    session_id = data.get("session_id")
    client_name = data.get("client_name", "")

    star_items = svc.list_objects("STAR_Assessment", limit=200)
    star_filtered = [a for a in star_items if a.get("properties", {}).get("project_id") == project_id]

    opi_items = svc.list_objects("OPI_Profile", limit=200)
    opi_filtered = [p for p in opi_items if p.get("properties", {}).get("project_id") == project_id]

    session_obj = svc.get_object(session_id) if session_id else None
    session_name = session_obj.get("properties", {}).get("session_name", "") if session_obj else ""

    slides = assemble_report_slides(session_name, client_name, star_filtered, opi_filtered)

    try:
        from services.pptx_renderer_v2 import create_presentation_v2
        pptx_path = create_presentation_v2(
            slides=slides,
            report_id=f"assessment_{project_id}_{session_id or 'all'}",
            client_name=client_name,
            theme_id="blue_professional",
        )
    except Exception as e:
        raise HTTPException(500, f"PPTX generation failed: {e}")

    report_props = {
        "project_id": project_id,
        "session_id": session_id or "",
        "report_type": data.get("report_type", "full"),
        "client_name": client_name,
        "pptx_path": pptx_path,
        "status": "completed",
    }
    report_obj = svc.create_object(ObjectCreate(model_key="Assessment_Report", properties=report_props))

    return {"report": report_obj, "slide_count": len(slides), "pptx_path": pptx_path}


@router.get("/assessment/reports/{key}/status", summary="查询报告状态")
def report_status(key: str):
    from app.services.kernel.object_service import ObjectService
    db = get_db()
    svc = ObjectService(db)
    obj = svc.get_object(key)
    if not obj:
        raise HTTPException(404, "Report not found")
    return {"status": obj.get("properties", {}).get("status"), "pptx_path": obj.get("properties", {}).get("pptx_path")}


# ──────────────────────────────────────────────
# 问卷管理 Survey Management
# ──────────────────────────────────────────────

@router.post("/assessment/surveys", summary="创建问卷")
def api_create_survey(data: dict):
    project_id = data.get("project_id")
    title = data.get("title")
    template = data.get("template", "opi")
    if not project_id or not title:
        raise HTTPException(400, "project_id and title required")
    try:
        obj = create_survey(
            project_id=project_id,
            title=title,
            template=template,
            description=data.get("description", ""),
            anonymous=data.get("anonymous", False),
            deadline=data.get("deadline"),
        )
        return {"survey": obj}
    except Exception as e:
        raise HTTPException(400, str(e))


@router.get("/assessment/surveys", summary="问卷列表")
def api_list_surveys(project_id: str = Query(...)):
    items = list_surveys(project_id)
    return {"items": items, "total": len(items)}


@router.post("/assessment/surveys/{key}/clone", summary="复刻问卷（不含作答）")
def api_clone_survey(key: str, data: dict | None = None):
    try:
        obj = clone_survey(key, (data or {}).get("title"))
        return {"survey": obj}
    except ValueError as e:
        raise HTTPException(404, str(e))


@router.get("/assessment/surveys/{key}", summary="问卷详情")
def api_get_survey(key: str):
    obj = get_survey(key)
    if not obj:
        raise HTTPException(404, "Survey not found")
    stats = compute_survey_stats(key)
    return {"survey": obj, "stats": stats}


@router.patch("/assessment/surveys/{key}", summary="更新问卷")
def api_update_survey(key: str, data: dict):
    # 这条通用 PATCH 也能直接写 questions。这里不校验的话，已发布的问卷
    # 一条 PATCH 就能换成坏结构，把发布门禁整个绕过去。
    if "questions" in data:
        from app.services.survey.ops import check_questionnaire

        problems = check_questionnaire(data.get("questions") or [], data.get("sections") or [])
        if problems:
            raise HTTPException(400, "题目结构还有问题：" + "；".join(problems[:10]))
    try:
        obj = update_survey(key, data)
        return {"survey": obj}
    except SurveyStructureLocked as e:
        # 已发布的结构不能改：409 让前端提示先取消发布，而不是当成参数写错
        raise HTTPException(409, str(e)) from e
    except ValueError as e:
        # 只有「问卷不存在」是 404，其余是参数问题
        code = 404 if "not found" in str(e) else 400
        raise HTTPException(code, str(e)) from e


@router.delete("/assessment/surveys/{key}", summary="删除问卷")
def api_delete_survey(key: str):
    try:
        ok = delete_survey(key)
        if not ok:
            raise HTTPException(404, "Survey not found")
        return {"deleted": True}
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.post("/assessment/surveys/{key}/publish", summary="发布问卷")
def api_publish_survey(key: str):
    try:
        obj = publish_survey(key)
        return {"survey": obj}
    except ValueError as e:
        code = 404 if "not found" in str(e) else 409
        raise HTTPException(code, str(e)) from e


@router.post("/assessment/surveys/{key}/close", summary="关闭问卷")
def api_close_survey(key: str):
    try:
        obj = close_survey(key)
        return {"survey": obj}
    except ValueError as e:
        code = 404 if "not found" in str(e) else 409
        raise HTTPException(code, str(e)) from e


@router.post("/assessment/surveys/{key}/reopen", summary="重新打开已关闭的问卷")
def api_reopen_survey(key: str):
    try:
        obj = reopen_survey(key)
        return {"survey": obj}
    except ValueError as e:
        code = 404 if "not found" in str(e) else 409
        raise HTTPException(code, str(e)) from e


@router.post("/assessment/surveys/{key}/unpublish", summary="取消发布，回到草稿以修改题目")
def api_unpublish_survey(key: str):
    """published / closed → draft。

    对外链接在草稿状态下不可作答；已收作答保留，改完重新发布即可继续收集。
    """
    try:
        obj = unpublish_survey(key)
        return {"survey": obj}
    except ValueError as e:
        code = 404 if "not found" in str(e) else 409
        raise HTTPException(code, str(e)) from e


# ──────────────────────────────────────────────
# 参与者 Participant
# ──────────────────────────────────────────────

@router.post("/assessment/surveys/{key}/participants", summary="添加参与者")
def api_add_participants(key: str, data: dict):
    survey = get_survey(key)
    if not survey:
        raise HTTPException(404, "Survey not found")

    names = data.get("names", [])
    if isinstance(names, str):
        names = [n.strip() for n in names.split("\n") if n.strip()]
    department = data.get("department", "")
    project_id = survey["properties"]["project_id"]

    participants = add_participants(key, project_id, names, department)
    return {"participants": participants, "added": len(participants)}


@router.get("/assessment/surveys/{key}/participants", summary="参与者列表")
def api_list_participants(key: str):
    items = list_participants(key)
    return {"items": items, "total": len(items)}


@router.delete("/assessment/surveys/{key}/participants/{pkey}", summary="删除参与者")
def api_delete_participant(key: str, pkey: str):
    participant = get_participant(pkey)
    # Bind the participant to the survey in the path so a key from one survey
    # cannot be deleted through another survey's URL.
    if not participant or participant.get("properties", {}).get("survey_id") != key:
        raise HTTPException(404, "Participant not found")
    if not delete_participant(pkey):
        raise HTTPException(404, "Participant not found")
    return {"deleted": True}


# ──────────────────────────────────────────────
# 公开作答 Public Response
# ──────────────────────────────────────────────

def _load_public_survey(invite_token: str) -> tuple[dict, dict]:
    """Resolve an invite token to (participant, survey) and enforce the
    published/closed lifecycle. Draft surveys are not answerable: they are
    still being edited and may have no questions at all."""
    participant = get_participant_by_token(invite_token)
    if not participant:
        raise HTTPException(404, "Invalid invite link")

    survey = get_survey(participant["properties"]["survey_id"])
    if not survey:
        raise HTTPException(404, "Survey not found")

    status = survey["properties"].get("status")
    if status == "closed":
        raise HTTPException(410, "Survey is closed")
    if status != "published":
        raise HTTPException(403, "Survey is not published yet")
    return participant, survey


@router.get("/assessment/surveys/public/{invite_token}", summary="公开获取问卷")
def api_public_get_survey(invite_token: str):
    participant, survey = _load_public_survey(invite_token)

    survey_key = participant["properties"]["survey_id"]
    survey_props = survey["properties"]

    # Load questions based on template
    from app.services.survey.ops import public_question_view

    questions = []
    sections = survey_props.get("sections") or []
    collect_identity = survey_props.get("collect_identity") or []
    if survey_props["template"] == "opi":
        questions_data = load_opi_questions()
        questions = public_question_view(questions_data["questions"])
    else:
        questions = public_question_view(survey_props.get("questions"))

    # Check for existing draft response
    p_key = participant["_key"]
    from app.services.assessment_service import _get_svc
    svc = _get_svc()
    from app.services.assessment_service import _find_response
    existing = _find_response(svc, survey_key, p_key)

    return {
        "survey": {
            "title": survey_props["title"],
            "description": survey_props.get("description", ""),
            "template": survey_props["template"],
            "anonymous": bool(survey_props.get("anonymous")),
            "deadline": survey_props.get("deadline"),
            # 老问卷没有这个字段：默认连续编号，不能因为缺字段就让填写页报错
            "numbering": survey_props.get("numbering") or "sequential",
        },
        "participant": {
            "name": participant["properties"]["name"],
            "key": participant["_key"],
            "status": participant["properties"]["status"],
        },
        "sections": sections,
        "collect_identity": collect_identity,
        "questions": questions,
        # 抬头不是题，不占分母（与 completion / 导出同一口径）
        "total_questions": sum(
            1 for q in questions if isinstance(q, dict) and not q.get("is_group_heading")
        ),
        "draft_answers": existing.get("properties", {}).get("answers") if existing else None,
    }


@router.post("/assessment/surveys/public/{invite_token}/save", summary="保存作答进度")
def api_public_save(invite_token: str, data: dict):
    participant, survey = _load_public_survey(invite_token)

    survey_key = participant["properties"]["survey_id"]
    p_key = participant["_key"]
    p_name = participant["properties"]["name"]
    project_id = survey["properties"]["project_id"]
    template = survey["properties"]["template"]
    answers = data.get("answers", {})

    from app.services.assessment_service import find_response_by_participant, submit_lock

    with submit_lock(survey_key, p_key):
        existing = find_response_by_participant(survey_key, p_key)
        if existing and existing.get("properties", {}).get("status") == "submitted":
            raise HTTPException(409, "您已完成作答，不能继续修改")

        response = create_or_update_response(
            survey_key=survey_key,
            project_id=project_id,
            participant_key=p_key,
            participant_name=p_name,
            template=template,
            answers=answers,
            status="in_progress",
        )

    # Update participant to in_progress
    from app.services.assessment_service import _get_svc
    svc = _get_svc()
    p_props = participant.get("properties", {})
    if p_props.get("status") == "invited":
        p_props["status"] = "in_progress"
        svc._object_repo.update(p_key, {"properties": p_props})

    return {"saved": True, "response_key": response["_key"]}


@router.post("/assessment/surveys/public/{invite_token}/submit", summary="提交作答")
def api_public_submit(invite_token: str, data: dict):
    participant, survey = _load_public_survey(invite_token)

    survey_key = participant["properties"]["survey_id"]
    p_key = participant["_key"]
    p_name = participant["properties"]["name"]
    project_id = survey["properties"]["project_id"]
    template = survey["properties"]["template"]
    answers = data.get("answers", {})
    if not isinstance(answers, dict):
        raise HTTPException(422, "answers 必须是对象")

    from app.services.assessment_service import find_response_by_participant, submit_lock

    existing = find_response_by_participant(survey_key, p_key)
    if existing and existing.get("properties", {}).get("status") == "submitted":
        raise HTTPException(409, "您已完成作答，不能重复提交")

    if template == "opi":
        # 与通用问卷一样在锁内二次查重：OPI 分支原来在锁外先查后写，
        # 双击/并发会重复评分并后写覆盖。
        with submit_lock(survey_key, p_key):
            existing = find_response_by_participant(survey_key, p_key)
            if existing and existing.get("properties", {}).get("status") == "submitted":
                raise HTTPException(409, "您已完成作答，不能重复提交")
            try:
                result = submit_response_opi(
                    survey_key=survey_key,
                    project_id=project_id,
                    participant_key=p_key,
                    participant_name=p_name,
                    answers=answers,
                )
            except (ValueError, KeyError, TypeError) as exc:
                raise HTTPException(422, f"作答数据无法解析：{exc}") from exc
        return {"submitted": True, "response": result["response"], "analysis": result["analysis"]}

    from app.services.survey import ops
    from app.services.survey.question_types import fingerprint

    survey_props = survey["properties"]
    questions = survey_props.get("questions") or []
    collect_identity = survey_props.get("collect_identity") or []
    identity = ops.clean_identity(data.get("identity") or {}, collect_identity)
    grade = ops.grade_submission(
        questions, survey_props.get("sections"), survey_props.get("scoring_model"),
        answers, identity=identity, collect_identity=collect_identity,
    )
    if grade["errors"]:
        raise HTTPException(422, "；".join(grade["errors"][:10]))

    # 落库裁剪后的答案：被条件隐藏的题不保存，详情页与计分口径才一致。
    answers = grade["answers"]

    # 锁内二次检查：并发提交时只允许一个请求落库。
    with submit_lock(survey_key, p_key):
        existing = find_response_by_participant(survey_key, p_key)
        if existing and existing.get("properties", {}).get("status") == "submitted":
            raise HTTPException(409, "您已完成作答，不能重复提交")

        response = create_or_update_response(
            survey_key=survey_key,
            project_id=project_id,
            participant_key=p_key,
            participant_name=p_name,
            template=template,
            answers=answers,
            status="submitted",
            extra_props={
                "identity": identity,
                "scoring_result": grade["scoring_result"],
                "answered_count": grade["answered_count"],
                "total_count": grade["total_count"],
                "survey_version": fingerprint(questions),
            },
        )

    from app.services.assessment_service import _get_svc, _update_participant_status
    _update_participant_status(_get_svc(), p_key, response["_key"])
    return {"submitted": True, "response": response}


# ──────────────────────────────────────────────
# 结果 Results
# ──────────────────────────────────────────────

@router.get("/assessment/surveys/{key}/stats", summary="完成率统计")
def api_survey_stats(key: str):
    survey = get_survey(key)
    if not survey:
        raise HTTPException(404, "Survey not found")
    return compute_survey_stats(key)


@router.get("/assessment/surveys/{key}/responses", summary="作答列表")
def api_list_responses(key: str):
    items = list_responses(key)
    return {"items": items, "total": len(items)}


@router.get("/assessment/surveys/{key}/responses/{rkey}", summary="单份作答详情")
def api_get_response(key: str, rkey: str):
    obj = get_response(rkey)
    # The response key alone must not be enough: without this check any survey
    # key could be paired with any response key and read across surveys.
    if not obj or obj.get("properties", {}).get("survey_id") != key:
        raise HTTPException(404, "Response not found")
    return {"response": obj}
