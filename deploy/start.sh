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
if [[ "${NS_QQ_CLIENT:-}" == 1 && "${1:-}" == bundle ]]; then
  # Only public build inputs. Never export runtime state or credentials.
  exec tar -C /usr/share/napsakuraneko/bundle -cf - compose.yaml seccomp-qq.json NOTICE.txt \
    -C /usr/share/common-licenses Apache-2.0
fi
if [[ "${NS_QQ_CLIENT:-}" == 1 && -z "${NS_CLIENT_SETUP:-}" && ! -e /etc/napsakuraneko/config.json ]]; then
  export NS_CLIENT_SETUP=managed
fi
if [[ "${NS_QQ_CLIENT:-}" == 1 && "${NS_CLIENT_SETUP:-}" == managed ]]; then
  program=napsakuraneko
  seed=/etc/napsakuraneko/config.json
  if [[ ! -e "$seed" ]]; then seed=/usr/share/napsakuraneko/default.json; fi
  args+=(--config "$seed")
elif [[ "${NS_QQ_CLIENT:-}" == 1 && "${NS_CLIENT_SETUP:-file}" == file ]]; then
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
  if [[ -n "$core" ]]; then kill -TERM "$core" 2>/dev/null || true; fi
  if [[ -n "$desktop" ]]; then
    for i in {1..30}; do
      kill -0 "$desktop" 2>/dev/null || break
      sleep 0.1
    done
    kill -TERM -- "-$desktop" 2>/dev/null || true
    for i in {1..20}; do
      kill -0 -- "-$desktop" 2>/dev/null || break
      sleep 0.1
    done
    kill -KILL -- "-$desktop" 2>/dev/null || true
    wait "$desktop" 2>/dev/null || true
  fi
  if [[ -n "$core" ]]; then wait "$core" 2>/dev/null || true; fi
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
  if [[ "$exited" == "$desktop" ]]; then
    # Unbinding replaces only the QQ desktop, preserving the WebUI.
    if [[ "$rc" == 75 && "${NS_QQ_CLIENT:-}" == 1 ]]; then
      desktop=
      kill -0 "$core" 2>/dev/null || exit 1
      continue
    fi
    # Closing IPC can make the desktop exit just before the core. Only the
    # core may request a restart. Don't interpret a desktop exit as one.
    for i in {1..20}; do
      kill -0 "$core" 2>/dev/null || break
      sleep 0.1
    done
    if kill -0 "$core" 2>/dev/null; then exit 1; fi
    rc=0
    wait "$core" || rc=$?
  fi
  core=
  if [[ "$rc" == 76 && "${NS_QQ_CLIENT:-}" == 1 ]]; then
    cleanup
    exec "$0"
  fi
  exit "$rc"
done
