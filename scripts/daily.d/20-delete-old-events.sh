#!/usr/bin/env bash
set -Eeuo pipefail

project_dir=${PROJECT_DIR:-/home/imesecan/homesecu}
events_dir=${EVENTS_DIR:-"$project_dir/events"}
retention_days=${DETECTION_RETENTION_DAYS:-${RETENTION_DAYS:-7}}
dry_run=${DAILY_DRY_RUN:-false}

if [[ ! "$retention_days" =~ ^[1-9][0-9]*$ ]]; then
  echo "DETECTION_RETENTION_DAYS must be a positive integer" >&2
  exit 64
fi

if [[ "$events_dir" != /* || "$events_dir" == / ]]; then
  echo "EVENTS_DIR must be a safe absolute path, not /" >&2
  exit 64
fi

if [[ ! -d "$events_dir" ]]; then
  echo "events directory does not exist; nothing to delete: $events_dir"
  exit 0
fi

retention_minutes=$((retention_days * 24 * 60))
deleted_count=0

while IFS= read -r -d '' event_file; do
  if [[ "$dry_run" == true ]]; then
    echo "would delete event file: $event_file"
  else
    rm -- "$event_file"
  fi
  ((deleted_count += 1))
done < <(find "$events_dir" -type f \( -name '*.jpg' -o -name '*.json' -o -name '*.mp4' \) -mmin "+$retention_minutes" -print0)

if [[ "$dry_run" != true ]]; then
  find "$events_dir" -depth -mindepth 1 -type d -empty -delete
fi
echo "$([ "$dry_run" == true ] && echo 'dry run: would delete' || echo 'deleted') $deleted_count expired event file(s)"
