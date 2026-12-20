# Home Security Camera System — Administrator Setup

## Assumptions

This guide describes a generic four-camera deployment. Replace the example network values and camera stream URLs for the actual site; never put real credentials or private inventory data in shared documentation.

- Ubuntu Server 24.04 LTS on an 8-core CPU, 32 GB RAM, and nominal 1,000 GB HDD.
- The application runs under a non-root Linux account, with the project checked out at `~/homesecu`.
- The camera server uses `192.168.1.100` on a private `192.168.1.0/24` network. Four cameras have reserved addresses `192.168.1.201` through `192.168.1.204`.
- Cameras provide H.264 main streams, initially around 1080p/15 fps and 2 Mbps per camera. A lower-bitrate substream may be used for detection when supported.
- The initial target is seven days of continuous recording and event retention. Actual retention depends on measured bitrate and event volume.
- Examples use generic MediaMTX paths `camera-01` through `camera-04`.

## Prerequisites

The host and application dependencies are assumed to be installed and ready before following the configuration steps below. This guide does not cover installing or administering these packages.

| Prerequisite | Use |
| --- | --- |
| Ubuntu Server 24.04 LTS | Supported example operating system; user-level systemd services are used. |
| Node.js 20.6 or later, npm, and PM2 | Runs and supervises the authenticated web viewer. |
| Python 3, `venv`, and the detector's Python dependencies | Runs object detection when enabled. |
| FFmpeg and FFprobe | Records camera streams and creates event clips. |
| MediaMTX | Proxies camera RTSP streams and serves browser WebRTC streams. It must be installed and available as a user service. |
| `curl` with SFTP support, OpenSSH client, and an SFTP destination | Required only for remote event uploads. |
| Nginx and a TLS certificate | Optional; use when exposing the viewer through a reverse proxy or HTTPS endpoint. Keep direct application and MediaMTX ports protected. |
| PostgreSQL | Not used by the current application. Install it only if another service on the host requires it. |

The application source and Node/Python dependencies should already be installed in `~/homesecu`. Ensure the standard service account can read its configuration and write its recordings, event, log, and data directories. Run camera and application services as that account, not as root.

## 1. Prepare the camera network

For each camera, change factory credentials, enable RTSP, and use H.264. Enable ONVIF only when PTZ controls are needed. Reserve its address in DHCP and disable UPnP, automatic port forwarding, and vendor cloud/P2P access when they are not needed. Where practical, place cameras on an isolated VLAN that allows the camera server to reach camera RTSP and ONVIF ports but blocks camera internet access.

| Generic camera path | Example reserved address |
| --- | --- |
| `camera-01` | `192.168.1.201` |
| `camera-02` | `192.168.1.202` |
| `camera-03` | `192.168.1.203` |
| `camera-04` | `192.168.1.204` |

Do not expose camera RTSP or ONVIF ports to the internet. Record actual camera paths, stream URLs, codecs, observed frame rates, and physical locations in a private inventory, not in the repository.

## 2. Configure MediaMTX and the application

Start from [`config/mediamtx.example.yml`](../config/mediamtx.example.yml). Keep one `paths:` entry per camera and use the exact same path in `CAMERAS` and, when enabled, `DETECTION_CAMERAS`. Replace the example camera IP, RTSP port, stream path, username, and password with site values. Use distinct camera accounts where supported and URL-encode reserved characters in credentials.

Set RTSP transport to TCP as in the example. `sourceOnDemand: true` lets MediaMTX connect to a camera only while a client reads that stream. Keep the completed `config/mediamtx.yml` private and readable only by the service account. Do not commit it; it contains camera credentials. Keep MediaMTX's web/signaling listener on localhost or firewall it from the LAN so it cannot bypass viewer authentication. Permit the required WebRTC media traffic from trusted viewers.

In the private `.env`, align the dashboard and detector paths with the MediaMTX configuration. For the assumed four-camera profile, the relevant starting values are:

```dotenv
CAMERAS=camera-01:Camera 1,camera-02:Camera 2,camera-03:Camera 3,camera-04:Camera 4
DETECTION_CAMERAS=camera-01,camera-02,camera-03,camera-04
RECORDING_SEGMENT_SECONDS=300
RETENTION_DAYS=7
DETECTION_FPS=1
DETECTION_IMAGE_SIZE=416
DETECTION_CONFIDENCE=0.50
DETECTION_CLIP_BEFORE_SECONDS=8
DETECTION_CLIP_AFTER_SECONDS=8
DETECTION_RETENTION_DAYS=7
```

Use [`../.env.example`](../.env.example) as the complete variable reference. Set the required viewer username and generated password hash. Keep `.env` private and do not share it; it contains credentials and may contain private endpoints. For LAN access, bind the viewer only to the trusted interface/network. For remote access, use HTTPS and enable secure cookies.

