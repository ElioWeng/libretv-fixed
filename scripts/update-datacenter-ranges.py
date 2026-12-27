#!/usr/bin/env python3
"""刷新机房 IP 段快照 src/lib/datacenter-ranges.ts。

抓取各云厂商官方公开 IP 段（AWS/GCP/Azure/Oracle/Cloudflare/
DigitalOcean/Linode/Vultr），合并 IPv4 段后 delta+base36 编码写入。
用法：python3 scripts/update-datacenter-ranges.py
"""
import datetime
import ipaddress
import json
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'src/lib/datacenter-ranges.ts'
UA = {'User-Agent': 'Mozilla/5.0'}


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def main() -> None:
    nets: list[ipaddress.IPv4Network] = []

    def add(s: str) -> None:
        try:
            n = ipaddress.ip_network(s.strip(), strict=False)
        except ValueError:
            return
        if n.version == 4:
            nets.append(n)  # type: ignore[arg-type]

    aws = json.loads(fetch('https://ip-ranges.amazonaws.com/ip-ranges.json'))
    for p in aws['prefixes']:
        add(p['ip_prefix'])

    gcp = json.loads(fetch('https://www.gstatic.com/ipranges/cloud.json'))
    for p in gcp['prefixes']:
        if 'ipv4Prefix' in p:
            add(p['ipv4Prefix'])

    # Azure 文件名带日期（每周一更新），从最近的周一往前试
    today = datetime.date.today()
    monday = today - datetime.timedelta(days=today.weekday())
    azure = None
    for weeks_back in range(4):
        d = (monday - datetime.timedelta(weeks=weeks_back)).strftime('%Y%m%d')
        url = (
            'https://download.microsoft.com/download/7/1/d/'
            f'71d86715-5596-4529-9b13-da13a5de5b63/ServiceTags_Public_{d}.json'
        )
        try:
            azure = json.loads(fetch(url))
            break
        except Exception:
            continue
    if azure:
        for v in azure['values']:
            if v['name'].startswith('AzureCloud'):
                for s in v['properties']['addressPrefixes']:
                    add(s)

    oci = json.loads(fetch('https://docs.oracle.com/en-us/iaas/tools/public_ip_ranges.json'))
    for r in oci.get('regions', []):
        for c in r.get('cidrs', []):
            add(c['cidr'])

    for line in fetch('https://www.cloudflare.com/ips-v4').decode().splitlines():
        add(line)

    for url in (
        'https://www.digitalocean.com/geo/google.csv',
        'https://geoip.linode.com/',
        'https://geofeed.constant.com/',
    ):
        for line in fetch(url).decode(errors='ignore').splitlines():
            if line.startswith('#') or not line.strip():
                continue
            add(line.split(',')[0])

    merged = list(ipaddress.collapse_addresses(nets))

    def b36(n: int) -> str:
        s = ''
        while n:
            s = '0123456789abcdefghijklmnopqrstuvwxyz'[n % 36] + s
            n //= 36
        return s or '0'

    parts, prev = [], 0
    for n in merged:
        start, end = int(n.network_address), int(n.broadcast_address)
        parts.append(f'{b36(start - prev)}:{b36(end - start)}')
        prev = end
    enc = ','.join(parts)
    lines = [enc[i:i + 100] for i in range(0, len(enc), 100)]
    body = '\n'.join(f"  '{l}' +" for l in lines)[:-2]
    today_str = today.isoformat()
    OUT.write_text(
        f"""/**
 * 机房 IP 段快照（{today_str} 抓取，IPv4，合并后 {len(merged)} 段）。
 *
 * 来源（各云厂商官方公开 IP 段）：
 * - AWS ip-ranges.json
 * - Google Cloud cloud.json
 * - Azure ServiceTags_Public（仅 AzureCloud 标签）
 * - Oracle Cloud public_ip_ranges.json
 * - Cloudflare ips-v4
 * - DigitalOcean / Linode(Akamai) / Vultr geofeed
 *
 * 编码：每段 `deltaStart:length` 的 base36，delta 为与上一段结束地址的差。
 * 刷新方法：跑 scripts/update-datacenter-ranges.py 重新生成本文件。
 * 注意：这是快照，云厂商新增段未收录时会漏；IPv6 未收录。
 */
export const DATACENTER_RANGES_ENCODED =
{body};
"""
    )
    print(f'raw={len(nets)} merged={len(merged)} encoded={len(enc)} -> {OUT}')


if __name__ == '__main__':
    main()
