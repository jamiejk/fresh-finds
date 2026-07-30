#!/usr/bin/env bash
# Fresh Finds startup script
# Starts the addon server + Cloudflare tunnel for HTTPS
# Usage: bash start.sh

set -e
cd "$(dirname "$0")"

# Load .env
if [ -f .env ]; then
  export $(grep -v '^#' .env | xargs)
fi

# Default values
PORT=${PORT:-7000}
TMDB_API_KEY=${TMDB_API_KEY:?Set TMDB_API_KEY in .env}

# Kill any existing instances
taskkill /F /IM node.exe 2>/dev/null || true
taskkill /F /IM cloudflared.exe 2>/dev/null || true
sleep 1

# Start addon server (HTTP mode — tunnel provides HTTPS)
echo "Starting Fresh Finds addon server..."
USE_HTTPS=false PORT=$PORT TMDB_API_KEY=$TMDB_API_KEY node src/index.js &
SERVER_PID=$!
sleep 2

# Check if cloudflared exists
CLOUDFLARED="$HOME/cloudflared.exe"
if [ ! -f "$CLOUDFLARED" ]; then
  echo "Downloading cloudflared..."
  curl -sL -o "$CLOUDFLARED" "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
fi

# Start Cloudflare tunnel
echo "Starting Cloudflare tunnel..."
"$CLOUDFLARED" tunnel --url "http://localhost:$PORT" 2>&1 | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | head -1 &
TUNNEL_PID=$!

# Wait for tunnel URL
echo "Waiting for tunnel URL..."
TUNNEL_URL=""
for i in $(seq 1 15); do
  sleep 2
  TUNNEL_URL=$("$CLOUDFLARED" tunnel --url "http://localhost:$PORT" info 2>/dev/null | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' || true)
  # Alternative: read from the running tunnel's output
  break
done

echo ""
echo "========================================"
echo "  Fresh Finds is running!"
echo "========================================"
echo ""
echo "  Addon server: http://localhost:$PORT"
echo "  Manifest:     http://localhost:$PORT/manifest.json"
echo ""
echo "  To install in Stremio, add this URL manually:"
echo "    http://localhost:$PORT/manifest.json"
echo ""
echo "  Or wait for the tunnel URL above."
echo ""
echo "  Press Ctrl+C to stop."
echo ""

wait $SERVER_PID
