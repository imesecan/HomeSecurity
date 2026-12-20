# Home Security Camera Viewer — User Manual

## Assumptions

- The server administrator has installed and configured the system.
- The dashboard may present up to four cameras; camera labels and available controls depend on the local installation.
- Users can view streams, operate supported PTZ controls, review events, and use the recording controls described here. Server configuration is handled by an administrator.

## 1. About this manual

This manual explains the features available in the Home Cameras web dashboard. The dashboard is designed for viewing cameras and reviewing activity from a browser on the trusted home network. The cameras and features shown depend on how the system administrator configured the server.

The dashboard has four main areas:

- **Live camera viewer** for choosing and reconnecting to camera streams.
- **Camera controls** for supported pan, tilt, zoom, and scan functions.
- **Recording controls** for checking and controlling continuous recording.
- **Recent events** for reviewing object detection snapshots and video clips.

## 2. Sign in and sign out

1. Open the Home Cameras address provided by the administrator.
2. Enter your assigned **Username** and **Password**, then select **Sign in**.
3. When finished, select **Sign out** in the top right of the dashboard.

The site may ask you to sign in again when your session expires. Repeated failed sign-in attempts are temporarily limited; if you are locked out, wait and try again or contact the administrator. Use the site’s HTTPS address whenever one is provided, especially when accessing it away from home.

## 3. View a live camera

After sign-in, the first configured camera loads automatically.

1. Open **Choose a camera** and select a camera by its configured label.
2. The selected camera’s live stream appears in the viewer. Stream controls are provided by the media player; playback starts muted automatically. The player supports its available playback controls and full-screen mode.
3. If the stream stops loading or freezes, select **Reconnect** to reload the current camera stream.
4. Select another camera at any time to switch streams.

The “Live” label identifies the live-view area; it is not a guarantee that every camera is currently reachable. A blank player or connection error can mean the camera, network, or media service is unavailable. Try **Reconnect** once, then contact the administrator if the stream remains unavailable. If the page says no cameras are configured or cannot load the camera list, the server configuration needs attention.

## 4. Move a supported camera (PTZ)

The movement pad sends pan, tilt, and zoom (PTZ) commands to the currently selected camera:

- **▲ / ▼**: tilt up or down.
- **◀ / ▶**: pan left or right.
- **Zoom + / Zoom −**: zoom in or out.
- **■**: send a stop command.

Each movement command is brief and stops automatically after about one second. The stop button can be used to stop movement sooner. The status below the controls reports whether the command was accepted or gives an error.

### Automatic scan

Select **Start Scan** to repeat a basic horizontal sweep: three short movements to the right, followed by three to the left, then repeat. Select **Stop Scan** to end the repeating sequence. The scan uses the currently selected camera; select the intended camera before starting it. Scanning runs in the open browser tab, so keep the dashboard open while it is active.

PTZ and scan work only when the selected camera has a compatible motor and its ONVIF PTZ service is configured. If the dashboard reports that PTZ is not configured or the camera rejects a command, select another camera or ask the administrator which cameras support movement.

## 5. Continuous recording

The recording indicator in the header shows the reported state of the configured recorders:

- **Recording**: all configured recording services report active.
- **Not recording**: not all configured recording services report active.
- **Recording status unavailable**: the dashboard could not obtain status from the server.

The indicator refreshes periodically (about every 15 seconds). It reports service status, not whether usable video is being received from every camera.

### Stop recording for the selected camera

1. Select the camera whose recording should stop.
2. Select **Stop Recording** and confirm in the browser prompt.

Camera stream naming may use paired paths, where two views share one recorder. In that configuration, stopping either paired view stops the shared recorder, and the confirmation/result may display the recorder’s name.

### Stop or start all recording

Select **Stop All** and confirm to stop all configured continuous recorders. The dashboard also stops the object-detection service. When all recorders are stopped, the button changes to **Start All**. Select it and confirm to start all recorders and the object-detection service again.

