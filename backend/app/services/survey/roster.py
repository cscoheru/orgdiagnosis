"""名单导入：把 .xlsx / .csv 解析成 Assessment_Participant 的字段。

客户名单经常不是一张扁平表：一个 sheet 里可能有多块表、每块自己的表头，
表头上方有合并标题，列名带括号/后缀，关键列还可能是合并单元格。这里的策略是：

1. 按「块」解析：任何一行只要认出 >=2 个字段就视为新表头，后续行按该表头解析；
2. 合并单元格的值向下填充（对象类别、建议场次这类跨多行的列才不会丢）；
3. 表头关键字用包含匹配，认不出姓名列时按内容兜底；
4. 多 sheet 时逐表试解析，选数据最完整的那张；
5. 永远返回可编辑的预览行，不因为格式不标准直接拒绝。
"""
from __future__ import annotations

import csv
import io
import re
from typing import Any

from app.services.survey.uploads import ensure_archive_within_limit

HEADER_KEYWORDS: dict[str, tuple[str, ...]] = {
    "name": ("姓名", "名字", "人员姓名", "员工姓名", "填表人", "受访者", "被调查人", "被评价人", "人员", "name"),
    "department": ("部门", "所属部门", "机构", "组织", "单位", "department", "dept"),
    "zone": ("片区", "区域", "战区", "zone"),
    "level": ("对象类别", "层级", "职级", "级别", "岗位层级", "岗位级别", "职务", "职位", "岗位", "level", "rank", "grade"),
    "segment": ("序列", "条线", "分组", "类别", "segment", "series"),
    "employee_id": ("工号", "员工号", "员工编号", "编号", "编码", "工牌", "employee id", "employee_id"),
    "phone": ("手机", "电话", "联系方式", "联系电话", "手机号", "mobile", "phone", "tel"),
    "email": ("邮箱", "邮件", "email", "e-mail", "mail"),
    "wechat": ("微信", "wechat", "weixin", "wx"),
}

MAX_ROSTER_ROWS = 2000
MAX_RAW_ROWS = 10_000
RECORD_FIELDS = ("department", "zone", "level", "segment", "phone", "email", "wechat", "employee_id")


def _bounded_rows(iterator, limit: int = MAX_RAW_ROWS) -> list[list[Any]]:
    rows: list[list[Any]] = []
    for row in iterator:
        if len(rows) >= limit:
            raise ValueError(f"名单超过 {limit} 行，请分批导入")
        rows.append(list(row))
    return rows


def _norm(text: Any) -> str:
    raw = str(text or "").strip().lower()
    return re.sub(r"[\s\*＊:：]", "", raw)


def _match_header(cell: Any) -> str | None:
    """表头关键字匹配：包含即可，兼容「姓名（必填）」「所属片区」等写法。"""
    norm = _norm(cell)
    if not norm:
        return None
    for field, keywords in HEADER_KEYWORDS.items():
        for keyword in keywords:
            if _norm(keyword) in norm:
                return field
    return None


def _header_mapping(row: list[Any]) -> dict[int, str]:
    """一行里能认出哪些字段；同一个字段只取第一列。"""
    mapping: dict[int, str] = {}
    for col, cell in enumerate(row):
        field = _match_header(cell)
        if field and field not in mapping.values():
            mapping[col] = field
    return mapping


def _read_sheets(data: bytes, filename: str) -> dict[str, list[list[Any]]]:
    lower = (filename or "").lower()
    if lower.endswith(".xls"):
        import xlrd

        try:
            book = xlrd.open_workbook(file_contents=data)
        except Exception as exc:
            raise ValueError("无法解析该 .xls 文件，请在 Excel 中另存为 .xlsx 后重试") from exc
        sheets: dict[str, list[list[Any]]] = {}
        for sheet in book.sheets():
            if sheet.nrows > MAX_RAW_ROWS:
                raise ValueError(f"名单超过 {MAX_RAW_ROWS} 行，请分批导入")
            rows = [[sheet.cell_value(r, c) for c in range(sheet.ncols)] for r in range(sheet.nrows)]
            for rlo, rhi, clo, chi in sheet.merged_cells:
                value = sheet.cell_value(rlo, clo)
                for r in range(rlo, min(rhi, len(rows))):
                    for c in range(clo, min(chi, len(rows[r]))):
                        rows[r][c] = value
            sheets[sheet.name] = rows
        return sheets
    if lower.endswith((".xlsx", ".xlsm")):
        from openpyxl import load_workbook

        ensure_archive_within_limit(data)
        wb = load_workbook(io.BytesIO(data), read_only=False, data_only=True)
        try:
            sheets: dict[str, list[list[Any]]] = {}
            for ws in wb.worksheets:
                if ws.max_row and ws.max_row > MAX_RAW_ROWS:
                    raise ValueError(f"名单超过 {MAX_RAW_ROWS} 行，请分批导入")
                rows = [[cell.value for cell in row] for row in ws.iter_rows()]
                # 合并单元格只有左上角有值；名单里「对象类别/建议场次」常跨多行，
                # 这里把合并值填到整个区域的矩阵副本里，后续行才拿得到。
                for merge in list(ws.merged_cells.ranges):
                    value = ws.cell(row=merge.min_row, column=merge.min_col).value
                    for r in range(merge.min_row - 1, min(merge.max_row, len(rows))):
                        for c in range(merge.min_col - 1, min(merge.max_col, len(rows[r]))):
                            rows[r][c] = value
                sheets[ws.title] = rows
            return sheets
        finally:
            wb.close()

    for encoding in ("utf-8-sig", "gb18030", "utf-8"):
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:
        raise ValueError("无法识别文件编码，请另存为 UTF-8 或 xlsx 后重试")

    return {"CSV": _bounded_rows(csv.reader(io.StringIO(text)))}


