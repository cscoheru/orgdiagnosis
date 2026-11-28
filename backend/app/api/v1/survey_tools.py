"""问卷工具 API：导入 / 编辑 / 名单 / 链接 / 导出 / 发送 / 统计。

和 assessment.py 的分工：那边是问卷 CRUD 与作答页的旧接口，这边是围绕
“从客户问卷到可分发链接”的新工具链。路径统一挂在 /assessment/surveys 下，
方便前端只记一个资源前缀。
"""
from __future__ import annotations

import os
from urllib.parse import quote

from fastapi import APIRouter, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response

from app.rate_limit import limiter
from app.services.survey import notifier, ops

router = APIRouter(tags=["问卷工具"])

MAX_UPLOAD_BYTES = 15 * 1024 * 1024


async def _read_upload(file: UploadFile) -> bytes:
    """读上传内容，最多读 MAX_UPLOAD_BYTES+1 字节就停。

    不能先 await file.read() 再比长度：那样内存里已经装了整份文件，
    大小限制形同虚设。读到上限+1 字节即可判定超限。
    """
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if not data:
        raise HTTPException(400, "文件为空")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "文件超过 15MB")
    return data


def _base_url(request: Request, override: str | None = None) -> str:
    """对外链接的根地址。优先用显式参数，其次 FRONTEND_URL，最后退回请求来源。"""
    if override:
        return override.rstrip("/")
    configured = os.getenv("FRONTEND_URL", "").strip()
    if configured:
        return configured.rstrip("/")
    return str(request.base_url).rstrip("/")


def _content_disposition(filename: str) -> str:
    return f"attachment; filename*=UTF-8''{quote(filename)}"


# ──────────────────────────────────────────────
# DOCX 导入
# ──────────────────────────────────────────────

@router.post("/assessment/surveys/import/preview", summary="解析问卷 DOCX（预览，不落库）")
async def api_import_preview(file: UploadFile = File(...)):
    data = await _read_upload(file)
    if not (file.filename or "").lower().endswith(".docx"):
        raise HTTPException(400, "只支持 .docx（旧版 .doc 请先另存为 .docx）")

    try:
        return ops.preview_docx_import(data, file.filename or "")
    except ImportError as exc:
        raise HTTPException(500, f"服务器缺少 python-docx：{exc}")
    except Exception as exc:  # noqa: BLE001 - 解析失败要把原因交回前端
        raise HTTPException(400, f"解析失败：{exc}")


@router.post("/assessment/surveys/{key}/import", summary="保存确认后的题目与量表")
def api_apply_import(key: str, data: dict):
    """草稿问卷导入不做硬拦截，已发布的必须结构完整。

    草稿导错一行抬头不该被挡在编辑器门外（用户连修的机会都没有），所以问题只写进
    import_warnings 交给编辑器。但已发布的问卷重新导入会**绕过发布门禁**直接换掉
    对外结构，这条路径必须按发布标准校验。
    """
    from app.services.assessment_service import get_survey

    questions = data.get("questions") or []
    problems = ops.check_questionnaire(questions, data.get("sections") or [])

    survey = get_survey(key)
    status = (survey or {}).get("properties", {}).get("status")
    if problems and status and status != "draft":
        raise HTTPException(
            400,
            "问卷已发布，重新导入必须结构完整（否则填答链接会立刻变成坏问卷）："
            + "；".join(problems[:10]),
        )

    if problems:
        merged = list(data.get("warnings") or [])
        for item in problems:
            text = f"结构待核对：{item}"
            if text not in merged:
                merged.append(text)
        data = {**data, "warnings": merged}
    try:
        return ops.apply_docx_import(key, data)
    except ValueError as exc:
        raise HTTPException(400, str(exc))


# ──────────────────────────────────────────────
# 题目与量表编辑
# ──────────────────────────────────────────────

@router.patch("/assessment/surveys/{key}/questions", summary="保存题目与章节")
def api_update_questions(key: str, data: dict):
    from app.services.assessment_service import update_survey

    questions = data.get("questions")
    if questions is None:
        raise HTTPException(400, "缺少 questions")
    sections = data.get("sections") or []
    errors = ops.check_questionnaire(questions, sections)
    if errors:
        raise HTTPException(400, "；".join(errors[:10]))
    try:
        return {"survey": update_survey(key, {"questions": questions, "sections": sections})}
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.patch("/assessment/surveys/{key}/scale", summary="保存量表（人工口径）")
def api_update_scale(key: str, data: dict):
    from app.services.assessment_service import update_survey

    scale = data.get("scoring_model") if "scoring_model" in data else data.get("scale")
    if not isinstance(scale, dict):
        raise HTTPException(400, "缺少 scoring_model")
    try:
        return {"survey": update_survey(key, {"scoring_model": scale})}
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.post("/assessment/surveys/{key}/scale/regenerate", summary="按当前题目重新生成量表初稿")
def api_regenerate_scale(key: str):
    try:
        return ops.regenerate_scale(key)
    except ValueError as exc:
        raise HTTPException(404, str(exc))


