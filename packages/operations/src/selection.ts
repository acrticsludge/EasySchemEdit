// packages/operations/src/selection.ts
// Selection types: placement + cuboid, half-open bounds, anchor (SUBSPEC-D §3.1, §3.2).
// Pure TypeScript, imports only from @easyschemedit/domain via relative paths.

import type { Bounds3i, Vec3i } from '../../domain/types.ts';
import type { Placement } from '../../domain/placement.ts';

export type SelectionType = 'placement' | 'cuboid';

// Half-open bounds: min inclusive, max exclusive.
// Volume = (maxX - minX) × (maxY - minY) × (maxZ - minZ).
export interface CuboidBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface SelectionAnchor {
  x: number;
  y: number;
  z: number;
}

export interface PlacementSelection {
  kind: 'placement';
  placementIds: string[];
}

export interface CuboidSelection {
  kind: 'cuboid';
  bounds: CuboidBounds;
}

export type Selection = PlacementSelection | CuboidSelection;

export interface SelectionState {
  type: SelectionType;
  selection: Selection;
  anchor: SelectionAnchor;
  modifiedAt: number;
}

// ============================================================================
// Selection construction
// ============================================================================

export function createPlacementSelection(
  placementIds: string[],
  anchor: SelectionAnchor
): PlacementSelection {
  return {
    kind: 'placement',
    placementIds: [...placementIds],
  };
}

export function createCuboidSelection(
  bounds: CuboidBounds,
  anchor: SelectionAnchor
): CuboidSelection {
  return {
    kind: 'cuboid',
    bounds: { ...bounds },
  };
}

export function createSelectionState(
  type: SelectionType,
  selection: Selection,
  anchor: SelectionAnchor
): SelectionState {
  return {
    type,
    selection,
    anchor,
    modifiedAt: Date.now(),
  };
}

// ============================================================================
// Selection queries
// ============================================================================

export function getSelectionVolume(selection: Selection): number {
  if (selection.kind === 'cuboid') {
    const b = selection.bounds;
    return (b.maxX - b.minX) * (b.maxY - b.minY) * (b.maxZ - b.minZ);
  }
  // Placement selection volume is undefined (depends on placements)
  return 0;
}

export function isEmptySelection(selection: Selection): boolean {
  if (selection.kind === 'placement') {
    return selection.placementIds.length === 0;
  }
  const b = selection.bounds;
  return b.maxX <= b.minX || b.maxY <= b.minY || b.maxZ <= b.minZ;
}

export function getSelectedPlacementIds(selection: Selection): string[] {
  if (selection.kind === 'placement') {
    return [...selection.placementIds];
  }
  return [];
}

// ============================================================================
// Selection mutations
// ============================================================================

export function switchToPlacementSelection(
  state: SelectionState,
  placementIds: string[]
): SelectionState {
  return createSelectionState('placement', createPlacementSelection(placementIds, state.anchor), state.anchor);
}

export function switchToCuboidSelection(
  state: SelectionState,
  bounds: CuboidBounds
): SelectionState {
  return createSelectionState('cuboid', createCuboidSelection(bounds, state.anchor), state.anchor);
}

export function updateAnchor(state: SelectionState, anchor: SelectionAnchor): SelectionState {
  return createSelectionState(state.type, state.selection, anchor);
}

export function updateSelectionBounds(
  state: SelectionState,
  bounds: CuboidBounds
): SelectionState {
  if (state.selection.kind !== 'cuboid') {
    throw new Error('Cannot update bounds on a placement selection');
  }
  return createSelectionState('cuboid', createCuboidSelection(bounds, state.anchor), state.anchor);
}

// ============================================================================
// Deletion repair
// ============================================================================

// Remove deleted placement IDs from a placement selection.
// Returns the repaired selection state and the list of removed IDs.
export function repairAfterDelete(
  state: SelectionState,
  deletedPlacementIds: string[]
): { state: SelectionState; removedIds: string[] } {
  const deletedSet = new Set(deletedPlacementIds);

  if (state.selection.kind === 'placement') {
    const beforeCount = state.selection.placementIds.length;
    const remainingIds = state.selection.placementIds.filter((id) => !deletedSet.has(id));
    const removedIds = state.selection.placementIds.filter((id) => deletedSet.has(id));

    if (remainingIds.length === beforeCount) {
      // No change needed
      return { state, removedIds: [] };
    }

    if (remainingIds.length === 0) {
      // All placements deleted — clear selection
      return {
        state: createSelectionState('placement', createPlacementSelection([], state.anchor), state.anchor),
        removedIds,
      };
    }

    return {
      state: createSelectionState('placement', createPlacementSelection(remainingIds, state.anchor), state.anchor),
      removedIds,
    };
  }

  // Cuboid selection — no repair needed (bounds don't reference specific placements)
  return { state, removedIds: [] };
}

