#!/usr/bin/env python3
"""Disposable real hidden-prompt acceptance. No .env/provider/session IO."""
import json
import os
from pathlib import Path
import pty
import select
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
COMMAND = ["node", "--import", "tsx", str(ROOT / "scripts/hash-password.mjs")]
NPM_COMMAND = ["npm", "run", "--silent", "auth:hash"]


def prompt_hash(password: bytes, confirmation: bytes,
                command: list[str] | None = None) -> tuple[int, bytes, bytes]:
    master, slave = pty.openpty()
    home = tempfile.TemporaryDirectory(prefix="chatwca-docs-helper-home-")
    user_config, global_config = Path(home.name) / "user.npmrc", Path(home.name) / "global.npmrc"
    user_config.touch(mode=0o600)
    global_config.touch(mode=0o600)
    environment = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": home.name,
                   "LANG": "C.UTF-8", "NPM_CONFIG_USERCONFIG": str(user_config),
                   "NPM_CONFIG_GLOBALCONFIG": str(global_config), "NPM_CONFIG_CACHE": home.name + "/npm-cache"}
    process = subprocess.Popen(command or COMMAND, cwd=ROOT, stdin=slave, stderr=slave,
                               stdout=subprocess.PIPE, close_fds=True, env=environment)
    os.close(slave)
    transcript = bytearray()
    deadline = time.monotonic() + 20

    def until(marker: bytes) -> None:
        while marker not in transcript:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not select.select([master], [], [], remaining)[0]:
                raise AssertionError("hidden helper prompt timed out")
            transcript.extend(os.read(master, 4096))

    try:
        until(b"Password: ")
        os.write(master, password + b"\r")
        until(b"Confirm password: ")
        os.write(master, confirmation + b"\r")
        stdout, _ = process.communicate(timeout=20)
        while select.select([master], [], [], 0)[0]:
            try:
                data = os.read(master, 4096)
            except OSError:
                break  # PTY EIO after child exit on Linux.
            if not data:
                break
            transcript.extend(data)
        return process.returncode, stdout, bytes(transcript)
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        if process.stdout is not None:
            process.stdout.close()
        os.close(master)
        home.cleanup()


class HiddenHelperAcceptance(unittest.TestCase):
    def test_hidden_hash_restrictive_account_file_and_real_loader(self) -> None:
        password = b"Synthetic-operator-only-719!"
        code, stdout, transcript = prompt_hash(password, password)
        self.assertEqual(code, 0)
        self.assertNotIn(password, transcript)
        self.assertNotIn(password, stdout)
        phc = stdout.decode().strip()
        self.assertTrue(phc.startswith("$argon2id$v=19$m=65536,t=3,p=1$"))
        self.assertEqual(len(stdout.splitlines()), 1)
        with tempfile.TemporaryDirectory(prefix="chatwca-docs-helper-") as directory:
            private = Path(directory)
            private.chmod(0o700)
            account = private / "users.json"
            fd = os.open(account, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(fd, "w") as output:
                json.dump({"version": 1, "users": [{"id": "synthetic-operator",
                    "username": "Synthetic.Admin", "role": "admin", "passwordHash": phc}]}, output)
            self.assertEqual(account.stat().st_mode & 0o777, 0o600)
            self.assertEqual(private.stat().st_mode & 0o777, 0o700)
            # Exercise the actual bounded loader. Print only safe identity fields.
            loader_code = ("import {loadAccountsFile} from './src/server/auth/accounts.ts';"
                           "const {directory}=await loadAccountsFile(process.argv[1]);"
                           "console.log(JSON.stringify(directory.list()));")
            result = subprocess.run(["node", "--import", "tsx", "--input-type=module", "-e", loader_code,
                                     str(account)], cwd=ROOT, capture_output=True, check=True)
            self.assertEqual(json.loads(result.stdout), [{"id": "synthetic-operator",
                "username": "Synthetic.Admin", "role": "admin"}])
            self.assertNotIn(phc.encode(), result.stdout + result.stderr)

    def test_documented_npm_command_is_hidden_and_stdout_is_only_hash(self) -> None:
        password = b"Synthetic-npm-only-719!"
        code, stdout, transcript = prompt_hash(password, password, NPM_COMMAND)
        self.assertEqual(code, 0)
        self.assertNotIn(password, transcript + stdout)
        self.assertTrue(stdout.startswith(b"$argon2id$v=19$m=65536,t=3,p=1$"))
        self.assertEqual(len(stdout.splitlines()), 1)

    def test_noninteractive_and_password_arguments_rejected(self) -> None:
        for extra in [[], ["Synthetic-argv-not-a-real-secret"]]:
            with self.subTest(arguments=bool(extra)):
                result = subprocess.run(COMMAND + extra, cwd=ROOT, input=b"Synthetic-piped\n",
                                        capture_output=True, timeout=20)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b"")
                self.assertIn(b"interactive terminal", result.stderr)
                self.assertNotIn(b"Synthetic", result.stderr)

    def test_mismatch_rejected_without_password_echo(self) -> None:
        first, second = b"Synthetic-first-719!", b"Synthetic-second-719!"
        code, stdout, transcript = prompt_hash(first, second)
        self.assertEqual(code, 1)
        self.assertEqual(stdout, b"")
        self.assertIn(b"Passwords do not match", transcript)
        self.assertNotIn(first, transcript)
        self.assertNotIn(second, transcript)


if __name__ == "__main__":
    unittest.main(verbosity=2)
