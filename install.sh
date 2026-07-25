#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
codex_root=${CODEX_HOME:-"$HOME/.codex"}
skill_target="$codex_root/skills/vibe-status"
port=7787
non_interactive=0
no_open=0
no_serve=0
no_gh=0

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
    --yes)
      non_interactive=1
      no_open=1
      ;;
    --no-open)
      no_open=1
      ;;
    --no-serve)
      no_serve=1
      ;;
    --no-gh)
      no_gh=1
      ;;
    --port)
      if [ "$#" -lt 2 ]; then
        printf 'ERROR: --port requires a value\n' >&2
        exit 2
      fi
      port=$2
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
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

printf '\nVibe Status setup\n'
printf '  Checkout: %s\n' "$repo_root"
printf '  Skill:    %s\n' "$skill_target"
printf '  Port:     %s\n\n' "$port"

npm ci --omit=dev --prefix "$repo_root"

mkdir -p "$skill_target/agents" "$skill_target/scripts"
install -m 0644 "$repo_root/skills/vibe-status/SKILL.md" "$skill_target/SKILL.md"
install -m 0644 "$repo_root/skills/vibe-status/agents/openai.yaml" "$skill_target/agents/openai.yaml"
install -m 0755 "$repo_root/skills/vibe-status/scripts/vibe_status.py" "$skill_target/scripts/vibe_status.py"
printf '%s\n' "$repo_root" > "$skill_target/scripts/dashboard-root.txt"

if [ "$no_gh" -eq 0 ]; then
  if ! command -v gh >/dev/null 2>&1; then
    printf '\nGitHub Issue integration is optional.\n'
    printf 'Install gh later and run: gh auth login\n'
  elif gh auth status --hostname github.com >/dev/null 2>&1; then
    printf '\nGitHub Issue integration: ready\n'
  elif [ "$non_interactive" -eq 0 ]; then
    printf '\nGitHub Issue integration is optional. Sign in now? [y/N] '
    IFS= read -r answer
    case "$answer" in
      y|Y|yes|YES)
        if gh auth login --hostname github.com --web; then
          printf 'GitHub Issue integration: ready\n'
        else
          printf 'GitHub login was not completed. Setup will continue without Issue enrichment.\n'
        fi
        ;;
      *)
        printf 'Skipped. You can enable it later with: gh auth login\n'
        ;;
    esac
  else
    printf '\nGitHub Issue integration is optional and not authenticated.\n'
    printf 'Enable it later with: gh auth login\n'
  fi
fi

dashboard_url="http://127.0.0.1:$port/"
if [ "$no_serve" -eq 0 ]; then
  if ! launch_json=$(
    python3 "$skill_target/scripts/vibe_status.py" launch --port "$port"
  ); then
    printf '%s\n' "$launch_json" >&2
    exit 1
  fi
  dashboard_url=$(
    printf '%s' "$launch_json" |
      python3 -c 'import json, sys; print(json.load(sys.stdin)["local_url"])'
  )
  printf '\nDashboard: %s\n' "$dashboard_url"
fi

if [ "$no_open" -eq 0 ] && [ "$no_serve" -eq 0 ]; then
  if command -v open >/dev/null 2>&1; then
    open "$dashboard_url"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$dashboard_url" >/dev/null 2>&1 &
  else
    printf 'No browser opener was found. Open the URL above manually.\n'
  fi
fi

printf '\nSetup complete.\n'
printf '1. Restart Codex if the skill does not appear.\n'
printf '2. Open any project in Codex.\n'
printf '3. Run: $vibe-status このプロジェクトの作業を追跡して\n'
