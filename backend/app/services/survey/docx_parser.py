"""DOCX 问卷解析（L1 规则层）。

针对本系统客户问卷的排版习惯设计，核心约定来自《泸州特曲中长期激励诊断
员工调研问卷 V3.3》：

* 红字（#C00000）= 人力资源部/平台设置说明，**不对填答人展示**
* 黑字（#1C1C1C）= 对客内容
* 模块标题：``A　现行激励：目标与规则是否讲得清（5 题）``
* 题目：``A1　对以下事项，您的清楚程度如何？（每行单选）``
* 题下标签：``【全员｜矩阵｜对应RP2、RP6】`` → 投放对象 ｜ 题型 ｜ 研究问题
* 选项：``1　片/战区负责人（含大区经理）``，可跨多个段落连续编号
* 矩阵列：``1 完全不清楚　2 不太清楚 ...``（数字后可能是半角空格）
* 矩阵行：``a　我本业务年度的目标是如何确定并下达给我的``

解析结果**永远**进编辑器人工确认，不自动发布：本层的职责是把 90% 的机械
工作做掉并把剩下 10% 的异常显式标成 warning，而不是假装能全自动。
"""
from __future__ import annotations

import io
import re
from dataclasses import dataclass, field
from typing import Any

# --------------------------------------------------------------------------
# 正则
# --------------------------------------------------------------------------

# 题目行：A1 / S1 / F9a，其后必须是空白、全角空格或左括号，
# 否则 "A10" 会被误当成 "A1" + "0…"，"F2、F3、F4 为机制取向题" 这类
# 附录里的正文也会被误判成题目。
_RE_QUESTION = re.compile(r"^([A-Z]\d+[a-z]?)(?=[\s　（(]|$)(.*)$")
# 附录起点：之后的正文/表格不再参与题目抽取
_RE_APPENDIX = re.compile(r"^附\s*录")
# 题下标签：【全员｜单选｜对应RP6】
_RE_TAG = re.compile(r"^【(.+?)】\s*$")
# 章节标题：``A　现行激励：目标与规则是否讲得清（5 题）`` 或 ``S　甄别与分层（2 题）``
# 冒号后的部分是章节说明，可选。
_RE_SECTION = re.compile(r"^([A-Z])[\s　]+([^：:]{2,80})(?:[：:]\s*(.*))?$")
# 矩阵行：a　文本 / a 文本
_RE_MATRIX_ROW = re.compile(r"^([a-z])[\s　]+(.+)$")
# “行：” / “选项：” 前缀（F2、F7 的写法）
_RE_ROWS_PREFIX = re.compile(r"^(?:行|条目)[：:]\s*(.+)$")
_RE_COLS_PREFIX = re.compile(r"^(?:选项|列)[：:]\s*(.+)$")
# 序号分隔：数字或字母 + 空白。宽松版用于矩阵列行（``1 完全不清楚`` 用半角空格）。
_RE_ENUM_TOKEN = re.compile(r"(?<![\dA-Za-z])(\d{1,2}|[a-z])[\s　]+")
# 严格版：只认全角空格。选项列表一律用全角，选项文字内部的数字只跟半角空格，
# 靠这一条把 ``1　不满 2 年`` 里的 ``2 `` 排除掉。
_RE_ENUM_TOKEN_STRICT = re.compile(r"(?<![\dA-Za-z])(\d{1,2}|[a-z])　+")

# 题型关键词 → 归一化类型
_TYPE_KEYWORDS = [
    ("矩阵", "matrix"),
    ("排序", "rank"),
    ("多选", "multi"),
    ("单选题", "single"),
    ("单选", "single"),
    ("主观题", "text"),
    ("填空", "text"),
    ("问答", "text"),
]

# 投放对象 → 归一化 audience
_AUDIENCE_ALIASES = {
    "全员": "all",
    "全体": "all",
    "业务管理序列": "biz",
    "职能序列": "func",
    "十四五对象": "legacy",
    "片/战区负责人": "region_head",
    "片战区负责人": "region_head",
}


