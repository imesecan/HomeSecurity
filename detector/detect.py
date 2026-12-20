#!/usr/bin/env python3
"""Detect configured objects in MediaMTX camera streams and save event evidence."""

from __future__ import annotations

import json
import logging
import os
import queue
import signal
import smtplib
import ssl
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import formatdate
from pathlib import Path

import cv2
import numpy as np
from ultralytics import YOLO


LOG = logging.getLogger("homesecu-detector")
STOP = threading.Event()


def positive_int(name: str, default: int) -> int:
    value = int(os.getenv(name, str(default)))
    if value <= 0:
        raise ValueError(f"{name} must be a positive integer")
    return value


def positive_float(name: str, default: float) -> float:
    value = float(os.getenv(name, str(default)))
    if value <= 0:
        raise ValueError(f"{name} must be positive")
    return value


def boolean_env(name: str, default: bool = False) -> bool:
    value = os.getenv(name, str(default)).strip().lower()
    if value in {"1", "true", "yes", "on"}:
        return True
    if value in {"0", "false", "no", "off"}:
        return False
    raise ValueError(f"{name} must be true or false")


def camera_paths() -> list[str]:
    configured = os.getenv("DETECTION_CAMERAS") or os.getenv("CAMERAS", "front-camera")
    paths = [item.split(":", 1)[0].strip() for item in configured.split(",") if item.strip()]
    if not paths or any(not path.replace("-", "").replace("_", "").isalnum() for path in paths):
        raise ValueError("DETECTION_CAMERAS contains an invalid camera path")
    return paths


@dataclass(frozen=True)
class Config:
    cameras: list[str]
    model: str
    classes: list[str]
    confidence: float
    image_size: int
    fps: float
    cooldown_seconds: int
    consecutive_frames: int
    movement_percent: float
    track_iou: float
    track_missing_frames: int
    rtsp_base: str
    events_dir: Path
    clip_before_seconds: int
    clip_after_seconds: int
    clip_fps: int
    clip_width: int
    event_image_width: int
    smtp_host: str
    smtp_port: int
    smtp_secure: bool
    smtp_user: str
    smtp_password: str
    smtp_from: str
    smtp_recipients: list[str]

    @classmethod
    def load(cls) -> "Config":
        project_dir = Path(os.getenv("PROJECT_DIR", "/home/imesecan/homesecu"))
        confidence = positive_float("DETECTION_CONFIDENCE", 0.50)
        if confidence > 1:
            raise ValueError("DETECTION_CONFIDENCE must not exceed 1")
        movement_percent = positive_float("DETECTION_MOVEMENT_PERCENT", 2.0)
        track_iou = positive_float("DETECTION_TRACK_IOU", 0.15)
        if movement_percent > 100:
            raise ValueError("DETECTION_MOVEMENT_PERCENT must not exceed 100")
        if track_iou > 1:
            raise ValueError("DETECTION_TRACK_IOU must not exceed 1")
        return cls(
            cameras=camera_paths(),
            model=os.getenv("DETECTION_MODEL", "yolo26n.pt"),
            classes=[name.strip().lower() for name in os.getenv(
                "DETECTION_CLASSES", "person,car,truck,motorcycle,bicycle"
            ).split(",") if name.strip()],
            confidence=confidence,
            image_size=positive_int("DETECTION_IMAGE_SIZE", 416),
            fps=positive_float("DETECTION_FPS", 2.0),
            cooldown_seconds=positive_int("DETECTION_COOLDOWN_SECONDS", 30),
            consecutive_frames=positive_int("DETECTION_CONSECUTIVE_FRAMES", 2),
            movement_percent=movement_percent,
            track_iou=track_iou,
            track_missing_frames=positive_int("DETECTION_TRACK_MISSING_FRAMES", 3),
            rtsp_base=os.getenv("RTSP_PROXY_BASE", "rtsp://127.0.0.1:8554").rstrip("/"),
            events_dir=Path(os.getenv("EVENTS_DIR", str(project_dir / "events"))).resolve(),
            clip_before_seconds=positive_int("DETECTION_CLIP_BEFORE_SECONDS", 8),
            clip_after_seconds=positive_int("DETECTION_CLIP_AFTER_SECONDS", 8),
            clip_fps=positive_int("DETECTION_CLIP_FPS", 8),
            clip_width=positive_int("DETECTION_CLIP_WIDTH", 960),
            event_image_width=positive_int("DETECTION_EVENT_IMAGE_WIDTH", 1600),
            smtp_host=os.getenv("SMTP_HOST", "").strip(),
            smtp_port=positive_int("SMTP_PORT", 587),
            smtp_secure=boolean_env("SMTP_SECURE"),
            smtp_user=os.getenv("SMTP_USER", "").strip(),
            smtp_password=os.getenv("SMTP_PASSWORD", ""),
            smtp_from=os.getenv("SMTP_FROM", "").strip(),
            smtp_recipients=[address.strip() for address in os.getenv("SMTP_TOEMAIL", "").split(",") if address.strip()],
        )


