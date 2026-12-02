// q72o_annexb.c — pure-C hvcc/AU -> Annex-B writer (own scope).
// See q72o_annexb.h. No GPU, no VT, no surface access, no timestamps.
#include "q72o_annexb.h"
#include <string.h>

static const uint8_t kStart[4] = {0x00, 0x00, 0x00, 0x01};

// Append one NAL with a 4-byte start code. Returns 0 ok, -1 over cap.
static int put_nal(const uint8_t *nal, size_t len, uint8_t *out,
                   size_t cap, size_t *pos) {
  if (!nal || len == 0) return -1;
  if (*pos + 4 + len > cap) return -1;
  if (*pos + 4 + len > Q72O_EYE_FILE_MAX) return -1;
  memcpy(out + *pos, kStart, 4);
  *pos += 4;
  memcpy(out + *pos, nal, len);
  *pos += len;
  return 0;
}

size_t q72o_hvcc_au_to_annexb(const uint8_t *hvcc, size_t hvcc_len,
                              const uint8_t *au, size_t au_len,
                              uint8_t *out, size_t out_cap) {
  if (!hvcc || !au || !out) return 0;
  if (hvcc_len < 23 || hvcc_len > Q72O_HVCC_MAX) return 0;
  if (au_len == 0 || au_len > Q72O_AU_MAX) return 0;
  if (out_cap == 0 || out_cap > Q72O_EYE_FILE_MAX) return 0;
  if (hvcc[0] != 1) return 0; // configurationVersion must be 1
  // lengthSizeMinusOne lives in hvcc[21] low 2 bits for the common 23-byte
  // preamble layout; require the 4-byte AVCC form the adapter is pinned to.
  // (hvcc[21]: 6 reserved bits + 2 lengthSizeMinusOne bits.)
  if ((hvcc[21] & 0x03u) != 3u) return 0;
  size_t p = 22; // numOfArrays sits at byte 22 in the base layout
  if (p >= hvcc_len) return 0;
  uint8_t numArrays = hvcc[p++];
  if (numArrays == 0 || numArrays > 8) return 0;
  size_t pos = 0;
  for (uint8_t a = 0; a < numArrays; a++) {
    if (p + 3 > hvcc_len) return 0;
    p += 1; // array header (completeness + NAL unit type), not gated on value
    uint16_t nNal = (uint16_t)((hvcc[p] << 8) | hvcc[p + 1]);
    p += 2;
    if (nNal == 0 || nNal > 64) return 0;
    for (uint16_t i = 0; i < nNal; i++) {
      if (p + 2 > hvcc_len) return 0;
      uint16_t nLen = (uint16_t)((hvcc[p] << 8) | hvcc[p + 1]);
      p += 2;
      if (nLen == 0 || nLen > 8192) return 0;
      if (p + nLen > hvcc_len) return 0;
      if (put_nal(hvcc + p, nLen, out, out_cap, &pos) != 0) return 0;
      p += nLen;
    }
  }
  // AU: sequence of [4-byte BE length][NAL]. Exactly consumes au_len.
  size_t q = 0;
  int sawVcl = 0;
  while (q < au_len) {
    if (q + 4 > au_len) return 0;
    uint32_t nLen = ((uint32_t)au[q] << 24) | ((uint32_t)au[q + 1] << 16) |
                    ((uint32_t)au[q + 2] << 8) | (uint32_t)au[q + 3];
    q += 4;
    if (nLen == 0 || nLen > Q72O_AU_MAX) return 0;
    if (q + nLen > au_len) return 0;
    uint8_t nalType = (au[q] >> 1) & 0x3Fu;
    if (nalType <= 21) sawVcl = 1; // VCL NAL present (coded slice segment)
    if (put_nal(au + q, nLen, out, out_cap, &pos) != 0) return 0;
    q += nLen;
  }
  if (!sawVcl) return 0; // a key AU with no VCL NAL is not a decodable frame
  return pos;
}