# --------------------------------------------------------------------------
# 数据结构
# --------------------------------------------------------------------------
@dataclass
class ParsedQuestion:
    id: str
    type: str
    title: str
    section_id: str = ""
    required: bool = True
    audience: str = "all"
    audience_raw: str = ""
    research_questions: str = ""               # 题下标签里的 RP 编号
    compound: bool = False                     # 一段含多个子问题，待人工拆分
    is_group_heading: bool = False             # 只是子题的分组标题（如 F9）
    description: str | None = None
    options: list[dict] = field(default_factory=list)
    rows: list[dict] = field(default_factory=list)
    columns: list[dict] = field(default_factory=list)
    max_select: int | None = None
    max_chars: int | None = None
    condition: dict | None = None
    conditional_on: str | None = None          # 条件来源的可读标注，供编辑者核对
    notes: list[str] = field(default_factory=list)   # 红字说明，仅供编辑者参考
    raw: str = ""


@dataclass
class ParseResult:
    title: str = ""
    intro: list[str] = field(default_factory=list)
    sections: list[dict] = field(default_factory=list)
    questions: list[dict] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    confidence: float = 0.0
    stats: dict = field(default_factory=dict)


# --------------------------------------------------------------------------
# 基础工具
# --------------------------------------------------------------------------
def _is_red(rgb: Any) -> bool:
    """判断颜色是否为“内部说明”红色。取不到颜色时按可见内容处理（fail-open）。"""
    if rgb is None:
        return False
    try:
        r = int(str(rgb)[0:2], 16)
        g = int(str(rgb)[2:4], 16)
        b = int(str(rgb)[4:6], 16)
    except (ValueError, IndexError):
        return False
    return r >= 150 and g <= 90 and b <= 90


def _paragraph_color(paragraph) -> Any:
    """取段落内出现最多的显式字体颜色。"""
    counts: dict[str, int] = {}
    for run in paragraph.runs:
        try:
            color = run.font.color
            rgb = color.rgb if color is not None else None
        except Exception:
            rgb = None
        if rgb is not None:
            counts[str(rgb)] = counts.get(str(rgb), 0) + 1
    if not counts:
        return None
    return max(counts.items(), key=lambda kv: kv[1])[0]


def _split_enum(text: str, start_kind: str = "digit", start_at: int | str = 1) -> list[tuple[str, str]]:
    """按“序号必须连续递增”切分 ``1 x　2 y　3 z`` 形式的文本。

    为什么不能简单按空白切：选项文字本身可能以数字开头（``1　1 年以内``），
    只有"下一个期望的序号"才是真正的分隔符。

    分隔符强度要区分：
    * 选项列表用**全角空格**（``1　已足额兑到``）
    * 矩阵列行用**半角空格**（``1 完全不清楚``）

    做法是分别用严格（仅全角）和宽松（任意空白）两种分隔符各扫一遍，
    取能切出更多连续序号的那个；数量相同则用严格的 —— 因为
    ``1　不满 2 年　2　2—5 年`` 里那半个 ``2 `` 只有宽松版会上当。

    返回 [(序号, 文本), ...]，序号为原始字符串。
    """
    strict = _scan_enum(text, start_kind, start_at, _RE_ENUM_TOKEN_STRICT)
    loose = _scan_enum(text, start_kind, start_at, _RE_ENUM_TOKEN)
    return loose if len(loose) > len(strict) else strict


