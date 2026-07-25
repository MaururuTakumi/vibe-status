#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
codex_root=${CODEX_HOME:-"$HOME/.codex"}
skill_target="$codex_root/skills/vibe-status"

npm install --prefix "$repo_root"

mkdir -p "$skill_target/agents" "$skill_target/scripts"
install -m 0644 "$repo_root/skills/vibe-status/SKILL.md" "$skill_target/SKILL.md"
install -m 0644 "$repo_root/skills/vibe-status/agents/openai.yaml" "$skill_target/agents/openai.yaml"
install -m 0755 "$repo_root/skills/vibe-status/scripts/vibe_status.py" "$skill_target/scripts/vibe_status.py"
printf '%s\n' "$repo_root" > "$skill_target/scripts/dashboard-root.txt"

printf 'Installed Vibe Status skill: %s\n' "$skill_target"
printf 'Invoke it in Codex with: $vibe-status\n'
