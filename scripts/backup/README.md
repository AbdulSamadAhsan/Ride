# Roam private Blob backups

This local tool reads private Vercel Blob objects with `list` and `get`. It never writes to a remote store, changes the database, runs inside Vercel or installs a scheduler. Run it only for a deployment that uses Blob for its dispatch database. A PostgreSQL deployment needs an independent database backup.

A bundle covers all JSON objects under `dispatch/pk/`, including accounts, the active ride queue, archives, wallet and company ledgers, settings and unpublished archive pages. It also covers encrypted driver documents and accident photos under `driver-documents/pk/`. Use this version of the tool once accident photos are enabled. Earlier versions reject the new `incidents/` subdirectory. Deployment secrets, other prefixes, project configuration and the application source are outside the bundle. Store these separately for disaster recovery.

The tool reuses the migration snapshot checks for duplicate trips, archive membership, object digests and stable Blob versions. It checks the private file inventory before and after capture. Each file receives a second layer of AES-256-GCM encryption. An encrypted manifest binds the original paths and SHA-256 hashes to that snapshot. For each driver document or accident report reference the verifier authenticates the original file using its document key and checks the combined page sizes. The account store holds identity document keys and the private dispatch queue holds accident photo keys. It keeps unlinked ciphertext for review and reports its count separately. Verification cannot recover a deleted document key.

## Prepare a dedicated backup host

Use Node.js 24, the locked dependencies from `npm ci`, a dedicated OS user and storage outside the checkout. On Linux, the following example uses a private home directory. Run the key creation once for a new key. You can also point the tool to an existing 32-byte random backup key.

```sh
umask 077
export ROAM_BACKUP_KEY_FILE="$HOME/.roam-secrets/backup.key"
export ROAM_BACKUP_DIR="$HOME/roam-backups"
mkdir -p "$HOME/.roam-secrets" "$ROAM_BACKUP_DIR"
chmod 700 "$HOME/.roam-secrets" "$ROAM_BACKUP_DIR"
( set -C && openssl rand 32 > "$ROAM_BACKUP_KEY_FILE" )
```

Keep a separate protected copy of the key, away from the bundled files. A lost key prevents recovery. Provide the Blob store token through your secret manager as `BLOB_READ_WRITE_TOKEN`. The SDK token may grant write access even though this tool only reads. Do not paste the token into a command, log, crontab or source file.

From the project root, with the three environment variables set, run

```sh
node scripts/backup/cli.mjs capture
```

A successful command prints the verified directory path, timestamp, record counts, sizes and digest. Copy the entire directory to independent encrypted storage. Retain the whole directory together, including `index.enc` and every `object-*.enc`. Copying the index alone loses driver uploads. Capture stages files under a hidden temporary name, checks them and then publishes the directory. Data changing during capture can cause a failure. Retry in a quieter period. A killed process can leave unpublished `.staging-*` files.

## Example daily schedule

A Linux cron example for 02:15 in the scheduler's local time follows. Adjust absolute paths to your service account, Node binary and checkout. Have the secret manager supply a private mode-0600 file at `/home/roam/.roam-secrets/backup.env` containing the three environment variables above, with absolute paths and no shell commands. The key variable holds a file path. Keep the scheduler's token and logs private.

```cron
15 2 * * * umask 077 && cd /opt/roam && /usr/bin/flock -n /home/roam/.roam-secrets/backup.lock /usr/bin/node --env-file=/home/roam/.roam-secrets/backup.env scripts/backup/cli.mjs capture >> /home/roam/.roam-secrets/backup.log 2>&1
```

Monitor nonzero exits, missing daily success records, disk capacity and failed reads. Each snapshot downloads all data, which can incur Blob operation and transfer charges. Private files are processed individually. The migration exporter still holds the dispatch JSON in memory. Size the host accordingly. Apply a retention policy appropriate for financial and identity records, including deleted and revoked documents. Nothing is automatically deleted.

## Verify and rehearse recovery offline

Use a separate private host or isolated encrypted volume with the same Node dependencies. No Blob credentials are needed. Set `ROAM_BACKUP_KEY_FILE` and provide an absolute bundle path. The restore directory must be new and its parent must already exist.

```sh
export ROAM_BACKUP_KEY_FILE="$HOME/.roam-secrets/backup.key"
bundle="/absolute/path/to/roam-verified-directory"
node scripts/backup/cli.mjs verify "$bundle"
node scripts/backup/cli.mjs restore-local "$bundle" /private/rehearsal/roam-restored
```

Verification checks the entire bundle without writing any restored records. Local restore verifies before extraction, refuses to merge with existing files, writes mode-0600 files under the original Blob pathnames and compares every byte after writing. The restored dispatch JSON contains sensitive records, session hashes and document decryption keys. Driver binaries retain their original application encryption. Limit access to the rehearsal directory and securely remove the temporary volume when finished.

For a real recovery, first reconcile the snapshot timestamp with newer trips, wallet entries and transfers. Pause writes before cutover. Review stale sessions, suspended accounts, revoked documents and unlinked objects before exposing any restored service. Load the reviewed tree into an **empty, isolated private store** preserving original paths, private access and no expiration. Restore document binaries and archive pages before accounts and the active queue. Use unique paths without automatic suffixes and prevent overwrites. This tool does not perform that upload. Run a fresh capture against the isolated store, compare the dispatch digest and counts and verify referenced document access. Check rider and driver history, wallet balances, pending transfers and admin access in an isolated deployment. Keep outbound integrations disabled during rehearsal. Only switch the production store after reconciliation and verification, and retain a rollback copy.

Run `node --test tests/backup.test.mjs` for a synthetic, offline exercise of upload, encrypted capture, restore, original document access and failure cases.
