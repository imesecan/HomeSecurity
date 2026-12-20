#!/usr/bin/env bash
set -Eeuo pipefail

project_dir=${PROJECT_DIR:-/home/imesecan/homesecu}
jobs_dir=${DAILY_JOBS_DIR:-"$project_dir/scripts/daily.d"}

if [[ ! -d "$jobs_dir" ]]; then
  echo "daily jobs directory does not exist: $jobs_dir" >&2
  exit 1
fi

echo "$(date --iso-8601=seconds) starting daily jobs"

job_count=0
for job in "$jobs_dir"/*.sh; do
  [[ -e "$job" ]] || continue
  if [[ ! -x "$job" ]]; then
    echo "skipping non-executable daily job: $job" >&2
    continue
  fi

  echo "$(date --iso-8601=seconds) running $(basename "$job")"
  "$job"
  ((job_count += 1))
done

echo "$(date --iso-8601=seconds) completed $job_count daily job(s)"
