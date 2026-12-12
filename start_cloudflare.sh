#!/bin/zsh
set -e

PORT="${PORT:-8765}"
cd "$(dirname "$0")"

CLOUDFLARED_BIN=""
if [ -x "./bin/cloudflared" ]; then
  CLOUDFLARED_BIN="./bin/cloudflared"
elif command -v cloudflared >/dev/null 2>&1; then
  CLOUDFLARED_BIN="$(command -v cloudflared)"
else
  echo "❌ 找不到 cloudflared。"
  echo "👉 請執行 brew install cloudflared 或確認 ./bin/cloudflared 存在。"
  exit 1
fi

echo "🚀 正在啟動 K-Pulse Pro 對戰伺服器 (Port $PORT)..."
ruby server.rb &
SERVER_PID=$!

cleanup() {
  echo ""
  echo "🛑 正在關閉伺服器..."
  kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

sleep 1
echo "🌐 正在建立 Cloudflare Tunnel 公開 HTTPS 網址（手機與外網好友可直接開啟連線）..."
"$CLOUDFLARED_BIN" tunnel --url "http://localhost:$PORT"
