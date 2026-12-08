#!/usr/bin/env bash
# Forced SSH command for the dedicated deployment key. No shell or forwarding.
set -euo pipefail
exec sudo -n -u gravitacia /usr/local/libexec/gravitacia-deploy "${SSH_ORIGINAL_COMMAND:-}"
