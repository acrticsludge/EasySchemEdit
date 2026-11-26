// apps/web/src/editor/viewport/ruler-utils.ts
// Pure ruler distance & chunk-span helper for the 3D viewport ruler tool.

import type { Vec3i } from '@easyschemedit/domain';

export interface RulerMetrics {
  dx: number;
  dy: number;
  dz: number;
  spanX: number;
  spanY: number;
  spanZ: number;
  distance: number;
  chunkWidth: number;
  chunkDepth: number;
}

/**
 * Computes coordinate deltas, inclusive block spans, Euclidean distance,
 * and 16x16 Minecraft chunk span between two integer block coordinates.
 */
export function computeRulerMetrics(a: Vec3i, b: Vec3i): RulerMetrics {
  const dx = Math.abs(b[0] - a[0]);
  const dy = Math.abs(b[1] - a[1]);
  const dz = Math.abs(b[2] - a[2]);

  const minChunkX = Math.floor(Math.min(a[0], b[0]) / 16);
  const maxChunkX = Math.floor(Math.max(a[0], b[0]) / 16);
  const minChunkZ = Math.floor(Math.min(a[2], b[2]) / 16);
  const maxChunkZ = Math.floor(Math.max(a[2], b[2]) / 16);

  return {
    dx,
    dy,
    dz,
    spanX: dx + 1,
    spanY: dy + 1,
    spanZ: dz + 1,
    distance: Math.hypot(dx, dy, dz),
    chunkWidth: maxChunkX - minChunkX + 1,
    chunkDepth: maxChunkZ - minChunkZ + 1,
  };
}
