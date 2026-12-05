#!/bin/sh
# Starts Pocket Code and opens it in its own app window.
cd "$(dirname "$0")" || exit 1
exec node server.js --app