# ──────────────────────────────────────────────
# 名单与链接
# ──────────────────────────────────────────────

@router.post("/assessment/surveys/{key}/participants/import", summary="导入名单并批量建链接")
async def api_import_roster(key: str, file: UploadFile = File(...)):
    from app.services.assessment_service import get_survey

    survey = get_survey(key)
    if not survey:
        raise HTTPException(404, "问卷不存在")
    data = await _read_upload(file)

    project_id = survey.get("properties", {}).get("project_id", "")
    try:
        result = ops.bulk_import_roster(key, project_id, data, file.filename or "")
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    return result


@router.get("/assessment/surveys/{key}/links", summary="批量链接（含微信文案）")
def api_links(key: str, request: Request, base_url: str | None = Query(None)):
    try:
        return ops.build_links(key, _base_url(request, base_url))
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.post("/assessment/surveys/{key}/share", summary="生成/获取匿名共享链接")
def api_share(key: str, request: Request):
    try:
        return ops.ensure_share_token(key, _base_url(request))
    except ValueError as exc:
        raise HTTPException(404, str(exc))


# ──────────────────────────────────────────────
# 导出
# ──────────────────────────────────────────────

@router.get("/assessment/surveys/{key}/participants/export", summary="导出完成情况")
def api_export_tracking(key: str, request: Request,
                        fmt: str = Query("xlsx", pattern="^(xlsx|csv|txt)$"),
                        base_url: str | None = Query(None)):
    try:
        content, filename = ops.export_tracking(key, _base_url(request, base_url), fmt)
    except ValueError as exc:
        raise HTTPException(404, str(exc))
    if fmt == "csv":
        media = "text/csv; charset=utf-8"
    elif fmt == "txt":
        media = "text/plain; charset=utf-8"
    else:
        media = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    return Response(content=content, media_type=media,
                    headers={"Content-Disposition": _content_disposition(filename)})


# ──────────────────────────────────────────────
# 发送
# ──────────────────────────────────────────────

@router.get("/assessment/surveys/{key}/send/channels", summary="可用的发送通道")
def api_send_channels(key: str):
    return {
        "email": {
            "available": notifier.is_configured(),
            "reason": "" if notifier.is_configured() else "未配置 SMTP_HOST / SMTP_FROM",
        },
        "wechat": {
            # 个人微信没有官方群发接口，只能给文案 + 逐人链接
            "available": True,
            "mode": "manual",
            "note": "复制文案与链接后在企业微信/微信中逐人或按群发送",
        },
    }


@router.post("/assessment/surveys/{key}/send/email", summary="发送邮件邀请")
def api_send_email(key: str, request: Request, data: dict):
    if not notifier.is_configured():
        raise HTTPException(400, "未配置 SMTP，请先设置 SMTP_HOST / SMTP_USER / SMTP_PASSWORD")
    try:
        return ops.send_survey_emails(
            key,
            _base_url(request, data.get("base_url")),
            participant_keys=data.get("participant_keys"),
            subject=data.get("subject"),
            body=data.get("body"),
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc))


# ──────────────────────────────────────────────
# 匿名作答
# ──────────────────────────────────────────────

@router.get("/assessment/surveys/public/a/{share_token}", summary="匿名问卷作答引导页数据")
def api_anonymous_get(share_token: str):
    survey = ops.find_survey_by_share_token(share_token)
    if not survey:
        raise HTTPException(404, "链接无效")
    props = survey.get("properties", {})
    if props.get("status") == "closed":
        raise HTTPException(410, "问卷已关闭")
    if props.get("status") != "published":
        raise HTTPException(403, "问卷尚未发布")
    return {
        "survey": {
            "title": props.get("title", ""),
            "description": props.get("description", ""),
            "anonymous": True,
            "deadline": props.get("deadline"),
            "numbering": props.get("numbering") or "sequential",
        },
        "sections": props.get("sections") or [],
        "questions": props.get("questions") or [],
        "collect_identity": props.get("collect_identity") or [],
    }


