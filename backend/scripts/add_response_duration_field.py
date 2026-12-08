#!/usr/bin/env python3
"""给已存在的 Assessment_Response 元模型补上 duration_seconds 字段。

为什么需要单独一步：`seed_meta_models.seed_all_meta_models()` 遇到已存在的
模型只会静默跳过，不会合并新字段；而对象层的白名单校验会丢掉未声明的属性
（duration_seconds 会静默消失，统计永远是「未计时」）。

用法（线上）：
    docker exec org-diagnosis-api python scripts/add_response_duration_field.py
幂等：字段已存在时直接返回，不会重复添加。
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.kernel.database import init_kernel_db, get_db
from app.services.kernel.meta_service import MetaModelService

NEW_FIELD = {
    "field_name": "duration_seconds",
    "field_type": "integer",
    "is_required": False,
    "description": "答题时长（秒，前端计时，仅用于汇总统计）",
}


def main() -> int:
    init_kernel_db()
    service = MetaModelService(get_db())
    updated = service.add_fields_to_model("Assessment_Response", [NEW_FIELD])
    if updated is None:
        print("ERROR: Assessment_Response 元模型不存在")
        return 1
    names = {f["field_name"] for f in updated.get("fields", [])}
    print("duration_seconds present:", "duration_seconds" in names)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
