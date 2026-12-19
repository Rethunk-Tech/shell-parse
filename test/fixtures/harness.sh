#!/usr/bin/env bash
# Rootless Fedora 45 VM harness (P0.A): gate, node, real and restore VMs with nested
# KVM and swtpm vTPMs. No root, sudo or host units. Usage: scripts/vm/harness help
# shellcheck disable=SC2231,SC2046,SC2016,SC2054,SC2206,SC2207  # qemu option strings carry commas and word-split on purpose
set -euo pipefail
# swtpm and qemu outlive this script, so a caller's flock fd must not reach them or the lock is held until the VM stops.
for fd in /proc/$$/fd/*; do
  fd=${fd##*/}
  if [ "$fd" -gt 2 ] && [ "$fd" -lt 255 ]; then exec {fd}>&-; fi
done

BASE=/var/tmp/bastion-platform-vm
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
CPUS=${VM_CPUS:-4}
MEM=${VM_MEM:-4096}
# VM_IMAGE=fedora44 boots the pinned Fedora 44 cloud image (systemd 259) instead of the default Fedora 45
case ${VM_IMAGE:-} in
  "") IMGSEC=fedora-cloud ;;
  fedora44) IMGSEC=fedora-cloud-44 ;;
  *)
    echo "harness: VM_IMAGE must be fedora44 or unset" >&2
    exit 1
    ;;
esac
SSH_OPTS=(-i "$BASE/id_ed25519" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null
  -o LogLevel=ERROR -o ConnectTimeout=5 -o BatchMode=yes
  # only the harness key: offering an agent's keys first costs each login about 60 ms
  -o IdentitiesOnly=yes -o IdentityAgent=none -o GSSAPIAuthentication=no
  # logins reuse the connection start_mux opens (about 30 ms against 0.2 s), or connect directly until it is up
  # slirp's forward and the client's loopback socket each hold a small write back for a delayed ACK (40 ms) during the
  # handshake; socat with TCP_NODELAY removes the stalls: a login takes about 65 ms against 145 ms
  -o 'ProxyCommand=socat - TCP:%h:%p,nodelay'
  -o ControlMaster=no -o ControlPath="$BASE/run/ssh-%p.ctl")

die() {
  echo "harness: $*" >&2
  exit 1
}
# gate and the node VMs boot the signed UKI through systemd-boot and have the guest agent and data disks;
# restore uses the same UKI path (D29/D82: never GRUB)
VMS="gate node node2 node3 restore"
port() { case $1 in gate) echo 22201 ;; node) echo 22202 ;; restore) echo 22203 ;; node2) echo 22204 ;; node3) echo 22205 ;; *) die "vm must be one of: $VMS" ;; esac }
vmdir() { port "$1" >/dev/null && echo "$BASE/run/$1"; }
# the VMs' second NIC: one L2 segment over loopback multicast (rootless, no host change), static 10.76.0.N per VM (not 10.77.0.0/24: the caps spike's uplink namespace uses it inside the gate VM)
ip2() { case $1 in gate) echo 1 ;; node) echo 2 ;; node2) echo 3 ;; node3) echo 4 ;; restore) echo 5 ;; esac }
# every VM but restore gets a generation id and a guest agent, may resume from a save, and takes its clock from the host
resumable() { [[ $1 != restore ]]; }
vssh() { ssh "${SSH_OPTS[@]}" -p "$(port "$1")" gate@127.0.0.1 "${@:2}"; }
uki_dir() { echo "${THIRD_PARTY_DIR:-$REPO/tmp/third-party}/uki-build/a"; }
# the signed UKI is bastion-<uname -r>.efi (kernel-install's name, which dracut's fips check globs for)
# named by the unsigned build's .uname, as sign-uki.sh does: a UKI left from an older kernel pin is not this one
uki_kver() { objcopy -O binary --only-section=.uname "$(uki_dir)/bastion.unsigned.efi" /dev/stdout 2>/dev/null | tr -d '\0'; }
uki_name() {
  local kver
  kver=$(uki_kver)
  [[ -n $kver && -s $(uki_dir)/bastion-$kver.efi ]] && echo "bastion-$kver.efi"
}
ensure_signed_uki() {
  local d
  d=$(uki_dir)
  "$REPO/scripts/fetch-third-party" kernel-core >/dev/null
  local pin=("${THIRD_PARTY_DIR:-$REPO/tmp/third-party}"/kernel-core/lib/modules/*)
  # rebuild only when the UKI is missing or embeds another kernel than the pin (a pin bump): every signing makes
  # fresh Secure Boot keys, so re-signing a current UKI mid-run would leave the base image and its vars on different keys
  [[ -s $d/bastion-fips.unsigned.addon.efi && $(uki_kver) == "$(basename "${pin[0]}")" ]] || "$REPO/third_party/build-uki.sh"
  [[ -n $(uki_name) && -s $d/systemd-bootx64.efi && -s $d/db.crt ]] || "$REPO/third_party/sign-uki.sh" "$d"
  [[ -n $(uki_name) ]] || die "no signed bastion-<kver>.efi in $d after build and sign"
}
virt_fw_vars() {
  "$REPO/scripts/fetch-third-party" python3-virt-firmware >/dev/null
  local py tp=${THIRD_PARTY_DIR:-$REPO/tmp/third-party}
  py=$(echo "$tp/python3-virt-firmware/usr/lib/python3."*/site-packages)
  PYTHONPATH=$py python3 "$tp/python3-virt-firmware/usr/bin/virt-fw-vars" "$@"
}
enroll_sb_vars() { # $1 = output vars image
  local d in
  d=$(uki_dir)
  ensure_signed_uki
  in=$BASE/ovmf-vars.in
  qemu-img convert -O raw /usr/share/edk2/ovmf/OVMF_VARS_4M.qcow2 "$in"
  virt_fw_vars --input "$in" --output "$1" \
    --set-pk 4e2f0000-0000-4000-8000-000000000001 "$d/pk.crt" \
    --add-kek 4e2f0000-0000-4000-8000-000000000001 "$d/kek.crt" \
    --add-db 4e2f0000-0000-4000-8000-000000000001 "$d/db.crt" \
    --secure-boot >/dev/null
}

