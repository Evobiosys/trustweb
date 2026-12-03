#!/bin/sh
# SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
# c30 matrix-e2ee: a throwaway Synapse for apps/trustweb/test/e2e/matrix_e2ee.mjs. Never a real homeserver, never a real account.
#   matrix_e2e_hs.sh up     -> prints nothing but "ready http://127.0.0.1:18008" (image + data under /private/tmp)
#   matrix_e2e_hs.sh down   -> stops and removes the container (data stays in /private/tmp/c30-synapse)
set -eu
P=${PODMAN:-podman}
CONN=${PODMAN_CONNECTION:-bterelay}
D=/private/tmp/c30-synapse
IMG=docker.io/matrixdotorg/synapse:v1.166.0
NAME=c30-synapse
pm() { "$P" --connection "$CONN" "$@"; }
case "${1:-}" in
  up)
    mkdir -p "$D"
    if [ ! -f "$D/homeserver.yaml" ]; then
      pm run --rm -v "$D:/data:Z" -e SYNAPSE_SERVER_NAME=hs.local -e SYNAPSE_REPORT_STATS=no "$IMG" generate >/dev/null
      cat >> "$D/homeserver.yaml" <<'Y'
# appended for the local test server only (never used anywhere else)
enable_registration: true
enable_registration_without_verification: true
rc_message: {per_second: 1000, burst_count: 1000}
rc_registration: {per_second: 1000, burst_count: 1000}
rc_login:
  address: {per_second: 1000, burst_count: 1000}
  account: {per_second: 1000, burst_count: 1000}
  failed_attempts: {per_second: 1000, burst_count: 1000}
rc_joins:
  local: {per_second: 1000, burst_count: 1000}
rc_invites:
  per_room: {per_second: 1000, burst_count: 1000}
  per_user: {per_second: 1000, burst_count: 1000}
rc_key_requests: {per_second: 1000, burst_count: 1000}
rc_admin_redaction: {per_second: 1000, burst_count: 1000}
Y
    fi
    pm container exists "$NAME" || pm run -d --name "$NAME" -p 127.0.0.1:18008:8008 -v "$D:/data:Z" "$IMG" >/dev/null
    pm start "$NAME" >/dev/null
    i=0; until curl -fs http://127.0.0.1:18008/health >/dev/null 2>&1; do i=$((i+1)); [ $i -lt 180 ] || { echo "synapse did not come up" >&2; exit 1; }; sleep 1; done
    echo "ready http://127.0.0.1:18008"
    ;;
  down)
    pm stop "$NAME" >/dev/null 2>&1 || true
    pm rm "$NAME" >/dev/null 2>&1 || true
    ;;
  *) echo "usage: $0 up|down" >&2; exit 2 ;;
esac
