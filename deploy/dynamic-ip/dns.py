"""Keeps a DNS record (A, "DNS only") at Cloudflare on this home's public address, which changes.

`python dns.py --check` runs the self-check.
"""

import ipaddress
import json
import os
import sys
import time
import urllib.parse
import urllib.request

CHECK_EVERY = 60
# The shortest Cloudflare allows: how long others may go on using an address that is gone.
TTL = 60


def public_ip(trace):
    """The address in Cloudflare's trace, or ValueError: a wrong one would take the server offline."""
    fields = dict(line.split("=", 1) for line in trace.splitlines() if "=" in line)
    ip = ipaddress.IPv4Address(fields.get("ip", ""))
    if not ip.is_global:
        raise ValueError("not a public address")
    return str(ip)


def fetch_trace():
    # By address, so that it's asked over IPv4.
    with urllib.request.urlopen("https://1.1.1.1/cdn-cgi/trace", timeout=15) as response:
        return response.read().decode()


def cloudflare(method, path, body=None):
    request = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/zones/{os.environ['CF_ZONE_ID']}/{path}",
        method=method,
        data=json.dumps(body).encode() if body else None,
        headers={
            "Authorization": f"Bearer {os.environ['CF_DNS_TOKEN']}",
            "Content-Type": "application/json",
            "User-Agent": "2gether-dns-updater",
        },
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)["result"]


def sync(name, ip, api):
    """Points the record `name` at `ip`; whether it had to change.  Never makes a record."""
    records = api("GET", f"dns_records?type=A&name={urllib.parse.quote(name)}")
    if len(records) != 1:
        raise ValueError(f"{name} has {len(records)} A records, not one")
    if records[0]["content"] == ip and records[0]["ttl"] == TTL:
        return False
    api("PATCH", f"dns_records/{records[0]['id']}", {"content": ip, "ttl": TTL})
    return True


def main():
    name, synced = os.environ["DNS_NAME"], None
    while True:
        try:
            ip = public_ip(fetch_trace())
            if ip != synced:
                changed = sync(name, ip, cloudflare)
                synced = ip
                print(f"{name}: {'updated' if changed else 'already right'}")
        except (OSError, ValueError, KeyError, TypeError) as error:
            print(f"{name} not checked, retrying in a minute: {error}")
        time.sleep(CHECK_EVERY)


def check():
    assert public_ip("fl=1\nip=1.1.1.1\nts=1") == "1.1.1.1"
    for bad in ("", "ip=", "ip=10.0.0.1", "ip=2003:e1::1", "<html>"):
        try:
            public_ip(bad)
        except ValueError:
            continue
        raise AssertionError(f"accepted {bad!r}")

    def fake(records, calls):
        def api(method, path, body=None):
            calls.append((method, path, body))
            return records

        return api

    record = {"id": "r1", "content": "1.1.1.1", "ttl": TTL}
    calls = []
    assert not sync("a.example", "1.1.1.1", fake([record], calls)) and len(calls) == 1
    assert sync("a.example", "8.8.8.8", fake([record], calls))
    assert calls[-1] == ("PATCH", "dns_records/r1", {"content": "8.8.8.8", "ttl": TTL})
    for records in ([], [record, record]):
        calls = []
        try:
            sync("a.example", "8.8.8.8", fake(records, calls))
        except ValueError:
            assert len(calls) == 1, "nothing written"
            continue
        raise AssertionError(f"accepted {len(records)} records")
    print("ok")


if __name__ == "__main__":
    check() if sys.argv[1:] == ["--check"] else main()
