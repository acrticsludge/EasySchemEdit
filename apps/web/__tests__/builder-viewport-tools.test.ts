// apps/web/__tests__/builder-viewport-tools.test.ts
// Focused tests for GPU Y-slice uniforms on ChunkSceneManager and pure ruler metrics helper.

import * as THREE from 'three';
import { ChunkSceneManager } from '../src/editor/viewport/chunk-mesh-builder.ts';
import { computeRulerMetrics } from '../src/editor/viewport/ruler-utils.ts';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`Assertion failed: ${message}. Expected ${expected}, got ${actual}`);
  }
}

// ============================================================================
// Test 1: ChunkSceneManager.setYSliceRange uniform updates & shader hook
// ============================================================================
console.log('--- Test 1: ChunkSceneManager.setYSliceRange ---');
{
  const manager = new ChunkSceneManager();

  assertEqual((manager as any).ySliceEnabledUniform.value, 0.0, 'Y-slice disabled by default');
  assertEqual((manager as any).ySliceMinUniform.value, -1024.0, 'Default Y-slice min');
  assertEqual((manager as any).ySliceMaxUniform.value, 1024.0, 'Default Y-slice max');

  manager.setYSliceRange(10, 25);
  assertEqual((manager as any).ySliceEnabledUniform.value, 1.0, 'Y-slice enabled after setYSliceRange(10, 25)');
  assertEqual((manager as any).ySliceMinUniform.value, 10, 'Y-slice min updated to 10');
  assertEqual((manager as any).ySliceMaxUniform.value, 25, 'Y-slice max updated to 25');

  manager.setYSliceRange(5, null);
  assertEqual((manager as any).ySliceEnabledUniform.value, 1.0, 'Y-slice enabled with lower bound only');
  assertEqual((manager as any).ySliceMinUniform.value, 5, 'Y-slice min updated to 5');
  assertEqual((manager as any).ySliceMaxUniform.value, 1024.0, 'Y-slice max falls back to 1024.0');

  manager.setYSliceRange(null, 32);
  assertEqual((manager as any).ySliceEnabledUniform.value, 1.0, 'Y-slice enabled with upper bound only');
  assertEqual((manager as any).ySliceMinUniform.value, -1024.0, 'Y-slice min falls back to -1024.0');
  assertEqual((manager as any).ySliceMaxUniform.value, 32, 'Y-slice max updated to 32');

  manager.setYSliceRange(null, null);
  assertEqual((manager as any).ySliceEnabledUniform.value, 0.0, 'Y-slice disabled on (null, null)');
  assertEqual((manager as any).ySliceMinUniform.value, -1024.0, 'Y-slice min reset to -1024.0');
  assertEqual((manager as any).ySliceMaxUniform.value, 1024.0, 'Y-slice max reset to 1024.0');

  // Verify all 4 pass materials share the v2 cache key and inject Y-slice uniforms + discard
  for (const pass of ['opaque', 'cutout', 'translucent', 'emissive'] as const) {
    const mat = manager.materials[pass] as THREE.MeshBasicMaterial;
    assertEqual(mat.customProgramCacheKey(), 'block-chunk-grid-v2', `${pass} material cache key is v2`);

    const mockShader = {
      uniforms: {} as Record<string, any>,
      vertexShader: 'void main() {\n#include <begin_vertex>\n}',
      fragmentShader: 'void main() {\n#include <opaque_fragment>\n}',
    };
    mat.onBeforeCompile(mockShader as any, {} as any);

    assert(mockShader.uniforms.uYSliceEnabled === (manager as any).ySliceEnabledUniform, `${pass} binds uYSliceEnabled`);
    assert(mockShader.uniforms.uYSliceMin === (manager as any).ySliceMinUniform, `${pass} binds uYSliceMin`);
    assert(mockShader.uniforms.uYSliceMax === (manager as any).ySliceMaxUniform, `${pass} binds uYSliceMax`);
    assert(
      mockShader.fragmentShader.includes('uYSliceEnabled > 0.5') &&
        mockShader.fragmentShader.includes('discard;'),
      `${pass} fragment shader injects Y-slice discard`
    );
  }

  manager.dispose();
  console.log('  ✓ ChunkSceneManager.setYSliceRange and shader injection passed');
}

// ============================================================================
// Test 2: computeRulerMetrics distance & chunk-span calculations
// ============================================================================
console.log('--- Test 2: computeRulerMetrics ---');
{
  const same = computeRulerMetrics([0, 64, 0], [0, 64, 0]);
  assertEqual(same.dx, 0, 'Same block dx');
  assertEqual(same.dy, 0, 'Same block dy');
  assertEqual(same.dz, 0, 'Same block dz');
  assertEqual(same.spanX, 1, 'Same block spanX');
  assertEqual(same.spanY, 1, 'Same block spanY');
  assertEqual(same.spanZ, 1, 'Same block spanZ');
  assertEqual(same.distance, 0, 'Same block distance');
  assertEqual(same.chunkWidth, 1, 'Same block chunkWidth');
  assertEqual(same.chunkDepth, 1, 'Same block chunkDepth');

  const tri = computeRulerMetrics([0, 0, 0], [3, 4, 0]);
  assertEqual(tri.dx, 3, '3-4-0 dx');
  assertEqual(tri.dy, 4, '3-4-0 dy');
  assertEqual(tri.dz, 0, '3-4-0 dz');
  assertEqual(tri.distance, 5, '3-4-0 Euclidean distance');
  assertEqual(tri.chunkWidth, 1, '3-4-0 stays inside 1 chunk X');
  assertEqual(tri.chunkDepth, 1, '3-4-0 stays inside 1 chunk Z');

  const reversed = computeRulerMetrics([3, 4, 0], [0, 0, 0]);
  assertEqual(reversed.distance, tri.distance, 'Order invariant distance');
  assertEqual(reversed.chunkWidth, tri.chunkWidth, 'Order invariant chunkWidth');

  const multiChunk = computeRulerMetrics([15, 0, 15], [16, 10, 32]);
  assertEqual(multiChunk.chunkWidth, 2, 'X=[15..16] spans chunks 0..1 (2 chunks)');
  assertEqual(multiChunk.chunkDepth, 3, 'Z=[15..32] spans chunks 0..2 (3 chunks)');

  const negChunk = computeRulerMetrics([-1, -5, -17], [0, 5, 0]);
  assertEqual(negChunk.dx, 1, 'Negative X delta');
  assertEqual(negChunk.dy, 10, 'Negative Y delta');
  assertEqual(negChunk.dz, 17, 'Negative Z delta');
  assertEqual(negChunk.chunkWidth, 2, 'X=[-1..0] spans chunks -1..0 (2 chunks)');
  assertEqual(negChunk.chunkDepth, 3, 'Z=[-17..0] spans chunks -2..0 (3 chunks)');

  console.log('  ✓ computeRulerMetrics passed');
}

console.log('All builder-viewport-tools tests passed.');
