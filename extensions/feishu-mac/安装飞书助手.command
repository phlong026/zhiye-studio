#!/bin/zsh -f
set -eu
cd -- "${0:A:h}"

# Finder 启动的终端不一定加载 nvm。优先选择本机已有且装有飞书 CLI 的 Node。
nvm="${NVM_DIR:-$HOME/.nvm}/versions/node"
path=("$nvm"/v24.*/bin(NOn) "$nvm"/v22.*/bin(NOn) "$nvm"/v*/bin(NOn)
      "$HOME/.local/bin" /opt/homebrew/bin /usr/local/bin "${path[@]}")
typeset -U path
fallback=''
for bin in "${path[@]}"; do
  [[ "$bin" == /* && -x "$bin/node" && -f "$bin/node" ]] || continue
  "$bin/node" -e 'const [major,minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 13) ? 0 : 1)' || continue
  if [[ -x "$bin/lark-cli" || -x "$bin/../lib/node_modules/@larksuite/cli/bin/lark-cli" ]]; then
    exec "$bin/node" ./install.mjs "$@"
  fi
  [[ -n "$fallback" ]] || fallback="$bin/node"
done
if [[ -n "$fallback" ]]; then
  exec "$fallback" ./install.mjs "$@"
fi
print -u2 '没有找到合适的 Node.js。请安装 Node.js 22.13 或更高版本，推荐 24。'
exit 1
