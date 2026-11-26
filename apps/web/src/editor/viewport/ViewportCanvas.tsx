// apps/web/src/editor/viewport/ViewportCanvas.tsx
// Three.js interactive viewport canvas with orbit/fly controls, overlays, HUD, and WebGL context-loss recovery (Slice E3.2).

import React, { useEffect, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { EditorSession, SessionChangeEvent, ClipboardEntry } from '@easyschemedit/operations';
import type { AssetSource, TextureUvInfo } from '@easyschemedit/renderer';
import { formatBlockStateString, placementWorldBounds, type Bounds3i, type Vec3i } from '@easyschemedit/domain';
import type { SavedRegion } from '../persistence/selection-storage.ts';

import { ChunkSceneManager, expandChunkKeysWithFaceNeighbors, type ChunkSceneStats } from './chunk-mesh-builder.ts';
import { ViewportCameraController, type CameraMode, type CameraPreset } from './camera-controller.ts';
import { raycastVoxels, createProjectBlockLookup, type VoxelHit } from './voxel-raycast.ts';
import { computeRulerMetrics, type RulerMetrics } from './ruler-utils.ts';

export { computeRulerMetrics, type RulerMetrics };
import {
  buildPlacementBoundsGroup,
  buildOriginMarkersGroup,
  buildSelectionBoxMesh,
  buildGridBordersGroup,
  buildConflictOverlayGroup,
  type GridBordersPrefs,
} from './overlays-builder.ts';
import { isRayHoveringRegion, intersectRayAABB } from './region-hit.ts';
import { RegionContextMenu, type ExpandDirection } from './RegionContextMenu.tsx';
import { ClipboardDrawer } from './ClipboardDrawer.tsx';
import { getClipboardDimensions } from './clipboard-preview.ts';

export interface GhostPreviewSpec {
  bounds: Bounds3i;
  position: Vec3i;
  rotationY: 0 | 90 | 180 | 270;
  mirror: 'none' | 'x' | 'z';
}

const EMPTY_STRING_SET = new Set<string>();

function isValidCameraSnapshot(snap: unknown): snap is {
  mode: CameraMode;
  target: [number, number, number];
  distance: number;
  yaw: number;
  pitch: number;
  fov?: number;
} {
  if (!snap || typeof snap !== 'object') return false;
  const s = snap as any;
  const dist = s.distance;
  if (typeof dist !== 'number' || !Number.isFinite(dist) || dist < 1 || dist > 800) return false;
  if (!Array.isArray(s.target) || s.target.length !== 3) return false;
  const [tx, ty, tz] = s.target;
  if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) return false;
  if (Math.hypot(tx, ty, tz) > 4000) return false;
  return true;
}

const TRANSFORM_OR_METADATA_EVENT_KINDS = new Set<string>([
  'transform',
  'move',
  'rotate',
  'mirror',
  'visible',
  'lock',
  'select',
  'metadata',
  'placement:transform',
  'placement:move',
  'placement:rotate',
  'placement:mirror',
  'placement:setorigin',
  'placement:set-origin',
  'placement:sethidden',
  'placement:set-hidden',
  'placement:setvisibility',
  'placement:set-visible',
  'placement:setlocked',
  'placement:set-locked',
  'placement:rename',
  'group:transform',
  'selection:set',
  'selection:clear',
]);

function isTransformOrMetadataEvent(kind: string): boolean {
  if (!kind) return false;
  const lower = kind.toLowerCase();
  // Any event that adds, removes, duplicates, replaces, bakes, or pastes blocks must trigger full chunk sync
  if (
    lower.includes('remove') ||
    lower.includes('delete') ||
    lower.includes('add') ||
    lower.includes('replace') ||
    lower.includes('duplicate') ||
    lower.includes('bake') ||
    lower.includes('paste') ||
    lower.includes('cut') ||
    lower.includes('undo') ||
    lower.includes('redo') ||
    lower.includes('sync')
  ) {
    return false;
  }
  return TRANSFORM_OR_METADATA_EVENT_KINDS.has(lower);
}

function disposeGroupResources(obj: THREE.Object3D | null | undefined): void {
  if (!obj) return;
  obj.traverse((child: any) => {
    if (child.geometry && typeof child.geometry.dispose === 'function') {
      child.geometry.dispose();
    }
    if (child.material) {
      if (Array.isArray(child.material)) {
        for (const mat of child.material) {
          if (mat && typeof mat.dispose === 'function') {
            mat.dispose();
          }
        }
      } else if (typeof child.material.dispose === 'function') {
        child.material.dispose();
      }
    }
    if (typeof child.dispose === 'function') {
      child.dispose();
    }
  });
}

function makeAlignmentPoint(
  axis: number,
  alignVal: number,
  u: number,
  v: number
): [number, number, number] {
  if (axis === 0) return [alignVal, u, v];
  if (axis === 1) return [u, alignVal, v];
  return [u, v, alignVal];
}

function isSameVoxelHit(a: VoxelHit | null, b: VoxelHit | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.placementId === b.placementId &&
    a.position[0] === b.position[0] &&
    a.position[1] === b.position[1] &&
    a.position[2] === b.position[2] &&
    a.state?.id === b.state?.id
  );
}

