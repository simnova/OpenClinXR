#pragma once
// q72o_annexb.h — pure-C hvcc/AU -> Annex-B writer (own scope: native-encode-optics).
// Shared by the optics adapter (stage/q72o_hevc.m) and the CPU proof
// (q72o_proof.m) so the byte conversion under test is byte-identical to the
// conversion on the hardware path. No GPU, no VT, no surface access.
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// High-water caps (fail-closed: any input or output beyond cap refuses).
#define Q72O_HVCC_MAX 65536u
#define Q72O_AU_MAX (8u * 1024u * 1024u)
#define Q72O_EYE_FILE_MAX (16u * 1024u * 1024u)

// Convert one HEVCDecoderConfigurationRecord (hvcC, size hvcc_len) plus one
// length-prefixed AU (au, size au_len, 4-byte big-endian NAL lengths, the
// VideoToolbox AVCC form delivered by q72e on key frames) into Annex-B in
// out (capacity out_cap). Returns bytes written, or 0 on any refusal
// (bad args, hvcc/AU over cap, malformed box, output over cap, NAL over cap).
// Output layout: hvcc NALs first (VPS/SPS/PPS parameter sets), then AU NALs,
// each prefixed with 0x00 0x00 0x00 0x01. No metadata tokens are copied.
size_t q72o_hvcc_au_to_annexb(const uint8_t *hvcc, size_t hvcc_len,
                              const uint8_t *au, size_t au_len,
                              uint8_t *out, size_t out_cap);

#ifdef __cplusplus
}
#endif
