"""
人才测评服务

OPI职业个性测评评分 + 一致性统计 + TANH分数转化 + STAR行为面谈AI分析 + 四四五人才模型评分 + PPTX报告组装
+ 问卷管理(Survey/Participant/Response CRUD)
"""

import json
import math
import os
import secrets
import threading
import copy
from pathlib import Path
from typing import Any
from datetime import datetime
from loguru import logger

DATA_DIR = Path(__file__).parent.parent.parent / "data" / "assessment"

# 提交去重按 (问卷, 参与者/设备) 加锁：同一人串行，不同人可并行。
# 全局锁会让几百人并发退化成单线程，这里必须按 key 分片。
_SUBMIT_LOCKS: dict[tuple[str, str], threading.Lock] = {}
_SUBMIT_LOCKS_GUARD = threading.Lock()


def submit_lock(survey_key: str, participant_key: str) -> threading.Lock:
    key = (survey_key, participant_key)
    with _SUBMIT_LOCKS_GUARD:
        lock = _SUBMIT_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _SUBMIT_LOCKS[key] = lock
        return lock


# ──────────────────────────────────────────────
# OPI 评分
# ──────────────────────────────────────────────

def load_opi_questions() -> dict:
    path = DATA_DIR / "opi_questions.json"
    if not path.exists():
        # The fixture ships with the repo but lives under a data dir that is
        # gitignored in some deployments. Fail with an actionable message
        # instead of a bare FileNotFoundError.
        raise RuntimeError(
            f"OPI 题库缺失：{path}。请从仓库 data/assessment/ 复制 opi_questions.json "
            f"与 opi_report_mappings.json 到该目录。"
        )
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def score_opi(responses: dict[str, dict], questions: list[dict]) -> dict:
    """计算OPI维度得分（含正负分分离）

    Returns:
        {dimension_scores, positive_scores, negative_scores,
         normalized_scores, ts_category_score, ...}
    """
    dim_scores: dict[str, float] = {}
    dim_positive: dict[str, int] = {}
    dim_negative: dict[str, int] = {}
    dim_item_counts: dict[str, int] = {}

    for q in questions:
        for item in q["items"]:
            code = item["dim_code"]
            if code not in dim_scores:
                dim_scores[code] = 0
                dim_positive[code] = 0
                dim_negative[code] = 0
                dim_item_counts[code] = 0
            dim_item_counts[code] += 1

    for q_idx_str, selection in responses.items():
        q_idx = int(q_idx_str)
        if q_idx >= len(questions):
            continue
        q = questions[q_idx]
        most_idx = selection.get("most")
        least_idx = selection.get("least")

        for i, item in enumerate(q["items"]):
            code = item["dim_code"]
            if i == most_idx:
                dim_scores[code] += 1
                dim_positive[code] += 1
            elif i == least_idx:
                dim_scores[code] -= 1
                dim_negative[code] -= 1

    def cat_avg(codes, score_map):
        vals = [score_map.get(c, 0) for c in codes if c in score_map]
        return round(sum(vals) / len(vals), 1) if vals else 0

    ts_codes = sorted([c for c in dim_scores if c.startswith("TS")])
    fe_codes = sorted([c for c in dim_scores if c.startswith("FE")])
    rp_codes = sorted([c for c in dim_scores if c.startswith("RP")])

    return {
        "dimension_scores": dim_scores,
        "positive_scores": dim_positive,
        "negative_scores": dim_negative,
        "item_counts": dim_item_counts,
        "ts_category_score": cat_avg(ts_codes, dim_scores),
        "fe_category_score": cat_avg(fe_codes, dim_scores),
        "rp_category_score": cat_avg(rp_codes, dim_scores),
    }


def compute_consistency(positive_scores: dict, negative_scores: dict) -> dict:
    """一致性/信度统计

    不一致性 = 2 * MIN(P, |N|) / (P + |N|)
    规则: >60% 维度不一致, >50%维度超10个 → 答卷无效
    """
    dim_consistency = {}
    inconsistent_dims = []
    over50_count = 0

    for code in positive_scores:
        p = positive_scores[code]
        n = abs(negative_scores.get(code, 0))
        total = p + n

        if total == 0:
            inconsistency = 0.0
        else:
            inconsistency = 2 * min(p, n) / total

        is_inconsistent = inconsistency > 0.6
        is_over50 = inconsistency > 0.5

        if is_inconsistent:
            inconsistent_dims.append(code)
        if is_over50:
            over50_count += 1

        dim_consistency[code] = {
            "positive": p,
            "negative_abs": n,
            "inconsistency": round(inconsistency, 4),
            "inconsistency_pct": f"{inconsistency:.1%}",
            "is_inconsistent": is_inconsistent,
            "is_over50": is_over50,
        }

    is_valid = over50_count <= 10

    return {
        "dimensions": dim_consistency,
        "inconsistent_dims": inconsistent_dims,
        "inconsistent_count": len(inconsistent_dims),
        "over50_count": over50_count,
        "is_valid": is_valid,
        "validity_note": "答卷有效" if is_valid else "答卷无效（随意作答）",
    }


def tanh_transform(
    scores: dict[str, float],
    B: float = 4.5,
    p: float = 1.5,
    k: float = 0.03,
    U: float = 10,
    L: float = 1,
) -> dict[str, float]:
    """TANH 非线性正态化转化

    S_orig >= 0: S_new = B + (U - B) * TANH(k * S_orig^p)
    S_orig <  0: S_new = B + (B - L) * TANH(k * |S_orig|^p)
    """
    converted = {}
    for code, s_orig in scores.items():
        if s_orig >= 0:
            s_new = B + (U - B) * math.tanh(k * (s_orig ** p))
        else:
            s_new = B + (B - L) * math.tanh(k * (abs(s_orig) ** p))
        converted[code] = round(s_new, 1)
    return converted


