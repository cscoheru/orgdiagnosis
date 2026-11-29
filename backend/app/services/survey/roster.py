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
    "department": ("部门", "所属部门", "所属机构", "机构", "组织", "片区", "区域", "department", "dept"),
    "level": ("层级", "职级", "岗位层级", "岗位级别", "级别", "职务", "职位", "岗位", "level", "rank", "grade"),
    "segment": ("序列", "条线", "分组", "类别", "segment", "series"),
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


def _detect_headerless_columns(rows: list[list[Any]]) -> dict[int, str]:
    """无表头时按内容猜列：姓名、部门、层级。

    保守策略：猜不出姓名就回退「第 1 列姓名、第 2 列部门」。前端会把检测结果
    展示出来，用户可以在预览表里改列/改内容后再确认，所以这里宁可选错也要给出
    一个可编辑的初稿，而不是直接拒绝导入。
    """
    sample = rows[:50]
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

    # 姓名：中文为主、长度 2–10、重复率低、不是纯数字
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
        # 部门标签通常更长、取值更多；层级标签更短、取值更少。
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
                "duplicates": [], "columns": {}, "header_found": False, "detected": {}}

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
        header_found = True
    else:
        header_map = _detect_headerless_columns(raw_rows)
        if "name" not in header_map.values():
            header_map = {0: "name", 1: "department"}
        data_rows = raw_rows
        offset = 1
        columns = {field: _col_letter(idx) for idx, field in header_map.items()}
        header_found = False

    if "name" not in header_map.values():
        return {
            "rows": [],
            "errors": [{"row_no": 1, "reason": "未找到“姓名”列，请确认表头"}],
            "duplicates": [],
            "columns": columns,
            "header_found": header_found,
            "detected": columns,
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
        for field in ("department", "level", "segment", "email", "wechat", "employee_id"):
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
        "header_found": header_found,
        "detected": columns,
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
