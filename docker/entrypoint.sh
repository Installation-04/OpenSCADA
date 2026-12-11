#!/bin/sh
# Starts OpenSCADA. With no project mounted on /project, runs the bundled demo so that
# `docker run -p 8080:8080 <image>` shows something (the demo is read-only: not a real project).
set -eu
if [ "${1:-}" = "start" ] && [ "${2:-}" = "/project" ] && [ ! -f /project/openscada.yaml ] && [ ! -f /project/openscada.yml ]; then
  echo "openscada: no project in /project, starting the bundled demo (read-only)." >&2
  set -- start /app/examples/demo
fi
exec node /app/dist/bin.js "$@"