def analyze_opi(responses: dict, questions: list) -> dict:
    """完整OPI分析: 评分 + 一致性 + TANH转化"""
    scoring = score_opi(responses, questions)
    consistency = compute_consistency(scoring["positive_scores"], scoring["negative_scores"])
    converted = tanh_transform(scoring["dimension_scores"])

    def cat_avg(codes, score_map):
        vals = [score_map.get(c, 0) for c in codes if c in score_map]
        return round(sum(vals) / len(vals), 1) if vals else 0

    ts = [c for c in converted if c.startswith("TS")]
    fe = [c for c in converted if c.startswith("FE")]
    rp = [c for c in converted if c.startswith("RP")]

    return {
        "dimension_scores": scoring["dimension_scores"],
        "positive_scores": scoring["positive_scores"],
        "negative_scores": scoring["negative_scores"],
        "consistency": consistency,
        "converted_scores": converted,
        "ts_category": cat_avg(ts, converted),
        "fe_category": cat_avg(fe, converted),
        "rp_category": cat_avg(rp, converted),
    }


# ──────────────────────────────────────────────
# OPI 报告生成
# ──────────────────────────────────────────────

def load_report_mappings() -> dict:
    path = DATA_DIR / "opi_report_mappings.json"
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def map_dimensions_to_competencies(
    converted_scores: dict[str, float],
    mapping_dims: list[dict],
) -> list[dict]:
    """将32维度TANH转化分聚合为能力分数"""
    results = []
    for dim in mapping_dims:
        opi_dims = dim["opi_dims"]
        vals = [converted_scores.get(d, 4.5) for d in opi_dims if d in converted_scores]
        avg = round(sum(vals) / len(vals), 1) if vals else 4.5
        level = "高" if avg >= 6.5 else ("中" if avg >= 3.5 else "低")
        results.append({
            "code": dim["code"],
            "name": dim["name"],
            "score": avg,
            "level": level,
            "opi_dims": opi_dims,
            "low_desc": dim.get("low_desc", ""),
            "high_desc": dim.get("high_desc", ""),
        })
    return results


def generate_profile_report(converted_scores: dict, consistency: dict) -> dict:
    """生成 Profile 报告数据"""
    mappings = load_report_mappings()
    dims = mappings["profile"]["dimensions"]

    categories = {"TS": [], "FE": [], "RP": []}
    for d in dims:
        code = d["code"]
        score = converted_scores.get(code, 4.5)
        cat = d["category"]
        categories[cat].append({
            "code": code,
            "name": d["name"],
            "score": score,
            "low_label": d["low_label"],
            "high_label": d["high_label"],
            "low_desc": d["low_desc"],
            "high_desc": d["high_desc"],
            "interpretation": d["high_desc"] if score >= 5.5 else d["low_desc"],
        })

    return {
        "type": "profile",
        "title": "OPI 职业个性简介",
        "categories": {
            "TS": {"name": "思维策略", "dimensions": categories["TS"]},
            "FE": {"name": "情感与情绪", "dimensions": categories["FE"]},
            "RP": {"name": "人际关系", "dimensions": categories["RP"]},
        },
        "consistency": consistency,
    }


def generate_competency_report(converted_scores: dict, report_type: str) -> dict:
    """生成能力报告（通用/销售/领导力）"""
    mappings = load_report_mappings()
    report_config = mappings["competency_reports"].get(report_type)
    if not report_config:
        return {"error": f"Unknown report type: {report_type}"}

    comp_dims = map_dimensions_to_competencies(converted_scores, report_config["dimensions"])

    return {
        "type": report_type,
        "title": report_config["name"],
        "description": report_config["description"],
        "dimensions": comp_dims,
    }


# ──────────────────────────────────────────────
# STAR AI 提取 & 四四五评分
# ──────────────────────────────────────────────

STAR_EXTRACT_PROMPT = """你是一位资深的组织发展顾问。请从行为面谈记录中提取一个STAR案例。

请严格按照STAR框架提取，返回JSON格式：
{
    "situation": "现状：被试者当时面临的关键问题或挑战（含背景、角色、组织状态）",
    "target": "目标：该事项想要达成的具体目标是什么",
    "action": "行动：被试者为了实现上述目标，亲自采取了哪些关键行动（按编号列出，必须是明确做过的有针对性的行动，不是假想的）",
    "result": "结果：做了这些行动后产生的具体结果（必须与行动直接相关，且是被试者本人实现的，不是公司、他人或外部力量促成的）"
}

要求：
1. 尽量使用被试者的原话，保留关键细节
2. action 必须是被试者明确做过的事，不是想法或计划
3. result 必须与 action 直接因果相关，且区分个人贡献与组织/他人贡献
4. 提取本段文本中最突出的一个STAR案例"""


STAR_SCORING_PROMPT = """你是一位资深的人才评估专家，请根据STAR案例，按照"四四五人才模型"进行评估。

## 四四五人才模型

### 四层管理站位
- 战略决策层: 战略方向制定者，担负企业战略制定与关键决策
- 战略执行层: 战略执行者，新业务或关键问题突破者
- 部门运营层: 部门全面经营者，负责日常管理
- 业务执行层: 执行实操者，业务能手

### 四项管理能力 (每项: 具备/不足/缺失)
- 战略能力: 制定、实践战略并取得结果
- 变革能力: 管理转变和变革
- 高效体系构建能力: 构建高效率的体系
- 人才队伍建设能力: 提升员工能力和敬业度

### 五项基本素质 (每项: 0-3级)
- 主动性: 0=不主动, 1=主动行动, 2=主动思考快速行动, 3=未雨绸缪提前行动
- 概念思维: 0=想不清看不明, 1=简单类比, 2=触类旁通, 3=深入浅出
- 影响力: 0=不能影响, 1=直接说服, 2=设身处地, 3=综合策略
- 成就导向: 0=安于现状, 1=追求更好, 2=自设挑战性目标, 3=敢冒经过评估的风险
- 坚韧性: 0=扛不住, 1=压不垮, 2=干得成, 3=解除掉

### 人才类型判定
- 开创型人才: 五项素质全部≥2
- 守成型人才: 五项素质全部≥1，且坚韧性≥2
- 执行型人才: 五项素质全部≥1
- 非人才: 五项素质中有0

### 现岗胜任度
- 完全胜任: 站位匹配 + 管理能力全部具备
- 基本胜任: 站位匹配 + 管理能力部分具备
- 暂不胜任: 站位不匹配或管理能力缺失

请返回JSON格式：
{
    "management_level": "实际站位(四层之一)",
    "management_capabilities": {
        "战略能力": "具备/不足/缺失",
        "变革能力": "具备/不足/缺失",
        "高效体系构建能力": "具备/不足/缺失",
        "人才队伍建设能力": "具备/不足/缺失"
    },
    "potential_qualities": {
        "主动性": 0,
        "概念思维": 0,
        "影响力": 0,
        "成就导向": 0,
        "坚韧性": 0
    },
    "talent_type": "开创型/守成型/执行型/非人才",
    "position_match": "站位匹配/站位不匹配",
    "competency_level": "完全胜任/基本胜任/暂不胜任",
    "evaluation_opinion": "胜任度评价意见(2-3句话)",
    "deployment_suggestion": "任用建议(1-2句话)"
}"""


