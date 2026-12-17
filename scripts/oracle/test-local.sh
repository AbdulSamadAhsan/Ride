#!/usr/bin/env bash
# No Oracle access, mounted devices or root privileges. Only a disposable local cluster.
set -euo pipefail
[[ $EUID != 0 ]] || { echo 'Run this test as an unprivileged user.' >&2; exit 1; }
umask 077
cd -- "$(dirname "$0")"
if bash format-volume.sh --format-empty-100gb /dev/sda 2>/dev/null; then exit 1; fi
if bash format-volume.sh --format-empty-100gb /dev/oracleoci/oraclevda 2>/dev/null; then exit 1; fi
if bash bootstrap.sh 127.0.0.1 127.0.0.1 2>/dev/null; then exit 1; fi
work=$(mktemp -d "$PWD/.test.XXXXXXXX")
trap 'if [[ -f $work/db/postmaster.pid ]]; then pg_ctl -D "$work/db" -m fast -w stop; fi; rm -r -- "$work"' EXIT
if python3 credentials.py 'bad,IP:127.0.0.1' 127.0.0.1 "$work/bad" 2>/dev/null; then exit 1; fi
if python3 credentials.py 'db.example.test' 0.0.0.0/0 "$work/bad" 2>/dev/null; then exit 1; fi
[[ ! -e $work/bad ]]
python3 credentials.py db.example.test 127.0.0.1 "$work/dns"
python3 credentials.py 127.0.0.1 127.0.0.1 "$work/secrets"
if python3 credentials.py 127.0.0.1 127.0.0.1 "$work/secrets" 2>/dev/null; then exit 1; fi
openssl verify -CAfile "$work/dns/ca.crt" -purpose sslserver -verify_hostname db.example.test "$work/dns/server.crt"
openssl verify -CAfile "$work/secrets/ca.crt" -purpose sslserver -verify_ip 127.0.0.1 "$work/secrets/server.crt"
if openssl verify -CAfile "$work/secrets/ca.crt" -purpose sslserver -verify_ip 127.0.0.2 "$work/secrets/server.crt" >/dev/null 2>&1; then exit 1; fi
openssl verify -CAfile "$work/secrets/ca.crt" -purpose sslclient "$work/secrets/app.crt" "$work/secrets/migration.crt"
[[ $(stat -c %a "$work/secrets/app.env") == 600 && $(stat -c %a "$work/secrets/migration.env") == 600 ]]
if [[ ${1:-} == --certs-only ]]; then exit 0; fi
initdb --encoding=UTF8 --locale=C --auth-local=trust --auth-host=scram-sha-256 -U postgres -D "$work/db" >/dev/null
cat >> "$work/db/postgresql.conf" <<EOF
listen_addresses = '127.0.0.1'
port = 57436
unix_socket_directories = '$work'
ssl = on
ssl_min_protocol_version = 'TLSv1.2'
ssl_ca_file = '$work/secrets/ca.crt'
ssl_cert_file = '$work/secrets/server.crt'
ssl_key_file = '$work/secrets/server.key'
EOF
cat > "$work/db/pg_hba.conf" <<'EOF'
local   all   postgres                          trust
hostssl roam  roam_migrator  127.0.0.1/32       scram-sha-256 clientcert=verify-full
hostssl roam  roam_app       127.0.0.1/32       scram-sha-256 clientcert=verify-full
EOF
pg_ctl -D "$work/db" -l "$work/log" -w start || { tail -n 8 "$work/log"; exit 1; }
node --input-type=module - "$work" <<'JS'
import {databasePool,postgresIO} from '../../shared/postgres.mjs'
import {Client} from 'pg'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {parseEnv} from 'node:util'
const work = process.argv[2]
const read = path => readFileSync(path, 'utf8')
const secret = path => read(work + '/secrets/' + path)
const db = new Client({host:work,port:57436,user:'postgres',database:'postgres',ssl:false})
await db.connect()
await db.query(secret('app.sql') + secret('migration.sql'))
await db.query('CREATE DATABASE roam OWNER roam_migrator')
await db.query('REVOKE ALL ON DATABASE roam FROM PUBLIC; GRANT CONNECT ON DATABASE roam TO roam_app')
await db.end()
const env = role => parseEnv(secret(role + '.env').replace(':5432/',':57436/'))
const app = databasePool(env('app'))
const owner = databasePool(env('migration'),true)
await owner.query(read('../postgres/schema.sql'))
await owner.query(read('app-grants.sql'))
await owner.query("INSERT INTO roam.control(phase) VALUES('active')")
const tls = await app.query("SELECT ssl,client_dn FROM pg_stat_ssl WHERE pid=pg_backend_pid()")
assert(tls.rows[0].ssl && tls.rows[0].client_dn.includes('CN=roam_app'))
for (const sql of ["UPDATE roam.control SET phase='staged'",'DELETE FROM roam.documents','CREATE TABLE roam.oops(i int)','CREATE SCHEMA oops']) {
  await assert.rejects(app.query(sql),{code:'42501'})
}
const io = postgresIO(app)
const path = 'dispatch/pk/archive-v1/' + 'a'.repeat(64) + '.json'
await io.put(path,'[]',{allowOverwrite:false})
const head = await io.head(path)
await io.put(path,'[1]',{ifMatch:head.etag})
assert.deepEqual(await new Response((await io.get(path)).stream).json(),[1])
const mismatch=databasePool({...env('migration'),ROAM_DATABASE_URL:env('app').ROAM_DATABASE_URL})
await assert.rejects(mismatch.query('select 1'),/certific|authentication/i)
const wrong=databasePool({...env('app'),ROAM_DATABASE_URL:env('app').ROAM_DATABASE_URL.replace(/:[a-f0-9]+@/,':wrong@')})
await assert.rejects(wrong.query('select 1'),/authentication/i)
await Promise.all([app.end(),owner.end(),mismatch.end(),wrong.end()])
console.log('Verified app, owner, SCRAM, client identity, grants and PostgreSQL storage.')
JS
