#!/usr/bin/env bash
set -Eeuo pipefail

project_dir=${PROJECT_DIR:-/home/imesecan/homesecu}
events_dir=${EVENTS_DIR:-"$project_dir/events"}
uploaded_dir=${UPLOADED_EVENTS_DIR:-"$project_dir/uploaded-events"}
upload_host=${UPLOAD_HOST:-206.189.197.177}
upload_user=${UPLOAD_USER:-uploader}
upload_remote_dir=${UPLOAD_REMOTE_DIR:-/upload}
upload_key_file=${UPLOAD_KEY_FILE:-"$project_dir/keys/uploader_rsa"}
upload_max_mb=${UPLOAD_MAX_MB:-25}
dry_run=${UPLOAD_DRY_RUN:-false}
host_key_sha256=${UPLOAD_HOST_KEY_SHA256:-v+LrzETLe/gAr62RTDZXGiF8+SO39d282bSK0hNIekY}

if [[ -z "${UPLOADER_PASSWORD:-}" ]]; then
  echo "UPLOADER_PASSWORD is required" >&2
  exit 64
fi
if [[ "$UPLOADER_PASSWORD" == *$'\n'* || "$UPLOADER_PASSWORD" == *$'\r'* ]]; then
  echo "UPLOADER_PASSWORD must not contain newlines" >&2
  exit 64
fi
if [[ ! "$upload_max_mb" =~ ^[1-9][0-9]*$ ]]; then
  echo "UPLOAD_MAX_MB must be a positive integer" >&2
  exit 64
fi
if [[ "$events_dir" != /* || "$events_dir" == / || "$uploaded_dir" != /* || "$uploaded_dir" == / ]]; then
  echo "event directories must be safe absolute paths, not /" >&2
  exit 64
fi
if [[ ! "$upload_user" =~ ^[A-Za-z_][A-Za-z0-9_-]*$ || ! "$upload_host" =~ ^[A-Za-z0-9.-]+$ ]]; then
  echo "UPLOAD_USER or UPLOAD_HOST is invalid" >&2
  exit 64
fi
if [[ "$upload_remote_dir" != /* || "$upload_remote_dir" == *..* ]]; then
  echo "UPLOAD_REMOTE_DIR must be a safe absolute path" >&2
  exit 64
fi
if [[ ! -f "$upload_key_file" || ! -r "$upload_key_file" ]]; then
  echo "UPLOAD_KEY_FILE must reference a readable private key" >&2
  exit 66
fi

mkdir -p "$events_dir" "$uploaded_dir" "$project_dir/data"
exec 9>"$project_dir/data/upload-events.lock"
if ! flock -n 9; then
  echo "another event upload is already running"
  exit 0
fi

max_bytes=$((upload_max_mb * 1024 * 1024))
batch_bytes=0
declare -a batch_files=()

while IFS= read -r metadata; do
  event_base=${metadata%.json}
  snapshot="$event_base.jpg"
  clip="$event_base.mp4"
  [[ -f "$snapshot" && -f "$clip" ]] || continue

  bundle_bytes=$(($(stat -c %s "$metadata") + $(stat -c %s "$snapshot") + $(stat -c %s "$clip")))
  if ((bundle_bytes > max_bytes)); then
    echo "skipping event larger than ${upload_max_mb}MB: $event_base" >&2
    continue
  fi
  if ((batch_bytes + bundle_bytes > max_bytes)); then
    break
  fi

  batch_files+=("$metadata" "$snapshot" "$clip")
  batch_bytes=$((batch_bytes + bundle_bytes))
done < <(find "$events_dir" -type f -name '*.json' ! -name '.*' -print | sort)

if ((${#batch_files[@]} == 0)); then
  echo "no complete event bundles are ready to upload"
  exit 0
fi

event_count=$((${#batch_files[@]} / 3))
if [[ "$dry_run" == true ]]; then
  echo "dry run: would upload $event_count event(s), $batch_bytes byte(s)"
  printf 'would upload: %s\n' "${batch_files[@]}"
  exit 0
fi

credential_file=$(mktemp)
chmod 600 "$credential_file"
trap 'rm -f -- "$credential_file"' EXIT
escaped_password=${UPLOADER_PASSWORD//\\/\\\\}
escaped_password=${escaped_password//\"/\\\"}
printf 'user = "%s:"\npass = "%s"\n' "$upload_user" "$escaped_password" >"$credential_file"

for local_file in "${batch_files[@]}"; do
  relative_path=${local_file#"$events_dir"/}
  curl \
    --silent --show-error --fail \
    --config "$credential_file" \
    --hostpubsha256 "$host_key_sha256" \
    --key "$upload_key_file" \
    --ftp-create-dirs \
    --upload-file "$local_file" \
    "sftp://$upload_host$upload_remote_dir/$relative_path"
done

for local_file in "${batch_files[@]}"; do
  relative_path=${local_file#"$events_dir"/}
  archive_path="$uploaded_dir/$relative_path"
  mkdir -p "$(dirname "$archive_path")"
  mv -- "$local_file" "$archive_path"
done

echo "uploaded and archived $event_count event(s), $batch_bytes byte(s)"
