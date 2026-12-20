#!/usr/bin/env bash
set -Eeuo pipefail

project_dir=${PROJECT_DIR:-/home/imesecan/homesecu}
venv_dir=${DETECTOR_VENV_DIR:-"$project_dir/.venv-detector"}

python3 -m venv "$venv_dir"
"$venv_dir/bin/python" -m pip install --upgrade pip
"$venv_dir/bin/python" -m pip install \
  torch==2.2.2+cpu torchvision==0.17.2+cpu \
  --index-url https://download.pytorch.org/whl/cpu
"$venv_dir/bin/python" -m pip install -r "$project_dir/detector/requirements.txt"

echo "detector environment installed at $venv_dir"
