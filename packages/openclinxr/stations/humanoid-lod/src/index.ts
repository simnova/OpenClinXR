/** Build consumers resolve portable humanoid tiers and apply optional regional upgrades. */
export {
  loadHumanoidLodCatalog, parseHumanoidLodCatalog, resolveHumanoidLodSelection,
  type HumanoidLodCatalog, type HumanoidLodTier,
} from "./catalog.js";
export { applyRegionalUpgrade, type RegionalPreparation } from "./upgrade.js";