async def extract_star(transcript_text: str) -> dict:
    """AI提取STAR要素"""
    from app.services.ai_client import AIClient

    ai = AIClient()
    result = await ai.chat_json(
        system_prompt=STAR_EXTRACT_PROMPT,
        user_prompt=f"以下是行为面谈记录，请提取STAR要素：\n\n{transcript_text}",
    )
    return result


async def extract_star_for_case(transcript_text: str) -> dict:
    """AI提取单个案例的STAR要素（用于逐案例分段提取）"""
    import uuid
    from app.services.ai_client import AIClient

    ai = AIClient()
    star = await ai.chat_json(
        system_prompt=STAR_EXTRACT_PROMPT,
        user_prompt=f"以下是行为面谈记录的一个片段，请提取其中最突出的STAR案例：\n\n{transcript_text}",
    )
    return {
        "id": str(uuid.uuid4())[:8],
        "star_elements": {
            "situation": star.get("situation", ""),
            "target": star.get("target", star.get("task", "")),
            "action": star.get("action", ""),
            "result": star.get("result", ""),
        },
    }


async def score_four_five(star_elements: dict, employee_name: str = "", position: str = "") -> dict:
    """AI四四五评分"""
    from app.services.ai_client import AIClient

    ai = AIClient()
    star_text = json.dumps(star_elements, ensure_ascii=False, indent=2)
    user_msg = f"被评估人: {employee_name or '未知'}\n职位: {position or '未知'}\n\nSTAR案例:\n{star_text}"

    result = await ai.chat_json(
        system_prompt=STAR_SCORING_PROMPT,
        user_prompt=user_msg,
    )
    return result


# ──────────────────────────────────────────────
# PPTX 报告组装
# ──────────────────────────────────────────────

def assemble_report_slides(
    session_name: str,
    client_name: str,
    star_assessments: list[dict],
    opi_profiles: list[dict],
) -> list[dict]:
    """组装PPTX报告slide数据

    返回 pptx_renderer_v2 兼容的 slides 列表
    """
    slides = []

    # 封面
    slides.append({
        "title": "人才评估整体情况",
        "subtitle": f"{client_name or session_name}",
        "layout": "TITLE_01",
    })

    # 总体概况
    total = len(star_assessments)
    level_dist = {"战略决策层": 0, "战略执行层": 0, "部门运营层": 0, "业务执行层": 0, "非管理层": 0}
    talent_dist = {"开创型人才": 0, "守成型人才": 0, "执行型人才": 0, "非人才": 0}

    for a in star_assessments:
        props = a.get("properties", {})
        level = props.get("management_level", "")
        level_dist[level] = level_dist.get(level, 0) + 1
        tt = props.get("talent_type", "")
        key = f"{tt}人才" if tt in ("开创型", "守成型", "执行型") else tt
        talent_dist[key] = talent_dist.get(key, 0) + 1

    slides.append({
        "title": f"评估人员层级分布情况",
        "key_message": f"本次关键人才盘点共涉及{total}人",
        "bullets": [f"{k}: {v}人" for k, v in level_dist.items() if v > 0],
        "layout": "BULLET_01",
    })

    slides.append({
        "title": "五项素质人才类型评估情况",
        "bullets": [f"{k}: {v}人 ({round(v/total*100,1) if total else 0}%)" for k, v in talent_dist.items() if v > 0],
        "layout": "BULLET_01",
    })

    # 人才总览表
    table_rows = []
    for i, a in enumerate(star_assessments, 1):
        p = a.get("properties", {})
        pq = p.get("potential_qualities", {})
        table_rows.append({
            "序号": str(i),
            "姓名": p.get("employee_name", ""),
            "部门/项目": p.get("department", ""),
            "职位": p.get("position", ""),
            "实际站位": p.get("management_level", ""),
            "站位匹配": p.get("position_match", ""),
            "主动性": str(pq.get("主动性", "")),
            "概念思维": str(pq.get("概念思维", "")),
            "影响力": str(pq.get("影响力", "")),
            "成就导向": str(pq.get("成就导向", "")),
            "坚韧性": str(pq.get("坚韧性", "")),
            "人才类型": p.get("talent_type", ""),
        })

    slides.append({
        "title": "关键人才评估总览",
        "table": table_rows,
        "layout": "TABLE_01",
    })

    # 每人评估卡片
    for a in star_assessments:
        p = a.get("properties", {})
        name = p.get("employee_name", "未知")
        pos = p.get("position", "")

        # STAR案例：新流程存 star_cases，旧数据存顶层 star_elements
        star = p.get("star_elements") or {}
        if not star and p.get("star_cases"):
            selected = [
                c for c in p["star_cases"]
                if isinstance(c, dict) and c.get("selected_for_report", True)
            ]
            if selected:
                star = selected[0].get("star_elements") or {}
        if star:
            star_bullets = []
            for key, label in [("situation", "S"), ("target", "T"), ("task", "T"), ("action", "A"), ("result", "R")]:
                value = star.get(key)
                if value and not any(b.startswith(f"{label}:") for b in star_bullets):
                    star_bullets.append(f"{label}: {str(value)[:200]}")
            slides.append({
                "title": f"人才评估报告：{name} {pos}",
                "bullets": star_bullets[:6],
                "layout": "BULLET_01",
            })

        # 评估结果
        mc = p.get("management_capabilities", {})
        pq = p.get("potential_qualities", {})
        eval_bullets = [
            f"管理站位: {p.get('management_level', '')} ({p.get('position_match', '')})",
            f"战略能力: {mc.get('战略能力', '')} | 变革能力: {mc.get('变革能力', '')}",
            f"高效体系构建: {mc.get('高效体系构建能力', '')} | 人才队伍建设: {mc.get('人才队伍建设能力', '')}",
            f"五项素质: {'/'.join(str(v) for v in pq.values())}",
            f"人才类型: {p.get('talent_type', '')} | 胜任度: {p.get('competency_level', '')}",
        ]
        if p.get("evaluation_opinion"):
            eval_bullets.append(f"评价: {p['evaluation_opinion']}")
        if p.get("deployment_suggestion"):
            eval_bullets.append(f"建议: {p['deployment_suggestion']}")

        slides.append({
            "title": f"{name} {pos} — 评估结果",
            "bullets": eval_bullets,
            "layout": "BULLET_01",
        })

    return slides


