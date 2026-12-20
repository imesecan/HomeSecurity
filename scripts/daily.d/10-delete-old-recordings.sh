#!/usr/bin/env bash
set -Eeuo pipefail

project_dir=${PROJECT_DIR:-/home/imesecan/homesecu}
recordings_dir=${RECORDINGS_DIR:-"$project_dir/recordings"}
retention_days=${RETENTION_DAYS:-7}
dry_run=${DAILY_DRY_RUN:-false}

if [[ ! "$retention_days" =~ ^[1-9][0-9]*$ ]]; then
  echo "RETENTION_DAYS must be a positive integer" >&2
  exit 64
fi

if [[ "$recordings_dir" != /* || "$recordings_dir" == / ]]; then
  echo "RECORDINGS_DIR must be a safe absolute path, not /" >&2
  exit 64
fi

if [[ ! -d "$recordings_dir" ]]; then
  echo "recordings directory does not exist; nothing to delete: $recordings_dir"
  exit 0
fi

retention_minutes=$((retention_days * 24 * 60))
deleted_count=0

while IFS= read -r -d '' recording; do
  if [[ "$dry_run" == true ]]; then
    echo "would delete: $recording"
  else
    rm -- "$recording"
    echo "deleted: $recording"
  fi
  ((deleted_count += 1))
done < <(find "$recordings_dir" -type f -name '*.mp4' -mmin "+$retention_minutes" -print0)

if [[ "$dry_run" != true ]]; then
  find "$recordings_dir" -depth -mindepth 1 -type d -empty -delete
fi

if [[ "$dry_run" == true ]]; then
  echo "dry run: $deleted_count recording(s) are older than $retention_days day(s)"
else
  echo "deleted $deleted_count recording(s) older than $retention_days day(s)"
fi
