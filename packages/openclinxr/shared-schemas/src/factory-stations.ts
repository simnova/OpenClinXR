/**
 * Compat re-export. Catalog + bakers live in `@openclinxr/factory-stations`.
 * Admin cards may keep this import for one cycle.
 */
export {
  PRODUCTION_STATION_IDS,
  type FactoryStationSchema,
  type StandardIssue,
  type StandardResult,
  type StationJsonSchema,
  type StationPropertySchema,
} from "@openclinxr/factory-stations";
export {
  factoryStationSchemas,
  productionStationIds,
  type ProductionStationId,
} from "@openclinxr/factory-stations/catalog";
