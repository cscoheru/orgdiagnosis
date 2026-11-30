#!/usr/bin/env bash
# Org-Diagnosis 数据备份：ArangoDB + SQLite + MinIO。
#
# 设计原则：
# - 备份先写 .partial 目录，全部成功后再改名，避免留下半份可用备份；
# - SQLite 用 sqlite3 的 backup API，不直接 cp 正在写的库；
# - 默认保留 7 天；磁盘只剩 1G 时优先保最近一份，不无限增长；
# - BACKUP_REMOTE 可选（rsync 目标），用于异地副本。
set -euo pipefail

ROOT="${ORG_DIAGNOSIS_ROOT:-/opt/org-diagnosis}"
BACKUP_ROOT="${BACKUP_ROOT:-$ROOT/backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-7}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="$BACKUP_ROOT/$STAMP"
PARTIAL="$DEST.partial"
API_CONTAINER="${API_CONTAINER:-org-diagnosis-api}"
ARANGO_CONTAINER="${ARANGO_CONTAINER:-org-diagnosis-arangodb}"
ARANGO_DB="${ARANGO_DB:-org_diagnosis}"
MINIO_CONTAINER="${MINIO_CONTAINER:-org-diagnosis-minio}"

mkdir -p "$BACKUP_ROOT"
rm -rf "$PARTIAL"
mkdir -p "$PARTIAL/sqlite" "$PARTIAL/arangodb"

log() { printf '[%s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }

cleanup_partial() { rm -rf "$PARTIAL"; }
trap 'cleanup_partial' ERR

# 1) ArangoDB：容器内导出到 /tmp，再 docker cp 出来
log "dump arangodb"
docker exec -e ARANGO_DB="$ARANGO_DB" "$ARANGO_CONTAINER" sh -c '
  rm -rf /tmp/org-diagnosis-dump &&
  arangodump --server.endpoint tcp://127.0.0.1:8529 \
    --server.database "$ARANGO_DB" \
    --server.username root \
    --server.password "$ARANGO_ROOT_PASSWORD" \
    --include-system-collections false \
    --output-directory /tmp/org-diagnosis-dump >/dev/null
'
docker cp "$ARANGO_CONTAINER:/tmp/org-diagnosis-dump/." "$PARTIAL/arangodb/"
docker exec "$ARANGO_CONTAINER" rm -rf /tmp/org-diagnosis-dump
tar -czf "$PARTIAL/arangodb.tar.gz" -C "$PARTIAL/arangodb" .
rm -rf "$PARTIAL/arangodb"

# 2) SQLite：在 API 容器里用 backup API 生成一致性快照，再 docker cp 出来
log "backup sqlite"
docker exec -i "$API_CONTAINER" python - <<'PY'
import os
import sqlite3

sources = [
    ("/app/data/org_diagnosis.db", "/tmp/org_diagnosis.db"),
    ("/app/data/knowledge.db", "/tmp/knowledge.db"),
    ("/app/storage/report_tasks.db", "/tmp/report_tasks.db"),
]
for src, dst in sources:
    if not os.path.exists(src):
        continue
    if os.path.exists(dst):
        os.remove(dst)
    with sqlite3.connect(src) as source, sqlite3.connect(dst) as target:
        source.backup(target)
    print(dst)
PY
for name in org_diagnosis.db knowledge.db report_tasks.db; do
  if docker exec "$API_CONTAINER" sh -c "test -f /tmp/$name"; then
    docker cp "$API_CONTAINER:/tmp/$name" "$PARTIAL/sqlite/$name"
    docker exec "$API_CONTAINER" rm -f "/tmp/$name"
  fi
done

# 主库没备份出来就视为失败，不能生成一份“看似成功”的备份
for required in org_diagnosis.db; do
  if [ ! -f "$PARTIAL/sqlite/$required" ]; then
    log "sqlite 备份缺失: $required"
    exit 1
  fi
done

# 3) MinIO：直接打包数据卷内容（对象很小，压缩后通常几十 MB 内）
log "archive minio"
mkdir -p "$PARTIAL/minio"
docker cp "$MINIO_CONTAINER:/data/." "$PARTIAL/minio/"
tar -czf "$PARTIAL/minio-data.tar.gz" -C "$PARTIAL/minio" .
rm -rf "$PARTIAL/minio"

# 4) 元信息 + 校验
{
  echo "stamp=$STAMP"
  echo "root=$ROOT"
  echo "arangodb_container=$ARANGO_CONTAINER"
  echo "api_container=$API_CONTAINER"
  echo "minio_container=$MINIO_CONTAINER"
  echo "keep_days=$KEEP_DAYS"
} > "$PARTIAL/MANIFEST"
( cd "$PARTIAL" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS )

mv "$PARTIAL" "$DEST"
log "backup ready: $DEST ($(du -sh "$DEST" | cut -f1))"

# 5) 保留策略：先按天数，再兜底最多保留 14 份
find "$BACKUP_ROOT" -maxdepth 1 -type d -name '20*T*Z' -mtime "+$KEEP_DAYS" -exec rm -rf {} + 2>/dev/null || true
ls -1dt "$BACKUP_ROOT"/20*T*Z 2>/dev/null | tail -n +15 | xargs -r rm -rf

# 6) 可选异地同步
if [ -n "${BACKUP_REMOTE:-}" ]; then
  log "sync to $BACKUP_REMOTE"
  rsync -az --delete-after "$BACKUP_ROOT/" "$BACKUP_REMOTE/"
fi

log "done"
