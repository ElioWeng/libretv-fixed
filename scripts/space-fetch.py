#!/usr/bin/env python3
"""LibreTV 云端空间代下载：搜源 -> 取指定集 m3u8 -> ffmpeg 压缩 480P -> 上传空间。

用法:
  space-fetch.py <片名> [集数] [--resolve-only] [--sample-seconds N] [--no-upload] [--quality 480|720]
例:
  space-fetch.py 狂飙 3              # 下载第3集压缩后上传到云端空间
  space-fetch.py 狂飙 3 --resolve-only
Ma 叫下载时用这个；默认 480P 省流，看完站内自动删、14 天过期兜底。
"""
import argparse, concurrent.futures, json, os, re, subprocess, sys, time
import urllib.parse, urllib.request

SOURCES_FILE = os.path.expanduser("~/workspace/your_files/libretv-sources.json")
UPLOAD = os.path.join(os.path.dirname(os.path.abspath(__file__)), "space-upload.sh")
UA = {"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15"}

def get_json(url, timeout=12):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "ignore"))

def search_source(src, title):
    try:
        q = urllib.parse.urlencode({"ac": "list", "wd": title})
        data = get_json(f"{src['url']}?{q}")
        hits = [v for v in data.get("list", []) if title in (v.get("vod_name") or "")]
        # 精确同名优先，其次名字最短（少带后缀的）
        hits.sort(key=lambda v: (v["vod_name"] != title, len(v["vod_name"])))
        return src, hits[:3]
    except Exception:
        return src, []

def episodes(src, vod_id):
    q = urllib.parse.urlencode({"ac": "detail", "ids": vod_id})
    data = get_json(f"{src['url']}?{q}", timeout=15)
    item = (data.get("list") or [{}])[0]
    groups = (item.get("vod_play_url") or "").split("$$$")
    best = []
    for g in groups:
        eps = []
        for part in g.split("#"):
            if "$" in part:
                name, url = part.split("$", 1)
                if url.strip().endswith(".m3u8"):
                    eps.append((name.strip(), url.strip()))
        if len(eps) > len(best):
            best = eps
    return item.get("vod_name", ""), best

def resolve(title, ep_no):
    sources = json.load(open(SOURCES_FILE))["sources"]
    # 百度源拦机房 IP，跳过
    sources = [s for s in sources if "百度" not in s["name"]]
    candidates = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        for src, hits in ex.map(lambda s: search_source(s, title), sources):
            for h in hits:
                candidates.append((h["vod_name"] != title, src, h))
    candidates.sort(key=lambda c: c[0])
    errors = []
    for _, src, hit in candidates[:8]:
        try:
            name, eps = episodes(src, hit["vod_id"])
            if len(eps) >= ep_no:
                return {"source": src["name"], "vod_name": name or hit["vod_name"],
                        "total_eps": len(eps), "ep_name": eps[ep_no-1][0],
                        "m3u8": eps[ep_no-1][1]}
            errors.append(f"{src['name']}: 只有{len(eps)}集")
        except Exception as e:
            errors.append(f"{src['name']}: {type(e).__name__}")
    raise SystemExit(f"没找到《{title}》第{ep_no}集。试过的源: {'; '.join(errors) or '无搜索结果'}")

def fetch_bytes(url, timeout=30):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()

