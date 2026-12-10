#!/bin/sh
# Handover Blackboard (server edition): needs Node 18 or newer.
cd "$(dirname "$0")"
exec node server/server.js
