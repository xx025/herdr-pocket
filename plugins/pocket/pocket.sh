#!/usr/bin/env bash
# Herdr starts this pane in the plugin directory.
set -eu

page=install
show_url=0
redraw=1

draw() {
    local rows cols url width height row
    local -a code=()
    read -r rows cols < <(stty size < /dev/tty)
    {
        IFS= read -r url
        while IFS= read -r row; do code+=("$row"); done
    } < "$page.qr"

    # Two modules per cell. Each square includes a four-module white margin.
    height=${#code[@]}
    width=$((2 * height - 1))
    printf '\033[0m\033[2J\033[H'
    printf '1 APK  2 EN  3 中文  u URL  q Quit'
    if (( show_url || cols < width || rows < height + 1 )); then
        printf '\r\n%s' "$url"
        return
    fi
    for row in "${code[@]}"; do
        printf '\r\n%*s\033[38;2;0;0;0;48;2;255;255;255m%s\033[0m' \
            "$(( (cols - width) / 2 ))" '' "${row//./ }"
    done
    # Count bytes as a conservative width for the Chinese anchor.
    local LC_ALL=C
    if (( rows > height + 1 && cols >= ${#url} )); then
        printf '\r\n%s' "$url"
    fi
}

trap 'printf "\033[0m\033[?25h"' EXIT
trap 'exit' INT TERM HUP
trap 'redraw=1' WINCH
printf '\033[?25l'
# Bash defers WINCH during read. Bound that wait without repainting idle panes.
timeout=0.15
if (( BASH_VERSINFO[0] < 4 )); then timeout=1; fi
while [[ -t 0 ]]; do
    if (( redraw )); then
        redraw=0
        draw
    fi
    IFS= read -rsn1 -t "$timeout" key || continue
    case $key in
        1) page=install; show_url=0 ;;
        2) page=english; show_url=0 ;;
        3) page=chinese; show_url=0 ;;
        u|U) show_url=$((1 - show_url)) ;;
        q|Q|'') break ;;
        *) continue ;;
    esac
    redraw=1
done
