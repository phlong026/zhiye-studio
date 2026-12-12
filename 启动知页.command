#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
url="http://127.0.0.1:${STUDIO_PORT:-4367}"
ready() {
  /usr/bin/curl -fsS --noproxy '*' --max-time 2 "$url/api/health" 2>/dev/null | /usr/bin/grep -q '"app":"zhiyestudio"'
}
show_studio() {
  print "知页已就绪  $url"
  if [[ "${STUDIO_NO_OPEN:-0}" != 1 ]]; then
    /usr/bin/open "$url"
  fi
}
if ready; then
  show_studio
  exit 0
fi
for bin in "$HOME"/.nvm/versions/node/v24.*/bin(NOn); do
  export PATH="$bin:$PATH"
  break
done
if ! command -v node >/dev/null || ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 24 || major === 24 && minor >= 2 ? 0 : 1)'; then
  print '请安装 Node.js 24.2 或更高版本，再重新打开知页。'
  exit 1
fi
node --disable-warning=ExperimentalWarning creator/server.mjs &
server_pid=$!
trap 'kill -TERM "$server_pid" 2>/dev/null || true' EXIT
trap 'exit 0' INT HUP TERM
for attempt in {1..50}; do
  if ready; then
    print '请保留本窗口，按 Control+C 可停止服务。'
    show_studio
    wait "$server_pid"
    exit $?
  fi
  kill -0 "$server_pid" 2>/dev/null || break
  sleep 0.2
done
print "启动失败，请检查 $url 的端口是否已被其他程序占用。"
exit 1
