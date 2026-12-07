#!/bin/bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/config.sh"
export PYTHONPATH="$WORK_DIR${PYTHONPATH:+:$PYTHONPATH}"
exec python3 -u -m vmobserve.vm_transport --vm-dir "$VM_DIR" --state-dir "$VM_STATE_DIR" \
  --key "$VM_KEY" --port "$VM_PORT" "$@"
