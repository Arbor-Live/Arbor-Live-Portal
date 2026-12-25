/**
 * Browser-safe public API (no node:fs).
 * Node/Convex actions should import `@arbor/show-file/node` for packaging.
 */

export type {
  ConsolePreviewRow,
  CustomInput,
  PatchEditField,
  PatchEdits,
  PatchRowEdit,
  RemovedRow,
  EventPatchAllocation,
  PatchDiffPlan,
  PatchDiffStep,
  PatchPlan,
  PortAssignment,
  ShowBandInput,
  ShowFileDocument,
  ShowDesk,
  ShowTarget,
  SlotFamily,
  SnakeGroup,
  SnakeId,
  StageBoxDiagramModel,
  StageBoxOutput,
  StageBoxPort,
  WingSnap,
} from "./types";
export {
  SHOW_TARGETS,
  SHOW_TARGET_LABEL,
  WING_COLOR_SWATCHES,
  portWingColor,
  showTargetDesk,
  wingColorHex,
} from "./palette";
export { buildX32Scene } from "./x32";
export type { ConsoleScene } from "./x32";
export { buildXAirScene } from "./xair";

export { mergePatchPlans, patchPlanKey } from "./merge-plan";
export {
  DEFAULT_PATCH_PLAN,
  MAX_DESK_NAME,
  allocateEventPatch,
  customRowKey,
  sortBandsForShow,
} from "./allocate";
export {
  applyPatchEdit,
  applyPatchEdits,
  countPatchEdits,
  customIdFromKey,
  describePatchEdit,
  isLayoutPinned,
  newCustomInputId,
  portForRow,
} from "./edits";
export type { PatchEditOp } from "./edits";
export { familyForInput, displayLabel } from "./family";
export {
  DESK_GROUP_ORDER,
  GROUP_STYLE,
  deskGroupLabel,
  deskGroupsFor,
  sourceFamilyFor,
  tagsForGroup,
} from "./groups";
export type { DeskGroup } from "./groups";
export {
  BOX_CAPACITY,
  FAMILY_STYLE,
  SNAKE_GROUPS,
  SNAKE_GROUP_LABEL,
  SNAKE_IDS,
  SNAKE_LABEL,
  SNAKE_SHORT_LABEL,
  aes50Label,
  aes50PortFor,
  portLabel,
  snakeGroupForFamily,
} from "./slots";
export { buildShowFile, fileStem, showFileName } from "./show";
export { buildStageBoxDiagramModel, buildPatchDiffPlan } from "./diagram";
export { buildNightRiderDocument, listPhysicalChangeovers } from "./night-rider";
export type { PhysicalChangeover } from "./night-rider";
export {
  ASSISTANT_RESPONSE_SCHEMA,
  ASSISTANT_SYSTEM_PROMPT,
  assistantSuggestions,
  buildAssistantContext,
  findChannel,
  opsFromAssistant,
  parseAssistantResponse,
  parseQuickCommand,
} from "./assistant";
export type { AssistantContext, AssistantRawOp } from "./assistant";
export { deskChanges, readDeskFile } from "./desk-import";
export type { DeskChange, DeskSnapshot, DeskSocket } from "./desk-import";
export { MAX_STARTING_FILE_BYTES, checkStartingFile } from "./starting-file";
export type { StartingFileCheck, StartingFileSummary } from "./starting-file";
