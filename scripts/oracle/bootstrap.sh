#!/usr/bin/env bash
# Fresh Ubuntu 24.04 only. Leave OCI ingress for PostgreSQL closed during setup.
set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
die() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# == 2 ]] || die "Usage: bash bootstrap.sh DATABASE_HOST MIGRATION_SOURCE_IPV4"
[[ $EUID == 0 ]] || die "Requires root on a new OCI VM."
source /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 ]] || die "Only Ubuntu 24.04 is supported."
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
schema=$here/../postgres/schema.sql
volume=/srv/roam-pg
secure=/root/roam-db
conf=/etc/postgresql/16/roam
[[ -s $schema && -s $here/credentials.py && -s $here/app-grants.sql ]] ||
  die "Copy scripts/oracle and scripts/postgres from the same release."
for path in /etc/postgresql /etc/postgresql-common /var/lib/postgresql "$secure" "$volume/16"; do
  [[ ! -e $path && ! -L $path ]] || die "Found existing $path. Stop and inspect the installation."
done
if command -v pg_lsclusters >/dev/null; then die "PostgreSQL already installed."; fi
[[ -z $(ss -ltnH 'sport = :5432') ]] || die "Port 5432 is in use."
check_volume() {
  mountpoint -q "$volume" || die "Required data disk is not mounted."
  [[ $(findmnt -rn -M "$volume" -o FSTYPE) == ext4 && -s $volume/.roam-volume &&
     $(findmnt -rn -M "$volume" -o UUID) == "$(cat "$volume/.roam-volume")" ]] ||
     die "Volume identity does not match format-volume.sh."
}
check_volume
python3 "$here/credentials.py" "$1" "$2" "$secure"
export DEBIAN_FRONTEND=noninteractive
# Package configuration files must be readable by postgres.
umask 022
apt-get update
apt-get install -y --no-install-recommends postgresql-common
printf '\ncreate_main_cluster = false\n' >> /etc/postgresql-common/createcluster.conf
apt-get install -y --no-install-recommends postgresql-16
[[ -z $(pg_lsclusters --no-header) ]] || die "Unexpected existing cluster."
check_volume
chown root:postgres "$volume"
chmod 0750 "$volume"
install -d -m 0700 -o postgres -g postgres "$volume/16"
pg_createcluster -d "$volume/16/roam" -p 5432 --locale=C.UTF-8 --start-conf=auto 16 roam -- \
  --data-checksums --auth-host=scram-sha-256 --auth-local=peer
for file in ca.crt server.crt server.key; do
  install -m 0600 -o postgres -g postgres "$secure/$file" "$conf/$file"
done
cat >> "$conf/postgresql.conf" <<EOF

# Roam. Local peer authentication for VM management and client certificates remotely.
listen_addresses = '0.0.0.0'
password_encryption = 'scram-sha-256'
ssl = on
ssl_min_protocol_version = 'TLSv1.2'
ssl_ca_file = '$conf/ca.crt'
ssl_cert_file = '$conf/server.crt'
ssl_key_file = '$conf/server.key'
EOF
cat > "$conf/pg_hba.conf" <<EOF
local   all   postgres                                 peer
hostssl roam  roam_migrator  $2/32                     scram-sha-256 clientcert=verify-full
hostssl roam  roam_app       0.0.0.0/0                 scram-sha-256 clientcert=verify-full
EOF
chown postgres:postgres "$conf/pg_hba.conf"
chmod 0600 "$conf/pg_hba.conf"
unit=postgresql@16-roam.service
install -d "/etc/systemd/system/$unit.d"
cat > "/etc/systemd/system/$unit.d/volume.conf" <<EOF
[Unit]
RequiresMountsFor=$volume
ConditionPathIsMountPoint=$volume
EOF
systemctl daemon-reload
systemctl enable postgresql.service
systemctl start "$unit"
# Start with no credentials outside the machine. Use local peer auth for setup.
cd /
psql_local() {
  runuser -u postgres -- psql -h /var/run/postgresql -p 5432 -X -v ON_ERROR_STOP=1 --dbname="$1" -f -
}
[[ $(echo 'SHOW data_directory;' | runuser -u postgres -- psql -h /var/run/postgresql -p 5432 -XAt -d postgres) == "$volume/16/roam" ]] ||
  die "Incorrect PostgreSQL data directory."
# Keep role verifiers out of terminal output, even on SQL syntax errors.
umask 077
{
  cat "$secure/app.sql" "$secure/migration.sql"
  cat <<'SQL'
CREATE DATABASE roam OWNER roam_migrator;
REVOKE ALL ON DATABASE roam FROM PUBLIC;
GRANT CONNECT ON DATABASE roam TO roam_app;
SQL
} | psql_local postgres > "$secure/roles.log" 2>&1 || die "Inspect the private roles.log on the VM."
{
  printf '%s\n' 'SET ROLE roam_migrator;' 'REVOKE CREATE ON SCHEMA public FROM PUBLIC;'
  cat "$schema"
  printf '\n'
  cat "$here/app-grants.sql"
} | psql_local roam
rm -- "$secure/app.sql" "$secure/migration.sql"
printf '%s\n' "Initialized a new, empty PostgreSQL cluster. No Roam data has been copied." \
  "Secret bundles in $secure/app.env and $secure/migration.env. Never publish either file."
