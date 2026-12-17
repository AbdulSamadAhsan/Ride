# Roam migration from private Vercel Blob to PostgreSQL on Oracle Cloud

Only the main Roam dispatch API uses the database. The admin site calls that API. No customer credentials or login flows change. The source release is compatible with Node 24 and PostgreSQL 16.

## What moves

The export reads every Blob under `dispatch/pk/`. It includes account hashes, session digests, the active queue, trip receipts, the archive index and archive pages, wallet records, payments, price settings and the office ledger. The importer copies the original UTF-8 JSON text and checks a SHA-256 digest for every document. If the app gains another database path, extend the allowlist before running this version. Admin login configuration, push keys, request salt and service API credentials stay on the server in Vercel.

Each original document has a primary key and an independent lock version. SQL conditional updates preserve the existing optimistic concurrency and the archive publication order. An unreadable or inactive database fails closed. There is no automatic fall back to an older balance. The model preserves Roam’s current access patterns. Disk size alone does not make a 100 GB queue or accounts document practical. The current snapshot tools hold the export in memory. Monitor document size and split high-volume ledgers into smaller relational rows before scaling to large datasets.

## Backup without changing the live site

Run from the project root in a private environment. Use `npm ci` with the checked-in lockfile. Set `BLOB_READ_WRITE_TOKEN` securely from the production project. The export uses only list and get. Keep secrets and the encrypted backup out of the repository. Choose absolute paths on protected storage for the key and the backups. Keep an independent secure copy of the key. Do not create a new key over an existing one.

```sh
umask 077
export ROAM_BACKUP_DIR="$HOME/roam-backups"
export ROAM_BACKUP_KEY_FILE="$HOME/.roam-secrets/backup.key"
mkdir -p "$HOME/.roam-secrets" "$ROAM_BACKUP_DIR"
# Generate once only, with overwrite protection.
( set -C && openssl rand 32 > "$ROAM_BACKUP_KEY_FILE" )
node scripts/postgres/migrate.mjs backup
```

The CLI prints an encrypted file path and counts. Set `SNAPSHOT` to that absolute file path and run `node scripts/postgres/migrate.mjs inspect "$SNAPSHOT"`. It checks AES-256-GCM authentication, document hashes, the presence of both roots and each archived ride index. Listing before and after reading detects concurrent changes. A failed snapshot is never activated.

## Stage and switch

1. Verify that the Oracle tenancy has enough free resources and follow [the Oracle VM guide](../oracle/README.md). Confirm a new, dedicated 100 GB disk in the home region and a functioning backup and restore process. VM installation applies [schema.sql](schema.sql) and the restricted app grants. The app cannot create tables, clear the ledger or change the switch. Test TLS and network reachability with the intended endpoints.
2. Keep the migration bundle in a private file with permissions 0600 outside the project. Export `ROAM_MIGRATION_ENV` as its absolute path. Keep the backup environment and production Blob token available. Load the encrypted snapshot exactly once into an empty database.

   ```sh
   node scripts/postgres/migrate.mjs stage "$SNAPSHOT"
   node scripts/postgres/migrate.mjs verify "$SNAPSHOT"
   node scripts/postgres/migrate.mjs status
   ```

3. Confirm phase `staged` and matching digests. Before production, run the integration suite below on disposable local databases. Run `npm run stage`. Deploy only the generated `dist` contents for the main project. Give dispatch the four **app** settings from the restricted `app.env` in Vercel and `ROAM_STORAGE=bridge` in the same release. Retain all existing production settings including the Blob token. Do not set `ROAM_MIGRATION_URL` in Vercel. Use an isolated staging deployment with synthetic data for write tests. Before promotion confirm that the app role can connect from the deployment. A catalog read through bridge mode requires the control row and uses the original store while staged.
4. Verify main, admin and any other writable aliases now reach the bridge. Protect or retire old deployment URLs and disable any other jobs writing the same store. Drain in-flight legacy requests. If any writer can bypass the switch, stop here. The bridge holds a shared PostgreSQL advisory lock across each request. For the final copy, choose a quiet interval with no active trips, verify the export time fits the dispatch timeout and keep source access intact. Incoming requests may briefly wait. If the database is unavailable, the bridge cannot serve requests.
5. Activate only after these checks. The command waits for existing bridge requests, takes the exclusive lock, captures and verifies a **new** encrypted snapshot, validates the original staged checksum and account and ride continuity, reconciles new source writes, checks every target document and changes phase in one transaction.

   ```sh
   node scripts/postgres/migrate.mjs activate --writers-drained
   node scripts/postgres/migrate.mjs status
   ```

6. Compare the new backup digest with the activation manifest. Subsequent valid writes change the data digest. Confirm live catalog, rider and driver account recovery, receipt history, wallets, admin access, and logs with approved test accounts. Once stable, redeploy with `ROAM_STORAGE=postgres` to drop the bridge's per-request switch lock. Keep the old data and the final snapshot for recovery. Remove temporary access and rotate or retire the migration credentials. Keep verified encrypted backups off the VM.

## Recovery

- Before activation, if the first import or final copy fails, the database transaction rolls back. Check `status` on reconnect. While the phase is confirmed `staged`, the bridge still uses Blob. Restore the prior release if necessary. Never assume a connection timeout means the activation failed.
- Once phase is `active`, use the PostgreSQL build or the same bridge build and preserve the control row. Never switch traffic directly back to a stale Blob release. Stop writes if necessary, capture the newest PostgreSQL state and reconcile every newer record first. A reverse migration requires a separate verified copy and controlled switch.
- Check disk usage, certificate expiry and off-VM backups regularly. Raw 100 GB includes filesystem and PostgreSQL overhead. Additional paid services, plan changes and deletion of old data are outside this procedure.

## Reproduce the checks

Ordinary `npm test` runs snapshot tests along with the existing suite. To include the two PostgreSQL integration scenarios, initialize two **new disposable local** databases `dispatch_test` and `cutover_test`, apply the schema to each, and set `ROAM_TEST_PG_URL` and `ROAM_SWITCH_TEST_URL` respectively to their loopback URLs. Both tests write synthetic data and clean up their fixtures. Never point these at a live database.

```sh
npm test
npm run stage
npm run admin:build
bash scripts/oracle/test-local.sh
```
