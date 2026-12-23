"""Loopback-free protocol tests. No keys, network or admin access needed."""

import asyncio
import hashlib
import os
import sys
import tempfile
import unittest
from pathlib import Path

import bond


class FileStriping(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.key = "a" * 32
        self.lanes = []
        for i in range(3):
            lane = bond.Lane(i + 1)
            lane.ssh = await asyncio.create_subprocess_exec(
                sys.executable,
                "-I",
                "-u",
                "-c",
                bond.REMOTE,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                env={**os.environ, "HOME": self.tmp.name},
            )
            lane.tunnel = lane.ssh
            self.assertEqual(await lane.ssh.stdout.readline(), b"READY\n")
            lane.alive = True
            self.lanes.append(lane)

    async def asyncTearDown(self):
        for lane in self.lanes:
            lane.close()
            await lane.ssh.communicate()
        self.tmp.cleanup()

    async def test_reassign_incomplete_blocks(self):
        data = os.urandom(4 * 1024**2 + 93)
        path = self.root / "source"
        path.write_bytes(data)
        with path.open("rb") as f:
            expected = await bond.upload(self.lanes, f, self.key)
        self.assertEqual(expected, hashlib.sha256(data).hexdigest())
        with tempfile.TemporaryFile() as f:
            await bond.download(self.lanes, f, self.key, True, expected)
            f.seek(0)
            self.assertEqual(f.read(), data)
        self.assertFalse(self.lanes[2].alive)
        await bond.control(self.lanes, "DROP " + self.key)
        self.assertEqual(list((self.root / "Umbra-Bond").iterdir()), [])

    async def test_all_connections_lost(self):
        await bond.control(self.lanes, "BEGIN " + self.key + " 64")
        for lane in self.lanes:
            lane.close()
        with self.assertRaises(RuntimeError), tempfile.TemporaryFile() as f:
            await bond.transfer(self.lanes, self.key, f, 64, True)
        self.assertFalse((self.root / "Umbra-Bond" / self.key).exists())


if __name__ == "__main__":
    unittest.main()