def _detect_headerless_columns(rows: list[list[Any]]) -> dict[int, str]:
    """无表头时按内容猜列：姓名、部门、层级。"""
    sample = [r for r in rows if any(str(c or "").strip() for c in r)][:50]
    if not sample:
        return {}
    width = max(len(r) for r in sample)
    stats: list[dict[str, Any]] = []
    for idx in range(width):
        values = [str(r[idx]).strip() for r in sample if idx < len(r) and str(r[idx]).strip()]
        if not values:
            continue
        distinct = len(set(values))
        stats.append({
            "idx": idx,
            "n": len(values),
            "distinct": distinct,
            "uniq": distinct / len(values),
            "avg": sum(len(v) for v in values) / len(values),
            "cn": sum(1 for v in values if re.fullmatch(r"[一-龥·]{2,10}", v)) / len(values),
            "num": sum(1 for v in values if re.fullmatch(r"\d+(\.\d+)?", v)) / len(values),
        })
    if not stats:
        return {}

    name_candidates = [
        s for s in stats
        if s["cn"] >= 0.6 and 1.5 <= s["avg"] <= 10 and s["uniq"] >= 0.5 and s["num"] < 0.5
    ]
    name_idx = max(name_candidates, key=lambda s: s["cn"] + s["uniq"])["idx"] if name_candidates else None

    rest = [s for s in stats if s["idx"] != name_idx and s["n"] >= max(1, len(sample) // 3)]
    categorical = [
        s for s in rest
        if 2 <= s["distinct"] <= max(10, int(len(sample) * 0.8)) and s["avg"] >= 1.5
    ]
    dept_idx = None
    level_idx = None
    if categorical:
        dept = max(categorical, key=lambda s: (s["avg"], s["distinct"]))
        dept_idx = dept["idx"]
        low = [
            s for s in categorical
            if s["idx"] != dept_idx and s["distinct"] <= max(10, int(len(sample) * 0.3))
        ]
        if low:
            level_idx = min(low, key=lambda s: (s["avg"], s["distinct"]))["idx"]

    mapping: dict[int, str] = {}
    if name_idx is not None:
        mapping[name_idx] = "name"
    if dept_idx is not None:
        mapping[dept_idx] = "department"
    if level_idx is not None:
        mapping[level_idx] = "level"
    return mapping


def _detect_name_column(rows: list[list[Any]]) -> int | None:
    mapping = _detect_headerless_columns(rows)
    for idx, field in mapping.items():
        if field == "name":
            return idx
    return None


def _parse_rows(rows: list[list[Any]]) -> dict:
    """按块解析一张表。

    先把「表头 + 后续数据」切成块，再逐块解析：不同块可以有不同列，
    合并单元格已经在读取阶段填好值。
    """
    blocks: list[dict[str, Any]] = []
    columns: dict[str, str] = {}
    header_found = False
    current: dict[str, Any] | None = None

    for index, row in enumerate(rows):
        if not any(str(cell or "").strip() for cell in row):
            continue
        mapping = _header_mapping(row)
        if len(mapping) >= 2:
            header_found = True
            current = {"map": mapping, "rows": [], "header": row}
            blocks.append(current)
            for col, field in mapping.items():
                columns.setdefault(field, _col_letter(col))
            continue
        if current is not None:
            current["rows"].append((index + 1, row))

    parsed: list[dict] = []
    errors: list[dict] = []
    seen: dict[tuple[str, str], list[int]] = {}
    warnings: list[str] = []
    extra_fields: list[str] = []

    if not header_found:
        fallback = _detect_headerless_columns(rows)
        if "name" not in fallback.values():
            name_idx = _detect_name_column(rows)
            if name_idx is not None:
                fallback[name_idx] = "name"
        if not fallback:
            fallback = {0: "name", 1: "department"}
        blocks = [{"map": fallback, "header": None,
                   "rows": [(i + 1, r) for i, r in enumerate(rows)
                            if any(str(c or "").strip() for c in r)]}]
        columns = {field: _col_letter(idx) for idx, field in fallback.items()}
        warnings.append("未识别到明确表头，已按内容猜列，请在预览里核对")

    for block in blocks:
        mapping = dict(block["map"])
        block_rows = block["rows"]
        if "name" not in mapping.values() and block_rows:
            name_idx = _detect_name_column([r for _, r in block_rows])
            if name_idx is not None and name_idx not in mapping:
                mapping[name_idx] = "name"
                columns.setdefault("name", _col_letter(name_idx))
        has_name_column = "name" in mapping.values()

        header = block.get("header")
        extra_cols: dict[int, str] = {}
        used_labels: set[str] = set()
        width = max([len(r) for _, r in block_rows] + ([len(header)] if header else [0]))
        for col in range(width):
            if col in mapping:
                continue
            label = ""
            if header is not None and col < len(header) and header[col] is not None:
                label = str(header[col]).strip()
            if not label:
                label = f"列{_col_letter(col)}"
            unique = label
            suffix = 2
            while unique in used_labels:
                unique = f"{label}{suffix}"
                suffix += 1
            used_labels.add(unique)
            extra_cols[col] = unique
            if unique not in extra_fields:
                extra_fields.append(unique)

        for row_no, row in block_rows:
            record: dict[str, Any] = {"row_no": row_no}
            for col, field in mapping.items():
                value = row[col] if col < len(row) else None
                text = str(value).strip() if value is not None else ""
                if field == "employee_id" and text.endswith(".0"):
                    text = text[:-2]
                record[field] = text

            record.setdefault("name", "")
            name = record.get("name", "")
            if not name:
                errors.append({"row_no": row_no, "reason": "姓名为空"})
                if has_name_column:
                    continue

            for field in RECORD_FIELDS:
                record.setdefault(field, "")
            extra: dict[str, str] = {}
            for col, label in extra_cols.items():
                value = row[col] if col < len(row) else None
                text = str(value).strip() if value is not None else ""
                if text:
                    extra[label] = text
            record["extra"] = extra
            if record["email"] and not _looks_like_email(record["email"]):
                errors.append({"row_no": row_no, "reason": f"邮箱格式异常：{record['email']}"})
                record["email"] = ""

            parsed.append(record)
            if name:
                seen.setdefault((name, record.get("department") or record.get("zone") or ""), []).append(row_no)
            if len(parsed) > MAX_ROSTER_ROWS:
                raise ValueError(f"名单超过 {MAX_ROSTER_ROWS} 人，请分批导入")

    if header_found and "name" not in columns:
        warnings.append("未识别到姓名列，请在预览里补填姓名或调整表头后重新上传")

    duplicates = [
        {"name": name, "department": dept, "rows": row_numbers}
        for (name, dept), row_numbers in seen.items()
        if len(row_numbers) > 1
    ]
    used_extra = {key for row in parsed for key in (row.get("extra") or {})}
    extra_fields = [field for field in extra_fields if field in used_extra]

    return {
        "rows": parsed,
        "errors": errors,
        "duplicates": duplicates,
        "columns": columns,
        "header_found": header_found,
        "detected": columns,
        "warnings": warnings,
        "extra_fields": extra_fields,
    }


def parse_roster(data: bytes, filename: str = "", sheet_name: str | None = None) -> dict:
    """解析名单；多 sheet 时选数据最完整的一张，也可显式指定 sheet。"""
    sheets = _read_sheets(data, filename)
    if not sheets:
        return {
            "rows": [], "errors": [{"row_no": 0, "reason": "文件为空"}],
            "duplicates": [], "columns": {}, "header_found": False,
            "detected": {}, "warnings": [], "sheet_name": "", "sheets": [],
        }

    if sheet_name and sheet_name in sheets:
        chosen = sheet_name
        result = _parse_rows(sheets[sheet_name])
    else:
        best: tuple[int, str, dict] | None = None
        for name, rows in sheets.items():
            candidate = _parse_rows(rows)
            score = len(candidate["rows"]) + 5 * len(candidate["columns"]) + (50 if candidate["header_found"] else 0)
            if best is None or score > best[0]:
                best = (score, name, candidate)
        assert best is not None
        _, chosen, result = best

    result["sheet_name"] = chosen
    result["sheets"] = list(sheets.keys())
    return result


def _looks_like_email(value: str) -> bool:
    return bool(re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", value))


def _col_letter(idx: int) -> str:
    letters = ""
    idx += 1
    while idx:
        idx, rem = divmod(idx - 1, 26)
        letters = chr(65 + rem) + letters
    return letters
