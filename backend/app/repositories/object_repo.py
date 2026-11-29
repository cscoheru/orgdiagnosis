"""
对象实例仓库 — sys_objects 集合的 CRUD 操作
"""
from typing import Any

from app.kernel.exceptions import handle_arango_error

COLLECTION_NAME = "sys_objects"

# 只允许按这些属性过滤，避免把任意字段名拼进 AQL。
FILTERABLE_FIELDS = {
    "survey_id", "participant_key", "invite_token", "share_token",
    "project_id", "status", "department", "name",
}


class ObjectRepository:
    """对象实例仓库"""

    def __init__(self, db: Any):
        self._db = db
        self._collection = db.collection(COLLECTION_NAME)

    def create(self, data: dict[str, Any]) -> dict[str, Any]:
        """创建对象实例"""
        try:
            result = self._collection.insert(data)
            return self.get_by_key(result["_key"])
        except Exception as e:
            raise handle_arango_error(e)

    def get_by_key(self, key: str) -> dict[str, Any] | None:
        """根据 _key 获取对象"""
        try:
            return self._collection.get(key)
        except Exception as e:
            raise handle_arango_error(e)

    def list_by_model_key(
        self, model_key: str, limit: int = 100, offset: int = 0
    ) -> list[dict[str, Any]]:
        """根据 model_key 获取对象列表"""
        try:
            aql = """
            FOR doc IN @@collection
            FILTER doc.model_key == @model_key
            SORT doc._key ASC
            LIMIT @offset, @limit
            RETURN doc
            """
            cursor = self._db.aql.execute(
                aql,
                bind_vars={
                    "@collection": COLLECTION_NAME,
                    "model_key": model_key,
                    "offset": offset,
                    "limit": limit,
                },
            )
            return list(cursor)
        except Exception as e:
            raise handle_arango_error(e)

    def _filter_clause(self, filters: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        clauses = ""
        binds: dict[str, Any] = {}
        for index, (field, value) in enumerate(filters.items()):
            if field not in FILTERABLE_FIELDS:
                raise ValueError(f"不允许按字段过滤：{field}")
            name = f"v{index}"
            clauses += f"\n            FILTER doc.properties.{field} == @{name}"
            binds[name] = value
        return clauses, binds

    def find_by_properties(
        self, model_key: str, filters: dict[str, Any], limit: int = 1
    ) -> list[dict[str, Any]]:
        """按 model_key + properties 精确查找（走持久化索引）。

        提交/打开链接这类热路径必须用它，不能全表扫描后再在 Python 里过滤。
        """
        try:
            clause, binds = self._filter_clause(filters)
            aql = f"""
            FOR doc IN @@collection
            FILTER doc.model_key == @model_key{clause}
            LIMIT @limit
            RETURN doc
            """
            binds.update({
                "@collection": COLLECTION_NAME,
                "model_key": model_key,
                "limit": limit,
            })
            return list(self._db.aql.execute(aql, bind_vars=binds))
        except Exception as e:
            raise handle_arango_error(e)

    def list_by_properties(
        self, model_key: str, filters: dict[str, Any], limit: int = 100, offset: int = 0
    ) -> list[dict[str, Any]]:
        """按 model_key + properties 分页列表（走持久化索引）。"""
        try:
            clause, binds = self._filter_clause(filters)
            aql = f"""
            FOR doc IN @@collection
            FILTER doc.model_key == @model_key{clause}
            SORT doc._key ASC
            LIMIT @offset, @limit
            RETURN doc
            """
            binds.update({
                "@collection": COLLECTION_NAME,
                "model_key": model_key,
                "offset": offset,
                "limit": limit,
            })
            return list(self._db.aql.execute(aql, bind_vars=binds))
        except Exception as e:
            raise handle_arango_error(e)

    def list_all(self, limit: int = 100, offset: int = 0) -> list[dict[str, Any]]:
        """获取所有对象"""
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

    def update(self, key: str, data: dict[str, Any]) -> dict[str, Any] | None:
        """更新对象"""
        try:
            self._collection.update({"_key": key, **data})
            return self.get_by_key(key)
        except Exception as e:
            raise handle_arango_error(e)

    def delete_by_project_id(self, project_id: str) -> int:
        """删除项目下的全部内核对象及其关系边，返回删除的对象数。

        项目删除必须走这里：按 model_key 逐个 list 再过滤会被默认 limit
        截断，留下孤儿；直接按 project_id 走 AQL 才能一次清干净。
        """
        try:
            ids = list(self._db.aql.execute(
                """
                FOR doc IN @@collection
                FILTER doc.properties.project_id == @project_id
                RETURN doc._id
                """,
                bind_vars={"@collection": COLLECTION_NAME, "project_id": project_id},
            ))
            if not ids:
                return 0
            # 先删边，避免 _from/_to 指向已删除对象留下悬空关系
            self._db.aql.execute(
                """
                FOR rel IN sys_relations
                FILTER rel._from IN @ids OR rel._to IN @ids
                REMOVE rel IN sys_relations
                """,
                bind_vars={"ids": ids},
            )
            removed = list(self._db.aql.execute(
                """
                FOR doc IN @@collection
                FILTER doc._id IN @ids
                REMOVE doc IN @@collection
                RETURN OLD._key
                """,
                bind_vars={"@collection": COLLECTION_NAME, "ids": ids},
            ))
            return len(removed)
        except Exception as e:
            raise handle_arango_error(e)

    def delete(self, key: str) -> bool:
        """删除对象"""
        try:
            self._collection.delete(key)
            return True
        except Exception as e:
            raise handle_arango_error(e)

    def count_by_model_key(self, model_key: str) -> int:
        """统计指定 model_key 的对象数量"""
        try:
            aql = "FOR doc IN @@collection FILTER doc.model_key == @model_key COLLECT WITH COUNT INTO c RETURN c"
            cursor = self._db.aql.execute(
                aql, bind_vars={"@collection": COLLECTION_NAME, "model_key": model_key}
            )
            results = list(cursor)
            return results[0] if results else 0
        except Exception as e:
            raise handle_arango_error(e)