fetch_image() { # the pinned, verified image from the fetch-third-party cache
  "$REPO/scripts/fetch-third-party" "$IMGSEC" >/dev/null
  local v u
  v=$(sed -n "/^\[$IMGSEC\]/,/^\$/s/^version = \"\(.*\)\"/\1/p" "$REPO/third_party/manifest.toml")
  u=$(sed -n "/^\[$IMGSEC\]/,/^\$/s/^url = \"\(.*\)\"/\1/p" "$REPO/third_party/manifest.toml")
  IMGPATH=${THIRD_PARTY_DIR:-$REPO/tmp/third-party}/dl/$IMGSEC-$v-${u##*/}
  [[ -s $IMGPATH ]] || die "fetch-third-party left no $IMGPATH"
}

prep_userdata() {
  cat <<UD
#cloud-config
users:
  - name: gate
    sudo: ALL=(ALL) NOPASSWD:ALL
    shell: /bin/bash
    ssh_authorized_keys: [$(cat "$BASE/id_ed25519.pub")]
runcmd:
  - printf R >/dev/virtio-ports/org.bastion.ready
write_files:
  - path: /etc/dnf/libdnf5.conf.d/90-nozchunk.conf
    content: |
      [main]
      zchunk=false
      timeout=15
      minrate=262144
packages: [xfsprogs, rsync, tpm2-tools, e2fsprogs, erofs-utils, iproute-tc, nftables, conntrack-tools, skopeo, fio, gcc, rpm-build, rpm-sign, createrepo_c, gnupg2, iperf3, cryptsetup, bc, python3, python3-pip, npm, cargo, policycoreutils, policycoreutils-python-utils, setools-console, selinux-policy-devel, kryoptic, softhsm, qemu-guest-agent, polkit, chromium, chrony, openssl${VM_PACKAGES:+, ${VM_PACKAGES// /, }}]
UD
}

# the guest writes one line here once sshd is up, or the units that failed
ready_port() { # $1 = vm dir
  echo "-device virtio-serial-pci,id=vs0 -chardev socket,id=ready,path=$1/ready.sock,server=on,wait=off -device virtserialport,bus=vs0.0,chardev=ready,name=org.bastion.ready"
}

UNIT='[Unit]
Description=Bastion harness per-VM setup from systemd credentials
# it needs only its mounts: sysinit, udev and dbus would put about 0.15 s in front of sshd
DefaultDependencies=no
After=local-fs.target
Before=sshd.service
OnFailure=bastion-failed.service
[Service]
Type=oneshot
RemainAfterExit=yes
ImportCredential=bastion.*
ExecStart=/usr/local/sbin/bastion-boot
[Install]
WantedBy=multi-user.target'

# A run that failed mid-setup leaves its prep VM up, holding the prep ssh port.
stop_prep() {
  local f=$BASE/prep/qemu.pid pid
  [[ -s $f ]] || return 0
  pid=$(<"$f")
  [[ $(ps -o comm= -p "$pid" 2>/dev/null) == qemu-system-x86* ]] && kill "$pid"
  return 0
}

# Boots a prep VM from DIR (system.qcow2, seed.iso, vars.qcow2 and the three data disks in it) with ssh on 22209.
prep_vm() { # $1 = dir
  local d=$1
  # -daemonize keeps this shell's fds: a prep lock held by qemu blocks every later run until it stops
  (
    # in a subshell, so the caller keeps its lock until its setup ends
    [[ -n ${lk:-} ]] && exec {lk}>&-
    qemu-system-x86_64 -machine q35,accel=kvm -drive if=pflash,format=qcow2,readonly=on,file=/usr/share/edk2/ovmf/OVMF_CODE_4M.qcow2 \
      -drive if=pflash,format=qcow2,file="$d/vars.qcow2" -nodefaults -cpu host -smp 4 -m 4096 -display none -serial "file:$d/console.log" \
      -drive file="$d/system.qcow2",if=virtio,format=qcow2 -drive file="$d/seed.iso",if=virtio,format=raw,readonly=on \
      -netdev user,id=n0,hostfwd=tcp:127.0.0.1:22209-:22 -device virtio-net-pci,netdev=n0 \
      -drive file="$d/domain.img",if=none,format=raw,id=dd -device virtio-blk-pci,drive=dd,serial=bastion-domain \
      -drive file="$d/command.img",if=none,format=raw,id=dc -device virtio-blk-pci,drive=dc,serial=bastion-command \
      -drive file="$d/tm.img",if=none,format=raw,id=dt -device virtio-blk-pci,drive=dt,serial=bastion-tm \
      -monitor unix:"$d/mon.sock",server,nowait -daemonize -pidfile "$d/qemu.pid" $(ready_port "$d")
  )
}

# The keys depend on VM_PACKAGES, so the pruner recomputes them per recorded set.
pkg_key() {
  (
    declare -f prepare_pkgs prep_vm
    sed -n "/^\[$IMGSEC\]/,/^sha256/p" "$REPO/third_party/manifest.toml"
    prep_userdata
  ) | sha256sum | cut -c1-16
}
base_key() { # $1 = package image path
  (
    declare -f prepare_base
    echo "$1"
    echo "$UNIT"
    cat "$REPO/scripts/vm/guest-boot.sh"
    sha256sum "$(uki_dir)/$(uki_name)" "$(uki_dir)/systemd-bootx64.efi" 2>/dev/null || true
  ) | sha256sum | cut -c1-16
}

# Stage 1: cloud-init and dnf run once into a package image keyed by the cloud image, the package list and this
# function. Edits to the boot setup (guest-boot.sh, UNIT, the masks) do not touch it: prepare_base finishes it.
prepare_pkgs() {
  local key d=$BASE/prep f suffix rc=0 line set=${VM_IMAGE:-f45}-${VM_PACKAGES:-std}
  key=$(pkg_key)
  set=${set// /-}
  PKGIMG=$BASE/pkg-$set-$key.qcow2
  mkdir -p "$BASE/sets"
  printf '%s\n' "${VM_PACKAGES:-}" >"$BASE/sets/$set"
  if [[ ! -s $PKGIMG ]]; then
    fetch_image
    echo "harness: installing packages into the base ($key; once per cloud image and package list)"
    stop_prep
    rm -rf --one-file-system -- /var/tmp/bastion-platform-vm/prep
    mkdir -p "$d"
    qemu-img create -q -f qcow2 -b "$IMGPATH" -F qcow2 "$d/system.qcow2" 20G
    prep_userdata >"$d/user-data"
    printf 'instance-id: prep\nlocal-hostname: bastion\n' >"$d/meta-data"
    cloud-localds "$d/seed.iso" "$d/user-data" "$d/meta-data"
    cp /usr/share/edk2/ovmf/OVMF_VARS_4M.qcow2 "$d/vars.qcow2"
    # empty data disk templates, formatted by the finishing VM; each VM boots fresh copies
    truncate -s 6G "$d/domain.img"
    truncate -s 1G "$d/command.img"
    truncate -s 256M "$d/tm.img"
    prep_vm "$d"
    # cloud-init's last stage reports on the readiness port, after sshd and the packages
    line=$(await_ready "$d" 900) || {
      mon_wait "$d" quit
      die "base image: the prep VM never finished cloud-init ($line), see $d/console.log"
    }
    timeout 600 ssh "${SSH_OPTS[@]}" -p 22209 gate@127.0.0.1 'sudo cloud-init status --wait >/dev/null' || rc=$?
    # Exit 2 is "done, recoverable warnings" (the cloud-init hostname-over-dbus warning on this image).
    [[ $rc -eq 0 || $rc -eq 2 ]] || {
      mon_wait "$d" quit
      die "base image: cloud-init failed (rc $rc), see $d/console.log"
    }
    ssh "${SSH_OPTS[@]}" -p 22209 gate@127.0.0.1 'sudo poweroff' || true
    mon_wait "$d"
    for f in domain command tm; do mv "$d/$f.img" "$PKGIMG.$f.img"; done
    cp "$d/seed.iso" "$PKGIMG.seed.iso"
    cp "$d/vars.qcow2" "$PKGIMG.vars.qcow2"
    qemu-img convert -O qcow2 "$d/system.qcow2" "$PKGIMG.part" && mv "$PKGIMG.part" "$PKGIMG"
    rm -rf --one-file-system -- /var/tmp/bastion-platform-vm/prep
  fi
  # a superseded package image of the same set is dead weight once the new one exists
  for f in "$BASE/pkg-$set"-*; do
    suffix=${f#"$BASE/pkg-$set-"}
    [[ $suffix =~ ^[0-9a-f]{16}(\.|$) && ${suffix:0:16} != "$key" ]] && rm -rf --one-file-system -- "$f"
  done
  touch "$PKGIMG" "$PKGIMG".{seed.iso,vars.qcow2,domain.img,command.img,tm.img}
}

# Stage 2: the boot setup applied over the package image (one short VM boot), keyed by the package image,
# the boot unit and this function. Every VM boots a copy-on-write layer over the result with cloud-init disabled.
prepare_base() {
  local key d=$BASE/prep f line set=${VM_IMAGE:-f45}-${VM_PACKAGES:-std}
  exec {lk}>"$BASE/prep.lock"
  flock "$lk"
  prepare_pkgs
  ensure_signed_uki
  key=$(base_key "$PKGIMG")
  set=${set// /-}
  BASEIMG=$BASE/base-$set-$key.qcow2
  if [[ ! -s $BASEIMG ]]; then
    echo "harness: finishing base image $key (boot setup over the package image)"
    stop_prep
    rm -rf --one-file-system -- /var/tmp/bastion-platform-vm/prep
    mkdir -p "$d"
    qemu-img create -q -f qcow2 -b "$PKGIMG" -F qcow2 "$d/system.qcow2" 20G
    cp "$PKGIMG.seed.iso" "$d/seed.iso"
    cp "$PKGIMG.vars.qcow2" "$d/vars.qcow2"
    for f in domain command tm; do cp --sparse=always "$PKGIMG.$f.img" "$d/$f.img"; done
    prep_vm "$d"
    # the package image's cloud-init already ran, so nothing reports on the readiness port yet: poll ssh
    for _ in $(seq 150); do
      ssh "${SSH_OPTS[@]}" -p 22209 gate@127.0.0.1 true 2>/dev/null && break
      sleep 2
    done
    ssh "${SSH_OPTS[@]}" -p 22209 gate@127.0.0.1 true || {
      mon_wait "$d" quit
      die "base image: the finishing VM never came up, see $d/console.log"
    }
    psh() { ssh "${SSH_OPTS[@]}" -p 22209 gate@127.0.0.1 "$@"; }
    # The UKI embeds the pinned Fedora kernel; its drivers must match on the root filesystem.
    # Fedora drops superseded updates from dl.fedoraproject.org; install the Koji-pinned RPMs from the verified cache.
    "$REPO/scripts/fetch-third-party" kernel-core kernel-modules-core kernel-modules kernel-modules-extra >/dev/null
    local kmod=("${THIRD_PARTY_DIR:-$REPO/tmp/third-party}"/kernel-core/lib/modules/*)
    [[ ${#kmod[@]} == 1 && -f ${kmod[0]}/vmlinuz ]] || die "expected one pinned UKI kernel"
    local krpms=()
    mapfile -t krpms < <("$REPO/scripts/fetch-third-party" --path kernel-core kernel-modules-core kernel-modules kernel-modules-extra | awk -F'\t' '/\.rpm$/ {print $1}')
    [[ ${#krpms[@]} == 4 ]] || die "expected four pinned kernel RPMs"
    psh 'mkdir -p pinned-kmods'
    scp "${SSH_OPTS[@]}" -P 22209 "${krpms[@]}" gate@127.0.0.1:pinned-kmods/
    psh 'sudo dnf -y install pinned-kmods/*.rpm'
    psh 'sudo tee /usr/local/sbin/bastion-boot >/dev/null && sudo chmod 755 /usr/local/sbin/bastion-boot' <"$REPO/scripts/vm/guest-boot.sh"
    echo "$UNIT" | psh 'sudo tee /etc/systemd/system/bastion-boot.service >/dev/null && sudo systemctl enable -q bastion-boot'
    psh 'cd /dev/disk/by-id && sudo mkfs.xfs -q virtio-bastion-domain && sudo mkfs.xfs -q virtio-bastion-command && sudo mkfs.ext4 -q virtio-bastion-tm'
    # Only sshd, journald, udev, dbus, logind, auditd and systemd-resolved are left of Fedora's boot.
    # bastion-boot sets slirp's fixed address (NetworkManager took about 0.6 s through DHCP and a conflict
    # probe). resolved is the TheatreManager resolver (D86); slirp starts as its upstream until guest-checks
    # points it at the test DNS. The rest (oomd, homed, chronyd, sssd, LVM, zram,
    # sysext, and generators for disks, boot loaders and consoles these VMs lack) cost about 0.3 s of boot. The
    # guest agent stays: it sets a resumed VM's clock, and starts only where a VM has its port (gate and node).
    psh 'sudo bash -euo pipefail -s' <<'IN'
systemctl mask -q systemd-binfmt.service NetworkManager.service NetworkManager-wait-online.service \
  systemd-oomd.service systemd-oomd.socket systemd-homed.service systemd-homed-activate.service \
  chronyd.service sssd.service sssd-kcm.socket lvm2-monitor.service dm-event.socket lvm2-lvmpolld.socket \
  rpmdb-rebuild.service selinux-autorelabel-mark.service systemd-pstore.service \
  systemd-vconsole-setup.service systemd-network-generator.service \
  systemd-sysext.service systemd-confext.service dnf-makecache.timer kmsconvt@.service
# udev renaming the NIC while bastion-boot addresses it fails the boot, so it keeps the kernel's name
mkdir -p /etc/systemd/network
ln -sf /dev/null /etc/systemd/network/99-default.link
mkdir -p /etc/systemd/system-generators
for g in cloud-init-generator zram-generator podman-system-generator selinux-autorelabel-generator.sh \
  systemd-gpt-auto-generator systemd-bless-boot-generator systemd-factory-reset-generator \
  systemd-hibernate-resume-generator systemd-cryptsetup-generator systemd-integritysetup-generator \
  systemd-veritysetup-generator systemd-clonesetup-generator systemd-tpm2-generator systemd-ssh-generator \
  systemd-system-update-generator systemd-getty-generator; do
  ln -sf /dev/null "/etc/systemd/system-generators/$g"
done
rm -f /etc/hostname /etc/resolv.conf
mkdir -p /etc/systemd/resolved.conf.d
printf '[Resolve]\nDNS=10.0.2.3\n' >/etc/systemd/resolved.conf.d/slirp.conf
ln -s /run/systemd/resolve/stub-resolv.conf /etc/resolv.conf
restorecon /etc/resolv.conf /etc/systemd/resolved.conf.d/slirp.conf
touch /etc/cloud/cloud-init.disabled
# sshd starts only once bastion-boot succeeded and logins are allowed, so its banner means the VM is ready; the
# gate user's manager starts at boot beside it instead of inside the first login
mkdir -p /etc/systemd/system/sshd.service.d /var/lib/systemd/linger
printf '[Unit]\nRequires=bastion-boot.service\nAfter=systemd-user-sessions.service\nOnFailure=bastion-failed.service\n' >/etc/systemd/system/sshd.service.d/10-bastion.conf
# the harness waits on the readiness port instead of polling: R once sshd listens (it notifies systemd when it
# does) and startup has finished, F when setup or sshd failed (systemd prints which on the console). A save
# taken before startup finishes leaves every resume to finish it, about 0.3 s. Type=exec ends this unit's own
# job before it waits on the others. udev starts the reporter only where a VM has the port
cat >/etc/systemd/system/bastion-ready.service <<'U'
[Unit]
Description=Report to the harness that sshd is up and startup finished
DefaultDependencies=no
Requires=sshd.service
After=sshd.service
[Service]
Type=exec
ExecStart=/bin/sh -c 'systemctl is-system-running --wait >/dev/null; printf R >/dev/virtio-ports/org.bastion.ready'
U
cat >/etc/systemd/system/bastion-failed.service <<'U'
[Unit]
Description=Report a failed boot to the harness
DefaultDependencies=no
Requires=dev-virtio\x2dports-org.bastion.ready.device
After=dev-virtio\x2dports-org.bastion.ready.device
[Service]
Type=oneshot
# the console gets the failed units and their journal before F, so the host's console tail names the cause
ExecStart=/bin/sh -c 'systemctl --no-pager --failed >/dev/console 2>&1; journalctl -b --no-pager -o cat -u bastion-boot.service >/dev/console 2>&1; journalctl -b --no-pager -o cat -p warning -n 40 >/dev/console 2>&1; printf F >/dev/virtio-ports/org.bastion.ready'
U
echo 'SUBSYSTEM=="virtio-ports", ATTR{name}=="org.bastion.ready", TAG+="systemd", ENV{SYSTEMD_WANTS}+="bastion-ready.service"' >/etc/udev/rules.d/90-bastion-ready.rules
restorecon /etc/systemd/system/bastion-ready.service /etc/systemd/system/bastion-failed.service /etc/udev/rules.d/90-bastion-ready.rules
mkdir -p /etc/modules-load.d
printf '%s\n' vhost_net vhost_vsock tun uhid fuse overlay dm_mod dm_crypt nbd virtiofs 9pnet_virtio >/etc/modules-load.d/bastion.conf
restorecon /etc/modules-load.d/bastion.conf
touch /var/lib/systemd/linger/gate
restorecon -R /etc/systemd/system/sshd.service.d /var/lib/systemd/linger
IN
    # every harness connection reaches sshd from slirp's 10.0.2.2, so one login refused during boot would
    # lock the harness out under OpenSSH's per-source penalties
    psh 'echo "PerSourcePenalties no" | sudo tee /etc/ssh/sshd_config.d/10-bastion.conf >/dev/null'
    # every fstab mount waits for udev to announce its device, so /var and /home move into the root subvolume
    # (reflinked where btrfs allows), the root (already mounted by the kernel) skips fsck, and /boot and the
    # ESP stay unmounted until the vTPM spike mounts them (an automount ESP inside /boot mounts /boot at boot)
    psh 'sudo bash -euo pipefail -s' <<'IN'
mount -o subvolid=5 "$(findmnt -no SOURCE / | sed 's/\[.*//')" /mnt
cp -a --reflink=auto /mnt/var/. /mnt/root/var/
cp -a --reflink=auto /mnt/home/. /mnt/root/home/
umount /mnt
awk '$2 == "/" { $6 = 0; print } $2 ~ /^\/boot/ { $4 = $4 ",noauto"; print }' /etc/fstab >/etc/fstab.new && mv /etc/fstab.new /etc/fstab && restorecon /etc/fstab
IN
    psh 'mkdir -p uki-esp'
    scp "${SSH_OPTS[@]}" -P 22209 \
      "$(uki_dir)/$(uki_name)" "$(uki_dir)/systemd-bootx64.efi" \
      "$(uki_dir)/bastion-policy-a.pub" "$(uki_dir)/bastion-policy-b.pub" \
      "$(uki_dir)/bastion-policy-a.sig" "$(uki_dir)/bastion-policy-b.sig" \
      gate@127.0.0.1:uki-esp/
    psh 'sudo bash -euo pipefail -s' <<'IN'
src=$(findmnt -no SOURCE /)
src=${src%%[*}
disk=/dev/$(lsblk -ndo pkname "$src")
part=$(lsblk -ndo PARTN "$src")
# gpt-auto mounts the root partition's default subvolume, and Fedora's root is the "root" subvolume, not the top level
btrfs subvolume set-default /
sfdisk --part-type "$disk" "$part" 4f68bce3-e8cd-4db1-96e7-fbcaf984b709
mkdir -p /boot/efi
esp=$(awk '$2 == "/boot/efi" { print $1 }' /etc/fstab)
mount "$esp" /boot/efi
rm -rf /boot/efi/EFI/fedora /boot/efi/EFI/redhat
rm -f /boot/efi/EFI/BOOT/grubx64.efi /boot/efi/EFI/BOOT/BOOTX64.EFI /boot/efi/EFI/BOOT/mmx64.efi
mkdir -p /boot/efi/EFI/BOOT /boot/efi/EFI/Linux /boot/efi/EFI/systemd
install -m0644 /home/gate/uki-esp/systemd-bootx64.efi /boot/efi/EFI/BOOT/BOOTX64.EFI
install -m0644 /home/gate/uki-esp/systemd-bootx64.efi /boot/efi/EFI/systemd/systemd-bootx64.efi
install -m0644 /home/gate/uki-esp/bastion-[0-9]*.efi /boot/efi/EFI/Linux/
install -m0644 /home/gate/uki-esp/bastion-policy-a.pub /home/gate/uki-esp/bastion-policy-b.pub \
  /home/gate/uki-esp/bastion-policy-a.sig /home/gate/uki-esp/bastion-policy-b.sig /boot/efi/EFI/Linux/
sync
umount /boot/efi
IN
    # with no initramfs the root is named by PARTUUID, which the kernel resolves itself (root=UUID= needs udev)
    # quiet: printing the boot log through the emulated UART costs about 1.2 s. The tty values stop systemd
    # querying the serial console for its type and size, which waits 333 ms per query for a reply. The mount
    # burst (an environment variable for PID 1) lifts systemd's 5 mount events a second limit, which early
    # boot exceeds, after which PID 1 ignores the mount table for a second
    psh 'echo "$(sed "s/^BOOT_IMAGE=[^ ]* //; s/root=UUID=[^ ]*/root=PARTUUID=$(findmnt -no PARTUUID /)/" /proc/cmdline) rw rootfstype=btrfs quiet systemd.tty.term.console=vt220 systemd.tty.rows.console=24 systemd.tty.columns.console=80 SYSTEMD_DEFAULT_MOUNT_RATE_LIMIT_BURST=100"' >"$BASEIMG.cmdline"
    {
      psh 'rpm -qa | sort'
      swtpm --version | head -1
      qemu-system-x86_64 --version | head -1
    } >"$BASEIMG.versions"
    # one base serves every VM, so none may share an identity: an empty machine-id, no ssh host keys and no
    # credential host key make the first boot of each VM generate its own (a saved VM keeps them)
    psh 'sudo truncate -s0 /etc/machine-id && sudo rm -f /etc/ssh/ssh_host_* /var/lib/systemd/credential.secret'
    psh 'sudo poweroff' || true
    mon_wait "$d"
    for disk in domain command tm; do mv "$d/$disk.img" "$BASEIMG.$disk.img"; done
    qemu-img convert -O qcow2 "$d/system.qcow2" "$BASEIMG.part" && mv "$BASEIMG.part" "$BASEIMG"
    enroll_sb_vars "$BASEIMG.sbvars"
    rm -rf --one-file-system -- /var/tmp/bastion-platform-vm/prep
  fi
  # a superseded base of the same package set (and its saves) is dead weight once the new one exists
  local f suffix
  for f in "$BASE/base-$set"-*; do
    suffix=${f#"$BASE/base-$set-"}
    [[ $suffix =~ ^[0-9a-f]{16}(\.|$) && ${suffix:0:16} != "$key" ]] && rm -rf --one-file-system -- "$f"
  done
  # every boot marks its base as used, so superseded bases (about 2 GB each) age out after a week (sweep_old)
  [[ -s $BASEIMG.sbvars ]] || enroll_sb_vars "$BASEIMG.sbvars"
  touch "$BASEIMG" "$BASEIMG".{cmdline,domain.img,command.img,tm.img,sbvars}
  exec {lk}>&-
}

# VM_TPM=0 starts a VM without a vTPM
tpm_on() { [[ ${VM_TPM:-1} != 0 ]]; }

stop_swtpm() { # $1 = vm dir
  ! tpm_on || swtpm_ioctl -s --unix "$1/swtpm.sock"
}

# real boots the node VM then installs RPMs and starts vault + theatre-manager.
# node-novtpm is S1.J's second node (node2) with no vTPM (D92 no-index).
boot_name() { case $1 in real) echo node ;; node-novtpm) echo node2 ;; *) echo "$1" ;; esac }

cmd_up() { # up VM
  local want=$1 vm d tool
  vm=$(boot_name "$want")
  [[ $want != node-novtpm ]] || VM_TPM=0
  d=$(vmdir "$vm")
  for tool in qemu-system-x86_64 swtpm swtpm_setup swtpm_ioctl cloud-localds qemu-img flock socat rsync ssh; do
    command -v "$tool" >/dev/null || die "missing tool $tool"
  done
  [[ -w /dev/kvm ]] || die "/dev/kvm not writable"
  [[ -s $BASE/id_ed25519 ]] || ssh-keygen -q -t ed25519 -N '' -f "$BASE/id_ed25519"
  mkdir -p "$BASE/run"
  # the atomic claim, before the minutes prepare_base can take: a second up of this VM stops here, and an up that
  # fails after it tears down only what it started
  mkdir "$d" 2>/dev/null || die "$vm is up or starting; run down $vm"
  # expanded now: an exit from a nested function runs the trap after this local is gone
  # shellcheck disable=SC2064
  trap "cmd_down '$want' >/dev/null" EXIT
  up_vm "$vm" "$d" "$want"
  [[ $want != real ]] || provision_real "$vm"
  [[ $want != gate ]] || install_gate_vmm_rpms
  trap - EXIT
}

# D103 disc images, one 2048-byte sector each, zero-padded like a raw read of a burned disc.
# good = list + blob records; bad = one record of an unknown kind (99).
make_media_images() { # $1 = vm dir
  local d=$1
  rec() { printf "%b" "$(printf '\\x%02x\\x%02x\\x%02x' "$1" $(($2 >> 8)) $(($2 & 255)))"; }
  {
    printf 'BSTM\x01'
    rec 1 17
    printf 'gate-result aa bb'
    rec 2 3
    printf hdr
  } >"$d/disc-good.img"
  truncate -s 2048 "$d/disc-good.img"
  {
    printf 'BSTM\x01'
    rec 99 1
    printf x
  } >"$d/disc-bad.img"
  truncate -s 2048 "$d/disc-bad.img"
  truncate -s 1M "$d/usb-storage.img"
}

# the release-check tooling subcommands, static, for the gate VM (no compiler there)
build_release_check_musl() {
  local tgt=$REPO/target/x86_64-unknown-linux-musl/release
  (cd "$REPO" && scripts/worktree-seed)
  PATH="$("$REPO/scripts/pinned-rust"):$REPO/tmp/third-party/bin:$PATH"
  export PATH
  "$REPO/scripts/fetch-third-party" zig cargo-zigbuild go cmake >/dev/null
  export CMAKE_TOOLCHAIN_FILE_x86_64_unknown_linux_musl="$REPO/scripts/zig-fips-x86_64.cmake"
  AWS_LC_FIPS_SYS_SYSTEM_DIR_x86_64_unknown_linux_musl=$("$REPO/scripts/fips-prefix" x86_64)
  export AWS_LC_FIPS_SYS_SYSTEM_DIR_x86_64_unknown_linux_musl
  (cd "$REPO" && nice -n 19 env CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-8}" cargo zigbuild --locked --release \
    -p bastion-release-check --bin bastion-release-check --target x86_64-unknown-linux-musl) ||
    die "cargo zigbuild bastion-release-check failed"
  [[ -x $tgt/bastion-release-check ]] || die "bastion-release-check missing after zigbuild"
}

cmd_run_signer_media() { # opt-in D103 media check; parent: VM_MEDIA=1 up gate (not scripts/gate-vm)
  vssh gate true || die "gate VM not up; run: VM_MEDIA=1 $0 up gate"
  local rsh=ssh o
  for o in "${SSH_OPTS[@]}" -p "$(port gate)"; do rsh+=" '$o'"; done
  build_release_check_musl
  sync_repo gate
  vssh gate mkdir -p vm-bins
  rsync -a -e "$rsh" "$REPO/target/x86_64-unknown-linux-musl/release/bastion-release-check" gate@127.0.0.1:vm-bins/
  vssh gate 'sudo env REL="$HOME/vm-bins/bastion-release-check" bash repo/scripts/vm/signer-media-probe.sh'
}

up_vm() { # $1 = vm, $2 = its claimed dir, $3 = requested mode
  local vm=$1 d=$2 want=$3 p t0=${EPOCHREALTIME/./} line
  p=$(port "$vm")
  mkdir -p "$d/tpm"
  prepare_base
  local disks=() disk
  disks=(-drive file="$d/domain.img",if=none,format=raw,cache=none,aio=io_uring,id=dd -device virtio-blk-pci,drive=dd,serial=bastion-domain
    -drive file="$d/command.img",if=none,format=raw,cache=none,aio=io_uring,id=dc -device virtio-blk-pci,drive=dc,serial=bastion-command
    -drive file="$d/tm.img",if=none,format=raw,cache=none,aio=io_uring,id=dt -device virtio-blk-pci,drive=dt,serial=bastion-tm)
  local n=0 size
  for size in ${VM_SCRATCH:-}; do # sparse files in the VM dir, removed with it at down
    n=$((n + 1))
    truncate -s "$size" "$d/scratch$n.img"
    disks+=(-drive file="$d/scratch$n.img",if=none,format=raw,cache=none,aio=io_uring,id=ds$n -device virtio-blk-pci,drive=ds$n,serial=bastion-scratch$n)
  done
  if [[ -n ${VM_MEDIA:-} ]]; then # opt-in D103 stand-ins: virtual discs and USB devices the guest kernel enumerates
    make_media_images "$d"
    disks+=(-device virtio-scsi-pci,id=scsi0
      -drive file="$d/disc-good.img",if=none,format=raw,readonly=on,id=cdg -device scsi-cd,bus=scsi0.0,scsi-id=0,drive=cdg,vendor=BASTION,product=BSTMGOOD
      -drive file="$d/disc-bad.img",if=none,format=raw,readonly=on,id=cdb -device scsi-cd,bus=scsi0.0,scsi-id=1,drive=cdb,vendor=BASTION,product=BSTMBAD
      -device qemu-xhci,id=xhci
      -drive file="$d/usb-storage.img",if=none,format=raw,id=usbd -device usb-storage,bus=xhci.0,drive=usbd
      -device usb-ccid,bus=xhci.0)
  fi
  if resumable "$vm"; then
    # a resumed VM reseeds its RNG from a fresh generation id, and its guest agent takes the host's clock
    disks+=(-device vmgenid -chardev socket,id=qga,path="$d/qga.sock",server=on,wait=off
      -device virtserialport,bus=vs0.0,chardev=qga,name=org.qemu.guest_agent.0)
  fi
  # every Fedora R1 VM boots the signed UKI through systemd-boot under OVMF Secure Boot (D29, D82)
  local net=10.0.2.15/24,10.0.2.2 # qemu option values escape a comma as two (the SMBIOS copy below)
  local n2 net2
  n2=$(ip2 "$vm")
  net2=10.76.0.$n2/24
  local boot=(-smbios "type=11,value=io.systemd.credential:bastion.hostname=$vm" -smbios "type=11,value=io.systemd.credential:bastion.net2=$net2" -smbios "type=11,value=io.systemd.credential:bastion.net=${net/,/,,}"
    -smbios "type=11,value=io.systemd.credential:bastion.disks=1")
  local mem=$MEM
  if [[ $want == real ]]; then
    boot+=(-smbios "type=11,value=io.systemd.credential:bastion.real=1")
    # TheatreManager admits a start only with 3153 MiB available (guest, VMM overhead, theatre's cap),
    # and MemAvailable dips about 600 MiB as a mission tears down, so 4 GiB refuses the next start
    [[ -n ${VM_MEM:-} ]] || mem=6144
  fi
  cp "$BASEIMG.sbvars" "$d/vars.fd"
  local fw=(-drive if=pflash,format=qcow2,readonly=on,file=/usr/share/edk2/ovmf/OVMF_CODE_4M.secboot.qcow2
    -drive if=pflash,format=raw,file="$d/vars.fd")
  # sata=off: the kernel otherwise waits about 0.27 s for links on q35's empty AHCI ports
  local q=(-name "bastion-$vm" -machine q35,accel=kvm,sata=off,smbus=off "${fw[@]}" -nodefaults "${boot[@]}" -cpu "${VM_CPU:-host}" -smp "$CPUS" -m "$mem"
    -display none -serial "file:$d/console.log" -monitor unix:"$d/mon.sock",server,nowait -daemonize -pidfile "$d/qemu.pid"
    -qmp unix:"$d/qmp.sock",server=on,wait=off $(ready_port "$d")
    -drive file="$d/system.qcow2",if=virtio,format=qcow2
    -netdev user,id=n0,hostfwd=tcp:127.0.0.1:"$p"-:22 -device virtio-net-pci,netdev=n0,romfile=
    -netdev socket,id=n1,mcast=230.77.0.1:22210,localaddr=127.0.0.1 -device virtio-net-pci,netdev=n1,mac=52:54:00:77:00:0$n2,romfile=
    "${disks[@]}")
  tpm_on && q+=(-chardev socket,id=tpm0,path="$d/swtpm.sock" -tpmdev emulator,id=tpm0,chardev=tpm0 -device tpm-crb,tpmdev=tpm0)
  # gate and node resume a copy of a VM saved just after its first boot, keyed by everything that shapes it.
  # A copied TPM state boots cold, since the saved VM carries a TPM state of its own
  local snap=
  if resumable "$vm" && [[ $want != real && -z ${TPM_STATE_FROM:-} ]]; then
    snap=$BASEIMG.snap-$vm-$( (
      printf '%s\n' "${q[@]}"
      stat -c %Y "$(command -v qemu-system-x86_64)"
      swtpm --version
      declare -f save_vm qmp mig_caps
    ) | sha256sum | cut -c1-16)
  fi
  if [[ -n $snap && -s $snap.mig ]]; then
    for disk in system.qcow2 domain.img command.img tm.img; do cp --reflink=auto --sparse=always "$snap.$disk" "$d/$disk"; done
    [[ -s $snap.vars ]] && cp --reflink=auto "$snap.vars" "$d/vars.fd"
    tpm_on && start_swtpm "$d" # its state arrives with the saved VM
    touch "$snap".*
    qemu-system-x86_64 "${q[@]}" -incoming defer 2>>"$d/qemu.err" || {
      stop_swtpm "$d"
      die "$vm: qemu did not start"
    }
    echo "$vm: qemu pid $(cat "$d/qemu.pid"), swtpm pid $(cat "$d/swtpm.pid" 2>/dev/null || echo none), ssh port $p (resumed)"
    {
      mig_caps
      echo "migrate_incoming file:$snap.mig"
    } | socat -t 0 - "UNIX-CONNECT:$d/mon.sock" >/dev/null
    # the save was taken with sshd listening, so a guest that answers its agent is ready
    set_clock "$d"
    up_in "$vm" "$t0"
    start_mux "$p"
    verify_up "$vm" "$d" "$p"
    sweep_old
    return
  fi
  qemu-img create -q -f qcow2 -b "$BASEIMG" -F qcow2 "$d/system.qcow2" 20G
  if ! tpm_on; then
    :
  elif [[ -n ${TPM_STATE_FROM:-} ]]; then # e.g. the gate VM's tpm dir, so its sealed credentials load
    [[ -d $TPM_STATE_FROM ]] || die "TPM_STATE_FROM is not a directory"
    cp -a "$TPM_STATE_FROM/." "$d/tpm/"
  else
    swtpm_setup --tpm2 --tpm-state "$d/tpm" --pcr-banks sha256 --config /dev/null >"$d/swtpm-setup.log" 2>&1 ||
      {
        cat "$d/swtpm-setup.log" >&2
        die "swtpm_setup failed"
      }
  fi
  tpm_on && start_swtpm "$d"
  for disk in domain command tm; do cp --sparse=always "$BASEIMG.$disk.img" "$d/$disk.img"; done
  qemu-system-x86_64 "${q[@]}" 2>>"$d/qemu.err" || {
    stop_swtpm "$d"
    die "$vm: qemu did not start"
  }
  echo "$vm: qemu pid $(cat "$d/qemu.pid"), swtpm pid $(cat "$d/swtpm.pid" 2>/dev/null || echo none), ssh port $p"
  line=$(await_ready "$d" 600) || {
    # down removes $d, so show the boot here
    tail -100 "$d/console.log" >&2
    die "$vm: $line"
  }
  # a cold boot's clock stands at systemd's epoch: these VMs have no RTC and chronyd is masked
  ! resumable "$vm" || set_clock "$d"
  up_in "$vm" "$t0"
  [[ -z $snap ]] || save_vm "$d" "$snap"
  start_mux "$p"
  verify_up "$vm" "$d" "$p"
  sweep_old
}

# An up that reports success must leave qemu running and sshd answering: a VM that died after its save or resume
# otherwise surfaces only as a refused connection in a later run
verify_up() { # $1 = vm, $2 = vm dir, $3 = ssh port
  local pid
  pid=$(cat "$2/qemu.pid" 2>/dev/null) || pid=
  if [[ -z $pid ]] || ! kill -0 "$pid" 2>/dev/null; then
    echo "--- $1: qemu exited; its output:" >&2
    cat "$2/qemu.err" >&2 2>/dev/null
    tail -20 "$2/console.log" >&2
    die "$1: qemu is not running after up"
  fi
  vssh "$1" true || {
    tail -20 "$2/console.log" >&2
    die "$1: ssh does not answer after up (console: $2/console.log)"
  }
}

# Deletes bases and saves unused for a week, once the VM is up so the sweep costs its boot nothing.
# Every up touches what it uses before booting, and a save only when resumed, so nothing in use is that old
sweep_old() {
  find /var/tmp/bastion-platform-vm -maxdepth 1 -name 'base-*' -mtime +7 -delete
  prune_images
}

# Removes base-/pkg- images whose key no current harness code produces for their recorded package set.
prune_images() {
  local sf set pk bk f name suffix IMGSEC
  [[ -d $BASE/sets ]] || return 0
  for sf in "$BASE"/sets/*; do
    [[ -f $sf ]] || continue
    set=$(basename "$sf")
    case $set in
      f45-*) IMGSEC=fedora-cloud ;;
      fedora44-*) IMGSEC=fedora-cloud-44 ;;
      *) continue ;;
    esac
    pk=$(VM_PACKAGES=$(<"$sf") pkg_key)
    bk=$(VM_PACKAGES=$(<"$sf") base_key "$BASE/pkg-$set-$pk.qcow2")
    for f in "$BASE/pkg-$set"-* "$BASE/base-$set"-*; do
      [[ -e $f ]] || continue
      name=$(basename "$f")
      suffix=${name#*"$set-"}
      [[ $suffix =~ ^[0-9a-f]{16}(\.|$) ]] || continue
      case $name in
        pkg-*) [[ ${suffix:0:16} == "$pk" ]] || rm -rf --one-file-system -- "$f" ;;
        base-*) [[ ${suffix:0:16} == "$bk" ]] || rm -rf --one-file-system -- "$f" ;;
      esac
    done
  done
}

# Opens the VM's shared ssh connection, after any save so the saved guest holds no session. ssh -f returns once the
# connection is authenticated, so the caller's first login finds it instead of racing it (a login that raced it
# failed on the half-open control socket or paid a handshake of its own). It ends when qemu does, and its output
# goes nowhere so it never holds a caller's pipe open
start_mux() { # $1 = ssh port
  # ahead of SSH_OPTS: ssh keeps the first value given for an option
  ssh -o ControlMaster=yes -o ControlPersist=yes "${SSH_OPTS[@]}" -fN -p "$1" gate@127.0.0.1 </dev/null >/dev/null 2>&1
}

start_swtpm() { # $1 = vm dir
  swtpm socket --tpm2 --tpmstate dir="$1/tpm" --ctrl type=unixio,path="$1/swtpm.sock" \
    --daemon --terminate --pid file="$1/swtpm.pid" --log file="$1/swtpm.log"
}

# A resumed guest's clock stands where it was saved. Its agent answers a sync once the guest runs, then sets the
# host's time. These VMs have no RTC, so the hwclock the agent runs afterwards fails at once, and that error is
# the expected reply
set_clock() { # $1 = vm dir
  local r w
  coproc QGA { socat - "UNIX-CONNECT:$1/qga.sock"; }
  echo '{"execute":"guest-sync","arguments":{"id":1}}' >&"${QGA[1]}"
  read -r -t 30 r <&"${QGA[0]}" || die "the resumed VM's guest agent did not answer ($1)"
  printf '{"execute":"guest-set-time","arguments":{"time":%s000}}\n' "${EPOCHREALTIME/./}" >&"${QGA[1]}"
  read -r -t 5 r <&"${QGA[0]}" || r=
  [[ $r == '{"return": {}}' || $r == *'failed to set hardware clock'* ]] || die "setting the resumed VM's clock failed: $r"
  w=${QGA[1]}
  exec {w}>&-
  wait "$QGA_PID" || true
}

# a saved VM keeps each RAM page at a fixed offset, which threads load in parallel: about 55 ms against 140 ms
# for the sequential stream
mig_caps() {
  printf '%s\n' "migrate_set_capability mapped-ram on" "migrate_set_capability multifd on" "migrate_set_parameter multifd-channels 8"
}

qmp() { # $1 = command JSON, or none to await an event; reads to the reply, failing on an error or a failed migration
  local r
  [[ -z $1 ]] || echo "$1" >&"${QMP[1]}"
  while read -r -t 120 r <&"${QMP[0]}"; do
    case $r in
      *'"error"'* | *'"status": "failed"'* | *'"status": "cancelled"'*) die "qemu: $r" ;;
      *'"return"'* | *'"status": "completed"'*) return 0 ;;
    esac
  done
  die "qemu sent no reply in 120 s"
}

# Saves the freshly booted VM, memory and disks at the same instant, while it keeps running for this up
save_vm() { # $1 = vm dir, $2 = snapshot prefix
  local d=$1 s=$2 r w f
  # the agent's port stays connected through the save: a resumed agent then answers at once, where a fresh
  # connection costs it about 0.1 s
  coproc QGA { socat - "UNIX-CONNECT:$d/qga.sock"; }
  echo '{"execute":"guest-sync","arguments":{"id":1}}' >&"${QGA[1]}"
  read -r -t 30 r <&"${QGA[0]}" || die "the booted VM's guest agent did not answer ($d)"
  coproc QMP { socat - "UNIX-CONNECT:$d/qmp.sock"; }
  qmp '{"execute":"qmp_capabilities"}'
  qmp '{"execute":"migrate-set-capabilities","arguments":{"capabilities":[{"capability":"mapped-ram","state":true},{"capability":"multifd","state":true},{"capability":"events","state":true}]}}'
  # qemu caps a migration at 128 MiB/s by default, which held the save to about 1.5 s against 0.1 to 0.2 s
  qmp '{"execute":"migrate-set-parameters","arguments":{"multifd-channels":8,"max-bandwidth":0}}'
  qmp "{\"execute\":\"migrate\",\"arguments\":{\"uri\":\"file:$s.mig.part\"}}"
  qmp '' # the completed migration event
  for f in system.qcow2 domain.img command.img tm.img; do cp --reflink=auto --sparse=always "$d/$f" "$s.$f"; done
  cp --reflink=auto "$d/vars.fd" "$s.vars"
  mv "$s.mig.part" "$s.mig"
  qmp '{"execute":"cont"}'
  for w in "${QMP[1]}" "${QGA[1]}"; do exec {w}>&-; done
  wait "$QMP_PID" "$QGA_PID" || true
  echo "$(basename "$d"): saved for resuming"
}

# Blocks on the VM's readiness port for the guest's one-byte report, printing why the VM is not ready otherwise.
# The socket exists once qemu returns and the guest writes nothing before its userspace, so the host is
# connected before the report
await_ready() { # $1 = vm dir, $2 = timeout in seconds
  local r
  r=$(timeout "$2" socat -u "UNIX-CONNECT:$1/ready.sock,readbytes=1" - 2>/dev/null) || true
  case $r in
    R) return 0 ;;
    F) echo "boot failed: $(grep -a 'FAILED' "$1/console.log" | head -4 | tr '\r\n' '  ')" ;;
    *) echo "no readiness report in $2 s, or qemu exited" ;;
  esac
  return 1
}

up_in() { # $1 = vm, $2 = start in microseconds
  local t=$(((${EPOCHREALTIME/./} - $2) / 10000))
  printf '%s: up in %d.%02ds\n' "$1" $((t / 100)) $((t % 100))
}

# walk.c is built static on the host with the pinned zig: the guest has no compiler
build_walk() {
  local zig=$REPO/tmp/third-party/bin/zig
  [[ -x $zig ]] || "$REPO/scripts/fetch-third-party" zig >/dev/null || die "cannot fetch the pinned zig"
  mkdir -p "$REPO/tmp"
  export ZIG_LOCAL_CACHE_DIR=${ZIG_LOCAL_CACHE_DIR:-$REPO/tmp/zig-cache}
  export ZIG_GLOBAL_CACHE_DIR=${ZIG_GLOBAL_CACHE_DIR:-$REPO/tmp/zig-global}
  "$zig" cc -target x86_64-linux-musl -O2 -Wall -o "$REPO/tmp/walk-static" "$REPO/spikes/mounts/walk.c" -lpthread || die "walk.c build failed"
}

# the gate-VM probes run host builds: the bastion CLI, the console, the test-domain writer and the PKCS#11 tests
build_vm_bins() {
  local out=$REPO/tmp/vm-bins exe
  PATH="$("$REPO/scripts/pinned-rust"):$PATH"
  export PATH
  (cd "$REPO" && nice -n 19 cargo build --locked -p bastion-cli --bin bastion -p bastion-console --bin bastion-console \
    -p bastion-testkit --bin write-test-domain --bin test-dns --bin test-registries --bin test-forge --bin test-dual-name --bin adversarial-gateway \
    --bin mission-ca-proxy-probe --bin sign-unpermitted-browser-leaves --bin hostile-theatre \
    --bin hostile-journal-submitter --bin withholding-tm \
    -p bastion-command --bin bastion-command \
    -p bastion-gateway --bin bastion-gateway \
    -p bastion-vault --bin bastion-vault \
    -p bastion-vault-seal --bin bastion-vault-seal \
    --features bastion-testkit/test-certs,bastion-testkit/mission-ca-probe,bastion-vault-seal/test-tpm-allow \
    -p bastion-disk --bin bastion-disk) ||
    die "cargo build for vm-bins failed"
  exe=$(cd "$REPO" && nice -n 19 cargo test --locked -p bastion-pkcs11 --lib --no-run --message-format=json |
    jq -r 'select(.reason == "compiler-artifact" and .executable != null) | .executable' | tail -n 1)
  [[ -x $exe ]] || die "bastion-pkcs11 test binary missing after build"
  tmexe=$(cd "$REPO" && nice -n 19 cargo test --locked -p bastion-theatre-manager --lib --no-run --message-format=json |
    jq -r 'select(.reason == "compiler-artifact" and .executable != null) | .executable' | tail -n 1)
  [[ -x $tmexe ]] || die "bastion-theatre-manager test binary missing after build"
  mkdir -p "$out"
  cp -f "$REPO/target/debug/bastion" "$REPO/target/debug/bastion-console" "$REPO/target/debug/write-test-domain" \
    "$REPO/target/debug/test-dns" "$REPO/target/debug/test-registries" "$REPO/target/debug/test-forge" "$REPO/target/debug/test-dual-name" "$REPO/target/debug/adversarial-gateway" \
    "$REPO/target/debug/mission-ca-proxy-probe" "$REPO/target/debug/sign-unpermitted-browser-leaves" \
    "$REPO/target/debug/hostile-theatre" "$REPO/target/debug/hostile-journal-submitter" \
    "$REPO/target/debug/withholding-tm" \
    "$REPO/target/debug/bastion-command" "$REPO/target/debug/bastion-gateway" \
    "$REPO/target/debug/bastion-vault" "$REPO/target/debug/bastion-vault-seal" \
    "$REPO/target/debug/bastion-disk" "$out/"
  cp -f "$exe" "$out/pkcs11-tests"
  cp -f "$tmexe" "$out/theatre-manager-tests"
}

push_vm_bins() { # $1 = vm
  local rsh=ssh o
  build_vm_bins
  for o in "${SSH_OPTS[@]}" -p "$(port "$1")"; do rsh+=" '$o'"; done
  rsync -a -e "$rsh" "$REPO/tmp/vm-bins/" gate@127.0.0.1:vm-bins/
}

cmd_run_remove_device() { # opt-in D11 timing; parent: up real, which installs Cloud Hypervisor and the guest kernel (not scripts/gate-vm)
  cmd_run_real sudo env REMOVE_DEVICE_RUNS="${REMOVE_DEVICE_RUNS:-20}" bash scripts/vm/remove-device-probe.sh
}

cmd_run_cut() { # opt-in host-first --cut timing; parent: up gate (not scripts/gate-vm)
  vssh gate true || die "gate VM not up; run: $0 up gate"
  sync_repo gate
  push_vm_bins gate
  vssh gate sudo env CUT_RUNS="${CUT_RUNS:-30}" bash repo/scripts/vm/cut-probe.sh
}

cmd_run_release_sign() { # opt-in D103 sign step with a software gpg P-384 key; parent: up gate (not scripts/gate-vm)
  vssh gate true || die "gate VM not up; run: $0 up gate"
  sync_repo gate
  local rsh=ssh o
  PATH="$("$REPO/scripts/pinned-rust"):$PATH"
  export PATH
  (cd "$REPO" && nice -n 19 cargo build --locked -p bastion-release-check --bin bastion-release-check) || die "cargo build for release-check failed"
  for o in "${SSH_OPTS[@]}" -p "$(port gate)"; do rsh+=" '$o'"; done
  rsync -a -e "$rsh" "$REPO/target/debug/bastion-release-check" gate@127.0.0.1:vm-bins/
  vssh gate "cd repo && bash scripts/vm/release-sign-probe.sh"
}

cmd_run() { # run [-- command...]: sync repo, run guest checks, then the command
  vssh gate true || die "gate VM not up; run: $0 up gate"
  local rsh=ssh o cmd
  for o in "${SSH_OPTS[@]}" -p "$(port gate)"; do rsh+=" '$o'"; done
  rsync -a --delete -e "$rsh" --exclude=/.claude/worktrees --filter=':- .gitignore' "$REPO/" gate@127.0.0.1:repo/
  # built RPMs are gitignored, but the guest install checks read them at their repo paths
  local rpms=("$REPO"/tmp/packaging-*/out/a/*.rpm)
  [[ -e ${rpms[0]} ]] && rsync -a -R -e "$rsh" "${rpms[@]/#"$REPO"\//"$REPO"/./}" gate@127.0.0.1:repo/
  build_walk
  rsync -a -e "$rsh" "$REPO/tmp/walk-static" gate@127.0.0.1:walk-static
  push_vm_bins gate
  # S1.G warm-pool probe: UKI images have no /boot/vmlinuz; Cloud Hypervisor needs a raw kernel
  local kernel=${BASTION_GUEST_KERNEL:-$("$REPO/scripts/guest-kernel" --shipping 2>/dev/null || true)}
  if [[ -s ${kernel:-} ]]; then
    vssh gate "mkdir -p guest-images" || die "creating guest-images on gate failed"
    rsync -a -e "$rsh" -- "$kernel" gate@127.0.0.1:guest-images/kernel || die "copying guest kernel to gate failed"
  fi
  vssh gate "sudo VM_TPM=${VM_TPM:-1} bash repo/scripts/vm/guest-checks.sh" || die "guest checks failed"
  vssh gate "sudo bash repo/scripts/vm/d13-hardening.sh" || die "D13 hardening checks failed"
  local rc=0
  if [[ $# -gt 0 ]]; then
    printf -v cmd '%q ' "$@"
    vssh gate "cd repo && $cmd" || rc=$?
    echo "gate command exit status: $rc"
  fi
  return $rc
}

# Role RPMs the gate's repro zigbuild + packaging/spec would emit. Cached like a gate lane:
# inputs hash (specs, lock, crates); skip cargo and rpmbuild when tmp/packaging-roles/out/a matches.
role_rpm_key() {
  local h paths=(
    packaging/manifest.toml packaging/spec packaging/sysusers packaging/selinux units Cargo.lock Cargo.toml
    third_party/manifest.toml third_party/build-cloud-hypervisor.sh third_party/build-virtiofsd.sh third_party/build-twice.lib.sh scripts/fetch-third-party
    crates/vault crates/vault-seal crates/vault-check crates/command crates/gateway crates/console crates/cli
    crates/theatre crates/theatre-manager crates/disk crates/forwarder crates/bind-generator
    crates/net crates/runtime crates/pki crates/proto crates/authority crates/ledger
  )
  h=$(git -C "$REPO" ls-files -s -- "${paths[@]}" | sha256sum | cut -c1-12)
  [ -z "$(git -C "$REPO" status --porcelain --untracked-files=all -- "${paths[@]}")" ] || h="$h-dirty"
  echo "$h"
}

# Unpackaged musl helper for guest-real.sh; same zigbuild as the role binaries, not an RPM.
build_write_test_domain() {
  local tgt=$REPO/target/x86_64-unknown-linux-musl/release
  (cd "$REPO" && scripts/worktree-seed)
  PATH="$("$REPO/scripts/pinned-rust"):$REPO/tmp/third-party/bin:$PATH"
  export PATH
  "$REPO/scripts/fetch-third-party" zig cargo-zigbuild go cmake >/dev/null
  export CMAKE_TOOLCHAIN_FILE_x86_64_unknown_linux_musl="$REPO/scripts/zig-fips-x86_64.cmake"
  AWS_LC_FIPS_SYS_SYSTEM_DIR_x86_64_unknown_linux_musl=$("$REPO/scripts/fips-prefix" x86_64)
  export AWS_LC_FIPS_SYS_SYSTEM_DIR_x86_64_unknown_linux_musl
  (cd "$REPO" && nice -n 19 env CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-8}" cargo zigbuild --locked --release \
    -p bastion-testkit --bin write-test-domain --bin test-forge --bin test-dns --bin test-registries --bin test-dual-name --bin stub-model-provider \
    --bin sign-unpermitted-browser-leaves --bin hostile-journal-submitter --bin withholding-tm \
    --bin hostile-theatre \
    --features test-certs \
    --target x86_64-unknown-linux-musl) ||
    die "cargo zigbuild write-test-domain/test-forge/test-dns/stub-model-provider failed"
  [[ -x $tgt/write-test-domain ]] || die "write-test-domain missing after zigbuild ($tgt/write-test-domain)"
  [[ -x $tgt/test-forge ]] || die "test-forge missing after zigbuild ($tgt/test-forge)"
  [[ -x $tgt/test-dns ]] || die "test-dns missing after zigbuild ($tgt/test-dns)"
  [[ -x $tgt/stub-model-provider ]] || die "stub-model-provider missing after zigbuild ($tgt/stub-model-provider)"
  [[ -x $tgt/sign-unpermitted-browser-leaves ]] || die "sign-unpermitted-browser-leaves missing after zigbuild"
  [[ -x $tgt/hostile-journal-submitter ]] || die "hostile-journal-submitter missing after zigbuild"
  [[ -x $tgt/withholding-tm ]] || die "withholding-tm missing after zigbuild"
  [[ -x $tgt/hostile-theatre ]] || die "hostile-theatre missing after zigbuild"
}

build_role_rpms() {
  local out=$REPO/tmp/packaging-roles/out/a key tgt top spec
  key=$(role_rpm_key)
  mkdir -p "$out"
  if [[ -s $out/.key && $(cat "$out/.key") == "$key" ]] && find_role_rpms >/dev/null; then
    role_sboms "$out"
    return 0
  fi
  command -v rpmbuild >/dev/null || die "rpmbuild is needed to pack the role RPMs"
  echo "harness: building role RPMs ($key)"
  (cd "$REPO" && scripts/worktree-seed)
  ARCH=x86_64 "$REPO/third_party/build-cloud-hypervisor.sh" --twice || die "building cloud-hypervisor failed"
  ARCH=x86_64 "$REPO/third_party/build-virtiofsd.sh" --twice || die "building virtiofsd failed"
  PATH="$("$REPO/scripts/pinned-rust"):$REPO/tmp/third-party/bin:$PATH"
  export PATH
  "$REPO/scripts/fetch-third-party" zig cargo-zigbuild go cmake >/dev/null
  export CMAKE_TOOLCHAIN_FILE_x86_64_unknown_linux_musl="$REPO/scripts/zig-fips-x86_64.cmake"
  AWS_LC_FIPS_SYS_SYSTEM_DIR_x86_64_unknown_linux_musl=$("$REPO/scripts/fips-prefix" x86_64)
  export AWS_LC_FIPS_SYS_SYSTEM_DIR_x86_64_unknown_linux_musl
  tgt=$REPO/target/x86_64-unknown-linux-musl/release
  (cd "$REPO" && nice -n 19 env CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-8}" cargo zigbuild --locked --release \
    -p bastion-vault -p bastion-vault-seal -p bastion-vault-check \
    -p bastion-command -p bastion-gateway -p bastion-console -p bastion-cli \
    -p bastion-theatre-manager -p bastion-theatre -p bastion-disk -p bastion-forwarder \
    -p bastion-bind-generator \
    --target x86_64-unknown-linux-musl) || die "cargo zigbuild for role RPMs failed"
  top=$REPO/tmp/packaging-roles/rpmbuild
  rm -rf --one-file-system -- "$top"
  mkdir -p "$top"/{BUILD,RPMS,SOURCES,SPECS,SRPMS} "$out"
  for spec in vault server edge cli vmm; do
    rpmbuild -bb --define "_topdir $top" --define "bastion_target $tgt" --define "bastion_root $REPO" \
      "$REPO/packaging/spec/bastion-$spec.spec" || die "rpmbuild bastion-$spec"
  done
  rpmbuild -bb --define "_topdir $top" --define "bastion_target $tgt" --define "bastion_root $REPO" \
    "$REPO/packaging/spec/virtiofsd.spec" || die "rpmbuild virtiofsd"
  find "$top/RPMS" \( -name 'bastion-*.rpm' -o -name 'virtiofsd-*.rpm' \) -exec cp -f {} "$out"/ \;
  role_sboms "$out"
  echo "$key" >"$out/.key"
}

role_sboms() {
  local out=$1 spec
  local matches=() rpms=()
  for spec in vault server edge cli vmm; do
    matches=("$out"/bastion-"$spec"-*.rpm)
    [[ ${#matches[@]} == 1 && -f ${matches[0]} ]] || die "expected one bastion-$spec RPM in $out"
    rpms+=("${matches[0]}")
  done
  matches=("$out"/virtiofsd-*.rpm)
  [[ ${#matches[@]} == 1 && -f ${matches[0]} ]] || die "expected one virtiofsd RPM in $out"
  rpms+=("${matches[0]}")
  (cd "$REPO" && python3 -I scripts/rpm-sbom "${rpms[@]}") || die "generating role RPM SBOMs failed"
}

ensure_role_rpms() {
  build_role_rpms
}

find_role_rpms() {
  local d f m have nullglob_was_set=0
  local names=(bastion-vault bastion-server bastion-edge bastion-cli bastion-vmm virtiofsd)
  if shopt -q nullglob; then nullglob_was_set=1; fi
  shopt -s nullglob
  for d in "$REPO"/tmp/packaging-*/out/a; do
    [[ -d $d ]] || continue
    have=()
    for f in "${names[@]}"; do
      m=("$d"/"$f"-*.rpm)
      [[ -e ${m[0]:-} ]] || {
        have=()
        break
      }
      have+=("${m[0]}")
    done
    if ((${#have[@]} == 6)); then
      if ((! nullglob_was_set)); then shopt -u nullglob; fi
      printf '%s\n' "${have[@]}"
      return 0
    fi
  done
  if ((! nullglob_was_set)); then shopt -u nullglob; fi
  return 1
}

selftest_rpms() (
  local REPO f state
  local result=()
  REPO=$(mktemp -d)
  trap 'rm -rf -- "$REPO"' EXIT
  mkdir -p "$REPO/tmp/packaging-test/out/a"
  for f in vault server edge cli vmm; do
    touch "$REPO/tmp/packaging-test/out/a/bastion-$f-1.rpm"
  done
  touch "$REPO/tmp/packaging-test/out/a/virtiofsd-1.rpm"
  for state in off on; do
    if [[ $state == on ]]; then shopt -s nullglob; else shopt -u nullglob; fi
    mapfile -t result < <(find_role_rpms)
    ((${#result[@]} == 6)) || die "selftest-rpms: expected six RPMs (nullglob $state)"
    for f in vault server edge cli vmm; do
      grep -Fxq "$REPO/tmp/packaging-test/out/a/bastion-$f-1.rpm" < <(printf '%s\n' "${result[@]}") ||
        die "selftest-rpms: missing $f (nullglob $state)"
    done
    grep -Fxq "$REPO/tmp/packaging-test/out/a/virtiofsd-1.rpm" < <(printf '%s\n' "${result[@]}") ||
      die "selftest-rpms: missing virtiofsd (nullglob $state)"
    find_role_rpms >/dev/null || die "selftest-rpms: conditional lookup failed"
    if [[ $state == on ]]; then
      shopt -q nullglob || die "selftest-rpms: nullglob unexpectedly disabled"
    else
      if shopt -q nullglob; then die "selftest-rpms: nullglob unexpectedly enabled"; fi
    fi
  done
  rm "$REPO/tmp/packaging-test/out/a/virtiofsd-1.rpm"
  if find_role_rpms >/dev/null; then die "selftest-rpms: accepted missing virtiofsd"; fi
  touch "$REPO/tmp/packaging-test/out/a/virtiofsd-1.rpm"
  rm "$REPO/tmp/packaging-test/out/a/bastion-vmm-1.rpm"
  if find_role_rpms >/dev/null; then die "selftest-rpms: accepted missing vmm"; fi
  echo "selftest-rpms: passed"
)

# S1.I/D51: dnf-install the VMM and virtiofsd RPMs in the gate VM after up.
install_gate_vmm_rpms() {
  local rsh=ssh o p vmm="" vfs=""
  ensure_role_rpms || die "building role RPMs failed"
  local rpms=()
  mapfile -t rpms < <(find_role_rpms)
  for p in "${rpms[@]}"; do
    case ${p##*/} in
      bastion-vmm-*.rpm) vmm=$p ;;
      virtiofsd-*.rpm) vfs=$p ;;
    esac
  done
  [[ -n $vmm && -n $vfs ]] || die "need bastion-vmm and virtiofsd RPMs in tmp/packaging-roles/out/a"
  for o in "${SSH_OPTS[@]}" -p "$(port gate)"; do rsh+=" '$o'"; done
  rsync -a -e "$rsh" "$vmm" "$vfs" gate@127.0.0.1:rpms/ || die "copying bastion-vmm and virtiofsd RPMs to the gate VM failed"
  vssh gate "sudo dnf -y --nogpgcheck install /home/gate/rpms/$(basename "$vmm") /home/gate/rpms/$(basename "$vfs")" ||
    die "dnf install bastion-vmm virtiofsd failed"
}

sync_repo() { # $1 = vm
  local rsh=ssh o
  for o in "${SSH_OPTS[@]}" -p "$(port "$1")"; do rsh+=" '$o'"; done
  rsync -a --delete -e "$rsh" --exclude=/.claude/worktrees --filter=':- .gitignore' "$REPO/" "gate@127.0.0.1:repo/"
}

provision_real() { # $1 = node vm, $2 = --reprovision (reload) or none
  local rsh=ssh o rpms rc spike=/var/tmp/bastion-platform-vm/spike
  local kernel=${BASTION_GUEST_KERNEL:-$("$REPO/scripts/guest-kernel" --shipping)}
  local rootfs=${BASTION_GUEST_ROOTFS:-$spike/rootfs-guest-pid1.erofs}
  ensure_role_rpms || die "building role RPMs failed"
  build_write_test_domain || die "building write-test-domain failed"
  mapfile -t rpms < <(find_role_rpms)
  ((${#rpms[@]} == 6)) || die "role RPM build left no bastion-{vault,server,edge,cli,vmm} and virtiofsd in tmp/packaging-roles/out/a"
  [[ -s $kernel ]] || die "guest kernel missing ($kernel)"
  [[ -s $rootfs ]] || die "guest rootfs missing ($rootfs)"
  sync_repo "$1" || die "syncing repository to $1 failed"
  for o in "${SSH_OPTS[@]}" -p "$(port "$1")"; do rsh+=" '$o'"; done
  rsync -a -e "$rsh" "${rpms[@]}" \
    "$REPO/target/x86_64-unknown-linux-musl/release/write-test-domain" \
    "$REPO/target/x86_64-unknown-linux-musl/release/test-forge" \
    "$REPO/target/x86_64-unknown-linux-musl/release/test-dns" \
    "$REPO/target/x86_64-unknown-linux-musl/release/test-registries" \
    "$REPO/target/x86_64-unknown-linux-musl/release/test-dual-name" \
    "$REPO/target/x86_64-unknown-linux-musl/release/stub-model-provider" \
    "$REPO/target/x86_64-unknown-linux-musl/release/sign-unpermitted-browser-leaves" \
    "$REPO/target/x86_64-unknown-linux-musl/release/hostile-journal-submitter" \
    "$REPO/target/x86_64-unknown-linux-musl/release/withholding-tm" \
    "$REPO/target/x86_64-unknown-linux-musl/release/hostile-theatre" \
    gate@127.0.0.1:rpms/ ||
    die "copying role RPMs, write-test-domain, test-forge, test-dns and stub-model-provider to $1 failed"
  vssh "$1" "mkdir -p guest-images" || die "creating guest-images on $1 failed"
  rsync -a -e "$rsh" -- "$kernel" gate@127.0.0.1:guest-images/kernel || die "copying guest kernel to $1 failed"
  rsync -a -e "$rsh" -- "$rootfs" gate@127.0.0.1:guest-images/rootfs-guest-pid1.erofs || die "copying guest rootfs to $1 failed"
  # scenario 1's live-unwrap probe seals with vm-bins' test-tpm-allow vault-seal: the packaged one rightly treats
  # this swtpm (no EK certificate) as absent and defines no erase index
  push_vm_bins "$1"
  if vssh "$1" "sudo bash repo/scripts/vm/guest-real.sh /home/gate/rpms ${2:-}"; then
    return 0
  else
    rc=$?
    echo "harness: guest provisioning or SSH failed (status $rc); guest console follows" >&2
    tail -100 "$(vmdir "$1")/console.log" >&2 || true
    # a failed up tears the VM down, so the role journals go out now
    echo "harness: role journals follow" >&2
    vssh "$1" "sudo bash repo/scripts/vm/role-journal.sh | tail -150" >&2 || true
    # an EACCES inside a confined unit is often an SELinux denial, which the unit journal omits
    vssh "$1" "sudo journalctl -b --no-pager -o cat _TRANSPORT=audit | grep -F 'avc:' | tail -30" >&2 || true
    die "real services did not come up"
  fi
}

cmd_reload() { # reload real: rebuild, reinstall and reprovision on the running real VM, no reboot
  [[ $1 == real ]] || die "reload real"
  local t0=$SECONDS
  vssh node true || die "real VM not up; run: $0 up real"
  provision_real node --reprovision
  echo "reload real: $((SECONDS - t0)) s"
}

cmd_run_named() { # $1 = vm; remaining args are the guest command
  local vm=$1
  shift
  vssh "$vm" true || die "$vm VM not up; run: $0 up $vm"
  sync_repo "$vm"
  push_vm_bins "$vm"
  local rc=0 cmd
  if [[ $# -gt 0 ]]; then
    printf -v cmd '%q ' "$@"
    vssh "$vm" "cd repo && $cmd" || rc=$?
    echo "$vm command exit status: $rc"
  fi
  return $rc
}

# S1.K: restore domain onto the fresh host and re-run S1.C/D/E restore clauses.
# Parent: scripts/vm/harness up restore && harness run restore
cmd_run_restore_alongside() {
  # S1.H scenario 10: restore VM alongside the still-running gate (old command host).
  local vm=restore
  vssh gate true || die "restore-alongside needs the gate VM up (old command host)"
  vssh "$vm" true || die "restore VM not up; run: $0 up restore (leave gate running)"
  sync_repo "$vm"
  push_vm_bins "$vm"
  vssh "$vm" "sudo env BASTION_SCENARIO10_ROLE=restore bash repo/scripts/vm/scenario-10.sh" \
    || die "scenario 10 restore-alongside failed"
  # the surviving node (gate VM) is enrolled with the fingerprint the restore printed (D72, D101)
  vssh "$vm" "cat /home/gate/restore-ca-fingerprint" | vssh gate "cat >/home/gate/restore-ca-fingerprint" \
    || die "carry the restore CA fingerprint to the gate VM"
  # the restore host runs no command or gateway: restore-reruns.sh writes its ceiling line, scenario 13 asserts the raise is refused past it
  vssh "$vm" "sudo bash repo/scripts/vm/restore-reruns.sh" || die "restore re-runs failed on restore-alongside"
  vssh "$vm" "sudo env BASTION_SCENARIO13_ROLE=restore bash repo/scripts/vm/scenario-13.sh" \
    || die "scenario 13 restore-host raise failed"
  local rc=0 cmd
  if [[ $# -gt 0 ]]; then
    printf -v cmd '%q ' "$@"
    vssh "$vm" "cd repo && $cmd" || rc=$?
    echo "restore-alongside command exit status: $rc"
  fi
  return $rc
}

cmd_run_gate_as_node() {
  # S1.H scenario 10: gate VM joins its node role after the backup.
  vssh gate true || die "gate VM not up; run: $0 up gate"
  sync_repo gate
  push_vm_bins gate
  vssh gate "sudo env BASTION_SCENARIO10_ROLE=gate-as-node bash repo/scripts/vm/scenario-10.sh" \
    || die "scenario 10 gate-as-node failed"
  local rc=0 cmd
  if [[ $# -gt 0 ]]; then
    printf -v cmd '%q ' "$@"
    vssh gate "cd repo && $cmd" || rc=$?
    echo "gate-as-node command exit status: $rc"
  fi
  return $rc
}

cmd_run_chromium_on_gate() {
  # S1.H scenario 10: Headless Chromium on the gate VM (D84).
  vssh gate true || die "gate VM not up; run: $0 up gate"
  sync_repo gate
  push_vm_bins gate
  vssh gate "sudo env BASTION_SCENARIO10_ROLE=chromium-on-gate bash repo/scripts/vm/scenario-10.sh" \
    || die "scenario 10 chromium-on-gate failed"
  local rc=0 cmd
  if [[ $# -gt 0 ]]; then
    printf -v cmd '%q ' "$@"
    vssh gate "cd repo && $cmd" || rc=$?
    echo "chromium-on-gate command exit status: $rc"
  fi
  return $rc
}

cmd_run_restore() {
  local vm=restore
  vssh "$vm" true || die "restore VM not up; run: $0 up restore"
  sync_repo "$vm"
  push_vm_bins "$vm"
  vssh "$vm" "sudo bash repo/scripts/vm/restore-reruns.sh" || die "restore re-runs failed"
  local rc=0 cmd
  if [[ $# -gt 0 ]]; then
    printf -v cmd '%q ' "$@"
    vssh "$vm" "cd repo && $cmd" || rc=$?
    echo "restore command exit status: $rc"
  fi
  return $rc
}

# S1.J/D92: second node without a vTPM. Parent: scripts/gate-vm or harness up node-novtpm.
# S1.H scenario 6 two-node D99: real (named node) and this VM must both be up.
cmd_run_node_novtpm() {
  local vm=node2
  vssh "$vm" true || die "node-novtpm VM not up; run: $0 up node-novtpm"
  vssh node true || die "two-node D99 needs the real VM in the same configuration; run: $0 up real"
  sync_repo node
  push_vm_bins node
  vssh node "sudo systemctl stop bastion-gateway.service" || die "cut real gateway for two-node D99"
  vssh node "sudo bash -s" <<'D99' || die "queued mission did not start on the named node (real)"
set -euo pipefail
DOMAIN=/etc/bastion/test-domain
GW=/run/bastion/gw.sock
VAULT=/run/bastion-vault/vault.sock
LEDGER=/var/lib/bastion-command/ledger.bin
[[ -r $DOMAIN/officer.key && -r $DOMAIN/theatre-config-add-node ]] || { echo "two-node theatre-config-add-node missing on real"; exit 1; }
runuser -u gate -- bastion record commit --gateway "$GW" --vault "$VAULT" --record "$DOMAIN/theatre-config-add-node" \
  || { echo "commit two-node theatre configuration failed"; exit 1; }
dir=$(mktemp -d)
cat "$LEDGER.mark" >"$dir/ledger.bin.mark"
cat "$LEDGER" >"$dir/ledger.bin"
out=$(mktemp)
runuser -u gate -- bastion mission run \
  --gateway "$GW" \
  --prompt d99-named \
  --officer-id o1 \
  --officer-key "$DOMAIN/officer.key" \
  --theatre-config "$DOMAIN/theatre-config-add-node" \
  --node real \
  --roe 'lease_secs=60 offline_start disk_size=67108864' \
  --ledger "$dir/ledger.bin" \
  --timeout 90 >"$out" 2>&1 &
pid=$!
end=$((SECONDS + 90))
theatre=
while ((SECONDS < end)); do
  theatre=$(systemctl list-units --type=service --state=active --no-legend --plain 'theatre@*' || true)
  [[ -n $theatre ]] && break
  kill -0 "$pid" 2>/dev/null || break
  sleep 0.2
done
kill "$pid" 2>/dev/null || true
wait "$pid" 2>/dev/null || true
[[ -n $theatre ]] || grep -qiE 'started|theatre@|running' "$out" || {
  echo "queued mission did not start on the named node: $(cat "$out")"
  exit 1
}
D99
  sync_repo "$vm"
  push_vm_bins "$vm"
  vssh "$vm" "sudo VM_TPM=0 bash repo/scripts/vm/guest-node-novtpm.sh" || die "node-novtpm checks failed"
  local rc=0 cmd
  if [[ $# -gt 0 ]]; then
    printf -v cmd '%q ' "$@"
    vssh "$vm" "cd repo && $cmd" || rc=$?
    echo "node-novtpm command exit status: $rc"
  fi
  return $rc
}

# #362 multi-host timing stand-in: the real node VM and node2 are separate guests with their own kernel clocks on one
# physical machine (not verified on separate machines or a real network). Production syncs nodes with chrony or NTP
# (docs/spec.md:652); here node's chronyd is the segment's time source (its clock set from the host, as `up` does) and
# node2's chronyd syncs to it over the 10.76.0.0/24 segment, until the kernel clears STA_UNSYNC (the flag D35's start reads).
# The workload is the D99 two-node run (cmd_run_node_novtpm). Bound: a ledger/wall divergence over one minute is a
# ledger finding (docs/spec.md:662), so every host stays within MNT_BOUND_S (60) of the host clock, and a causal chain
# of marks (node, node2, workload, node, node2) read from each guest's clock never runs backwards by more than that.
mnt_ns() { date +%s%N; }
mnt_off() { # $1 = vm: guest minus host clock in ns, bracketed by the ssh round trip
  local a g b
  a=$(mnt_ns)
  g=$(vssh "$1" date +%s%N)
  b=$(mnt_ns)
  echo $((g - (a + b) / 2)) $((b - a))
}
cmd_run_multi_node_timing() {
  local bound_ns=$((${MNT_BOUND_S:-60} * 1000000000)) vm fail=0 o r
  local -A off0 off1 rtt0 rtt1
  vssh node true || die "multi-node-timing needs the real VM: $0 up real"
  vssh node2 true || die "multi-node-timing needs node2: $0 up node-novtpm"
  echo "load average: $(cut -d' ' -f1-3 /proc/loadavg)"
  for vm in node node2; do sync_repo "$vm"; done
  vssh node "sudo bash repo/scripts/vm/multi-node-timing-guest.sh server" || die "node chronyd"
  vssh node2 "sudo bash repo/scripts/vm/multi-node-timing-guest.sh client 10.76.0.$(ip2 node)" || die "node2 did not sync to node"
  for vm in node node2; do
    read -r o r < <(mnt_off "$vm")
    off0[$vm]=$o rtt0[$vm]=$r
  done
  local -a marks=() names=()
  for vm in node node2; do marks+=("$(vssh "$vm" date +%s%N)") names+=("$vm:before"); done
  local rc=0
  cmd_run_node_novtpm || rc=$?
  for vm in node node2; do marks+=("$(vssh "$vm" date +%s%N)") names+=("$vm:after"); done
  for vm in node node2; do
    read -r o r < <(mnt_off "$vm")
    off1[$vm]=$o rtt1[$vm]=$r
    echo "== $vm chrony at end"
    vssh "$vm" "sudo bash repo/scripts/vm/multi-node-timing-guest.sh status" || true
  done
  for vm in node node2; do vssh "$vm" "sudo bash repo/scripts/vm/multi-node-timing-guest.sh stop" || true; done
  ((rc == 0)) || die "workload failed (exit $rc); no timing verdict"
  for vm in node node2; do
    echo "$vm: offset from host start ${off0[$vm]} ns end ${off1[$vm]} ns (ssh rtt ${rtt0[$vm]} / ${rtt1[$vm]} ns), bound +-$bound_ns ns"
    for o in "${off0[$vm]}" "${off1[$vm]}"; do
      ((o < bound_ns && o > -bound_ns)) || { echo "FAIL: $vm offset $o ns outside the bound"; fail=1; }
    done
  done
  local i
  for ((i = 1; i < ${#marks[@]}; i++)); do
    echo "mark ${names[i]} = ${marks[i]} (${names[i - 1]} = ${marks[i - 1]}, step $((marks[i] - marks[i - 1])) ns)"
    ((marks[i] - marks[i - 1] > -bound_ns)) || { echo "FAIL: ${names[i]} runs ${marks[i - 1]} -> ${marks[i]}, backwards past the bound"; fail=1; }
  done
  echo "load average at end: $(cut -d' ' -f1-3 /proc/loadavg)"
  ((fail == 0)) || die "multi-node timing outside the bound"
  echo "multi-node timing ok (one physical host; separate machines not verified)"
}

cmd_run_real() { # run real [-- command...]: sync repo, smoke, then the command
  local vm=node
  vssh "$vm" true || die "real VM not up; run: $0 up real"
  sync_repo "$vm"
  push_vm_bins "$vm"
  vssh "$vm" "sudo bash repo/scripts/vm/guest-real-smoke.sh" || die "real-services smoke failed"
  # S1.I: pass 1 SIGKILLs rpm in the old %postun and reboots (qemu has no -no-reboot, so it keeps running);
  # pass 2 starts theatre@ after the reboot
  vssh "$vm" "sudo bash repo/scripts/vm/bind-postun-kill-probe.sh" || true # the reboot drops ssh: status is not the verdict
  local up=
  for _ in $(seq 120); do
    sleep 2
    # the file only exists once pass 1 has staged its killed %postun; ssh answering before the shutdown does not count
    if vssh "$vm" "test -f /var/tmp/bastion-bind-postun/killed && test \$(awk '{print int(\$1)}' /proc/uptime) -lt 120" 2>/dev/null; then
      up=1
      break
    fi
  done
  [[ -n $up ]] || die "$vm did not come back after the bind-postun-kill reboot (console: $(vmdir "$vm")/console.log)"
  start_mux "$(port "$vm")"
  vssh "$vm" "sudo bash repo/scripts/vm/bind-postun-kill-probe.sh" || die "bind-postun-kill probe second pass failed"
  local rc=0 cmd
  if [[ $# -gt 0 ]]; then
    printf -v cmd '%q ' "$@"
    vssh "$vm" "cd repo && $cmd" || rc=$?
    echo "real command exit status: $rc"
  fi
  return $rc
}

# Sends an optional monitor command, then reads until qemu closes the monitor, which it does on exit. The write
# side stays open meanwhile: a half-closed monitor is one qemu closes at once. swtpm (--terminate) exits when
# qemu disconnects
mon_wait() { # $1 = vm dir, $2 = monitor command
  [[ -S $1/mon.sock ]] || return 0
  local r w
  coproc MON { socat -t 0 - "UNIX-CONNECT:$1/mon.sock" 2>/dev/null; }
  w=${MON[1]}
  [[ -z ${2:-} ]] || echo "$2" >&"$w"
  while read -r -t 60 r <&"${MON[0]}"; do :; done
  # a bare `exec ... 2>/dev/null` would keep stderr on /dev/null for the rest of the run; closing a closed fd exits the shell
  [[ ! -e /dev/fd/$w ]] || exec {w}>&-
}

cmd_down() { # stop only recorded pids, then delete this VM's literal dir
  local vm d
  vm=$(boot_name "$1")
  d=$(vmdir "$vm")
  # a master that outlived its VM would take the next up's first login and fail it
  ssh -O exit "${SSH_OPTS[@]}" -p "$(port "$vm")" gate@127.0.0.1 >/dev/null 2>&1 || true
  mon_wait "$d" quit
  # a hung qemu, or swtpm left by an up that died before qemu connected, outlives the monitor's quit
  local f pid
  for f in qemu swtpm; do
    pid=$(cat "$d/$f.pid" 2>/dev/null) || continue
    [[ -n $pid && $(cat "/proc/$pid/comm" 2>/dev/null) == "$f"* ]] && kill "$pid" 2>/dev/null
  done
  rm -rf --one-file-system -- "/var/tmp/bastion-platform-vm/run/$vm"
  echo "$vm: down"
}

case ${1:-help} in
  selftest-rpms)
    [[ $# -eq 1 ]] || die "selftest-rpms takes no arguments"
    selftest_rpms
    ;;
  rpms)
    [[ $# -eq 1 ]] || die "rpms takes no arguments"
    ensure_role_rpms
    find_role_rpms
    ;;
  up)
    [[ $# -eq 2 ]] || die "up gate|node|node2|node3|node-novtpm|restore|real (VM_TPM=0 drops the vTPM; node-novtpm is node2 with VM_TPM=0; VM_CPUS, VM_MEM override 4 vCPU / 4096 MiB (6144 for real); VM_CPU sets the -cpu model, default host; a pre-v3 guest that keeps nested KVM: VM_CPU=host,-avx2,-bmi2,-fma,-movbe,-avx512f)"
    cmd_up "$2"
    ;;
  run)
    shift
    if [[ ${1:-} == real ]]; then
      shift
      [[ ${1:-} == -- ]] && shift
      cmd_run_real "$@"
    elif [[ ${1:-} == acp-ready ]]; then
      # cmd_run_real takes the command bare (it does not strip --); the settings cross ssh as env arguments
      cmd_run_real sudo env ACP_READY_RUNS="${ACP_READY_RUNS:-5}" ACP_READY_BUDGET_MS="${ACP_READY_BUDGET_MS:-250}" bash scripts/vm/acp-ready-probe.sh
    elif [[ ${1:-} == revoke ]]; then
      cmd_run_real sudo env REVOKE_RUNS="${REVOKE_RUNS:-5}" REVOKE_BOUND_MS="${REVOKE_BOUND_MS:-1000}" REVOKE_STOP_MS="${REVOKE_STOP_MS:-500}" REVOKE_MODE="${REVOKE_MODE:-end}" bash scripts/vm/real-revoke-probe.sh
    elif [[ ${1:-} == restore ]]; then
      shift
      [[ ${1:-} == -- ]] && shift
      cmd_run_restore "$@"
    elif [[ ${1:-} == restore-alongside ]]; then
      shift
      [[ ${1:-} == -- ]] && shift
      cmd_run_restore_alongside "$@"
    elif [[ ${1:-} == gate-as-node ]]; then
      shift
      [[ ${1:-} == -- ]] && shift
      cmd_run_gate_as_node "$@"
    elif [[ ${1:-} == chromium-on-gate ]]; then
      shift
      [[ ${1:-} == -- ]] && shift
      cmd_run_chromium_on_gate "$@"
    elif [[ ${1:-} == node-novtpm ]]; then
      shift
      [[ ${1:-} == -- ]] && shift
      cmd_run_node_novtpm "$@"
    elif [[ ${1:-} == multi-node-timing ]]; then
      cmd_run_multi_node_timing
    elif [[ ${1:-} == remove-device ]]; then
      shift
      [[ ${1:-} == -- ]] && shift
      cmd_run_remove_device "$@"
    elif [[ ${1:-} == signer-media ]]; then
      cmd_run_signer_media
    elif [[ ${1:-} == release-sign ]]; then
      cmd_run_release_sign
    elif [[ ${1:-} == cut ]]; then
      shift
      [[ ${1:-} == -- ]] && shift
      cmd_run_cut "$@"
    else
      [[ ${1:-} == -- ]] && shift
      cmd_run "$@"
    fi
    ;;
  reload)
    [[ $# -eq 2 ]] || die "reload real"
    cmd_reload "$2"
    ;;
  down)
    [[ $# -eq 2 ]] || die "down gate|node|node2|node3|node-novtpm|restore|real|all"
    if [[ $2 == all ]]; then
      for vm in $VMS; do cmd_down "$vm"; done
    else cmd_down "$2"; fi
    ;;
  help | *) cat <<H ;;
scripts/vm/harness up gate|node|node2|node3|node-novtpm|restore    boot VM, wait for ssh; node-novtpm is node2 without a vTPM (S1.J/D92); VM_SCRATCH="8G 8G" adds sparse scratch virtio disks; VM_MEDIA=1 attaches the D103 test discs and USB devices (see run signer-media); VM_PACKAGES="a b" bakes extra packages into its own base image (parallel pair: VM_CPUS=2 VM_MEM=2048; TPM_STATE_FROM=DIR starts from a copy of that swtpm state)
scripts/vm/harness up real                 boot the node VM, install bastion RPMs from a file:// repo, copy the P0.E guest kernel and rootfs, provision a signed test-domain vault and start theatre-manager; ready when its gateway socket answers
scripts/vm/harness reload real             rebuild and reinstall the RPMs and reprovision a fresh test domain on the running real VM, no reboot; prints elapsed seconds
scripts/vm/harness run [-- CMD...]         sync repo to the gate VM, run guest checks, then CMD there (exit status is CMD's); D76 pre-v3: VM_CPU=host,-avx2,-bmi2,-fma,-movbe,-avx512f on up gate (default CPU stays host)
scripts/vm/harness run remove-device       time ch-remote remove-device on the real VM (up real) (opt-in; scripts/gate-vm does not run this)
scripts/vm/harness run signer-media        D103 check on kernel-enumerated virtual devices (opt-in; scripts/gate-vm does not run this): VM_MEDIA=1 on up gate attaches two scsi-cd discs (BSTMGOOD, BSTMBAD), a usb-storage disk and a usb-ccid reader on qemu-xhci; runs bastion-release-check media and usb against them in the guest
scripts/vm/harness run cut               time bastion-disk --cut on the gate VM (opt-in; scripts/gate-vm does not run this)
scripts/vm/harness run real [-- CMD...]    sync repo to the real node VM, run the real-services smoke and the bind-postun-kill probe (two passes around a guest reboot), then CMD there (scripts/vm/real-mission-probe.sh starts one signed mission; guest-real runs scripts/vm/scenario-runner.sh)
scripts/vm/harness run release-sign      opt-in D103 sign step: bastion-release-check sign with a software gpg P-384 key, signatures verified, touch transcript compared (hardware tokens not verified, no device)
scripts/vm/harness run acp-ready          opt-in D52 timing check on the real VM (never in gate-vm): ACP_READY_RUNS=5 missions, median ready_ms from agent_initialized vs ACP_READY_BUDGET_MS=250
scripts/vm/harness run revoke             opt-in D11 disk revoke check on the real VM (never in gate-vm): REVOKE_RUNS=5 missions, vmm@ gone within REVOKE_BOUND_MS=1000 (+ REVOKE_STOP_MS=500 at a mission's own end) of its ExecStop revoke; REVOKE_MODE=midrun stops each mission's theatre@ once its agent is initialized, so the eject runs on a live guest
scripts/vm/harness run restore [-- CMD...] sync repo to the restore VM, run S1.K restore re-runs, then CMD there
scripts/vm/harness run node-novtpm [-- CMD...] two-node D99: require the real VM (up real) beside node-novtpm, start a queued mission on the named node while cut off, then sync the second node (no vTPM), run S1.J no-index / decommission / reset / rejoin and the D99 negative (declaration naming real does not start here), then CMD there
scripts/vm/harness run multi-node-timing  opt-in #362 timing stand-in (never in gate-vm): needs up real and up node-novtpm; chronyd on node (source) and node2 (client), runs the run node-novtpm workload, asserts each host's offset from the host clock and the mark ordering stay within MNT_BOUND_S=60 s; one physical host
scripts/vm/harness run restore-alongside [-- CMD...] scenario 10 restore host alongside the running gate VM (own swtpm, fresh system disk)
scripts/vm/harness run gate-as-node [-- CMD...] scenario 10: gate VM joins its node role after the backup (old command host)
scripts/vm/harness run chromium-on-gate [-- CMD...] scenario 10: Headless Chromium on the gate VM loads gateway and console origins
scripts/vm/harness rpms                   build the role RPMs into tmp/packaging-roles/out/a (cached by inputs) and list them
scripts/vm/harness selftest-rpms          check role RPM discovery
scripts/vm/harness down gate|node|node2|node3|node-novtpm|restore|real|all
H
esac
