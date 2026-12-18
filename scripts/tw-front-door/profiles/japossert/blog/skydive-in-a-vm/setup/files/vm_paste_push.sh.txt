#!/bin/bash
# SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
# vm_paste_push.sh [vm]: copy the Mac clipboard (text) into the Tart VM's clipboard. Called by ~/.hammerspoon/vm_paste.lua on a manual Cmd+V in the VM window only.
export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
VM="${1:-$(sed -n 's/^LAST=//p' "$HOME/.config/macosvm/settings" 2>/dev/null)}"; VM="${VM:-skydive}"
ip=$(tart ip "$VM" 2>/dev/null) || exit 1
TXT=$(pbpaste | head -c 2000000; echo x); TXT=${TXT%x}      # text only, 2 MB cap
[ -n "${TXT//[[:space:]]/}" ] || exit 0
printf '%s' "$TXT" | ssh -i "$HOME/.ssh/vm_paste_ed25519" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=3 \
  -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR \
  -o ControlMaster=auto -o ControlPath=/tmp/vmpaste-%C -o ControlPersist=300 \
  "admin@$ip" 'LANG=en_US.UTF-8 pbcopy'
