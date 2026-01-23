#!/usr/bin/env zsh
set -euo pipefail

# Avoid zsh history expansion breaking commands that contain '!'
# (common in JS snippets like `if (!x) ...`).
unsetopt HIST_EXPAND 2>/dev/null || true
setopt NO_HIST_EXPAND 2>/dev/null || true

# Ensure Homebrew is on PATH for non-login shells (common in automation).
if [[ -x /opt/homebrew/bin/brew ]]; then
  eval "$(/opt/homebrew/bin/brew shellenv)"
fi

# node@20 is keg-only; brew shellenv does not add it to PATH.
for candidate in \
  /opt/homebrew/opt/node@20/bin \
  /usr/local/opt/node@20/bin \
  /opt/homebrew/opt/node/bin \
  /usr/local/opt/node/bin
do
  if [[ -d "$candidate" ]]; then
    export PATH="$candidate:$PATH"
    break
  fi
done

# Fix common npm TLS issues on macOS/corporate networks by using system/OpenSSL CAs.
# (Prefer this over disabling strict SSL.)
export NODE_OPTIONS="${NODE_OPTIONS:-} --use-openssl-ca"
export SSL_CERT_FILE="${SSL_CERT_FILE:-/etc/ssl/cert.pem}"

exec "$@"
