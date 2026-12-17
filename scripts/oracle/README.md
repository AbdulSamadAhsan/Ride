# New Oracle Cloud PostgreSQL host

These files prepare a dedicated **Ubuntu 24.04** VM for Roam. They do not create cloud resources, transfer live data or change a Vercel subscription.

## Check capacity before provisioning

1. In the tenancy's home region verify [Always Free eligibility and available resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm). Use a new, eligible Ampere A1 VM, for example 1 OCPU and 6 GB RAM, only if the console confirms availability and zero charge. Free instances can be reclaimed when idle.
2. Use a 50 GB boot volume and a new blank **100 GB** block volume in the same availability domain. Check that all boot and data volumes in the tenancy fit the 200 GB free allowance. Filesystem metadata, PostgreSQL indexes and logs consume part of the 100 GB. Keep the data volume on instance termination. Avoid paid backups, extra performance units and paid network services.
3. Attach the data disk as paravirtualized with a consistent device path such as `/dev/oracleoci/oraclevdb`. Keep TCP 5432 closed during setup. Restrict SSH to the operator's IP and use key authentication. Confirm the database host has a stable IPv4 address or DNS name reachable from the server functions.

## Initialize an empty database

Copy the reviewed `scripts/oracle/` and `scripts/postgres/schema.sql` files to a root-controlled directory on the VM. Preserve both paths. From that directory, compare the attached volume and path with the console. Stop if the stable device link is missing or the disk has been used.

```sh
lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINTS
ls -l /dev/oracleoci/
```

Run the first command **once** for the verified, new blank disk. It scans all bytes, formats the disk as ext4 and mounts it by UUID. The second command needs the certificate host and the trusted migration client's outbound IPv4 address. Replace both example addresses.

```sh
sudo bash scripts/oracle/format-volume.sh --format-empty-100gb /dev/oracleoci/oraclevdb
sudo bash scripts/oracle/bootstrap.sh db.example.org 192.0.2.10
findmnt /srv/roam-pg
sudo -u postgres psql -p 5432 -d roam -c 'SHOW data_directory;' -c '\dt roam.*'
```

The directory must be `/srv/roam-pg/16/roam`. Verify `roam.documents` and `roam.control` exist. If interrupted, inspect the existing mount and cluster before any recovery. Never reformat a provisioned disk. The bootstrap already applies the schema and grants.

## Connect and protect

- In both the OCI network security group or security list and the Ubuntu firewall, permit TCP 5432 for the migration IP and the app's trusted egress addresses. Vercel egress can vary. Verify routing and cost before using a static address or private gateway. Keep SSH restrictions intact. Test network access from the actual deployment before switching traffic.
- PostgreSQL requires TLS, a client certificate whose identity matches the role, and a SCRAM password. The migration role also has an IP restriction. Use the exact certificate host. Keep server certificate validation enabled.
- Securely transfer the root-only `/root/roam-db/app.env` to the **server-side** Vercel project secret settings. It contains `ROAM_DATABASE_URL` and base64 PEM values for `ROAM_DATABASE_CA`, `ROAM_DATABASE_CERT` and `ROAM_DATABASE_KEY`. Use the separate `/root/roam-db/migration.env` only in the protected migration process. It has `ROAM_MIGRATION_URL` and its own client identity under the same TLS variable names. Do not merge the bundles. Never place them in source, client-side settings, logs or chat.
- Back up the CA key and credentials to encrypted offline storage, verify that backup, then remove unneeded copies from the VM. Keep the installed server files under `/etc/postgresql/16/roam`. Renew the one-year certificates before expiry and monitor disk usage. Remove temporary migration network access after cutover.
- Keep a verified encrypted source snapshot, compare records before cutover, and test restored accounts, rides and balances. Schedule encrypted off-VM backups and rehearse restores before relying on the database. Keep the original source intact. Once PostgreSQL accepts writes, copying fresh changes back is necessary before any return to the old store.

## Local check

As a non-root user with Node 24, project dependencies, Python 3, OpenSSL and PostgreSQL 16 tools on the PATH, run `bash scripts/oracle/test-local.sh`. It creates an isolated local cluster on loopback port 57436 and checks certificates, role grants, SCRAM and application reads and writes. `--certs-only` skips PostgreSQL. No disk formatting or cloud access is involved.