// ============================================================================
// Bounds helpers
// ============================================================================

export function boundsContainsPoint(bounds: CuboidBounds, x: number, y: number, z: number): boolean {
  return x >= bounds.minX && x < bounds.maxX && y >= bounds.minY && y < bounds.maxY && z >= bounds.minZ && z < bounds.maxZ;
}

export function boundsUnion(a: CuboidBounds, b: CuboidBounds): CuboidBounds {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    minZ: Math.min(a.minZ, b.minZ),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
    maxZ: Math.max(a.maxZ, b.maxZ),
  };
}

export function boundsIntersect(a: CuboidBounds, b: CuboidBounds): CuboidBounds | null {
  const minX = Math.max(a.minX, b.minX);
  const minY = Math.max(a.minY, b.minY);
  const minZ = Math.max(a.minZ, b.minZ);
  const maxX = Math.min(a.maxX, b.maxX);
  const maxY = Math.min(a.maxY, b.maxY);
  const maxZ = Math.min(a.maxZ, b.maxZ);

  if (minX >= maxX || minY >= maxY || minZ >= maxZ) {
    return null;
  }

  return { minX, minY, minZ, maxX, maxY, maxZ };
}

export function boundsVolume(bounds: CuboidBounds): number {
  return (bounds.maxX - bounds.minX) * (bounds.maxY - bounds.minY) * (bounds.maxZ - bounds.minZ);
}

// ============================================================================
// Bounds3i manipulation helpers
// ============================================================================

export type SelectionExpandDirection =
  | 'north'
  | 'south'
  | 'east'
  | 'west'
  | 'up'
  | 'down'
  | 'all';

export function expandSelectionBounds(
  bounds: Bounds3i,
  direction: SelectionExpandDirection,
  amount: number,
): Bounds3i {
  const min: [number, number, number] = [bounds.min[0], bounds.min[1], bounds.min[2]];
  const maxExclusive: [number, number, number] = [
    bounds.maxExclusive[0],
    bounds.maxExclusive[1],
    bounds.maxExclusive[2],
  ];

  switch (direction) {
    case 'north':
      min[2] = Math.min(maxExclusive[2], min[2] - amount);
      break;
    case 'south':
      maxExclusive[2] = Math.max(min[2], maxExclusive[2] + amount);
      break;
    case 'west':
      min[0] = Math.min(maxExclusive[0], min[0] - amount);
      break;
    case 'east':
      maxExclusive[0] = Math.max(min[0], maxExclusive[0] + amount);
      break;
    case 'down':
      min[1] = Math.min(maxExclusive[1], min[1] - amount);
      break;
    case 'up':
      maxExclusive[1] = Math.max(min[1], maxExclusive[1] + amount);
      break;
    case 'all':
      min[0] -= amount;
      min[1] -= amount;
      min[2] -= amount;
      maxExclusive[0] += amount;
      maxExclusive[1] += amount;
      maxExclusive[2] += amount;
      for (let i = 0; i < 3; i++) {
        if (min[i]! > maxExclusive[i]!) {
          const mid = Math.floor((min[i]! + maxExclusive[i]!) / 2);
          min[i] = mid;
          maxExclusive[i] = mid;
        }
      }
      break;
  }

  return { min, maxExclusive };
}

export function shiftSelectionBounds(bounds: Bounds3i, delta: Vec3i): Bounds3i {
  return {
    min: [
      bounds.min[0] + delta[0],
      bounds.min[1] + delta[1],
      bounds.min[2] + delta[2],
    ],
    maxExclusive: [
      bounds.maxExclusive[0] + delta[0],
      bounds.maxExclusive[1] + delta[1],
      bounds.maxExclusive[2] + delta[2],
    ],
  };
}

export function snapBoundsToChunks(bounds: Bounds3i): Bounds3i {
  return {
    min: [
      Math.floor(bounds.min[0] / 16) * 16,
      bounds.min[1],
      Math.floor(bounds.min[2] / 16) * 16,
    ],
    maxExclusive: [
      Math.ceil(bounds.maxExclusive[0] / 16) * 16,
      bounds.maxExclusive[1],
      Math.ceil(bounds.maxExclusive[2] / 16) * 16,
    ],
  };
}
