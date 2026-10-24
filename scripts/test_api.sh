#!/usr/bin/env bash
# Usage: scripts/test_api.sh [model] [prompt]     (default model webai/gemini)
# Reads the API key from $WEBAI_API_KEY or config/api_key (never printed).
set -u
cd "$(dirname "$0")/.."
BASE="${WEBAI_BASE:-http://127.0.0.1:8787}"
KEY="${WEBAI_API_KEY:-$(cat config/api_key 2>/dev/null)}"
MODEL="${1:-webai/gemini}"
PROMPT="${2:-Reply with exactly: pong}"
echo "== healthz";  curl -s "$BASE/healthz"; echo
echo "== models";   curl -s "$BASE/v1/models" -H "Authorization: Bearer $KEY"; echo
echo "== bad key (expect 401)"; curl -s -o /dev/null -w "%{http_code}\n" "$BASE/v1/models" -H "Authorization: Bearer wrong"
echo "== non-stream ($MODEL)"
curl -s -w "\nHTTP %{http_code}\n" "$BASE/v1/chat/completions" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d "{\"model\":\"$MODEL\",\"messages\":[{\"role\":\"user\",\"content\":\"$PROMPT\"}]}"
echo "== stream ($MODEL)"
curl -sN -w "\nHTTP %{http_code}\n" "$BASE/v1/chat/completions" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d "{\"model\":\"$MODEL\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"$PROMPT\"}]}"
