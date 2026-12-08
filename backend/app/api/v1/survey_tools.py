"""问卷工具 API：导入 / 编辑 / 名单 / 链接 / 导出 / 发送 / 统计。

和 assessment.py 的分工：那边是问卷 CRUD 与作答页的旧接口，这边是围绕
“从客户问卷到可分发链接”的新工具链。路径统一挂在 /assessment/surveys 下，
方便前端只记一个资源前缀。
"""
from __future__ import annotations

import os
import re
from urllib.parse import quote, urlparse

from fastapi import APIRouter, File, Header, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response

from app.rate_limit import SURVEY_OPEN_LIMIT, SURVEY_SUBMIT_LIMIT, limiter, survey_submit_key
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


_HOST_RE = re.compile(r"^[a-z0-9.-]+$")
_DEVICE_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


def _safe_public_base_url(value: str | None) -> str | None:
    """校验对外链接根地址。

    只允许 http/https；禁止 URL 凭据、控制字符和非法主机名，避免把
    `javascript:`、CRLF 或任意钓鱼域名拼进发给受访者的链接。

    可选白名单 `PUBLIC_SURVEY_ALLOWED_HOSTS`（逗号分隔）：管理端可以自定义
    对外域名（例如换成中性短域名），但只有白名单里的主机才允许出站。
    """
    if not value:
        return None
    candidate = value.strip()
    if not candidate or any(ch in candidate for ch in "\r\n\t"):
        return None
    # 允许只填域名：默认补 https://
    if "://" not in candidate:
        candidate = f"https://{candidate}"
    try:
        parsed = urlparse(candidate)
        parsed.port  # 畸形 IPv6 / 非法端口会在这里抛 ValueError，必须转成 400
    except ValueError:
        return None
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return None
    if parsed.username or parsed.password:
        return None
    host = parsed.hostname.lower()
    if not _HOST_RE.match(host):
        return None
    allowed = {
        item.strip().lower()
        for item in os.getenv("PUBLIC_SURVEY_ALLOWED_HOSTS", "").split(",")
        if item.strip()
    }
    if allowed and host not in allowed:
        return None
    return candidate.rstrip("/")


def _clean_identity(raw: dict, collect_identity: list[dict]) -> dict[str, str]:
    """保留旧调用点；实现与署名问卷共用 ops.clean_identity。"""
    return ops.clean_identity(raw, collect_identity)


def _duration_seconds(value) -> int | None:
    """答题时长只做区间钳制：<30 秒或 >4 小时视为无效。

    时长来自前端计时（localStorage 时间戳），可被篡改，只用于「按人群看是否
    认真作答」这类汇总统计，不参与计分，也不写进任何个人评价。
    """
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    seconds = int(value)
    return seconds if 30 <= seconds <= 4 * 3600 else None


