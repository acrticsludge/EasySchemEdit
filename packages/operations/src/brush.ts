// packages/operations/src/brush.ts
// 3D Brush & Symmetry stroke engine (sphere, cylinder, cube, flatten, smooth).
// Pure TypeScript, imports only from @easyschemedit/domain and sibling operations modules.

import type {
  BlockStateId,
  Bounds3i,
  Vec3i,
} from '../../domain/types.ts';
import type { ChunkedVoxelVolume } from '../../domain/volume.ts';
import type { Placement, Project } from '../../domain/placement.ts';
import {
  CANONICAL_AIR,
  isAirLike,
  VANILLA_AIR_LIKE,
} from '../../domain/block-state.ts';
import { REGISTRY } from '../../domain/block-state-transforms.ts';
import {
  chunkKey,
  localBlockToWorld,
  worldBlockToLocal,
  worldPointToLocal,
  worldToChunkCoord,
} from '../../domain/coordinates.ts';
import { resolveBlockAt } from '../../domain/effective-block.ts';
import { setBlock } from '../../domain/volume-api.ts';
import { EditorSession } from './session.ts';
import {
  parseVoxelBlockState,
  parseWeightedPattern,
  sampleWeightedPattern,
  type WeightedBlockPattern,
} from './pattern.ts';

export type BrushShape = 'sphere' | 'cylinder' | 'cube' | 'flatten' | 'smooth';

export interface BrushSymmetrySpec {
  axis: 'x' | 'z' | 'xz';
  pivot: Vec3i;
}

export interface BrushStrokeSpec {
  center: Vec3i;
  radius: number;
  shape: BrushShape;
  block?: string;
  pattern?: string;
  replaceAirOnly?: boolean;
  maskBlock?: string;
  symmetry?: BrushSymmetrySpec;
  seed?: number;
}

export interface BrushStrokeResult {
  ok: boolean;
  changedCells: number;
  revision: number;
  affectedPositions: Vec3i[];
}

// ============================================================================
// Helpers
// ============================================================================

