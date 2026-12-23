#!/usr/bin/env python3
"""Umbra experimental file transfers. No daemon, new public ports or changes to the VPN."""

import argparse
import asyncio as aio
import hashlib
import ipaddress
import json
import os
import re
import secrets
import shlex
import socket
import subprocess
import sys
import time
import uuid
from asyncio import TimeoutError as LaneTimeout
from collections import deque
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

HOST = USER = ""
CORE = Path("/Applications/Umbra.app/Contents/MacOS/xray")
SSH = [
    "/usr/bin/ssh",
    "-T",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "CheckHostIP=no",
    "-o",
    "ForwardAgent=no",
    "-o",
    "ClearAllForwardings=yes",
    "-o",
    "ControlPath=none",
    "-o",
    "ControlMaster=no",
    "-o",
    "ConnectTimeout=25",
    "-o",
    "ServerAliveInterval=10",
    "-o",
    "ServerAliveCountMax=2",
]
BLOCK = 262144
LIMIT = 512 * 1024**2
# Each SSH session runs one unprivileged helper. The only shared state is a random file.
REMOTE = r"""
import hashlib
import ipaddress, os, sys, re, stat
from pathlib import Path

os.umask(0o077)
root = Path.home() / "Umbra-Bond"
root.mkdir(mode=0o700, exist_ok=True)
if root.is_symlink() or root.stat().st_uid != os.getuid() or root.stat().st_mode & 0o077:
    sys.exit(1)
os.chdir(root)
src = sys.stdin.buffer
dst = sys.stdout.buffer


def reply(s):
    dst.write((s + "\n").encode())
    dst.flush()


def require(b):
    if not b:
        raise ValueError("Invalid transfer")


def digest(name):
    h = hashlib.sha256()
    with open(name, "rb") as f:
        for b in iter(lambda: f.read(1048576), b""):
            h.update(b)
    return h.hexdigest()


reply("READY")
while True:
    line = src.readline(160)
    if not line:
        break
    cmd, key, *args = line.decode().split()
    require(re.fullmatch("[0-9a-f]{32}", key))
    part = key + ".part"
    if cmd == "BEGIN":
        n = int(args[0])
        require(0 < n <= 536870912 and not os.path.lexists(key))
        with open(part, "xb") as f:
            f.truncate(n)
    elif cmd in ("PUT", "GET"):
        off, n = map(int, args)
        require(0 <= off and 0 < n <= 262144)
        put = cmd == "PUT"
        fd = os.open(part if put else key, os.O_NOFOLLOW | (os.O_WRONLY if put else os.O_RDONLY))
        try:
            st = os.fstat(fd)
            require(stat.S_ISREG(st.st_mode) and off + n <= st.st_size)
            if put:
                data = src.read(n)
                require(len(data) == n and os.pwrite(fd, data, off) == n)
            else:
                data = os.pread(fd, n, off)
                require(len(data) == n)
                dst.write(data)
        finally:
            os.close(fd)
    elif cmd == "COMMIT":
        if not os.path.exists(key):
            require(digest(part) == args[0])
            os.link(part, key)
            os.unlink(part)
        else:
            require(digest(key) == args[0])
    elif cmd == "INFO":
        require(stat.S_ISREG(os.lstat(key).st_mode))
        reply(str(os.stat(key).st_size) + " " + digest(key))
        continue
    elif cmd == "DROP":
        for name in (part, key):
            try:
                os.unlink(name)
            except FileNotFoundError:
                pass
    else:
        break
    reply("OK")
"""


def profile(link):
    u = urlsplit(link.strip())
    q = {k: v[0] for k, v in parse_qs(u.query).items() if len(v) == 1}
    if (u.scheme, u.hostname, u.port, q.get("type"), q.get("security"), q.get("mode", "auto")) != (
        "vless",
        HOST,
        443,
        "xhttp",
        "reality",
        "auto",
    ):
        raise ValueError()
    x = {"mode": "auto", "path": q["path"], "xmux": {"maxConnections": 1}}
    if q.get("host"):
        x["host"] = q["host"]
    r = {"serverName": q["sni"], "password": q["pbk"], "shortId": q["sid"], "fingerprint": "chrome"}
    return {
        "protocol": "vless",
        "settings": {
            "address": HOST,
            "port": 443,
            "id": str(uuid.UUID(u.username)),
            "encryption": "none",
        },
        "streamSettings": {
            "network": "xhttp",
            "security": "reality",
            "xhttpSettings": x,
            "realitySettings": r,
        },
    }


