#!/usr/bin/env bash
# Installs extensions from this repository with `pi install`. Works with bash 3.2 (macOS) and later.
# curl -fsSL https://raw.githubusercontent.com/steveimm/pi-ext-collection/main/install.sh | bash
set -euo pipefail

MIN_PI_VERSION="1.10.0"
SCOPE="@steveimm"
NAMES=(pi-background pi-better-ui pi-change-dir pi-chat-template-kwargs pi-permissions pi-queue-message pi-subagent pi-web-search)
SUMMARIES=(
	"Background commands, checks, and reminders with /bg"
	"Pinned messages, sticky prompts, timing, tool rows"
	"Directory changes with /cd"
	"chat_template_kwargs overrides with /ctk"
	"Yolo, manual, or auto tool approval with /permissions"
	"Queued message toggle and force send"
	"Background subagents with /agents"
	"Web search and page reading"
)
SELECTED=()
INSTALLED=()

fail() {
	printf 'Error: %s\n' "$1" >&2
	exit 1
}

# True when version $1 is at least version $2. Pre-release suffixes are ignored.
version_at_least() {
	local have need i x y
	IFS=. read -r -a have <<<"$1"
	IFS=. read -r -a need <<<"$2"
	for i in 0 1 2; do
		x=${have[i]:-0}
		x=${x%%[!0-9]*}
		y=${need[i]:-0}
		if ((10#${x:-0} > 10#$y)); then return 0; fi
		if ((10#${x:-0} < 10#$y)); then return 1; fi
	done
	return 0
}

check_pi() {
	local version
	command -v pi >/dev/null 2>&1 || fail "Pi is not installed. Install Pi $MIN_PI_VERSION or later first: https://github.com/earendil-works/pi"
	version=$(pi --version </dev/null 2>/dev/null | head -n 1) || true
	version=${version##* }
	[[ $version =~ ^[0-9]+\.[0-9]+ ]] || fail "Could not read the Pi version from 'pi --version'."
	version_at_least "$version" "$MIN_PI_VERSION" || fail "Pi $version is installed, but these extensions need Pi $MIN_PI_VERSION or later. Update Pi, then run this script again."
	printf 'Found Pi %s.\n' "$version"
}

# Packages listed under "User packages:" in `pi list`, one per line without the npm: prefix.
user_packages() {
	pi list </dev/null 2>/dev/null | awk '/^User packages:/ { user = 1; next } /^[^ ]/ { user = 0 } user && /^  npm:/ { sub(/^  npm:/, ""); print }' || true
}

render() {
	local i pointer box note
	for ((i = 0; i < ${#NAMES[@]}; i++)); do
		pointer=" "
		if ((i == CURSOR)); then pointer=">"; fi
		box="[ ]"
		if ((SELECTED[i])); then box="[x]"; fi
		note=""
		if ((INSTALLED[i])); then note=" (installed)"; fi
		if ((i == CURSOR)); then printf '\033[2K\033[1m%s %s %-24s %s%s\033[0m\n' "$pointer" "$box" "${NAMES[i]}" "${SUMMARIES[i]}" "$note"
		else printf '\033[2K%s %s %-24s %s%s\n' "$pointer" "$box" "${NAMES[i]}" "${SUMMARIES[i]}" "$note"
		fi
	done
}

choose() {
	local count=${#NAMES[@]} installed i key rest all
	installed=$'\n'$(user_packages)$'\n'
	for ((i = 0; i < count; i++)); do
		if [[ $installed == *$'\n'"$SCOPE/${NAMES[i]}"$'\n'* ]]; then INSTALLED[i]=1; SELECTED[i]=0; else INSTALLED[i]=0; SELECTED[i]=1; fi
	done
	CURSOR=0

	# Key hints match the extensions' dialogs: bold keys, dim actions, joined with " · ".
	printf '\nChoose extensions to install.\n\033[1m↑/↓\033[0;2m move\033[0m · \033[1mspace\033[0;2m toggle\033[0m · \033[1ma\033[0;2m toggle all\033[0m · \033[1menter\033[0;2m install\033[0m · \033[1mq\033[0;2m quit\033[0m\n\n'
	printf '\033[?25l'
	trap 'printf "\033[?25h"' EXIT
	render
	while true; do
		IFS= read -rsn1 key <&3 || key=q
		# Arrow keys arrive as ESC [ A or ESC O A.
		if [[ $key == $'\e' ]]; then
			IFS= read -rsn2 -t 1 rest <&3 || rest=""
			key=$key$rest
		fi
		case $key in
			$'\e[A' | $'\eOA' | k) CURSOR=$(((CURSOR + count - 1) % count)) ;;
			$'\e[B' | $'\eOB' | j) CURSOR=$(((CURSOR + 1) % count)) ;;
			" ") SELECTED[CURSOR]=$((1 - SELECTED[CURSOR])) ;;
			a | A)
				all=1
				for ((i = 0; i < count; i++)); do if ((!SELECTED[i])); then all=0; fi; done
				for ((i = 0; i < count; i++)); do SELECTED[i]=$((1 - all)); done
				;;
			"") break ;;
			q | Q)
				printf '\nCancelled. Nothing was installed.\n'
				exit 0
				;;
		esac
		printf '\033[%dA' "$count"
		render
	done
	printf '\033[?25h'
}

install_selected() {
	local i chosen=0 failed=""
	for ((i = 0; i < ${#NAMES[@]}; i++)); do
		if ((!SELECTED[i])); then continue; fi
		chosen=1
		printf '\nInstalling %s/%s...\n' "$SCOPE" "${NAMES[i]}"
		if ! pi install "npm:$SCOPE/${NAMES[i]}" <&3; then failed="$failed ${NAMES[i]}"; fi
	done
	if ((!chosen)); then
		printf '\nNothing selected. Nothing was installed.\n'
		return
	fi
	if [[ -n $failed ]]; then fail "Could not install:$failed"; fi
	printf '\nDone. Start a new Pi session, or run /reload in an open one, to load the extensions.\n'
}

main() {
	check_pi
	# With `curl | bash`, standard input is this script, so keys are read from the terminal instead.
	{ exec 3</dev/tty; } 2>/dev/null || fail "No terminal is available for the checklist. Run this script from a terminal."
	choose
	install_selected
}

main "$@"
