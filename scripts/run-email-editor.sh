#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="${WEB_EDIT_NODE_BIN:-$(command -v node || true)}"
if [[ -z "$NODE_BIN" || $# -ne 1 ]]; then
  echo 'Uso: run-email-editor.sh --poll|--work|--status|--check-config|--backup' >&2
  exit 1
fi
case "$1" in --poll|--work|--status|--check-config|--backup) ;; *) exit 1 ;; esac
cd "$PROJECT_ROOT"
exec "$NODE_BIN" --import tsx scripts/email-editor/worker-cli.ts "$1"
