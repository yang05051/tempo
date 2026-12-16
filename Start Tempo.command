#!/bin/zsh
set -e
cd "${0:A:h}"
export PATH="$PWD/.tools/bin:$PATH"
if ! command -v node >/dev/null; then
  echo "Install Node.js 22.14+ and follow the setup steps in README.md."
  exit 1
fi
if [[ ! -f dist/index.html ]]; then
  npm run build
fi
echo "Open the link below in your browser. Press Control-C to stop Tempo."
exec node server/index.js
