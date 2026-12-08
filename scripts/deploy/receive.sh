#!/usr/bin/env bash
# Installed root-owned as /usr/local/libexec/gravitacia-deploy; runs as gravitacia.
set -euo pipefail
umask 027
export PATH=/usr/bin:/bin

[[ ${1:-} =~ ^deploy\ ([a-f0-9]{40})$ ]] || { echo 'Expected deploy followed by a full commit SHA.' >&2; exit 2; }
sha=${BASH_REMATCH[1]}
base=/srv/gravitacia
current=$base/current
env_file=/etc/gravitacia/app.env
release=
archive=
previous=
stopped=false
activated=false

exec 9>"$base/.deploy.lock"
flock -n 9 || { echo 'Another deployment is running.' >&2; exit 1; }
[[ -L $current && -d $base/shared/uploads && -r $env_file ]] || { echo 'VPS layout is not configured.' >&2; exit 1; }
previous=$(readlink -f "$current")
[[ $previous == "$base/releases/"* ]] || { echo 'Current release is outside the releases directory.' >&2; exit 1; }

ready() {
  for attempt in {1..30}; do
    if curl --fail --silent --max-time 3 http://127.0.0.1:3000/ready >/dev/null; then return 0; fi
    sleep 2
  done
  return 1
}

finish() {
  status=$?
  trap - EXIT
  set +e
  if (( status != 0 )); then
    echo 'Deployment failed.' >&2
    if $activated; then
      ln -s "$previous" "$base/.current-rollback-$$"
      mv -Tf "$base/.current-rollback-$$" "$current"
    fi
    if $stopped; then
      sudo -n /usr/bin/systemctl restart gravitacia.service
      if ready; then echo 'Previous release restored.'; else echo 'Previous release is not ready; operator intervention required.' >&2; fi
    fi
    echo 'Database backup retained. Schema is not rolled back automatically.' >&2
  fi
  [[ -z $archive ]] || rm -f -- "$archive"
  exit "$status"
}
trap finish EXIT

archive=$(mktemp "$base/releases/.incoming.XXXXXX.tar.gz")
cat > "$archive"
[[ $(stat -c %s "$archive") -le 104857600 ]] || { echo 'Release archive exceeds 100 MiB.' >&2; exit 1; }
tar -tzf "$archive" | while IFS= read -r entry; do
  [[ $entry != /* && /$entry/ != */../* ]] || { echo 'Invalid archive path.' >&2; exit 1; }
done
release=$(mktemp -d "$base/releases/${sha:0:12}.XXXXXX")
tar -xzf "$archive" -C "$release" --no-same-owner --no-same-permissions
cd "$release"
[[ -f server.js && -f package-lock.json && -f public/js/app.bundle.js && ! -e .env ]] || { echo 'Incomplete release.' >&2; exit 1; }
[[ $(node -p 'process.versions.node.split(".")[0]') == 22 ]] || { echo 'Node.js 22 is required.' >&2; exit 1; }
# The frontend was built by CI; skip this package's build postinstall on the VPS.
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
ln -s "$env_file" .env
rm -f public/uploads/.gitkeep
rmdir public/uploads
ln -s "$base/shared/uploads" public/uploads
printf '%s\n' "$sha" > .release-sha

backup_dir=$base/backups/$(date -u +%Y%m%dT%H%M%SZ)-${sha:0:12}
install -d -m 700 "$backup_dir"
node scripts/deploy/backup-db.js "$backup_dir/database.dump"
tar -czf "$backup_dir/uploads.tar.gz" -C "$base/shared" uploads

stopped=true
sudo -n /usr/bin/systemctl stop gravitacia.service
node --env-file="$env_file" server/migrate.js up
ln -s "$release" "$base/.current-next-$$"
mv -Tf "$base/.current-next-$$" "$current"
activated=true
sudo -n /usr/bin/systemctl start gravitacia.service
ready || { echo 'Readiness check failed.' >&2; exit 1; }
echo "Deployed $sha successfully."
printf 'Release: %s\nBackup: %s\n' "$release" "$backup_dir"
