#!/bin/sh
set -eu

repo_root=$(CDPATH= cd "$(dirname "$0")" && pwd)
codex_root=${CODEX_HOME:-"$HOME/.codex"}
claude_root=${CLAUDE_HOME:-"$HOME/.claude"}
backup_root=${XDG_CACHE_HOME:-"$HOME/.cache"}/vibe-status/skill-backups
codex_skill_target=$codex_root/skills/vibe-status
claude_skill_target=$claude_root/skills/vibe-status
port=7787
non_interactive=0
no_open=0
no_serve=0
no_gh=0

codex_temp=
claude_temp=
codex_backup=
claude_backup=
codex_had_backup=0
claude_had_backup=0
codex_activated=0
claude_activated=0
finished=0

if [ ! -t 0 ]; then
  non_interactive=1
  no_open=1
fi

usage() {
  cat <<'EOF'
Usage: ./install.sh [options]

Options:
  --yes          Never prompt (recommended for CI)
  --no-open      Do not open the dashboard in a browser
  --no-serve     Install without starting the dashboard
  --no-gh        Skip the optional GitHub CLI authentication check
  --port PORT    Dashboard port (default: 7787)
  -h, --help     Show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --yes) non_interactive=1; no_open=1 ;;
    --no-open) no_open=1 ;;
    --no-serve) no_serve=1 ;;
    --no-gh) no_gh=1 ;;
    --port)
      if [ "$#" -lt 2 ]; then
        printf 'ERROR: --port requires a value\n' >&2
        exit 2
      fi
      port=$2
      shift
      ;;
    -h|--help) usage; exit 0 ;;
    *)
      printf 'ERROR: unknown option: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

case "$port" in
  ''|*[!0-9]*)
    printf 'ERROR: port must be a number between 1 and 65535\n' >&2
    exit 2
    ;;
esac
if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
  printf 'ERROR: port must be a number between 1 and 65535\n' >&2
  exit 2
fi

if ! command -v node >/dev/null 2>&1; then
  printf 'ERROR: Node.js 20 or newer is required: https://nodejs.org/\n' >&2
  exit 1
fi
node_major=$(node -p 'Number(process.versions.node.split(".")[0])')
if [ "$node_major" -lt 20 ]; then
  printf 'ERROR: Node.js 20 or newer is required (found %s)\n' "$(node --version)" >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  printf 'ERROR: npm is required and should be installed with Node.js\n' >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  printf 'ERROR: Python 3.10 or newer is required: https://www.python.org/\n' >&2
  exit 1
fi
if ! python3 -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)'; then
  printf 'ERROR: Python 3.10 or newer is required (found %s)\n' "$(python3 --version)" >&2
  exit 1
fi

cleanup_staged() {
  [ -z "$codex_temp" ] || rm -rf "$codex_temp"
  [ -z "$claude_temp" ] || rm -rf "$claude_temp"
}

restore_skill() {
  restore_target=$1
  restore_backup=$2
  restore_had_backup=$3
  restore_activated=$4
  if [ "$restore_activated" = "1" ] && [ -e "$restore_target" ]; then
    rm -rf "$restore_target"
  fi
  if [ "$restore_had_backup" = "1" ] && { [ -e "$restore_backup" ] || [ -L "$restore_backup" ]; }; then
    mkdir -p "$(dirname "$restore_target")"
    mv "$restore_backup" "$restore_target"
  fi
}

rollback() {
  set +e
  restore_skill "$claude_skill_target" "$claude_backup" "$claude_had_backup" "$claude_activated"
  restore_skill "$codex_skill_target" "$codex_backup" "$codex_had_backup" "$codex_activated"
  cleanup_staged
}

on_exit() {
  exit_status=$?
  trap - 0 HUP INT TERM
  if [ "$finished" != "1" ]; then
    rollback
  fi
  exit "$exit_status"
}
trap on_exit 0 HUP INT TERM

set_staged_path() {
  case $1 in
    codex) codex_temp=$2 ;;
    claude) claude_temp=$2 ;;
  esac
}

set_backup() {
  case $1 in
    codex) codex_backup=$2; codex_had_backup=$3 ;;
    claude) claude_backup=$2; claude_had_backup=$3 ;;
  esac
}

set_activated() {
  case $1 in
    codex) codex_activated=1 ;;
    claude) claude_activated=1 ;;
  esac
}

prepare_skill() {
  skill_name=$1
  skill_root=$2
  include_openai_metadata=$3
  skill_parent=$skill_root/skills
  skill_target=$skill_parent/vibe-status
  mkdir -p "$skill_parent" || return 1
  skill_temp=$(mktemp -d "$skill_parent/.vibe-status.tmp.XXXXXX") || return 1
  set_staged_path "$skill_name" "$skill_temp"
  staged_launcher=$skill_temp/scripts/vibe_status.py
  launcher=$skill_target/scripts/vibe_status.py
  escaped_launcher=$(printf '%s\n' "$launcher" | sed 's/[\\&|]/\\&/g')
  mkdir -p "$skill_temp/scripts" || return 1
  sed "s|__VIBE_STATUS_LAUNCHER__|$escaped_launcher|g" \
    "$repo_root/skills/vibe-status/SKILL.md" > "$skill_temp/SKILL.md" || return 1
  chmod 0644 "$skill_temp/SKILL.md" || return 1
  install -m 0755 "$repo_root/skills/vibe-status/scripts/vibe_status.py" "$staged_launcher" || return 1
  printf '%s\n' "$repo_root" > "$skill_temp/scripts/dashboard-root.txt" || return 1
  chmod 0644 "$skill_temp/scripts/dashboard-root.txt" || return 1
  if [ "$include_openai_metadata" = "1" ]; then
    mkdir -p "$skill_temp/agents" || return 1
    install -m 0644 "$repo_root/skills/vibe-status/agents/openai.yaml" "$skill_temp/agents/openai.yaml" || return 1
  fi
  [ -s "$skill_temp/SKILL.md" ] || return 1
  [ -x "$staged_launcher" ] || return 1
  [ -s "$skill_temp/scripts/dashboard-root.txt" ] || return 1
  grep -F "$launcher" "$skill_temp/SKILL.md" >/dev/null || return 1
  ! grep -F '__VIBE_STATUS_LAUNCHER__' "$skill_temp/SKILL.md" >/dev/null || return 1
  if [ "$include_openai_metadata" = "1" ]; then
    [ -s "$skill_temp/agents/openai.yaml" ] || return 1
  fi
  [ "$(dirname "$skill_temp")" = "$skill_parent" ] || return 1
}

