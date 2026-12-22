#!/usr/bin/env bash
set -e

export NODE_ENV=production
export PORT=8099
# Only the Home Assistant Ingress proxy may talk to the app
export ALLOWED_PROXY_IPS=172.30.32.2
# The server gives up root rights right after reading the options
export RUN_AS=node
# The app does not use the Home Assistant API
unset SUPERVISOR_TOKEN HASSIO_TOKEN

exec node backend/server.js