# ──────────────────────────────────────────────
# 问卷管理 Survey / Participant / Response
# ──────────────────────────────────────────────

def _get_svc():
    from app.services.kernel.object_service import ObjectService
    from app.kernel.database import get_db
    return ObjectService(get_db())


def _now_iso() -> str:
    return datetime.utcnow().isoformat()


def _gen_token() -> str:
    return secrets.token_urlsafe(16)


# list_objects() takes a limit but defaults low; every survey/participant/response
# query used to pass a fixed limit and silently truncate. Page through the whole
# collection instead. The cap is a runaway guard, not an expected ceiling.
_OBJECTS_PAGE_SIZE = 500
_OBJECTS_MAX = 100_000


def _iter_objects(svc, model_key: str, capacity: int = _OBJECTS_MAX):
    """Yield every object of a model key, page by page."""
    offset = 0
    while offset < capacity:
        page = svc.list_objects(model_key, limit=_OBJECTS_PAGE_SIZE, offset=offset)
        if not page:
            return
        for item in page:
            yield item
        if len(page) < _OBJECTS_PAGE_SIZE:
            return
        offset += len(page)


# --- Survey CRUD ---

def create_survey(project_id: str, title: str, template: str,
                  description: str = "", anonymous: bool = False,
                  deadline: str | None = None) -> dict:
    from app.models.kernel.meta_model import ObjectCreate
    svc = _get_svc()
    props = {
        "project_id": project_id,
        "title": title,
        "description": description,
        "template": template,
        "status": "draft",
        "anonymous": anonymous,
        "deadline": deadline,
        "created_at": _now_iso(),
    }
    return svc.create_object(ObjectCreate(model_key="Assessment_Survey", properties=props))


def get_survey(key: str) -> dict | None:
    svc = _get_svc()
    return svc.get_object(key)


def clone_survey(survey_key: str, title: str | None = None) -> dict:
    """复刻问卷结构（题目/章节/量表/设置），不复制参与者与作答。

    新问卷始终是 draft、没有 share_token、deadline 清空：复刻出来是一份
    干净的底稿，发给谁、什么时候截止由使用者重新决定。
    """
    from app.models.kernel.meta_model import ObjectCreate

    source = get_survey(survey_key)
    if not source:
        raise ValueError("问卷不存在")
    props = source.get("properties", {})
    new_title = (title or f"{props.get('title') or '未命名问卷'}（副本）").strip()[:200]
    cloned = {
        "project_id": props.get("project_id"),
        "title": new_title,
        "description": props.get("description", ""),
        "template": props.get("template", "custom"),
        "status": "draft",
        "anonymous": bool(props.get("anonymous", False)),
        "deadline": None,
        "numbering": props.get("numbering") or "sequential",
        "questions": copy.deepcopy(props.get("questions") or []),
        "sections": copy.deepcopy(props.get("sections") or []),
        "scoring_model": copy.deepcopy(props.get("scoring_model")),
        "collect_identity": copy.deepcopy(props.get("collect_identity") or []),
        "send_config": copy.deepcopy(props.get("send_config")),
        "source_docx": props.get("source_docx") or "",
        "import_warnings": [],
        "created_at": _now_iso(),
    }
    return _get_svc().create_object(ObjectCreate(model_key="Assessment_Survey", properties=cloned))


def list_surveys(project_id: str) -> list[dict]:
    svc = _get_svc()
    return [
        s for s in _iter_objects(svc, "Assessment_Survey")
        if s.get("properties", {}).get("project_id") == project_id
    ]


# 可经 PATCH 修改的问卷字段。问卷内容（题目/章节/量表）也走这里。
SURVEY_UPDATABLE_FIELDS = (
    "title", "description", "anonymous", "deadline", "template",
    "questions", "sections", "scoring_model", "numbering",
    "share_token", "collect_identity", "send_config",
    "source_docx", "import_warnings", "access_code_hash",
)

# 对外契约字段：一旦发布，填答人看到的题目结构就不能再变。
# 只锁结构，标题/截止时间/发送配置这些不改变作答语义的字段仍可改。
SURVEY_STRUCTURE_FIELDS = ("questions", "sections", "scoring_model")


class SurveyStructureLocked(ValueError):
    """已发布/已关闭的问卷不能直接改题目结构，必须先取消发布回草稿。"""


