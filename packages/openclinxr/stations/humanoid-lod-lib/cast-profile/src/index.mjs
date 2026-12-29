// Cast tier profiles for shipped humanoid GLBs. The production caller
// outside this package is the owner station's room/cast-profile.mjs
// script, which writes the profile JSON the room builder consumes.
export {
  buildCastProfile,
  collectUsedMaterialNames,
  parseCastProfileArgs,
  protectedTextureImageIndices,
} from "./cast-profile-lib.mjs";
