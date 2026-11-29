"""完成情况导出：CSV / XLSX。

用 utf-8-sig 写 CSV，Excel 双击打开才不会把中文变成乱码；XLSX 用 openpyxl
（已经在 requirements 里，不引入新依赖）。列顺序是固定的：先身份、再链接、
最后状态与时间，方便顾问直接把这一张表当成催办清单用。
"""
from __future__ import annotations

import csv
import io
from typing import Any, Iterable

TRACKING_COLUMNS = [
    ("index", "序号", 6),
    ("name", "姓名", 14),
    ("department", "部门", 18),
    ("zone", "片区", 18),
    ("level", "层级", 14),
    ("phone", "联系方式", 18),
    ("employee_id", "工号", 12),
    ("email", "邮箱", 26),
    ("wechat", "微信", 16),
    ("link", "测评链接", 58),
    ("status", "状态", 12),
    ("answered", "已答题数", 10),
    ("total", "总题数", 8),
    ("completion", "完成率", 10),
    ("sent_at", "最近发送", 20),
    ("started_at", "开始答题", 20),
    ("submitted_at", "提交时间", 20),
]

STATUS_LABELS = {
    "invited": "待作答",
    "in_progress": "作答中",
    "completed": "已完成",
    "draft": "草稿",
    "published": "已发布",
    "closed": "已关闭",
}


def build_tracking_rows(
    participants: Iterable[dict],
    base_url: str,
    responses_by_participant: dict[str, dict] | None = None,
    total_questions: int = 0,
) -> list[dict]:
    responses_by_participant = responses_by_participant or {}
    rows = []
    for idx, participant in enumerate(participants, start=1):
        props = participant.get("properties", participant)
        pkey = participant.get("_key") or props.get("_key", "")
        response = responses_by_participant.get(pkey, {})
        rprops = response.get("properties", {})

        answered = rprops.get("answered_count")
        if answered is None:
            answers = rprops.get("answers") or {}
            answered = len([v for v in answers.values() if v not in (None, "", [], {})]) if isinstance(answers, dict) else 0
        total = rprops.get("total_count") or total_questions
        completion = round(answered / total, 3) if total else ""

        token = props.get("invite_token", "")
        row = {
            "index": idx,
            "name": props.get("name", ""),
            "department": props.get("department", ""),
            "zone": props.get("zone", ""),
            "level": props.get("level", ""),
            "phone": props.get("phone", ""),
            "employee_id": props.get("employee_id", ""),
            "email": props.get("email", ""),
            "wechat": props.get("wechat", ""),
            "link": f"{base_url.rstrip('/')}/survey/{token}" if token else "",
            "status": STATUS_LABELS.get(props.get("status", ""), props.get("status", "")),
            "answered": answered,
            "total": total,
            "completion": f"{int(completion * 100)}%" if completion != "" else "",
            "sent_at": props.get("last_sent_at", ""),
            "started_at": rprops.get("started_at", ""),
            "submitted_at": rprops.get("submitted_at", ""),
        }
        # 名单里未识别的列作为动态列一起导出
        for key, value in (props.get("extra") or {}).items():
            row[f"extra:{key}"] = value
        rows.append(row)
    return rows


def to_csv(rows: list[dict], columns: list[tuple[str, str, int]] | None = None) -> bytes:
    columns = columns or TRACKING_COLUMNS
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([label for _, label, _ in columns])
    for row in rows:
        writer.writerow([_cell(row.get(key, "")) for key, _, _ in columns])
    return buf.getvalue().encode("utf-8-sig")


def to_xlsx(rows: list[dict], columns: list[tuple[str, str, int]] | None = None,
            sheet_name: str = "完成情况") -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    columns = columns or TRACKING_COLUMNS
    wb = Workbook()
    ws = wb.active
    ws.title = sheet_name

    header_font = Font(bold=True, color="FFFFFF")
    header_fill = PatternFill("solid", fgColor="1C1C1C")
    for col_idx, (_, label, width) in enumerate(columns, start=1):
        cell = ws.cell(row=1, column=col_idx, value=label)
        cell.font = header_font
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center", vertical="center")
        ws.column_dimensions[get_column_letter(col_idx)].width = width

    for row_idx, row in enumerate(rows, start=2):
        for col_idx, (key, _, _) in enumerate(columns, start=1):
            cell = ws.cell(row=row_idx, column=col_idx, value=_cell(row.get(key, "")))
            if key == "link" and str(cell.value).startswith(("http://", "https://")):
                cell.hyperlink = cell.value
                cell.font = Font(color="0563C1", underline="single")

    ws.freeze_panes = "A2"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def to_text(rows: list[dict], title: str = "") -> bytes:
    """纯文本链接清单：每人一块（姓名/部门 + 链接 + 空行）。

    邮件通道不稳定时，顾问是把链接逐个粘到微信里发的。表格要打开 Excel 才能
    复制单行，纯文本可以整段贴进对话窗口，也可以只选中一个人的两块。
    """
    lines: list[str] = []
    if title:
        lines += [f"【{title}】填写链接清单", ""]
    for row in rows:
        link = str(row.get("link") or "").strip()
        if not link:
            continue
        name = str(row.get("name") or "未命名")
        department = str(row.get("department") or "").strip()
        lines.append(f"{name}（{department}）" if department else name)
        lines.append(link)
        lines.append("")
    if not lines or lines[-1] != "":
        lines.append("")
    return "\n".join(lines).encode("utf-8")


# Characters Excel and LibreOffice treat as the start of a formula. Tab and CR
# are included because a quoted CSV field can smuggle a new row.
FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def neutralize_formula(text: str) -> str:
    """Force a cell to be read as text rather than a formula.

    Roster columns (name, department, email, wechat) are typed by whoever fills
    the roster in, so a value like ``=HYPERLINK("http://evil", "点我")`` would
    execute when the consultant opens the export. A leading apostrophe is the
    standard escape: it displays as the original text in both CSV and XLSX.
    """
    if text.startswith(FORMULA_PREFIXES):
        return "'" + text
    return text


def _cell(value: Any) -> Any:
    if value is None:
        return ""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return value
    return neutralize_formula(str(value))
