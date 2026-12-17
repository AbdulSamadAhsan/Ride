#!/usr/bin/env bash
# Run once on a fresh, dedicated OCI VM. Never point this at an existing volume.
set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
die() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# == 2 && $1 == --format-empty-100gb && $2 =~ ^/dev/oracleoci/oraclevd[b-z]$ ]] ||
  die "Usage: bash format-volume.sh --format-empty-100gb /dev/oracleoci/oraclevdb"
[[ $EUID == 0 ]] || die "Requires root on a new OCI VM."
source /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 ]] || die "Only Ubuntu 24.04 is supported."
[[ ! -d /etc/postgresql ]] || die "Use a fresh VM without PostgreSQL."
mountpoint=/srv/roam-pg
[[ ! -e $mountpoint && ! -L $mountpoint ]] || die "Mount path already exists."
if grep -Fq "$mountpoint" /etc/fstab; then die "Mount already configured."; fi
link=$2
[[ -L $link && -b $link ]] || die "Choose an attached OCI disk with a consistent device path."
disk=$(realpath -e "$link")
identity=$(stat -Lc '%t:%T:%i' "$disk")
size=$(blockdev --getsize64 "$disk")
[[ $size == 107374182400 || $size == 100000000000 ]] || die "Expected a 100 GB block volume."
exec 9<"$disk"
flock -n 9 || die "Disk is locked."
inspect() {
  [[ $(realpath -e "$link") == "$disk" && $(stat -Lc '%t:%T:%i' "$disk") == "$identity" ]] ||
    die "Disk identity changed."
  [[ $(lsblk -dnro TYPE "$disk") == disk && $(blockdev --getro "$disk") == 0 ]] ||
    die "Not a writable whole disk."
  [[ $(lsblk -nro NAME "$disk") == "${disk##*/}" ]] || die "Disk has partitions or dependents."
  local mounts signatures
  mounts=$(lsblk -nro MOUNTPOINTS "$disk")
  signatures=$(wipefs --no-act --noheadings --output TYPE "$disk")
  [[ -z $mounts && -z $signatures ]] || die "Volume has a mount, swap or data signature."
  if compgen -G "/sys/class/block/${disk##*/}/holders/*" >/dev/null; then die "Disk has active holders."; fi
}
inspect
printf 'Checking every byte of %s (%s). This can take several minutes.\n' "$link" "$disk"
cmp --silent --bytes="$size" "$disk" /dev/zero || die "Disk is unreadable or contains data. No format attempted."
inspect
# No force options. Keep the block device locked until the filesystem is created.
mkfs.ext4 -m 1 -L ROAMDATA "$disk"
exec 9<&-
udevadm settle
uuid=$(blkid -p -s UUID -o value "$disk")
[[ $uuid =~ ^[0-9a-f-]{36}$ ]] || die "Missing filesystem UUID."
mkdir -p /srv
mkdir -m 0755 "$mountpoint"
printf 'UUID=%s %s ext4 defaults,nodev,nosuid,noexec,_netdev,nofail 0 2\n' "$uuid" "$mountpoint" >> /etc/fstab
systemctl daemon-reload
mount "$mountpoint"
[[ $(findmnt -nr -M "$mountpoint" -o UUID) == "$uuid" ]] || die "Mount verification failed."
printf '%s\n' "$uuid" > "$mountpoint/.roam-volume"
printf 'Roam volume mounted at %s\n' "$mountpoint"
