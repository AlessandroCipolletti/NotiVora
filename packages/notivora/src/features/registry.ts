export { CORE_FEATURE } from './core.js'
export { FEATURES } from './catalog.js'
export { FEATURE_IDS, UNSUPPORTED_FEATURE_IDS, type FeatureId } from './ids.js'
export { FEATURE_PRESETS, type FeaturePresetName } from './presets.js'
export {
  FeatureSelectionError,
  resolveAvailableSelection,
  resolveFeatureSelection,
  type FeatureSelectionCode,
} from './selection.js'
export type { CoreDefinition, EndpointScope, FeatureDefinition, ProviderGroup } from './definition.js'
