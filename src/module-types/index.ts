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
  describeFrameWithState,
  contextFlagForPlacement,
  fillDefaults,
} from './registry.js';
export { splitModule, type SplitResult } from './split.js';
export { HostStateStore, recordSubmit } from './host-state.js';
export { contextModuleKey, appUuid, moduleTitle, moduleTitleI18nKey, entryPointLabel } from './keys.js';
export {
  SAMPLE_SELECTED_TEXT,
  SIM_PORTAL_ID,
  SIM_REQUEST_TYPE_ID,
  SIM_REQUEST_KEY,
  SIM_REPOSITORY_UUID,
  SIM_PULL_REQUEST_ID,
} from './descriptors/hosted.js';
export {
  GADGET_MODULE_TYPE,
  GADGET_REFRESH_EVENT,
  SIM_DASHBOARD_ID,
  gadgetId,
  planGadgetRefresh,
  type GadgetRefreshPlan,
} from './descriptors/gadget.js';
export {
  customFieldId,
  customFieldTypeAri,
  contextIssueKey,
  sampleFieldValue,
} from './descriptors/custom-field.js';
