#!/usr/bin/env bash
set -Eeuo pipefail
trap 'exit 0' INT TERM

if [[ $# -ne 1 ]]; then
  echo "usage: $0 CAMERA_PATH" >&2
  exit 64
fi

camera_path=$1
if [[ ! "$camera_path" =~ ^[A-Za-z0-9_-]+$ ]]; then
  echo "invalid camera path: $camera_path" >&2
  exit 64
fi

project_dir=${PROJECT_DIR:-/home/imesecan/homesecu}
recordings_dir=${RECORDINGS_DIR:-"$project_dir/recordings"}
rtsp_proxy_base=${RTSP_PROXY_BASE:-rtsp://127.0.0.1:8554}
segment_seconds=${RECORDING_SEGMENT_SECONDS:-300}

if [[ ! "$segment_seconds" =~ ^[1-9][0-9]*$ ]]; then
  echo "RECORDING_SEGMENT_SECONDS must be a positive integer" >&2
  exit 64
fi

camera_dir="$recordings_dir/$camera_path"
mkdir -p "$camera_dir"

while true; do
  day_dir="$camera_dir/$(date +%m%d)"
  mkdir -p "$day_dir"

  current_epoch=$(date +%s)
  next_midnight_epoch=$(date -d 'tomorrow 00:00' +%s)
  run_seconds=$((next_midnight_epoch - current_epoch))

  set +e
  timeout --signal=INT --kill-after=15 "$run_seconds" \
    ffmpeg \
      -hide_banner \
      -loglevel warning \
      -rtsp_transport tcp \
      -fflags +genpts+discardcorrupt \
      -i "$rtsp_proxy_base/$camera_path" \
      -map 0:v:0 \
      -an \
      -c:v copy \
      -avoid_negative_ts make_zero \
      -f segment \
      -segment_time "$segment_seconds" \
      -segment_atclocktime 1 \
      -reset_timestamps 1 \
      -strftime 1 \
      -segment_format_options movflags=+frag_keyframe+empty_moov+default_base_moof \
      "$day_dir/%H%M%S.mp4"
  recorder_status=$?
  set -e

  if [[ $recorder_status -ne 124 ]]; then
    echo "ffmpeg stopped unexpectedly with status $recorder_status" >&2
    exit "$recorder_status"
  fi
done
