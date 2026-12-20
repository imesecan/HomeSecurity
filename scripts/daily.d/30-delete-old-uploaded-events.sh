#!/usr/bin/env bash
set -Eeuo pipefail

project_dir=${PROJECT_DIR:-/home/imesecan/homesecu}
uploaded_dir=${UPLOADED_EVENTS_DIR:-"$project_dir/uploaded-events"}
retention_days=${DETECTION_RETENTION_DAYS:-${RETENTION_DAYS:-7}}
dry_run=${DAILY_DRY_RUN:-false}

if [[ ! "$retention_days" =~ ^[1-9][0-9]*$ ]]; then
  echo "DETECTION_RETENTION_DAYS must be a positive integer" >&2
  exit 64
fi

if [[ "$uploaded_dir" != /* || "$uploaded_dir" == / ]]; then
  echo "UPLOADED_EVENTS_DIR must be a safe absolute path, not /" >&2
  exit 64
fi

if [[ ! -d "$uploaded_dir" ]]; then
  echo "uploaded events directory does not exist; nothing to delete: $uploaded_dir"
  exit 0
fi

retention_minutes=$((retention_days * 24 * 60))
deleted_count=0

while IFS= read -r -d '' event_file; do
  if [[ "$dry_run" == true ]]; then
    echo "would delete uploaded event file: $event_file"
  else
    rm -- "$event_file"
  fi
  ((deleted_count += 1))
done < <(find "$uploaded_dir" -type f \( -name '*.jpg' -o -name '*.json' -o -name '*.mp4' \) -mmin "+$retention_minutes" -print0)

if [[ "$dry_run" != true ]]; then
  find "$uploaded_dir" -depth -mindepth 1 -type d -empty -delete
fi
echo "$([ "$dry_run" == true ] && echo 'dry run: would delete' || echo 'deleted') $deleted_count expired uploaded event file(s)"
