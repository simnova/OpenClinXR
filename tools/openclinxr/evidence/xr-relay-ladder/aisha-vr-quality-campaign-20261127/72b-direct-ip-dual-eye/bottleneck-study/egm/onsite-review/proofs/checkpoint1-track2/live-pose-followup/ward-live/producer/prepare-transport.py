"""Prepare a lane-local Go build overlay for the isolated Ward timing run."""
import json
from pathlib import Path
import sys

original = Path(sys.argv[1]).resolve()
out = Path(sys.argv[2]).resolve()
old = original.read_text()
new = old.replace('"errors"', '"errors"\n "fmt"\n "os"\n "strconv"\n "sync/atomic"\n "time"', 1)
new = new.replace("var (\n\tbridgeMu", "var wardOfferN atomic.Uint64\n\nvar (\n\tbridgeMu", 1)
needle = "\ts, err := wt72b.NewServer(wt72b.Config{"
assert new.count(needle) == 1
new = new.replace(needle, """
    timeout := 30 * time.Millisecond
    if raw := os.Getenv("Q72_WARD_PAIR_TIMEOUT_MS"); raw != "" {
        value, err := strconv.Atoi(raw)
        if err != nil || value < 30 || value > 80 { return -1 }
        timeout = time.Duration(value) * time.Millisecond
    }
"""+needle)
new = new.replace("AllowedOrigins: bridgeCSV(origins),", "AllowedOrigins: bridgeCSV(origins),\n        PairTimeout: timeout,", 1)
needle = "err := s.SendPairGen(uint64(gen), lrec, rrec)"
assert new.count(needle) == 1
new = new.replace(needle, """started := time.Now()
    err := s.SendPairGen(uint64(gen), lrec, rrec)
    n := wardOfferN.Add(1)
    if n <= 20 || n % 60 == 0 {
        fmt.Fprintf(os.Stderr, "ward-transport offer=%d bytesL=%d bytesR=%d ms=%.3f err=%v\\n", n, llen, rlen, float64(time.Since(started))/float64(time.Millisecond), err)
    }""")
overlay = out / "bridge-ward-overlay.go"
overlay.write_text(new)
(out / "bridge-ward-overlay.json").write_text(json.dumps({"Replace": {str(original): str(overlay)}}))
