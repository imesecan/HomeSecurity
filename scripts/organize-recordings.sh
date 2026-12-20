#!/usr/bin/env bash
set -Eeuo pipefail

project_dir=${PROJECT_DIR:-/home/imesecan/homesecu}
recordings_dir=${RECORDINGS_DIR:-"$project_dir/recordings"}
dry_run=${ORGANIZE_DRY_RUN:-false}

if [[ "$recordings_dir" != /* || "$recordings_dir" == / || ! -d "$recordings_dir" ]]; then
  echo "RECORDINGS_DIR must be an existing safe absolute path, not /" >&2
  exit 64
fi

moved_count=0
while IFS= read -r -d '' recording; do
  filename=$(basename "$recording")
  if [[ ! "$filename" =~ ^[0-9]{4}([0-9]{4})-([0-9]{6})\.mp4$ ]]; then
    continue
  fi

  day=${BASH_REMATCH[1]}
  recording_time=${BASH_REMATCH[2]}
  camera_dir=$(dirname "$recording")
  destination_dir="$camera_dir/$day"
  destination="$destination_dir/$recording_time.mp4"

  if [[ -e "$destination" ]]; then
    echo "refusing to overwrite existing recording: $destination" >&2
    exit 1
  fi

  if [[ "$dry_run" == true ]]; then
    echo "would move: $recording -> $destination"
  else
    mkdir -p "$destination_dir"
    mv -- "$recording" "$destination"
  fi
  ((moved_count += 1))
done < <(find "$recordings_dir" -mindepth 2 -maxdepth 2 -type f -name '*.mp4' -print0)

echo "$([ "$dry_run" == true ] && echo 'dry run: would move' || echo 'moved') $moved_count recording(s)"
