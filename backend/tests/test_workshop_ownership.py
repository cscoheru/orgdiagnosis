"""工作坊节点/评价/标签接口的归属校验。

这些接口的 session_id 之前不参与校验，任意内核 _key 都能被改/删。
"""
import os
import sys

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.api.v1.workshop import _get_ws_object  # noqa: E402


class _FakeSvc:
    def __init__(self, obj):
        self.obj = obj

    def get_object(self, key):
        return self.obj


def test_matching_node_is_allowed():
    obj = {
        "_key": "n1",
        "model_key": "Canvas_Node",
        "properties": {"workshop_id": "s1"},
    }
    assert _get_ws_object(_FakeSvc(obj), "s1", "n1", "Canvas_Node") is obj


def test_node_from_another_workshop_is_rejected():
    obj = {
        "_key": "n1",
        "model_key": "Canvas_Node",
        "properties": {"workshop_id": "s2"},
    }
    with pytest.raises(HTTPException) as exc:
        _get_ws_object(_FakeSvc(obj), "s1", "n1", "Canvas_Node")
    assert exc.value.status_code == 404


def test_wrong_model_is_rejected():
    obj = {
        "_key": "r1",
        "model_key": "Assessment_Response",
        "properties": {"workshop_id": "s1"},
    }
    with pytest.raises(HTTPException) as exc:
        _get_ws_object(_FakeSvc(obj), "s1", "r1", "Canvas_Node")
    assert exc.value.status_code == 404


def test_missing_object_is_rejected():
    with pytest.raises(HTTPException) as exc:
        _get_ws_object(_FakeSvc(None), "s1", "nope", "Canvas_Node")
    assert exc.value.status_code == 404
