#!/bin/sh
set -eu
# Never activate a Docker context or mount the user's home into the VM.
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
PROFILE=archipelago-isolation
SOCKET="$HOME/.colima/$PROFILE/docker.sock"
IMAGE=archipelago-browser:1.58.2-r3
command -v colima >/dev/null || { echo "Install Colima first." >&2; exit 1; }
command -v docker >/dev/null || { echo "Install the Docker CLI first." >&2; exit 1; }
check_mounts() {
  mounts=$(colima -p "$PROFILE" ssh -- mount) || return 1
  if printf '%s\n' "$mounts" | grep -Eq 'type (virtiofs|9p|sshfs)| on /Users(/| )'; then
    echo "The dedicated VM has host mounts. Review its configuration before continuing." >&2
    return 1
  fi
}
check_image() {
  version=$(docker --host "unix://$SOCKET" image inspect --format '{{ index .Config.Labels "org.archipelago.browser.version" }}' "$IMAGE" 2>/dev/null) || return 1
  [ "$version" = 1.58.2 ]
}
if [ "${1:-}" = "--check" ]; then
  [ -S "$SOCKET" ] && check_mounts && check_image || { echo "Isolated browser setup is incomplete." >&2; exit 1; }
  echo "Isolated browser ready."
  exit 0
fi
[ "$#" -eq 0 ] || { echo "Usage: $0 [--check]" >&2; exit 2; }
if [ -S "$SOCKET" ] && check_mounts && check_image; then
  echo "Isolated browser already ready."
  exit 0
fi
CONFIG="$HOME/.colima/$PROFILE/colima.yaml"
if [ -e "$CONFIG" ] && ! grep -Eq '^mounts: *(null|\[\]) *$' "$CONFIG"; then
  echo "Existing $PROFILE configuration may have host mounts. Review it before continuing." >&2
  exit 1
fi
if [ ! -S "$SOCKET" ]; then
  colima start "$PROFILE" --mount none --activate=false --ssh-config=false --ssh-agent=false --cpu 2 --memory 2 --disk 12
fi
check_mounts || { echo "Cannot verify the dedicated VM has no host mounts." >&2; exit 1; }
if ! check_image; then
  docker --host "unix://$SOCKET" build --tag "$IMAGE" "$ROOT/src/browser/isolation"
fi
check_image
echo "Isolated browser ready. Keep the dedicated Colima profile running."
