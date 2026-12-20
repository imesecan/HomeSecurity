import sys
import types
import unittest


# MotionTracker itself has no OpenCV/YOLO dependency, but detect.py also contains
# the production camera runner. Lightweight stubs keep these unit tests portable.
sys.modules.setdefault("cv2", types.ModuleType("cv2"))
sys.modules.setdefault("numpy", types.ModuleType("numpy"))
ultralytics = types.ModuleType("ultralytics")
ultralytics.YOLO = object
sys.modules.setdefault("ultralytics", ultralytics)

from detector.detect import MotionTracker


def detection(box, object_class="car"):
    return {"class": object_class, "confidence": 0.9, "box": box}


class MotionTrackerTests(unittest.TestCase):
    def tracker(self):
        return MotionTracker(3, 2.0, 0.15, 2)

    def test_stationary_object_does_not_create_event(self):
        tracker = self.tracker()
        self.assertEqual(tracker.update([detection([100, 100, 300, 300])], 1000, 1000), [])
        self.assertEqual(tracker.update([detection([102, 99, 302, 299])], 1000, 1000), [])
        self.assertEqual(tracker.update([detection([99, 102, 299, 302])], 1000, 1000), [])
        self.assertEqual(tracker.update([detection([101, 101, 301, 301])], 1000, 1000), [])

    def test_moving_object_creates_only_one_event(self):
        tracker = self.tracker()
        tracker.update([detection([100, 100, 300, 300])], 1000, 1000)
        tracker.update([detection([115, 100, 315, 300])], 1000, 1000)
        events = tracker.update([detection([135, 100, 335, 300])], 1000, 1000)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["class"], "car")
        self.assertEqual(tracker.update([detection([170, 100, 370, 300])], 1000, 1000), [])

    def test_separate_objects_of_same_class_are_tracked(self):
        tracker = self.tracker()
        tracker.update([
            detection([100, 100, 200, 200]),
            detection([700, 100, 800, 200]),
        ], 1000, 1000)
        tracker.update([
            detection([115, 100, 215, 200]),
            detection([700, 100, 800, 200]),
        ], 1000, 1000)
        events = tracker.update([
            detection([135, 100, 235, 200]),
            detection([700, 100, 800, 200]),
        ], 1000, 1000)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["box"], [135, 100, 235, 200])


if __name__ == "__main__":
    unittest.main()