next_backup_path() {
  backup_kind=$1
  backup_directory=$backup_root/$backup_kind
  backup_timestamp=$(date -u +%Y%m%dT%H%M%SZ)
  backup_candidate=$backup_directory/$backup_timestamp
  backup_number=1
  mkdir -p "$backup_directory" || return 1
  while [ -e "$backup_candidate" ]; do
    backup_candidate=$backup_directory/$backup_timestamp-$backup_number
    backup_number=$((backup_number + 1))
  done
  printf '%s\n' "$backup_candidate"
}

backup_skill() {
  backup_kind=$1
  backup_target=$2
  if [ -e "$backup_target" ] || [ -L "$backup_target" ]; then
    backup_path=$(next_backup_path "$backup_kind") || return 1
    mv "$backup_target" "$backup_path" || return 1
    set_backup "$backup_kind" "$backup_path" 1
  else
    set_backup "$backup_kind" "" 0
  fi
}

activate_skill() {
  activate_kind=$1
  activate_temp=$2
  activate_target=$3
  if [ "${VIBE_STATUS_TEST_FAIL_AFTER_BACKUP:-}" = "$activate_kind" ]; then
    printf '%s\n' "Test-only requested failure after $activate_kind backup." >&2
    return 1
  fi
  mv "$activate_temp" "$activate_target" || return 1
  set_staged_path "$activate_kind" ""
  set_activated "$activate_kind"
}

printf '\nVibe Status setup\n'
printf '  Checkout: %s\n' "$repo_root"
printf '  Codex Skill:  %s\n' "$codex_skill_target"
printf '  Claude Skill: %s\n' "$claude_skill_target"
printf '  Port:     %s\n\n' "$port"

if [ "${VIBE_STATUS_SKIP_NPM_INSTALL:-0}" != "1" ]; then
  npm ci --omit=dev --prefix "$repo_root"
fi
if ! prepare_skill codex "$codex_root" 1 || ! prepare_skill claude "$claude_root" 0; then
  printf '%s\n' 'Could not prepare Skills; no existing Skill was changed.' >&2
  exit 1
fi
if ! backup_skill codex "$codex_skill_target" || ! backup_skill claude "$claude_skill_target"; then
  printf '%s\n' 'Could not back up existing Skills.' >&2
  exit 1
fi
if ! activate_skill codex "$codex_temp" "$codex_skill_target" || ! activate_skill claude "$claude_temp" "$claude_skill_target"; then
  printf '%s\n' 'Could not install Skills; restoring existing Skills.' >&2
  exit 1
fi

finished=1
trap - 0 HUP INT TERM
printf 'Installed Vibe Status Skill for Codex: %s\n' "$codex_skill_target"
printf 'Installed Vibe Status Skill for Claude Code: %s\n' "$claude_skill_target"
[ "$codex_had_backup" != "1" ] || printf 'Codex Skill backup: %s\n' "$codex_backup"
[ "$claude_had_backup" != "1" ] || printf 'Claude Code Skill backup: %s\n' "$claude_backup"

if [ "$no_gh" -eq 0 ]; then
  if ! command -v gh >/dev/null 2>&1; then
    printf '\nGitHub Issue integration is optional. Install gh later and run: gh auth login\n'
  elif gh auth status --hostname github.com >/dev/null 2>&1; then
    printf '\nGitHub Issue integration: ready\n'
  elif [ "$non_interactive" -eq 0 ]; then
    printf '\nGitHub Issue integration is optional. Sign in now? [y/N] '
    IFS= read -r answer
    case "$answer" in
      y|Y|yes|YES) gh auth login --hostname github.com --web || printf 'GitHub login was not completed. Setup will continue without Issue enrichment.\n' ;;
      *) printf 'Skipped. You can enable it later with: gh auth login\n' ;;
    esac
  else
    printf '\nGitHub Issue integration is optional and not authenticated. Enable it later with: gh auth login\n'
  fi
fi

dashboard_url="http://127.0.0.1:$port/"
if [ "$no_serve" -eq 0 ]; then
  if ! launch_json=$(python3 "$codex_skill_target/scripts/vibe_status.py" launch --port "$port"); then
    printf '%s\n' "$launch_json" >&2
    exit 1
  fi
  dashboard_url=$(printf '%s' "$launch_json" | python3 -c 'import json, sys; print(json.load(sys.stdin)["local_url"])')
  printf '\nDashboard: %s\n' "$dashboard_url"
fi
if [ "$no_open" -eq 0 ] && [ "$no_serve" -eq 0 ]; then
  if command -v open >/dev/null 2>&1; then open "$dashboard_url"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$dashboard_url" >/dev/null 2>&1 &
  else printf 'No browser opener was found. Open the URL above manually.\n'
  fi
fi
printf '\nSetup complete.\n'
printf 'Codex: $vibe-status このプロジェクトの作業を追跡して\n'
printf 'Claude Code: /vibe-status このプロジェクトの作業を追跡して\n'
