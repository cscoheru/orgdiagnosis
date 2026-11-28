"""上传文件的通用护栏。

DOCX 和 XLSX 都是 ZIP。上传字节数限制（路由层的 MAX_UPLOAD_BYTES）只挡得住
压缩后的体积，挡不住一个 1 MB 的 zip 展开成 2 GB 的 XML——python-docx 和
openpyxl 都会在内存里把它完整展开。所以在交给解析器之前先读 central
directory 里的声明大小，这一步不解压任何数据。
"""
from __future__ import annotations

import io
import zipfile

# 展开后的总字节上限。客户真实问卷（含图片）展开后一般 < 5 MB。
MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024
# 单个 ZIP 的条目上限，防止几十万个空文件耗尽文件句柄。
MAX_ARCHIVE_ENTRIES = 5_000


def ensure_archive_within_limit(
    data: bytes,
    max_uncompressed: int = MAX_UNCOMPRESSED_BYTES,
    max_entries: int = MAX_ARCHIVE_ENTRIES,
) -> None:
    """非 ZIP 直接放行；ZIP 则在解析前校验展开体积与条目数。"""
    if not data.startswith(b"PK"):
        return

    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            infos = archive.infolist()
            if len(infos) > max_entries:
                raise ValueError(f"压缩包内文件数超过 {max_entries}，请检查后重新上传")
            total = sum(info.file_size for info in infos)
            if total > max_uncompressed:
                raise ValueError(
                    f"文件展开后约 {total / 1024 / 1024:.1f} MB，"
                    f"超过 {max_uncompressed // 1024 // 1024} MB 上限，"
                    "请压缩图片或拆分文件后重试"
                )
    except zipfile.BadZipFile as exc:
        raise ValueError("文件不是有效的 Office 文档，请重新导出后上传") from exc
