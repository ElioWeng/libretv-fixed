#!/usr/bin/env bash
# 把本地视频上传到 LibreTV 云端空间（Vercel Blob libretv-space）。
# 用法：scripts/space-upload.sh <文件> <标题>
# 奶龙下载压缩后用这个上传，Ma 在站内「我的空间」看，看完自动删；14 天自动过期兜底。
# token 临时从 Vercel 拉取到 600 临时文件、用完即删，绝不打印。
set -euo pipefail
FILE="${1:?用法: space-upload.sh <文件> <标题>}"
TITLE="${2:?用法: space-upload.sh <文件> <标题>}"
cd "$(dirname "$0")/.."
TMP=$(mktemp); chmod 600 "$TMP"
trap 'rm -f "$TMP"' EXIT
npx vercel env pull "$TMP" --environment production --yes >/dev/null 2>&1
BLOB_READ_WRITE_TOKEN=$(grep '^BLOB_READ_WRITE_TOKEN=' "$TMP" | head -1 | cut -d= -f2- | tr -d '"')
export BLOB_READ_WRITE_TOKEN
unset VERCEL_OIDC_TOKEN BLOB_STORE_ID || true
FILE="$FILE" TITLE="$TITLE" node --input-type=module -e "
import { put } from '@vercel/blob';
import { createReadStream } from 'node:fs';
const ext = (process.env.FILE.split('.').pop() || 'mp4').toLowerCase();
const pathname = 'space/v1--' + encodeURIComponent(process.env.TITLE.trim().slice(0, 80)) + '.' + ext;
const blob = await put(pathname, createReadStream(process.env.FILE), {
  access: 'public', addRandomSuffix: true, ttlDays: 14,
  contentType: 'video/mp4', multipart: true,
});
console.log('uploaded:', blob.pathname);
"