def _scan_enum(
    text: str,
    start_kind: str,
    start_at: int | str,
    token_re: re.Pattern,
) -> list[tuple[str, str]]:
    if start_kind == "digit":
        expected: int | str = int(start_at)

        def next_of(value: str) -> int | str:
            return int(value) + 1
    else:
        expected = str(start_at)

        def next_of(value: str) -> int | str:
            return chr(ord(value) + 1)

    accepted: list[tuple[int, int, str]] = []
    for m in token_re.finditer(text):
        value = m.group(1)
        if start_kind == "digit":
            if not value.isdigit() or int(value) != expected:
                continue
        else:
            if not value.isalpha() or value != expected:
                continue
        accepted.append((m.start(), m.end(), value))
        expected = next_of(value)

    if not accepted:
        return []

    result: list[tuple[str, str]] = []
    for idx, (_start, label_from, value) in enumerate(accepted):
        label_to = accepted[idx + 1][0] if idx + 1 < len(accepted) else len(text)
        label = text[label_from:label_to].strip(" 　，,；;")
        result.append((value, label))
    return result


def _to_options(pairs: list[tuple[str, str]]) -> list[dict]:
    return [{"value": v, "label": label} for v, label in pairs]


def _parse_tag(text: str) -> tuple[str, str, str]:
    """解析【投放对象｜题型｜研究问题】 → (audience_raw, type, rp)。"""
    inner = text.strip("【】").strip()
    parts = [p.strip() for p in re.split(r"[｜|]", inner) if p.strip()]
    audience_raw = parts[0] if parts else "全员"
    qtype_raw = parts[1] if len(parts) > 1 else ""
    rp = parts[2] if len(parts) > 2 else ""

    qtype = "single"
    for keyword, normalized in _TYPE_KEYWORDS:
        if keyword in qtype_raw:
            qtype = normalized
            break

    # 排序题必然多选，单独标注
    if "排序" in qtype_raw:
        qtype = "rank"

    return audience_raw, qtype, rp


def _normalize_audience(raw: str) -> str:
    base = raw.split("·")[0].strip()
    if base in _AUDIENCE_ALIASES:
        return _AUDIENCE_ALIASES[base]
    for key, value in _AUDIENCE_ALIASES.items():
        if key in base:
            return value
    return "all"


def _extract_limit(text: str) -> int | None:
    """从题干里读“最多选 N 项”。"""
    m = re.search(r"最多选\s*(\d+)\s*项", text)
    return int(m.group(1)) if m else None


def _extract_char_limit(text: str) -> int | None:
    m = re.search(r"(\d+)\s*字以内", text)
    return int(m.group(1)) if m else None


