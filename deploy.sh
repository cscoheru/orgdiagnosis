#!/usr/bin/env bash
# Org-Diagnosis 部署：把仓库同步到 hk103，构建并启动 4 个容器
# （arangodb / minio / api / web），由宿主机 nginx-gateway 按容器名反代。
#
# 用法： ./deploy.sh
set -euo pipefail

REMOTE_HOST=${REMOTE_HOST:-hk}
REMOTE_ROOT=/opt/org-diagnosis
SRC_DIR="$REMOTE_ROOT/src"
LOCAL_ROOT="$(cd "$(dirname "$0")" && pwd)"

# hk103 链路在长时间构建时会掉 SSH；keepalive 让远端构建不因空闲断开被取消。
SSH_OPTS=(-o ConnectTimeout=20 -o ServerAliveInterval=20 -o ServerAliveCountMax=6)

echo "=== Org-Diagnosis deploy → $REMOTE_HOST:$SRC_DIR ==="

# 只同步代码；运行期数据、密钥、依赖目录都留在服务器上
rsync -az --delete \
  --exclude '/node_modules' \
  --exclude '/.next' \
  --exclude '/.git' \
  --exclude '/.serena' \
  --exclude '/test-results' \
  --exclude '/playwright-report' \
  --exclude '/data' \
  --exclude '/output' \
  --exclude '/storage' \
  --exclude '/backend/venv' \
  --exclude '/backend/data' \
  --exclude '/backend/storage' \
  --exclude '/backend/output' \
  --exclude '/backend/.env' \
  --exclude '/backend/__pycache__' \
  --exclude '/.env' \
  --exclude '/.env.local' \
  --exclude '.DS_Store' \
  "$LOCAL_ROOT/" "$REMOTE_HOST:$SRC_DIR/"

echo ">>> Building images (first run takes a few minutes)..."
ssh "${SSH_OPTS[@]}" "$REMOTE_HOST" "cd $SRC_DIR && docker compose build"

echo ">>> Starting stack..."
ssh "${SSH_OPTS[@]}" "$REMOTE_HOST" "cd $SRC_DIR && docker compose up -d --remove-orphans"

# api / web 不再发布宿主机端口（docker_internal 是 internal=true，而且
# 对外只经 nginx-gateway 反代），所以健康检查改为容器内自测 + 公网端到端。
echo ">>> Health check..."
ssh "${SSH_OPTS[@]}" "$REMOTE_HOST" '
  for i in $(seq 1 30); do
    docker exec org-diagnosis-api curl -sf http://127.0.0.1:8000/api/health >/dev/null 2>&1 && break
    sleep 2
  done
  echo -n "api  "
  docker exec org-diagnosis-api curl -sf http://127.0.0.1:8000/api/health || echo "FAILED"

  echo -n "web  "
  docker exec org-diagnosis-web node -e "fetch(\"http://127.0.0.1:3000/\").then(r=>{console.log(\"HTTP \"+r.status);process.exit(r.ok?0:1)}).catch(e=>{console.error(e.message);process.exit(1)})" || echo "FAILED"

  echo -n "public "
  curl -s -o /dev/null -w "HTTP %{http_code}\n" https://org-diagnosis.3strategy.cc/api/health || echo "FAILED"
'

echo
echo "=== Done ==="
echo "Public: https://org-diagnosis.3strategy.cc"
echo "Logs:   ssh $REMOTE_HOST 'docker logs -f org-diagnosis-api'"
