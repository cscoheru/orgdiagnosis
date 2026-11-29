"""OPI 问卷提交必须同步到 OPI_Profile。

问卷作答落 Assessment_Response，团队统计与 PPTX 报告读 OPI_Profile；
不同步会让生产数据存在但报表恒为空。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.assessment_service import _sync_opi_profile  # noqa: E402


RESULT = {
    "dimension_scores": {"TS1": 4},
    "positive_scores": {"TS1": 2},
    "negative_scores": {"TS1": 0},
    "consistency": {"dimensions": {}},
    "converted_scores": {"TS1": 5.5},
    "ts_category": 5.5,
    "fe_category": 4.0,
    "rp_category": 3.0,
}


class _FakeRepo:
    def __init__(self):
        self.objects = {}
        self.updates = 0

    def find_by_properties(self, model_key, filters, limit=1):
        return [
            obj for obj in self.objects.values()
            if obj["model_key"] == model_key
            and all(obj["properties"].get(k) == v for k, v in filters.items())
        ][:limit]

    def list_by_properties(self, model_key, filters, limit=100, offset=0):
        return [
            obj for obj in self.objects.values()
            if obj["model_key"] == model_key
            and all(obj["properties"].get(k) == v for k, v in filters.items())
        ][offset:offset + limit]

    def update(self, key, payload):
        self.objects[key]["properties"] = payload["properties"]
        self.updates += 1
        return self.objects[key]

    def create(self, data):
        key = f"p{len(self.objects) + 1}"
        obj = {"_key": key, "model_key": data.model_key, "properties": data.properties}
        self.objects[key] = obj
        return obj


class _FakeSvc:
    def __init__(self):
        self._object_repo = _FakeRepo()

    def create_object(self, data):
        return self._object_repo.create(data)


def _call(svc, participant="part1", name="张三"):
    return _sync_opi_profile(
        svc, "survey1", "proj1", participant, name,
        {"1": {"most": 0, "least": 3}}, RESULT, "2026-11-29T00:00:00",
    )


def test_sync_creates_profile_and_copies_scores():
    svc = _FakeSvc()
    key = _call(svc)
    props = svc._object_repo.objects[key]["properties"]
    assert props["survey_id"] == "survey1"
    assert props["participant_key"] == "part1"
    assert props["employee_name"] == "张三"
    assert props["status"] == "completed"
    assert props["converted_scores"] == {"TS1": 5.5}
    assert props["ts_category_score"] == 5.5


def test_sync_is_idempotent_for_same_participant():
    svc = _FakeSvc()
    first = _call(svc)
    second = _call(svc)
    assert first == second
    assert len(svc._object_repo.objects) == 1
    assert svc._object_repo.updates == 1


def test_sync_matches_legacy_profile_without_survey_fields():
    svc = _FakeSvc()
    svc._object_repo.objects["old"] = {
        "_key": "old",
        "model_key": "OPI_Profile",
        "properties": {"project_id": "proj1", "employee_name": "张三"},
    }
    key = _call(svc)
    assert key == "old"
    props = svc._object_repo.objects["old"]["properties"]
    assert props["survey_id"] == "survey1"
    assert props["participant_key"] == "part1"
