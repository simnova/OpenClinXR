"""Generate lane-local rate control sources without editing the sealed lane."""
from pathlib import Path
import sys

link, encoder, out = map(Path, sys.argv[1:])
for source in (link, encoder):
    text = source.read_text()
    before = "cfg->bitrate_mbps_per_eye < 25"
    assert text.count(before) == 1
    text = text.replace(before, "cfg->bitrate_mbps_per_eye < 8")
    if source == encoder:
        needle = '      q72e_observe(e, eye, e->sess[eye], kVTCompressionPropertyKey_MaxFrameDelayCount,'
        assert text.count(needle) == 1
        text = text.replace(needle, '''      const char *limit = getenv("Q72_WARD_VT_LIMIT_BYTES");
      if (limit && *limit) {
        long bytes = strtol(limit, NULL, 10);
        if (bytes < 50000 || bytes > 500000) {
          q72e_destroy(e);
          return -60 - eye;
        }
        NSArray *limits = @[@(bytes), @0.04];
        OSStatus rateStatus = VTSessionSetProperty(e->sess[eye],
            kVTCompressionPropertyKey_DataRateLimits, (__bridge CFArrayRef)limits);
        CFTypeRef actual = NULL;
        OSStatus readStatus = VTSessionCopyProperty(e->sess[eye],
            kVTCompressionPropertyKey_DataRateLimits, NULL, &actual);
        BOOL active = rateStatus == noErr && readStatus == noErr &&
            actual && CFEqual(actual, (__bridge CFArrayRef)limits);
        if (actual) CFRelease(actual);
        fprintf(stderr, "ward-vt eye=%d hard-window=0.04s bytes=%ld set=%d read=%d exact=%d\\n",
            eye, bytes, (int)rateStatus, (int)readStatus, (int)active);
        if (!active) {
          q72e_destroy(e);
          return -60 - eye;
        }
      }
'''+needle)
    if source == link:
        needle = "  const int llen = (int)slot->lengths[0], rlen = (int)slot->lengths[1];"
        assert text.count(needle) == 1
        text = text.replace(needle, (
            '  if (getenv("Q72_WARD_ENCODE_CLOCK")) '
            'fprintf(stderr, "ward-encode seq=%u epoch=%u later_eye_ms=%.3f\\n", '
            'pose_seq, epoch, (double)((int64_t)q72n_now_us() - pts_us) / 1000.0);\n'
            + needle
        ))
    (out / source.name).write_text(text)