# --------------------------------------------------------------------------
# 主解析
# --------------------------------------------------------------------------
class DocxQuestionnaireParser:
    """把 DOCX 解析成归一化问卷结构。"""

    def __init__(self) -> None:
        self.result = ParseResult()
        self.sections: list[dict] = []
        self.questions: list[ParsedQuestion] = []
        self._current_section_id = "sec_0"
        self._current: ParsedQuestion | None = None
        self._in_body = False
        self._in_appendix = False
        self._pending_columns: bool = False
        self._unparsed: list[str] = []
        self._recognized_blocks = 0
        self._total_blocks = 0

    # -- 入口 ------------------------------------------------------------
    def parse_bytes(self, content: bytes) -> ParseResult:
        from docx import Document

        from app.services.survey.uploads import ensure_archive_within_limit

        # Reject decompression bombs before python-docx expands the package.
        ensure_archive_within_limit(content)
        document = Document(io.BytesIO(content))
        return self.parse_document(document)

    def parse_document(self, document) -> ParseResult:
        from docx.table import Table
        from docx.text.paragraph import Paragraph

        for child in document.element.body.iterchildren():
            tag = child.tag.split("}")[-1]
            if tag == "p":
                self._handle_paragraph(Paragraph(child, document))
            elif tag == "tbl":
                self._handle_table(Table(child, document))

        self._finalize()
        return self.result

    # -- 段落处理 --------------------------------------------------------
    def _handle_paragraph(self, paragraph) -> None:
        text = paragraph.text.strip()
        if not text:
            return

        self._total_blocks += 1
        red = _is_red(_paragraph_color(paragraph))

        if not self._in_body:
            # 第一个章节标题（红字也算，因为模块标题就是红字）之后才算正文
            if self._looks_like_section(text):
                self._in_body = True
                self._start_section(text)
                self._recognized_blocks += 1
                return
            self._collect_front_matter(text, red)
            self._recognized_blocks += 1
            return

        # 附录是分析口径说明，不是题目。从“附录一”开始一律不再抽取题目，
        # 否则 “F2、F3、F4 为机制取向题…” 这类正文会被误判成题号。
        if _RE_APPENDIX.match(text):
            self._in_appendix = True
            self._current = None
            self.result.notes.append(text)
            self._recognized_blocks += 1
            return
        if self._in_appendix:
            self.result.notes.append(text)
            self._recognized_blocks += 1
            return

        # 题下标签本身就是红字（【全员｜矩阵｜对应RP2】），必须先于红字分支判断，
        # 否则题型、投放对象会全部丢失，所有题都退化成单选。
        if _RE_TAG.match(text):
            self._apply_tag(text)
            self._recognized_blocks += 1
            return

        if red:
            self._handle_note(text)
            self._recognized_blocks += 1
            return

        if self._looks_like_section(text):
            self._start_section(text)
            self._recognized_blocks += 1
            return

        if _RE_QUESTION.match(text):
            self._start_question(text)
            self._recognized_blocks += 1
            return

        if self._append_body(text):
            self._recognized_blocks += 1
            return

        self._unparsed.append(text)

    def _collect_front_matter(self, text: str, red: bool) -> None:
        if red:
            self.result.notes.append(text)
            return
        if not self.result.title and len(text) <= 40:
            self.result.title = text
        elif (
            self.result.title
            and not self.result.intro
            and len(text) <= 20
            and "｜" not in text
        ):
            # 封面常见两行：「项目名」+「员工调研问卷」
            self.result.title = f"{self.result.title}｜{text}"
        elif text not in self.result.intro:
            self.result.intro.append(text)

    def _looks_like_section(self, text: str) -> bool:
        m = _RE_SECTION.match(text)
        if not m:
            return False
        # 排除题目行被误判：A1 后面紧跟的是空格，而章节是 "A　标题：说明"
        return not re.match(r"^[A-Z]\d", text)

    def _start_section(self, text: str) -> None:
        m = _RE_SECTION.match(text)
        assert m
        letter, name, rest = m.group(1), m.group(2).strip(), m.group(3)
        title = f"{name}：{rest}".strip("：: ") if rest else name
        section_id = f"sec_{letter}"
        self._current_section_id = section_id
        self.sections.append({"id": section_id, "title": title, "condition": None})
        self._current = None

    def _handle_note(self, text: str) -> None:
        """红字：模块级说明归 notes，题下说明挂到当前题。"""
        if self._looks_like_section(text):
            self._start_section(text)
            return
        if self._current is not None:
            self._current.notes.append(text)
        else:
            self.result.notes.append(text)

    # -- 题目 ------------------------------------------------------------
    def _start_question(self, text: str) -> None:
        m = _RE_QUESTION.match(text)
        assert m
        qid, rest = m.group(1), m.group(2).strip()

        # 同一段里可能内联了选项：F9a　近五年…：1　没有　2　1 次
        stem, inline_options = self._split_inline_options(rest)

        qtype = "single"
        title = stem

        q = ParsedQuestion(
            id=qid,
            type=qtype,
            title=title,
            section_id=self._current_section_id,
            raw=text,
        )
        self.questions.append(q)
        self._current = q
        self._pending_columns = False

        if inline_options:
            self._apply_options(inline_options)

    def _split_inline_options(self, rest: str) -> tuple[str, str | None]:
        """题干里内联「：1　选项　2　选项」时拆开。"""
        m = re.search(r"[：:]\s*(1[\s　])", rest)
        if not m:
            return rest, None
        stem = rest[: m.start()].strip()
        inline = rest[m.start() + 1:].strip()
        pairs = _split_enum(inline)
        if len(pairs) < 2:
            return rest, None
        return stem, inline

    def _apply_tag(self, text: str) -> None:
        if self._current is None:
            return
        audience_raw, qtype, rp = _parse_tag(text)
        self._current.audience_raw = audience_raw
        self._current.audience = _normalize_audience(audience_raw)
        self._current.research_questions = rp
        self._current.type = qtype
        if "条件" in audience_raw:
            self._current.required = True
        if "可不答" in self._current.title:
            self._current.required = False

        # 复合题型（“单选 + 单选”）在一段里塞了两个子问题，解析器不猜拆分，
        # 标出来交给编辑器人工拆 —— 猜错比不拆更贵。
        if "+" in text or "＋" in text:
            self._current.compound = True
            self.result.warnings.append(
                f"[{self._current.id}] 复合题型（{text.strip('【】')}），需在编辑器中拆成子题"
            )

        if qtype == "matrix":
            self._pending_columns = True
        if qtype in ("multi", "rank"):
            limit = _extract_limit(self._current.title)
            if limit:
                self._current.max_select = limit
        if qtype == "text":
            limit = _extract_char_limit(self._current.title)
            if limit:
                self._current.max_chars = limit

    # -- 正文（选项 / 矩阵行 / 说明）--------------------------------------
    def _append_body(self, text: str) -> bool:
        q = self._current
        if q is None:
            return False

        # “行：a … b …” / “选项：1 … 2 …”
        m_rows = _RE_ROWS_PREFIX.match(text)
        if m_rows:
            raw = m_rows.group(1)
            pairs = _split_enum(raw, start_kind="alpha", start_at=chr(ord("a") + len(q.rows)))
            if pairs:
                q.rows.extend(_to_options(pairs))
                q.type = "matrix"
                return True
            # 无字母序号的写法：``行：季度激励　/　半年度激励　/　年度激励``
            parts = [p.strip() for p in re.split(r"[　/／|]+", raw) if p.strip()]
            if parts:
                base = len(q.rows)
                q.rows.extend(
                    {"value": f"r{base + i + 1}", "label": label} for i, label in enumerate(parts)
                )
                q.type = "matrix"
                return True
            return False

        m_cols = _RE_COLS_PREFIX.match(text)
        if m_cols:
            pairs = _split_enum(m_cols.group(1), start_kind="digit", start_at=1)
            if pairs:
                q.columns.extend(_to_options(pairs))
                q.type = "matrix"
                self._pending_columns = False
                return True
            return False

        # 矩阵：标签后的第一段是列，其后 a/b/c… 是行
        if q.type == "matrix" and self._pending_columns:
            pairs = _split_enum(text, start_kind="digit", start_at=1)
            if len(pairs) >= 2:
                q.columns.extend(_to_options(pairs))
                self._pending_columns = False
                return True

        if q.type == "matrix":
            rows = _split_enum(text, start_kind="alpha", start_at=chr(ord("a") + len(q.rows)))
            if rows:
                q.rows.extend(_to_options(rows))
                return True

        if _RE_MATRIX_ROW.match(text) and q.type == "matrix":
            rows = _split_enum(text, start_kind="alpha", start_at=chr(ord("a") + len(q.rows)))
            if rows:
                q.rows.extend(_to_options(rows))
                return True

        # 普通题：以连续序号开头的一段或多段 = 选项
        pairs = _split_enum(text, start_kind="digit", start_at=len(q.options) + 1)
        if len(pairs) >= 1:
            self._apply_options(text)
            return True

        # 其它黑字段落 = 题干补充说明（对客可见）
        if q.description:
            q.description = f"{q.description}\n{text}"
        else:
            q.description = text
        return True

    def _apply_options(self, text: str) -> None:
        q = self._current
        if q is None:
            return
        pairs = _split_enum(text, start_kind="digit", start_at=len(q.options) + 1)
        if not pairs:
            return
        q.options.extend(_to_options(pairs))
        if q.type in ("multi", "rank") and q.max_select is None:
            limit = _extract_limit(q.title)
            if limit:
                q.max_select = limit

    # -- 表格（附录）-----------------------------------------------------
    def _handle_table(self, table) -> None:
        """附录表格不参与题目抽取，只记录，避免污染题库。"""
        try:
            header = [c.text.strip() for c in table.rows[0].cells]
        except (IndexError, AttributeError):
            return
        self.result.notes.append(f"[表格已忽略] 表头={header}")

    # -- 收尾 ------------------------------------------------------------
    def _finalize(self) -> None:
        # 先去重再推导条件：条件按题号引用，题号改过之后再算才不会指错。
        seen: set[str] = set()
        for q in self.questions:
            if q.id in seen:
                self.result.warnings.append(f"题号重复：{q.id}（后者已重命名为 {q.id}_2）")
                q.id = f"{q.id}_2"
            seen.add(q.id)

        # 补章节条件与常见分支
        self._derive_conditions()

        # 分组标题：自身无选项，且存在**紧邻一层**的子题（F9 → F9a/F9b/F9c）。
        # 不能用 startswith：A1 会把 A10 当成自己的子题，把一道真题目静默改成抬头。
        for q in self.questions:
            if q.options or q.rows or q.columns:
                continue
            child = re.compile(rf"^{re.escape(q.id)}[a-z]$")
            if any(o.id != q.id and child.match(o.id) for o in self.questions):
                q.is_group_heading = True
                # 抬头不承载作答。留着 required=True 会让「必答未填」的校验把它算进去，
                # 填答人永远交不上来。
                q.required = False
                continue
            if q.type in ("single", "multi", "rank", "gate"):
                self.result.warnings.append(f"[{q.id}] 未识别到选项，需手工补全")
            if q.type == "matrix" and (not q.rows or not q.columns):
                self.result.warnings.append(f"[{q.id}] 矩阵缺行或缺列，需手工补全")

        for text in self._unparsed[:20]:
            self.result.warnings.append(f"未能识别的内容：{text[:60]}")

        self.result.sections = self.sections
        self.result.questions = [self._to_dict(q, i) for i, q in enumerate(self.questions, 1)]
        self.result.confidence = (
            round(self._recognized_blocks / self._total_blocks, 3) if self._total_blocks else 0.0
        )
        self.result.stats = {
            "blocks": self._total_blocks,
            "recognized": self._recognized_blocks,
            # 抬头不是题，统计里不算
            "questions": sum(1 for q in self.questions if not q.is_group_heading),
            "sections": len(self.sections),
            "warnings": len(self.result.warnings),
        }

    def _to_dict(self, q: ParsedQuestion, seq: int) -> dict:
        data: dict[str, Any] = {
            "id": q.id,
            "seq": seq,
            "type": q.type,
            "section_id": q.section_id,
            "title": q.title,
            "required": q.required,
            "audience": q.audience,
            "audience_raw": q.audience_raw,
            "research_questions": q.research_questions,
            "compound": q.compound,
            "is_group_heading": q.is_group_heading,
            "options": q.options,
            "rows": q.rows,
            "columns": q.columns,
            "condition": q.condition,
            "conditional_on": q.conditional_on,
            "description": q.description,
            "notes": q.notes,
        }
        if q.max_select is not None:
            data["max_select"] = q.max_select
        if q.max_chars is not None:
            data["max_chars"] = q.max_chars
        if not q.required:
            data["required"] = False
        return data

    # -- 分支推导 --------------------------------------------------------
    def _derive_conditions(self) -> None:
        """把「投放对象」翻译成条件表达式。

        这是**可读的显式映射**，不是猜测：问卷的投放对象只有这几种，
        每一种都对应一个明确的甄别题选项集合。推导结果会标成
        ``conditional_on``，编辑器里可逐题确认。
        """
        audience_conditions = {
            "biz": {"question_id": "S1", "op": "in", "values": ["1", "2", "3"]},
            "func": {"question_id": "S1", "op": "in", "values": ["4", "5"]},
            "region_head": {"question_id": "S1", "op": "eq", "value": "1"},
            "legacy": {"question_id": "D0", "op": "eq", "value": "1"},
        }

        for q in self.questions:
            # 「条件作答」优先：它的触发条件来自上一题，而不是甄别题，
            # 例如 B2 只在 B1 选“兑到一部分/未兑到”时出现。
            if "条件作答" in q.audience_raw:
                prev = self._previous_question(q)
                if prev is not None:
                    values = self._trigger_values(prev)
                    if values:
                        q.condition = {
                            "question_id": prev.id,
                            "op": "in",
                            "values": values,
                        }
                        q.conditional_on = prev.id
                    else:
                        q.conditional_on = f"{prev.id}（待确认）"
                        self.result.warnings.append(
                            f"[{q.id}] 条件作答触发项未能自动识别（依赖 {prev.id}），需人工指定"
                        )
                continue

            cond = audience_conditions.get(q.audience)
            if cond:
                q.condition = cond
                q.conditional_on = q.audience

        # F9 子题：F9a 跟随 F9；F9b 跟随「F9a 有轮换经历」；F9c 同 F9a 口径
        by_id = {q.id: q for q in self.questions}
        if "F9" in by_id and "F9a" in by_id:
            f9 = by_id["F9"]
            f9a = by_id["F9a"]
            f9a.condition = f9.condition
            f9a.conditional_on = "F9"
            if "F9b" in by_id:
                values = self._non_none_values(f9a)
                by_id["F9b"].condition = {
                    "question_id": "F9a", "op": "in", "values": values,
                } if values else None
                by_id["F9b"].conditional_on = f"F9a in {values}" if values else "F9a（待确认）"
            if "F9c" in by_id:
                by_id["F9c"].condition = f9.condition
                by_id["F9c"].conditional_on = "F9"

    def _previous_question(self, q: ParsedQuestion) -> ParsedQuestion | None:
        idx = self.questions.index(q)
        return self.questions[idx - 1] if idx > 0 else None

    @staticmethod
    def _trigger_values(prev: ParsedQuestion) -> list[str]:
        """条件作答题的触发值。

        例：B2「若上一题为兑到一部分或未兑到」→ B1 的选项 2、3。

        匹配必须"正面命中"而不是靠单个字：B1 的选项 5 是
        「不清楚自己**是否**属于本次兑付」，含"否"却并不是触发项——
        所以含"不清楚"的一律排除。命中不到就返回空，由调用方标成待人工确认。
        """
        positive = ("兑到一部分", "未兑到", "未达成", "没有", "否（")
        triggered: list[str] = []
        for option in prev.options:
            label = option["label"]
            if "不清楚" in label or "不了解" in label:
                continue
            if any(token in label for token in positive):
                triggered.append(option["value"])
        return triggered

    @staticmethod
    def _non_none_values(q: ParsedQuestion) -> list[str]:
        """取「确实发生过」的选项值。

        F9a 是 1 没有 / 2 1 次 / 3 2 次及以上，所以 F9b 的触发条件
        不是 ``F9a > 0``（那样"没有"也算），而是 ``F9a in [2, 3]``。
        """
        return [
            o["value"] for o in q.options
            if not any(t in o["label"] for t in ("没有", "无", "未经历", "不清楚"))
        ]


# --------------------------------------------------------------------------
# 便捷函数
# --------------------------------------------------------------------------
def parse_docx(content: bytes) -> ParseResult:
    return DocxQuestionnaireParser().parse_bytes(content)