def download_hls(m3u8_url, dest_ts, max_seconds=0):
    """ffmpeg 直连源站会被本机 egress 代理挡（httpproxy stream ends prematurely），
    所以分片用 urllib 并发下载拼成本地 TS，再交给 ffmpeg 压缩。"""
    text = fetch_bytes(m3u8_url).decode("utf-8", "ignore")
    if "#EXT-X-STREAM-INF" in text:  # master playlist，选带宽最高的变体
        variants, bw = [], 0
        for line in text.splitlines():
            if line.startswith("#EXT-X-STREAM-INF"):
                m = re.search(r"BANDWIDTH=(\d+)", line)
                bw = int(m.group(1)) if m else 0
            elif line.strip() and not line.startswith("#"):
                variants.append((bw, urllib.parse.urljoin(m3u8_url, line.strip())))
        variants.sort()
        return download_hls(variants[-1][1], dest_ts, max_seconds)
    segs, dur, key_uri, iv, seq = [], 0.0, None, None, 0
    pending_dur = 0.0
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("#EXT-X-MEDIA-SEQUENCE:"):
            seq = int(line.split(":")[1])
        elif line.startswith("#EXT-X-KEY:"):
            m = re.search(r'URI="([^"]+)"', line)
            key_uri = urllib.parse.urljoin(m3u8_url, m.group(1)) if m else None
            m = re.search(r"IV=0x([0-9a-fA-F]+)", line)
            iv = m.group(1) if m else None
        elif line.startswith("#EXTINF:"):
            pending_dur = float(line[8:].split(",")[0])
        elif line and not line.startswith("#"):
            segs.append((urllib.parse.urljoin(m3u8_url, line), pending_dur, key_uri, iv, seq + len(segs)))
            dur += pending_dur
            if max_seconds and dur >= max_seconds:
                break
    key = fetch_bytes(segs[0][2]) if segs and segs[0][2] else None
    def grab(seg):
        url, _, k_uri, seg_iv, seg_seq = seg
        for attempt in range(3):
            try:
                data = fetch_bytes(url)
                break
            except Exception:
                if attempt == 2:
                    raise
                time.sleep(1 + attempt)
        if k_uri and key:
            iv_hex = (seg_iv or f"{seg_seq:032x}").rjust(32, "0")[-32:]
            p = subprocess.run(["openssl", "enc", "-d", "-aes-128-cbc",
                                "-K", key.hex(), "-iv", iv_hex],
                               input=data, capture_output=True)
            if p.returncode == 0:
                data = p.stdout
        return data
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        parts = list(ex.map(grab, segs))  # map 保序
    with open(dest_ts, "wb") as f:
        for p in parts:
            f.write(p)
    return len(segs), dur

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("title"); ap.add_argument("episode", nargs="?", type=int, default=1)
    ap.add_argument("--resolve-only", action="store_true")
    ap.add_argument("--sample-seconds", type=int, default=0)
    ap.add_argument("--no-upload", action="store_true")
    ap.add_argument("--quality", type=int, default=480, choices=[480, 720])
    a = ap.parse_args()

    t0 = time.time()
    info = resolve(a.title, a.episode)
    print(f"找到: {info['vod_name']} 第{a.episode}集（{info['ep_name']}）"
          f" 源={info['source']} 共{info['total_eps']}集 耗时{time.time()-t0:.1f}s")
    if a.resolve_only:
        return

    out = f"/tmp/space-fetch-{int(time.time())}.mp4"
    ts = out + ".ts"
    t1 = time.time()
    nseg, dur = download_hls(info["m3u8"], ts, a.sample_seconds)
    print(f"分片下载完成: {nseg}片 约{dur/60:.0f}分钟 {os.path.getsize(ts)/1048576:.0f}MB 耗时{time.time()-t1:.0f}s")
    cmd = ["ffmpeg", "-y", "-i", ts,
           "-vf", f"scale=-2:{a.quality}", "-c:v", "libx264", "-preset", "veryfast",
           "-crf", "30" if a.quality == 480 else "26",
           "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", out]
    t1 = time.time()
    r = subprocess.run(cmd, capture_output=True, text=True)
    os.remove(ts)
    if r.returncode != 0 or not os.path.exists(out):
        raise SystemExit("压缩失败:\n" + r.stderr[-1500:])
    size_mb = os.path.getsize(out) / 1048576
    print(f"压缩完成: {size_mb:.1f}MB 耗时{time.time()-t1:.0f}s -> {out}")
    if a.no_upload or a.sample_seconds:
        return
    title = f"{info['vod_name']} 第{a.episode}集"
    subprocess.run([UPLOAD, out, title], check=True)
    os.remove(out)
    print(f"已上传云端空间: {title}（{size_mb:.0f}MB），站内「我的空间」可播，看完自动删")

if __name__ == "__main__":
    main()
