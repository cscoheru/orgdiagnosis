"""知识库文档可以带项目 ID 落库。

knowledge.db 里没有 projects 表，之前开启外键会让所有带项目的上传
报 "no such table: main.projects"，生产 documents 表长期为 0 行。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from lib.knowledge.store import KnowledgeBaseStore  # noqa: E402


def test_create_document_with_project_id(tmp_path):
    store = KnowledgeBaseStore(db_path=str(tmp_path / "knowledge.db"))
    doc_id = store.create_document({
        "id": "doc1",
        "filename": "a.pdf",
        "file_type": "pdf",
        "file_path": "documents/doc1.pdf",
        "file_size": 10,
        "project_id": "project-1",
        "title": "测试文档",
        "author": "",
        "page_count": 1,
        "metadata": {},
    })
    docs = store.list_documents(project_id="project-1")
    assert doc_id == "doc1"
    assert docs[0]["project_id"] == "project-1"
    assert docs[0]["id"] == "doc1"
