#!/usr/bin/env bash
set -euo pipefail
eval "$(printf '%s' 'agenthub-e2e-keyring-password' | gnome-keyring-daemon --unlock --components=secrets)"
exec xvfb-run -a npm run e2e:secure-storage
