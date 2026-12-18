#!/bin/bash
# SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
# vm_mic_toggle.sh <vm> [on|off|status]: restart a running Tart VM with host audio (microphone path) on or off, keeping its other run flags (shared folders etc.).
# Tart can only set audio at VM start (no runtime switch), so on/off RESTARTS the VM: unsaved state inside it is lost.
export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
VM="$1"; MODE="${2:-status}"; [ -n "$VM" ] || { echo "usage: vm_mic_toggle.sh <vm> [on|off|status]"; exit 2; }
# skydive: delegate to the jail script, which also sets the guest input volume (device attached + volume 0 = still deaf)
if [ "$VM" = skydive ] && [ "$MODE" != status ]; then exec "$HOME/.local/bin/skydive_jail.sh" mic "$MODE"; fi
exec python3 -I - "$VM" "$MODE" <<'PY'
import subprocess, sys, re, time, os
vm, mode = sys.argv[1], sys.argv[2]
ps = subprocess.run(['ps','-ww','-eo','command'],capture_output=True,text=True).stdout.splitlines()
line = next((l for l in ps if re.search(r'tart\.app/Contents/MacOS/tart run '+re.escape(vm)+r'( |$)', l)), None)
if not line: print(f"{vm} not running"); sys.exit(1)
rest = line.split('tart run ',1)[1][len(vm):].strip()
# split on ' --' boundaries so shared-folder paths with spaces stay whole
parts = [p.strip() for p in re.split(r'(?:^| )(?=--[a-z])', rest) if p.strip()]
cur = 'off' if '--no-audio' in parts else 'on'
if mode == 'status': print(f"{vm} mic {cur}"); sys.exit(0)
if mode == cur: print(f"{vm} mic already {cur}"); sys.exit(0)
parts = [p for p in parts if p != '--no-audio']
if mode == 'off': parts.insert(0, '--no-audio')
argv = ['tart','run',vm]
for p in parts:
    if p.startswith('--dir '): argv += ['--dir', p[6:]]
    else: argv.append(p)
subprocess.run(['tart','stop',vm],capture_output=True); time.sleep(4)
subprocess.Popen(argv, stdout=open(f'/tmp/{vm}-tart.log','w'), stderr=subprocess.STDOUT, start_new_session=True)
time.sleep(3); print(f"{vm} mic {mode}")
PY
