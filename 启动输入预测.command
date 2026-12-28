#!/bin/sh
set -eu
cd "$(dirname "$0")"
for runtime in /Applications/ChatGPT.app/Contents/Resources/node /Applications/Codex.app/Contents/Resources/node "$(command -v node || true)"; do
  if [ -x "$runtime" ]; then
    exec "$runtime" scripts/composer-prediction/launch.mjs
  fi
done
echo '找不到 Node.js，请安装 Node.js 24。' >&2
exit 1
