// q72g_crop_709.metal — guard eye crop + video-range BT.709 BGRA->NV12.
// Reuses the exact video-range BT.709 gains from
// native-encode-bridge/metal_bgra_nv12_72b.metal via the staged
// q72s_crop_709.metal (KR/KG/KB + full->video chroma rescale 224/255 about
// 128, clamps Y[16,235] CbCr[16,240]); adds the GUARD per-eye atlas source
// origin so one 3584x1824 composed guard surface feeds two 1792x1792 eyes.
// Source texture is the full composed surface (3584x1824 BGRA8); gid
// addresses the destination eye (1792x1792); read coordinate = srcOrigin + gid
// with srcOrigin L=(0,16), R=(1792,16) — the eye rect y=16..1807.
// Marker policy (intact-eye guarantee): stamp squares live at guard rows
// y=4..11 and optional y=1812..1819 (8 px, per eye x=eye*1792+12+bit*8).
// The eye crop at y=16 never samples a guard row: top stamp bottom edge 11
// is 5 px above the eye, bottom stamp top 1812 is 4 px below the eye end
// (exclusive 1808). Stamps and encode therefore see disjoint rows of the
// SAME accepted composed surface; no eye color pixel is overwritten, moved,
// or scaled. This kernel performs no marker erase. No CPU lock, no hash,
// no timestamp in this file.
#include <metal_stdlib>
using namespace metal;

constant float3 K_Y  = float3(0.2126f, 0.7152f, 0.0722f);
constant float3 K_CB = float3(-0.114572f, -0.385428f, 0.5f);
constant float3 K_CR = float3(0.5f, -0.454153f, -0.045847f);

kernel void atlas_to_nv12_72g(texture2d<float, access::read>  atlas [[texture(0)]],
                              texture2d<float, access::write> dstY  [[texture(1)]],
                              texture2d<float, access::write> dstUV [[texture(2)]],
                              constant uint2 &srcOrigin              [[buffer(0)]],
                              uint2 gid [[thread_position_in_grid]])
{
    uint W = dstY.get_width();
    uint H = dstY.get_height();
    if (gid.x >= W || gid.y >= H) return;
    uint2 src = srcOrigin + gid; // srcOrigin = (0,16) L eye, (1792,16) R eye
    float4 px = atlas.read(src);
    float R = px.r * 255.0f;
    float G = px.g * 255.0f;
    float B = px.b * 255.0f;

    float yf = dot(float3(R, G, B), K_Y);
    float yv = clamp(16.0f + 219.0f * yf / 255.0f, 16.0f, 235.0f);
    dstY.write(float4(yv / 255.0f, 0.0f, 0.0f, 1.0f), gid);

    if ((gid.x & 1u) == 0u && (gid.y & 1u) == 0u) {
        float4 p01 = atlas.read(src + uint2(1u, 0u));
        float4 p10 = atlas.read(src + uint2(0u, 1u));
        float4 p11 = atlas.read(src + uint2(1u, 1u));
        float mR = (R + p01.r * 255.0f + p10.r * 255.0f + p11.r * 255.0f) * 0.25f;
        float mG = (G + p01.g * 255.0f + p10.g * 255.0f + p11.g * 255.0f) * 0.25f;
        float mB = (B + p01.b * 255.0f + p10.b * 255.0f + p11.b * 255.0f) * 0.25f;
        float cb = dot(float3(mR, mG, mB), K_CB) + 128.0f;
        float cr = dot(float3(mR, mG, mB), K_CR) + 128.0f;
        cb = clamp(128.0f + (cb - 128.0f) * (224.0f / 255.0f), 16.0f, 240.0f);
        cr = clamp(128.0f + (cr - 128.0f) * (224.0f / 255.0f), 16.0f, 240.0f);
        dstUV.write(float4(cb / 255.0f, cr / 255.0f, 0.0f, 1.0f),
                    uint2(gid.x >> 1u, gid.y >> 1u));
    }
}