class Lane:
    def __init__(self, number):
        self.number = number
        self.tunnel = self.ssh = None
        self.alive = False

    async def start(self, ob):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        conf = {
            "log": {"loglevel": "none"},
            "inbounds": [
                {
                    "listen": "127.0.0.1",
                    "port": port,
                    "protocol": "tunnel",
                    "settings": {"network": "tcp", "address": HOST, "port": 22},
                }
            ],
            "outbounds": [ob],
        }
        self.tunnel = await aio.create_subprocess_exec(
            str(CORE),
            "run",
            "-c",
            "stdin:",
            stdin=aio.subprocess.PIPE,
            stderr=aio.subprocess.DEVNULL,
            stdout=aio.subprocess.DEVNULL,
        )
        self.tunnel.stdin.write(json.dumps(conf).encode())
        await self.tunnel.stdin.drain()
        self.tunnel.stdin.close()
        await aio.sleep(0.8)
        if self.tunnel.returncode is not None:
            raise RuntimeError("Umbra engine failed to start")
        print("SSH login for tunnel", self.number, flush=True)
        self.ssh = await aio.create_subprocess_exec(
            *SSH,
            "-o",
            "HostKeyAlias=" + HOST,
            "-p",
            str(port),
            USER + "@127.0.0.1",
            "python3 -I -u -c " + shlex.quote(REMOTE),
            stdin=aio.subprocess.PIPE,
            stdout=aio.subprocess.PIPE,
        )
        if await aio.wait_for(self.ssh.stdout.readline(), 120) != b"READY\n":
            raise RuntimeError(
                "SSH helper unavailable. Check the login, host key and access to SSH from the server."
            )
        self.alive = True

    async def request(self, cmd):
        p = self.ssh
        p.stdin.write((cmd + "\n").encode())
        await p.stdin.drain()
        line = await p.stdout.readline()
        if cmd.startswith("INFO ") and re.fullmatch(rb"\d+ [a-f0-9]{64}\n", line):
            return line.split()
        if line != b"OK\n":
            raise ConnectionError("Missing acknowledgement")

    def close(self):
        self.alive = False
        for p in {self.ssh, self.tunnel}:
            if p and p.returncode is None:
                try:
                    p.kill()
                except ProcessLookupError:
                    pass


async def control(pool, cmd):
    for lane in pool:
        if lane.alive:
            try:
                return await aio.wait_for(lane.request(cmd), 45)
            except (OSError, EOFError, LaneTimeout):
                lane.close()
    raise RuntimeError("No surviving tunnel for " + cmd.split()[0])


async def transfer(pool, key, f, n, put, cut=False):
    # A bounded window per lane allows more than one block per round trip.
    todo = deque(range(0, n, BLOCK))
    started = time.monotonic()
    counts = [0] * len(pool)
    while todo:

        async def worker(i, lane):
            while todo:
                offsets = [todo.popleft() for _ in range(min(4, len(todo)))]

                # Order each lane's writes and reads, but keep other lanes independent.
                async def window(batch):
                    p = lane.ssh
                    for off in batch:
                        size = min(n - off, BLOCK)
                        op = "PUT" if put else "GET"
                        p.stdin.write(f"{op} {key} {off} {size}\n".encode())
                        if put:
                            data = os.pread(f.fileno(), size, off)
                            if len(data) != size:
                                raise RuntimeError("Local file changed")
                            p.stdin.write(data)
                    await p.stdin.drain()
                    if cut and i == 2 and not counts[i]:
                        # Read part of the first block before interrupting a live transfer.
                        await p.stdout.readexactly(16384)
                        lane.tunnel.kill()
                        raise ConnectionError("Intentional drop")
                    while batch:
                        off = batch[0]
                        size = min(n - off, BLOCK)
                        if not put:
                            data = await p.stdout.readexactly(size)
                            if os.pwrite(f.fileno(), data, off) != size:
                                raise RuntimeError("Short local write")
                        if await p.stdout.readline() != b"OK\n":
                            raise ConnectionError("Lost lane")
                        counts[i] += 1
                        batch.pop(0)

                try:
                    await aio.wait_for(window(offsets), 20)
                except (OSError, EOFError, LaneTimeout):
                    lane.close()
                    todo.extendleft(reversed(offsets))
                    print("Tunnel", i + 1, "lost. Reassigning", len(offsets), "blocks.", flush=True)
                    return

        active = [worker(i, lane) for i, lane in enumerate(pool) if lane.alive]
        if not active:
            raise RuntimeError("All tunnels lost. No incomplete file will be published.")
        await aio.gather(*active)
    print(
        "Upload" if put else "Download",
        round(n * 8 / 1e6 / (time.monotonic() - started), 2),
        "Mbps, blocks by tunnel",
        counts,
        flush=True,
    )
    return counts