def update_survey(key: str, updates: dict) -> dict:
    svc = _get_svc()
    existing = svc.get_object(key)
    if not existing:
        raise ValueError(f"Survey {key} not found")
    props = existing.get("properties", {})
    # 发布后再改题会让「正在填答的人」和「已收作答」处在不同版本：
    # 已收的 response 有 survey_version 指纹，但正在填的人拿到的是新旧混合结构，
    # 轻则答案对不上题号，重则条件跳转指向不存在的题。发布即冻结结构，
    # 要改先取消发布回草稿——链接会暂时不可用，但已收作答不丢。
    if props.get("status") in ("published", "closed"):
        locked = [field for field in SURVEY_STRUCTURE_FIELDS if field in updates]
        if locked:
            labels = {"questions": "题目", "sections": "章节", "scoring_model": "量表"}
            state = "已关闭" if props.get("status") == "closed" else "已发布"
            raise SurveyStructureLocked(
                f"问卷{state}，题目结构已锁定（" + "、".join(labels[f] for f in locked) + "）。"
                "请先「取消发布」回到草稿，修改后再重新发布；已收作答会保留。"
            )
    # 这里写库绕过了 ObjectService 的元模型校验，枚举值得自己挡。
    # 挡在写入端而不是渲染端：填写页拿到一个不认识的 numbering 只会静默按连续编号渲染，
    # 用户以为设置生效了，其实没有。
    if "numbering" in updates and updates["numbering"] not in ("sequential", "original"):
        raise ValueError(f"题号显示方式只能是 sequential 或 original，收到 {updates['numbering']!r}")
    for k in SURVEY_UPDATABLE_FIELDS:
        if k in updates:
            props[k] = updates[k]
    svc._object_repo.update(key, {"properties": props})
    return svc.get_object(key)


def publish_survey(key: str) -> dict:
    svc = _get_svc()
    existing = svc.get_object(key)
    if not existing:
        raise ValueError(f"Survey {key} not found")
    props = existing.get("properties", {})
    if props.get("status") == "closed":
        raise ValueError("问卷已关闭，不能重新发布；如需继续收集请新建问卷")
    if props.get("status") == "published":
        return existing
    if props.get("template") == "custom" and not props.get("questions"):
        raise ValueError("通用问卷还没有题目，先导入或编辑题目后再发布")
    if props.get("questions"):
        # 不看 template：template 是可通过 PATCH 改写的普通字段，
        # 用它当门禁开关等于把门禁本身变成可选项。只要带题目就必须结构完整。
        # 导入时不做硬拦截（用户要能进编辑器修），发布才是真正该拦住坏结构的地方：
        # 发出去之后填答人踩坑，顾问是收不回来的。
        from app.services.survey.ops import check_questionnaire

        problems = check_questionnaire(props.get("questions") or [], props.get("sections") or [])
        if problems:
            raise ValueError("题目结构还有问题，先修好再发布：" + "；".join(problems[:10]))
    props["status"] = "published"
    props["published_at"] = _now_iso()
    svc._object_repo.update(key, {"properties": props})
    return svc.get_object(key)


def close_survey(key: str) -> dict:
    svc = _get_svc()
    existing = svc.get_object(key)
    if not existing:
        raise ValueError(f"Survey {key} not found")
    props = existing.get("properties", {})
    if props.get("status") == "closed":
        return existing
    if props.get("status") != "published":
        raise ValueError("只有已发布的问卷才能关闭")
    props["status"] = "closed"
    props["closed_at"] = _now_iso()
    svc._object_repo.update(key, {"properties": props})
    return svc.get_object(key)


def reopen_survey(key: str) -> dict:
    """关闭后重新打开：恢复为 published，可以继续接收作答。

    已收作答保留；重新打开后新提交按当前题目版本计算。
    """
    svc = _get_svc()
    existing = svc.get_object(key)
    if not existing:
        raise ValueError(f"Survey {key} not found")
    props = existing.get("properties", {})
    if props.get("status") != "closed":
        return existing
    props["status"] = "published"
    props.pop("closed_at", None)
    svc._object_repo.update(key, {"properties": props})
    return svc.get_object(key)


def unpublish_survey(key: str) -> dict:
    """取消发布：published / closed → draft，解锁题目结构以便修改。

    取消发布后对外链接立即返回 403（草稿不可作答），已收作答原样保留；
    修改完成重新发布即可继续收集。published_at 一并清掉，避免列表把
    一份草稿显示成「已发布过」。
    """
    svc = _get_svc()
    existing = svc.get_object(key)
    if not existing:
        raise ValueError(f"Survey {key} not found")
    props = existing.get("properties", {})
    if props.get("status") not in ("published", "closed"):
        return existing
    props["status"] = "draft"
    props.pop("published_at", None)
    props.pop("closed_at", None)
    svc._object_repo.update(key, {"properties": props})
    return svc.get_object(key)


def delete_survey(key: str) -> bool:
    """删除问卷。判据是「有没有收到作答」，不是状态。

    原来的判据只看 status == draft，后果是误点发布之后再也删不掉：status 不在
    SURVEY_UPDATABLE_FIELDS 里，PATCH 改不回去，只能在列表里留一条死问卷。
    而真正不可逆的是已收的作答 —— 那份数据删了就真没了，问卷本身可以重建。
    所以：零作答一律可删（含已发布、已关闭），有作答一律不删，提示改成「关闭」。
    """
    svc = _get_svc()
    existing = svc.get_object(key)
    if not existing:
        return False
    # 这个接口的 key 来自路径，可以是任何对象的 _key。不校验类型的话，
    # 传一份作答的 key 进来就会把作答硬删掉（作答没有 list_responses 命中，
    # 「有作答不许删」的守卫根本不会触发）。类型校验是这里唯一的边界。
    if existing.get("model_key") != "Assessment_Survey":
        raise ValueError("该对象不是问卷，不能通过问卷接口删除")
    responses = list_responses(key)
    if responses:
        raise ValueError(
            f"该问卷已有 {len(responses)} 份作答，不能删除；"
            "如需停止收集请用「关闭问卷」，已有数据会保留"
        )
    # 名单没有作答就只是待发出的链接，问卷删掉后这些 token 指向不存在的问卷，
    # 留着只会在库里堆死行。一并清掉。
    for participant in list_participants(key):
        svc.delete_object(participant["_key"])
    svc.delete_object(key)
    return True