## 3. Verify streams and recording quality

Before enabling continuous recording, verify that each configured camera path works through MediaMTX and that its H.264 stream is playable. Check the stream's measured resolution, frame rate, and bitrate during both day and night. Recording copies the camera's video without re-encoding, so quality and bitrate must be set on the camera. A main stream can feed the recorder while a supported lower-bitrate substream feeds detection.

Use the repository's recorder unit `systemd/user/camera-recorder@.service` for each configured recording path. After enabling a recorder, verify that playable MP4 segments appear in the configured recording directory. Segment length is five minutes by default. The dashboard's **Stop Recording** action can stop the associated recorder; **Stop All** also stops detection.

## 4. Detection and event evidence

The detector uses the configured YOLO model and classes, analyzes each configured RTSP stream at `DETECTION_FPS`, and saves event metadata, an annotated JPEG, and an H.264 clip. The example profile starts at one inference frame per second per camera on the 8-core CPU. Measure CPU use and stream stability under typical load before raising it; two frames per second per camera is a possible measured increase, not a guaranteed capacity. Detection samples frames and requires repeated observations and movement, so it is not a frame-by-frame archive of all activity.

The default event clip contains eight seconds before and after a qualifying event. `DETECTION_CLIP_FPS`, `DETECTION_CLIP_WIDTH`, `DETECTION_EVENT_IMAGE_WIDTH`, confidence, classes, and movement thresholds can be adjusted in `.env`. If SMTP is configured, person detections can also generate email alerts. Email delivery is optional and runs independently from dashboard event storage.

## 5. Storage and retention profile

For continuous recording, estimate daily storage from the measured aggregate camera bitrate:

```text
GB/day ≈ total camera Mbps × 10.8
```

At 2 Mbps per camera, four cameras use about 86.4 GB/day, or about 605 GB over seven days. Reserving roughly 20% of a nominal 1,000 GB disk leaves about 800 GB for recordings and event data, so seven days is a reasonable starting retention value for this example. At 4 Mbps per camera, seven days would require about 1,210 GB before event evidence; reduce bitrate or retention in that case. Drive manufacturers use decimal capacity, and actual filesystem space is lower. Measure the real streams and monitor free space after deployment.

`RETENTION_DAYS` controls continuous recording cleanup. `DETECTION_RETENTION_DAYS` controls local event metadata, images, and clips; uploaded event files are moved to `UPLOADED_EVENTS_DIR` and cleaned up using the detection retention setting. Daily cleanup is performed by `scripts/daily-jobs.sh` and its user timer. Preview cleanup with `DAILY_DRY_RUN=true` before relying on automatic deletion. Retention deletes expired files but does not enforce a free-space threshold.

## 6. Remote event upload

Remote upload is optional. It sends complete event bundles (JSON, JPEG, and MP4) to SFTP; it does not send continuous recordings. Configure `UPLOADER_PASSWORD`, `UPLOAD_HOST`, `UPLOAD_USER`, `UPLOAD_REMOTE_DIR`, `UPLOAD_KEY_FILE`, `UPLOAD_HOST_KEY_SHA256`, and `UPLOAD_MAX_MB` in the private `.env`. Set the local `EVENTS_DIR` and `UPLOADED_EVENTS_DIR` as well. The values in `.env.example` are placeholders.

The uploader timer runs every minute. Each run is limited to `UPLOAD_MAX_MB` (25 MiB by default); complete bundles are moved to the local uploaded-events directory only after successful upload. A bundle larger than the limit is skipped. Verify the SFTP host fingerprint through a trusted channel, protect the private key, and confirm remote storage capacity and retention. Use `UPLOAD_DRY_RUN=true` to inspect a batch before enabling transfers. Check the uploader service logs if the queue grows or transfers fail.

## 7. Service operations and troubleshooting

Use user-level systemd services for MediaMTX, camera recorders, detector, uploader, and daily maintenance. The included unit and timer files are under [`systemd/user`](../systemd/user/). Enable only services corresponding to configured paths and optional features. For unattended operation, the Linux administrator must enable lingering for the service account so its user services can start without an interactive login.

Useful commands for an already-installed service include:

```bash
systemctl --user status mediamtx --no-pager
journalctl --user -u mediamtx -n 50 --no-pager
systemctl --user list-timers
```

If a port is busy, inspect existing processes before starting another instance. For camera failures, check the camera's reserved address, RTSP URL, credentials, and MediaMTX logs. For disk pressure, compare measured bitrates and event volume with the retention estimate. For more detail on dashboard behavior, see the [Users Manual](USERS_MANUAL.md); for viewer process commands, see the [README](../README.md).