def digest(f):
    f.seek(0)
    h = hashlib.sha256()
    for b in iter(lambda: f.read(1048576), b""):
        h.update(b)
    return h.hexdigest()


async def upload(pool, f, key):
    n = os.fstat(f.fileno()).st_size
    if not 0 < n <= LIMIT:
        raise RuntimeError("Choose a nonempty file up to 512 MiB.")
    h = digest(f)
    await control(pool, f"BEGIN {key} {n}")
    await transfer(pool, key, f, n, True)
    await control(pool, f"COMMIT {key} {h}")
    return h


async def download(pool, f, key, cut=False, expected=None):
    size, h = await control(pool, "INFO " + key)
    n = int(size)
    if not 0 < n <= LIMIT:
        raise RuntimeError("Unexpected size.")
    await transfer(pool, key, f, n, False, cut)
    if digest(f) != h.decode() or (expected and expected != h.decode()):
        raise RuntimeError("Integrity check failed")
    print("SHA-256 verified.", flush=True)
    if cut and pool[2].alive:
        raise RuntimeError("Forced interruption failed.")


async def run(ob, args):
    import tempfile

    lanes = [Lane(i + 1) for i in range(3)]
    try:
        for lane in lanes:
            await lane.start(ob)
        if args.send:
            key = secrets.token_hex(16)
            print("Transfer ID", key)
            with await aio.to_thread(open, args.send, "rb") as f:
                await upload(lanes, f, key)
            print("Verified on the server in ~/Umbra-Bond/" + key)
        elif args.receive:
            key = args.receive
            path = Path.home() / "Downloads" / ("Umbra-" + key)
            with tempfile.NamedTemporaryFile(dir=path.parent) as f:
                await download(lanes, f, key)
                os.link(f.name, path)
            print("Saved", path)
        else:
            with tempfile.TemporaryFile() as source:
                source.write(os.urandom(8 * 1024**2))
                source.flush()
                for k in (1, 3):
                    key = secrets.token_hex(16)
                    print(k, "tunnel test")
                    try:
                        h = await upload(lanes[:k], source, key)
                        with tempfile.TemporaryFile() as f:
                            await download(lanes[:k], f, key, expected=h)
                        if k == 3:
                            print("Forced interruption test")
                            with tempfile.TemporaryFile() as f:
                                await download(lanes, f, key, True, h)
                    finally:
                        try:
                            await control(lanes, "DROP " + key)
                        except RuntimeError:
                            print("Check ~/Umbra-Bond on the server for leftover test ID", key)
    finally:
        for lane in lanes:
            lane.close()
        await aio.gather(*(p.communicate() for lane in lanes for p in (lane.tunnel, lane.ssh) if p))


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "host", type=ipaddress.IPv4Address, help="Server IPv4 address already in known_hosts"
    )
    parser.add_argument("--user", default="ubuntu", help="Unprivileged SSH account")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--send", metavar="FILE")
    group.add_argument("--receive", metavar="ID")
    args = parser.parse_args()
    if not re.fullmatch("[a-z_][a-z0-9_-]*", args.user) or args.user == "root":
        parser.error("Use a non-root SSH account.")
    HOST, USER = str(args.host), args.user
    if args.receive is not None and not re.fullmatch("[a-f0-9]{32}", args.receive):
        sys.exit("Invalid transfer ID")
    if not CORE.is_file():
        sys.exit("Install Umbra in /Applications first.")
    route = subprocess.check_output(["/sbin/route", "-n", "get", HOST], text=True)
    if not re.search(r"interface:\s*(?:en|bridge)\d+\s", route):
        sys.exit(
            "This route could nest the test inside another tunnel. Select the matching VPN profile and check the route first."
        )
    print(
        "Use the matching Stealth+. Three SSH logins. Default test transfers about 40 MiB plus overhead."
    )
    input(
        "Copy the matching Stealth+ VLESS link privately, then press Return to read the clipboard once. "
    )
    try:
        ob = profile(subprocess.check_output(["/usr/bin/pbpaste"], text=True))
    except (OSError, subprocess.CalledProcessError, ValueError, KeyError, AttributeError):
        sys.exit("Expected the matching Stealth+ VLESS link. No settings changed.")
    print("Link read. You can clear the clipboard now.")
    try:
        aio.run(run(ob, args))
    except KeyboardInterrupt:
        sys.exit("Cancelled")
    except (OSError, RuntimeError, LaneTimeout) as e:
        sys.exit("Stopped. " + str(e))
