"""
内核数据库管理

demo 模式: 使用 InMemoryDatabase，无需安装 ArangoDB
production 模式: 连接真实 ArangoDB
"""
from typing import Union

from app.kernel.config import kernel_settings

if kernel_settings.is_demo_mode:
    from arango.database import StandardDatabase as _StdDB
    from app.kernel.mock_database import InMemoryDatabase, get_mock_db

    def get_db() -> InMemoryDatabase:
        """获取数据库实例 (demo 模式)"""
        db = get_mock_db()
        # 确保集合存在
        for coll in ["sys_meta_models", "sys_objects", "sys_templates"]:
            db.create_collection(coll)
        db.create_collection("sys_relations", edge=True)
        return db

    def init_kernel_db() -> None:
        """初始化数据库 (demo 模式无需操作)"""
        get_db()  # 触发集合创建

    def close_kernel_db() -> None:
        """关闭连接 (demo 模式无需操作)"""
        pass
else:
    import os

    from arango import ArangoClient
    from arango.database import StandardDatabase as _StdDB
    from arango.exceptions import DatabaseCreateError, CollectionCreateError
    from arango.http import DefaultHTTPClient

    class ArangoDBManager:
        """ArangoDB 连接管理器"""

        _client: ArangoClient | None = None
        _db: _StdDB | None = None

        DOCUMENT_COLLECTIONS = ["sys_meta_models", "sys_objects", "sys_templates"]
        EDGE_COLLECTIONS = ["sys_relations"]

        @classmethod
        def get_client(cls) -> ArangoClient:
            if cls._client is None:
                # 默认连接池只有 10 条；提交接口走线程池后并发线程远大于 10，
                # 不扩容会让线程排队在连接池上，表现为单请求从 30ms 涨到 1s+。
                pool_size = int(os.getenv("ARANGO_POOL_SIZE", "50"))
                cls._client = ArangoClient(
                    hosts=kernel_settings.arango_url,
                    http_client=DefaultHTTPClient(
                        request_timeout=float(os.getenv("ARANGO_REQUEST_TIMEOUT", "60")),
                        pool_connections=pool_size,
                        pool_maxsize=pool_size,
                        pool_timeout=float(os.getenv("ARANGO_POOL_TIMEOUT", "30")),
                    ),
                )
            return cls._client

        @classmethod
        def get_database(cls) -> _StdDB:
            if cls._db is None:
                client = cls.get_client()
                cls._db = client.db(
                    name=kernel_settings.ARANGO_DATABASE,
                    username=kernel_settings.ARANGO_USER,
                    password=kernel_settings.ARANGO_PASSWORD,
                )
            return cls._db

        @classmethod
        def init_database(cls) -> None:
            client = cls.get_client()
            sys_db = client.db(
                name="_system",
                username=kernel_settings.ARANGO_USER,
                password=kernel_settings.ARANGO_PASSWORD,
            )
            try:
                sys_db.create_database(kernel_settings.ARANGO_DATABASE)
            except DatabaseCreateError:
                pass

            db = cls.get_database()
            for coll in cls.DOCUMENT_COLLECTIONS:
                try:
                    db.create_collection(coll)
                except CollectionCreateError:
                    pass
            for coll in cls.EDGE_COLLECTIONS:
                try:
                    db.create_collection(coll, edge=True)
                except CollectionCreateError:
                    pass

            # 热路径索引：提交时按 (survey_id, participant_key) 查重、公开链接按
            # invite_token / share_token 定位。没有索引时每次请求都要全表扫描，
            # 几百人并发会直接把数据库打满。已存在时 Arango 会报错，忽略即可。
            objects = db.collection("sys_objects")
            for fields in (
                ["model_key"],
                ["properties.survey_id"],
                ["properties.invite_token"],
                ["properties.share_token"],
            ):
                try:
                    objects.add_persistent_index(fields=fields, in_background=True)
                except Exception:
                    pass

            # 跨 worker 的提交去重不能只靠 threading.Lock：两个 uvicorn worker
            # 各自持锁时仍可能同时插入。唯一稀疏索引只约束同时带 survey_id 和
            # participant_key 的文档（即 Assessment_Response），不影响其它对象。
            try:
                objects.add_persistent_index(
                    fields=["properties.survey_id", "properties.participant_key"],
                    unique=True,
                    sparse=True,
                    in_background=True,
                )
            except Exception:
                # 历史重复数据会让唯一索引建不起来；退回普通索引保证查询性能，
                # 重复提交仍由应用层锁 + 查重挡住。
                try:
                    objects.add_persistent_index(
                        fields=["properties.survey_id", "properties.participant_key"],
                        in_background=True,
                    )
                except Exception:
                    pass
            meta_models = db.collection("sys_meta_models")
            try:
                meta_models.add_persistent_index(fields=["model_key"], in_background=True)
            except Exception:
                pass

        @classmethod
        def close(cls) -> None:
            if cls._client is not None:
                cls._client.close()
                cls._client = None
                cls._db = None

    def get_db() -> _StdDB:
        """获取数据库实例 (production 模式)"""
        return ArangoDBManager.get_database()

    def init_kernel_db() -> None:
        """初始化数据库 (production 模式)"""
        ArangoDBManager.init_database()

    def close_kernel_db() -> None:
        """关闭连接 (production 模式)"""
        ArangoDBManager.close()