# --- Participant CRUD ---

def add_participant_rows(survey_key: str, project_id: str, rows: list[dict]) -> list[dict]:
    """按行批量建参与者。每行可带 name/department/email/wechat/employee_id。"""
    from app.models.kernel.meta_model import ObjectCreate
    svc = _get_svc()
    now = _now_iso()
    results = []
    for row in rows:
        name = str(row.get("name", "")).strip()
        if not name:
            continue
        props = {
            "survey_id": survey_key,
            "project_id": project_id,
            "name": name,
            "department": row.get("department", "") or "",
            "zone": row.get("zone", "") or "",
            "level": row.get("level", "") or "",
            "segment": row.get("segment", "") or "",
            "phone": row.get("phone", "") or "",
            "extra": row.get("extra") if isinstance(row.get("extra"), dict) else {},
            "email": row.get("email", "") or "",
            "wechat": row.get("wechat", "") or "",
            "employee_id": row.get("employee_id", "") or "",
            "invite_token": _gen_token(),
            "status": "invited",
            "invited_at": now,
        }
        obj = svc.create_object(ObjectCreate(model_key="Assessment_Participant", properties=props))
        results.append(obj)
    return results


def add_participants(survey_key: str, project_id: str, names: list[str],
                     department: str = "") -> list[dict]:
    return add_participant_rows(
        survey_key, project_id,
        [{"name": name, "department": department} for name in names],
    )


def list_participants(survey_key: str) -> list[dict]:
    svc = _get_svc()
    return [
        p for p in _iter_objects(svc, "Assessment_Participant")
        if p.get("properties", {}).get("survey_id") == survey_key
    ]


def get_participant_by_token(invite_token: str) -> dict | None:
    svc = _get_svc()
    repo = getattr(svc, "_object_repo", None)
    if repo is not None and hasattr(repo, "find_by_properties"):
        found = repo.find_by_properties(
            "Assessment_Participant", {"invite_token": invite_token}, limit=1
        )
        return found[0] if found else None
    for p in _iter_objects(svc, "Assessment_Participant"):
        if p.get("properties", {}).get("invite_token") == invite_token:
            return p
    return None


def find_survey_by_share_token(share_token: str) -> dict | None:
    svc = _get_svc()
    repo = getattr(svc, "_object_repo", None)
    if repo is not None and hasattr(repo, "find_by_properties"):
        found = repo.find_by_properties(
            "Assessment_Survey", {"share_token": share_token}, limit=1
        )
        return found[0] if found else None
    for item in _iter_objects(svc, "Assessment_Survey"):
        if item.get("properties", {}).get("share_token") == share_token:
            return item
    return None


def find_response_by_participant(survey_key: str, participant_key: str) -> dict | None:
    """按 (问卷, 参与者/设备) 查已有作答，用于“提交后不可再答”的判断。"""
    return _find_response(_get_svc(), survey_key, participant_key)


def delete_participant(participant_key: str) -> bool:
    svc = _get_svc()
    existing = svc.get_object(participant_key)
    if not existing:
        return False
    svc.delete_object(participant_key)
    return True


def get_participant(participant_key: str) -> dict | None:
    return _get_svc().get_object(participant_key)


# --- Response CRUD ---

def create_or_update_response(survey_key: str, project_id: str,
                              participant_key: str, participant_name: str,
                              template: str, answers: dict,
                              status: str = "in_progress",
                              extra_props: dict | None = None) -> dict:
    from app.models.kernel.meta_model import ObjectCreate
    svc = _get_svc()

    # Check for existing response
    existing_response = _find_response(svc, survey_key, participant_key)
    now = _now_iso()

    if existing_response:
        key = existing_response["_key"]
        props = existing_response.get("properties", {})

        # A submitted response is final. A later autosave must not push it back
        # to in_progress (it would drop out of stats and the results table) nor
        # overwrite the answers that were already graded.
        if props.get("status") == "submitted" and status != "submitted":
            return existing_response

        props["answers"] = answers
        props["status"] = status
        if status == "submitted":
            props["submitted_at"] = now
        props.update(extra_props or {})
        svc._object_repo.update(key, {"properties": props})
        return svc.get_object(key)
    else:
        props = {
            "survey_id": survey_key,
            "project_id": project_id,
            "participant_key": participant_key,
            "participant_name": participant_name,
            "template": template,
            "status": status,
            "answers": answers,
            "started_at": now,
        }
        # 匿名首次提交是「创建即 submitted」，不经过下面的更新分支。
        # 漏这一行会让匿名作答永远没有提交时间（结果表显示“-”）。
        if status == "submitted":
            props["submitted_at"] = now
        props.update(extra_props or {})
        try:
            return svc.create_object(ObjectCreate(model_key="Assessment_Response", properties=props))
        except Exception:
            # 跨 worker 并发提交时唯一索引会拒绝后到的那一条；如果对手已经
            # 落库，就把它的记录返回，对调用方表现为幂等成功。
            raced = _find_response(svc, survey_key, participant_key)
            if raced:
                return raced
            raise