@dataclass
class PendingClip:
    output_path: Path
    metadata_path: Path
    frames: list[bytes]
    remaining_frames: int


@dataclass(frozen=True)
class EmailNotification:
    camera: str
    confidence: float
    timestamp: str
    image_path: Path


def box_iou(left: list[float], right: list[float]) -> float:
    intersection_width = max(0.0, min(left[2], right[2]) - max(left[0], right[0]))
    intersection_height = max(0.0, min(left[3], right[3]) - max(left[1], right[1]))
    intersection = intersection_width * intersection_height
    left_area = max(0.0, left[2] - left[0]) * max(0.0, left[3] - left[1])
    right_area = max(0.0, right[2] - right[0]) * max(0.0, right[3] - right[1])
    union = left_area + right_area - intersection
    return intersection / union if union else 0.0


def box_center(box: list[float]) -> tuple[float, float]:
    return ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)


@dataclass
class ObjectTrack:
    object_class: str
    first_box: list[float]
    last_box: list[float]
    observations: int = 1
    missed_frames: int = 0
    event_created: bool = False


class MotionTracker:
    """Associate detections over time and report tracks with real displacement."""

    def __init__(self, minimum_observations: int, movement_percent: float,
                 minimum_iou: float, maximum_missing_frames: int) -> None:
        self.minimum_observations = minimum_observations
        self.movement_ratio = movement_percent / 100
        self.minimum_iou = minimum_iou
        self.maximum_missing_frames = maximum_missing_frames
        self.tracks: list[ObjectTrack] = []

    def update(self, detections: list[dict], frame_width: int, frame_height: int) -> list[dict]:
        diagonal = max(1.0, (frame_width ** 2 + frame_height ** 2) ** 0.5)
        unmatched_tracks = set(range(len(self.tracks)))
        unmatched_detections = set(range(len(detections)))
        candidates: list[tuple[float, int, int]] = []

        for track_index, track in enumerate(self.tracks):
            track_x, track_y = box_center(track.last_box)
            for detection_index, detection in enumerate(detections):
                if detection["class"] != track.object_class:
                    continue
                overlap = box_iou(track.last_box, detection["box"])
                detection_x, detection_y = box_center(detection["box"])
                center_distance = ((track_x - detection_x) ** 2 + (track_y - detection_y) ** 2) ** 0.5
                if overlap >= self.minimum_iou or center_distance <= diagonal * 0.10:
                    score = overlap - center_distance / diagonal
                    candidates.append((score, track_index, detection_index))

        matches: list[tuple[int, int]] = []
        for _score, track_index, detection_index in sorted(candidates, reverse=True):
            if track_index in unmatched_tracks and detection_index in unmatched_detections:
                unmatched_tracks.remove(track_index)
                unmatched_detections.remove(detection_index)
                matches.append((track_index, detection_index))

        events: list[dict] = []
        for track_index, detection_index in matches:
            track = self.tracks[track_index]
            detection = detections[detection_index]
            track.last_box = detection["box"]
            track.observations += 1
            track.missed_frames = 0
            first_x, first_y = box_center(track.first_box)
            current_x, current_y = box_center(track.last_box)
            center_movement = ((first_x - current_x) ** 2 + (first_y - current_y) ** 2) ** 0.5
            first_width = track.first_box[2] - track.first_box[0]
            first_height = track.first_box[3] - track.first_box[1]
            current_width = track.last_box[2] - track.last_box[0]
            current_height = track.last_box[3] - track.last_box[1]
            size_movement = ((first_width - current_width) ** 2 + (first_height - current_height) ** 2) ** 0.5
            movement = max(center_movement, size_movement)
            if (not track.event_created
                    and track.observations >= self.minimum_observations
                    and movement >= diagonal * self.movement_ratio):
                track.event_created = True
                events.append({**detection, "_track": track})

        for track_index in unmatched_tracks:
            self.tracks[track_index].missed_frames += 1
        self.tracks = [
            track for track in self.tracks
            if track.missed_frames <= self.maximum_missing_frames
        ]
        for detection_index in unmatched_detections:
            detection = detections[detection_index]
            self.tracks.append(ObjectTrack(
                object_class=detection["class"],
                first_box=detection["box"],
                last_box=detection["box"],
            ))
        return events


