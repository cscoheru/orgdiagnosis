"""
元模型仓库 — sys_meta_models 集合的 CRUD 操作
"""
import os
import threading
import time
from typing import Any

from app.kernel.exceptions import handle_arango_error
from app.models.kernel.meta_model import MetaModelCreate, MetaModelUpdate

COLLECTION_NAME = "sys_meta_models"

# 元模型几乎不变，但每次 create_object 都会查一次。缓存 60 秒，
# 避免 200 并发提交时把 CPU 全花在重复的同一张表上。
_META_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_META_CACHE_TTL = float(os.getenv("META_MODEL_CACHE_TTL", "60"))
_META_CACHE_LOCK = threading.Lock()


def _cache_get(model_key: str) -> dict[str, Any] | None:
    with _META_CACHE_LOCK:
        item = _META_CACHE.get(model_key)
        if item and time.time() - item[0] < _META_CACHE_TTL:
            return item[1]
        _META_CACHE.pop(model_key, None)
    return None


def _cache_set(model_key: str, value: dict[str, Any]) -> None:
    with _META_CACHE_LOCK:
        _META_CACHE[model_key] = (time.time(), value)


def _cache_clear(model_key: str | None = None) -> None:
    with _META_CACHE_LOCK:
        if model_key:
            _META_CACHE.pop(model_key, None)
        else:
            _META_CACHE.clear()


class MetaModelRepository:
    """元模型仓库"""

    def __init__(self, db: Any):
        self._db = db
        self._collection = db.collection(COLLECTION_NAME)

    def create(self, data: MetaModelCreate) -> dict[str, Any]:
        """创建元模型"""
        try:
            doc = data.model_dump()
            result = self._collection.insert(doc)
            _cache_clear(doc.get("model_key"))
            return self.get_by_key(result["_key"])
        except Exception as e:
            raise handle_arango_error(e)

    def get_by_key(self, key: str) -> dict[str, Any] | None:
        """根据 _key 获取元模型"""
        try:
            return self._collection.get(key)
        except Exception as e:
            raise handle_arango_error(e)

    def get_by_model_key(self, model_key: str) -> dict[str, Any] | None:
        """根据 model_key 获取元模型（带 TTL 缓存）"""
        cached = _cache_get(model_key)
        if cached is not None:
            return cached
        try:
            aql = "FOR doc IN @@collection FILTER doc.model_key == @model_key RETURN doc"
            cursor = self._db.aql.execute(
                aql, bind_vars={"@collection": COLLECTION_NAME, "model_key": model_key}
            )
            results = list(cursor)
            result = results[0] if results else None
            if result is not None:
                _cache_set(model_key, result)
            return result
        except Exception as e:
            raise handle_arango_error(e)

    def list_all(self, limit: int = 100, offset: int = 0) -> list[dict[str, Any]]:
        """获取所有元模型"""
        try:
            aql = """
            FOR doc IN @@collection
            SORT doc._key ASC
            LIMIT @offset, @limit
            RETURN doc
            """
            cursor = self._db.aql.execute(
                aql,
                bind_vars={"@collection": COLLECTION_NAME, "offset": offset, "limit": limit},
            )
            return list(cursor)
        except Exception as e:
            raise handle_arango_error(e)

    def update(self, key: str, data: MetaModelUpdate) -> dict[str, Any] | None:
        """更新元模型"""
        try:
            update_data = {k: v for k, v in data.model_dump().items() if v is not None}
            if not update_data:
                return self.get_by_key(key)

            self._collection.update({"_key": key, **update_data})
            _cache_clear()
            return self.get_by_key(key)
        except Exception as e:
            raise handle_arango_error(e)

    def delete(self, key: str) -> bool:
        """删除元模型"""
        try:
            self._collection.delete(key)
            _cache_clear()
            return True
        except Exception as e:
            raise handle_arango_error(e)

    def exists_by_model_key(self, model_key: str) -> bool:
        """检查 model_key 是否已存在"""
        try:
            aql = "FOR doc IN @@collection FILTER doc.model_key == @model_key RETURN TRUE"
            cursor = self._db.aql.execute(
                aql, bind_vars={"@collection": COLLECTION_NAME, "model_key": model_key}
            )
            return len(list(cursor)) > 0
        except Exception as e:
            raise handle_arango_error(e)
