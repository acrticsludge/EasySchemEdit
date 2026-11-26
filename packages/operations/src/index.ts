// packages/operations/src/index.ts
// Public API for the operations package.

export type {
  PlacementLockState,
  PlacementVisibility,
  PlacementOrder,
  PlacementReorderOperation,
} from './placement.ts';

export type {
  SelectionType,
  CuboidBounds,
  SelectionAnchor,
  PlacementSelection,
  CuboidSelection,
  Selection,
  SelectionState,
  SelectionExpandDirection,
} from './selection.ts';

export type {
  BlockStateMatcher,
  FillOperation,
  ReplaceOperation,
  DeleteOperation,
  HollowOperation,
  WallsOperation,
  RegionOperation,
  RegionOperationOptions,
  RegionOperationResult,
  PerPlacementChange,
} from './region-ops.ts';

export {
  lockPlacement,
  unlockPlacement,
  isLocked,
  showPlacement,
  hidePlacement,
  isVisible,
  reorderPlacements,
  duplicatePlacement,
  deletePlacement,
  movePlacement,
  setPlacementOrigin,
  rotatePlacement,
  mirrorPlacement,
  getPlacementOrder,
  getLockedPlacements,
  getUnlockedPlacements,
  validateNotLocked,
  validateLockedOperations,
  validateVisibilityAllowed,
} from './placement.ts';

export {
  createPlacementSelection,
  createCuboidSelection,
  createSelectionState,
  getSelectionVolume,
  isEmptySelection,
  getSelectedPlacementIds,
  switchToPlacementSelection,
  switchToCuboidSelection,
  updateAnchor,
  updateSelectionBounds,
  repairAfterDelete,
  boundsContainsPoint,
  boundsUnion,
  boundsIntersect,
  boundsVolume,
  expandSelectionBounds,
  shiftSelectionBounds,
  snapBoundsToChunks,
} from './selection.ts';

export {
  RegionOperationEngine,
  applyRegionOperation,
} from './region-ops.ts';

export type {
  ClipboardEntry,
  ClipboardData,
  ClipboardBlockData,
  CutOptions,
  PasteOptions,
  PasteResult,
} from './clipboard.ts';

export {
  ClipboardManager,
  rotateClipboardEntry,
  flipClipboardEntry,
} from './clipboard.ts';

export type {
  ConflictCategory,
  ConflictEntry,
  ConflictResult,
  ConflictIndexOptions,
} from './conflict-index.ts';

export {
  ConflictIndex,
  detectConflicts,
} from './conflict-index.ts';

export type {
  BakeOptions,
  BakeResult,
} from './bake.ts';

export {
  BakeEngine,
  bakeProject,
} from './bake.ts';

export type {
  PendingPlacement,
  GhostBlock,
  GhostPreview,
  GroundSnapResult,
} from './import-place.ts';

export {
  ImportPlaceEngine,
} from './import-place.ts';

export type {
  VerifyComparison,
  VerifyResult,
  PerPlacementVerify,
  MaterialTypeCount,
  MaterialReport,
} from './verify-material.ts';

export {
  VerifyMaterialEngine,
  verifyPlacement,
  generateMaterialReport,
} from './verify-material.ts';

export type {
  HoverState,
  HoverInfo,
} from './hover.ts';

export {
  HoverEngine,
  hoverOver,
  clearHover,
} from './hover.ts';

export type {
  GroupTransformOptions,
  GroupTransformResult,
  GroupTransformStep,
} from './group-transforms.ts';

export {
  GroupTransformEngine,
  rotateGroup,
  mirrorGroup,
  composeTransforms,
  validateTransformBijectivity,
  preservesStairChirality,
  mirrorFlipsChirality,
} from './group-transforms.ts';

export type {
  OperationBudget,
  BudgetCheckResult,
  BudgetConfig,
} from './operation-budgets.ts';