def _sync_opi_profile(svc, survey_key: str, project_id: str,
                      participant_key: str, participant_name: str,
                      answers: dict, result: dict, now: str) -> str:
    """把问卷 OPI 作答同步成 OPI_Profile。

    团队统计与 PPTX 报告读的是 OPI_Profile，问卷提交只写 Assessment_Response
    会让两边永远为空。按 (survey, participant) 幂等；老档案没有这两个字段时
    退回 (project, employee_name) 匹配，避免重复建档。
    """
    props = {
        "project_id": project_id,
        "employee_name": participant_name,
        "survey_id": survey_key,
        "participant_key": participant_key,
        "status": "completed",
        "responses": answers,
        "dimension_scores": result["dimension_scores"],
        "positive_scores": result["positive_scores"],
        "negative_scores": result["negative_scores"],
        "consistency": result["consistency"],
        "converted_scores": result["converted_scores"],
        "normalized_scores": result["converted_scores"],
        "ts_category_score": result["ts_category"],
        "fe_category_score": result["fe_category"],
        "rp_category_score": result["rp_category"],
        "completed_at": now,
    }

    matches = svc._object_repo.find_by_properties(
        "OPI_Profile",
        {"survey_id": survey_key, "participant_key": participant_key},
        limit=1,
    )
    if not matches:
        candidates = svc._object_repo.list_by_properties(
            "OPI_Profile", {"project_id": project_id}, limit=200
        )
        matches = [
            item for item in candidates
            if item.get("properties", {}).get("employee_name") == participant_name
        ]

    if matches:
        existing = matches[0]
        merged = {**existing.get("properties", {}), **props}
        svc._object_repo.update(existing["_key"], {"properties": merged})
        return existing["_key"]

    from app.models.kernel.meta_model import ObjectCreate

    created = svc.create_object(ObjectCreate(model_key="OPI_Profile", properties=props))
    return created["_key"]


def submit_response_opi(survey_key: str, project_id: str,
                        participant_key: str, participant_name: str,
                        answers: dict) -> dict:
    """Submit OPI response: save + run analyze_opi + update participant status"""
    from app.models.kernel.meta_model import ObjectCreate
    svc = _get_svc()

    now = _now_iso()

    # Run OPI analysis
    questions_data = load_opi_questions()
    questions = questions_data["questions"]
    result = analyze_opi(answers, questions)

    # Create or update response with analysis
    existing_response = _find_response(svc, survey_key, participant_key)

    analysis_props = {
        "survey_id": survey_key,
        "project_id": project_id,
        "participant_key": participant_key,
        "participant_name": participant_name,
        "template": "opi",
        "status": "submitted",
        "answers": answers,
        "converted_scores": result["converted_scores"],
        "consistency": result["consistency"],
        "dimension_scores": result["dimension_scores"],
        "positive_scores": result["positive_scores"],
        "negative_scores": result["negative_scores"],
        "ts_category": result["ts_category"],
        "fe_category": result["fe_category"],
        "rp_category": result["rp_category"],
        "submitted_at": now,
    }

    if existing_response:
        key = existing_response["_key"]
        svc._object_repo.update(key, {"properties": analysis_props})
        response = svc.get_object(key)
    else:
        analysis_props["started_at"] = now
        response = svc.create_object(ObjectCreate(model_key="Assessment_Response", properties=analysis_props))

    # Update participant status
    _update_participant_status(svc, participant_key, response["_key"])

    # 同步档案给团队统计/报告使用；失败不能把已保存的作答回滚掉。
    profile_key = None
    try:
        profile_key = _sync_opi_profile(
            svc, survey_key, project_id, participant_key, participant_name,
            answers, result, now,
        )
    except Exception as exc:  # noqa: BLE001 - 档案同步失败要让提交继续
        logger.warning(f"OPI profile sync failed (survey={survey_key}): {exc}")

    return {"response": response, "analysis": result, "opi_profile_key": profile_key}


def get_response(response_key: str) -> dict | None:
    svc = _get_svc()
    return svc.get_object(response_key)


def list_responses(survey_key: str) -> list[dict]:
    svc = _get_svc()
    return [
        r for r in _iter_objects(svc, "Assessment_Response")
        if r.get("properties", {}).get("survey_id") == survey_key
    ]


# --- Stats ---

