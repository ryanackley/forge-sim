/**
 * Module-type registry — one descriptor per Forge module type, read by the
 * manifest parser, the context builder, the headless UI host, the dev server
 * and the dev command. docs/reference/module-types.md.
 */

export type {
  EntryPointName,
  PlacementKind,
  RawManifestModule,
  EntryPointSpec,
  MainResourceSpec,
  FrameInput,
  HostStateSpec,
  ModuleTypeDescriptor,
  KnownBareModuleType,
} from './types.js';
export {
  MODULE_TYPE_DESCRIPTORS,
  KNOWN_BARE_MODULE_TYPES,
  moduleTypeDescriptor,
  placementOf,
  hostStateOf,
  splitsFrames,
  frameOrder,
  frameSuffix,
  frameEntryPoint,
  describeFrame,
  contextFlagForPlacement,
} from './registry.js';
export { splitModule, type SplitResult } from './split.js';
export { HostStateStore, recordSubmit } from './host-state.js';
export { contextModuleKey, appUuid, moduleTitle, entryPointLabel } from './keys.js';
export {
  customFieldId,
  customFieldTypeAri,
  contextIssueKey,
  sampleFieldValue,
} from './descriptors/custom-field.js';