def _base_url(request: Request, override: str | None = None) -> str:
    """对外链接的根地址。

    优先级：显式参数 → PUBLIC_SURVEY_BASE_URL → FRONTEND_URL → 请求来源。
    `PUBLIC_SURVEY_BASE_URL` 专供问卷对外链接：可以指向一个中性的短域名，
    避免把内部系统域名（org-diagnosis.xxx）直接发给受访者。

    显式参数非法时直接 400，而不是静默回退：把错误藏起来会让用户以为
    自己设置的中性域名生效了。
    """
    if override:
        safe = _safe_public_base_url(override)
        if not safe:
            raise HTTPException(400, "链接根地址必须是 http(s) 域名（可在 PUBLIC_SURVEY_ALLOWED_HOSTS 中加入白名单）")
        return safe
    for key in ("PUBLIC_SURVEY_BASE_URL", "FRONTEND_URL"):
        safe = _safe_public_base_url(os.getenv(key, ""))
        if safe:
            return safe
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
    """草稿问卷导入不做硬拦截，已发布/关闭的问卷结构已锁定。

    草稿导错一行抬头不该被挡在编辑器门外（用户连修的机会都没有），所以问题只写进
    import_warnings 交给编辑器。但已发布/关闭的问卷不能再换对外结构：
    在线填答的人和已收作答必须在同一版本上，必须先取消发布回草稿。
    """
    from app.services.assessment_service import SurveyStructureLocked, get_survey

    questions = data.get("questions") or []
    problems = ops.check_questionnaire(questions, data.get("sections") or [])

    survey = get_survey(key)
    status = (survey or {}).get("properties", {}).get("status")
    # 结构锁优先于结构校验：已发布时不管导入内容完不完整都不允许换掉对外结构，
    # 统一回 409 提示先取消发布；草稿才继续走「问题降级为告警」的宽松路径。
    if status in ("published", "closed"):
        raise HTTPException(
            409,
            "问卷已发布，题目结构已锁定；请先「取消发布」回到草稿，再重新导入或编辑。",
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
    except SurveyStructureLocked as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


# ──────────────────────────────────────────────
# 题目与量表编辑
# ──────────────────────────────────────────────

@router.patch("/assessment/surveys/{key}/questions", summary="保存题目与章节")
def api_update_questions(key: str, data: dict):
    from app.services.assessment_service import SurveyStructureLocked, update_survey

    questions = data.get("questions")
    if questions is None:
        raise HTTPException(400, "缺少 questions")
    sections = data.get("sections") or []
    errors = ops.check_questionnaire(questions, sections)
    if errors:
        raise HTTPException(400, "；".join(errors[:10]))
    try:
        return {"survey": update_survey(key, {"questions": questions, "sections": sections})}
    except SurveyStructureLocked as exc:
        raise HTTPException(409, str(exc))
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.patch("/assessment/surveys/{key}/scale", summary="保存量表（人工口径）")
def api_update_scale(key: str, data: dict):
    from app.services.assessment_service import SurveyStructureLocked, update_survey

    scale = data.get("scoring_model") if "scoring_model" in data else data.get("scale")
    if not isinstance(scale, dict):
        raise HTTPException(400, "缺少 scoring_model")
    try:
        return {"survey": update_survey(key, {"scoring_model": scale})}
    except SurveyStructureLocked as exc:
        raise HTTPException(409, str(exc))
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.post("/assessment/surveys/{key}/scale/regenerate", summary="按当前题目重新生成量表初稿")
def api_regenerate_scale(key: str):
    from app.services.assessment_service import SurveyStructureLocked

    try:
        return ops.regenerate_scale(key)
    except SurveyStructureLocked as exc:
        raise HTTPException(409, str(exc))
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


@router.post("/assessment/surveys/{key}/participants/import/preview", summary="解析名单（预览，不落库）")
async def api_preview_roster(key: str, file: UploadFile = File(...)):
    from app.services.assessment_service import get_survey

    survey = get_survey(key)
    if not survey:
        raise HTTPException(404, "问卷不存在")
    data = await _read_upload(file)
    try:
        return ops.preview_roster(data, file.filename or "")
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.post("/assessment/surveys/{key}/participants/import/confirm", summary="确认导入编辑后的名单")
def api_confirm_roster(key: str, data: dict):
    from app.services.assessment_service import add_participant_rows, get_survey

    survey = get_survey(key)
    if not survey:
        raise HTTPException(404, "问卷不存在")
    rows = data.get("rows")
    if not isinstance(rows, list):
        raise HTTPException(400, "缺少 rows")
    if len(rows) > 2000:
        raise HTTPException(400, "单次最多导入 2000 人，请分批")

    project_id = survey.get("properties", {}).get("project_id", "")
    cleaned: list[dict] = []
    errors: list[dict] = []
    for index, row in enumerate(rows, start=1):
        if not isinstance(row, dict):
            continue
        row_no = row.get("row_no") or index
        name = str(row.get("name") or "").strip()
        if not name:
            errors.append({"row_no": row_no, "reason": "姓名为空"})
            continue
        email = str(row.get("email") or "").strip()
        if email and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
            errors.append({"row_no": row_no, "reason": f"邮箱格式异常：{email}"})
            email = ""
        raw_extra = row.get("extra") if isinstance(row.get("extra"), dict) else {}
        extra: dict[str, str] = {}
        for extra_key, value in list(raw_extra.items())[:50]:
            if value in (None, "") or isinstance(value, (dict, list)):
                continue
            extra[str(extra_key)[:50]] = str(value)[:200]
        cleaned.append({
            "name": name[:100],
            "department": str(row.get("department") or "").strip()[:100],
            "zone": str(row.get("zone") or "").strip()[:100],
            "level": str(row.get("level") or "").strip()[:100],
            "segment": str(row.get("segment") or "").strip()[:100],
            "phone": str(row.get("phone") or "").strip()[:50],
            "email": email[:200],
            "wechat": str(row.get("wechat") or "").strip()[:100],
            "employee_id": str(row.get("employee_id") or "").strip()[:100],
            "extra": extra,
        })

    items = add_participant_rows(key, project_id, cleaned)
    return {
        "created": len(items),
        "items": items,
        "errors": errors,
        "duplicates": [],
        "columns": {},
    }


@router.get("/assessment/surveys/{key}/links", summary="批量链接（含微信文案）")
def api_links(key: str, request: Request, base_url: str | None = Query(None)):
    try:
        return ops.build_links(key, _base_url(request, base_url))
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.post("/assessment/surveys/{key}/share", summary="生成/获取匿名共享链接")
def api_share(key: str, request: Request):
    from app.services.assessment_service import get_survey

    survey = get_survey(key)
    if not survey:
        raise HTTPException(404, "问卷不存在")
    if not survey.get("properties", {}).get("anonymous"):
        raise HTTPException(400, "署名问卷使用个人链接，只有匿名问卷才生成共享链接")
    try:
        return ops.ensure_share_token(key, _base_url(request))
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.post("/assessment/surveys/{key}/access-code", summary="设置/清除匿名共享链接的访问口令")
def api_set_access_code(key: str, data: dict):
    """口令只对匿名共享链接生效：署名问卷本来就一人一链接，不需要共享口令。

    传空串或 null 即清除口令。口令本身不落库也不回显，接口只回「是否需要口令」。
    """
    from app.services.assessment_service import get_survey

    if not get_survey(key):
        raise HTTPException(404, "问卷不存在")
    code = data.get("code")
    if code is not None and not isinstance(code, str):
        raise HTTPException(400, "code 必须是字符串或 null")
    try:
        ops.set_access_code(key, code)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"requires_code": bool(code and code.strip())}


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
@limiter.limit(SURVEY_OPEN_LIMIT, key_func=survey_submit_key)
def api_anonymous_get(request: Request, share_token: str,
                      device_id: str | None = Query(None),
                      access_code: str | None = Query(None),
                      x_access_code: str | None = Header(default=None, alias="X-Access-Code")):
    survey = ops.find_survey_by_share_token(share_token)
    if not survey:
        raise HTTPException(404, "链接无效")
    props = survey.get("properties", {})
    # 共享链接只属于匿名问卷：否则署名问卷也会收到不带身份的作答，
    # 完成度、分层和名单统计全部失真。
    if not props.get("anonymous"):
        raise HTTPException(403, "该问卷不是匿名问卷，请使用个人邀请链接作答")
    if props.get("status") == "closed":
        raise HTTPException(410, "问卷已关闭")
    if props.get("status") != "published":
        raise HTTPException(403, "问卷尚未发布")

    # 同一台设备提交过就不再显示表单：手机扫码场景下防止重复作答。
    # 必须在口令门之前算：人做完了关掉浏览器，第二天再扫一次码，
    # 屏幕上该是「已完成」而不是又一张口令输入框（口令还存在 localStorage 里，
    # 但换了设备/清了缓存就取不到，只有设备这一层判断不依赖客户端状态）。
    already_submitted = False
    if device_id and _DEVICE_RE.fullmatch(device_id):
        from app.services.assessment_service import find_response_by_participant

        existing = find_response_by_participant(survey["_key"], f"anon_{device_id}")
        already_submitted = bool(
            existing and existing.get("properties", {}).get("status") == "submitted"
        )

    # 访问口令：没给或给错都不下发题目，只回「需要口令」。
    # 题目、章节、身份字段一个都不给——否则前端把结构缓存下来，口令就形同虚设。
    # 优先取请求头：口令放进 URL 会落到 nginx 访问日志里。
    code = x_access_code or access_code
    if ops.requires_access_code(props) and not ops.verify_access_code(
        props.get("access_code_hash"), code
    ):
        return {
            "requires_code": True,
            "already_submitted": already_submitted,
            "survey": {
                "title": props.get("title", ""),
                "description": "",
                "anonymous": True,
                "deadline": props.get("deadline"),
                "numbering": props.get("numbering") or "sequential",
            },
            "sections": [],
            "questions": [],
            "collect_identity": [],
        }

    return {
        "requires_code": False,
        "already_submitted": already_submitted,
        "survey": {
            "title": props.get("title", ""),
            "description": props.get("description", ""),
            "anonymous": True,
            "deadline": props.get("deadline"),
            "numbering": props.get("numbering") or "sequential",
        },
        "sections": props.get("sections") or [],
        "questions": ops.public_question_view(props.get("questions")),
        "collect_identity": props.get("collect_identity") or [],
    }


