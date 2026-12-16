#!/usr/bin/env bash
set -euo pipefail

# Copy tests into a disposable container so Docker Desktop needs no host mounts.
container=$(docker create --network none "$1" sh -ec '
  python -c "import yt_dlp_ejs"
  yt-dlp --version
  ffmpeg -hide_banner -encoders | grep -w libmp3lame
  exec node --test test/*.test.js
')
trap 'docker rm -f "$container" >/dev/null' EXIT
docker cp test "$container:/app/test"
docker start -a "$container"
test "$(docker inspect -f '{{.State.ExitCode}}' "$container")" = 0
