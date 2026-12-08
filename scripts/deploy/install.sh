#!/usr/bin/env bash
# One-time installation, run as root from this repository with a deployment PUBLIC key.
set -euo pipefail
[[ $EUID == 0 && $# == 1 ]] || { echo 'Usage: sudo bash scripts/deploy/install.sh /path/to/deploy.pub' >&2; exit 2; }
base=/srv/gravitacia
here=$(cd -- "$(dirname -- "$0")" && pwd)
pub_file=$(readlink -f "$1")
ssh-keygen -lf "$pub_file" >/dev/null
read -r pub < "$pub_file"
[[ $pub == ssh-ed25519\ * ]] || { echo 'An Ed25519 public key is required.' >&2; exit 1; }
[[ $(systemctl show gravitacia.service -p User --value) == gravitacia ]]
[[ $(systemctl show gravitacia.service -p WorkingDirectory --value) == "$base/current" ]]
[[ $(/usr/bin/node -p 'process.versions.node.split(".")[0]') == 22 ]]
[[ -d $base/current && -d $base/shared/uploads && -f /etc/gravitacia/app.env ]]
runuser -u gravitacia -- test -r /etc/gravitacia/app.env
for tool in pg_dump curl flock sudo npm; do command -v "$tool" >/dev/null; done

install -d -o root -g root -m 755 /usr/local/libexec
install -o root -g root -m 755 "$here/receive.sh" /usr/local/libexec/gravitacia-deploy
install -o root -g root -m 755 "$here/entry.sh" /usr/local/libexec/gravitacia-deploy-entry
install -d -o gravitacia -g gravitacia -m 750 "$base/releases"
install -d -o gravitacia -g gravitacia -m 700 "$base/backups"
chown root:gravitacia "$base"
chmod 775 "$base"

if [[ ! -L $base/current ]]; then
  previous=$base/releases/before-actions-$(date -u +%Y%m%dT%H%M%SZ)
  systemctl stop gravitacia.service
  trap 'systemctl start gravitacia.service' EXIT
  mv "$base/current" "$previous"
  ln -s "$previous" "$base/current"
  systemctl start gravitacia.service
  trap - EXIT
fi

if ! id gravitacia-deploy >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash gravitacia-deploy
fi
usermod --lock gravitacia-deploy
deploy_home=$(getent passwd gravitacia-deploy | cut -d: -f6)
[[ $deploy_home == /home/gravitacia-deploy ]]
install -d -o root -g root -m 755 "$deploy_home/.ssh"
printf 'restrict,command="/usr/local/libexec/gravitacia-deploy-entry" %s\n' "$pub" > "$deploy_home/.ssh/authorized_keys"
chown root:root "$deploy_home/.ssh/authorized_keys"
chmod 644 "$deploy_home/.ssh/authorized_keys"

sudoers=$(mktemp)
trap 'rm -f "$sudoers"' EXIT
cat > "$sudoers" <<'SUDOERS'
gravitacia-deploy ALL=(gravitacia) NOPASSWD: /usr/local/libexec/gravitacia-deploy *
gravitacia ALL=(root) NOPASSWD: /usr/bin/systemctl stop gravitacia.service, /usr/bin/systemctl start gravitacia.service, /usr/bin/systemctl restart gravitacia.service
SUDOERS
visudo -cf "$sudoers"
install -o root -g root -m 440 "$sudoers" /etc/sudoers.d/gravitacia-deploy
echo 'Deployment access installed.'
systemctl is-active gravitacia.service
curl --fail --silent --max-time 10 http://127.0.0.1:3000/ready >/dev/null