function createCornerMarkerGroup(name: string, fillColor: number, edgeColor: number): THREE.Group {
  const group = new THREE.Group();
  group.name = name;
  group.visible = false;
  group.renderOrder = 997;

  const boxGeo = new THREE.BoxGeometry(1.012, 1.012, 1.012);
  const fillMat = new THREE.MeshBasicMaterial({
    color: fillColor,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  group.add(new THREE.Mesh(boxGeo, fillMat));

  const edgesGeo = new THREE.EdgesGeometry(boxGeo);
  const edgeMat = new THREE.LineBasicMaterial({
    color: edgeColor,
    transparent: true,
    opacity: 1.0,
    depthWrite: false,
  });
  group.add(new THREE.LineSegments(edgesGeo, edgeMat));

  return group;
}

export interface ViewportCanvasProps {
  session: EditorSession;
  atlasTexture?: THREE.Texture | null;
  assetSource?: AssetSource;
  uvLookup?: (tex: string) => TextureUvInfo | undefined;
  activeTool?: string;
  selectedTool?: string;
  onSelectPlacement?: (id: string | null) => void;
  ghostPreview?: GhostPreviewSpec | null;
  onVoxelClick?: (hit: VoxelHit, event: React.MouseEvent) => void;
  onVoxelHover?: (hit: VoxelHit | null) => void;
  conflictOverlayPositions?: {
    sameState: Vec3i[];
    stateConflict: Vec3i[];
  };
  selectedPlacementIds?: Set<string>;
  dragSnapStep?: 1 | 16;
  selectedVoxelPosition?: Vec3i | null;
  onClearSelectedVoxel?: () => void;
  activeSchematicId?: string | null;
  onSetOriginFromSelectedVoxel?: () => void;
  regionPos1?: Vec3i | null;
  regionPos2?: Vec3i | null;
  regionPickMode?: 'pos1' | 'pos2' | null;
  regionBounds?: Bounds3i | null;
  savedRegions?: SavedRegion[];
  activeRegionId?: string | null;
  onSelectRegion?: (regionId: string) => void;
  onAddNewRegion?: () => void;
  onRemoveRegion?: (regionId: string) => void;
  clipboardEntries?: ClipboardEntry[];
  activePasteEntryId?: string | null;
  onSelectPasteEntry?: (entryId: string | null) => void;
  onDeleteClipboardEntry?: (entryId: string) => void;
  onClearClipboard?: () => void;
  onPasteAtTarget?: (targetPos: Vec3i, entryId?: string) => void;
  onSetPos1FromSelectedVoxel?: () => void;
  onSetPos2FromSelectedVoxel?: () => void;
  onClearRegionSelection?: () => void;
  onDeselectActiveRegion?: () => void;
  onCancelRegionPick?: () => void;
  onRegionFill?: (blockId: string) => void;
  onRegionReplace?: (fromId: string, toId: string) => void;
  onRegionWalls?: (blockId: string) => void;
  onRegionHollow?: () => void;
  onRegionStack?: (count: number, offset: Vec3i) => void;
  onRegionMove?: (offset: Vec3i) => void;
  onRegionExpand?: (direction: ExpandDirection, amount: number) => void;
  onRegionChunkSnap?: () => void;
  onRegionCopy?: () => void;
  onRegionCut?: () => void;
  onRegionPaste?: () => void;
  onRegionDelete?: () => void;
  onRotateClipboardEntry?: (entryId: string) => void;
  onFlipClipboardEntry?: (entryId: string, axis: 'x' | 'z') => void;
  hasRegionClipboard?: boolean;
  defaultBlockId?: string;
  ySliceRange?: { minY: number; maxY: number } | null;
  symmetryMode?: 'off' | 'x' | 'z' | 'xz';
  symmetryPivot?: Vec3i | null;
  brushConfig?: {
    radius: number;
    shape: 'sphere' | 'cylinder' | 'cube' | 'flatten' | 'smooth';
    pattern?: string;
    replaceAirOnly?: boolean;
  };
  onPickBlock?: (blockStateStr: string) => void;
  onPlaceVoxel?: (pos: Vec3i, faceNormal: Vec3i) => void;
  onBreakVoxel?: (pos: Vec3i) => void;
  onBrushStroke?: (center: Vec3i) => void;
}

export const ViewportCanvas: React.FC<ViewportCanvasProps> = ({
  session,
  atlasTexture = null,
  assetSource,
  uvLookup,
  activeTool = 'select',
  selectedTool,
  onSelectPlacement,
  ghostPreview = null,
  onVoxelClick,
  onVoxelHover,
  conflictOverlayPositions,
  selectedPlacementIds = EMPTY_STRING_SET,
  dragSnapStep = 1,
  selectedVoxelPosition = null,
  onClearSelectedVoxel,
  activeSchematicId = null,
  onSetOriginFromSelectedVoxel,
  regionPos1 = null,
  regionPos2 = null,
  regionPickMode = null,
  regionBounds = null,
  savedRegions = [],
  activeRegionId = null,
  onSelectRegion,
  onAddNewRegion,
  onRemoveRegion,
  clipboardEntries = [],
  activePasteEntryId = null,
  onSelectPasteEntry,
  onDeleteClipboardEntry,
  onClearClipboard,
  onPasteAtTarget,
  onSetPos1FromSelectedVoxel,
  onSetPos2FromSelectedVoxel,
  onClearRegionSelection,
  onDeselectActiveRegion,
  onCancelRegionPick,
  onRegionFill,
  onRegionReplace,
  onRegionWalls,
  onRegionHollow,
  onRegionStack,
  onRegionMove,
  onRegionExpand,
  onRegionChunkSnap,
  onRegionCopy,
  onRegionCut,
  onRegionPaste,
  onRegionDelete,
  onRotateClipboardEntry,
  onFlipClipboardEntry,
  hasRegionClipboard = false,
  defaultBlockId = 'minecraft:stone',
  ySliceRange = null,
  symmetryMode = 'off',
  symmetryPivot = null,
  brushConfig,
  onPickBlock,
  onPlaceVoxel,
  onBreakVoxel,
  onBrushStroke,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Three.js and controller refs
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const chunkManagerRef = useRef<ChunkSceneManager | null>(null);
  const cameraCtrlRef = useRef<ViewportCameraController | null>(null);

  // Transform gizmo refs
  const transformCtrlRef = useRef<TransformControls | null>(null);
  const gizmoProxyRef = useRef<THREE.Object3D | null>(null);
  const isGizmoDraggingRef = useRef<boolean>(false);
  const dragStartPlacementIdRef = useRef<string | null>(null);
  const dragStartTranslationRef = useRef<[number, number, number]>([0, 0, 0]);
  const dragStartRotationYRef = useRef<number>(0);
  const dragStartGizmoPosRef = useRef<THREE.Vector3>(new THREE.Vector3());
  const dragStartGizmoRotRef = useRef<number>(0);
  const dragSnappedTranslationRef = useRef<[number, number, number] | null>(null);
  const dragStartBoundsRef = useRef<Bounds3i | null>(null);
  const alignGuidesLineRef = useRef<THREE.LineSegments | null>(null);
  const onSelectPlacementRef = useRef(onSelectPlacement);
  onSelectPlacementRef.current = onSelectPlacement;
  const selectedToolRef = useRef(selectedTool);
  selectedToolRef.current = selectedTool;
  const activeToolRef = useRef(activeTool);
  activeToolRef.current = activeTool;
  const shiftKeyRef = useRef<boolean>(false);
  const [sessionRevision, setSessionRevision] = useState<number>(() => session.peekProject().revision);
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [contextMenuBounds, setContextMenuBounds] = useState<Bounds3i | null>(null);
  const [isClipboardOpen, setIsClipboardOpen] = useState<boolean>(false);
  const [rulerPointA, setRulerPointA] = useState<Vec3i | null>(null);
  const [rulerPointB, setRulerPointB] = useState<Vec3i | null>(null);
  const rulerPointARef = useRef<Vec3i | null>(null);
  rulerPointARef.current = rulerPointA;
  const rulerPointBRef = useRef<Vec3i | null>(null);
  rulerPointBRef.current = rulerPointB;

  useEffect(() => {
    if (!regionBounds && (!savedRegions || savedRegions.length === 0)) {
      setContextMenuPos(null);
      setContextMenuBounds(null);
    }
  }, [regionBounds, savedRegions]);

  // Overlay root groups
  const placementBoundsGroupRef = useRef<THREE.Group | null>(null);
  const originMarkersGroupRef = useRef<THREE.Group | null>(null);
  const selectionGroupRef = useRef<THREE.Group | null>(null);
  const gridGroupRef = useRef<THREE.Group | null>(null);
  const conflictGroupRef = useRef<THREE.Group | null>(null);
  const ghostGroupRef = useRef<THREE.Group | null>(null);
  const pasteGhostGroupRef = useRef<THREE.Group | null>(null);
  const originGroupRef = useRef<THREE.Group | null>(null);
  const groundGridRef = useRef<THREE.GridHelper | null>(null);
  const hoverHighlightRef = useRef<THREE.Group | null>(null);
  const selectedVoxelHighlightRef = useRef<THREE.Group | null>(null);
  const pos1MarkerRef = useRef<THREE.Group | null>(null);
  const pos2MarkerRef = useRef<THREE.Group | null>(null);
  const brushPreviewGroupRef = useRef<THREE.Group | null>(null);
  const symmetryGroupRef = useRef<THREE.Group | null>(null);
  const rulerGroupRef = useRef<THREE.Group | null>(null);

  // Prop refs for stable callbacks
  const activeSchematicIdRef = useRef<string | null>(activeSchematicId);
  activeSchematicIdRef.current = activeSchematicId;
  const suppressAutoFrameForSchematicRef = useRef<string | null>(null);
  const regionPos1Ref = useRef<Vec3i | null>(regionPos1);
  regionPos1Ref.current = regionPos1;
  const regionPos2Ref = useRef<Vec3i | null>(regionPos2);
  regionPos2Ref.current = regionPos2;
  const regionPickModeRef = useRef<'pos1' | 'pos2' | null>(regionPickMode);
  regionPickModeRef.current = regionPickMode;
  const regionBoundsRef = useRef<Bounds3i | null>(regionBounds);
  regionBoundsRef.current = regionBounds;
  const savedRegionsRef = useRef<SavedRegion[]>(savedRegions);
  savedRegionsRef.current = savedRegions;
  const activeRegionIdRef = useRef<string | null>(activeRegionId);
  activeRegionIdRef.current = activeRegionId;
  const onSelectRegionRef = useRef(onSelectRegion);
  onSelectRegionRef.current = onSelectRegion;
  const activePasteEntryIdRef = useRef<string | null>(activePasteEntryId);
  activePasteEntryIdRef.current = activePasteEntryId;
  const onPasteAtTargetRef = useRef(onPasteAtTarget);
  onPasteAtTargetRef.current = onPasteAtTarget;
  const ySliceRangeRef = useRef<{ minY: number; maxY: number } | null>(ySliceRange ?? null);
  ySliceRangeRef.current = ySliceRange ?? null;
  const symmetryModeRef = useRef<'off' | 'x' | 'z' | 'xz'>(symmetryMode);
  symmetryModeRef.current = symmetryMode;
  const symmetryPivotRef = useRef<Vec3i | null>(symmetryPivot ?? null);
  symmetryPivotRef.current = symmetryPivot ?? null;
  const brushConfigRef = useRef(brushConfig);
  brushConfigRef.current = brushConfig;
  const onPickBlockRef = useRef(onPickBlock);
  onPickBlockRef.current = onPickBlock;
  const onPlaceVoxelRef = useRef(onPlaceVoxel);
  onPlaceVoxelRef.current = onPlaceVoxel;
  const onBreakVoxelRef = useRef(onBreakVoxel);
  onBreakVoxelRef.current = onBreakVoxel;
  const onBrushStrokeRef = useRef(onBrushStroke);
  onBrushStrokeRef.current = onBrushStroke;

  const cameraSaveTimeoutRef = useRef<number | null>(null);
  const lastSavedCameraJsonRef = useRef<string>('');
  const prevActiveSchematicIdRef = useRef<string | null>(activeSchematicId ?? null);

  const flushCameraSave = useCallback((schemIdToSave?: string | null) => {
    const schemId = schemIdToSave ?? activeSchematicIdRef.current;
    if (!schemId || !cameraCtrlRef.current) return;
    try {
      const snap = cameraCtrlRef.current.getSnapshot();
      const json = JSON.stringify(snap);
      localStorage.setItem('ese_camera:' + schemId, json);
      lastSavedCameraJsonRef.current = json;
    } catch {
      // Ignore storage errors
    }
  }, []);

  const scheduleCameraSave = useCallback(() => {
    const schemId = activeSchematicIdRef.current;
    if (!schemId || !cameraCtrlRef.current) return;
    if (cameraSaveTimeoutRef.current !== null) {
      window.clearTimeout(cameraSaveTimeoutRef.current);
    }
    cameraSaveTimeoutRef.current = window.setTimeout(() => {
      cameraSaveTimeoutRef.current = null;
      const currentSchemId = activeSchematicIdRef.current;
      if (!currentSchemId || !cameraCtrlRef.current) return;
      try {
        const snap = cameraCtrlRef.current.getSnapshot();
        const json = JSON.stringify(snap);
        if (json !== lastSavedCameraJsonRef.current) {
          lastSavedCameraJsonRef.current = json;
          localStorage.setItem('ese_camera:' + currentSchemId, json);
        }
      } catch {
        // Ignore storage errors
      }
    }, 250);
  }, []);

  const assetSourceRef = useRef(assetSource);
  assetSourceRef.current = assetSource;
  const uvLookupRef = useRef(uvLookup);
  uvLookupRef.current = uvLookup;
  const selectedPlacementIdsRef = useRef(selectedPlacementIds);
  selectedPlacementIdsRef.current = selectedPlacementIds;
  const selectedVoxelPositionRef = useRef(selectedVoxelPosition);
  selectedVoxelPositionRef.current = selectedVoxelPosition;
  const onClearSelectedVoxelRef = useRef(onClearSelectedVoxel);
  onClearSelectedVoxelRef.current = onClearSelectedVoxel;
  const gridPrefsRef = useRef<GridBordersPrefs>({
    chunkBorders: false,
    sectionBorders: false,
    blockBorders: false,
  });
  const conflictOverlayPositionsRef = useRef(conflictOverlayPositions);
  conflictOverlayPositionsRef.current = conflictOverlayPositions;
  const ghostPreviewRef = useRef(ghostPreview);
  ghostPreviewRef.current = ghostPreview;
  const onVoxelHoverRef = useRef(onVoxelHover);
  onVoxelHoverRef.current = onVoxelHover;
  const dragSnapStepRef = useRef<1 | 16>(dragSnapStep);
  useEffect(() => {
    dragSnapStepRef.current = dragSnapStep;
  }, [dragSnapStep]);
  const prevPlacementCountRef = useRef<number>(0);
  const pointerDownPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const orbitPivotCandidateRef = useRef<[number, number, number] | null>(null);
  const orbitPivotAppliedRef = useRef<boolean>(false);

  // UI state
  const [contextLost, setContextLost] = useState<boolean>(false);
  const [cameraMode, setCameraMode] = useState<CameraMode>('orbit');
  const [gridPrefs, setGridPrefs] = useState<GridBordersPrefs>({
    chunkBorders: false,
    sectionBorders: false,
    blockBorders: false,
  });
  gridPrefsRef.current = gridPrefs;
  const [hudCollapsed, setHudCollapsed] = useState<boolean>(true);
  const [stats, setStats] = useState<ChunkSceneStats>({
    meshCount: 0,
    chunkCount: 0,
    placementCount: 0,
    triangleCount: 0,
  });
  const [hoveredVoxel, setHoveredVoxel] = useState<VoxelHit | null>(null);

  // Animation frame & input tracking
  const animFrameIdRef = useRef<number | null>(null);
  const chunkSyncRafRef = useRef<number | null>(null);
  const isDraggingRef = useRef<boolean>(false);
  const dragButtonRef = useRef<number>(0);
  const lastMousePosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const keysDownRef = useRef<Set<string>>(new Set());

  // Raycaster helper vectors
  const mouseRaycaster = useRef(new THREE.Raycaster());
  const mouseNdc = useRef(new THREE.Vector2());

  // Raycast throttling and wheel cache
  const lastHoverRaycastTimeRef = useRef<number>(0);
  const lastHoveredVoxelRef = useRef<VoxelHit | null>(null);
  const hoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastWheelRaycastRef = useRef<{
    x: number;
    y: number;
    time: number;
    anchor: [number, number, number] | null;
  } | null>(null);

  // --------------------------------------------------------------------------
  // Update Overlays
  // --------------------------------------------------------------------------
  const updateOverlays = useCallback(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    const project = session.peekProject();
    const selIds = selectedPlacementIdsRef.current;
    const gPrefs = gridPrefsRef.current;
    const cPos = conflictOverlayPositionsRef.current;
    const gPrev = ghostPreviewRef.current;

    chunkManagerRef.current?.setBlockGrid(gPrefs.blockBorders);
    (chunkManagerRef.current as any)?.setChunkGrid?.(gPrefs.chunkBorders);

    // 1. Placement bounds
    if (placementBoundsGroupRef.current) {
      disposeGroupResources(placementBoundsGroupRef.current);
      scene.remove(placementBoundsGroupRef.current);
    }
    placementBoundsGroupRef.current = buildPlacementBoundsGroup(
      project.placements,
      selIds
    );
    scene.add(placementBoundsGroupRef.current);

    // 2. Origin markers
    if (originMarkersGroupRef.current) {
      disposeGroupResources(originMarkersGroupRef.current);
      scene.remove(originMarkersGroupRef.current);
    }
    originMarkersGroupRef.current = buildOriginMarkersGroup(project.placements);
    scene.add(originMarkersGroupRef.current);

    // 3. Selection bounds
    let selBounds: Bounds3i | null = regionBoundsRef.current ?? null;
    if (!selBounds) {
      try {
        const selState = session.query<any>({ type: 'selection:get' });
        if (selState?.selection?.kind === 'cuboid') {
          const b = selState.selection.bounds;
          if (
            b &&
            (b.minX !== 0 ||
              b.maxX !== 0 ||
              b.minY !== 0 ||
              b.maxY !== 0 ||
              b.minZ !== 0 ||
              b.maxZ !== 0)
          ) {
            selBounds = {
              min: [b.minX, b.minY, b.minZ],
              maxExclusive: [b.maxX + 1, b.maxY + 1, b.maxZ + 1],
            };
          }
        }
      } catch {
        // fallback
      }
    }
    if (selectionGroupRef.current) {
      disposeGroupResources(selectionGroupRef.current);
      scene.remove(selectionGroupRef.current);
    }
    const selGroup = new THREE.Group();
    selGroup.name = 'selection-boxes-group';
    const currentSaved = savedRegionsRef.current;
    const currentActive = activeRegionIdRef.current;
    if (currentSaved && currentSaved.length > 0) {
      for (const reg of currentSaved) {
        const isActive = reg.id === currentActive;
        const b = isActive && regionBoundsRef.current ? regionBoundsRef.current : reg.bounds;
        const box = buildSelectionBoxMesh(
          b,
          isActive
            ? { colorHex: 0x14f195, fillOpacity: 0.22, wireframeColorHex: 0x39ffaa, wireframeOpacity: 0.95 }
            : { colorHex: 0x38bdf8, fillOpacity: 0.10, wireframeColorHex: 0x38bdf8, wireframeOpacity: 0.65 }
        );
        selGroup.add(box);
      }
    } else if (selBounds) {
      const box = buildSelectionBoxMesh(selBounds);
      selGroup.add(box);
    }
    selectionGroupRef.current = selGroup;
    selectionGroupRef.current.position.set(0, 0, 0);
    scene.add(selectionGroupRef.current);

    // 4. Grid borders
    let unionBounds: Bounds3i = { min: [0, 0, 0], maxExclusive: [16, 16, 16] };
    if (project.placements.length > 0) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (const p of project.placements) {
        const wb = placementWorldBounds(p);
        minX = Math.min(minX, wb.min[0]);
        minY = Math.min(minY, wb.min[1]);
        minZ = Math.min(minZ, wb.min[2]);
        maxX = Math.max(maxX, wb.maxExclusive[0]);
        maxY = Math.max(maxY, wb.maxExclusive[1]);
        maxZ = Math.max(maxZ, wb.maxExclusive[2]);
      }
      if (Number.isFinite(minX)) {
        unionBounds = {
          min: [minX, minY, minZ],
          maxExclusive: [maxX, maxY, maxZ],
        };
      }
    }
    if (gridGroupRef.current) {
      disposeGroupResources(gridGroupRef.current);
      scene.remove(gridGroupRef.current);
    }
    gridGroupRef.current = buildGridBordersGroup(unionBounds, gPrefs);
    scene.add(gridGroupRef.current);

    if (groundGridRef.current) {
      groundGridRef.current.visible = project.placements.length === 0 && !gPrefs.chunkBorders;
    }

    // 5. Conflicts
    if (conflictGroupRef.current) {
      disposeGroupResources(conflictGroupRef.current);
      scene.remove(conflictGroupRef.current);
    }
    const confGroup = new THREE.Group();
    confGroup.name = 'conflicts-root';
    if (cPos?.sameState?.length) {
      confGroup.add(buildConflictOverlayGroup(cPos.sameState, 0x00e5ff));
    }
    if (cPos?.stateConflict?.length) {
      confGroup.add(buildConflictOverlayGroup(cPos.stateConflict, 0xff3344));
    }
    conflictGroupRef.current = confGroup;
    scene.add(conflictGroupRef.current);

    // 6. Ghost preview
    if (ghostGroupRef.current) {
      disposeGroupResources(ghostGroupRef.current);
      scene.remove(ghostGroupRef.current);
    }
    const ghost = new THREE.Group();
    ghost.name = 'ghost-preview';
    if (gPrev) {
      const { bounds, position, rotationY, mirror } = gPrev;
      const ghostBox = buildSelectionBoxMesh(bounds);
      ghostBox.position.set(position[0], position[1], position[2]);
      ghostBox.rotation.y = (rotationY * Math.PI) / 180;
      ghostBox.scale.set(mirror === 'x' ? -1 : 1, 1, mirror === 'z' ? -1 : 1);
      ghost.add(ghostBox);
    }
    ghostGroupRef.current = ghost;
    scene.add(ghostGroupRef.current);

    // 7. Non-zero placement origin markers
    if (originGroupRef.current) {
      disposeGroupResources(originGroupRef.current);
      scene.remove(originGroupRef.current);
    }
    const originGroup = new THREE.Group();
    originGroup.name = 'origin-markers-root';
    for (const p of project.placements) {
      if (
        p.visible !== false &&
        p.origin &&
        (p.origin[0] !== 0 || p.origin[1] !== 0 || p.origin[2] !== 0)
      ) {
        const marker = new THREE.Group();
        marker.name = p.id;
        marker.renderOrder = 996;
        marker.position.set(
          p.transform.translation[0] + 0.5,
          p.transform.translation[1] + 0.5,
          p.transform.translation[2] + 0.5
        );
        const boxGeo = new THREE.BoxGeometry(1.012, 1.012, 1.012);
        const fillMat = new THREE.MeshBasicMaterial({
          color: 0xa855f7,
          transparent: true,
          opacity: 0.38,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        });
        marker.add(new THREE.Mesh(boxGeo, fillMat));

        const edgesGeo = new THREE.EdgesGeometry(boxGeo);
        const edgeMat = new THREE.LineBasicMaterial({
          color: 0xd8b4fe,
          transparent: true,
          opacity: 1.0,
          depthWrite: false,
        });
        marker.add(new THREE.LineSegments(edgesGeo, edgeMat));

        originGroup.add(marker);
      }
    }
    originGroupRef.current = originGroup;
    scene.add(originGroup);
  }, [session]);

  // --------------------------------------------------------------------------
  // Incremental Chunk Sync (rAF Time-Sliced)
  // --------------------------------------------------------------------------
  const scheduleChunkSync = useCallback(
    (dirtyPlacementIds?: string[], dirtyChunkKeys?: string[]) => {
      const manager = chunkManagerRef.current;
      if (!manager) return;

      if (chunkSyncRafRef.current !== null) {
        cancelAnimationFrame(chunkSyncRafRef.current);
        chunkSyncRafRef.current = null;
      }

      const project = session.peekProject();

      let dirtyChunkKeysByPlacement: Map<string, string[]> | undefined;
      if (
        dirtyChunkKeys &&
        dirtyChunkKeys.length > 0 &&
        dirtyPlacementIds &&
        dirtyPlacementIds.length > 0
      ) {
        const expandedChunkKeys = expandChunkKeysWithFaceNeighbors(dirtyChunkKeys);
        dirtyChunkKeysByPlacement = new Map();
        for (const pId of dirtyPlacementIds) {
          dirtyChunkKeysByPlacement.set(pId, expandedChunkKeys);
        }
      }

      manager.queueProjectSync(project, {
        assetSource: assetSourceRef.current,
        uvLookup: uvLookupRef.current,
        dirtyChunkKeysByPlacement,
      });

      const hasMore = manager.processChunkQueue(10);
      setStats(manager.getStats());

      if (prevPlacementCountRef.current === 0 && project.placements.length > 0) {
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (const p of project.placements) {
          const wb = placementWorldBounds(p);
          minX = Math.min(minX, wb.min[0]);
          minY = Math.min(minY, wb.min[1]);
          minZ = Math.min(minZ, wb.min[2]);
          maxX = Math.max(maxX, wb.maxExclusive[0]);
          maxY = Math.max(maxY, wb.maxExclusive[1]);
          maxZ = Math.max(maxZ, wb.maxExclusive[2]);
        }
        if (
          Number.isFinite(minX) &&
          cameraCtrlRef.current &&
          suppressAutoFrameForSchematicRef.current !== activeSchematicIdRef.current
        ) {
          cameraCtrlRef.current.frameBounds({
            min: [minX, minY, minZ],
            maxExclusive: [maxX, maxY, maxZ],
          });
          if (cameraRef.current) {
            cameraCtrlRef.current.syncToThreeCamera(cameraRef.current);
          }
        }
      }
      prevPlacementCountRef.current = project.placements.length;

      if (hasMore) {
        const stepQueue = () => {
          const stillMore = manager.processChunkQueue(10);
          setStats(manager.getStats());
          if (stillMore) {
            chunkSyncRafRef.current = requestAnimationFrame(stepQueue);
          } else {
            chunkSyncRafRef.current = null;
          }
        };
        chunkSyncRafRef.current = requestAnimationFrame(stepQueue);
      }
    },
    [session]
  );

  const scheduleChunkSyncRef = useRef(scheduleChunkSync);
  scheduleChunkSyncRef.current = scheduleChunkSync;

  // Update atlas texture on manager when prop changes
  useEffect(() => {
    if (chunkManagerRef.current) {
      chunkManagerRef.current.setAtlasTexture(atlasTexture);
    }
  }, [atlasTexture]);

  // Sync Y-slice clipping range to GPU shader uniforms
  useEffect(() => {
    ySliceRangeRef.current = ySliceRange ?? null;
    chunkManagerRef.current?.setYSliceRange(
      ySliceRange ? ySliceRange.minY : null,
      ySliceRange ? ySliceRange.maxY : null
    );
  }, [ySliceRange]);

  // Sync brush wireframe preview around hovered voxel (and symmetry mirrors)
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    if (brushPreviewGroupRef.current) {
      disposeGroupResources(brushPreviewGroupRef.current);
      scene.remove(brushPreviewGroupRef.current);
      brushPreviewGroupRef.current = null;
    }

    const tool = selectedTool ?? activeTool;
    if (tool !== 'brush' || !hoveredVoxel) return;

    const radius = Math.max(0.5, brushConfig?.radius ?? 2);
    const shape = brushConfig?.shape ?? 'sphere';
    const [cx, cy, cz] = hoveredVoxel.position;

    const centers: Array<{ pos: Vec3i; primary: boolean }> = [{ pos: [cx, cy, cz], primary: true }];
    if (symmetryMode && symmetryMode !== 'off' && symmetryPivot) {
      const [px, , pz] = symmetryPivot;
      const seen = new Set<string>([`${cx},${cy},${cz}`]);
      const pushMirror = (pos: Vec3i) => {
        const key = `${pos[0]},${pos[1]},${pos[2]}`;
        if (!seen.has(key)) {
          seen.add(key);
          centers.push({ pos, primary: false });
        }
      };
      if (symmetryMode === 'x' || symmetryMode === 'xz') pushMirror([2 * px - cx, cy, cz]);
      if (symmetryMode === 'z' || symmetryMode === 'xz') pushMirror([cx, cy, 2 * pz - cz]);
      if (symmetryMode === 'xz') pushMirror([2 * px - cx, cy, 2 * pz - cz]);
    }

    let baseGeo: THREE.BufferGeometry;
    let wireGeo: THREE.BufferGeometry;
    if (shape === 'cube') {
      const side = 2 * Math.floor(radius) + 1;
      baseGeo = new THREE.BoxGeometry(side, side, side);
      wireGeo = new THREE.EdgesGeometry(baseGeo);
    } else if (shape === 'cylinder') {
      const height = 2 * Math.ceil(radius) + 1;
      baseGeo = new THREE.CylinderGeometry(radius + 0.5, radius + 0.5, height, 20, 1);
      wireGeo = new THREE.WireframeGeometry(baseGeo);
    } else if (shape === 'flatten') {
      baseGeo = new THREE.CylinderGeometry(radius + 0.5, radius + 0.5, 1, 20, 1);
      wireGeo = new THREE.WireframeGeometry(baseGeo);
    } else {
      baseGeo = new THREE.SphereGeometry(radius + 0.5, 16, 12);
      wireGeo = new THREE.WireframeGeometry(baseGeo);
    }
    baseGeo.dispose();

    const group = new THREE.Group();
    group.name = 'brush-preview-overlay';
    group.renderOrder = 998;

    const primaryMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    const mirrorMat = new THREE.LineBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });

    for (const c of centers) {
      const lines = new THREE.LineSegments(wireGeo, c.primary ? primaryMat : mirrorMat);
      lines.position.set(c.pos[0] + 0.5, c.pos[1] + 0.5, c.pos[2] + 0.5);
      group.add(lines);
    }

    brushPreviewGroupRef.current = group;
    scene.add(group);

    return () => {
      if (brushPreviewGroupRef.current && scene) {
        disposeGroupResources(brushPreviewGroupRef.current);
        scene.remove(brushPreviewGroupRef.current);
        brushPreviewGroupRef.current = null;
      }
    };
  }, [selectedTool, activeTool, hoveredVoxel, brushConfig, symmetryMode, symmetryPivot]);

  // Sync symmetry plane guide & mirrored pencil cursor preview
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    if (symmetryGroupRef.current) {
      disposeGroupResources(symmetryGroupRef.current);
      scene.remove(symmetryGroupRef.current);
      symmetryGroupRef.current = null;
    }

    if (!symmetryMode || symmetryMode === 'off' || !symmetryPivot) return;

    const [px, py, pz] = symmetryPivot;
    const group = new THREE.Group();
    group.name = 'symmetry-guide-overlay';
    group.renderOrder = 996;

    const linePoints: number[] = [];
    const extent = 32;
    if (symmetryMode === 'x' || symmetryMode === 'xz') {
      const wx = px + 0.5;
      linePoints.push(wx, py, pz + 0.5 - extent, wx, py, pz + 0.5 + extent);
      linePoints.push(wx, py - 8, pz + 0.5, wx, py + 16, pz + 0.5);
    }
    if (symmetryMode === 'z' || symmetryMode === 'xz') {
      const wz = pz + 0.5;
      linePoints.push(px + 0.5 - extent, py, wz, px + 0.5 + extent, py, wz);
      linePoints.push(px + 0.5, py - 8, wz, px + 0.5, py + 16, wz);
    }

    if (linePoints.length > 0) {
      const axisGeo = new THREE.BufferGeometry();
      axisGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePoints, 3));
      const axisMat = new THREE.LineBasicMaterial({
        color: 0xc084fc,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
      });
      group.add(new THREE.LineSegments(axisGeo, axisMat));
    }

    const tool = selectedTool ?? activeTool;
    if (tool === 'pencil' && hoveredVoxel) {
      const targetPos: Vec3i = hoveredVoxel.placementId
        ? hoveredVoxel.adjacentPosition
        : hoveredVoxel.position;
      const [tx, ty, tz] = targetPos;
      const seen = new Set<string>([`${tx},${ty},${tz}`]);
      const mirrorPositions: Vec3i[] = [];
      const pushMirror = (pos: Vec3i) => {
        const key = `${pos[0]},${pos[1]},${pos[2]}`;
        if (!seen.has(key)) {
          seen.add(key);
          mirrorPositions.push(pos);
        }
      };
      if (symmetryMode === 'x' || symmetryMode === 'xz') pushMirror([2 * px - tx, ty, tz]);
      if (symmetryMode === 'z' || symmetryMode === 'xz') pushMirror([tx, ty, 2 * pz - tz]);
      if (symmetryMode === 'xz') pushMirror([2 * px - tx, ty, 2 * pz - tz]);

      if (mirrorPositions.length > 0) {
        const boxGeo = new THREE.BoxGeometry(1.008, 1.008, 1.008);
        const edgesGeo = new THREE.EdgesGeometry(boxGeo);
        boxGeo.dispose();
        const edgeMat = new THREE.LineBasicMaterial({
          color: 0xc084fc,
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
        });
        for (const mp of mirrorPositions) {
          const seg = new THREE.LineSegments(edgesGeo, edgeMat);
          seg.position.set(mp[0] + 0.5, mp[1] + 0.5, mp[2] + 0.5);
          group.add(seg);
        }
      }
    }

    symmetryGroupRef.current = group;
    scene.add(group);

    return () => {
      if (symmetryGroupRef.current && scene) {
        disposeGroupResources(symmetryGroupRef.current);
        scene.remove(symmetryGroupRef.current);
        symmetryGroupRef.current = null;
      }
    };
  }, [symmetryMode, symmetryPivot, selectedTool, activeTool, hoveredVoxel]);

  // Sync 3D ruler line and corner markers
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    if (rulerGroupRef.current) {
      disposeGroupResources(rulerGroupRef.current);
      scene.remove(rulerGroupRef.current);
      rulerGroupRef.current = null;
    }

    const tool = selectedTool ?? activeTool;
    if (tool !== 'ruler' || !rulerPointA) return;

    const group = new THREE.Group();
    group.name = 'ruler-overlay';
    group.renderOrder = 999;

    const markerA = createCornerMarkerGroup('ruler-marker-a', 0x00ffff, 0x00ffff);
    markerA.position.set(rulerPointA[0] + 0.5, rulerPointA[1] + 0.5, rulerPointA[2] + 0.5);
    markerA.visible = true;
    group.add(markerA);

    const endPoint = rulerPointB ?? hoveredVoxel?.position ?? null;
    if (endPoint) {
      const markerB = createCornerMarkerGroup('ruler-marker-b', 0x22d3ee, 0x67e8f9);
      markerB.position.set(endPoint[0] + 0.5, endPoint[1] + 0.5, endPoint[2] + 0.5);
      markerB.visible = true;
      group.add(markerB);

      const lineGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(rulerPointA[0] + 0.5, rulerPointA[1] + 0.5, rulerPointA[2] + 0.5),
        new THREE.Vector3(endPoint[0] + 0.5, endPoint[1] + 0.5, endPoint[2] + 0.5),
      ]);
      const lineMat = new THREE.LineBasicMaterial({
        color: 0x00ffff,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        depthWrite: false,
      });
      const line = new THREE.Line(lineGeo, lineMat);
      line.renderOrder = 999;
      group.add(line);
    }

    rulerGroupRef.current = group;
    scene.add(group);

    return () => {
      if (rulerGroupRef.current && scene) {
        disposeGroupResources(rulerGroupRef.current);
        scene.remove(rulerGroupRef.current);
        rulerGroupRef.current = null;
      }
    };
  }, [selectedTool, activeTool, rulerPointA, rulerPointB, hoveredVoxel]);

  // Clear ruler points on Escape key
  useEffect(() => {
    const tool = selectedTool ?? activeTool;
    if (tool !== 'ruler' || !rulerPointA) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const target = e.target as HTMLElement | null;
        const tagName = target?.tagName?.toUpperCase();
        if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') return;
        e.preventDefault();
        setRulerPointA(null);
        setRulerPointB(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedTool, activeTool, rulerPointA]);

  // Separate useEffects for prop updates without recreating WebGL context
  useEffect(() => {
    chunkManagerRef.current?.setBlockGrid(gridPrefs.blockBorders);
    (chunkManagerRef.current as any)?.setChunkGrid?.(gridPrefs.chunkBorders);
    updateOverlays();
  }, [updateOverlays, selectedPlacementIds, gridPrefs, conflictOverlayPositions, ghostPreview]);

  useEffect(() => {
    scheduleChunkSync();
  }, [scheduleChunkSync, assetSource, uvLookup, atlasTexture]);

  const updateHoverHighlight = useCallback((hit: VoxelHit | null) => {
    if (!hoverHighlightRef.current) return;
    if (hit) {
      hoverHighlightRef.current.position.set(
        hit.position[0] + 0.5,
        hit.position[1] + 0.5,
        hit.position[2] + 0.5
      );
      hoverHighlightRef.current.visible = true;
    } else {
      hoverHighlightRef.current.visible = false;
    }
  }, []);

  // Update hover highlight overlay when hoveredVoxel changes
  useEffect(() => {
    if (hoverHighlightRef.current) {
      if (hoveredVoxel) {
        hoverHighlightRef.current.position.set(
          hoveredVoxel.position[0] + 0.5,
          hoveredVoxel.position[1] + 0.5,
          hoveredVoxel.position[2] + 0.5
        );
        hoverHighlightRef.current.visible = true;
      } else {
        hoverHighlightRef.current.visible = false;
      }
    }
  }, [hoveredVoxel]);

  // Sync selected voxel highlight overlay when selectedVoxelPosition changes
  useEffect(() => {
    if (selectedVoxelHighlightRef.current) {
      if (selectedVoxelPosition) {
        selectedVoxelHighlightRef.current.position.set(
          selectedVoxelPosition[0] + 0.5,
          selectedVoxelPosition[1] + 0.5,
          selectedVoxelPosition[2] + 0.5
        );
        selectedVoxelHighlightRef.current.visible = true;
      } else {
        selectedVoxelHighlightRef.current.visible = false;
      }
    }
  }, [selectedVoxelPosition]);

  // Sync Pos 1 and Pos 2 corner markers
  useEffect(() => {
    if (pos1MarkerRef.current) {
      if (regionPos1) {
        pos1MarkerRef.current.position.set(
          regionPos1[0] + 0.5,
          regionPos1[1] + 0.5,
          regionPos1[2] + 0.5
        );
        pos1MarkerRef.current.visible = true;
      } else {
        pos1MarkerRef.current.visible = false;
      }
    }
    if (pos2MarkerRef.current) {
      if (regionPos2) {
        pos2MarkerRef.current.position.set(
          regionPos2[0] + 0.5,
          regionPos2[1] + 0.5,
          regionPos2[2] + 0.5
        );
        pos2MarkerRef.current.visible = true;
      } else {
        pos2MarkerRef.current.visible = false;
      }
    }
  }, [regionPos1, regionPos2]);

  // Sync selectionGroupRef immediately when regionBounds or savedRegions changes
  useEffect(() => {
    regionBoundsRef.current = regionBounds;
    savedRegionsRef.current = savedRegions;
    activeRegionIdRef.current = activeRegionId;
    const scene = sceneRef.current;
    if (!scene) return;
    if (selectionGroupRef.current) {
      disposeGroupResources(selectionGroupRef.current);
      scene.remove(selectionGroupRef.current);
    }
    const selGroup = new THREE.Group();
    selGroup.name = 'selection-boxes-group';
    if (savedRegions && savedRegions.length > 0) {
      for (const reg of savedRegions) {
        const isActive = reg.id === activeRegionId;
        const b = isActive && regionBounds ? regionBounds : reg.bounds;
        const box = buildSelectionBoxMesh(
          b,
          isActive
            ? { colorHex: 0x14f195, fillOpacity: 0.22, wireframeColorHex: 0x39ffaa, wireframeOpacity: 0.95 }
            : { colorHex: 0x38bdf8, fillOpacity: 0.10, wireframeColorHex: 0x38bdf8, wireframeOpacity: 0.65 }
        );
        selGroup.add(box);
      }
    } else if (regionBounds) {
      const box = buildSelectionBoxMesh(regionBounds);
      selGroup.add(box);
    }
    selectionGroupRef.current = selGroup;
    selectionGroupRef.current.position.set(0, 0, 0);
    scene.add(selectionGroupRef.current);
  }, [regionBounds, savedRegions, activeRegionId]);

  // Sync paste ghost box when activePasteEntryId or hoveredVoxel changes
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    if (pasteGhostGroupRef.current) {
      disposeGroupResources(pasteGhostGroupRef.current);
      scene.remove(pasteGhostGroupRef.current);
      pasteGhostGroupRef.current = null;
    }

    if (!activePasteEntryId || !hoveredVoxel || !clipboardEntries) {
      return;
    }

    const activeEntry = clipboardEntries.find((e) => e.id === activePasteEntryId);
    if (!activeEntry) {
      return;
    }

    const dims = getClipboardDimensions(activeEntry);
    if (dims.width <= 0 || dims.height <= 0 || dims.depth <= 0) {
      return;
    }

    const pasteTarget: Vec3i = hoveredVoxel.placementId
      ? hoveredVoxel.adjacentPosition
      : hoveredVoxel.position;

    const bounds: Bounds3i = {
      min: pasteTarget,
      maxExclusive: [
        pasteTarget[0] + dims.width,
        pasteTarget[1] + dims.height,
        pasteTarget[2] + dims.depth,
      ],
    };

    const ghost = buildSelectionBoxMesh(bounds, {
      colorHex: 0x4a9eff,
      fillOpacity: 0.18,
      wireframeColorHex: 0x60a5fa,
      wireframeOpacity: 0.9,
    });
    ghost.name = 'paste-ghost-overlay';
    pasteGhostGroupRef.current = ghost;
    scene.add(ghost);

    return () => {
      if (pasteGhostGroupRef.current && scene) {
        disposeGroupResources(pasteGhostGroupRef.current);
        scene.remove(pasteGhostGroupRef.current);
        pasteGhostGroupRef.current = null;
      }
    };
  }, [activePasteEntryId, hoveredVoxel, clipboardEntries]);

  // Cancel paste mode on Escape
  useEffect(() => {
    if (!activePasteEntryId) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const target = e.target as HTMLElement | null;
        const tagName = target?.tagName?.toUpperCase();
        if (
          tagName === 'INPUT' ||
          tagName === 'TEXTAREA' ||
          tagName === 'SELECT'
        ) {
          return;
        }
        e.preventDefault();
        onSelectPasteEntry?.(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [activePasteEntryId, onSelectPasteEntry]);

  // Restore camera state per schematic ID & handle camera persistence
  useEffect(() => {
    if (prevActiveSchematicIdRef.current && prevActiveSchematicIdRef.current !== activeSchematicId) {
      flushCameraSave(prevActiveSchematicIdRef.current);
    }
    prevActiveSchematicIdRef.current = activeSchematicId ?? null;
    activeSchematicIdRef.current = activeSchematicId ?? null;

    if (activeSchematicId) {
      try {
        const raw = localStorage.getItem('ese_camera:' + activeSchematicId);
        if (raw) {
          const snap = JSON.parse(raw);
          if (isValidCameraSnapshot(snap) && cameraCtrlRef.current) {
            cameraCtrlRef.current.restoreSnapshot(snap);
            if (cameraRef.current) {
              cameraCtrlRef.current.syncToThreeCamera(cameraRef.current);
            }
            suppressAutoFrameForSchematicRef.current = activeSchematicId;
            lastSavedCameraJsonRef.current = raw;
            return;
          }
        }
      } catch {
        // Fallback
      }
      suppressAutoFrameForSchematicRef.current = null;
      if (cameraCtrlRef.current) {
        const placements = session.peekProject().placements;
        if (placements.length === 0) {
          cameraCtrlRef.current.restoreSnapshot({
            mode: cameraCtrlRef.current.getMode(),
            target: [0, 8, 0],
            distance: 35,
            yaw: Math.PI / 4,
            pitch: Math.PI / 6,
          });
          if (cameraRef.current) {
            cameraCtrlRef.current.syncToThreeCamera(cameraRef.current);
          }
        } else {
          let minX = Infinity, minY = Infinity, minZ = Infinity;
          let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
          for (const p of placements) {
            const wb = placementWorldBounds(p);
            minX = Math.min(minX, wb.min[0]);
            minY = Math.min(minY, wb.min[1]);
            minZ = Math.min(minZ, wb.min[2]);
            maxX = Math.max(maxX, wb.maxExclusive[0]);
            maxY = Math.max(maxY, wb.maxExclusive[1]);
            maxZ = Math.max(maxZ, wb.maxExclusive[2]);
          }
          if (Number.isFinite(minX)) {
            cameraCtrlRef.current.frameBounds({
              min: [minX, minY, minZ],
              maxExclusive: [maxX, maxY, maxZ],
            });
            if (cameraRef.current) {
              cameraCtrlRef.current.syncToThreeCamera(cameraRef.current);
            }
          }
        }
      }
    } else {
      suppressAutoFrameForSchematicRef.current = null;
    }
  }, [activeSchematicId, flushCameraSave]);

  // Flush camera save on page beforeunload
  useEffect(() => {
    const handleBeforeUnload = () => {
      flushCameraSave();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      if (cameraSaveTimeoutRef.current !== null) {
        window.clearTimeout(cameraSaveTimeoutRef.current);
      }
    };
  }, [flushCameraSave]);

  // Handle Escape key to cancel region pick mode
  useEffect(() => {
    if (!regionPickMode) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const target = e.target as HTMLElement | null;
        const tagName = target?.tagName?.toUpperCase();
        if (
          tagName === 'INPUT' ||
          tagName === 'TEXTAREA' ||
          tagName === 'SELECT' ||
          target?.isContentEditable
        ) {
          return;
        }
        e.preventDefault();
        onCancelRegionPick?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [regionPickMode, onCancelRegionPick]);

  // --------------------------------------------------------------------------
  // Main Three.js Lifecycle
  // --------------------------------------------------------------------------
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 600;

    // Scene
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x181824);
    sceneRef.current = scene;

    // Camera
    const camera = new THREE.PerspectiveCamera(60, width / height, 0.5, 16000);
    cameraRef.current = camera;

    // Camera controller
    const cameraCtrl = new ViewportCameraController({
      mode: cameraMode,
      target: [0, 8, 0],
      distance: 35,
      yaw: Math.PI / 4,
      pitch: Math.PI / 6,
    });
    cameraCtrlRef.current = cameraCtrl;
    cameraCtrl.syncToThreeCamera(camera);

    // Renderer
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    rendererRef.current = renderer;

    // Lighting
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.75);
    const dirLight1 = new THREE.DirectionalLight(0xffffff, 0.85);
    dirLight1.position.set(60, 100, 40);
    const dirLight2 = new THREE.DirectionalLight(0xaabbcc, 0.35);
    dirLight2.position.set(-50, -40, -50);
    scene.add(ambientLight, dirLight1, dirLight2);

    // Ground helper
    const groundGrid = new THREE.GridHelper(128, 128, 0x444466, 0x252538);
    groundGrid.position.y = -0.01;
    groundGrid.visible = session.peekProject().placements.length === 0 && !gridPrefsRef.current.chunkBorders;
    groundGridRef.current = groundGrid;
    scene.add(groundGrid);

    // Chunk Manager
    const chunkManager = new ChunkSceneManager();
    chunkManager.setBlockGrid(gridPrefsRef.current.blockBorders);
    (chunkManager as any).setChunkGrid?.(gridPrefsRef.current.chunkBorders);
    chunkManager.setYSliceRange(
      ySliceRangeRef.current ? ySliceRangeRef.current.minY : null,
      ySliceRangeRef.current ? ySliceRangeRef.current.maxY : null
    );
    chunkManagerRef.current = chunkManager;
    scene.add(chunkManager.rootGroup);

    // Transform Controls & Gizmo Proxy (Slice E3.2, three@0.187.0)
    const transformCtrl = new TransformControls(camera, renderer.domElement);
    transformCtrl.setTranslationSnap(null);
    transformCtrl.setRotationSnap(Math.PI / 2);
    scene.add(transformCtrl.getHelper());
    transformCtrlRef.current = transformCtrl;

    const gizmoProxy = new THREE.Object3D();
    gizmoProxy.name = 'viewport-gizmo-proxy';
    scene.add(gizmoProxy);
    gizmoProxyRef.current = gizmoProxy;

    // Alignment Guides LineSegments (Move gizmo snapping & magnetic guides)
    const MAX_GUIDE_VERTICES = 1024;
    const guidePosArray = new Float32Array(MAX_GUIDE_VERTICES * 3);
    const guideColArray = new Float32Array(MAX_GUIDE_VERTICES * 3);
    const alignGuidesGeometry = new THREE.BufferGeometry();
    const guidePosAttr = new THREE.BufferAttribute(guidePosArray, 3);
    guidePosAttr.setUsage(THREE.DynamicDrawUsage);
    const guideColAttr = new THREE.BufferAttribute(guideColArray, 3);
    guideColAttr.setUsage(THREE.DynamicDrawUsage);
    alignGuidesGeometry.setAttribute('position', guidePosAttr);
    alignGuidesGeometry.setAttribute('color', guideColAttr);
    alignGuidesGeometry.setDrawRange(0, 0);

    const alignGuidesMaterial = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    const alignGuidesLine = new THREE.LineSegments(alignGuidesGeometry, alignGuidesMaterial);
    alignGuidesLine.name = 'viewport-align-guides';
    alignGuidesLine.renderOrder = 998;
    alignGuidesLine.visible = false;
    scene.add(alignGuidesLine);
    alignGuidesLineRef.current = alignGuidesLine;

    // Hover Highlight Overlay (Slice neon-green block overlay var(--ok))
    const hoverGroup = new THREE.Group();
    hoverGroup.name = 'viewport-hover-highlight';
    hoverGroup.visible = false;
    hoverGroup.renderOrder = 997;

    const hoverBoxGeo = new THREE.BoxGeometry(1.008, 1.008, 1.008);
    const hoverFillMat = new THREE.MeshBasicMaterial({
      color: 0x39ff14,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    hoverGroup.add(new THREE.Mesh(hoverBoxGeo, hoverFillMat));

    const hoverEdgesGeo = new THREE.EdgesGeometry(hoverBoxGeo);
    const hoverEdgeMat = new THREE.LineBasicMaterial({
      color: 0x39ff14,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    hoverGroup.add(new THREE.LineSegments(hoverEdgesGeo, hoverEdgeMat));

    hoverHighlightRef.current = hoverGroup;
    scene.add(hoverGroup);

    // Selected Voxel Highlight Overlay (Slice neon-green block overlay var(--ok))
    const selectedVoxelGroup = new THREE.Group();
    selectedVoxelGroup.name = 'viewport-selected-voxel-highlight';
    selectedVoxelGroup.visible = false;
    selectedVoxelGroup.renderOrder = 998;

    const selectedBoxGeo = new THREE.BoxGeometry(1.01, 1.01, 1.01);
    const selectedFillMat = new THREE.MeshBasicMaterial({
      color: 0x7dff4a,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    selectedVoxelGroup.add(new THREE.Mesh(selectedBoxGeo, selectedFillMat));

    const selectedEdgesGeo = new THREE.EdgesGeometry(selectedBoxGeo);
    const selectedEdgeMat = new THREE.LineBasicMaterial({
      color: 0xaaff77,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
    });
    selectedVoxelGroup.add(new THREE.LineSegments(selectedEdgesGeo, selectedEdgeMat));

    selectedVoxelHighlightRef.current = selectedVoxelGroup;
    scene.add(selectedVoxelGroup);

    if (selectedVoxelPositionRef.current) {
      const pos = selectedVoxelPositionRef.current;
      selectedVoxelGroup.position.set(pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5);
      selectedVoxelGroup.visible = true;
    }

    // Pos 1 and Pos 2 corner markers
    const pos1Group = createCornerMarkerGroup('viewport-pos1-marker', 0x00e5ff, 0x00e5ff);
    pos1MarkerRef.current = pos1Group;
    scene.add(pos1Group);
    if (regionPos1Ref.current) {
      pos1Group.position.set(
        regionPos1Ref.current[0] + 0.5,
        regionPos1Ref.current[1] + 0.5,
        regionPos1Ref.current[2] + 0.5
      );
      pos1Group.visible = true;
    }

    const pos2Group = createCornerMarkerGroup('viewport-pos2-marker', 0x14f195, 0x39ffaa);
    pos2MarkerRef.current = pos2Group;
    scene.add(pos2Group);
    if (regionPos2Ref.current) {
      pos2Group.position.set(
        regionPos2Ref.current[0] + 0.5,
        regionPos2Ref.current[1] + 0.5,
        regionPos2Ref.current[2] + 0.5
      );
      pos2Group.visible = true;
    }

    transformCtrl.addEventListener('dragging-changed', (event: any) => {
      const isDragging = Boolean(event.value);
      isGizmoDraggingRef.current = isDragging;
      if (isDragging && hoverHighlightRef.current) {
        hoverHighlightRef.current.visible = false;
      }

      if (isDragging) {
        const selIds = selectedPlacementIdsRef.current;
        if (selIds && selIds.size === 1) {
          const pId = Array.from(selIds)[0]!;
          const p = session.peekProject().placements.find((pl) => pl.id === pId);
          if (p && !p.locked) {
            dragStartPlacementIdRef.current = pId;
            dragStartTranslationRef.current = [...p.transform.translation];
            dragStartRotationYRef.current = p.transform.rotationY;
            dragStartGizmoPosRef.current.copy(gizmoProxy.position);
            dragStartGizmoRotRef.current = gizmoProxy.rotation.y;
            dragStartBoundsRef.current = placementWorldBounds(p);
            dragSnappedTranslationRef.current = null;
          }
        }
      } else {
        if (alignGuidesLineRef.current) {
          alignGuidesLineRef.current.visible = false;
          alignGuidesLineRef.current.geometry.setDrawRange(0, 0);
        }
        if (selectionGroupRef.current) {
          selectionGroupRef.current.position.set(0, 0, 0);
        }
        const placementId = dragStartPlacementIdRef.current;
        if (placementId) {
          const draggedBounds = placementBoundsGroupRef.current?.getObjectByName(`placement-bounds-${placementId}`);
          if (draggedBounds) {
            draggedBounds.position.set(0, 0, 0);
          }
          const draggedMarker = originMarkersGroupRef.current?.getObjectByName(`origin-marker-${placementId}`);
          if (draggedMarker) {
            draggedMarker.position.set(0, 0, 0);
          }
          const draggedOrigin = originGroupRef.current?.getObjectByName(placementId);
          if (draggedOrigin && dragStartTranslationRef.current) {
            draggedOrigin.position.set(
              dragStartTranslationRef.current[0] + 0.5,
              dragStartTranslationRef.current[1] + 0.5,
              dragStartTranslationRef.current[2] + 0.5
            );
          }
          const p = session.peekProject().placements.find((pl) => pl.id === placementId);
          if (p && !p.locked) {
            const tool = selectedToolRef.current ?? 'move';
            if (tool === 'rotate') {
              const deltaRotRad = gizmoProxy.rotation.y - dragStartGizmoRotRef.current;
              const deltaRotDeg = Math.round(((deltaRotRad * 180) / Math.PI) / 90) * 90;
              let finalRotY = ((dragStartRotationYRef.current + deltaRotDeg) % 360 + 360) % 360;
              finalRotY = (Math.round(finalRotY / 90) * 90) % 360;

              if (finalRotY !== dragStartRotationYRef.current) {
                session.execute({
                  type: 'placement:transform',
                  placementId,
                  translation: dragStartTranslationRef.current,
                  rotationY: finalRotY as 0 | 90 | 180 | 270,
                });
              } else {
                chunkManager.previewPlacementTransform(
                  placementId,
                  dragStartTranslationRef.current,
                  dragStartRotationYRef.current
                );
              }
            } else {
              const isShift =
                shiftKeyRef.current ||
                keysDownRef.current.has('ShiftLeft') ||
                keysDownRef.current.has('ShiftRight');
              const snap = isShift ? 16 : 1;
              const rawDx = gizmoProxy.position.x - dragStartGizmoPosRef.current.x;
              const rawDy = gizmoProxy.position.y - dragStartGizmoPosRef.current.y;
              const rawDz = gizmoProxy.position.z - dragStartGizmoPosRef.current.z;

              const dx = Math.round(rawDx / snap) * snap;
              const dy = Math.round(rawDy / snap) * snap;
              const dz = Math.round(rawDz / snap) * snap;

              const finalTranslation: [number, number, number] = dragSnappedTranslationRef.current
                ? [...dragSnappedTranslationRef.current]
                : [
                    dragStartTranslationRef.current[0] + dx,
                    dragStartTranslationRef.current[1] + dy,
                    dragStartTranslationRef.current[2] + dz,
                  ];
              dragSnappedTranslationRef.current = null;

              if (
                finalTranslation[0] !== dragStartTranslationRef.current[0] ||
                finalTranslation[1] !== dragStartTranslationRef.current[1] ||
                finalTranslation[2] !== dragStartTranslationRef.current[2]
              ) {
                session.execute({
                  type: 'placement:transform',
                  placementId,
                  translation: finalTranslation,
                  rotationY: dragStartRotationYRef.current as 0 | 90 | 180 | 270,
                });
              } else {
                chunkManager.previewPlacementTransform(
                  placementId,
                  dragStartTranslationRef.current,
                  dragStartRotationYRef.current
                );
                gizmoProxy.position.copy(dragStartGizmoPosRef.current);
              }
            }
          }
          dragStartPlacementIdRef.current = null;
          dragStartBoundsRef.current = null;
        }
      }
    });

    transformCtrl.addEventListener('objectChange', () => {
      if (!isGizmoDraggingRef.current) return;
      const placementId = dragStartPlacementIdRef.current;
      if (!placementId) return;

      const tool = selectedToolRef.current ?? 'move';
      if (tool === 'rotate') {
        const deltaRotRad = gizmoProxy.rotation.y - dragStartGizmoRotRef.current;
        const deltaRotDeg = (deltaRotRad * 180) / Math.PI;
        const previewRot = dragStartRotationYRef.current + deltaRotDeg;
        chunkManager.previewPlacementTransform(
          placementId,
          dragStartTranslationRef.current,
          previewRot
        );
      } else {
        const rawDx = gizmoProxy.position.x - dragStartGizmoPosRef.current.x;
        const rawDy = gizmoProxy.position.y - dragStartGizmoPosRef.current.y;
        const rawDz = gizmoProxy.position.z - dragStartGizmoPosRef.current.z;

        const isShift =
          shiftKeyRef.current ||
          keysDownRef.current.has('ShiftLeft') ||
          keysDownRef.current.has('ShiftRight');
        const baseStep = dragSnapStepRef.current ?? 1;
        const step = isShift ? (baseStep === 16 ? 1 : 16) : baseStep;

        let sx = Math.round((dragStartTranslationRef.current[0] + rawDx) / step) * step;
        let sy = Math.round((dragStartTranslationRef.current[1] + rawDy) / step) * step;
        let sz = Math.round((dragStartTranslationRef.current[2] + rawDz) / step) * step;

        const startBounds = dragStartBoundsRef.current;
        const project = session.peekProject();
        const siblings = project.placements.filter(
          (pl) => pl.id !== placementId && pl.visible !== false
        );

        const alignGuidesLine = alignGuidesLineRef.current;
        let vertexCount = 0;
        const posAttr = alignGuidesLine?.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
        const colAttr = alignGuidesLine?.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
        const posArr = posAttr?.array as Float32Array | undefined;
        const colArr = colAttr?.array as Float32Array | undefined;

        if (startBounds && siblings.length > 0 && step === 1) {
          const startTx = dragStartTranslationRef.current[0];
          const startTy = dragStartTranslationRef.current[1];
          const startTz = dragStartTranslationRef.current[2];

          const curMin: [number, number, number] = [
            startBounds.min[0] + (sx - startTx),
            startBounds.min[1] + (sy - startTy),
            startBounds.min[2] + (sz - startTz),
          ];
          const curMax: [number, number, number] = [
            startBounds.maxExclusive[0] + (sx - startTx),
            startBounds.maxExclusive[1] + (sy - startTy),
            startBounds.maxExclusive[2] + (sz - startTz),
          ];

          interface AlignedRecord {
            axis: number;
            alignVal: number;
            isFlush: boolean;
            siblingBounds: Bounds3i;
          }
          const alignedRecords: AlignedRecord[] = [];

          const curCenterX = (curMin[0] + curMax[0]) / 2;
          const curCenterY = (curMin[1] + curMax[1]) / 2;
          const curCenterZ = (curMin[2] + curMax[2]) / 2;

          for (let axis = 0; axis < 3; axis++) {
            let bestDelta = 0;
            let minAbsDelta = Infinity;
            let closestDistSq = Infinity;

            for (const sib of siblings) {
              const sb = placementWorldBounds(sib);
              const sbCenterX = (sb.min[0] + sb.maxExclusive[0]) / 2;
              const sbCenterY = (sb.min[1] + sb.maxExclusive[1]) / 2;
              const sbCenterZ = (sb.min[2] + sb.maxExclusive[2]) / 2;
              const distSq =
                (sbCenterX - curCenterX) ** 2 +
                (sbCenterY - curCenterY) ** 2 +
                (sbCenterZ - curCenterZ) ** 2;

              const cMin = curMin[axis];
              const cMax = curMax[axis];

              const candidates = [
                { delta: sb.min[axis] - cMin, alignVal: sb.min[axis], isFlush: false },
                { delta: sb.maxExclusive[axis] - cMax, alignVal: sb.maxExclusive[axis], isFlush: false },
                { delta: sb.maxExclusive[axis] - cMin, alignVal: sb.maxExclusive[axis], isFlush: true },
                { delta: sb.min[axis] - cMax, alignVal: sb.min[axis], isFlush: true },
              ];

              for (const c of candidates) {
                const absD = Math.abs(c.delta);
                if (absD <= 2) {
                  if (absD < minAbsDelta || (absD === minAbsDelta && distSq < closestDistSq)) {
                    minAbsDelta = absD;
                    bestDelta = c.delta;
                    closestDistSq = distSq;
                  }
                }
              }
            }

            if (minAbsDelta <= 2) {
              if (axis === 0) sx += bestDelta;
              else if (axis === 1) sy += bestDelta;
              else if (axis === 2) sz += bestDelta;

              curMin[axis] += bestDelta;
              curMax[axis] += bestDelta;

              // Record all matching targets for this axis
              for (const sib of siblings) {
                const sb = placementWorldBounds(sib);
                const curMinBefore = curMin[axis] - bestDelta;
                const curMaxBefore = curMax[axis] - bestDelta;

                const candidates = [
                  { delta: sb.min[axis] - curMinBefore, alignVal: sb.min[axis], isFlush: false },
                  { delta: sb.maxExclusive[axis] - curMaxBefore, alignVal: sb.maxExclusive[axis], isFlush: false },
                  { delta: sb.maxExclusive[axis] - curMinBefore, alignVal: sb.maxExclusive[axis], isFlush: true },
                  { delta: sb.min[axis] - curMaxBefore, alignVal: sb.min[axis], isFlush: true },
                ];

                for (const c of candidates) {
                  if (c.delta === bestDelta) {
                    alignedRecords.push({
                      axis,
                      alignVal: c.alignVal,
                      isFlush: c.isFlush,
                      siblingBounds: sb,
                    });
                  }
                }
              }
            }
          }

          if (alignedRecords.length > 0 && posArr && colArr) {
            const addedLines = new Set<string>();
            const addSegment = (
              p1: [number, number, number],
              p2: [number, number, number],
              color: [number, number, number]
            ) => {
              if (vertexCount + 2 > MAX_GUIDE_VERTICES) return;
              const k1 = `${p1[0]},${p1[1]},${p1[2]}-${p2[0]},${p2[1]},${p2[2]}`;
              const k2 = `${p2[0]},${p2[1]},${p2[2]}-${p1[0]},${p1[1]},${p1[2]}`;
              if (addedLines.has(k1) || addedLines.has(k2)) return;
              addedLines.add(k1);

              const idx = vertexCount * 3;
              posArr[idx] = p1[0];
              posArr[idx + 1] = p1[1];
              posArr[idx + 2] = p1[2];
              posArr[idx + 3] = p2[0];
              posArr[idx + 4] = p2[1];
              posArr[idx + 5] = p2[2];

              colArr[idx] = color[0];
              colArr[idx + 1] = color[1];
              colArr[idx + 2] = color[2];
              colArr[idx + 3] = color[0];
              colArr[idx + 4] = color[1];
              colArr[idx + 5] = color[2];

              vertexCount += 2;
            };

            for (const rec of alignedRecords) {
              const { axis, alignVal, isFlush, siblingBounds } = rec;
              // Cyan for co-planar edge alignment, Magenta for flush / adjacent docking
              const color: [number, number, number] = isFlush
                ? [1.0, 0.1, 0.7]
                : [0.0, 0.95, 1.0];

              const uAxis = axis === 0 ? 1 : 0;
              const vAxis = axis === 2 ? 1 : 2;

              const uMin = Math.min(curMin[uAxis], siblingBounds.min[uAxis]) - 1;
              const uMax = Math.max(curMax[uAxis], siblingBounds.maxExclusive[uAxis]) + 1;
              const vMin = Math.min(curMin[vAxis], siblingBounds.min[vAxis]) - 1;
              const vMax = Math.max(curMax[vAxis], siblingBounds.maxExclusive[vAxis]) + 1;

              const vValues = new Set<number>([
                curMin[vAxis],
                curMax[vAxis],
                siblingBounds.min[vAxis],
                siblingBounds.maxExclusive[vAxis],
              ]);
              for (const v of vValues) {
                const p1 = makeAlignmentPoint(axis, alignVal, uMin, v);
                const p2 = makeAlignmentPoint(axis, alignVal, uMax, v);
                addSegment(p1, p2, color);
              }

              const uValues = new Set<number>([
                curMin[uAxis],
                curMax[uAxis],
                siblingBounds.min[uAxis],
                siblingBounds.maxExclusive[uAxis],
              ]);
              for (const u of uValues) {
                const p1 = makeAlignmentPoint(axis, alignVal, u, vMin);
                const p2 = makeAlignmentPoint(axis, alignVal, u, vMax);
                addSegment(p1, p2, color);
              }
            }
          }
        }

        if (alignGuidesLine && posAttr && colAttr) {
          const geom = alignGuidesLine.geometry;
          if (vertexCount > 0) {
            posAttr.needsUpdate = true;
            colAttr.needsUpdate = true;
            geom.setDrawRange(0, vertexCount);
            geom.computeBoundingSphere();
            alignGuidesLine.visible = true;
          } else {
            geom.setDrawRange(0, 0);
            alignGuidesLine.visible = false;
          }
        }

        dragSnappedTranslationRef.current = [sx, sy, sz];
        chunkManager.previewPlacementTransform(
          placementId,
          [sx, sy, sz],
          dragStartRotationYRef.current
        );

        const dragDelta: [number, number, number] = [
          sx - dragStartTranslationRef.current[0],
          sy - dragStartTranslationRef.current[1],
          sz - dragStartTranslationRef.current[2],
        ];

        const [dx, dy, dz] = dragDelta;
        if (selectionGroupRef.current) {
          selectionGroupRef.current.position.set(dx, dy, dz);
        }
        const draggedBounds = placementBoundsGroupRef.current?.getObjectByName(`placement-bounds-${placementId}`);
        if (draggedBounds) {
          draggedBounds.position.set(dx, dy, dz);
        }
        const draggedMarker = originMarkersGroupRef.current?.getObjectByName(`origin-marker-${placementId}`);
        if (draggedMarker) {
          draggedMarker.position.set(dx, dy, dz);
        }
        const draggedOrigin = originGroupRef.current?.getObjectByName(placementId);
        if (draggedOrigin) {
          draggedOrigin.position.set(sx + 0.5, sy + 0.5, sz + 0.5);
        }

        gizmoProxy.position.set(
          dragStartGizmoPosRef.current.x + dx,
          dragStartGizmoPosRef.current.y + dy,
          dragStartGizmoPosRef.current.z + dz
        );
      }
    });

    // Initial project synchronization
    scheduleChunkSync();
    updateOverlays();

    // Restore camera state if saved for active schematic
    const initSchemId = activeSchematicIdRef.current;
    if (initSchemId) {
      try {
        const raw = localStorage.getItem('ese_camera:' + initSchemId);
        if (raw) {
          const snap = JSON.parse(raw);
          if (isValidCameraSnapshot(snap)) {
            cameraCtrl.restoreSnapshot(snap);
            cameraCtrl.syncToThreeCamera(camera);
            suppressAutoFrameForSchematicRef.current = initSchemId;
            lastSavedCameraJsonRef.current = raw;
          }
        }
      } catch {
        // Fallback
      }
    }

    // Auto-frame initial project if placements exist and framing is not suppressed
    const project = session.peekProject();
    if (
      project.placements.length > 0 &&
      suppressAutoFrameForSchematicRef.current !== initSchemId
    ) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (const p of project.placements) {
        const wb = placementWorldBounds(p);
        minX = Math.min(minX, wb.min[0]);
        minY = Math.min(minY, wb.min[1]);
        minZ = Math.min(minZ, wb.min[2]);
        maxX = Math.max(maxX, wb.maxExclusive[0]);
        maxY = Math.max(maxY, wb.maxExclusive[1]);
        maxZ = Math.max(maxZ, wb.maxExclusive[2]);
      }
      if (Number.isFinite(minX)) {
        cameraCtrl.frameBounds({
          min: [minX, minY, minZ],
          maxExclusive: [maxX, maxY, maxZ],
        });
        cameraCtrl.syncToThreeCamera(camera);
      }
    }

    // Subscribe to session changes
    const unsubscribeSession = session.subscribe((event: SessionChangeEvent) => {
      setSessionRevision(session.peekProject().revision);
      if (event.kind === 'project:replace') {
        if (chunkSyncRafRef.current !== null) {
          cancelAnimationFrame(chunkSyncRafRef.current);
          chunkSyncRafRef.current = null;
        }
        chunkManager.clear();
        setHoveredVoxel(null);
        lastHoveredVoxelRef.current = null;
        if (hoverHighlightRef.current) hoverHighlightRef.current.visible = false;
        transformCtrlRef.current?.detach();
        prevPlacementCountRef.current = 0;
        scheduleChunkSyncRef.current();
        updateOverlays();
      } else if (isTransformOrMetadataEvent(event.kind)) {
        chunkManager.updatePlacementTransforms(session.peekProject());
        updateOverlays();
      } else {
        scheduleChunkSyncRef.current(event.placementIds, event.chunkKeys);
        updateOverlays();
      }
    });

    // WebGL context loss handlers
    const handleContextLost = (event: Event) => {
      event.preventDefault();
      setContextLost(true);
    };

    const handleContextRestored = () => {
      setContextLost(false);
      scheduleChunkSyncRef.current();
      updateOverlays();
    };

    canvas.addEventListener('webglcontextlost', handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', handleContextRestored, false);

    // Render loop
    let lastTime = performance.now();
    const animate = (currentTime: number) => {
      const dt = Math.min((currentTime - lastTime) / 1000, 0.1);
      lastTime = currentTime;

      // Fly navigation keys
      if (cameraCtrl.getMode() === 'fly') {
        const keys = keysDownRef.current;
        let forward = 0;
        let right = 0;
        let up = 0;
        if (keys.has('KeyW') || keys.has('ArrowUp')) forward += 1;
        if (keys.has('KeyS') || keys.has('ArrowDown')) forward -= 1;
        if (keys.has('KeyD') || keys.has('ArrowRight')) right += 1;
        if (keys.has('KeyA') || keys.has('ArrowLeft')) right -= 1;
        if (keys.has('Space')) up += 1;
        if (keys.has('ShiftLeft') || keys.has('ShiftRight')) up -= 1;

        if (forward !== 0 || right !== 0 || up !== 0) {
          cameraCtrl.moveFly(forward, right, up, dt);
        }
      }

      cameraCtrl.stepDamping(dt);
      cameraCtrl.syncToThreeCamera(camera);

      // Snap infinite chunk floor grid position to 16x16 chunk boundaries and update camera position uniform
      if (gridGroupRef.current) {
        const floorGrid = gridGroupRef.current.getObjectByName('infinite-chunk-floor-grid') as THREE.Mesh | undefined;
        if (floorGrid) {
          const target = (cameraCtrl as any).target ?? cameraCtrl.getTarget();
          floorGrid.position.x = Math.floor(target[0] / 16) * 16;
          floorGrid.position.z = Math.floor(target[2] / 16) * 16;
          const mat = floorGrid.material as THREE.ShaderMaterial;
          if (mat.uniforms?.uCameraPos) {
            mat.uniforms.uCameraPos.value.copy(camera.position);
          }
        }
      }

      renderer.render(scene, camera);

      animFrameIdRef.current = requestAnimationFrame(animate);
    };

    animFrameIdRef.current = requestAnimationFrame(animate);

    // Resize observer
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width: newW, height: newH } = entry.contentRect;
        if (newW > 0 && newH > 0) {
          camera.aspect = newW / newH;
          camera.updateProjectionMatrix();
          renderer.setSize(newW, newH);
        }
      }
    });

    resizeObserver.observe(container);

    return () => {
      if (animFrameIdRef.current) {
        cancelAnimationFrame(animFrameIdRef.current);
      }
      if (chunkSyncRafRef.current !== null) {
        cancelAnimationFrame(chunkSyncRafRef.current);
        chunkSyncRafRef.current = null;
      }
      if (hoverTimeoutRef.current !== null) {
        clearTimeout(hoverTimeoutRef.current);
        hoverTimeoutRef.current = null;
      }
      resizeObserver.disconnect();
      unsubscribeSession();

      canvas.removeEventListener('webglcontextlost', handleContextLost);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored);

      if (transformCtrlRef.current) {
        scene.remove(transformCtrlRef.current.getHelper());
        transformCtrlRef.current.dispose();
        transformCtrlRef.current = null;
      }
      if (gizmoProxyRef.current) {
        scene.remove(gizmoProxyRef.current);
        gizmoProxyRef.current = null;
      }
      if (alignGuidesLineRef.current) {
        scene.remove(alignGuidesLineRef.current);
        alignGuidesLineRef.current.geometry.dispose();
        (alignGuidesLineRef.current.material as THREE.Material).dispose();
        alignGuidesLineRef.current = null;
      }
      if (placementBoundsGroupRef.current) {
        disposeGroupResources(placementBoundsGroupRef.current);
        scene.remove(placementBoundsGroupRef.current);
        placementBoundsGroupRef.current = null;
      }
      if (originMarkersGroupRef.current) {
        disposeGroupResources(originMarkersGroupRef.current);
        scene.remove(originMarkersGroupRef.current);
        originMarkersGroupRef.current = null;
      }
      if (selectionGroupRef.current) {
        disposeGroupResources(selectionGroupRef.current);
        scene.remove(selectionGroupRef.current);
        selectionGroupRef.current = null;
      }
      if (gridGroupRef.current) {
        disposeGroupResources(gridGroupRef.current);
        scene.remove(gridGroupRef.current);
        gridGroupRef.current = null;
      }
      if (conflictGroupRef.current) {
        disposeGroupResources(conflictGroupRef.current);
        scene.remove(conflictGroupRef.current);
        conflictGroupRef.current = null;
      }
      if (ghostGroupRef.current) {
        disposeGroupResources(ghostGroupRef.current);
        scene.remove(ghostGroupRef.current);
        ghostGroupRef.current = null;
      }
      if (pasteGhostGroupRef.current) {
        disposeGroupResources(pasteGhostGroupRef.current);
        scene.remove(pasteGhostGroupRef.current);
        pasteGhostGroupRef.current = null;
      }
      if (originGroupRef.current) {
        disposeGroupResources(originGroupRef.current);
        scene.remove(originGroupRef.current);
        originGroupRef.current = null;
      }
      groundGridRef.current = null;

      if (hoverHighlightRef.current) {
        scene.remove(hoverHighlightRef.current);
        hoverHighlightRef.current = null;
      }
      hoverBoxGeo.dispose();
      hoverFillMat.dispose();
      hoverEdgesGeo.dispose();
      hoverEdgeMat.dispose();

      if (selectedVoxelHighlightRef.current) {
        scene.remove(selectedVoxelHighlightRef.current);
        selectedVoxelHighlightRef.current = null;
      }
      selectedBoxGeo.dispose();
      selectedFillMat.dispose();
      selectedEdgesGeo.dispose();
      selectedEdgeMat.dispose();

      if (pos1MarkerRef.current) {
        disposeGroupResources(pos1MarkerRef.current);
        scene.remove(pos1MarkerRef.current);
        pos1MarkerRef.current = null;
      }
      if (pos2MarkerRef.current) {
        disposeGroupResources(pos2MarkerRef.current);
        scene.remove(pos2MarkerRef.current);
        pos2MarkerRef.current = null;
      }
      if (brushPreviewGroupRef.current) {
        disposeGroupResources(brushPreviewGroupRef.current);
        scene.remove(brushPreviewGroupRef.current);
        brushPreviewGroupRef.current = null;
      }
      if (symmetryGroupRef.current) {
        disposeGroupResources(symmetryGroupRef.current);
        scene.remove(symmetryGroupRef.current);
        symmetryGroupRef.current = null;
      }
      if (rulerGroupRef.current) {
        disposeGroupResources(rulerGroupRef.current);
        scene.remove(rulerGroupRef.current);
        rulerGroupRef.current = null;
      }

      chunkManager.dispose();
      renderer.dispose();
    };
  }, [session]);

  // --------------------------------------------------------------------------
  // Synchronize TransformControls attachment to single selected placement
  // --------------------------------------------------------------------------
  useEffect(() => {
    const transformCtrl = transformCtrlRef.current;
    const gizmoProxy = gizmoProxyRef.current;
    if (!transformCtrl || !gizmoProxy) return;

    if (isGizmoDraggingRef.current) return;

    const tool = selectedTool ?? activeTool;
    if (selectedPlacementIds?.size === 1 && tool === 'move') {
      const pId = Array.from(selectedPlacementIds)[0]!;
      const placement = session.peekProject().placements.find((p) => p.id === pId);
      if (placement && !placement.locked) {
        const wb = placementWorldBounds(placement);
        const cx = (wb.min[0] + wb.maxExclusive[0]) / 2;
        const cy = (wb.min[1] + wb.maxExclusive[1]) / 2;
        const cz = (wb.min[2] + wb.maxExclusive[2]) / 2;

        gizmoProxy.position.set(cx, cy, cz);
        gizmoProxy.rotation.set(0, (placement.transform.rotationY * Math.PI) / 180, 0);
        gizmoProxy.scale.set(1, 1, 1);

        transformCtrl.setMode('translate');
        transformCtrl.showY = true;
        transformCtrl.showX = true;
        transformCtrl.showZ = true;
        transformCtrl.attach(gizmoProxy);
        return;
      }
    }

    if (transformCtrl.object) {
      transformCtrl.detach();
      if (alignGuidesLineRef.current) {
        alignGuidesLineRef.current.visible = false;
        alignGuidesLineRef.current.geometry.setDrawRange(0, 0);
      }
    }
  }, [selectedPlacementIds, selectedTool, activeTool, sessionRevision, session]);

  // --------------------------------------------------------------------------
  // Mouse and Keyboard Event Handlers
  // --------------------------------------------------------------------------
  const performRaycast = useCallback(
    (clientX: number, clientY: number): VoxelHit | null => {
      const canvas = canvasRef.current;
      const camera = cameraRef.current;
      if (!canvas || !camera) return null;

      const rect = canvas.getBoundingClientRect();
      const x = ((clientX - rect.left) / rect.width) * 2 - 1;
      const y = -((clientY - rect.top) / rect.height) * 2 + 1;

      mouseNdc.current.set(x, y);
      mouseRaycaster.current.setFromCamera(mouseNdc.current, camera);

      const rayOrigin: [number, number, number] = [
        mouseRaycaster.current.ray.origin.x,
        mouseRaycaster.current.ray.origin.y,
        mouseRaycaster.current.ray.origin.z,
      ];
      const rayDir: [number, number, number] = [
        mouseRaycaster.current.ray.direction.x,
        mouseRaycaster.current.ray.direction.y,
        mouseRaycaster.current.ray.direction.z,
      ];

      const project = session.peekProject();

      let hitAny = false;
      let minHitT = Infinity;
      let maxHitT = -Infinity;

      for (const p of project.placements) {
        if (p.visible === false) continue;
        const wb = placementWorldBounds(p);
        const hit = intersectRayAABB(rayOrigin, rayDir, wb);
        if (hit) {
          hitAny = true;
          if (hit.minT < minHitT) minHitT = hit.minT;
          if (hit.maxT > maxHitT) maxHitT = hit.maxT;
        }
      }

      const activeSlice = ySliceRangeRef.current;
      const fallbackPlaneY = activeSlice ? activeSlice.minY : 0;

      if (!hitAny) {
        if (Math.abs(rayDir[1]) > 1e-5) {
          const t = (fallbackPlaneY - rayOrigin[1]) / rayDir[1];
          if (t > 0 && t <= 512) {
            const gx = Math.floor(rayOrigin[0] + rayDir[0] * t);
            const gz = Math.floor(rayOrigin[2] + rayDir[2] * t);
            return {
              position: [gx, fallbackPlaneY, gz],
              normal: [0, 1, 0],
              adjacentPosition: [gx, fallbackPlaneY, gz],
              distance: t,
              state: { id: 'minecraft:air', props: {} } as any,
              placementId: null,
            };
          }
        }
        return null;
      }

      const baseLookup = createProjectBlockLookup(project);
      const blockLookup = activeSlice
        ? (bx: number, by: number, bz: number) => {
            if (by < activeSlice.minY || by > activeSlice.maxY) return null;
            return baseLookup(bx, by, bz);
          }
        : baseLookup;
      const advanceDist = Math.max(0, minHitT - 1);
      const clippedOrigin: [number, number, number] = [
        rayOrigin[0] + rayDir[0] * advanceDist,
        rayOrigin[1] + rayDir[1] * advanceDist,
        rayOrigin[2] + rayDir[2] * advanceDist,
      ];
      const maxDist = Math.min(2048, maxHitT - advanceDist + 2);

      const voxelHit = raycastVoxels(clippedOrigin, rayDir, maxDist, blockLookup);
      if (voxelHit) {
        voxelHit.distance += advanceDist;
        return voxelHit;
      }

      if (Math.abs(rayDir[1]) > 1e-5) {
        const t = (fallbackPlaneY - rayOrigin[1]) / rayDir[1];
        if (t > 0 && t <= 512) {
          const gx = Math.floor(rayOrigin[0] + rayDir[0] * t);
          const gz = Math.floor(rayOrigin[2] + rayDir[2] * t);
          return {
            position: [gx, fallbackPlaneY, gz],
            normal: [0, 1, 0],
            adjacentPosition: [gx, fallbackPlaneY, gz],
            distance: t,
            state: { id: 'minecraft:air', props: {} } as any,
            placementId: null,
          };
        }
      }
      return null;
    },
    [session]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (contextMenuPos !== null) {
      setContextMenuPos(null);
    }
    if (isGizmoDraggingRef.current || (transformCtrlRef.current && (transformCtrlRef.current as any).axis)) {
      if (hoverHighlightRef.current) {
        hoverHighlightRef.current.visible = false;
      }
      return;
    }
    isDraggingRef.current = true;
    dragButtonRef.current = e.button;
    lastMousePosRef.current = { x: e.clientX, y: e.clientY };
    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);

    const cameraCtrl = cameraCtrlRef.current;
    if (cameraCtrl && cameraCtrl.getMode() === 'orbit') {
      const hit = performRaycast(e.clientX, e.clientY);
      if (hit && (hit.placementId !== null || session.peekProject().placements.length === 0)) {
        const pivot: [number, number, number] = [
          hit.position[0] + 0.5,
          hit.position[1] + 0.5,
          hit.position[2] + 0.5,
        ];
        orbitPivotCandidateRef.current = pivot;
        orbitPivotAppliedRef.current = false;
        if (e.button === 1) {
          cameraCtrl.setCursorPivot(pivot);
          orbitPivotAppliedRef.current = true;
        }
      } else {
        orbitPivotCandidateRef.current = null;
        orbitPivotAppliedRef.current = false;
        if (e.button === 1) {
          cameraCtrl.setCursorPivot(null);
          orbitPivotAppliedRef.current = true;
        }
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cameraCtrl = cameraCtrlRef.current;

    if (isDraggingRef.current && cameraCtrl) {
      if (
        !orbitPivotAppliedRef.current &&
        Math.hypot(e.clientX - pointerDownPosRef.current.x, e.clientY - pointerDownPosRef.current.y) > 2
      ) {
        orbitPivotAppliedRef.current = true;
        if (cameraCtrl.getMode() === 'orbit') {
          if (orbitPivotCandidateRef.current) {
            cameraCtrl.setCursorPivot(orbitPivotCandidateRef.current);
          } else {
            cameraCtrl.setCursorPivot(null);
          }
        }
      }

      const dx = e.clientX - lastMousePosRef.current.x;
      const dy = e.clientY - lastMousePosRef.current.y;
      lastMousePosRef.current = { x: e.clientX, y: e.clientY };

      const isOrbitPan = dragButtonRef.current === 2 || (dragButtonRef.current === 0 && e.shiftKey);

      if (cameraCtrl.getMode() === 'orbit') {
        if (isOrbitPan) {
          const panScale = Math.max(0.05, Math.min(cameraCtrl.getDistance(), 250) * 0.0018);
          cameraCtrl.pan(-dx * panScale, dy * panScale);
        } else {
          cameraCtrl.orbit(-dx * 0.008, dy * 0.008);
        }
      } else {
        // Fly look
        cameraCtrl.lookFly(-dx * 0.006, dy * 0.006);
      }
      scheduleCameraSave();
    } else {
      if (transformCtrlRef.current && (transformCtrlRef.current as any).axis) {
        if (lastHoveredVoxelRef.current !== null) {
          lastHoveredVoxelRef.current = null;
          setHoveredVoxel(null);
          updateHoverHighlight(null);
          onVoxelHoverRef.current?.(null);
        }
        return;
      }

      // Hover raycasting throttled to at most once every 45ms
      const now = performance.now();
      if (hoverTimeoutRef.current !== null) {
        clearTimeout(hoverTimeoutRef.current);
        hoverTimeoutRef.current = null;
      }

      const clientX = e.clientX;
      const clientY = e.clientY;

      if (now - lastHoverRaycastTimeRef.current >= 45) {
        lastHoverRaycastTimeRef.current = now;
        const hit = performRaycast(clientX, clientY);
        if (!isSameVoxelHit(lastHoveredVoxelRef.current, hit)) {
          lastHoveredVoxelRef.current = hit;
          setHoveredVoxel(hit);
          updateHoverHighlight(hit);
          onVoxelHoverRef.current?.(hit);
        }
      } else {
        const remaining = 45 - (now - lastHoverRaycastTimeRef.current);
        hoverTimeoutRef.current = setTimeout(() => {
          hoverTimeoutRef.current = null;
          lastHoverRaycastTimeRef.current = performance.now();
          const hit = performRaycast(clientX, clientY);
          if (!isSameVoxelHit(lastHoveredVoxelRef.current, hit)) {
            lastHoveredVoxelRef.current = hit;
            setHoveredVoxel(hit);
            updateHoverHighlight(hit);
            onVoxelHoverRef.current?.(hit);
          }
        }, remaining);
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    isDraggingRef.current = false;
    scheduleCameraSave();
    try {
      (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // Ignored if pointer was not captured
    }

    if (e.button === 1) {
      const dist = Math.hypot(
        e.clientX - pointerDownPosRef.current.x,
        e.clientY - pointerDownPosRef.current.y
      );
      if (dist <= 5) {
        const hit = performRaycast(e.clientX, e.clientY);
        if (hit && hit.placementId !== null) {
          onPickBlockRef.current?.(formatBlockStateString(hit.state));
        }
      }
      return;
    }

    if (e.button === 2) {
      const dist = Math.hypot(
        e.clientX - pointerDownPosRef.current.x,
        e.clientY - pointerDownPosRef.current.y
      );
      const tool = selectedToolRef.current ?? activeToolRef.current;
      if (
        tool === 'pencil' &&
        !regionPickModeRef.current &&
        !activePasteEntryIdRef.current &&
        dist <= 5
      ) {
        const hit = performRaycast(e.clientX, e.clientY);
        if (hit && hit.placementId !== null) {
          onBreakVoxelRef.current?.(hit.position);
        }
        return;
      }
      const regions = savedRegionsRef.current;
      const activeId = activeRegionIdRef.current;
      const currentBounds = regionBoundsRef.current;
      const hasAnyRegions = Boolean(currentBounds || (regions && regions.length > 0));

      if (dist <= 5 && hasAnyRegions) {
        const canvas = canvasRef.current;
        const camera = cameraRef.current;
        if (canvas && camera) {
          const rect = canvas.getBoundingClientRect();
          const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
          const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
          const raycaster = new THREE.Raycaster();
          raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
          const rayOrigin: [number, number, number] = [
            raycaster.ray.origin.x,
            raycaster.ray.origin.y,
            raycaster.ray.origin.z,
          ];
          const rayDir: [number, number, number] = [
            raycaster.ray.direction.x,
            raycaster.ray.direction.y,
            raycaster.ray.direction.z,
          ];

          const hit = performRaycast(e.clientX, e.clientY);
          const solidHit = hit && hit.placementId !== null ? hit : null;

          let hoveredBounds: Bounds3i | null = null;
          if (
            currentBounds &&
            isRayHoveringRegion(
              rayOrigin,
              rayDir,
              currentBounds,
              solidHit ? solidHit.distance : null,
              solidHit ? solidHit.position : null
            )
          ) {
            hoveredBounds = currentBounds;
          } else if (regions && regions.length > 0) {
            for (const reg of regions) {
              if (reg.id === activeId) continue;
              if (
                isRayHoveringRegion(
                  rayOrigin,
                  rayDir,
                  reg.bounds,
                  solidHit ? solidHit.distance : null,
                  solidHit ? solidHit.position : null
                )
              ) {
                hoveredBounds = reg.bounds;
                onSelectRegionRef.current?.(reg.id);
                break;
              }
            }
          }

          if (hoveredBounds) {
            const containerRect = containerRef.current?.getBoundingClientRect();
            const menuX = containerRect ? e.clientX - containerRect.left : e.clientX;
            const menuY = containerRect ? e.clientY - containerRect.top : e.clientY;
            setContextMenuBounds(hoveredBounds);
            setContextMenuPos({ x: menuX, y: menuY });
          }
        }
      }
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const cameraCtrl = cameraCtrlRef.current;
    if (!cameraCtrl) return;

    if (cameraCtrl.getMode() === 'orbit') {
      const now = performance.now();
      let anchor: [number, number, number] | null = null;
      const cached = lastWheelRaycastRef.current;

      if (
        cached &&
        now - cached.time <= 120 &&
        Math.hypot(e.clientX - cached.x, e.clientY - cached.y) <= 4
      ) {
        anchor = cached.anchor;
        cached.time = now;
      } else {
        const hit = performRaycast(e.clientX, e.clientY);
        if (
          hit &&
          (hit.placementId !== null ||
            (session.peekProject().placements.length === 0 && hit.distance <= 150))
        ) {
          anchor = [hit.position[0] + 0.5, hit.position[1] + 0.5, hit.position[2] + 0.5];
        } else {
          anchor = null;
        }
        lastWheelRaycastRef.current = {
          x: e.clientX,
          y: e.clientY,
          time: now,
          anchor,
        };
      }
      cameraCtrl.queueZoom(-e.deltaY, anchor);
    } else {
      // Adjust fly speed
      const factor = e.deltaY > 0 ? 0.85 : 1.18;
      cameraCtrl.setFlySpeed(cameraCtrl.getFlySpeed() * factor);
    }
    scheduleCameraSave();
  };

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (isGizmoDraggingRef.current || (transformCtrlRef.current && (transformCtrlRef.current as any).axis)) {
      return;
    }
    const dist = Math.hypot(
      e.clientX - pointerDownPosRef.current.x,
      e.clientY - pointerDownPosRef.current.y
    );
    if (dist > 5) return;

    const hit = performRaycast(e.clientX, e.clientY);
    if (activePasteEntryIdRef.current && hit) {
      const pasteTarget: Vec3i = hit.placementId ? hit.adjacentPosition : hit.position;
      onPasteAtTargetRef.current?.(pasteTarget, activePasteEntryIdRef.current);
      return;
    }

    if (!regionPickModeRef.current) {
      const tool = selectedToolRef.current ?? activeToolRef.current;
      if (tool === 'eyedropper' || tool === 'picker') {
        if (hit && hit.placementId !== null) {
          onPickBlockRef.current?.(formatBlockStateString(hit.state));
        }
        return;
      }
      if (tool === 'pencil') {
        if (e.altKey) {
          if (hit && hit.placementId !== null) {
            onBreakVoxelRef.current?.(hit.position);
          }
        } else if (hit) {
          const placePos: Vec3i = hit.placementId ? hit.adjacentPosition : hit.position;
          onPlaceVoxelRef.current?.(placePos, hit.normal);
        }
        return;
      }
      if (tool === 'brush') {
        if (hit) {
          onBrushStrokeRef.current?.(hit.position);
        }
        return;
      }
      if (tool === 'ruler') {
        if (hit) {
          const pt = hit.position;
          if (!rulerPointARef.current || rulerPointBRef.current) {
            setRulerPointA(pt);
            setRulerPointB(null);
          } else {
            setRulerPointB(pt);
          }
        }
        return;
      }
    }

    if (hit) {
      onVoxelClick?.(hit, e);
    } else {
      onClearSelectedVoxel?.();
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (isGizmoDraggingRef.current || (transformCtrlRef.current && (transformCtrlRef.current as any).axis)) {
      return;
    }
    const cameraCtrl = cameraCtrlRef.current;
    if (cameraCtrl && cameraCtrl.getMode() === 'orbit') {
      const hit = performRaycast(e.clientX, e.clientY);
      if (hit) {
        cameraCtrl.setPivotPreservingCamera([
          hit.position[0] + 0.5,
          hit.position[1] + 0.5,
          hit.position[2] + 0.5,
        ]);
      }
    }
  };

  // Keyboard handlers for Fly mode, placement nudging, deletion, and side-by-side duplication
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      keysDownRef.current.add(e.code);
      shiftKeyRef.current = e.shiftKey;

      const target = e.target as HTMLElement | null;
      const tagName = target?.tagName?.toUpperCase();
      if (
        tagName === 'INPUT' ||
        tagName === 'TEXTAREA' ||
        tagName === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }

      const selIds = selectedPlacementIdsRef.current;
      if (!selIds || selIds.size !== 1) return;

      const placementId = Array.from(selIds)[0]!;
      const project = session.peekProject();
      const placement = project.placements.find((p) => p.id === placementId);
      if (!placement) return;

      const step = e.shiftKey ? 16 : 1;
      const [tx, ty, tz] = placement.transform.translation;

      if (e.key === 'ArrowLeft') {
        if (!placement.locked) {
          e.preventDefault();
          session.execute({
            type: 'placement:transform',
            placementId,
            translation: [tx - step, ty, tz],
          });
        }
        return;
      }

      if (e.key === 'ArrowRight') {
        if (!placement.locked) {
          e.preventDefault();
          session.execute({
            type: 'placement:transform',
            placementId,
            translation: [tx + step, ty, tz],
          });
        }
        return;
      }

      if (e.key === 'ArrowUp') {
        if (!placement.locked) {
          e.preventDefault();
          session.execute({
            type: 'placement:transform',
            placementId,
            translation: [tx, ty, tz - step],
          });
        }
        return;
      }

      if (e.key === 'ArrowDown') {
        if (!placement.locked) {
          e.preventDefault();
          session.execute({
            type: 'placement:transform',
            placementId,
            translation: [tx, ty, tz + step],
          });
        }
        return;
      }

      if (e.key === 'PageUp') {
        if (!placement.locked) {
          e.preventDefault();
          session.execute({
            type: 'placement:transform',
            placementId,
            translation: [tx, ty + step, tz],
          });
        }
        return;
      }

      if (e.key === 'PageDown') {
        if (!placement.locked) {
          e.preventDefault();
          session.execute({
            type: 'placement:transform',
            placementId,
            translation: [tx, ty - step, tz],
          });
        }
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!placement.locked) {
          e.preventDefault();
          session.execute({
            type: 'placement:delete',
            placementId,
          });
          onSelectPlacementRef.current?.(null);
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        if (!placement.locked) {
          e.preventDefault();
          const width = placement.volume.bounds.maxExclusive[0] - placement.volume.bounds.min[0];
          const offset: [number, number, number] = [Math.max(1, width) + 1, 0, 0];
          const res = session.execute({
            type: 'placement:duplicate',
            placementId,
            offset,
          });
          if (res.ok) {
            const newPlacementId = res.changed?.placementIds?.[0];
            if (newPlacementId) {
              onSelectPlacementRef.current?.(newPlacementId);
            }
          }
        }
        return;
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      keysDownRef.current.delete(e.code);
      shiftKeyRef.current = e.shiftKey;
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [session]);

  // Preset handler
  const handleApplyPreset = (preset: CameraPreset) => {
    const cameraCtrl = cameraCtrlRef.current;
    if (!cameraCtrl) return;

    const project = session.peekProject();
    let bounds: Bounds3i | undefined;
    if (project.placements.length > 0) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (const p of project.placements) {
        const wb = placementWorldBounds(p);
        minX = Math.min(minX, wb.min[0]);
        minY = Math.min(minY, wb.min[1]);
        minZ = Math.min(minZ, wb.min[2]);
        maxX = Math.max(maxX, wb.maxExclusive[0]);
        maxY = Math.max(maxY, wb.maxExclusive[1]);
        maxZ = Math.max(maxZ, wb.maxExclusive[2]);
      }
      if (Number.isFinite(minX)) {
        bounds = { min: [minX, minY, minZ], maxExclusive: [maxX, maxY, maxZ] };
      }
    }

    cameraCtrl.applyPreset(preset, bounds);
    if (cameraRef.current) {
      cameraCtrl.syncToThreeCamera(cameraRef.current);
    }
    scheduleCameraSave();
  };

  const handleFrameAll = () => {
    const cameraCtrl = cameraCtrlRef.current;
    if (!cameraCtrl) return;
    const project = session.peekProject();
    if (project.placements.length === 0) return;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const p of project.placements) {
      const wb = placementWorldBounds(p);
      minX = Math.min(minX, wb.min[0]);
      minY = Math.min(minY, wb.min[1]);
      minZ = Math.min(minZ, wb.min[2]);
      maxX = Math.max(maxX, wb.maxExclusive[0]);
      maxY = Math.max(maxY, wb.maxExclusive[1]);
      maxZ = Math.max(maxZ, wb.maxExclusive[2]);
    }
    if (Number.isFinite(minX)) {
      cameraCtrl.frameBounds({ min: [minX, minY, minZ], maxExclusive: [maxX, maxY, maxZ] });
      if (cameraRef.current) cameraCtrl.syncToThreeCamera(cameraRef.current);
      scheduleCameraSave();
    }
  };

  const handleToggleMode = () => {
    const nextMode: CameraMode = cameraMode === 'orbit' ? 'fly' : 'orbit';
    setCameraMode(nextMode);
    cameraCtrlRef.current?.setMode(nextMode);
    scheduleCameraSave();
  };

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        userSelect: 'none',
        backgroundColor: 'var(--ink-850)',
      }}
    >
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          if (hoverTimeoutRef.current !== null) {
            clearTimeout(hoverTimeoutRef.current);
            hoverTimeoutRef.current = null;
          }
          if (lastHoveredVoxelRef.current !== null) {
            lastHoveredVoxelRef.current = null;
            setHoveredVoxel(null);
            updateHoverHighlight(null);
            onVoxelHoverRef.current?.(null);
          }
        }}
        onWheel={handleWheel}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
        style={{
          display: 'block',
          width: '100%',
          height: '100%',
          outline: 'none',
          cursor: isDraggingRef.current ? 'grabbing' : 'crosshair',
        }}
      />

      {/* WebGL Context Loss Banner */}
      {contextLost && (
        <div
          style={{
            position: 'absolute',
            top: 20,
            left: '50%',
            transform: 'translateX(-50%)',
            backgroundColor: 'color-mix(in srgb, var(--danger) 87%, transparent)',
            color: 'var(--text)',
            padding: '8px 16px',
            borderRadius: '6px',
            fontSize: '13px',
            fontWeight: 600,
            boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
            zIndex: 100,
          }}
        >
          WebGL context lost. Waiting for GPU recovery...
        </div>
      )}

      {/* Top Floating HUD Toolbar */}
      <div
        style={{
          position: 'absolute',
          top: 12,
          right: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          backgroundColor: 'color-mix(in srgb, var(--ink-800) 87%, transparent)',
          backdropFilter: 'blur(8px)',
          border: '1px solid var(--ink-700)',
          borderRadius: '8px',
          padding: '10px 12px',
          color: 'var(--text)',
          fontSize: '12px',
          boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
          zIndex: 10,
        }}
      >
        {/* Controls row */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <button
            onClick={handleToggleMode}
            style={{
              padding: '4px 8px',
              backgroundColor: cameraMode === 'orbit' ? 'var(--ink-700)' : 'var(--warn)',
              border: '1px solid var(--ink-700)',
              borderRadius: '4px',
              color: 'var(--text)',
              cursor: 'pointer',
              fontWeight: 600,
            }}
          >
            {cameraMode === 'orbit' ? 'Orbit Mode' : 'Fly Mode (WASD)'}
          </button>
          <button
            onClick={() => handleApplyPreset('isometric')}
            style={btnStyle}
            title="Isometric View"
          >
            Iso
          </button>
          <button
            onClick={() => handleApplyPreset('top')}
            style={btnStyle}
            title="Top View"
          >
            Top
          </button>
          <button
            onClick={() => handleApplyPreset('front')}
            style={btnStyle}
            title="Front View"
          >
            Front
          </button>
          <button
            onClick={() => handleApplyPreset('right')}
            style={btnStyle}
            title="Right View"
          >
            Right
          </button>
          <button
            onClick={handleFrameAll}
            style={btnStyle}
            title="Frame Entire Schematic"
          >
            Frame
          </button>
          <button
            onClick={() => setHudCollapsed((c) => !c)}
            style={{
              ...btnStyle,
              marginLeft: '4px',
              fontWeight: 700,
              padding: '4px 8px',
            }}
            title={hudCollapsed ? 'Expand HUD' : 'Collapse HUD'}
          >
            {hudCollapsed ? '▸' : '▾'}
          </button>
        </div>

        {!hudCollapsed && (
          <>
            {/* Overlay toggles */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '11px', color: 'var(--text-dim)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={gridPrefs.chunkBorders}
                  onChange={(e) => setGridPrefs((p) => ({ ...p, chunkBorders: e.target.checked }))}
                />
                Chunk Grid
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={gridPrefs.sectionBorders}
                  onChange={(e) => setGridPrefs((p) => ({ ...p, sectionBorders: e.target.checked }))}
                />
                Section Grid
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={gridPrefs.blockBorders}
                  onChange={(e) => setGridPrefs((p) => ({ ...p, blockBorders: e.target.checked }))}
                />
                Block Grid
              </label>
            </div>

            {/* Scene Stats */}
            <div style={{ display: 'flex', gap: '10px', fontSize: '11px', color: 'var(--text-faint)' }}>
              <span>Meshes: <strong>{stats.meshCount}</strong></span>
              <span>Chunks: <strong>{stats.chunkCount}</strong></span>
              <span>Triangles: <strong>{stats.triangleCount.toLocaleString()}</strong></span>
            </div>
          </>
        )}
      </div>

      {/* Floating Hover Readout (top-left so it never overlaps SelectedPlacementBar at bottom-center) */}
      {hoveredVoxel && (
        <div
          style={{
            position: 'absolute',
            top: 12,
            left: 12,
            backgroundColor: 'color-mix(in srgb, var(--ink-800) 87%, transparent)',
            backdropFilter: 'blur(8px)',
            border: '1px solid var(--ink-700)',
            borderRadius: '6px',
            padding: '6px 12px',
            color: 'var(--text)',
            fontSize: '12px',
            fontFamily: 'monospace',
            boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
            pointerEvents: 'none',
            zIndex: 10,
          }}
        >
          <div>
            <span style={{ color: 'var(--signal)', fontWeight: 600 }}>
              [{hoveredVoxel.position[0]}, {hoveredVoxel.position[1]}, {hoveredVoxel.position[2]}]
            </span>{' '}
            · <span style={{ color: 'var(--warn)' }}>{hoveredVoxel.state.id}</span>
            {Object.keys(hoveredVoxel.state.props || {}).length > 0 && (
              <span style={{ color: 'var(--text-dim)' }}>
                [{Object.entries(hoveredVoxel.state.props).map(([k, v]) => `${k}=${v}`).join(',')}]
              </span>
            )}
            {hoveredVoxel.placementId && (
              <span style={{ color: 'var(--text-faint)' }}> · {hoveredVoxel.placementId}</span>
            )}
          </div>
        </div>
      )}
      {/* Top-Center Viewport Hint Banner for Region Pick Mode */}
      {regionPickMode && (
        <div
          style={{
            position: 'absolute',
            top: '16px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 25,
            pointerEvents: 'auto',
            backgroundColor: 'color-mix(in srgb, var(--ink-850) 93%, transparent)',
            backdropFilter: 'blur(8px)',
            border: `1px solid ${regionPickMode === 'pos1' ? 'var(--signal)' : 'var(--ok)'}`,
            borderRadius: '6px',
            padding: '6px 14px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            boxShadow: `0 4px 20px ${regionPickMode === 'pos1' ? 'color-mix(in srgb, var(--signal) 25%, transparent)' : 'color-mix(in srgb, var(--ok) 25%, transparent)'}`,
            color: 'var(--text)',
            fontSize: '12px',
            fontFamily: 'system-ui, sans-serif',
          }}
        >
          <span
            style={{
              display: 'inline-block',
              width: '8px',
              height: '8px',
              borderRadius: '50%',
              backgroundColor: regionPickMode === 'pos1' ? 'var(--signal)' : 'var(--ok)',
              boxShadow: `0 0 6px ${regionPickMode === 'pos1' ? 'var(--signal)' : 'var(--ok)'}`,
            }}
          />
          <span>
            {regionPickMode === 'pos2'
              ? 'Pos 1 set — click any block to set Pos 2'
              : 'Click any block to set Pos 1'}{' '}
            <span style={{ color: 'var(--text-faint)' }}>(Esc to cancel)</span>
          </span>
          <button
            onClick={() => onCancelRegionPick?.()}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--text-faint)',
              cursor: 'pointer',
              fontSize: '12px',
              padding: '0 2px',
              marginLeft: '4px',
            }}
            title="Cancel pick (Esc)"
          >
            ✕
          </button>
        </div>
      )}

      {/* Top-Center Viewport Hint Banner for Paste Mode */}
      {activePasteEntryId && (
        <div
          style={{
            position: 'absolute',
            top: '16px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 25,
            pointerEvents: 'auto',
            backgroundColor: 'color-mix(in srgb, var(--ink-850) 93%, transparent)',
            backdropFilter: 'blur(8px)',
            border: '1px solid var(--signal)',
            borderRadius: '6px',
            padding: '6px 14px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            boxShadow: '0 4px 20px color-mix(in srgb, var(--signal) 25%, transparent)',
            color: 'var(--text)',
            fontSize: '12px',
            fontFamily: 'system-ui, sans-serif',
          }}
        >
          <span
            style={{
              display: 'inline-block',
              width: '8px',
              height: '8px',
              borderRadius: '50%',
              backgroundColor: 'var(--signal)',
              boxShadow: '0 0 6px var(--signal)',
            }}
          />
          <span>
            Paste mode — click a block to paste{' '}
            <span style={{ color: 'var(--text-faint)' }}>(Esc to cancel)</span>
          </span>
          <button
            onClick={() => onSelectPasteEntry?.(null)}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--text-faint)',
              cursor: 'pointer',
              fontSize: '12px',
              padding: '0 2px',
              marginLeft: '4px',
            }}
            title="Cancel paste (Esc)"
          >
            ✕
          </button>
        </div>
      )}

      {/* Top-Center Compact HUD Pill for Ruler Tool */}
      {(selectedTool ?? activeTool) === 'ruler' && !regionPickMode && !activePasteEntryId && (() => {
        const endPoint = rulerPointB ?? hoveredVoxel?.position ?? null;
        const metrics = rulerPointA && endPoint ? computeRulerMetrics(rulerPointA, endPoint) : null;
        return (
          <div
            style={{
              position: 'absolute',
              top: '16px',
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 24,
              pointerEvents: 'auto',
              backgroundColor: 'color-mix(in srgb, var(--ink-850) 93%, transparent)',
              backdropFilter: 'blur(8px)',
              border: '1px solid #00ffff',
              borderRadius: '999px',
              padding: '6px 14px',
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              boxShadow: '0 4px 18px rgba(0, 255, 255, 0.22)',
              color: 'var(--text)',
              fontSize: '12px',
              fontFamily: 'monospace',
              whiteSpace: 'nowrap',
            }}
          >
            <span
              style={{
                display: 'inline-block',
                width: '8px',
                height: '8px',
                borderRadius: '50%',
                backgroundColor: '#00ffff',
                boxShadow: '0 0 6px #00ffff',
              }}
            />
            {!rulerPointA ? (
              <span>Ruler: Click Point A to measure</span>
            ) : metrics ? (
              <span>
                ΔX: <strong>{metrics.dx}</strong>, ΔY: <strong>{metrics.dy}</strong>, ΔZ:{' '}
                <strong>{metrics.dz}</strong> · Dist:{' '}
                <strong style={{ color: '#67e8f9' }}>{metrics.distance.toFixed(2)}</strong> · Chunks:{' '}
                <strong>
                  {metrics.chunkWidth}×{metrics.chunkDepth}
                </strong>
                {!rulerPointB && (
                  <span style={{ color: 'var(--text-faint)' }}> (click Point B)</span>
                )}
              </span>
            ) : (
              <span>
                Point A: [{rulerPointA.join(', ')}] — hover or click Point B
              </span>
            )}
            {rulerPointA && (
              <button
                type="button"
                onClick={() => {
                  setRulerPointA(null);
                  setRulerPointB(null);
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-faint)',
                  cursor: 'pointer',
                  fontSize: '12px',
                  padding: '0 2px',
                }}
                title="Clear ruler (Esc)"
              >
                ✕
              </button>
            )}
          </div>
        );
      })()}

      {/* Floating Vertical Island for Selected Block Tools */}
      {(selectedVoxelPosition || regionPickMode || regionBounds) && (
        <div
          style={{
            position: 'absolute',
            top: hudCollapsed ? '72px' : '136px',
            right: '12px',
            bottom: '68px',
            width: '44px',
            zIndex: 20,
            pointerEvents: 'auto',
            backgroundColor: 'color-mix(in srgb, var(--ink-800) 94%, transparent)',
            backdropFilter: 'blur(8px)',
            border: '1px solid var(--ink-800)',
            borderRadius: '4px',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.6), 0 2px 4px rgba(0, 0, 0, 0.4)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            padding: '6px 0',
            gap: '8px',
          }}
        >
          {/* Minimal header with close button */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '100%',
              paddingBottom: '4px',
              borderBottom: '1px solid var(--ink-800)',
            }}
          >
            <button
              onClick={() => {
                onClearSelectedVoxel?.();
                if (regionPickMode) {
                  onCancelRegionPick?.();
                }
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text-dim)',
                cursor: 'pointer',
                fontSize: '13px',
                lineHeight: 1,
                padding: '2px 6px',
                borderRadius: '4px',
              }}
              title="Close"
              aria-label="Close"
            >
              ✕
            </button>
          </div>

          {/* 1. Set Origin Button */}
          <button
            onClick={() => onSetOriginFromSelectedVoxel?.()}
            disabled={!selectedVoxelPosition}
            style={{
              width: '32px',
              height: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'var(--ink-800)',
              border: '1px solid var(--ink-800)',
              borderRadius: '4px',
              cursor: selectedVoxelPosition ? 'pointer' : 'not-allowed',
              opacity: selectedVoxelPosition ? 1 : 0.4,
              color: 'var(--signal)',
              padding: 0,
              transition: 'background 0.15s, border-color 0.15s, transform 0.1s',
            }}
            title="Set Schematic Origin (Moves placement origin to selected block)"
            aria-label="Set Schematic Origin"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="8" />
              <line x1="12" y1="2" x2="12" y2="6" />
              <line x1="12" y1="18" x2="12" y2="22" />
              <line x1="2" y1="12" x2="6" y2="12" />
              <line x1="18" y1="12" x2="22" y2="12" />
              <circle cx="12" cy="12" r="2" fill="currentColor" />
            </svg>
          </button>

          {/* 2. Pos 1 Button */}
          <button
            onClick={() => onSetPos1FromSelectedVoxel?.()}
            disabled={!selectedVoxelPosition && regionPickMode !== 'pos1'}
            style={{
              width: '32px',
              height: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: (regionPos1 || regionPickMode === 'pos1') ? 'color-mix(in srgb, var(--signal) 16%, transparent)' : 'var(--ink-800)',
              border: (regionPos1 || regionPickMode === 'pos1') ? '1px solid var(--signal)' : '1px solid var(--ink-700)',
              borderRadius: '4px',
              cursor: (selectedVoxelPosition || regionPickMode === 'pos1') ? 'pointer' : 'not-allowed',
              opacity: (selectedVoxelPosition || regionPos1 || regionPickMode === 'pos1') ? 1 : 0.4,
              color: (regionPos1 || regionPickMode === 'pos1') ? 'var(--signal)' : 'var(--text)',
              boxShadow: (regionPos1 || regionPickMode === 'pos1') ? '0 0 8px color-mix(in srgb, var(--signal) 35%, transparent)' : 'none',
              padding: 0,
              transition: 'all 0.15s ease',
            }}
            title={regionPos1 ? `Pos 1: [${regionPos1.join(', ')}] (Click to reset from selected block)` : 'Set Pos 1 (First corner of region selection)'}
            aria-label="Set Pos 1"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 10V4h6" />
              <circle cx="4" cy="4" r="2" fill="currentColor" />
              <text x="9" y="20" fill="currentColor" stroke="none" fontSize="10" fontWeight="bold" fontFamily="monospace">P1</text>
            </svg>
          </button>

          {/* 3. Pos 2 Button */}
          <button
            onClick={() => onSetPos2FromSelectedVoxel?.()}
            disabled={!selectedVoxelPosition && regionPickMode !== 'pos2'}
            style={{
              width: '32px',
              height: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: (regionPos2 || regionPickMode === 'pos2') ? 'color-mix(in srgb, var(--ok) 16%, transparent)' : 'var(--ink-800)',
              border: (regionPos2 || regionPickMode === 'pos2') ? '1px solid var(--ok)' : '1px solid var(--ink-700)',
              borderRadius: '4px',
              cursor: (selectedVoxelPosition || regionPickMode === 'pos2') ? 'pointer' : 'not-allowed',
              opacity: (selectedVoxelPosition || regionPos2 || regionPickMode === 'pos2') ? 1 : 0.4,
              color: (regionPos2 || regionPickMode === 'pos2') ? 'var(--ok)' : 'var(--text)',
              boxShadow: (regionPos2 || regionPickMode === 'pos2') ? '0 0 8px color-mix(in srgb, var(--ok) 35%, transparent)' : 'none',
              padding: 0,
              transition: 'all 0.15s ease',
            }}
            title={regionPos2 ? `Pos 2: [${regionPos2.join(', ')}] (Click to reset from selected block)` : 'Set Pos 2 (Second corner of region selection)'}
            aria-label="Set Pos 2"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 14v6h-6" />
              <circle cx="20" cy="20" r="2" fill="currentColor" />
              <text x="3" y="14" fill="currentColor" stroke="none" fontSize="10" fontWeight="bold" fontFamily="monospace">P2</text>
            </svg>
          </button>

          {/* + Region Button (keeps current region and starts a new Pos1 pick) */}
          {regionBounds && (
            <button
              onClick={() => onAddNewRegion?.()}
              style={{
                width: '32px',
                height: '32px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'var(--ink-800)',
                border: '1px solid var(--signal)',
                borderRadius: '4px',
                cursor: 'pointer',
                color: 'var(--signal)',
                boxShadow: '0 0 6px color-mix(in srgb, var(--signal) 25%, transparent)',
                padding: 0,
                transition: 'all 0.15s ease',
              }}
              title="Add New Region (+ Region: keep current and start a new region selection)"
              aria-label="Add New Region"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="14" height="14" rx="2" strokeDasharray="2 2" />
                <line x1="12" y1="8" x2="12" y2="16" />
                <line x1="8" y1="12" x2="16" y2="12" />
              </svg>
            </button>
          )}

          {/* Paste at Selected Block Button */}
          {clipboardEntries && clipboardEntries.length > 0 && (
            <button
              onClick={() => {
                if (selectedVoxelPosition) {
                  onPasteAtTarget?.(selectedVoxelPosition);
                }
              }}
              disabled={!selectedVoxelPosition}
              style={{
                width: '32px',
                height: '32px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'var(--ink-800)',
                border: '1px solid var(--signal)',
                borderRadius: '4px',
                cursor: selectedVoxelPosition ? 'pointer' : 'not-allowed',
                opacity: selectedVoxelPosition ? 1 : 0.4,
                color: 'var(--signal)',
                padding: 0,
                transition: 'all 0.15s ease',
              }}
              title="Paste at selected block (Ctrl+V)"
              aria-label="Paste at selected block"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
                <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
              </svg>
            </button>
          )}

          {/* 4. Clear Region Button */}
          <button
            onClick={() => onClearRegionSelection?.()}
            disabled={!regionPos1 && !regionPos2 && !regionBounds && (!savedRegions || savedRegions.length === 0)}
            style={{
              width: '32px',
              height: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'var(--ink-800)',
              border: '1px solid var(--ink-700)',
              borderRadius: '4px',
              cursor: (regionPos1 || regionPos2 || regionBounds || (savedRegions && savedRegions.length > 0)) ? 'pointer' : 'not-allowed',
              opacity: (regionPos1 || regionPos2 || regionBounds || (savedRegions && savedRegions.length > 0)) ? 1 : 0.35,
              color: 'var(--danger)',
              padding: 0,
              transition: 'all 0.15s ease',
            }}
            title="Clear Region Selection"
            aria-label="Clear Region Selection"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" strokeDasharray="3 3" />
              <line x1="8" y1="8" x2="16" y2="16" />
              <line x1="16" y1="8" x2="8" y2="16" />
            </svg>
          </button>

          {/* Empty flex body reserved for future tools */}
          <div style={{ flex: 1 }} />
        </div>
      )}

      {/* Region Right-Click Context Menu */}
      {contextMenuPos && (contextMenuBounds || regionBounds) && (
        <RegionContextMenu
          x={contextMenuPos.x}
          y={contextMenuPos.y}
          containerWidth={containerRef.current?.clientWidth || 800}
          containerHeight={containerRef.current?.clientHeight || 600}
          bounds={(contextMenuBounds || regionBounds)!}
          defaultBlockId={defaultBlockId}
          hasClipboard={hasRegionClipboard}
          regionCount={savedRegions?.length ?? 0}
          onFill={(blockId) => onRegionFill?.(blockId)}
          onReplace={(fromId, toId) => onRegionReplace?.(fromId, toId)}
          onWalls={(blockId) => onRegionWalls?.(blockId)}
          onHollow={() => onRegionHollow?.()}
          onStack={onRegionStack}
          onMoveRegion={onRegionMove}
          onExpandRegion={onRegionExpand}
          onChunkSnapRegion={onRegionChunkSnap}
          onCopy={() => onRegionCopy?.()}
          onCut={() => onRegionCut?.()}
          onPaste={() => onRegionPaste?.()}
          onDelete={() => onRegionDelete?.()}
          onDeselect={() => {
            if (onDeselectActiveRegion) {
              onDeselectActiveRegion();
            } else {
              onClearRegionSelection?.();
            }
            setContextMenuPos(null);
            setContextMenuBounds(null);
          }}
          onDeselectAll={
            savedRegions && savedRegions.length > 1
              ? () => {
                  onClearRegionSelection?.();
                  setContextMenuPos(null);
                  setContextMenuBounds(null);
                }
              : undefined
          }
          onClose={() => {
            setContextMenuPos(null);
            setContextMenuBounds(null);
          }}
        />
      )}

      {/* Windows-style Win+V Clipboard Drawer */}
      <ClipboardDrawer
        entries={clipboardEntries ?? []}
        activePasteEntryId={activePasteEntryId}
        isOpen={isClipboardOpen}
        onToggleOpen={() => setIsClipboardOpen((prev) => !prev)}
        onSelectPasteEntry={(entryId) => {
          onSelectPasteEntry?.(activePasteEntryId === entryId ? null : entryId);
        }}
        onDeleteEntry={(entryId) => onDeleteClipboardEntry?.(entryId)}
        onRotateEntry={onRotateClipboardEntry}
        onFlipEntry={onFlipClipboardEntry}
        onClearAll={() => onClearClipboard?.()}
      />

      {/* Multiple Saved Regions Chip Bar */}
      {savedRegions && savedRegions.length > 0 && (
        <div
          style={{
            position: 'absolute',
            bottom: '16px',
            left: '60px',
            height: '36px',
            zIndex: 21,
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            backgroundColor: 'color-mix(in srgb, var(--ink-800) 95%, transparent)',
            backdropFilter: 'blur(8px)',
            WebkitBackdropFilter: 'blur(8px)',
            border: '1px solid var(--ink-800)',
            borderRadius: '6px',
            padding: '0 8px',
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.4)',
            userSelect: 'none',
            fontFamily: 'system-ui, -apple-system, sans-serif',
            fontSize: '12px',
          }}
        >
          <span style={{ color: 'var(--text-dim)', fontWeight: 600, fontSize: '11px', marginRight: '2px' }}>
            Regions:
          </span>
          {savedRegions.map((reg) => {
            const isActive = reg.id === activeRegionId;
            return (
              <div
                key={reg.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  backgroundColor: isActive ? 'color-mix(in srgb, var(--ok) 13%, transparent)' : 'var(--ink-800)',
                  border: isActive ? '1px solid var(--ok)' : '1px solid var(--ink-800)',
                  borderRadius: '4px',
                  padding: '2px 6px',
                  color: isActive ? 'var(--ok)' : 'var(--text)',
                  fontSize: '11px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  transition: 'all 0.12s ease',
                }}
                onClick={() => onSelectRegion?.(reg.id)}
                title={`${reg.name}: [${reg.pos1.join(',')}] to [${reg.pos2.join(',')}] (Click to activate)`}
              >
                <span>{reg.name}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveRegion?.(reg.id);
                  }}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: isActive ? 'color-mix(in srgb, var(--ok) 60%, transparent)' : 'var(--text-faint)',
                    cursor: 'pointer',
                    padding: '0 2px',
                    fontSize: '12px',
                    lineHeight: 1,
                    borderRadius: '2px',
                  }}
                  title={`Remove ${reg.name}`}
                  onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--danger)')}
                  onMouseLeave={(e) => (e.currentTarget.style.color = isActive ? 'color-mix(in srgb, var(--ok) 60%, transparent)' : 'var(--text-faint)')}
                >
                  ×
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => onAddNewRegion?.()}
            style={{
              background: 'var(--ink-800)',
              border: '1px solid var(--signal)',
              color: 'var(--signal)',
              borderRadius: '4px',
              width: '20px',
              height: '20px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              fontSize: '14px',
              fontWeight: 700,
              padding: 0,
              lineHeight: 1,
              transition: 'all 0.12s ease',
            }}
            title="Add new region (+)"
            onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'color-mix(in srgb, var(--signal) 13%, transparent)')}
            onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'var(--ink-800)')}
          >
            +
          </button>
        </div>
      )}
    </div>
  );
};

const btnStyle: React.CSSProperties = {
  padding: '4px 8px',
  backgroundColor: 'var(--ink-800)',
  border: '1px solid var(--ink-700)',
  borderRadius: '4px',
  color: 'var(--text)',
  cursor: 'pointer',
  fontSize: '11px',
};