function propsEqual(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

function matchesMask(
  state: BlockStateId,
  mask: BlockStateId,
  hasMaskProps: boolean,
): boolean {
  if (state.id !== mask.id) return false;
  if (!hasMaskProps) return true;
  for (const [k, v] of Object.entries(mask.props)) {
    if (state.props[k] !== v) return false;
  }
  return true;
}

function worldToLocalInVolume(
  placement: Placement,
  worldBlock: Vec3i,
): Vec3i | null {
  const local = worldPointToLocal(
    placement,
    [worldBlock[0] + 0.5, worldBlock[1] + 0.5, worldBlock[2] + 0.5],
  );
  const lx = Math.floor(local[0]);
  const ly = Math.floor(local[1]);
  const lz = Math.floor(local[2]);

  const b = placement.volume.bounds;
  if (
    lx < b.min[0] || lx >= b.maxExclusive[0] ||
    ly < b.min[1] || ly >= b.maxExclusive[1] ||
    lz < b.min[2] || lz >= b.maxExclusive[2]
  ) {
    return null;
  }

  try {
    const roundTrip = localBlockToWorld(placement, [lx, ly, lz]);
    if (
      roundTrip[0] === worldBlock[0] &&
      roundTrip[1] === worldBlock[1] &&
      roundTrip[2] === worldBlock[2]
    ) {
      return [lx, ly, lz];
    }
  } catch {
    return null;
  }
  return null;
}

interface SymmetryTarget {
  center: Vec3i;
  mirrorX: boolean;
  mirrorZ: boolean;
}

function expandSymmetryCenters(
  center: Vec3i,
  symmetry?: BrushSymmetrySpec,
): SymmetryTarget[] {
  const targets: SymmetryTarget[] = [{ center, mirrorX: false, mirrorZ: false }];
  if (!symmetry) return targets;

  const [cx, cy, cz] = center;
  const [px, , pz] = symmetry.pivot;
  const seen = new Set<string>([`${cx},${cy},${cz}`]);

  const pushIfNew = (pos: Vec3i, mirrorX: boolean, mirrorZ: boolean) => {
    const key = `${pos[0]},${pos[1]},${pos[2]}`;
    if (!seen.has(key)) {
      seen.add(key);
      targets.push({ center: pos, mirrorX, mirrorZ });
    }
  };

  if (symmetry.axis === 'x' || symmetry.axis === 'xz') {
    pushIfNew([2 * px - cx, cy, cz], true, false);
  }
  if (symmetry.axis === 'z' || symmetry.axis === 'xz') {
    pushIfNew([cx, cy, 2 * pz - cz], false, true);
  }
  if (symmetry.axis === 'xz') {
    pushIfNew([2 * px - cx, cy, 2 * pz - cz], true, true);
  }

  return targets;
}

function applySymmetryStateMirror(
  state: BlockStateId,
  mirrorX: boolean,
  mirrorZ: boolean,
): BlockStateId {
  let out = state;
  if (mirrorX) out = REGISTRY.transformMirror(out, 'x').result;
  if (mirrorZ) out = REGISTRY.transformMirror(out, 'z').result;
  return out;
}

function sampleBrushState(
  pos: Vec3i,
  fixedState: BlockStateId,
  parsedPattern: WeightedBlockPattern | null,
  seed: number | undefined,
  mirrorX: boolean,
  mirrorZ: boolean,
): BlockStateId {
  const base = parsedPattern
    ? sampleWeightedPattern(parsedPattern, seed, pos)
    : fixedState;
  return applySymmetryStateMirror(base, mirrorX, mirrorZ);
}

// ============================================================================
// Brush shape voxel generators
// ============================================================================

function collectGeometricVoxels(
  shape: 'sphere' | 'cylinder' | 'cube',
  target: SymmetryTarget,
  radius: number,
  fixedState: BlockStateId,
  parsedPattern: WeightedBlockPattern | null,
  seed: number | undefined,
  out: Map<string, { pos: Vec3i; state: BlockStateId }>,
): void {
  const [cx, cy, cz] = target.center;
  const rInt = shape === 'cube' ? Math.floor(radius) : Math.ceil(radius);
  const rSq = radius * radius;

  for (let dy = -rInt; dy <= rInt; dy++) {
    for (let dz = -rInt; dz <= rInt; dz++) {
      for (let dx = -rInt; dx <= rInt; dx++) {
        if (shape === 'sphere' && dx * dx + dy * dy + dz * dz > rSq) continue;
        if (shape === 'cylinder' && dx * dx + dz * dz > rSq) continue;

        const pos: Vec3i = [cx + dx, cy + dy, cz + dz];
        const state = sampleBrushState(
          pos,
          fixedState,
          parsedPattern,
          seed,
          target.mirrorX,
          target.mirrorZ,
        );
        out.set(`${pos[0]},${pos[1]},${pos[2]}`, { pos, state });
      }
    }
  }
}

function collectFlattenVoxels(
  project: Project,
  target: SymmetryTarget,
  radius: number,
  hasExplicitFill: boolean,
  fixedState: BlockStateId,
  parsedPattern: WeightedBlockPattern | null,
  seed: number | undefined,
  out: Map<string, { pos: Vec3i; state: BlockStateId }>,
): void {
  const [cx, cy, cz] = target.center;
  const rInt = Math.ceil(radius);
  const rSq = radius * radius;

  for (let dz = -rInt; dz <= rInt; dz++) {
    for (let dx = -rInt; dx <= rInt; dx++) {
      if (dx * dx + dz * dz > rSq) continue;
      const wx = cx + dx;
      const wz = cz + dz;

      // Clear blocks strictly above target Y within brush height
      for (let y = cy + 1; y <= cy + rInt; y++) {
        const pos: Vec3i = [wx, y, wz];
        const cur = resolveBlockAt(project, pos, project.overlapPolicy);
        if (!isAirLike(cur.state.id, VANILLA_AIR_LIKE)) {
          out.set(`${wx},${y},${wz}`, { pos, state: CANONICAL_AIR });
        }
      }

      // Determine fill material if no explicit block/pattern was supplied
      let inferredColumnState = fixedState;
      if (!hasExplicitFill) {
        for (let y = cy + rInt; y >= cy - rInt; y--) {
          const cur = resolveBlockAt(project, [wx, y, wz], project.overlapPolicy);
          if (!isAirLike(cur.state.id, VANILLA_AIR_LIKE)) {
            inferredColumnState = cur.state;
            break;
          }
        }
      }

      // Fill air at and below target Y within brush depth
      for (let y = cy - rInt; y <= cy; y++) {
        const pos: Vec3i = [wx, y, wz];
        const cur = resolveBlockAt(project, pos, project.overlapPolicy);
        if (isAirLike(cur.state.id, VANILLA_AIR_LIKE)) {
          const state = hasExplicitFill
            ? sampleBrushState(pos, fixedState, parsedPattern, seed, target.mirrorX, target.mirrorZ)
            : inferredColumnState;
          out.set(`${wx},${y},${wz}`, { pos, state });
        }
      }
    }
  }
}

function collectSmoothVoxels(
  project: Project,
  target: SymmetryTarget,
  radius: number,
  hasExplicitFill: boolean,
  fixedState: BlockStateId,
  parsedPattern: WeightedBlockPattern | null,
  seed: number | undefined,
  out: Map<string, { pos: Vec3i; state: BlockStateId }>,
): void {
  const [cx, cy, cz] = target.center;
  const rInt = Math.ceil(radius);
  const rSq = radius * radius;
  const searchMinY = cy - rInt - 2;
  const searchMaxY = cy + rInt + 2;

  const heightCache = new Map<string, { y: number; state: BlockStateId } | null>();
  const getColumnSurface = (wx: number, wz: number): { y: number; state: BlockStateId } | null => {
    const key = `${wx},${wz}`;
    if (heightCache.has(key)) return heightCache.get(key)!;
    for (let y = searchMaxY; y >= searchMinY; y--) {
      const cur = resolveBlockAt(project, [wx, y, wz], project.overlapPolicy);
      if (!isAirLike(cur.state.id, VANILLA_AIR_LIKE)) {
        const entry = { y, state: cur.state };
        heightCache.set(key, entry);
        return entry;
      }
    }
    heightCache.set(key, null);
    return null;
  };

  for (let dz = -rInt; dz <= rInt; dz++) {
    for (let dx = -rInt; dx <= rInt; dx++) {
      if (dx * dx + dz * dz > rSq) continue;
      const wx = cx + dx;
      const wz = cz + dz;
      const curSurface = getColumnSurface(wx, wz);
      if (!curSurface) continue;

      let sumY = 0;
      let count = 0;
      for (let nz = -1; nz <= 1; nz++) {
        for (let nx = -1; nx <= 1; nx++) {
          const neighbor = getColumnSurface(wx + nx, wz + nz);
          if (neighbor) {
            sumY += neighbor.y;
            count++;
          }
        }
      }
      if (count === 0) continue;

      const avgY = Math.round(sumY / count);
      if (avgY < curSurface.y) {
        for (let y = avgY + 1; y <= curSurface.y; y++) {
          const pos: Vec3i = [wx, y, wz];
          out.set(`${wx},${y},${wz}`, { pos, state: CANONICAL_AIR });
        }
      } else if (avgY > curSurface.y) {
        for (let y = curSurface.y + 1; y <= avgY; y++) {
          const pos: Vec3i = [wx, y, wz];
          const state = hasExplicitFill
            ? sampleBrushState(pos, fixedState, parsedPattern, seed, target.mirrorX, target.mirrorZ)
            : curSurface.state;
          out.set(`${wx},${y},${wz}`, { pos, state });
        }
      }
    }
  }
}

// ============================================================================
// Atomic commit helper
// ============================================================================

function clonePlacementForEdit(placement: Placement): Placement {
  return {
    ...placement,
    transform: {
      translation: [...placement.transform.translation] as Vec3i,
      rotationY: placement.transform.rotationY,
      mirror: placement.transform.mirror,
    },
    origin: [...placement.origin],
    eraseTombstones: new Set(placement.eraseTombstones),
    volume: {
      bounds: {
        min: [...placement.volume.bounds.min] as Vec3i,
        maxExclusive: [...placement.volume.bounds.maxExclusive] as Vec3i,
      },
      chunkSize: placement.volume.chunkSize,
      chunks: new Map(placement.volume.chunks),
      nonAirCount: placement.volume.nonAirCount,
      paletteCardinality: placement.volume.paletteCardinality,
    },
  };
}

function ensureChunkCloned(
  volume: ChunkedVoxelVolume,
  clonedChunkKeys: Set<string>,
  localBlock: Vec3i,
): void {
  const [cx, cy, cz] = worldToChunkCoord(localBlock);
  const key = chunkKey(cx, cy, cz);
  if (clonedChunkKeys.has(key)) return;
  const existing = volume.chunks.get(key);
  if (existing) {
    volume.chunks.set(key, {
      key: existing.key,
      palette: existing.palette.map((s) => ({ id: s.id, props: { ...s.props } })),
      indices: existing.indices.slice(),
      revision: existing.revision,
    });
  }
  clonedChunkKeys.add(key);
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Applies a 3D brush stroke (with optional weighted pattern, air/mask filters,
 * and X/Z/XZ mirror symmetry) to an EditorSession as a single atomic, undoable transaction.
 */
export function applyBrushStroke(
  session: EditorSession,
  spec: BrushStrokeSpec,
): BrushStrokeResult {
  if (!Number.isFinite(spec.radius) || spec.radius < 0) {
    return {
      ok: false,
      changedCells: 0,
      revision: session.revision,
      affectedPositions: [],
    };
  }

  const parsedPattern = spec.pattern ? parseWeightedPattern(spec.pattern) : null;
  const fixedState = parseVoxelBlockState(spec.block ?? 'minecraft:stone');
  const hasExplicitFill = Boolean(spec.pattern || spec.block);
  const maskState = spec.maskBlock ? parseVoxelBlockState(spec.maskBlock) : null;
  const hasMaskProps = maskState ? Object.keys(maskState.props).length > 0 : false;

  const baseProject = session.peekProject();
  const targets = expandSymmetryCenters(spec.center, spec.symmetry);
  const candidateMap = new Map<string, { pos: Vec3i; state: BlockStateId }>();

  for (const target of targets) {
    switch (spec.shape) {
      case 'sphere':
      case 'cylinder':
      case 'cube':
        collectGeometricVoxels(
          spec.shape,
          target,
          spec.radius,
          fixedState,
          parsedPattern,
          spec.seed,
          candidateMap,
        );
        break;
      case 'flatten':
        collectFlattenVoxels(
          baseProject,
          target,
          spec.radius,
          hasExplicitFill,
          fixedState,
          parsedPattern,
          spec.seed,
          candidateMap,
        );
        break;
      case 'smooth':
        collectSmoothVoxels(
          baseProject,
          target,
          spec.radius,
          hasExplicitFill,
          fixedState,
          parsedPattern,
          spec.seed,
          candidateMap,
        );
        break;
    }
  }

  // Filter candidates against replaceAirOnly, maskBlock, locks, and no-op writes
  const filteredWrites: Array<{ pos: Vec3i; state: BlockStateId; targetPlacementIndex: number | null; localBlock: Vec3i | null }> = [];
  const placements = baseProject.placements;
  const orderIndices: number[] = [];
  if (baseProject.overlapPolicy === 'bottom-wins') {
    for (let i = 0; i < placements.length; i++) orderIndices.push(i);
  } else {
    for (let i = placements.length - 1; i >= 0; i--) orderIndices.push(i);
  }

  // Primary expandable placement (unlocked, visible, unrotated/unmirrored)
  let expandableIndex: number | null = null;
  for (const idx of orderIndices) {
    const p = placements[idx]!;
    if (!p.locked && p.visible && p.transform.rotationY === 0 && p.transform.mirror === 'none') {
      expandableIndex = idx;
      break;
    }
  }

  for (const { pos, state } of candidateMap.values()) {
    const current = resolveBlockAt(baseProject, pos, baseProject.overlapPolicy);

    if (spec.replaceAirOnly && !isAirLike(current.state.id, VANILLA_AIR_LIKE)) {
      continue;
    }
    if (maskState && !matchesMask(current.state, maskState, hasMaskProps)) {
      continue;
    }
    if (
      current.state.id === state.id &&
      propsEqual(current.state.props, state.props)
    ) {
      continue;
    }

    // Check if an existing visible placement contains this world cell
    let targetIdx: number | null = null;
    let localBlock: Vec3i | null = null;
    let blockedByLock = false;

    for (const idx of orderIndices) {
      const p = placements[idx]!;
      if (!p.visible) continue;
      const lb = worldToLocalInVolume(p, pos);
      if (lb) {
        if (p.locked) {
          blockedByLock = true;
          break;
        }
        targetIdx = idx;
        localBlock = lb;
        break;
      }
    }

    if (blockedByLock) {
      continue;
    }

    if (targetIdx === null && expandableIndex !== null) {
      const exp = placements[expandableIndex]!;
      try {
        const [lx, ly, lz] = worldBlockToLocal(exp, pos);
        if (lx >= 0 && ly >= 0 && lz >= 0) {
          targetIdx = expandableIndex;
          localBlock = [lx, ly, lz];
        }
      } catch {
        // Leave targetIdx null -> goes into a new brush placement
      }
    }

    // Do not create a new placement solely to write air into empty space
    if (targetIdx === null && isAirLike(state.id, VANILLA_AIR_LIKE)) {
      continue;
    }

    filteredWrites.push({ pos, state, targetPlacementIndex: targetIdx, localBlock });
  }

  if (filteredWrites.length === 0) {
    return {
      ok: true,
      changedCells: 0,
      revision: session.revision,
      affectedPositions: [],
    };
  }

  // Build nextProject with selective cloning of only modified placements & chunks
  const nextPlacements = [...placements];
  const editedPlacementMap = new Map<number, { placement: Placement; clonedChunks: Set<string> }>();
  const outOfBoundsWrites: Array<{ pos: Vec3i; state: BlockStateId }> = [];
  const affectedPositions: Vec3i[] = [];

  for (const write of filteredWrites) {
    affectedPositions.push(write.pos);
    if (write.targetPlacementIndex === null || write.localBlock === null) {
      outOfBoundsWrites.push({ pos: write.pos, state: write.state });
      continue;
    }

    let entry = editedPlacementMap.get(write.targetPlacementIndex);
    if (!entry) {
      const cloned = clonePlacementForEdit(placements[write.targetPlacementIndex]!);
      entry = { placement: cloned, clonedChunks: new Set<string>() };
      editedPlacementMap.set(write.targetPlacementIndex, entry);
      nextPlacements[write.targetPlacementIndex] = cloned;
    }

    const vol = entry.placement.volume;
    const [lx, ly, lz] = write.localBlock;
    if (
      lx >= vol.bounds.maxExclusive[0] ||
      ly >= vol.bounds.maxExclusive[1] ||
      lz >= vol.bounds.maxExclusive[2]
    ) {
      vol.bounds = {
        min: [...vol.bounds.min] as Vec3i,
        maxExclusive: [
          Math.max(vol.bounds.maxExclusive[0], Math.ceil((lx + 1) / 16) * 16),
          Math.max(vol.bounds.maxExclusive[1], Math.ceil((ly + 1) / 16) * 16),
          Math.max(vol.bounds.maxExclusive[2], Math.ceil((lz + 1) / 16) * 16),
        ],
      };
    }

    ensureChunkCloned(vol, entry.clonedChunks, write.localBlock);
    setBlock(vol, write.localBlock, write.state);
  }

  if (outOfBoundsWrites.length > 0) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const w of outOfBoundsWrites) {
      if (w.pos[0] < minX) minX = w.pos[0];
      if (w.pos[1] < minY) minY = w.pos[1];
      if (w.pos[2] < minZ) minZ = w.pos[2];
      if (w.pos[0] > maxX) maxX = w.pos[0];
      if (w.pos[1] > maxY) maxY = w.pos[1];
      if (w.pos[2] > maxZ) maxZ = w.pos[2];
    }

    const spanX = maxX - minX + 1;
    const spanY = maxY - minY + 1;
    const spanZ = maxZ - minZ + 1;
    const volume: ChunkedVoxelVolume = {
      bounds: {
        min: [0, 0, 0],
        maxExclusive: [
          Math.max(16, Math.ceil(spanX / 16) * 16),
          Math.max(16, Math.ceil(spanY / 16) * 16),
          Math.max(16, Math.ceil(spanZ / 16) * 16),
        ],
      },
      chunkSize: 16,
      chunks: new Map(),
      nonAirCount: 0,
      paletteCardinality: 1,
    };

    for (const w of outOfBoundsWrites) {
      setBlock(volume, [w.pos[0] - minX, w.pos[1] - minY, w.pos[2] - minZ], w.state);
    }

    const newPlacement: Placement = {
      id: `brush-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: 'Brush Stroke',
      volume,
      transform: {
        translation: [minX, minY, minZ],
        rotationY: 0,
        mirror: 'none',
      },
      origin: [0, 0, 0],
      ancillary: {
        blockEntities: new Map(),
        entities: [],
        pendingBlockTicks: [],
        pendingFluidTicks: [],
        unknownTags: new Map(),
      },
      visible: true,
      locked: false,
      createdAt: new Date().toISOString(),
      source: {
        format: 'generated',
        diagnostics: [],
      },
      eraseTombstones: new Set(),
    };
    nextPlacements.push(newPlacement);
  }

  const nextProject: Project = {
    ...baseProject,
    placements: nextPlacements,
  };

  session.applyRemoteProjectUpdate(nextProject, 'Brush stroke');

  return {
    ok: true,
    changedCells: affectedPositions.length,
    revision: session.revision,
    affectedPositions,
  };
}
