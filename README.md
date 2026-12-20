# Home security

## Product overview
<img src="./docs/images/homepage.jpg" height="200" />

HomeSecurity is a self-hosted home surveillance dashboard designed to discover, monitor, record, and manage IP cameras from a centralized web interface.

It automatically discovers compatible cameras using ONVIF and retrieves their configuration and streaming capabilities. Camera video is captured through RTSP, enabling live viewing and continuous recording. Integrated object detection, powered by the Python-based YOLO library, analyzes camera streams to identify people, vehicles, and other configurable object categories using detection settings supplied through environment variables.

HomeSecurity provides a comprehensive set of surveillance features, including:

+ Camera discovery and configuration: Automatically discover ONVIF-compatible cameras and configure their streaming capabilities.
+ Authenticated live viewing: Access live camera streams through a secured web interface.
+ PTZ camera controls: Remotely control supported pan, tilt, and zoom functionality.
+ Continuous recording: Start, stop, and manage camera recording operations.
+ AI-powered object detection: Identify people, vehicles, and other supported objects using YOLO-based detection.
+ Event snapshots and video clips: Automatically capture images and video clips associated with detected objects.
+ Detection gallery: Browse recent detection events, including snapshots and associated video recordings.

Optional integrations extend the system's capabilities with automated notifications and remote evidence storage:

+ Email notifications: Send alerts when people are detected by configured cameras.
+ Remote SFTP storage: Automatically upload detection events, snapshots, and video recordings as event bundles to a remote SFTP server.
+ Automated retention management: Automatically remove recordings and detection evidence according to configurable retention policies.

HomeSecurity is designed to provide a centralized, extensible, and privacy-conscious surveillance solution while keeping camera management, video recording, object detection, and event storage under your control through self-hosted infrastructure.

# Assumptions

The examples in this README are based on the following reference environment:

+ **Operating system**: Ubuntu 24.04 LTS.
+ **Hardware**: 8-core CPU, 32 GB RAM, and a nominal 1-TB HDD
+ **Number of cameras**: Four H.264-compatible IP cameras.
+ **Camera resolution**: 1080p (1920 × 1080).
+ **Frame rate**: 15 FPS.
+ **Video bitrate**: Approximately 2 Mbps per camera.
+ **Network**: Private LAN using the 192.168.1.0/24 subnet.
+ **Recording server IP address**: 192.168.1.100.
+ **Camera IP addresses**:
  + **Camera 1**: 192.168.1.201
  + **Camera 2**: 192.168.1.202
  + **Camera 3**: 192.168.1.203
  + **Camera 4**: 192.168.1.204
        
