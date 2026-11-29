"""内核对象更新语义回归测试。

`update_object` 曾经把 PATCH 当完整对象校验并整体覆盖：
只改 status 会因缺必填字段 400，即使通过也会把未提交字段抹掉。
绩效、订单、任务、交付物的保存都走这条路径，所以这里锁死「部分更新」契约。
"""
import os
import sys

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.models.kernel.meta_model import ObjectCreate, ObjectUpdate  # noqa: E402
from app.services.kernel.object_service import ObjectService  # noqa: E402


META = {
    "model_key": "Strategic_Goal",
    "fields": [
        {"field_name": "goal_name", "field_type": "string", "is_required": True},
        {"field_name": "period", "field_type": "string", "is_required": True},
        {"field_name": "owner", "field_type": "string", "is_required": False},
        {
            "field_name": "priority",
            "field_type": "enum",
            "is_required": False,
            "enum_options": ["P0", "P1", "P2"],
            "default_value": "P1",
        },
        {"field_name": "progress", "field_type": "float", "is_required": False, "default_value": 0.0},
        {
            "field_name": "parent_goal_ref",
            "field_type": "reference",
            "reference_model": "Strategic_Goal",
            "is_required": False,
        },
    ],
}


class _DummyDB:
    """ObjectService.__init__ 只要求 db.collection()，实际仓库方法全部替换。"""

    def collection(self, _name):
        return None


class _FakeMetaRepo:
    def __init__(self, meta=META):
        self.meta = meta

    def get_by_model_key(self, model_key):
        return self.meta if model_key == self.meta["model_key"] else None


class _FakeObjectRepo:
    def __init__(self, objects=None):
        self.objects = {obj["_key"]: obj for obj in (objects or [])}

    def get_by_key(self, key):
        return self.objects.get(key)

    def update(self, key, payload):
        self.objects[key]["properties"] = payload["properties"]
        return self.objects[key]

    def create(self, data):
        key = f"new_{len(self.objects) + 1}"
        obj = {"_key": key, "model_key": data["model_key"], "properties": data["properties"]}
        self.objects[key] = obj
        return obj


def _service(props: dict | None = None, extra_objects=None) -> ObjectService:
    existing = {
        "_key": "g1",
        "model_key": "Strategic_Goal",
        "properties": props if props is not None else {
            "goal_name": "营收增长",
            "period": "2026",
            "owner": "张三",
            "priority": "P0",
            "progress": 10,
        },
    }
    svc = ObjectService(_DummyDB())
    svc._meta_repo = _FakeMetaRepo()
    svc._object_repo = _FakeObjectRepo([existing, *(extra_objects or [])])
    return svc


def test_partial_update_keeps_required_and_unspecified_fields():
    svc = _service()
    svc.update_object("g1", ObjectUpdate(properties={"owner": "李四"}))

    props = svc.get_object("g1")["properties"]
    assert props["owner"] == "李四"
    assert props["goal_name"] == "营收增长"
    assert props["period"] == "2026"
    assert props["priority"] == "P0"
    assert props["progress"] == 10


def test_partial_update_only_changes_requested_field():
    svc = _service()
    svc.update_object("g1", ObjectUpdate(properties={"priority": "P2"}))
    assert svc.get_object("g1")["properties"]["priority"] == "P2"


def test_partial_update_checks_required_fields_on_merged_object():
    svc = _service(props={"goal_name": "缺周期"})
    with pytest.raises(HTTPException) as exc:
        svc.update_object("g1", ObjectUpdate(properties={"owner": "李四"}))
    assert exc.value.status_code == 400
    assert "period" in exc.value.detail


def test_partial_update_preserves_undeclared_legacy_fields():
    svc = _service(props={
        "goal_name": "营收增长",
        "period": "2026",
        "legacy_note": "旧版本写入，元模型已删",
    })
    svc.update_object("g1", ObjectUpdate(properties={"owner": "王五"}))
    props = svc.get_object("g1")["properties"]
    assert props["legacy_note"] == "旧版本写入，元模型已删"
    assert props["owner"] == "王五"


def test_partial_update_ignores_new_undeclared_fields():
    svc = _service()
    svc.update_object("g1", ObjectUpdate(properties={"not_in_meta": "junk"}))
    assert "not_in_meta" not in svc.get_object("g1")["properties"]


def test_stale_existing_enum_does_not_block_unrelated_update():
    """元模型枚举改过之后，历史值不应该让所有更新都 400。"""
    svc = _service(props={
        "goal_name": "营收增长",
        "period": "2026",
        "priority": "旧枚举值",
    })
    svc.update_object("g1", ObjectUpdate(properties={"owner": "李四"}))
    props = svc.get_object("g1")["properties"]
    assert props["owner"] == "李四"
    assert props["priority"] == "旧枚举值"


def test_invalid_enum_in_patch_is_rejected():
    svc = _service()
    with pytest.raises(HTTPException) as exc:
        svc.update_object("g1", ObjectUpdate(properties={"priority": "critical"}))
    assert exc.value.status_code == 400
    assert "不在允许列表" in exc.value.detail


def test_valid_reference_in_patch_is_accepted():
    target = {"_key": "g0", "model_key": "Strategic_Goal", "properties": {"goal_name": "上级"}}
    svc = _service(extra_objects=[target])
    svc.update_object("g1", ObjectUpdate(properties={"parent_goal_ref": "sys_objects/g0"}))
    assert svc.get_object("g1")["properties"]["parent_goal_ref"] == "sys_objects/g0"


def test_missing_reference_in_patch_is_rejected():
    svc = _service()
    with pytest.raises(HTTPException) as exc:
        svc.update_object("g1", ObjectUpdate(properties={"parent_goal_ref": "sys_objects/nope"}))
    assert exc.value.status_code == 400
    assert "不存在" in exc.value.detail


def test_update_missing_object_returns_404():
    svc = _service()
    with pytest.raises(HTTPException) as exc:
        svc.update_object("nope", ObjectUpdate(properties={"owner": "李四"}))
    assert exc.value.status_code == 404


def test_create_still_requires_all_required_fields():
    svc = _service()
    with pytest.raises(HTTPException) as exc:
        svc.create_object(ObjectCreate(
            model_key="Strategic_Goal",
            properties={"goal_name": "新目标"},
        ))
    assert exc.value.status_code == 400
    assert "period" in exc.value.detail


def test_create_applies_defaults():
    svc = _service()
    created = svc.create_object(ObjectCreate(
        model_key="Strategic_Goal",
        properties={"goal_name": "新目标", "period": "2026"},
    ))
    assert created["properties"]["priority"] == "P1"
    assert created["properties"]["progress"] == 0.0
