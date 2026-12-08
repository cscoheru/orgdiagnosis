"""问卷工具的编排层。

路由只做参数校验和文件读取，真正的流程都在这里：
导入预览 → 人工确认落库 → 名单批量建链接 → 作答计分 → 导出。
"""
from __future__ import annotations

import hashlib
import hmac
import secrets
from typing import Any

from app.services.survey.docx_parser import parse_docx
from app.services.survey.exporter import TRACKING_COLUMNS, build_tracking_rows, to_csv, to_text, to_xlsx
from app.services.survey.question_types import completion, fingerprint, validate_answers
from app.services.survey.roster import parse_roster
from app.services.survey.scale_generator import generate_scale, summarize
from app.services.survey.scoring import aggregate, score_response


# ──────────────────────────────────────────────
# 访问口令（匿名共享链接）
# ──────────────────────────────────────────────
# 口令是发给全体填答人的共享串，不是个人凭证。仍然只存哈希：数据库被读走时
# 至少不能直接拿去填别的问卷，也避免明文口令出现在导出、备份和日志里。
_ACCESS_ITERATIONS = 260_000
_ACCESS_MAX_LEN = 64


def hash_access_code(code: str) -> str:
    """把访问口令存成 PBKDF2-SHA256，格式与 admin_auth 一致。"""
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", code.encode("utf-8"), salt, _ACCESS_ITERATIONS)
    return f"pbkdf2_sha256${_ACCESS_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_access_code(stored: str | None, code: str | None) -> bool:
    """常量时间比对。**未设口令时一律放行**——不设口令是问卷的默认状态。

    哈希格式异常也返回 False：宁可把填答人挡在门外让人工发现，也不要因为
    库里存了脏数据就静默变成"没有口令"。
    """
    if not stored:
        return True
    if not code:
        return False
    try:
        scheme, iterations, salt_hex, digest_hex = stored.split("$")
        if scheme != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac(
            "sha256", str(code).strip().encode("utf-8"),
            bytes.fromhex(salt_hex), int(iterations),
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(digest.hex(), digest_hex)


def requires_access_code(props: dict | None) -> bool:
    return bool((props or {}).get("access_code_hash"))


def set_access_code(survey_key: str, code: str | None) -> dict:
    """设置或清除访问口令。空串／None 表示不设口令。"""
    from app.services.assessment_service import update_survey

    cleaned = (code or "").strip()
    if len(cleaned) > _ACCESS_MAX_LEN:
        raise ValueError(f"访问口令不超过 {_ACCESS_MAX_LEN} 个字符")
    return update_survey(survey_key, {
        "access_code_hash": hash_access_code(cleaned) if cleaned else "",
    })


def preview_docx_import(data: bytes, filename: str) -> dict:
    """解析 DOCX 并生成量表初稿。**不写库**：结果交给导入向导人工确认。"""
    parsed = parse_docx(data)
    scale = generate_scale(parsed.questions, parsed.sections)
    return {
        "title": parsed.title,
        "intro": parsed.intro,
        "sections": parsed.sections,
        "questions": parsed.questions,
        "scoring_model": scale,
        "scale_summary": summarize(scale),
        "warnings": parsed.warnings,
        "confidence": parsed.confidence,
        "stats": parsed.stats,
        "fingerprint": fingerprint(parsed.questions),
        "source_docx": filename,
    }


def apply_docx_import(survey_key: str, payload: dict) -> dict:
    """把向导里确认过的题目/量表写回问卷。"""
    from app.services.assessment_service import update_survey

    questions = payload.get("questions") or []
    if not isinstance(questions, list) or not questions:
        raise ValueError("题目为空，无法保存")
    sections = payload.get("sections") or []
    scale = payload.get("scoring_model") or generate_scale(questions, sections)

    updates: dict[str, Any] = {
        "template": "custom",
        "questions": questions,
        "sections": sections,
        "scoring_model": scale,
        "import_warnings": payload.get("warnings") or [],
    }
    if payload.get("title"):
        updates["title"] = payload["title"]
    if payload.get("intro"):
        updates["description"] = payload["intro"] if isinstance(payload["intro"], str) else "\n".join(payload["intro"])
    if payload.get("source_docx"):
        updates["source_docx"] = payload["source_docx"]
    # 题号显示方式：只影响填写页怎么编号，题目 id 一律不动。
    # 非法值不写库 —— 元模型的 enum 会拦，但这里先给一句人话，免得报错难懂。
    numbering = payload.get("numbering")
    if numbering is not None:
        if numbering not in ("sequential", "original"):
            raise ValueError(f"题号显示方式只能是 sequential 或 original，收到 {numbering!r}")
        updates["numbering"] = numbering

    survey = update_survey(survey_key, updates)
    return {
        "survey": survey,
        "scale_summary": summarize(scale),
        "fingerprint": fingerprint(questions),
    }


def regenerate_scale(survey_key: str) -> dict:
    """题目被人工改过后重新生成量表初稿（会覆盖现有 dimensions/indicators）。"""
    from app.services.assessment_service import get_survey, update_survey

    survey = get_survey(survey_key)
    if not survey:
        raise ValueError("问卷不存在")
    props = survey.get("properties", {})
    scale = generate_scale(props.get("questions") or [], props.get("sections") or [])
    update_survey(survey_key, {"scoring_model": scale})
    return {"scoring_model": scale, "scale_summary": summarize(scale)}


def preview_roster(data: bytes, filename: str = "") -> dict:
    """只解析、不落库；前端在预览表里编辑后再调 confirm。"""
    return parse_roster(data, filename)


def bulk_import_roster(survey_key: str, project_id: str, data: bytes,
                       filename: str = "") -> dict:
    """名单导入 + 批量建 participant（每人一个 invite_token）。"""
    from app.services.assessment_service import add_participant_rows

    parsed = parse_roster(data, filename)
    if not parsed["rows"]:
        return {**parsed, "created": 0, "items": []}

    items = add_participant_rows(survey_key, project_id, parsed["rows"])
    return {
        "created": len(items),
        "items": items,
        "errors": parsed["errors"],
        "duplicates": parsed["duplicates"],
        "columns": parsed["columns"],
        "rows": parsed["rows"],
        "header_found": parsed.get("header_found", False),
        "detected": parsed.get("detected", {}),
    }


def ensure_share_token(survey_key: str, base_url: str) -> dict:
    """匿名问卷的共享链接；首次调用时生成并持久化。"""
    from app.services.assessment_service import get_survey, update_survey

    survey = get_survey(survey_key)
    if not survey:
        raise ValueError("问卷不存在")
    props = survey.get("properties", {})
    token = props.get("share_token")
    if not token:
        token = secrets.token_urlsafe(16)
        update_survey(survey_key, {"share_token": token})
    return {"share_token": token, "link": f"{base_url.rstrip('/')}/survey/a/{token}"}


def find_survey_by_share_token(share_token: str) -> dict | None:
    # 走 share_token 索引；匿名作答的每次 GET 都会调用它。
    from app.services.assessment_service import (
        find_survey_by_share_token as _find_survey_by_share_token,
    )

    return _find_survey_by_share_token(share_token)


# 公开填写页真正需要的题目字段。内部字段（notes、research_questions、
# audience_raw 等）只给顾问看，不能随分享链接发给受访者。
PUBLIC_QUESTION_FIELDS = (
    "id", "type", "title", "description", "section_id", "required",
    "options", "rows", "columns", "max_select", "min_select", "max_chars",
    "condition", "is_group_heading",
)


def public_question_view(questions: list[dict] | None) -> list[dict]:
    """裁剪题目到公开填写所需字段，保留顺序与未知题型。"""
    view: list[dict] = []
    for question in questions or []:
        if not isinstance(question, dict):
            continue
        view.append({
            field: question[field]
            for field in PUBLIC_QUESTION_FIELDS
            if field in question
        })
    return view


def clean_identity(raw: dict, collect_identity: list[dict]) -> dict[str, str]:
    """只保留问卷声明的身份字段，并强制为长度受限的字符串。

    署名问卷和匿名问卷共用同一套净化规则：身份字段会进入 participant_name、
    导出和报表，允许对象/数组或超长字符串会让结果页渲染崩溃。
    """
    specs: dict[str, dict] = {}
    for spec in collect_identity or []:
        if not isinstance(spec, dict):
            continue
        key = str(spec.get("id") or spec.get("field") or "")
        if key:
            specs[key] = spec

    cleaned: dict[str, str] = {}
    for raw_key, raw_value in (raw or {}).items():
        key = str(raw_key)
        spec = specs.get(key)
        if not spec or raw_value is None or isinstance(raw_value, (dict, list, bool)):
            continue
        text = str(raw_value).strip()[:200]
        if not text:
            continue
        options = spec.get("options")
        if isinstance(options, list) and options:
            allowed = {str(option) for option in options}
            if text not in allowed:
                continue
        cleaned[key] = text
    return cleaned


def grade_submission(questions: list[dict], sections: list[dict] | None,
                     scale: dict | None, answers: dict,
                     identity: dict | None = None,
                     collect_identity: list[dict] | None = None,
                     response_key: str | None = None) -> dict:
    """校验 + 计分。错误非空时调用方应当拒绝提交。

    提交前先裁掉被条件隐藏的题的答案。填答人可以先答分支题、再改门控题把它们
    隐藏掉；如果照单全收，这些「看不见的答案」会继续进入维度均分，等于允许
    通过改门控题操纵结果。可见性口径与 validate_answers / 前端 conditions.ts 一致。
    """
    from app.services.survey.question_types import visible_ids

    visible = visible_ids(questions, sections, answers)
    clean_answers = {qid: value for qid, value in answers.items() if qid in visible}

    errors = validate_answers(questions, sections, clean_answers, identity=identity,
                              collect_identity=collect_identity)
    answered, total = completion(questions, sections, clean_answers)
    scored = score_response(questions, scale or {}, clean_answers, response_key=response_key) if scale else None
    return {
        "errors": errors,
        "answered_count": answered,
        "total_count": total,
        "scoring_result": scored,
        # 调用方必须落库这份裁剪后的答案，否则详情页仍会显示隐藏题。
        "answers": clean_answers,
    }


def aggregate_survey(questions: list[dict], scale: dict, responses: list[dict],
                     segments: dict[str, dict] | None = None) -> dict:
    """把已提交的 response 聚合成统计结果。

    只统计当天问卷版本的作答：题目改动过之后，旧版本的分母口径不同，
    混在一起会让维度分失真。
    """
    current = fingerprint(questions)
    kept: list[dict] = []
    skipped = 0
    for response in responses:
        props = response.get("properties", {})
        if props.get("status") != "submitted":
            continue
        version = props.get("survey_version")
        if version and version != current:
            skipped += 1
            continue
        scored = props.get("scoring_result")
        if not scored:
            scored = score_response(
                questions, scale, props.get("answers") or {},
                response_key=props.get("participant_key") or response.get("_key"),
            )
        scored = {**scored, "response_key": props.get("participant_key") or response.get("_key")}
        kept.append(scored)

    result = aggregate(kept, scale, segments)
    result["skipped_other_version"] = skipped
    result["survey_version"] = current
    return result


def export_tracking(survey_key: str, base_url: str, fmt: str = "xlsx") -> tuple[bytes, str]:
    """导出完成情况。返回 (二进制内容, 文件名)。"""
    from app.services.assessment_service import (
        get_survey, list_participants, list_responses,
    )

    survey = get_survey(survey_key)
    if not survey:
        raise ValueError("问卷不存在")
    props = survey.get("properties", {})
    participants = list_participants(survey_key)
    responses = list_responses(survey_key)
    by_participant = {
        (r.get("properties", {}).get("participant_key") or r.get("_key")): r
        for r in responses
    }
    # 抬头不是题：算进分母会让进行中人员的完成率永远偏低，
    # 而且和已提交作答（completion 已排除抬头）口径对不上。
    total_questions = sum(
        1 for q in (props.get("questions") or [])
        if isinstance(q, dict) and not q.get("is_group_heading")
    )

    rows = build_tracking_rows(participants, base_url, by_participant, total_questions)
    extra_keys = sorted({
        str(key)
        for participant in participants
        for key in (participant.get("properties", {}).get("extra") or {})
    })
    columns = TRACKING_COLUMNS + [(f"extra:{key}", key, 16) for key in extra_keys]
    title = props.get("title") or "问卷"
    if fmt == "csv":
        return to_csv(rows, columns), f"{_safe(title)}-完成情况.csv"
    if fmt == "txt":
        # 匿名问卷没有逐人 token，导出的就是那一条共享链接。
        if props.get("anonymous"):
            share = ensure_share_token(survey_key, base_url)
            body = f"【{title}】匿名填写链接\n\n{share['link']}\n"
            return body.encode("utf-8"), f"{_safe(title)}-链接清单.txt"
        return to_text(rows, title), f"{_safe(title)}-链接清单.txt"
    return to_xlsx(rows, columns), f"{_safe(title)}-完成情况.xlsx"


def _safe(title: str) -> str:
    return "".join(c for c in title if c not in '\\/:*?"<>|').strip() or "问卷"


# ──────────────────────────────────────────────
# 题目结构体检
# ──────────────────────────────────────────────

def check_questionnaire(questions: list[dict], sections: list[dict] | None = None) -> list[str]:
    """编辑器的保存前体检。返回问题列表，空表示可以发布。

    这里只查“必然导致填答页崩掉”的结构问题，不查措辞和逻辑是否合理——
    那是顾问的判断，不该由代码替他做决定。
    """
    from app.services.survey.question_types import QUESTION_TYPES

    errors: list[str] = []
    if not isinstance(questions, list):
        return ["questions 必须是数组"]
    if sections is not None and not isinstance(sections, list):
        return ["sections 必须是数组"]

    ids: set[str] = set()
    for idx, q in enumerate(questions, start=1):
        if not isinstance(q, dict):
            errors.append(f"第 {idx} 题不是对象")
            continue
        qid = str(q.get("id") or "").strip()
        if not qid:
            errors.append(f"第 {idx} 题缺少 id")
            continue
        if qid in ids:
            errors.append(f"题号重复：{qid}")
        ids.add(qid)

        # 题组抬头（F9 之于 F9a/F9b）：没有选项是设计使然，不是缺漏
        if q.get("is_group_heading"):
            continue

        qtype = q.get("type")
        if qtype not in QUESTION_TYPES:
            errors.append(f"[{qid}] 未知题型：{qtype}")
            continue
        if qtype == "matrix":
            if not q.get("rows"):
                errors.append(f"[{qid}] 矩阵题缺少行")
            if not q.get("columns"):
                errors.append(f"[{qid}] 矩阵题缺少列")
        elif qtype in ("single", "multi", "rank", "gate", "scale"):
            if not q.get("options"):
                errors.append(f"[{qid}] 缺少选项")

    section_ids = {s.get("id") for s in (sections or []) if isinstance(s, dict)}
    for q in questions:
        if not isinstance(q, dict):
            continue
        section_id = q.get("section_id")
        if section_id and section_ids and section_id not in section_ids:
            errors.append(f"[{q.get('id')}] 所属章节不存在：{section_id}")
        condition = q.get("condition") or {}
        target = condition.get("question_id")
        if target and target not in ids:
            errors.append(f"[{q.get('id')}] 分支条件指向不存在的题：{target}")

    return errors


# ──────────────────────────────────────────────
# 链接与发送
# ──────────────────────────────────────────────

def build_links(survey_key: str, base_url: str, anonymous: bool | None = None) -> dict:
    """批量链接：署名模式每人一个 invite_token，匿名模式一个 share_token。"""
    from app.services.assessment_service import get_survey, list_participants

    survey = get_survey(survey_key)
    if not survey:
        raise ValueError("问卷不存在")
    props = survey.get("properties", {})
    is_anonymous = props.get("anonymous") if anonymous is None else anonymous

    if is_anonymous:
        share = ensure_share_token(survey_key, base_url)
        return {
            "anonymous": True,
            "link": share["link"],
            "items": [],
            "total": 0,
        }

    participants = list_participants(survey_key)
    items = []
    for participant in participants:
        p = participant.get("properties", {})
        token = p.get("invite_token", "")
        items.append({
            "key": participant.get("_key"),
            "name": p.get("name", ""),
            "department": p.get("department", ""),
            "level": p.get("level", ""),
            "email": p.get("email", ""),
            "wechat": p.get("wechat", ""),
            "status": p.get("status", ""),
            "link": f"{base_url.rstrip('/')}/survey/{token}" if token else "",
        })
    return {"anonymous": False, "items": items, "total": len(items),
            "wechat_text": wechat_text(props, items)}


def wechat_text(survey_title: str | dict, items: list[dict]) -> str:
    """微信只能半自动发：给一段可粘贴的文案 + 每人一条链接。"""
    title = survey_title.get("title", "") if isinstance(survey_title, dict) else str(survey_title)
    lines = [f"【{title}】填写邀请", "", "请点击以下链接作答（预计 10 分钟）：", ""]
    for item in items:
        lines.append(f"{item['name']}：{item['link']}")
    return "\n".join(lines)


def send_survey_emails(survey_key: str, base_url: str, participant_keys: list[str] | None = None,
                       subject: str | None = None, body: str | None = None) -> dict:
    """按人发邮件。返回 {sent: n, skipped: n, failed: [{name, email, error}]}。"""
    from app.services.assessment_service import (
        _get_svc, _now_iso, get_survey, list_participants,
    )
    from app.services.survey import notifier

    survey = get_survey(survey_key)
    if not survey:
        raise ValueError("问卷不存在")
    props = survey.get("properties", {})
    if props.get("anonymous"):
        raise ValueError("匿名问卷没有个人链接，请用共享链接发送")

    send_config = props.get("send_config") or {}
    subject_tpl = subject or send_config.get("email_subject") or notifier.DEFAULT_SUBJECT
    body_tpl = body or send_config.get("email_body") or notifier.DEFAULT_BODY
    sender_name = send_config.get("sender_name", "")

    wanted = set(participant_keys) if participant_keys else None
    svc = _get_svc()
    sent = skipped = 0
    failed: list[dict] = []

    for participant in list_participants(survey_key):
        p = participant.get("properties", {})
        pkey = participant.get("_key")
        if wanted is not None and pkey not in wanted:
            continue
        email = (p.get("email") or "").strip()
        if not email:
            skipped += 1
            continue

        context = {
            "name": p.get("name", ""),
            "department": p.get("department", ""),
            "survey_title": props.get("title", ""),
            "link": f"{base_url.rstrip('/')}/survey/{p.get('invite_token', '')}",
            "deadline": props.get("deadline") or "以通知为准",
        }
        try:
            notifier.send_email(
                email,
                notifier.render(subject_tpl, context),
                notifier.render(body_tpl, context),
                sender_name=sender_name,
            )
        except Exception as exc:  # noqa: BLE001 - 单封失败要让整批继续
            failed.append({"name": p.get("name", ""), "email": email, "error": str(exc)})
            continue

        sent += 1
        sent_at = _now_iso()
        # Re-read before writing. This loop runs one SMTP call per recipient, so
        # the snapshot taken at the top can be minutes old by now: writing the
        # stale props dict back would revert concurrent status/completion updates.
        fresh = svc.get_object(pkey) or participant
        fresh_props = dict(fresh.get("properties", {}))
        log = list(fresh_props.get("send_log") or [])
        log.append({"channel": "email", "to": email, "at": sent_at, "by": "system"})
        fresh_props["send_log"] = log[-20:]
        fresh_props["last_sent_at"] = sent_at
        svc._object_repo.update(pkey, {"properties": fresh_props})

    return {"sent": sent, "skipped": skipped, "failed": failed}