export {
  BudgetEngine,
  checkBudget,
  estimateRuntime,
  estimateMemory,
  shouldOffloadToWorker,
} from './operation-budgets.ts';

export type { LockedOperationError } from './placement.ts';

export type {
  Command,
  PlacementAddCommand,
  PlacementRemoveCommand,
  PlacementDuplicateCommand,
  PlacementRenameCommand,
  PlacementMoveCommand,
  PlacementRotateCommand,
  PlacementMirrorCommand,
  PlacementTransformCommand,
  PlacementSetOriginCommand,
  PlacementSetHiddenCommand,
  PlacementSetLockedCommand,
  GroupTransformCommand,
  SelectionSetCommand,
  SelectionClearCommand,
  SelectionEditCommand,
  RegionFillCommand,
  RegionReplaceCommand,
  RegionDeleteCommand,
  RegionHollowCommand,
  RegionWallsCommand,
  RegionMoveCommand,
  ClipboardCopyCommand,
  ClipboardCutCommand,
  ClipboardPasteCommand,
  ClipboardDeleteCommand,
  ClipboardClearCommand,
  ClipboardRotateCommand,
  ClipboardFlipCommand,
  BakeCommand,
  Query,
  GetProjectQuery,
  ListPlacementsQuery,
  GetPlacementQuery,
  GetBlockQuery,
  GetSelectionQuery,
  MaterialListQuery,
  DetectConflictsQuery,
  GetHistoryQuery,
  ClipboardListQuery,
  HistoryQueryResult,
  CommandExecutionOptions,
  CommandChangedInfo,
  SessionError,
  SuccessResult,
  FailureResult,
  Result,
  SessionChangeEvent,
  SessionListener,
} from './session-types.ts';

export {
  EditorSession,
  chunksEqual,
} from './session.ts';

export type {
  ShapeKind,
  ShapeGenerationSpec,
  StructureKind,
  StructureStyle,
  StructurePalette,
  StructureGenerationSpec,
  BlueprintStep,
  BlueprintSpec,
  BuildGeneratorResult,
} from './build-generator.ts';

export {
  DEFAULT_STYLE_PALETTES,
  parseVoxelBlockState,
  getVoxelBlockAt,
  inspectRegionVoxels,
  setVoxelBlockAt,
  setVoxelBlocksBatch,
  generateShape,
  generateStructure,
  executeBlueprint,
} from './build-generator.ts';

export type {
  SemanticRole,
  StructureCategory,
  CompassZone,
  DominantBlockInfo,
  ArchitecturalFeatures,
  StructureInfo,
  DetectedStructure,
  EnvironmentSummary,
  SpatialMapLegendItem,
  SpatialAsciiMap,
  StructureAnalysisOptions,
  SchematicVisualAnalysis,
  RenderSchematicPngOptions,
  RenderSchematicPngResult,
  ClassifiedBlock,
} from './structure-analyzer.ts';

export {
  classifyBlock,
  analyzeSchematicStructures,
  selectStructureByQuery,
  generateSpatialAsciiMap,
  renderSchematicPng,
  encodeRgbaToPng,
  uint8ArrayToBase64,
} from './structure-analyzer.ts';

export type {
  WeightedBlockPatternEntry,
  WeightedBlockPattern,
} from './pattern.ts';

export {
  parseWeightedPattern,
  sampleWeightedPattern,
} from './pattern.ts';

export type {
  BrushShape,
  BrushSymmetrySpec,
  BrushStrokeSpec,
  BrushStrokeResult,
} from './brush.ts';

export {
  applyBrushStroke,
} from './brush.ts';

export type {
  ChunkBudgetLimits,
  ChunkBudgetRow,
  ChunkBudgetAnalysis,
} from './chunk-budget.ts';

export {
  DEFAULT_CHUNK_BUDGET_LIMITS,
  analyzeChunkBudgets,
} from './chunk-budget.ts';



