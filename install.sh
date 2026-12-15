#!/bin/sh
# localGPT: connect the localGPT app to the model server already running on this machine.
#   ./install.sh                  detect the server, choose how the phone reaches it, start the gateway, show a QR code
#   ./install.sh pair             show a new single-use pairing code
#   ./install.sh devices|revoke ID|status|stop|start
# Setup flags (see server/gateway/README.md): --upstream URL --upstream-key-env VAR --network tailscale|lan|https
#   --advertise URL --trust-http --services tts,stt,embeddings,browser,code --service-url NAME=URL --yes --port N
set -eu
cd "$(dirname "$0")"
HOME_DIR="${LOCALGPT_HOME:-$HOME/.localgpt-gateway}"
GATEWAY=server/gateway/gateway.py

if ! command -v python3 >/dev/null 2>&1 || ! python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))'; then
  echo "localGPT needs Python 3.9 or newer (python3)." >&2
  exit 1
fi

PY=python3
if [ -x "$HOME_DIR/venv/bin/python" ]; then
  PY="$HOME_DIR/venv/bin/python"
elif command -v qrencode >/dev/null 2>&1; then
  PY=python3
elif [ "${1:-}" = "" ] || [ "${1#-}" != "$1" ]; then
  echo "Installing qrcode 8.0 from PyPI in a private Python environment for the terminal QR code."
  mkdir -p "$HOME_DIR" && chmod 700 "$HOME_DIR"
  if [ ! -e "$HOME_DIR/venv" ] && python3 -m venv "$HOME_DIR/venv" >/dev/null 2>&1 && "$HOME_DIR/venv/bin/pip" install -q 'qrcode==8.0' >/dev/null 2>&1; then
    PY="$HOME_DIR/venv/bin/python"
  else
    echo "(Couldn't install the QR package; you'll get a link to paste instead.)"
  fi
fi

case "${1:-}" in
  pair|devices|revoke|status|stop|start|serve) exec "$PY" "$GATEWAY" "$@" ;;
esac

"$PY" "$GATEWAY" setup "$@"
"$PY" "$GATEWAY" start
"$PY" "$GATEWAY" pair
echo "Later: ./install.sh pair (another phone) · ./install.sh devices · ./install.sh revoke <id> · ./install.sh stop"
