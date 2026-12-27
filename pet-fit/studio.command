#!/bin/bash
# 猫狗数据平台：第一次运行会安装需要的程序，之后直接启动。在 Mac 上双击，或在终端运行。
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
stop() { echo; echo "没有启动：$1"; [[ -t 0 ]] && read -r -p "按回车关闭。" _; exit 1; }
[[ -d /opt/homebrew/bin ]] && export PATH="/opt/homebrew/bin:$PATH"

if [[ "$(uname -s)" == Darwin ]]; then
  [[ "$(uname -m)" == arm64 ]] || stop "需要 M 系列芯片的 Mac。"
  (( $(sw_vers -productVersion | cut -d. -f1) >= 15 )) || stop "需要 macOS 15 或更新的系统。"
fi

python=""
find_python() { for name in python3.13 python3.14 python3.12 python3; do if command -v "$name" >/dev/null && "$name" -c 'import sys; sys.exit(not (3, 12) <= sys.version_info[:2] <= (3, 14))'; then python="$name"; return; fi; done; }
find_python
node_ok() { command -v node >/dev/null && (( $(node -p 'process.versions.node.split(".")[0]') >= 22 )); }
missing=()
node_ok || missing+=(node)
{ command -v ffmpeg && command -v ffprobe; } >/dev/null || missing+=(ffmpeg)
[[ -n "$python" ]] || missing+=(python@3.13)
if (( ${#missing[@]} )); then
  command -v brew >/dev/null || stop "缺少 ${missing[*]}。请先安装 Homebrew（https://brew.sh），再运行一次。"
  read -r -p "需要用 Homebrew 安装：${missing[*]}。现在安装吗？[y/N] " answer
  [[ "$answer" == [yY]* ]] || stop "缺少 ${missing[*]}。"
  brew install "${missing[@]}"
  hash -r; find_python
  node_ok && [[ -n "$python" ]] || stop "安装后仍找不到需要的程序，请重新打开终端再试。"
fi

cache=.cache/pet-studio-setup; mkdir -p "$cache"
sum() { "$python" -c 'import hashlib,sys; h=hashlib.sha256(); [h.update(open(p,"rb").read()) for p in sys.argv[1:]]; print(h.hexdigest())' "$@"; }
# 内容没变就跳过。
once() { local name="$1" key="$2"; shift 2; if [[ "$(cat "$cache/$name" 2>/dev/null)" != "$key" ]]; then "$@" || return 1; echo "$key" > "$cache/$name"; fi; }

echo "正在检查需要的组件…"
once npm "$(sum package-lock.json)" npm ci --no-audit --no-fund || stop "网页组件没有装好，请检查网络后再试。"
[[ -x "$cache/venv/bin/python" ]] || { rm -f "$cache/pip"; "$python" -m venv "$cache/venv"; }
once pip "$(sum pet-fit/server/requirements.txt)" "$cache/venv/bin/python" -m pip install --quiet --disable-pip-version-check -r pet-fit/server/requirements.txt || stop "Python 组件没有装好，请检查网络后再试。"
sources=(); while IFS= read -r file; do sources+=("$file"); done < <(find pet-fit/core pet-fit/app pet-fit/studio pet-fit/prepare.mjs pet-fit/cli.vite.config.ts src/components/GaussianViewer -type f | LC_ALL=C sort)
once web "$(sum package-lock.json "${sources[@]}")" npm run build:pet-studio || stop "页面没有生成成功。"
model=.cache/pet-fit-public/vision/deeplab_v3.tflite; mkdir -p .cache/pet-fit-models
cmp -s "$model" .cache/pet-fit-models/deeplab_v3.tflite || cp "$model" .cache/pet-fit-models/
echo "第一次启动要下载约 190 MB 的识别模型。"; node pet-fit/studio/fetch-model.mjs || echo "缺的模型下次启动会再下载。这次照常可用，只是需要多选几次、多标几次点。"

# 3D 重建用的 COLMAP 和 Brush。装不上时，照片功能照常使用。
engines() {
  if [[ "$(uname -s)" == Darwin ]]; then node scripts/setup-colmap-runtime.mjs macos && node scripts/brush-runtime.mjs prepare macos; else npm run setup:engines; fi
}
once engines "$(sum engines/colmap-runtime.json engines/manifest.macos.json engines/manifest.linux.json)" engines || echo "3D 重建程序没有装好，视频暂时只能量侧面。下次启动会再试。"

port="${PETFIT_PORT:-8010}"
if [[ "$(uname -s)" == Darwin ]]; then (for _ in $(seq 60); do if curl -fs "http://localhost:$port/api/session" >/dev/null; then open "http://localhost:$port/"; exit; fi; sleep 0.5; done) & fi
echo "关闭这个窗口，平台就会停止。没处理完的资料下次启动会接着处理。"
exec env PYTHONPATH=pet-fit/server "$cache/venv/bin/python" -m petfit.studio --port "$port" "$@"
