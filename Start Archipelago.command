#!/bin/sh
export ARCHIPELAGO_OPEN_BROWSER=1
exec "$(dirname "$0")/scripts/archipelago.sh" dashboard
