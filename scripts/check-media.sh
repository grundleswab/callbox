#!/usr/bin/env bash
# Check whether this machine can actually do a video call before blaming Callbox.
#
#   ./scripts/check-media.sh
#
# The browser uses V4L2 for video and PipeWire/PulseAudio for audio. This script
# only checks the operating-system side; permissions and browser policy are
# exercised by the call itself.
set -u

ok() { printf '  ok    %s\n' "$*"; }
note() { printf '  note  %s\n' "$*"; }
bad() { printf '  FAIL  %s\n' "$*"; }

echo "Callbox media check"
echo

echo "Memory and swap"
free -h | sed 's/^/  /'
mem_kb="$(awk '/MemTotal/{print $2}' /proc/meminfo 2>/dev/null || echo 0)"
if [ "${mem_kb:-0}" -lt 3500000 ]; then
  note "under 3.5 GiB RAM: keep other apps closed and expect to use audio-only"
  note "or reduced video quality during calls"
fi
if command -v zramctl >/dev/null 2>&1; then
  zramctl 2>/dev/null | sed 's/^/  /'
fi
swapon --show 2>/dev/null | sed 's/^/  /'
echo

echo "Video capture devices"
if command -v v4l2-ctl >/dev/null 2>&1; then
  v4l2-ctl --list-devices 2>&1 | sed 's/^/  /'
else
  ls -l /dev/video* 2>/dev/null | sed 's/^/  /' || echo "  none"
fi
echo

CAPTURE_OK=0
for dev in /dev/video*; do
  [ -e "$dev" ] || continue
  if ! command -v v4l2-ctl >/dev/null 2>&1; then
    break
  fi
  if timeout 8 v4l2-ctl --device "$dev" --stream-mmap --stream-count=3 \
      --stream-to=/dev/null >/dev/null 2>&1; then
    ok "$dev can capture frames"
    CAPTURE_OK=1
  else
    note "$dev did not capture (metadata or unsupported node)"
  fi
done
if [ "$CAPTURE_OK" -eq 0 ]; then
  bad "no V4L2 node produced frames; the browser will fall back to audio-only"
fi
echo

echo "Audio devices"
if command -v wpctl >/dev/null 2>&1; then
  wpctl status 2>/dev/null | sed -n '/^Audio/,/^Video/p' | sed 's/^/  /'
elif command -v pactl >/dev/null 2>&1; then
  pactl info 2>/dev/null | grep -E 'Default (Sink|Source)' | sed 's/^/  /'
else
  note "neither wpctl nor pactl is available"
fi
echo

echo "Microphone capture (2 seconds, discarded)"
if command -v arecord >/dev/null 2>&1; then
  if timeout 8 arecord -q -d 2 -f cd -t wav /tmp/callbox-mic-test.$$.wav >/dev/null 2>&1; then
    bytes="$(stat -c %s "/tmp/callbox-mic-test.$$.wav" 2>/dev/null || echo 0)"
    ok "captured $bytes bytes from the default source"
    rm -f "/tmp/callbox-mic-test.$$.wav"
  else
    bad "could not record from the default source"
    rm -f "/tmp/callbox-mic-test.$$.wav"
  fi
else
  note "arecord not installed; skipping the capture test"
fi
echo

echo "Notes for laptops, tablets, and low-power hosts"
echo "  - Some built-in tablet/convertible cameras need out-of-tree drivers."
echo "    If no V4L2 frames appear, use a USB webcam or make an audio-only call."
echo "  - Callbox requests 640x480 / 24 fps by default, suitable for low-power hosts."
echo "  - If both an internal camera and a USB webcam exist, choose the webcam"
echo "    in the host console: Camera dropdown -> Detect devices."
echo "  - Test the real path from the host console after install: a second"
echo "    browser or phone on another network is the only full test."
