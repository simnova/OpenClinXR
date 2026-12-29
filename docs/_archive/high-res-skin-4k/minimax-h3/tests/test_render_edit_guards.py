"""render_edit guards: spend sums every calls dir, the cap refuses before any network, align undoes a shift."""
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import cv2
import numpy as np

from provider import render_edit as E


def blob_image(seed: int = 0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    img = np.full((256, 256, 3), 255, np.uint8)
    cv2.ellipse(img, (128, 128), (70, 50), 0, 0, 360, (120, 150, 200), -1)
    tex = cv2.GaussianBlur(rng.normal(0, 25, (256, 256)).astype(np.float32), (0, 0), 2)
    inside = img[..., 0] < 255
    for c in range(3):
        ch = img[..., c].astype(np.float32)
        ch[inside] += tex[inside]
        img[..., c] = np.clip(ch, 0, 255).astype(np.uint8)
    return img


class RenderEditGuards(unittest.TestCase):
    def test_spent_sums_every_calls_dir_under_the_run(self):
        with tempfile.TemporaryDirectory() as d:
            run = Path(d)
            for sub, cost in (("calls", 0.5), ("closeup/calls", 0.25), ("redit/calls", 0.125)):
                (run / sub).mkdir(parents=True)
                (run / sub / "x.json").write_text(json.dumps({"usage": {"cost": cost}}))
            self.assertAlmostEqual(E.spent(run), 0.875)

    def test_send_refuses_past_the_cap_before_any_network(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {"MINIMAX_SKIN_REPLAY": "1"}):
            run = Path(d)
            (run / "calls").mkdir()
            (run / "calls" / "x.json").write_text(json.dumps({"usage": {"cost": E.MAX_USD - 0.01}}))
            (run / "plan.json").write_text(json.dumps({"phenotype": {"age": 34, "skin_tone": "warm_light"}, "sex": "female"}))
            (run / "redit" / "src").mkdir(parents=True)
            cv2.imwrite(str(run / "redit" / "src" / "s-closeup_face.png"), blob_image())
            with self.assertRaises(SystemExit) as cm:
                E.send(run, "face", 4)
            self.assertIn("spend", str(cm.exception))
            self.assertFalse((run / "redit" / "calls").exists())

    def test_align_puts_a_shifted_render_back_in_place(self):
        ref = blob_image(1)
        M = np.float32([[1, 0, 6], [0, 1, -4]])
        moved = cv2.warpAffine(ref, M, (256, 256), borderValue=(255, 255, 255))
        mask = (ref[..., 0] < 250).astype(np.uint8)
        out, W, cc = E.align(ref, moved, mask)
        self.assertGreater(cc, 0.9)
        inner = cv2.erode(mask, np.ones((15, 15), np.uint8)) > 0
        self.assertLess(float(np.abs(out.astype(float) - ref.astype(float))[inner].mean()), 1.5)   # unaligned: 3.9


if __name__ == "__main__":
    unittest.main()
