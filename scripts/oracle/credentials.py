"""Issue private TLS credentials for a single new Roam PostgreSQL server."""
import base64
import hashlib
import hmac
import ipaddress
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys


def b64(raw):
    return base64.b64encode(raw).decode('ascii')


def identity(host):
    try:
        return 'IP:' + str(ipaddress.IPv4Address(host))
    except ValueError:
        labels = host.split('.')
        if (len(host) > 253 or len(labels) < 2 or labels[-1].isdigit() or
                any(not re.fullmatch(r'[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?', label)
                    for label in labels)):
            raise ValueError('Expected an IPv4 address or a fully qualified DNS name.') from None
        return 'DNS:' + host


def scram(password):
    # PostgreSQL receives only the salted verifier. Passwords here are random ASCII.
    salt = secrets.token_bytes(16)
    rounds = 32768
    key = hashlib.pbkdf2_hmac('sha256', password.encode('ascii'), salt, rounds)
    stored = hashlib.sha256(hmac.digest(key, b'Client Key', 'sha256')).digest()
    server = hmac.digest(key, b'Server Key', 'sha256')
    return f'SCRAM-SHA-256${rounds}:{b64(salt)}${b64(stored)}:{b64(server)}'


def generate(host, folder):
    san = identity(host)
    os.umask(0o077)
    folder.mkdir(mode=0o700)

    def run(*args):
        subprocess.run(['openssl', *args], cwd=folder, check=True,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)

    def key(name):
        run('genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
            '-out', name + '.key')

    key('ca')
    run('req', '-new', '-x509', '-key', 'ca.key', '-subj', '/CN=Roam private database CA',
        '-days', '3650', '-sha256', '-out', 'ca.crt', '-addext',
        'basicConstraints=critical,CA:TRUE,pathlen:0', '-addext', 'keyUsage=critical,keyCertSign,cRLSign')

    def issue(name, cn, extensions):
        key(name)
        run('req', '-new', '-key', name + '.key', '-subj', '/CN=' + cn, '-out', name + '.csr')
        (folder / 'cert.ext').write_text('basicConstraints=critical,CA:FALSE\n'
                                         'keyUsage=critical,digitalSignature\n' + extensions + '\n')
        run('x509', '-req', '-in', name + '.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key',
            '-set_serial', '0x' + secrets.token_hex(16), '-days', '365', '-sha256',
            '-extfile', 'cert.ext', '-out', name + '.crt')
        (folder / (name + '.csr')).unlink()
        (folder / 'cert.ext').unlink()

    issue('server', 'Roam database', 'extendedKeyUsage=serverAuth\nsubjectAltName=' + san)
    for name, role, url in [('app', 'roam_app', 'ROAM_DATABASE_URL'),
                            ('migration', 'roam_migrator', 'ROAM_MIGRATION_URL')]:
        issue(name, role, 'extendedKeyUsage=clientAuth')
        password = secrets.token_hex(32)
        (folder / (name + '.env')).write_text(
            f'{url}=postgresql://{role}:{password}@{host}:5432/roam\n' +
            'ROAM_DATABASE_CA=' + b64((folder / 'ca.crt').read_bytes()) + '\n' +
            'ROAM_DATABASE_CERT=' + b64((folder / (name + '.crt')).read_bytes()) + '\n' +
            'ROAM_DATABASE_KEY=' + b64((folder / (name + '.key')).read_bytes()) + '\n')
        # Only install during initial setup. This file is never sent to Vercel.
        (folder / (name + '.sql')).write_text(
            f"CREATE ROLE {role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION"
            f" PASSWORD '{scram(password)}';\n")


if __name__ == '__main__':
    if len(sys.argv) != 4:
        sys.exit('Usage: credentials.py HOST MIGRATION_SOURCE_IPV4 NEW_PRIVATE_DIRECTORY')
    try:
        ipaddress.IPv4Address(sys.argv[2])
        generate(sys.argv[1], Path(sys.argv[3]))
    except (ValueError, FileExistsError) as exc:
        sys.exit(str(exc))
