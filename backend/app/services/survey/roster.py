"""名单导入：把 .xlsx / .csv 解析成 Assessment_Participant 的字段。

客户给的名单几乎从来不是规范表头：可能是“姓名/部门”，也可能是
“员工姓名/所属机构/邮箱地址”，还可能第一行就是数据。所以这里做三件事：
表头别名归一、缺失姓名行报错而不是静默丢弃、重复姓名给出可解释的提示
而不是自动合并（两个人同名同部门是真实存在的）。
"""
from __future__ import annotations

import csv
import io
import re
from typing import Any

from app.services.survey.uploads import ensure_archive_within_limit

HEADER_ALIASES: dict[str, tuple[str, ...]] = {
    "name": ("姓名", "员工姓名", "名字", "人员姓名", "name", "employee name"),
    "department": ("部门", "所属部门", "所属机构", "机构", "组织", "department", "dept"),
    "email": ("邮箱", "电子邮箱", "邮件", "电子邮件", "email", "e-mail", "mail"),
    "wechat": ("微信", "微信号", "wechat", "weixin", "wx"),
    "employee_id": ("工号", "员工编号", "员工号", "编号", "employee id", "employee_id", "id"),
}

MAX_ROSTER_ROWS = 2000
# Raw-row ceiling including blank and decorative rows. Streaming with a cap
# instead of materialising the sheet: a 100k-row xlsx would otherwise be built
# into a list of lists before the row limit was ever checked.
MAX_RAW_ROWS = 10_000


def _bounded_rows(iterator, limit: int = MAX_RAW_ROWS) -> list[list[Any]]:
    rows: list[list[Any]] = []
    for row in iterator:
        if len(rows) >= limit:
            raise ValueError(f"名单超过 {limit} 行，请分批导入")
        rows.append(list(row))
    return rows


def _norm(text: Any) -> str:
    """表头归一：去空白、去必填星号、转小写。"""
    raw = str(text or "").strip().lower()
    return re.sub(r"[\s\*＊:：]", "", raw)


def _match_header(cell: Any) -> str | None:
    norm = _norm(cell)
    if not norm:
        return None
    for field, aliases in HEADER_ALIASES.items():
        if norm in {_norm(a) for a in aliases}:
            return field
    return None


def _read_rows(data: bytes, filename: str) -> list[list[Any]]:
    lower = (filename or "").lower()
    if lower.endswith(".xls"):
        # openpyxl 读不了 BIFF 老格式；不提前挡住的话会掉进 CSV 分支报编码错误
        raise ValueError("旧版 .xls 暂不支持，请在 Excel 中另存为 .xlsx 后重试")
    if lower.endswith((".xlsx", ".xlsm")):
        from openpyxl import load_workbook

        ensure_archive_within_limit(data)
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        try:
            ws = wb.active
            return _bounded_rows(ws.iter_rows(values_only=True))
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

    return _bounded_rows(csv.reader(io.StringIO(text)))


def parse_roster(data: bytes, filename: str = "") -> dict:
    """解析名单。

    返回 {"rows": [{name, department, email, wechat, employee_id, row_no}],
          "errors": [{"row_no": n, "reason": "..."}],
          "duplicates": [{"name":..., "department":..., "rows": [n, m]}],
          "columns": {"name": "A", ...}}
    """
    raw_rows = _read_rows(data, filename)
    raw_rows = [r for r in raw_rows if any(str(c or "").strip() for c in r)]
    if not raw_rows:
        return {"rows": [], "errors": [{"row_no": 0, "reason": "文件为空"}],
                "duplicates": [], "columns": {}}

    # 表头：第一行里至少要能认出一个已知列名
    header_map: dict[int, str] = {}
    for idx, cell in enumerate(raw_rows[0]):
        field = _match_header(cell)
        if field:
            header_map[idx] = field

    if header_map:
        data_rows = raw_rows[1:]
        offset = 2
        columns = {field: _col_letter(idx) for idx, field in header_map.items()}
    else:
        # 无表头：约定第 1 列姓名、第 2 列部门
        header_map = {0: "name", 1: "department"}
        data_rows = raw_rows
        offset = 1
        columns = {"name": "A", "department": "B"}

    if "name" not in header_map.values():
        return {
            "rows": [],
            "errors": [{"row_no": 1, "reason": "未找到“姓名”列，请确认表头"}],
            "duplicates": [],
            "columns": columns,
        }

    parsed: list[dict] = []
    errors: list[dict] = []
    seen: dict[tuple[str, str], list[int]] = {}

    for idx, row in enumerate(data_rows):
        row_no = idx + offset
        record: dict[str, Any] = {}
        for col_idx, field in header_map.items():
            value = row[col_idx] if col_idx < len(row) else None
            text = str(value).strip() if value is not None else ""
            # 数值型工号会被 openpyxl 读成 int/float，去掉尾随 .0
            if field == "employee_id" and text.endswith(".0"):
                text = text[:-2]
            record[field] = text

        name = record.get("name", "")
        if not name:
            errors.append({"row_no": row_no, "reason": "姓名为空"})
            continue

        record["row_no"] = row_no
        for field in ("department", "email", "wechat", "employee_id"):
            record.setdefault(field, "")

        if record["email"] and not _looks_like_email(record["email"]):
            errors.append({"row_no": row_no, "reason": f"邮箱格式异常：{record['email']}"})
            record["email"] = ""

        parsed.append(record)
        seen.setdefault((name, record["department"]), []).append(row_no)
        if len(parsed) > MAX_ROSTER_ROWS:
            raise ValueError(f"名单超过 {MAX_ROSTER_ROWS} 人，请分批导入")

    duplicates = [
        {"name": name, "department": dept, "rows": rows}
        for (name, dept), rows in seen.items()
        if len(rows) > 1
    ]

    return {
        "rows": parsed,
        "errors": errors,
        "duplicates": duplicates,
        "columns": columns,
    }


def _looks_like_email(value: str) -> bool:
    return bool(re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", value))


def _col_letter(idx: int) -> str:
    letters = ""
    idx += 1
    while idx:
        idx, rem = divmod(idx - 1, 26)
        letters = chr(65 + rem) + letters
    return letters