def compute_survey_stats(survey_key: str) -> dict:
    participants = list_participants(survey_key)
    total = len(participants)
    invited = sum(1 for p in participants if p.get("properties", {}).get("status") == "invited")
    in_progress = sum(1 for p in participants if p.get("properties", {}).get("status") == "in_progress")
    completed = sum(1 for p in participants if p.get("properties", {}).get("status") == "completed")

    # 人头统计（participants）与作答统计（responses）是两套口径：
    # 匿名问卷不建参与者，只看 participants 会显示 0 人完成，而结果表里明明有作答。
    responses = [
        r for r in _iter_objects(_get_svc(), "Assessment_Response")
        if r.get("properties", {}).get("survey_id") == survey_key
    ]
    submitted_responses = sum(
        1 for r in responses if r.get("properties", {}).get("status") == "submitted"
    )
    anonymous_submitted = sum(
        1 for r in responses
        if r.get("properties", {}).get("status") == "submitted"
        and str(r.get("properties", {}).get("participant_key") or "").startswith("anon_")
    )

    # 按片区：分子优先用名单里的部门（署名模式），没有名单时用「所在的片区」填空题。
    # 分母只可能来自名单；匿名问卷 total=0，前端按「已作答 + 占已作答比例」展示。
    survey = get_survey(survey_key)
    questions = (survey or {}).get("properties", {}).get("questions") or []
    zone_question_id = next(
        (
            q.get("id")
            for q in questions
            if q.get("type") == "text" and "片区" in str(q.get("title") or "")
        ),
        None,
    )
    participant_by_key = {p.get("_key"): p for p in participants}
    by_zone: dict[str, dict] = {}
    for response in responses:
        props = response.get("properties", {})
        if props.get("status") != "submitted":
            continue
        participant = participant_by_key.get(props.get("participant_key"))
        pprops = (participant or {}).get("properties", {})
        zone = pprops.get("zone") or pprops.get("department")
        if not zone and zone_question_id:
            zone = (props.get("answers") or {}).get(zone_question_id)
        zone = str(zone).strip() if zone not in (None, "") else "未填写"
        bucket = by_zone.setdefault(zone, {"submitted": 0, "total": 0, "completed": 0})
        bucket["submitted"] += 1

    for participant in participants:
        props = participant.get("properties", {})
        zone = str(props.get("zone") or props.get("department") or "").strip() or "未分组"
        bucket = by_zone.setdefault(zone, {"submitted": 0, "total": 0, "completed": 0})
        bucket["total"] += 1
        if props.get("status") == "completed":
            bucket["completed"] += 1

    # 按单选题分布：像 S1「岗位类别」这类人群题，实时看每类人交了多少份。
    # 只统计已提交作答；没作答的单独计数，不能混进任何一个人群。
    single_questions = [q for q in questions if q.get("type") == "single" and q.get("id")]
    counters: dict[str, dict[str, int]] = {q["id"]: {} for q in single_questions}
    by_day: dict[str, int] = {}
    durations: list[int] = []
    for response in responses:
        props = response.get("properties", {})
        if props.get("status") != "submitted":
            continue
        # 早期作答没有 submitted_at（当时提交流程还没写这个字段），退回开始日期，
        # 否则「每日提交」的合计会少于「已提交」总数，追踪页两个数字对不上。
        day = str(props.get("submitted_at") or props.get("started_at") or "")[:10]
        if day:
            by_day[day] = by_day.get(day, 0) + 1
        duration = props.get("duration_seconds")
        if isinstance(duration, (int, float)) and not isinstance(duration, bool):
            durations.append(int(duration))
        answers = props.get("answers") or {}
        for qid, counter in counters.items():
            raw = answers.get(qid)
            if isinstance(raw, list):
                raw = raw[0] if raw else None
            key = "" if raw in (None, "") else str(raw)
            counter[key] = counter.get(key, 0) + 1

    by_question: dict[str, dict] = {}
    for q in single_questions:
        qid = q["id"]
        counter = counters[qid]
        options = [
            {
                "value": str(o.get("value")),
                "label": str(o.get("label") or o.get("value") or ""),
                "count": counter.get(str(o.get("value")), 0),
            }
            for o in (q.get("options") or [])
        ]
        known = {o["value"] for o in options}
        # 值不在选项里（旧卷改过选项）也算「未作答」，否则会出现对不上选项的幽灵数字。
        unmatched = sum(n for k, n in counter.items() if k and k not in known)
        by_question[qid] = {
            "question_id": qid,
            "title": str(q.get("title") or ""),
            "options": options,
            "unanswered": counter.get("", 0) + unmatched,
            "total": submitted_responses,
        }

    # 答题时长：只有前端计时有效（30 秒—4 小时）的作答才落库，其余算「未计时」。
    # 分桶是为了让顾问一眼看到「秒填」那一撮人，而不是只看平均值被拉平。
    duration_buckets = [
        ("lt2", "<2 分钟", 0, 120),
        ("2to5", "2—5 分钟", 120, 300),
        ("5to10", "5—10 分钟", 300, 600),
        ("10to20", "10—20 分钟", 600, 1200),
        ("gt20", "20 分钟以上", 1200, None),
    ]
    bucket_counts = [
        {
            "key": key,
            "label": label,
            "count": sum(
                1 for d in durations
                if d >= low and (high is None or d < high)
            ),
        }
        for key, label, low, high in duration_buckets
    ]
    durations.sort()
    median_seconds = None
    if durations:
        mid = len(durations) // 2
        median_seconds = (
            durations[mid]
            if len(durations) % 2
            else (durations[mid - 1] + durations[mid]) / 2
        )
    duration_stats = {
        "n": len(durations),
        "median_seconds": median_seconds,
        "buckets": bucket_counts,
        "unknown": submitted_responses - len(durations),
    }

    # 人群题优先用 scoring_model 里声明的分层字段；没有声明就退到第一道单选题。
    scoring = (survey or {}).get("properties", {}).get("scoring_model") or {}
    segment_question_id = next(
        (s.get("by") for s in (scoring.get("segments") or []) if s.get("by")),
        None,
    )
    if segment_question_id not in by_question:
        segment_question_id = single_questions[0]["id"] if single_questions else None

    by_dept: dict[str, dict] = {}
    for p in participants:
        props = p.get("properties", {})
        dept = props.get("department", "未分组")
        if dept not in by_dept:
            by_dept[dept] = {"total": 0, "completed": 0}
        by_dept[dept]["total"] += 1
        if props.get("status") == "completed":
            by_dept[dept]["completed"] += 1

    return {
        "total": total,
        "invited": invited,
        "in_progress": in_progress,
        "completed": completed,
        "completion_rate": round(completed / total, 3) if total > 0 else 0,
        "by_department": by_dept,
        "submitted_responses": submitted_responses,
        "anonymous_submitted": anonymous_submitted,
        "by_zone": by_zone,
        "zone_question_id": zone_question_id,
        "by_question": by_question,
        "by_day": by_day,
        "duration": duration_stats,
        "segment_question_id": segment_question_id,
    }


# --- Internal helpers ---

def _find_response(svc, survey_key: str, participant_key: str) -> dict | None:
    repo = getattr(svc, "_object_repo", None)
    if repo is not None and hasattr(repo, "find_by_properties"):
        found = repo.find_by_properties(
            "Assessment_Response",
            {"survey_id": survey_key, "participant_key": participant_key},
            limit=1,
        )
        return found[0] if found else None
    for r in _iter_objects(svc, "Assessment_Response"):
        props = r.get("properties", {})
        if props.get("survey_id") == survey_key and props.get("participant_key") == participant_key:
            return r
    return None


def _update_participant_status(svc, participant_key: str, response_key: str):
    existing = svc.get_object(participant_key)
    if not existing:
        return
    props = existing.get("properties", {})
    props["status"] = "completed"
    props["response_key"] = response_key
    props["completed_at"] = _now_iso()
    svc._object_repo.update(participant_key, {"properties": props})
