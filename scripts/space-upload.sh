#!/usr/bin/env bash
# 把本地视频上传到 LibreTV 云端空间（Vercel Blob libretv-space）。
# 用法：scripts/space-upload.sh <文件> <标题>
# 奶龙下载压缩后用这个上传，Ma 在站内「我的空间」看，看完自动删；14 天自动过期兜底。
set -euo pipefail
FILE="${1:?用法: space-upload.sh <文件> <标题>}"
TITLE="${2:?用法: space-upload.sh <文件> <标题>}"
EXT="${FILE##*.}"
PATHNAME=$(python3 -c "import urllib.parse,sys; print('space/v1--'+urllib.parse.quote(sys.argv[1][:80],safe='')+'.'+sys.argv[2].lower())" "$TITLE" "$EXT")
cd "$(dirname "$0")/.."
npx vercel blob put "$FILE" --access public --add-random-suffix --ttl-days 14 \
  --content-type video/mp4 --pathname "$PATHNAME"
