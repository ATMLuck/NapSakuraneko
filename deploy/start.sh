#!/bin/bash
set -eu
umask 077
program=qq-probe
args=(serve)
if [[ "${NS_VALIDATION_ONLY:-}" == 1 ]]; then
  case "${NS_CLIENT_SETUP:-}" in
    interactive|features|mention|images|login) ;;
    *) exit 1 ;;
  esac
fi
if [[ "${NS_QQ_CLIENT:-}" == 1 && "${NS_CLIENT_SETUP:-file}" == file ]]; then
  program=napsakuraneko
  args+=(--config /etc/napsakuraneko/config.json)
elif [[ "${NS_QQ_TRIAL:-}" == 1 || "${NS_QQ_CLIENT:-}" == 1 ]]; then
  program=napsakuraneko
  config=/run/napsakuraneko/config.json
  # The operator supplies fresh targets into tmpfs on each start.
  trap 'exit 0' TERM INT
  until [[ -s "$config" ]]; do sleep 0.25; done
  args+=(--config "$config")
fi
"$program" "${args[@]}" &
core=$!
desktop=
cleanup() {
  trap - TERM INT EXIT
  kill -TERM "$core" 2>/dev/null || true
  if [[ -n "$desktop" ]]; then
    for i in {1..30}; do
      kill -0 "$desktop" 2>/dev/null || break
      sleep 0.1
    done
    kill -TERM -- "-$desktop" 2>/dev/null || true
  fi
  wait "$core" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 0' TERM INT
for i in {1..50}; do
  kill -0 "$core" 2>/dev/null || exit 1
  if "$program" status >/dev/null 2>&1; then break; fi
  sleep 0.1
done
"$program" status >/dev/null
while true; do
  setsid dbus-run-session -- xvfb-run -a -s '-screen 0 1280x900x24 -nolisten tcp' \
    /opt/QQ/qq --disable-gpu >/dev/null 2>&1 &
  desktop=$!
  rc=0
  wait -n -p exited "$core" "$desktop" || rc=$?
  # An authenticated unbind restarts only the QQ desktop, preserving the WebUI.
  if [[ "$exited" != "$desktop" || "$rc" != 75 || "${NS_QQ_CLIENT:-}" != 1 ]]; then
    exit "$rc"
  fi
  desktop=
  kill -0 "$core" 2>/dev/null || exit 1
done
