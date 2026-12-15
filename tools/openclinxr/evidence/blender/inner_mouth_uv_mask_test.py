import pathlib
import sys
import unittest

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from inner_mouth_uv_mask import restrict_dilated_mask_to_uv_islands  # noqa: E402


class InnerMouthUvMaskTest(unittest.TestCase):
    def test_dilation_does_not_cross_into_adjacent_uv_island(self) -> None:
        labels = np.zeros((12, 14), dtype=np.int32)
        labels[3:8, 2:6] = 1  # Mouth island.
        labels[3:8, 8:12] = 2  # Unrelated island beside it (for example fingers).
        undilated = np.zeros_like(labels, dtype=bool)
        undilated[4:7, 3:5] = True
        dilated = np.ones_like(labels, dtype=bool)

        restricted = restrict_dilated_mask_to_uv_islands(
            undilated,
            dilated,
            labels,
            gutter_px=1,
        )

        self.assertEqual(int(restricted[labels == 1].sum()), 20)
        self.assertEqual(int(restricted[labels == 2].sum()), 0)
        self.assertTrue(restricted[2, 3])  # Mouth texture-filtering gutter remains.


if __name__ == "__main__":
    unittest.main()