@router.post("/assessment/surveys/public/a/{share_token}/submit", summary="匿名问卷提交")
@limiter.limit(SURVEY_SUBMIT_LIMIT, key_func=survey_submit_key)
def api_anonymous_submit(request: Request, share_token: str, data: dict,
                         x_access_code: str | None = Header(default=None, alias="X-Access-Code")):
    # 同步函数：内部全是同步 Arango 查询和计分。写成 async def 会让每个
    # worker 的事件循环一次只能处理一个提交，200 并发时 p50 直接涨到 4s。
    # 交给 FastAPI 线程池后，同一 worker 可以并发处理多个提交。
    from app.services.assessment_service import (
        create_or_update_response, find_response_by_participant, submit_lock,
    )

    survey = ops.find_survey_by_share_token(share_token)
    if not survey:
        raise HTTPException(404, "链接无效")
    props = survey.get("properties", {})
    if not props.get("anonymous"):
        raise HTTPException(403, "该问卷不是匿名问卷，请使用个人邀请链接作答")
    if props.get("status") == "closed":
        # 与 GET 引导页一致：关闭是 410，未发布是 403
        raise HTTPException(410, "问卷已关闭")
    if props.get("status") != "published":
        raise HTTPException(403, "问卷不可作答")

    # 口令在提交处再验一次：只卡读取的话，拿到 share_token 的人直接 POST 就能绕过。
    # 请求头优先于 body：前端只在内存里持有口令，不让它进 URL 和访问日志。
    code = x_access_code or data.get("access_code")
    if ops.requires_access_code(props) and not ops.verify_access_code(
        props.get("access_code_hash"), code
    ):
        raise HTTPException(403, "访问口令不正确")

    answers = data.get("answers") or {}
    questions = props.get("questions") or []
    collect_identity = props.get("collect_identity") or []
    # 只保留问卷**声明要收集**的身份字段，并强制为标量字符串：原样落库会把
    # 访客塞进来的任意键/对象一起存下，污染导出，甚至让结果页渲染崩溃。
    identity = _clean_identity(data.get("identity") or {}, collect_identity)

    # 匿名：participant_key 绑定设备码（同一台手机只能提交一次）。
    # 先校验设备码与重复提交，再跑题目校验，避免重复请求白做一遍解析。
    device_id = data.get("device_id")
    if not (isinstance(device_id, str) and _DEVICE_RE.fullmatch(device_id)):
        raise HTTPException(400, "缺少设备标识，请刷新页面后重试")
    submission_id = f"anon_{device_id}"
    existing = find_response_by_participant(survey["_key"], submission_id)
    if existing and existing.get("properties", {}).get("status") == "submitted":
        raise HTTPException(409, "您已完成作答，不能重复提交")

    if not questions:
        raise HTTPException(400, "问卷没有题目")

    grade = ops.grade_submission(
        questions, props.get("sections"), props.get("scoring_model"),
        answers, identity=identity, collect_identity=collect_identity,
    )
    if grade["errors"]:
        raise HTTPException(422, "；".join(grade["errors"][:10]))

    # 落库裁剪后的答案：被条件隐藏的题不保存，详情页与计分口径才一致。
    answers = grade["answers"]

    # 答题时长：前端从进入表单开始计时，续答也接着算。无效值不落库，
    # 统计里单独记成「未计时」，不把无效值当成 0 秒。
    duration_seconds = _duration_seconds(data.get("duration_seconds"))
    extra_props = {
        "identity": identity,
        "scoring_result": grade["scoring_result"],
        "answered_count": grade["answered_count"],
        "total_count": grade["total_count"],
        "survey_version": ops.fingerprint(questions),
    }
    if duration_seconds is not None:
        extra_props["duration_seconds"] = duration_seconds

    # 锁内二次检查：并发提交时只允许一个请求落库。
    with submit_lock(survey["_key"], submission_id):
        existing = find_response_by_participant(survey["_key"], submission_id)
        if existing and existing.get("properties", {}).get("status") == "submitted":
            raise HTTPException(409, "您已完成作答，不能重复提交")

        response = create_or_update_response(
            survey_key=survey["_key"],
            project_id=props.get("project_id", ""),
            participant_key=submission_id,
            participant_name=identity.get("name") or "匿名",
            template="custom",
            answers=answers,
            status="submitted",
            extra_props=extra_props,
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