Use this control when you intentionally want to pause or resume system capture. The dashboard will show progress and a result message. If an operation fails, the message includes an error; the administrator may need to check the server’s recording services. The status indicator is refreshed after an operation.

## 6. Review recent detection events

The **Recent events** section shows the newest saved object-detection events. Each event card can include:

- The detected object label.
- The camera name.
- The detector’s confidence percentage.
- The event date and time, displayed in your browser’s local time zone.
- An annotated still image, or a playable video clip when the clip is available.

Use the **Show** menu to display 5, 10, 25, or 50 recent events. Select **Refresh** to load the gallery immediately. The gallery also refreshes automatically about every 30 seconds. Select the video’s play controls to review a clip; use the player’s timeline and volume controls as needed. If an event has no clip available, its still image is displayed instead.

A “No objects have been detected yet” message means no event evidence is currently available to show. Detection depends on the administrator’s configured object classes, cameras, and detection service. Objects generally need to be seen across multiple frames and move enough to qualify as an event; a stationary object may not create a new event. Detection events are not a complete record of everything that occurred, and an absent event does not prove that no activity happened.

Event files are retained for a configured period and may later be removed automatically. Events successfully uploaded to remote storage can remain visible in this gallery while they are kept on the server. Contact the administrator if an expected event is missing, an image or clip does not load, or the gallery shows an error.

## 7. Email notifications

If the administrator has configured email delivery, the detector sends notifications for newly detected **person** events. An email can include the camera, detection time in UTC, confidence, and an annotated image. Email is optional and may be delayed or fail if the mail service is unavailable. The dashboard’s event gallery is separate from email delivery; use it to review saved events.

## 8. Recording, event capture, and retention

Recording and detection depend on the server configuration. The dashboard reports whether the configured recording services are active, while detected events may include a still image and short clip. Events and recordings are kept only for the retention period selected by the administrator. Remote upload, when enabled, sends event bundles to SFTP; it does not upload continuous recordings. Ask the administrator about the configured retention period, upload destination, and whether these services are active. The [Admin Setup guide](ADMIN_SETUP.md#storage-and-retention-profile) explains the recommended example profile and storage planning.

## 9. Common issues

| What you see | What to try |
| --- | --- |
| Sign-in page returns after being idle | Sign in again; sessions expire after the configured period. |
| Incorrect username or password | Check spelling and keyboard layout. After repeated failures, wait before retrying. Contact the administrator if you still cannot sign in. |
| Live viewer is blank or stuck | Confirm the selected camera, then select **Reconnect**. If it persists, contact the administrator. |
| No cameras are configured / camera list cannot load | Contact the administrator; the server’s camera configuration or service may be unavailable. |
| PTZ command fails or camera does not move | Confirm the camera is selected and supports configured ONVIF PTZ. Try another camera or contact the administrator. |
| Recording status unavailable | Refresh the page after a short wait. If it persists, contact the administrator. |
| Stop/start recording reports an error | The recording service may be unavailable. Contact the administrator; they can inspect service status and logs. |
| No events appear | Select **Refresh**. Detection may be disabled, no configured object may have triggered an event, or older evidence may have expired. |
| Event image or video is missing | Refresh the gallery. The file may have expired or storage may be unavailable; contact the administrator if it continues. |

## 10. Privacy and safe use

Camera streams and event evidence can show private activity. Sign out on shared devices, keep your login private, and use the dashboard only from networks and devices you trust. Follow household and local rules for camera use and recording. Ask the administrator how long recordings and event evidence are retained and where uploaded copies are stored.

## 11. Administrator-configured behavior

Users cannot change camera names, detection classes, retention periods, email recipients, or upload settings from this dashboard. Ask the administrator about available cameras, PTZ support, recording schedules, event retention, and remote access. The admin installation and maintenance instructions are in [ADMIN_SETUP.md](ADMIN_SETUP.md); general service setup is in the [project README](../README.md).
