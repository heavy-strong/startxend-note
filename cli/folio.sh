#!/bin/sh
# Runs the command with the Folio app next to it as a plain Node.js: no window and no Dock icon.
self=$0
while [ -L "$self" ]; do
  link=$(readlink "$self")
  case $link in /*) self=$link ;; *) self=$(dirname "$self")/$link ;; esac
done
here=$(cd "$(dirname "$self")" && pwd -P) || exit 1
unset NODE_OPTIONS NODE_PATH ELECTRON_RUN_AS_NODE
ELECTRON_RUN_AS_NODE=1 exec "$here/../../MacOS/Folio Desktop" "$here/folio.mjs" "$@"
