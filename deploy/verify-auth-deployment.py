#!/usr/bin/env python3
"""Real disposable entrypoint/nginx acceptance; no inference or production state.

Requires installed npm dependencies, built native/worker artifacts, nginx, openssl,
Python 3 and Linux sandbox support (unless explicitly running --admin-only).
Not a fixture server: launches src/server/index.ts from an empty temporary cwd.
"""
import argparse
import base64
import hashlib
import http.client
import json
import os
from pathlib import Path
import selectors
import shutil
import signal
import socket
import sqlite3
import ssl
import struct
import subprocess
import tempfile
import time
import uuid

from runpy import run_path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parents[1]
prompt_hash: Callable[[bytes, bytes], tuple[int, bytes, bytes]] = run_path(
    str(ROOT / 'deploy/verify-auth-helper.py'))['prompt_hash']


def check(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def free_port() -> int:
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port: object = listener.getsockname()[1]
        assert isinstance(port, int)
        return port


def stop(process: subprocess.Popen[bytes] | None) -> None:
    if process is None:
        return
    try:
        if process.poll() is None:
            process.send_signal(signal.SIGTERM)
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
                raise AssertionError('process required force-kill; graceful teardown failed')
    finally:
        for stream in [process.stdin, process.stdout, process.stderr]:
            if stream is not None:
                stream.close()


class WebSocket:
    """Small synchronous RFC6455 text client, enough for real operator commands."""
    def __init__(self, port: int, context: ssl.SSLContext, origin: str,
                 cookie: str | None = None, path: str = '/ws') -> None:
        connection = http.client.HTTPSConnection('localhost', port, context=context, timeout=15)
        key = base64.b64encode(os.urandom(16)).decode()
        headers = {'Origin': origin, 'Connection': 'Upgrade', 'Upgrade': 'websocket',
                   'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key}
        if cookie:
            headers['Cookie'] = cookie
        connection.request('GET', path, headers=headers)
        response = connection.getresponse()
        if response.status != 101:
            response.read()
            connection.close()
            raise PermissionError('WebSocket upgrade denied: ' + str(response.status))
        expected = base64.b64encode(hashlib.sha1((key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
        check(response.getheader('Sec-WebSocket-Accept') == expected, 'WS accept mismatch')
        assert response.fp is not None and connection.sock is not None
        self.connection = connection
        self.stream = response.fp
        self.socket = connection.sock

    def close(self) -> None:
        self.connection.close()

    def send(self, payload: bytes, opcode: int = 1) -> None:
        mask = os.urandom(4)
        size = len(payload)
        prefix = bytes([0x80 | opcode])
        if size < 126:
            prefix += bytes([0x80 | size])
        elif size <= 65535:
            prefix += bytes([0x80 | 126]) + struct.pack('!H', size)
        else:
            prefix += bytes([0x80 | 127]) + struct.pack('!Q', size)
        self.socket.sendall(prefix + mask + bytes(value ^ mask[i % 4] for i, value in enumerate(payload)))

    def receive(self) -> dict[str, Any]:
        def exact(count: int) -> bytes:
            output = self.stream.read(count)
            if output is None or len(output) != count:
                raise AssertionError('WS unexpectedly closed')
            return output
        while True:
            first, second = exact(2)
            check(bool(first & 0x80), 'unsupported fragmented server frame')
            size = second & 127
            if size == 126:
                size = struct.unpack('!H', exact(2))[0]
            elif size == 127:
                size = struct.unpack('!Q', exact(8))[0]
            check(size <= 16 * 1024 * 1024 and not second & 128, 'invalid server frame')
            payload = exact(size)
            opcode = first & 15
            if opcode == 9:
                self.send(payload, 10)
                continue
            check(opcode == 1, 'expected server JSON text frame')
            value: object = json.loads(payload)
            if not isinstance(value, dict):
                raise AssertionError('server WS response must be a JSON object')
            return value

    def command(self, kind: str, **fields: object) -> dict[str, Any]:
        request_id = uuid.uuid4().hex
        self.send(json.dumps({'type': kind, 'requestId': request_id, **fields}).encode())
        for _ in range(100):
            message = self.receive()
            if message.get('requestId') == request_id:
                return message
        raise AssertionError('no correlated WS response')


class Walkthrough:
    def __init__(self, root: Path, admin_only: bool) -> None:
        self.root = root
        self.admin_only = admin_only
        self.backend_port = free_port()
        self.proxy_port = free_port()
        self.origin = f'https://localhost:{self.proxy_port}'
        self.backend: subprocess.Popen[bytes] | None = None
        self.nginx: subprocess.Popen[bytes] | None = None
        self.sockets: list[WebSocket] = []
        for name in ['auth', 'data', 'pi-agent', 'home', 'config', 'workspaces/alpha', 'tls', 'nginx']:
            (root / name).mkdir(parents=True, mode=0o700)
        password = b'Synthetic-disposable-docs-719!'
        self.password = password.decode()
        records = []
        for user, role in [('operator', 'admin'), ('alice', 'user'), ('bob', 'user')]:
            code, output, transcript = prompt_hash(password, password)
            check(code == 0 and password not in transcript, 'hidden helper failed')
            records.append({'id': user, 'username': user, 'role': role,
                            'passwordHash': output.decode().strip()})
        self.accounts = root / 'auth/users.json'
        self.accounts.write_text(json.dumps({'version': 1, 'users': records}))
        self.accounts.chmod(0o600)
        # Startup resolves the worker artifact from cwd. Copy only this built
        # public artifact, never checkout .env or any application/provider state.
        if not admin_only:
            artifact = root / 'dist/sandbox/worker.mjs'
            artifact.parent.mkdir(parents=True, mode=0o700)
            shutil.copyfile(ROOT / 'dist/sandbox/worker.mjs', artifact)
        self.env = {'PATH': '/usr/local/bin:/usr/bin:/bin', 'LANG': 'C.UTF-8',
                    'HOME': str(root / 'home'), 'XDG_CONFIG_HOME': str(root / 'home/.config'),
                    'NODE_ENV': 'production', 'PI_OFFLINE': '1',
                    'CHATWCA_HOST': '127.0.0.1', 'CHATWCA_PORT': str(self.backend_port),
                    'CHATWCA_DATA_DIR': str(root / 'data'),
                    'PI_CODING_AGENT_DIR': str(root / 'pi-agent'),
                    'CHATWCA_USERS_FILE': str(self.accounts), 'CHATWCA_PUBLIC_ORIGIN': self.origin,
                    'CHATWCA_SEARCH_MODE': 'disabled', 'CHATWCA_MANAGED_EGRESS_MODE': 'disabled',
                    'CHATWCA_SANDBOX_MODE': 'disabled' if admin_only else 'required',
                    'CHATWCA_WORKSPACE_ROOTS': json.dumps([str(root / 'workspaces')])}
        (root / 'config/chatwca.env').write_text('\n'.join(f'{key}={value}' for key, value in self.env.items()) + '\n')
        (root / 'config/chatwca.env').chmod(0o600)
        os.setxattr(root / 'config/chatwca.env', 'user.chatwca.disposable', b'synthetic-backup-canary')
        # Preserve the caller-selected Node installation (e.g. a final Node22
        # snapshot) without inheriting any provider/application environment.
        node = shutil.which('node')
        if node is None:
            raise AssertionError('node executable unavailable')
        self.node = [node, '--import', str(ROOT / 'node_modules/tsx/dist/loader.mjs')]
        self.entrypoint = self.node + [str(ROOT / 'src/server/index.ts')]
        self.setup_tls_proxy()

    def run(self, args: list[str]) -> subprocess.CompletedProcess[bytes]:
        return subprocess.run(args, cwd=self.root, env=self.env, capture_output=True,
                              timeout=30, check=True)

    def setup_tls_proxy(self) -> None:
        tls = self.root / 'tls'
        self.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                  '-keyout', str(tls / 'ca.key'), '-out', str(tls / 'ca.pem'), '-subj', '/CN=Disposable-Docs-CA'])
        for name in ['server', 'client']:
            self.run(['openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-keyout', str(tls / f'{name}.key'),
                      '-out', str(tls / f'{name}.csr'), '-subj', f'/CN={name}'])
            ext = tls / f'{name}.ext'
            ext.write_text('subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=' +
                           ('serverAuth' if name == 'server' else 'clientAuth') + '\n')
            self.run(['openssl', 'x509', '-req', '-days', '1', '-in', str(tls / f'{name}.csr'),
                      '-CA', str(tls / 'ca.pem'), '-CAkey', str(tls / 'ca.key'), '-CAcreateserial',
                      '-extfile', str(ext), '-out', str(tls / f'{name}.pem')])
        for key in tls.glob('*.key'):
            key.chmod(0o600)
        config = (ROOT / 'deploy/nginx/chatwca.conf.example').read_text()
        replacements = {'listen 443 ssl;': f'listen 127.0.0.1:{self.proxy_port} ssl;',
                        'server_name chat.example.invalid;': 'server_name localhost;',
                        '/etc/chatwca/tls/server-fullchain.pem': str(tls / 'server.pem'),
                        '/etc/chatwca/tls/server-key.pem': str(tls / 'server.key'),
                        '/etc/chatwca/tls/client-ca.pem': str(tls / 'ca.pem'),
                        'proxy_pass http://127.0.0.1:8787;': f'proxy_pass http://127.0.0.1:{self.backend_port};'}
        for old, new in replacements.items():
            check(old in config, 'proxy template contract changed')
            config = config.replace(old, new)
        prefix = self.root / 'nginx'
        (prefix / 'nginx.conf').write_text(f'pid {prefix}/nginx.pid;\nerror_log stderr warn;\nevents {{}}\nhttp {{\n'
            f'client_body_temp_path {prefix}/body;\nproxy_temp_path {prefix}/proxy;\n' + config + '\n}\n')
        shutil.copyfile(prefix / 'nginx.conf', self.root / 'config/nginx.conf')
        shutil.copyfile(ROOT / 'systemd/chatwca.service', self.root / 'config/chatwca.service')
        self.nginx_command = ['/usr/sbin/nginx', '-p', str(prefix), '-c', str(prefix / 'nginx.conf')]
        self.run(self.nginx_command + ['-t'])
        self.context = ssl.create_default_context(cafile=str(tls / 'ca.pem'))
        self.context.load_cert_chain(str(tls / 'client.pem'), str(tls / 'client.key'))
        self.no_client_context = ssl.create_default_context(cafile=str(tls / 'ca.pem'))

    def start_backend(self) -> None:
        self.backend = subprocess.Popen(self.entrypoint, cwd=self.root, env=self.env,
                                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        assert self.backend.stdout is not None
        selector = selectors.DefaultSelector()
        selector.register(self.backend.stdout, selectors.EVENT_READ)
        output = bytearray()
        deadline = time.monotonic() + 40
        try:
            while b'ChatWCA listening on ' not in output:
                ready = selector.select(max(0, deadline - time.monotonic()))
                if not ready:
                    raise AssertionError('actual entrypoint startup timed out')
                data = os.read(self.backend.stdout.fileno(), 65536)
                if not data:
                    raise AssertionError('actual entrypoint failed before listen: ' + output.decode(errors='replace'))
                output.extend(data)
        finally:
            selector.close()

    def start_proxy(self) -> None:
        self.nginx = subprocess.Popen(self.nginx_command + ['-g', 'daemon off;'], cwd=self.root,
                                      env=self.env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        deadline = time.monotonic() + 10
        while True:
            try:
                with socket.create_connection(('127.0.0.1', self.proxy_port), timeout=1):
                    break
            except OSError:
                check(self.nginx.poll() is None and time.monotonic() < deadline, 'nginx failed to listen')
                time.sleep(0.02)  # Readiness polling only, never a policy race test.

    def http(self, method: str, path: str, cookie: str | None = None,
             body: dict[str, object] | None = None, csrf: str | None = None,
             origin: str | None = None, context: ssl.SSLContext | None = None
             ) -> tuple[int, http.client.HTTPMessage, dict[str, Any] | None]:
        connection = http.client.HTTPSConnection('localhost', self.proxy_port,
                                                context=context or self.context, timeout=15)
        headers = {}
        if cookie:
            headers['Cookie'] = cookie
        if origin is not None:
            headers['Origin'] = origin
        if csrf:
            headers['X-CSRF-Token'] = csrf
        payload = None
        if body is not None:
            payload = json.dumps(body)
            headers['Content-Type'] = 'application/json'
        connection.request(method, path, body=payload, headers=headers)
        response = connection.getresponse()
        status, returned_headers, data = response.status, response.headers, response.read()
        connection.close()
        if returned_headers.get_content_type() != 'application/json' or not data:
            return status, returned_headers, None
        value: object = json.loads(data)
        if not isinstance(value, dict):
            raise AssertionError('server HTTP response must be a JSON object')
        return status, returned_headers, value

    def login(self, username: str) -> tuple[str, str]:
        status, headers, data = self.http('POST', '/api/auth/login', origin=self.origin,
                                         body={'username': username, 'password': self.password})
        check(status == 200, 'real Argon2 login failed')
        assert data is not None
        cookie = headers.get('Set-Cookie', '')
        for required in ['__Host-chatwca_session=', 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Secure', 'Max-Age=259200']:
            check(required in cookie, 'cookie missing required property: ' + required)
        check('domain=' not in cookie.lower(), 'cookie must be host-only')
        check('no-store' in headers.get('Cache-Control', ''), 'auth response cacheable')
        check(data['user']['username'] == username, 'session principal mismatch')
        expires_at: object = data['expiresAt']
        check(isinstance(expires_at, int) and abs(expires_at / 1000 - time.time() - 72 * 3600) < 5,
              'server absolute expiry differs from 72-hour cookie lifetime')
        cookie_header = cookie.split(';')[0]
        status, _, current = self.http('GET', '/api/auth/session', cookie=cookie_header)
        check(status == 200 and current is not None and current['expiresAt'] == expires_at,
              'session read changed absolute expiry')
        csrf: object = data['csrfToken']
        if not isinstance(csrf, str):
            raise AssertionError('session CSRF token must be a string')
        return cookie_header, csrf

    def socket(self, cookie: str) -> WebSocket:
        result = WebSocket(self.proxy_port, self.context, self.origin, cookie)
        self.sockets.append(result)
        return result

    def invalid_startup(self) -> None:
        cases = []
        for missing in ['CHATWCA_USERS_FILE', 'CHATWCA_PUBLIC_ORIGIN']:
            env = dict(self.env)
            del env[missing]
            cases.append((missing, env))
        for setting, value in [('CHATWCA_PUBLIC_ORIGIN', 'https://localhost/path'),
                               ('CHATWCA_COOKIE_SECURE', 'false')]:
            cases.append((setting, {**self.env, setting: value}))
        bad_accounts = self.root / 'auth/invalid-users.json'
        for name, document in [('no-admin', {'version': 1, 'users': [json.loads(self.accounts.read_text())['users'][1]]}),
                               ('malformed', {'version': 1, 'users': [{'passwordHash': 'UNSUPPORTED'}]})]:
            bad_accounts.write_text(json.dumps(document))
            bad_accounts.chmod(0o600)
            result = subprocess.run(self.entrypoint, cwd=self.root,
                env={**self.env, 'CHATWCA_USERS_FILE': str(bad_accounts)}, capture_output=True, timeout=30)
            check(result.returncode != 0, 'invalid account document accepted: ' + name)
            check(b'$argon2' not in result.stdout + result.stderr and b'UNSUPPORTED' not in result.stdout + result.stderr,
                  'submitted hash exposed in startup error')
        bad_accounts.unlink()
        for setting, env in cases:
            result = subprocess.run(self.entrypoint, cwd=self.root, env=env, capture_output=True, timeout=30)
            check(result.returncode != 0, 'invalid/missing mandatory setting accepted: ' + setting)
            check(b'$argon2' not in result.stdout + result.stderr, 'hash exposed in startup error')
        check(not (self.root / 'data/chatwca.sqlite').exists(), 'invalid auth startup touched application SQLite')
        print('PASS: actual entrypoint refuses missing/invalid users, origin, HTTPS insecure-cookie config before SQLite IO')

    def verify(self) -> None:
        self.invalid_startup()
        self.start_backend()
        self.start_proxy()
        try:
            status, _, _ = self.http('GET', '/api/health', context=self.no_client_context)
            check(status != 200, 'proxy permits HTTP without mTLS')
        except (ssl.SSLError, ConnectionError):
            pass
        try:
            WebSocket(self.proxy_port, self.no_client_context, self.origin)
            raise AssertionError('proxy permits WS without mTLS')
        except (PermissionError, ssl.SSLError, ConnectionError):
            pass
        check(self.http('GET', '/api/health')[0] == 200, 'mTLS health failed')
        check(self.http('GET', '/api/config')[0] == 401, 'anonymous configuration disclosure')
        try:
            WebSocket(self.proxy_port, self.context, self.origin)
            raise AssertionError('mTLS alone opened application WS without login')
        except PermissionError:
            pass
        check(self.http('POST', '/api/auth/login', body={'username': 'operator', 'password': self.password})[0] == 403,
              'login accepted missing Origin')
        operator, csrf = self.login('operator')
        check(self.http('GET', '/api/admin/accounts', cookie=operator)[0] == 200, 'admin directory denied')
        check(self.http('POST', '/api/auth/logout', cookie=operator, origin=self.origin)[0] == 403,
              'logout accepted missing CSRF')
        try:
            WebSocket(self.proxy_port, self.context, 'https://wrong-origin.invalid', operator)
            raise AssertionError('WS accepted wrong Origin')
        except PermissionError:
            pass
        check(self.http('POST', '/api/auth/logout', cookie=operator, csrf=csrf, origin=self.origin)[0] == 204,
              'CSRF-authenticated logout failed')
        check(self.http('GET', '/api/auth/session', cookie=operator)[0] == 401, 'logout retained old session')
        operator, _ = self.login('operator')
        admin = self.socket(operator)
        initial = admin.command('workspace.list')
        check(initial.get('type') == 'workspaces' and initial['workspaces'] == [], 'new install is not empty')
        response = admin.command('workspace.create', name='Synthetic alpha', path=str(self.root / 'workspaces/alpha'),
            sessionStorage='workspace', securityProfile='unrestricted' if self.admin_only else 'workspace-sandboxed')
        check(response.get('type') == 'workspaces', 'admin workspace creation failed')
        workspace = next(item for item in response['workspaces'] if item['name'] == 'Synthetic alpha')
        workspace_id = workspace['id']
        alice_cookie, _ = self.login('alice')
        bob_cookie, _ = self.login('bob')
        alice, bob = self.socket(alice_cookie), self.socket(bob_cookie)
        for peer in [alice, bob]:
            response = peer.command('workspace.list')
            check(response.get('type') == 'user.workspaces' and response['workspaces'] == [], 'default user grant detected')
        check(self.http('GET', '/api/admin/accounts', cookie=bob_cookie)[0] == 403, 'user enumerated accounts')
        if not self.admin_only:
            response = admin.command('workspace.members.replace', workspaceId=workspace_id, userIds=['alice'])
            check(response.get('type') == 'workspace.members', 'sandbox membership assignment failed')
            assigned = alice.command('workspace.list')
            check([item['id'] for item in assigned['workspaces']] == [workspace_id], 'assigned user view incorrect')
            check(alice.command('history.list', workspaceId=workspace_id).get('type') == 'user.history', 'assigned history denied')
        denied = bob.command('history.list', workspaceId=workspace_id)
        check(denied.get('type') == 'error', 'disjoint user accessed history')
        check(bob.command('workspace.create', name='forbidden', path=str(self.root / 'workspaces/alpha'),
                           sessionStorage='workspace', securityProfile='unrestricted').get('type') == 'error',
              'ordinary user created workspace')
        print('PASS: real nginx mTLS HTTP+WS, Host/Origin/cookie preservation, Secure host-only cookie, CSRF/logout')
        print('PASS: real admin WS create, no default grants, disjoint history/account/admin-command denial')
        if self.admin_only:
            print('LIMITATION: --admin-only omits real sandbox assignment/permitted-user acceptance')
        else:
            print('PASS: actual sandbox startup and admin membership assignment with permitted user history')
        self.backup_restore(operator, workspace_id)

    def backup_restore(self, old_cookie: str, workspace_id: str) -> None:
        for peer in self.sockets:
            peer.close()
        self.sockets.clear()
        stop(self.backend)
        self.backend = None
        # Persist a native Pi user-only recovery canary using the pinned supported API.
        code = ("import {SessionManager} from '@earendil-works/pi-coding-agent';"
                "const stores=[SessionManager.create(process.argv[1],process.argv[2]),SessionManager.create(process.argv[1])];"
                "for(const s of stores)s.appendMessage({role:'user',content:'Synthetic docs recovery canary',timestamp:Date.now()});"
                "console.log(JSON.stringify(stores.map(s=>s.getSessionFile())));")
        sessions = self.root / 'workspaces/alpha/.chatwca/sessions'
        native = subprocess.run(self.node + ['--input-type=module', '-e', code,
                       str(self.root / 'workspaces/alpha'), str(sessions)], cwd=ROOT, env=self.env,
                       capture_output=True, check=True, timeout=30)
        native_files = json.loads(native.stdout)
        check(len(native_files) == 2 and all(str(self.root) in file for file in native_files), 'native stores escaped disposable root')
        inventory = ['data', 'pi-agent', 'workspaces', 'auth', 'config', 'tls']
        paths = [file for item in inventory for file in (self.root / item).rglob('*') if file.is_file()]
        manifest = {str(file.relative_to(self.root)): (hashlib.sha256(file.read_bytes()).hexdigest(), file.stat().st_mode & 0o777,
                    {name: os.getxattr(file, name) for name in os.listxattr(file)}) for file in paths}
        archive = self.root / 'backup.tar'
        self.run(['tar', '--acls', '--xattrs', '-cpf', str(archive), '-C', str(self.root), *inventory])
        archive.chmod(0o600)
        quarantine = self.root / 'quarantine'
        quarantine.mkdir(mode=0o700)
        for item in inventory:
            shutil.move(str(self.root / item), str(quarantine / item))
        self.run(['tar', '--acls', '--xattrs', '-xpf', str(archive), '-C', str(self.root)])
        for name, expected in manifest.items():
            restored = self.root / name
            check((hashlib.sha256(restored.read_bytes()).hexdigest(), restored.stat().st_mode & 0o777,
                   {attribute: os.getxattr(restored, attribute) for attribute in os.listxattr(restored)}) == expected,
                  'backup/restore bytes, permissions or xattrs mismatch: ' + name)
        check((self.root / 'auth').stat().st_mode & 0o777 == 0o700, 'restored credential directory mode broadened')
        with sqlite3.connect(self.root / 'data/chatwca.sqlite') as database:
            check(database.execute('PRAGMA integrity_check').fetchone()[0] == 'ok', 'restored SQLite integrity failed')
            check(database.execute('PRAGMA user_version').fetchone()[0] == 10, 'unexpected membership schema')
        parse_code = ("import {SessionManager} from '@earendil-works/pi-coding-agent';"
                      "for(const f of process.argv.slice(1)){const s=SessionManager.open(f);"
                      "if(!JSON.stringify(s.getEntries()).includes('Synthetic docs recovery canary'))process.exit(1);}")
        subprocess.run(self.node + ['--input-type=module', '-e', parse_code, *native_files],
                       cwd=ROOT, env=self.env, capture_output=True, check=True, timeout=30)
        self.start_backend()
        check(self.http('GET', '/api/auth/session', cookie=old_cookie)[0] == 401, 'restored old login cookie accepted')
        fresh_cookie, _ = self.login('operator')
        admin = self.socket(fresh_cookie)
        workspaces = admin.command('workspace.list')['workspaces']
        check([item['id'] for item in workspaces] == [workspace_id], 'workspace lost across restore')
        history = admin.command('history.list', workspaceId=workspace_id)
        check('Synthetic docs recovery canary' in json.dumps(history), 'native Pi history recovery canary missing')
        if not self.admin_only:
            alice_cookie, _ = self.login('alice')
            alice = self.socket(alice_cookie)
            check([item['id'] for item in alice.command('workspace.list')['workspaces']] == [workspace_id],
                  'user membership lost across restore')
        print(f'PASS: stopped complete synthetic backup/restore ({len(manifest)} files), modes/bytes/xattrs, SQLite integrity, native Pi history, fresh login')
        self.migration_no_grants(workspace_id)
        print('LIMITATION: no old binary/down-migration, target-host unit/firewall or production CA lifecycle was tested')

    def migration_no_grants(self, workspace_id: str) -> None:
        for peer in self.sockets:
            peer.close()
        self.sockets.clear()
        stop(self.backend)
        self.backend = None
        # Synthetic v9 fixture: remove exactly the v10 membership schema from
        # OUR stopped disposable database, never mutate real/preexisting state.
        with sqlite3.connect(self.root / 'data/chatwca.sqlite') as database:
            for trigger in ['workspace_memberships_require_sandbox_insert',
                            'workspace_memberships_require_sandbox_update',
                            'workspaces_with_members_require_sandbox']:
                database.execute('DROP TRIGGER ' + trigger)
            database.execute('DROP TABLE workspace_memberships')
            database.execute('PRAGMA user_version = 9')
        self.start_backend()
        operator, _ = self.login('operator')
        admin = self.socket(operator)
        check([item['id'] for item in admin.command('workspace.list')['workspaces']] == [workspace_id],
              'v9 migration lost registered workspace')
        history = admin.command('history.list', workspaceId=workspace_id)
        check('Synthetic docs recovery canary' in json.dumps(history), 'v9 migration lost native history')
        alice_cookie, _ = self.login('alice')
        alice = self.socket(alice_cookie)
        check(alice.command('workspace.list')['workspaces'] == [], 'migration granted user access by default')
        members = admin.command('workspace.members.list', workspaceId=workspace_id)
        check(members.get('type') == 'workspace.members' and members['userIds'] == [], 'migration membership is nonempty')
        print('PASS: actual startup migrates synthetic v9 workspace/history to v10 with zero default memberships')
        if not self.admin_only:
            self.account_lifecycle(admin, operator, workspace_id)

    def account_lifecycle(self, admin: WebSocket, operator: str, workspace_id: str) -> None:
        check(admin.command('workspace.members.replace', workspaceId=workspace_id, userIds=['alice']).get('type') == 'workspace.members',
              'lifecycle fixture assignment failed')
        document = json.loads(self.accounts.read_text())
        for account in document['users']:
            if account['id'] == 'alice':
                account['username'] = 'alice-renamed'
        replacement = self.accounts.with_name('users.next.json')
        replacement.write_text(json.dumps(document))
        replacement.chmod(0o600)
        os.replace(replacement, self.accounts)
        status, _, directory = self.http('GET', '/api/admin/accounts', cookie=operator)
        check(status == 200 and directory is not None and any(item['username'] == 'alice' for item in directory['accounts']),
              'account directory changed before required restart')
        for peer in self.sockets:
            peer.close()
        self.sockets.clear()
        stop(self.backend)
        self.backend = None
        self.start_backend()
        renamed, _ = self.login('alice-renamed')
        user = self.socket(renamed)
        check([item['id'] for item in user.command('workspace.list')['workspaces']] == [workspace_id],
              'stable-ID rename lost legitimate workspace grant')
        document['users'] = [item for item in document['users'] if item['id'] != 'alice']
        replacement.write_text(json.dumps(document))
        replacement.chmod(0o600)
        os.replace(replacement, self.accounts)
        for peer in self.sockets:
            peer.close()
        self.sockets.clear()
        stop(self.backend)
        self.backend = None
        self.start_backend()
        check(self.http('GET', '/api/auth/session', cookie=renamed)[0] == 401, 'removed account retained login')
        operator, _ = self.login('operator')
        admin = self.socket(operator)
        check(admin.command('workspace.members.list', workspaceId=workspace_id)['userIds'] == [],
              'removed-account membership not reconciled before traffic')
        print('PASS: atomic account replacement requires restart; stable-ID rename keeps grant; removal reconciles stale grant')

    def close(self) -> None:
        for peer in self.sockets:
            peer.close()
        stop(self.backend)
        stop(self.nginx)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--admin-only', action='store_true', help='explicitly omit sandbox assignment acceptance; NOT full Task19 evidence')
    args = parser.parse_args()
    for executable in ['node', 'openssl', '/usr/sbin/nginx', 'tar']:
        check(shutil.which(executable) is not None, 'missing executable: ' + executable)
    with tempfile.TemporaryDirectory(prefix='chatwca-docs-deployment-') as temporary:
        walkthrough = Walkthrough(Path(temporary), args.admin_only)
        try:
            walkthrough.verify()
        finally:
            walkthrough.close()


if __name__ == '__main__':
    main()