class Detector:
    def __init__(self, config: Config) -> None:
        self.config = config
        self.model = YOLO(config.model)
        self.inference_lock = threading.Lock()
        self.clip_queue: queue.Queue[PendingClip] = queue.Queue()
        self.email_queue: queue.Queue[EmailNotification] = queue.Queue()
        names = self.model.names
        self.class_ids = {
            int(class_id): name
            for class_id, name in names.items()
            if name.lower() in config.classes
        }
        missing = sorted(set(config.classes) - {name.lower() for name in self.class_ids.values()})
        if missing:
            raise ValueError(f"model does not contain configured classes: {', '.join(missing)}")
        if not self.class_ids:
            raise ValueError("DETECTION_CLASSES must contain at least one model class")
        if config.smtp_host and config.smtp_recipients and not config.smtp_from:
            raise ValueError("SMTP_FROM is required when email notifications are enabled")
        config.events_dir.mkdir(parents=True, exist_ok=True)

    @property
    def email_enabled(self) -> bool:
        return bool(self.config.smtp_host and self.config.smtp_recipients)

    def send_email(self, notification: EmailNotification) -> None:
        message = EmailMessage()
        message["Subject"] = f"Person detected by {notification.camera}"
        message["From"] = self.config.smtp_from
        message["To"] = ", ".join(self.config.smtp_recipients)
        message["Date"] = formatdate(localtime=True)
        message.set_content(
            f"A person was detected.\n\n"
            f"Camera: {notification.camera}\n"
            f"Time (UTC): {notification.timestamp}\n"
            f"Confidence: {notification.confidence:.1%}\n"
        )
        message.add_attachment(
            notification.image_path.read_bytes(),
            maintype="image",
            subtype="jpeg",
            filename=notification.image_path.name,
        )

        context = ssl.create_default_context()
        if self.config.smtp_secure:
            smtp = smtplib.SMTP_SSL(
                self.config.smtp_host, self.config.smtp_port, timeout=20, context=context
            )
        else:
            smtp = smtplib.SMTP(self.config.smtp_host, self.config.smtp_port, timeout=20)
        with smtp:
            if not self.config.smtp_secure:
                smtp.ehlo()
                smtp.starttls(context=context)
                smtp.ehlo()
            if self.config.smtp_user:
                smtp.login(self.config.smtp_user, self.config.smtp_password)
            smtp.send_message(message)

    def email_writer(self) -> None:
        while not STOP.is_set() or not self.email_queue.empty():
            try:
                notification = self.email_queue.get(timeout=1)
            except queue.Empty:
                continue
            try:
                self.send_email(notification)
                LOG.info("person notification sent camera=%s", notification.camera)
            except Exception:
                LOG.exception("person notification failed camera=%s", notification.camera)
            finally:
                self.email_queue.task_done()

    def infer(self, frame):
        with self.inference_lock:
            result = self.model.predict(
                frame,
                classes=list(self.class_ids),
                conf=self.config.confidence,
                imgsz=self.config.image_size,
                device="cpu",
                verbose=False,
            )[0]
        detections = []
        for box in result.boxes:
            class_id = int(box.cls.item())
            detections.append({
                "class": self.class_ids[class_id],
                "confidence": round(float(box.conf.item()), 4),
                "box": [round(float(value), 1) for value in box.xyxy[0].tolist()],
            })
        return result, detections

    def save_event(self, camera: str, result, detection: dict, pre_event_frames: list[bytes]) -> PendingClip:
        now = datetime.now(timezone.utc)
        event_id = f"{now.strftime('%H%M%S')}-{camera}-{uuid.uuid4().hex[:8]}"
        event_dir = self.config.events_dir / now.strftime("%m%d")
        event_dir.mkdir(parents=True, exist_ok=True)
        image_path = event_dir / f"{event_id}.jpg"
        image_temp = event_dir / f".{event_id}.tmp.jpg"
        metadata_path = event_dir / f"{event_id}.json"
        metadata_temp = event_dir / f".{event_id}.tmp.json"
        clip_path = event_dir / f"{event_id}.mp4"

        event_image = result.plot()
        height, width = event_image.shape[:2]
        if width > self.config.event_image_width:
            target_height = max(1, round(height * self.config.event_image_width / width))
            event_image = cv2.resize(
                event_image,
                (self.config.event_image_width, target_height),
                interpolation=cv2.INTER_AREA,
            )

        if not cv2.imwrite(str(image_temp), event_image):
            raise RuntimeError(f"could not write event image: {image_temp}")
        image_temp.replace(image_path)

        metadata = {
            "id": event_id,
            "camera": camera,
            "object": detection["class"],
            "confidence": detection["confidence"],
            "box": detection["box"],
            "timestamp": now.isoformat(),
            "image": str(image_path.relative_to(self.config.events_dir)),
        }
        metadata_temp.write_text(json.dumps(metadata, separators=(",", ":")), encoding="utf-8")
        metadata_temp.replace(metadata_path)
        LOG.info("event camera=%s object=%s confidence=%.3f", camera, detection["class"], detection["confidence"])
        if detection["class"].lower() == "person" and self.email_enabled:
            self.email_queue.put(EmailNotification(
                camera=camera,
                confidence=detection["confidence"],
                timestamp=metadata["timestamp"],
                image_path=image_path,
            ))
        return PendingClip(
            output_path=clip_path,
            metadata_path=metadata_path,
            frames=list(pre_event_frames),
            remaining_frames=self.config.clip_after_seconds * self.config.clip_fps,
        )

    def encode_clip(self, clip: PendingClip) -> None:
        if not clip.frames:
            raise RuntimeError("cannot encode an empty event clip")
        first_frame = cv2.imdecode(np.frombuffer(clip.frames[0], dtype=np.uint8), cv2.IMREAD_COLOR)
        if first_frame is None:
            raise RuntimeError("could not decode buffered clip frame")
        height, width = first_frame.shape[:2]
        temporary_path = clip.output_path.with_name(f".{clip.output_path.stem}.tmp.mp4")
        command = [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
            "-f", "rawvideo", "-pixel_format", "bgr24", "-video_size", f"{width}x{height}",
            "-framerate", str(self.config.clip_fps), "-i", "pipe:0", "-an",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(temporary_path),
        ]
        process = subprocess.Popen(command, stdin=subprocess.PIPE)
        try:
            assert process.stdin is not None
            for encoded_frame in clip.frames:
                frame = cv2.imdecode(np.frombuffer(encoded_frame, dtype=np.uint8), cv2.IMREAD_COLOR)
                if frame is not None:
                    process.stdin.write(frame.tobytes())
            process.stdin.close()
            return_code = process.wait()
        except Exception:
            process.kill()
            process.wait()
            raise
        if return_code != 0:
            temporary_path.unlink(missing_ok=True)
            raise RuntimeError(f"ffmpeg exited with status {return_code}")
        temporary_path.replace(clip.output_path)

        metadata = json.loads(clip.metadata_path.read_text(encoding="utf-8"))
        metadata["clip"] = str(clip.output_path.relative_to(self.config.events_dir))
        metadata_temp = clip.metadata_path.with_name(f".{clip.metadata_path.stem}.tmp.json")
        metadata_temp.write_text(json.dumps(metadata, separators=(",", ":")), encoding="utf-8")
        metadata_temp.replace(clip.metadata_path)
        duration = len(clip.frames) / self.config.clip_fps
        LOG.info("clip ready path=%s duration=%ss", clip.output_path, duration)

    def clip_writer(self) -> None:
        while not STOP.is_set() or not self.clip_queue.empty():
            try:
                clip = self.clip_queue.get(timeout=1)
            except queue.Empty:
                continue
            try:
                self.encode_clip(clip)
            except Exception:
                LOG.exception("clip encoding failed path=%s", clip.output_path)
            finally:
                self.clip_queue.task_done()

    def clip_frame(self, frame) -> bytes | None:
        height, width = frame.shape[:2]
        target_width = min(width, self.config.clip_width)
        target_height = max(2, round(height * target_width / width / 2) * 2)
        resized = cv2.resize(frame, (target_width, target_height), interpolation=cv2.INTER_AREA)
        ok, encoded = cv2.imencode(".jpg", resized, [cv2.IMWRITE_JPEG_QUALITY, 80])
        return encoded.tobytes() if ok else None

    def watch_camera(self, camera: str) -> None:
        url = f"{self.config.rtsp_base}/{camera}"
        interval = 1.0 / self.config.fps
        last_events: dict[str, float] = {}
        tracker = MotionTracker(
            minimum_observations=self.config.consecutive_frames,
            movement_percent=self.config.movement_percent,
            minimum_iou=self.config.track_iou,
            maximum_missing_frames=self.config.track_missing_frames,
        )
        pre_event_frames: deque[bytes] = deque(maxlen=self.config.clip_before_seconds * self.config.clip_fps)
        pending_clips: list[PendingClip] = []

        while not STOP.is_set():
            LOG.info("connecting camera=%s", camera)
            capture = cv2.VideoCapture(url, cv2.CAP_FFMPEG)
            capture.set(cv2.CAP_PROP_BUFFERSIZE, 1)
            if not capture.isOpened():
                LOG.warning("camera unavailable camera=%s; retrying", camera)
                capture.release()
                STOP.wait(5)
                continue

            pre_event_frames.clear()
            tracker.tracks.clear()
            next_inference = 0.0
            next_clip_frame = 0.0
            while not STOP.is_set():
                ok, frame = capture.read()
                if not ok:
                    LOG.warning("camera stream ended camera=%s; reconnecting", camera)
                    break
                now = time.monotonic()
                if now >= next_clip_frame:
                    next_clip_frame = now + (1.0 / self.config.clip_fps)
                    encoded_frame = self.clip_frame(frame)
                    if encoded_frame is not None:
                        pre_event_frames.append(encoded_frame)
                        completed_clips = []
                        for clip in pending_clips:
                            clip.frames.append(encoded_frame)
                            clip.remaining_frames -= 1
                            if clip.remaining_frames <= 0:
                                self.clip_queue.put(clip)
                                completed_clips.append(clip)
                        for clip in completed_clips:
                            pending_clips.remove(clip)
                if len(pre_event_frames) < pre_event_frames.maxlen:
                    continue
                if now < next_inference:
                    continue
                next_inference = now + interval

                try:
                    result, detections = self.infer(frame)
                    moving_detections = tracker.update(detections, frame.shape[1], frame.shape[0])
                    for detection in moving_detections:
                        track = detection.pop("_track")
                        name = detection["class"]
                        cooldown_elapsed = now - last_events.get(name, float("-inf"))
                        if cooldown_elapsed >= self.config.cooldown_seconds:
                            pending_clips.append(self.save_event(camera, result, detection, list(pre_event_frames)))
                            last_events[name] = now
                        else:
                            # Let this moving track try again after the class
                            # cooldown instead of silently losing the event.
                            track.event_created = False
                except Exception:
                    LOG.exception("inference failed camera=%s", camera)
                    STOP.wait(2)
            capture.release()
            STOP.wait(2)

    def run(self) -> None:
        LOG.info(
            "starting cameras=%s classes=%s model=%s",
            ",".join(self.config.cameras),
            ",".join(self.config.classes),
            self.config.model,
        )
        threads = [
            threading.Thread(target=self.watch_camera, args=(camera,), name=f"camera-{camera}", daemon=True)
            for camera in self.config.cameras
        ]
        clip_thread = threading.Thread(target=self.clip_writer, name="clip-writer", daemon=True)
        clip_thread.start()
        if self.email_enabled:
            email_thread = threading.Thread(target=self.email_writer, name="email-writer", daemon=True)
            email_thread.start()
            LOG.info("person email notifications enabled recipients=%s", ",".join(self.config.smtp_recipients))
        else:
            LOG.info("person email notifications disabled; set SMTP_HOST and SMTP_TOEMAIL to enable")
        for thread in threads:
            thread.start()
        while not STOP.wait(1):
            if any(not thread.is_alive() for thread in threads):
                raise RuntimeError("a camera detection worker stopped unexpectedly")


def stop(_signum, _frame) -> None:
    STOP.set()


def main() -> int:
    logging.basicConfig(level=os.getenv("DETECTION_LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(message)s")
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        Detector(Config.load()).run()
    except (ValueError, OSError, RuntimeError) as error:
        LOG.error("detector stopped: %s", error)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
