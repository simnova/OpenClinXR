import { type Check, fail } from "../lib.js";

export const macCheck: Check = {
  name: "mac",
  run: async () => {
    fail(
      "TODO mac-only (another worker): " +
        "(1) bake one actor with an authored height from blueprint to GLB in Blender; " +
        "(2) bake the ECG cart with no local image pack from blueprint to GLB in Blender.",
    );
  },
  plant: async () => {
    fail("mac has no planted break; it is TODO by definition");
  },
};
