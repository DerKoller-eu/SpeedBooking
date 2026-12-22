#!/usr/bin/env bash
set -e

export NODE_ENV=production
export PORT=8099
# Only the Home Assistant Ingress proxy may talk to the app
export ALLOWED_PROXY_IPS=172.30.32.2
# Second entrance with a password, only opened if one is set
export EXTERNAL_PORT=28650
export SECRET_FILE=/data/session-secret
# Network of the other Home Assistant apps, such as cloudflared: only they may name the visitor's address
export TUNNEL_PEERS=172.30.33.
# The server gives up root rights right after reading the options
export RUN_AS=node
# The app does not use the Home Assistant API
unset SUPERVISOR_TOKEN HASSIO_TOKEN

exec node backend/server.js