@router.post("/assessment/surveys/public/a/{share_token}/submit", summary="匿名问卷提交")
@limiter.limit("60/minute")
async def api_anonymous_submit(request: Request, share_token: str, data: dict):
    import secrets as _secrets

    from app.services.assessment_service import create_or_update_response

    survey = ops.find_survey_by_share_token(share_token)
    if not survey:
        raise HTTPException(404, "链接无效")
    props = survey.get("properties", {})
    if props.get("status") == "closed":
        # 与 GET 引导页一致：关闭是 410，未发布是 403
        raise HTTPException(410, "问卷已关闭")
    if props.get("status") != "published":
        raise HTTPException(403, "问卷不可作答")

    answers = data.get("answers") or {}
    questions = props.get("questions") or []
    collect_identity = props.get("collect_identity") or []
    # 只保留问卷**声明要收集**的身份字段。原样落库会把访客塞进来的任意键
    # （手机号、openid…）一起存下，与匿名问卷"不存可识别信息"的承诺冲突。
    raw_identity = data.get("identity") or {}
    declared = {
        str(spec.get("id") or spec.get("field"))
        for spec in collect_identity if isinstance(spec, dict)
    } - {"None"}
    identity = {
        k: v for k, v in raw_identity.items()
        if k in declared and v not in (None, "", [], {})
    }
    if not questions:
        raise HTTPException(400, "问卷没有题目")

    grade = ops.grade_submission(
        questions, props.get("sections"), props.get("scoring_model"),
        answers, identity=identity, collect_identity=collect_identity,
    )
    if grade["errors"]:
        raise HTTPException(422, "；".join(grade["errors"][:10]))

    # 匿名：participant_key 用随机值，不建 participant 行。
    # participant_name 只有在问卷声明收集 name 字段时才可能非空，其余情况恒为“匿名”。
    submission_id = f"anon_{_secrets.token_hex(8)}"
    response = create_or_update_response(
        survey_key=survey["_key"],
        project_id=props.get("project_id", ""),
        participant_key=submission_id,
        participant_name=identity.get("name") or "匿名",
        template="custom",
        answers=answers,
        status="submitted",
        extra_props={
            "identity": identity,
            "scoring_result": grade["scoring_result"],
            "answered_count": grade["answered_count"],
            "total_count": grade["total_count"],
            "survey_version": ops.fingerprint(questions),
        },
    )
    return {"submitted": True, "response_key": response["_key"]}


# ──────────────────────────────────────────────
# 统计
# ──────────────────────────────────────────────

@router.get("/assessment/surveys/{key}/analysis", summary="问卷统计（供分析页/报告中心使用）")
def api_analysis(key: str, segment_by: str | None = Query(None)):
    from app.services.assessment_service import get_survey, list_responses

    survey = get_survey(key)
    if not survey:
        raise HTTPException(404, "问卷不存在")
    props = survey.get("properties", {})
    questions = props.get("questions") or []
    scale = props.get("scoring_model") or {}
    if not questions or not scale:
        raise HTTPException(400, "问卷尚未导入题目或量表")

    responses = list_responses(key)
    segments = _segments_from_answers(scale, responses, segment_by)
    result = ops.aggregate_survey(questions, scale, responses, segments=segments)
    result["total_responses"] = len(responses)
    return result


def _segments_from_answers(scale: dict, responses: list[dict],
                           segment_by: str | None = None) -> dict[str, dict] | None:
    """把每份作答还原成 {response_key: {seg_key: 组名}}。

    分层依据是作答本身（S1 选了哪个岗位类别），不是 participant 的部门字段：
    匿名模式下根本没有部门，靠人填的部门做团队分析会分层失真。
    """
    segs = scale.get("segments") or []
    if segment_by:
        segs = [{"by": segment_by, "groups": {}}]
    if not segs:
        return None

    out: dict[str, dict] = {}
    for response in responses:
        props = response.get("properties", {})
        answers = props.get("answers") or {}
        key = props.get("participant_key") or response.get("_key")
        mapping: dict[str, str] = {}
        for seg in segs:
            by = seg.get("by")
            value = answers.get(by)
            if not by or value in (None, "", [], {}):
                continue
            label = _label_for(seg.get("groups") or {}, value)
            if label:
                mapping[by] = label
        if mapping:
            out[key] = mapping
    return out or None


def _label_for(groups: dict, value) -> str | None:
    text = str(value)
    for label, values in groups.items():
        if text in {str(v) for v in (values or [])}:
            return label
    # 没配分组时退化成原始取值，保证前端至少能看到分档
    return text