For usage instructions, see the [Users Manual](docs/USERS_MANUAL.md), including [live viewing](docs/USERS_MANUAL.md#3-view-a-live-camera), [PTZ controls](docs/USERS_MANUAL.md#4-move-a-supported-camera-ptz), [recording](docs/USERS_MANUAL.md#5-continuous-recording), and [detection events](docs/USERS_MANUAL.md#6-review-recent-detection-events). Administrators can use the [Admin Setup guide](docs/ADMIN_SETUP.md) for camera and service configuration, [storage and retention planning](docs/ADMIN_SETUP.md#storage-and-retention-profile), and [remote event uploads](docs/ADMIN_SETUP.md#remote-event-upload).

## Live camera viewer

The Node viewer requires a login, displays MediaMTX WebRTC streams, and lets
the viewer choose a camera. Camera paths in `CAMERAS` must match the paths in
`config/mediamtx.yml`.

First generate a password hash (the password itself is never stored):

```sh
npm run hash-password
```

Add the generated hash and viewer settings to `.env`:

```dotenv
AUTH_USERNAME=admin
AUTH_PASSWORD_HASH=scrypt$GENERATED_SALT$GENERATED_HASH
CAMERAS=camera-01:Camera 1,camera-02:Camera 2,camera-03:Camera 3,camera-04:Camera 4
HOST=0.0.0.0
```

Start and manage the viewer with PM2:

```sh
npm start
npm run status
npm run logs
npm run restart
npm run stop
```

PM2 keeps the viewer running and restarts it after a failure. To restore the
saved PM2 process list after a server reboot, run `npx pm2 save`, then follow
the platform-specific command printed by `npx pm2 startup`. The startup command
usually requires administrator privileges.

Open `http://127.0.0.1:3000`. To reach the page from another device on the
local network, set `HOST=0.0.0.0` and open port 3000 only on the trusted LAN.
Node proxies authenticated WebRTC signaling to MediaMTX at
`MEDIAMTX_WEBRTC_TARGET` (default `http://127.0.0.1:8889`). Bind MediaMTX's HTTP
listener to localhost or block port 8889 at the firewall so users cannot bypass
the login. MediaMTX's WebRTC media/ICE port still needs to be reachable by
viewers on the trusted network.

For remote access, serve Node through HTTPS and set `COOKIE_SECURE=true`.

## Object detection

The Python detector reads configured MediaMTX RTSP streams, detects selected
objects with YOLO, and writes an annotated JPEG plus JSON metadata for each
event. It also creates an H.264 clip containing eight seconds before and eight
seconds after the detection. The authenticated dashboard displays and plays the
newest events. For the four-camera CPU example in this document, begin at one
inference frame per second per camera and raise it only after measuring CPU
headroom and stream stability.

Add the `DETECTION_*` settings from `.env.example` to `.env`, then install the
isolated Python environment:

```sh
chmod 750 scripts/setup-detector.sh
./scripts/setup-detector.sh
```

Install and start the user service:

```sh
chmod 750 detector/detect.py
ln -sfn "$PWD/systemd/user/homesecu-detector.service" ~/.config/systemd/user/homesecu-detector.service
systemctl --user daemon-reload
systemctl --user enable --now homesecu-detector.service
journalctl --user -u homesecu-detector.service -f
```

The default model is downloaded on the detector's first start. Detection event
evidence is deleted daily after `DETECTION_RETENTION_DAYS`.

Detections are tracked between inference frames. An event is created only after
the same object has been observed for `DETECTION_CONSECUTIVE_FRAMES` and its box
has moved by at least `DETECTION_MOVEMENT_PERCENT` percent of the frame diagonal.
This records objects moving into or out of view without repeatedly recording
stationary vehicles or other objects already in the scene.

When `SMTP_HOST` and `SMTP_TOEMAIL` are configured, each new `person` event
queues an email containing its camera, UTC timestamp, confidence, and annotated
JPEG. Email delivery runs in a background worker and does not block detection.
Use `SMTP_SECURE=false` with STARTTLS services such as port 587, or
`SMTP_SECURE=true` for implicit-TLS services such as port 465. Format a named
sender as `SMTP_FROM="Home Security <notifications@example.com>"`.

Event bundles use UTC daily folders and compact filenames. The names below are
illustrative only:

```text
events/0820/233000-camera-01-a1b2c3d4.json
events/0820/233000-camera-01-a1b2c3d4.jpg
events/0820/233000-camera-01-a1b2c3d4.mp4
```

The uploader preserves the daily folder on the SFTP server. Older event layouts
remain supported and are not renamed automatically.

## Remote event uploads

The event uploader runs every minute and sends complete JSON, JPEG, and MP4
event bundles to the configured SFTP server using the uploader private key,
preserving their paths relative to `EVENTS_DIR`.
Each run is capped at `UPLOAD_MAX_MB` (25 MiB by default). Files move to
`UPLOADED_EVENTS_DIR` only after every file in the selected batch uploads
successfully; remaining events are handled by later runs.

The uploader pins the remote SSH host key. If the server is rebuilt, verify its
new fingerprint out of band before changing `UPLOAD_HOST_KEY_SHA256`.

```sh
chmod 750 scripts/upload-events.sh
ln -sfn "$PWD/systemd/user/homesecu-event-uploader.service" ~/.config/systemd/user/homesecu-event-uploader.service
ln -sfn "$PWD/systemd/user/homesecu-event-uploader.timer" ~/.config/systemd/user/homesecu-event-uploader.timer
systemctl --user daemon-reload
systemctl --user enable --now homesecu-event-uploader.timer
systemctl --user list-timers homesecu-event-uploader.timer
journalctl --user -u homesecu-event-uploader.service
```

## Daily maintenance

`scripts/daily-jobs.sh` runs every executable `.sh` file in `scripts/daily.d`.
The included retention jobs delete `.mp4` recordings and detection event
evidence after their configured retention periods.

Continuous recordings are organized by generic camera path and local calendar day:

```text
recordings/camera-01/0818/201502.mp4
```

The recorder rolls at midnight, creates the new `MMDD` directory, and continues
with `HHMMSS.mp4` filenames. Existing flat `YYYYMMDD-HHMMSS.mp4` recordings can
be migrated with `scripts/organize-recordings.sh`.

Preview expired recordings without deleting anything:

```sh
DAILY_DRY_RUN=true ./scripts/daily-jobs.sh
```

Install and enable the user-level timer:

```sh
chmod 750 scripts/daily-jobs.sh scripts/daily.d/*.sh
mkdir -p ~/.config/systemd/user
ln -sfn "$PWD/systemd/user/homesecu-daily.service" ~/.config/systemd/user/homesecu-daily.service
ln -sfn "$PWD/systemd/user/homesecu-daily.timer" ~/.config/systemd/user/homesecu-daily.timer
systemctl --user daemon-reload
systemctl --user enable --now homesecu-daily.timer
```

Run all daily jobs immediately or inspect their schedule and logs:

```sh
systemctl --user start homesecu-daily.service
systemctl --user list-timers homesecu-daily.timer
journalctl --user -u homesecu-daily.service
```
