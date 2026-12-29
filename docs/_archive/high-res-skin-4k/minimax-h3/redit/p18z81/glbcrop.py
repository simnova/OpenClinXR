"""Item 18z81: both inner corners of a 3000x1200 eye_cam beauty at 1:1 (subject R = image left).

  python3 redit/p18z81/glbcrop.py <png> <out>
"""
import sys

import cv2
import numpy as np

im = cv2.imread(sys.argv[1])
r, l = im[520:820, 880:1280], im[520:820, 1720:2120]
cv2.imwrite(sys.argv[2], np.hstack([r, np.full((300, 6, 3), 255, np.uint8), l]))
