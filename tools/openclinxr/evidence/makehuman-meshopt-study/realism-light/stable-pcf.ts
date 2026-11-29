import { ShaderChunk } from "three";

/** Research-only replacement for r184's pixel-rotated directional PCF. */
export function installStablePortraitPcf() {
  const original = ShaderChunk.shadowmap_pars_fragment;
  const signature = "float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {";
  const start = original.indexOf(signature);
  const end = original.indexOf("#elif defined( SHADOWMAP_TYPE_VSM )", start);
  if (start < 0 || end < 0 || !original.slice(start, end).includes("vogelDiskSample( 4, 5, phi )")) {
    throw new Error("Expected Three r184 directional PCF source before applying the research kernel");
  }
  ShaderChunk.shadowmap_pars_fragment = original.slice(0, start) + `
// A fixed circular kernel avoids screen-space grain from rotating a sparse disk per pixel.
// The receiver-plane correction samples each tap at the local projected depth of the skin.
${signature}
  shadowCoord.xyz /= shadowCoord.w;
  shadowCoord.z += shadowBias;
  vec3 dx = dFdx( shadowCoord.xyz );
  vec3 dy = dFdy( shadowCoord.xyz );
  float determinant = dx.x * dy.y - dx.y * dy.x;
  vec2 slope = abs( determinant ) > 1e-10
    ? vec2( dx.z * dy.y - dx.y * dy.z, dx.x * dy.z - dx.z * dy.x ) / determinant
    : vec2( 0.0 );
  vec2 radius = shadowRadius / shadowMapSize;
  bool inFrustum = all( greaterThanEqual( shadowCoord.xyz, vec3( 0.0 ) ) )
    && all( lessThanEqual( shadowCoord.xyz, vec3( 1.0 ) ) );
  if ( !inFrustum ) return 1.0;
  float visibility = 0.0;
  for ( int y = -3; y <= 3; ++y ) {
    for ( int x = -3; x <= 3; ++x ) {
      if ( x * x + y * y <= 9 ) {
        vec2 offset = vec2( x, y ) * radius / 3.0;
        float planeBias = clamp( dot( slope, offset ), -0.006, 0.006 );
        visibility += texture( shadowMap, vec3( shadowCoord.xy + offset, shadowCoord.z + planeBias ) );
      }
    }
  }
  return mix( 1.0, visibility / 29.0, shadowIntensity );
}

` + original.slice(end);
  return () => { ShaderChunk.shadowmap_pars_fragment = original; };
}
