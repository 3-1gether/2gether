#!/bin/sh
# start.sh <name> [flags]: the server with its own relay at the address <name> has now.  The relay
# announces the address it started with, so when the name moves this ends, and Docker starts it again.
name=$1
shift
[ -f data/config.json ] ||
    echo "{\"writableGroups\": true, \"proxyURL\": \"https://$name/\"}" > data/config.json

address() { getent ahostsv4 "$name" | { read -r ip _ && echo "$ip"; }; }

started=$(address)
if [ -z "$started" ]; then
    echo "$name has no address"
    sleep 5
    exit 1
fi
twogether "$@" -turn "$started:1194" &
server=$!
trap 'kill $server' TERM INT
while sleep 30; do
    now=$(address)
    if [ -n "$now" ] && [ "$now" != "$started" ]; then
        echo "$name has a new address: restarting"
        kill $server
        break
    fi
done &
wait $server
# Again, if a signal ended the first: the server saves its data as it stops.
wait $server
