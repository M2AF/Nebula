#!/usr/bin/env bash
set -euo pipefail
umask 077

vm_dir="${XDG_DATA_HOME:-$HOME/.local/share}/nebula/noca-vm"
[[ -f "$vm_dir/guest.qcow2" && -f "$vm_dir/bind-address" ]] || {
  # Nothing to start. A failed stop makes Nebula leave WSL running for whatever else is in it.
  [[ ${1:-start} != stop ]]
  exit
}
cd "$vm_dir"
bind_address=$(cat bind-address)
if [[ ! $bind_address =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
  echo 'Invalid VM bind address.' >&2
  exit 1
fi
exec 9>lifecycle.lock
flock -w 10 9
running() {
  local pid
  # QEMU leaves this directory when it daemonizes, so match its console socket instead of its cwd.
  [[ -f guest.pid ]] && pid=$(cat guest.pid) && [[ $pid =~ ^[1-9][0-9]*$ ]] &&
    [[ $(cat "/proc/$pid/comm" 2>/dev/null) == qemu-system-x86 ]] &&
    [[ $(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null) == *" -vnc unix:$PWD/console/rfb.sock "* ]]
}
# timeout can only run programs, so this is an argument list rather than a function.
# -n keeps ssh from consuming the rest of this script when Nebula pipes it to bash.
guest_ssh=(ssh -n -p 22292 -o BatchMode=yes -o ConnectTimeout=3 -o StrictHostKeyChecking=yes
  -o UserKnownHostsFile=known_hosts -i id_ed25519 "nebula@$bind_address")
# The NOCA sandbox runs in Docker. OpenShell can only start one again that it stopped itself; after a hard
# kill, such as shutting WSL down around it, the sandbox stays in an error state.
export DOCKER_HOST="${DOCKER_HOST:-unix:///var/run/docker.sock}"
noca_cli=$(command -v noca || printf %s "$HOME/.local/bin/noca")
sandbox=nebula-vm
openshell() {
  local cli=("$HOME"/.noca/openshell/*/linux-amd64/openshell)
  timeout 30s "${cli[-1]}" "$@"
}
sandbox_phase() { openshell sandbox get "$sandbox" 2>/dev/null | sed -n 's/^ *Phase: *//p'; }
stop_sandbox() {
  case $(sandbox_phase) in
    Ready) openshell sandbox stop "$sandbox" >/dev/null && [[ $(sandbox_phase) == Stopped ]] ;;
    Stopped | Error) ;;
    *) return 1 ;; # Still changing, or the gateway does not answer: not safe to shut WSL down.
  esac
}
if [[ ${1:-start} == stop ]]; then
  stop_sandbox &
  sandbox_stop=$!
  # A guest that is still booting refuses SSH at first, so keep asking until it powers off.
  while ((SECONDS < 40)); do
    if ! running; then
      # Linux keeps the VM disk cached, which Windows counts as WSL memory. Release just that file.
      dd if=guest.qcow2 iflag=nocache count=0 status=none || true
      wait "$sandbox_stop" && exit 0
      echo 'The NOCA sandbox did not stop.' >&2
      exit 1
    fi
    timeout 4s "${guest_ssh[@]}" sudo -n systemctl poweroff >/dev/null 2>&1 || true
    sleep 1
  done
  echo 'Ubuntu did not finish shutting down.' >&2
  exit 1
fi
# WSL gets a new address each time it starts, but NOCA knows the VM by this one. Keep it on the loopback device.
if [[ $(ip -4 -o address show) != *" $bind_address/"* ]]; then
  /mnt/c/Windows/System32/wsl.exe -d "$WSL_DISTRO_NAME" -u root --exec ip address replace "$bind_address/32" dev lo </dev/null
fi
start_sandbox() {
  # Right after WSL starts, Docker and the OpenShell gateway need a few seconds.
  while ((SECONDS < 60)); do
    case $(sandbox_phase) in
      Ready) return 0 ;;
      Stopped) openshell sandbox start "$sandbox" >/dev/null 2>&1 || true ;;
      Error) return 1 ;;
    esac
    sleep 1
  done
  return 1
}
start_sandbox &
sandbox_start=$!
if ! running; then
  install -d -m 700 console
  qemu-system-x86_64 -name nebula-noca-test -accel kvm -cpu host -smp 4 -m 4096 \
  -drive file=guest.qcow2,if=virtio,format=qcow2 -cdrom seed.iso \
  -netdev "user,id=net0,hostfwd=tcp:$bind_address:22292-:22,hostfwd=tcp:$bind_address:8000-:8000,hostfwd=tcp:$bind_address:8001-:8001,hostfwd=tcp:$bind_address:8002-:8002" \
  -device virtio-net-pci,netdev=net0 -device qemu-xhci -device usb-tablet -vga virtio -display none \
  -vnc "unix:$PWD/console/rfb.sock" -serial file:serial.log -daemonize -pidfile guest.pid 9>&-
fi
# Ready means the desktop is up and NOCA's controllers listen. Their service does not start
# with the guest. Resetting display blanking lets QEMU show the screen; it never unlocks a session.
read -r -d '' guest_ready <<'GUEST' || true
# XFCE's session manager can crash while it logs in, which leaves the login screen. Ubuntu logs in by itself only
# when the display manager starts. A locked desktop still has its session, so it is left alone.
if pgrep -x lightdm-gtk-gre >/dev/null && ! pgrep -u "$(id -u)" -x xfce4-session >/dev/null; then
  sudo -n systemctl restart lightdm
  exit 1
fi
export DISPLAY=:0 XAUTHORITY=$HOME/.Xauthority
xset s reset || exit 1
xset dpms force on || true
# A long task gives the desktop no input while the model thinks, and a dark display shows nothing in Nebula.
xset s off -dpms || true
units=$(systemctl list-unit-files --no-legend 'noca-services-*.service' | cut -d' ' -f1)
[ -n "$units" ] || exit 0
systemctl is-active --quiet $units || sudo -n systemctl start $units || exit 1
[ "$(ss -ltn | grep -cE ':800[0-2] ')" -ge 3 ] || exit 1
# XFCE sometimes starts without its panel, and with it the Applications menu. A second panel exits by itself.
if pgrep -x xfce4-session >/dev/null && ! pgrep -x xfce4-panel >/dev/null; then
  export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus XDG_CURRENT_DESKTOP=XFCE
  setsid -f xfce4-panel >/dev/null 2>&1 </dev/null
fi
GUEST
while ((SECONDS < 90)); do
  if timeout 6s "${guest_ssh[@]}" "$guest_ready" >/dev/null 2>&1; then
    if ! wait "$sandbox_start"; then
      echo 'The NOCA sandbox did not start.' >&2
      exit 1
    fi
    # Stopping the sandbox ends its Lite session.
    timeout 20s "$noca_cli" task session status "$sandbox" -o json 2>/dev/null | grep -q '"ended_at": null' ||
      timeout 30s "$noca_cli" task session start "$sandbox" --force >/dev/null
    exit 0
  fi
  running || break
  sleep 1
done
echo 'Ubuntu did not become ready.' >&2
exit 1
