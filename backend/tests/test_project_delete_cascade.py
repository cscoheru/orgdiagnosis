"""项目删除必须清干净 SQLite 侧的子表与文件索引。

之前的 delete_project 只删 projects 一行；外键在 SQLite 默认不生效，
线上因此留下了孤儿需求、文件夹和 FTS 索引。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from lib.projects import store as project_store_module  # noqa: E402


def _prepare(tmp_path, monkeypatch):
    monkeypatch.setattr(project_store_module, "DB_PATH", str(tmp_path / "test.db"))
    store = project_store_module.ProjectStore()
    with project_store_module.get_db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS folders (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                parent_id TEXT,
                name TEXT NOT NULL,
                path TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS files (
                id TEXT PRIMARY KEY,
                folder_id TEXT,
                filename TEXT NOT NULL,
                minio_path TEXT NOT NULL,
                size INTEGER
            );
            CREATE VIRTUAL TABLE IF NOT EXISTS files_search USING fts5(file_id, filename, content);
            """
        )
        conn.commit()
    return store


def test_delete_project_cascades_sqlite_children(tmp_path, monkeypatch):
    store = _prepare(tmp_path, monkeypatch)
    project = store.create_project({"name": "待删除项目", "created_by": "u1"})
    project_id = project["id"]

    with project_store_module.get_db() as conn:
        conn.execute(
            "INSERT INTO folders (id, project_id, parent_id, name, path) VALUES (?, ?, NULL, 'root', '/')",
            ("f1", project_id),
        )
        conn.execute(
            "INSERT INTO files (id, folder_id, filename, minio_path, size) VALUES (?, ?, ?, ?, ?)",
            ("file1", "f1", "a.pdf", f"projects/{project_id}/a.pdf", 10),
        )
        conn.execute(
            "INSERT INTO files_search (file_id, filename, content) VALUES (?, ?, ?)",
            ("file1", "a.pdf", "内容"),
        )
        conn.commit()

    assert store.delete_project(project_id) is True

    with project_store_module.get_db() as conn:
        for table in ("projects", "project_requirements", "folders", "files", "files_search"):
            count = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            assert count == 0, f"{table} 仍有 {count} 行"


def test_delete_missing_project_returns_false(tmp_path, monkeypatch):
    store = _prepare(tmp_path, monkeypatch)
    assert store.delete_project("nope") is False
