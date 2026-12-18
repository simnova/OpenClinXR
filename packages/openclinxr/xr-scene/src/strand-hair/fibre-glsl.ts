/**
 * A26 S1: shared Chiang fibre GLSL, consumed verbatim by both the parity
 * harness (parity/parity-advanced-hair.ts) and the production advanced
 * branch (strand-hair.ts). There is no second BSDF copy anywhere.
 *
 * Consumer contract: declare these uniforms BEFORE including
 * FIBRE_GLSL_COMMON: vec3 uSigmaA; float uIor; float uTiltRad; float uV0;
 * float uAzimuthalScale; float uNpTrimScale; float uTransmissionOn;
 * (uTransmissionOn is float 0/1 in both consumers.)
 *
 * Conventions are the A25-corrected ones (Blender-effective negated alpha:
 * R +2a, TT -a, TRT -4a; azimuthal centres at the specular deflections;
 * explicit-multiplication dielectric Fresnel). The pure-TS mirror is
 * fibre-scattering.ts.
 */
export const FIBRE_GLSL_COMMON = /* glsl */ `
float wrapPi(float a) {
  float x = mod(a + 3.14159265359, 6.28318530718);
  return (x < 0.0 ? x + 6.28318530718 : x) - 3.14159265359;
}
float logI0(float x) {
  float ax = abs(x);
  if (ax > 12.0) {
    return ax - 0.5 * log(6.28318530718 * ax) + log(1.0 + 1.0 / (8.0 * ax) + 9.0 / (128.0 * ax * ax));
  }
  float x2 = ax * ax * 0.25;
  float sum = 1.0;
  float term = 1.0;
  for (int k = 1; k < 24; k++) {
    term *= x2 / float(k * k);
    sum += term;
    if (term < sum * 1e-7) break;
  }
  return log(sum);
}
float longitudinalMp(float sinI, float cosI, float sinO, float cosO, float vIn) {
  float v = max(vIn, 1e-4);
  float a = cosI * cosO / v;
  float b = sinI * sinO / v;
  if (v <= 0.1) {
    return exp(logI0(a) - b - 1.0 / v + 0.6931471805599453 - log(2.0 * v));
  }
  return exp(-b + logI0(a)) / (sinh(1.0 / v) * 2.0 * v);
}
float azimuthalNp(float dphi) {
  float s = max(uAzimuthalScale, 1e-4);
  float e = exp(-abs(dphi) / s);
  return (e / (s * (1.0 + e) * (1.0 + e))) * uNpTrimScale;
}
float fresnelDielectric(float cosI) {
  float c = clamp(cosI, 0.0, 1.0);
  float sin2t = (1.0 - c * c) / (uIor * uIor);
  if (sin2t >= 1.0) return 1.0;
  float cosT = sqrt(1.0 - sin2t);
  float rsn = (c - uIor * cosT) / (c + uIor * cosT);
  float rs = rsn * rsn;
  float rpn = (uIor * c - cosT) / (uIor * c + cosT);
  float rp = rpn * rpn;
  return 0.5 * (rs + rp);
}
// R/TT/TRT/residual attenuations Ap from Snell-refracted angles, Beer-Lambert
// segment transmittance exp(-uSigmaA * pathLen) and dielectric Fresnel.
void fibreAttenuation(float sinO, float cosO, float h,
                      out vec3 ap0, out vec3 ap1, out vec3 ap2, out vec3 ap3,
                      out float gammaO, out float gammaT) {
  gammaO = asin(h);
  float cosGammaO = sqrt(max(0.0, 1.0 - h * h));
  float sinThetaT = sinO / uIor;
  float cosThetaT = sqrt(max(0.0, 1.0 - sinThetaT * sinThetaT));
  float etap = cosO > 1e-6 ? sqrt(max(uIor * uIor - sinO * sinO, 1e-12)) / cosO : uIor;
  float sinGammaT = clamp(h / etap, -1.0, 1.0);
  float cosGammaT = sqrt(max(0.0, 1.0 - sinGammaT * sinGammaT));
  gammaT = asin(sinGammaT);
  float pathLen = 2.0 * cosGammaT / max(cosThetaT, 1e-6);
  vec3 segT = exp(-uSigmaA * pathLen);
  float f = fresnelDielectric(cosO * cosGammaO);
  ap0 = vec3(f);
  ap1 = (1.0 - f) * (1.0 - f) * segT;
  ap2 = ap1 * segT * f;
  ap3 = ap2 * segT * f / max(vec3(1.0) - segT * f, vec3(1e-9));
}
// Blender-effective (negated-alpha) tilt: R +2a, TT -a, TRT -4a.
void fibreTilted(float sinO, float cosO,
                 out float tSin0, out float tCos0,
                 out float tSin1, out float tCos1,
                 out float tSin2, out float tCos2) {
  float a = uTiltRad;
  float s1 = sin(a), c1 = cos(a);
  float s2 = 2.0 * s1 * c1, c2 = c1 * c1 - s1 * s1;
  float s4 = 2.0 * s2 * c2, c4 = c2 * c2 - s2 * s2;
  tSin0 = sinO * c2 + cosO * s2;
  tCos0 = abs(cosO * c2 - sinO * s2);
  tSin1 = sinO * c1 - cosO * s1;
  tCos1 = abs(cosO * c1 + sinO * s1);
  tSin2 = sinO * c4 - cosO * s4;
  tCos2 = abs(cosO * c4 + sinO * s4);
}
vec3 fibreK(vec3 ap0, vec3 ap1, vec3 ap2, vec3 ap3,
            float tSin0, float tCos0, float tSin1, float tCos1, float tSin2, float tCos2,
            float sinO, float cosO, float gammaO, float gammaT, vec4 lobeW,
            float sinI, float cosI, float psiDiff, out float lobePdf) {
  float v0 = uV0;
  float t0 = longitudinalMp(sinI, cosI, tSin0, tCos0, v0)
    * azimuthalNp(wrapPi(psiDiff - (-2.0 * gammaO)));
  vec3 K = ap0 * t0;
  lobePdf = lobeW.x * t0;
  if (uTransmissionOn > 0.5) {
    float t1 = longitudinalMp(sinI, cosI, tSin1, tCos1, 0.25 * v0)
      * azimuthalNp(wrapPi(psiDiff - (2.0 * gammaT - 2.0 * gammaO + 3.14159265359)));
    float t2 = longitudinalMp(sinI, cosI, tSin2, tCos2, 4.0 * v0)
      * azimuthalNp(wrapPi(psiDiff - (4.0 * gammaT - 2.0 * gammaO + 6.28318530718)));
    float t3 = longitudinalMp(sinI, cosI, sinO, cosO, 4.0 * v0) * 0.15915494309;
    K += ap1 * t1 + ap2 * t2 + ap3 * t3;
    lobePdf += lobeW.y * t1 + lobeW.z * t2 + lobeW.w * t3;
  }
  return K;
}
vec2 envUv(vec3 d) {
  float u = atan(d.z, d.x) * 0.15915494309 + 0.5;
  float v = 0.5 - asin(clamp(d.y, -1.0, 1.0)) * 0.31830988618;
  return vec2(u, v);
}
uint hash32(uint x) {
  x ^= x >> 16; x *= 2246822519u; x ^= x >> 13; x *= 3266489917u; x ^= x >> 16;
  return x;
}
float randf(uint seed) {
  return float(hash32(seed)) * (1.0 / 4294967296.0);
}
`;
