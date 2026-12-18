#!/bin/zsh
# A37 clinic/encounter captures through the production loader QS path
# (?hairTransportGrid=phase8 via A28_EXTRA_QS; single10 explicit for the
# dark control/repeat). Serial; resumable on existing artifacts.
# Dirs: clinic-<slug>-a37phase8{,-dark,-depthmask}, robert scalphidden,
# nurse dark single10 control + dark phase8 repeat.
set -u
E=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r37
P=/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17
F=$P/r27
mkdir -p "$E"
cd /Volumes/files/src/openclinxr/.claude/worktrees/hair-astra || exit 1

fail() { echo "FAIL_CLOSED $1" >&2; exit 1; }
check_file() { [ -s "$1" ] || fail "missing/empty artifact $2 : $1"; }
VIEW_OF() { [ "$1" = nurse ] && echo profile_p || echo rear34; }

clinic_cap() {
  # clinic_cap <slug> <modeParam> <outDirName> <expectedRelFile> <extraQS> [env assignments...]
  local slug=$1 mode=$2 outname=$3 rel=$4 qs=$5; shift 5
  local cam; cam=$(VIEW_OF $slug)
  local dir="$E/$outname"
  if [ -s "$dir/$rel" ]; then echo "SKIP clinic $slug $mode $outname (exists)"; return 0; fi
  echo "=== clinic $slug $mode $outname qs=$qs ==="
  env A28_EVIDENCE_DIR=$E A28_GUIDES_BIN=$F/clinic-${slug}-advanced/guides-clinic.bin \
    A28_CAMJSON=$([ "$slug" = nurse ] && echo $F/clinic-camera-nurse-a27.json || echo $P/r21/clinic-camera-robert-adj3.json) \
    A28_CONTROLS=none A28_EXTRA_QS="$qs" A28_OUT=$dir "$@" \
    zsh tools/openclinxr/asset-pipeline/hair/render-parity/run-clinic-a28.sh $slug $mode $cam \
    || fail "clinic $slug $mode $outname"
  check_file "$dir/$rel" "clinic-$slug-$mode-$outname"
  echo "step exit=0 clinic $slug $mode $outname"
}

P8="&hairTransportGrid=phase8"
S10="&hairTransportGrid=single10"

clinic_cap nurse advanced clinic-nurse-a37phase8 "d0.75-profile_p-strand.png" "$P8"
clinic_cap nurse advanced-pigment clinic-nurse-a37phase8-dark "d0.75-profile_p-strand.png" "$P8"
clinic_cap nurse advanced-pigment clinic-nurse-a37phase8-dark-repeat "d0.75-profile_p-strand.png" "$P8"
clinic_cap nurse advanced-pigment clinic-nurse-a37-dark-s10 "d0.75-profile_p-strand.png" "$S10"
clinic_cap nurse advanced clinic-nurse-a37phase8-depthmask "matched-profile_p-5120.halfbin" "$P8" A28_MATCHED_RT=1 A32_DEPTH_MASK=1

clinic_cap robert advanced clinic-robert-a37phase8 "d0.75-rear34-strand.png" "$P8"
clinic_cap robert advanced-pigment clinic-robert-a37phase8-dark "d0.75-rear34-strand.png" "$P8"
clinic_cap robert advanced clinic-robert-a37phase8-depthmask "matched-rear34-5120.halfbin" "$P8" A28_MATCHED_RT=1 A32_DEPTH_MASK=1
clinic_cap robert advanced clinic-robert-a37phase8-scalphidden "d0.75-rear34-strand.png" "$P8" A28_HIDE_SCALP=1

echo "A37_CLINIC_CAPTURES_DONE"
