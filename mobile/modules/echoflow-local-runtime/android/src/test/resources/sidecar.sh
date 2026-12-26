#!/bin/sh
set -eu

lib=${0%/*}
mode=$(cat "$lib/mode")
id=$ECHOFLOW_MOBILE_TEST_INSTANCE
ready=$ECHOFLOW_MOBILE_READY_PATH

[ "$#" = 8 ]
[ "$*" = "server --app-root $HOME --host 127.0.0.1 --port 0 --auth-required" ]
[ "$PWD" = "$HOME" ]
[ "$CLAUDE_CONFIG_DIR" = "$HOME/.claude" ]
[ ! -e "$CLAUDE_CONFIG_DIR" ]
[ "$TMPDIR" = "$HOME/tmp" ] && [ -d "$TMPDIR" ] || exit 1
[ "${#ECHOFLOW_LOCAL_ACCESS_TOKEN}" -ge 32 ]
[ "${ready%/*}" = "$HOME" ]
[ ! -e "$ready" ]
echo "$id" >> "$lib/started"
mkdir project
ln -s "$lib" link

protocol=1
port=41002
workDir=$HOME/project
provider=fixture
case "$mode" in
  noisy)
    dd if=/dev/zero bs=65536 count=8
    dd if=/dev/zero bs=65536 count=8 >&2
    ;;
  exit) exit 7 ;;
  timeout) read -r line || exit 0 ;;
  stale) id=other ;;
  version) protocol=2 ;;
  zero) port=0 ;;
  high) port=65536 ;;
  string) port='"41002"' ;;
  fraction) port=41002.5 ;;
  outside) workDir=$lib ;;
  blank) provider=' ' ;;
  malformed)
    echo 'private-fixture-output' >&2
    echo '{"private-fixture-data":' > "$ready.tmp"
    ;;
esac
if [ "$mode" != malformed ]; then
  echo "{\"protocol\":$protocol,\"instanceId\":\"$id\",\"port\":$port,\"workDir\":\"$workDir\",\"providerId\":\"$provider\"}" > "$ready.tmp"
fi
mv "$ready.tmp" "$ready"
if [ "$mode" = crash ]; then
  while [ ! -f "$lib/exit" ]; do sleep 0.05; done
  exit 8
fi
read -r line || touch "$lib/eof-$id"
