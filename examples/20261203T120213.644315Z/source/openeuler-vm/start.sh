#!/bin/bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/config.sh"
cd -- "$VM_DIR"
if test -f vm.pid && test -r "/proc/$(cat vm.pid)/cmdline" && grep -aq 'experiment.qcow2' "/proc/$(cat vm.pid)/cmdline"; then
 echo 'Experiment VM already running'; exit 0
fi
required=(qemu-system-x86_64 qemu-img cloud-localds)
if ! test -f "$VM_KEY"; then required+=(ssh-keygen); fi
if ! test -f base.qcow2; then required+=(sha256sum xz); fi
missing=()
for tool in "${required[@]}"; do
 if ! command -v "$tool" >/dev/null; then missing+=("$tool"); fi
done
if (( ${#missing[@]} )); then
 printf 'Missing VM startup tools: %s\n' "${missing[*]}" >&2
 echo 'On Ubuntu, check the qemu-system-x86, qemu-utils, cloud-image-utils, openssh-client and xz-utils packages.' >&2
 exit 2
fi
if ! test -f base.qcow2; then
 if ! test -f verified-image.qcow2.xz; then
  echo "Missing verified openEuler image: $VM_DIR/verified-image.qcow2.xz" >&2
  exit 2
 fi
 if ! printf '%s  %s\n' c6af522d36d659b66da668cc4eb86b032a9cff05a95a0e37505a63e70ed585dc verified-image.qcow2.xz | sha256sum --check --status; then
  echo 'openEuler image SHA256 does not match the official 24.03 LTS archive.' >&2
  exit 2
 fi
 echo 'Preparing the openEuler base disk; first boot can take several minutes.'
 xz -dc verified-image.qcow2.xz > base.qcow2.partial
 mv base.qcow2.partial base.qcow2
fi
test -f experiment.qcow2 || qemu-img create -f qcow2 -F qcow2 -b "$PWD/base.qcow2" experiment.qcow2
mkdir -p "$VM_STATE_DIR"
test -f "${VM_KEY}" || ssh-keygen -q -t ed25519 -N '' -f "${VM_KEY}"
key=$(cat "${VM_KEY}.pub")
cat > user-data <<EOF
#cloud-config
disable_root: false
ssh_pwauth: false
users:
  - name: root
    ssh_authorized_keys:
      - $key
runcmd:
  - [systemctl, enable, --now, sshd]
EOF
printf 'instance-id: proj5-openeuler-01\nlocal-hostname: proj5-openeuler\n' > meta-data
cloud-localds seed.img user-data meta-data
qemu-system-x86_64 -accel tcg,thread=multi -cpu max -smp 2 -m 2048 \
 -drive file=experiment.qcow2,if=virtio,format=qcow2 \
 -drive file=seed.img,if=virtio,format=raw \
 -netdev user,id=n1,hostfwd=tcp:127.0.0.1:${VM_PORT}-:22 -device virtio-net-pci,netdev=n1 \
 -display none -serial file:serial.log -monitor "unix:${VM_STATE_DIR}/monitor.sock,server,nowait" \
 -pidfile vm.pid -daemonize
echo "VM started; SSH forwarded on WSL localhost:$VM_PORT"
