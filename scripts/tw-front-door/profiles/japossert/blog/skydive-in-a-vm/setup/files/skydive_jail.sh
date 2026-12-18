#!/bin/bash
# SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
# Skydive VM jail: Skydive gets full override INSIDE the VM, nothing on the host.
# Usage: skydive_jail.sh start | cancel | status | voice on|off | mic on|off
# Shares (read-write): ~/Desktop/Skydive Exchange, ~/Documents/skydive-share. Clipboard always off.
set -euo pipefail
VM=${SKYDIVE_VM:-skydive}
EX="$HOME/Desktop/Skydive Exchange"
CODEX="${SKYDIVE_SHARE2:-$HOME/Documents/skydive-share}"; mkdir -p "$CODEX"   # second read-write share: change or remove
ST="$HOME/.cache/skydive-jail"; mkdir -p "$ST"
LOG="$ST/tart.log"

get() { [ -f "$ST/$1" ] && cat "$ST/$1" || { [ "$1" = mic ] && echo on || echo off; }; }   # mic defaults on; voice (speaker) still defaults off
running() { tart list | grep -E "^local +$VM " | grep -q running; }
need_audio() { [ "$(get voice)" = on ] || [ "$(get mic)" = on ]; }

guest_audio() {
  local out_muted=true in_vol=0
  [ "$(get voice)" = on ] && out_muted=false
  [ "$(get mic)" = on ] && in_vol=75
  tart exec "$VM" osascript -e "set volume output muted $out_muted" -e "set volume input volume $in_vol" >/dev/null 2>&1 || true
}

start() {
  if running; then echo "jail already running"; status; return; fi
  mkdir -p "$EX"
  local audio=(--no-audio); need_audio && audio=()
  (tart run "$VM" --no-clipboard ${audio[@]+"${audio[@]}"} --dir "exchange:$EX" --dir "share2:$CODEX" >"$LOG" 2>&1 &)
  echo "${#audio[@]}" > "$ST/hard_audio_off"
  for _ in $(seq 1 60); do tart exec "$VM" /usr/bin/true 2>/dev/null && break; sleep 2; done
  tart exec "$VM" /bin/sh -c 'ln -sfn "/Volumes/My Shared Files/exchange" "$HOME/Desktop/Skydive Exchange"; ln -sfn "/Volumes/My Shared Files/share2" "$HOME/Desktop/Shared 2"'
  guest_audio
  touch "$ST/running"
  status
}

cancel() {
  [ -f "$ST/running" ] && mv "$ST/running" "$ST/stopped.$(date +%s)" || true
  running && tart stop "$VM" --timeout 5 >/dev/null 2>&1 || true
  running && echo "WARN: VM still running" || echo "jail cancelled: VM stopped, shares detached"
}

toggle() {
  local what=$1 val=$2
  [ "$val" = on ] || [ "$val" = off ] || { echo "usage: $what on|off"; exit 2; }
  echo "$val" > "$ST/$what"
  if running; then
    local hard_off; hard_off=$(cat "$ST/hard_audio_off" 2>/dev/null || echo 1)
    if { need_audio && [ "$hard_off" = 1 ]; } || { ! need_audio && [ "$hard_off" = 0 ]; }; then
      echo "audio device change needs a VM restart (~40 s)"; cancel; start
    else guest_audio; status; fi
  else status; fi
}

status() {
  local s=stopped; running && s=running
  echo "VM $VM: $s | voice $(get voice) | mic $(get mic) | clipboard off | shares: $EX, $CODEX (rw)"
}

cmd=${1:-status}; shift || true
case "$cmd" in
  start) start ;;
  cancel|stop) cancel ;;
  status) status ;;
  voice|mic) toggle "$cmd" "${1:-}" ;;
  *) echo "usage: $0 start|cancel|status|voice on|off|mic on|off"; exit 2 ;;
esac
