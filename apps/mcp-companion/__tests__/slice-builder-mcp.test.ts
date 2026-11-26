// apps/mcp-companion/__tests__/slice-builder-mcp.test.ts
// Tests for Slice 1 builder tools exposed via MCP Companion (createMcpCompanionServer):
// rotate_clipboard, flip_clipboard, brush_stroke, analyze_chunk_budgets,
// expand_selection, snap_selection_to_chunks, and pattern/seed support in region ops.
// Run: node --experimental-strip-types __tests__/slice-builder-mcp.test.ts

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpCompanionServer } from '../src/server.ts';
import { createCommandBus } from '../src/command-bus.ts';
import { TOOL_NAMES } from '../src/tool-schemas.ts';
import { createMcpExporter } from '../src/mcp-export.ts';
import { EditorSession } from '../../../packages/operations/src/session.ts';
import type { Placement } from '../../../packages/domain/placement.ts';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${message}`);
  }
}

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.error(
      `FAIL: ${message} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function parseContentJson<T = any>(res: unknown): T {
  const content = (res as any)?.content;
  const text = Array.isArray(content) && content.length > 0 ? (content[0].text ?? '') : '';
  return text ? JSON.parse(text) : ({} as T);
}

function createSamplePlacement(id = 'pl-main'): Placement {
  return {
    id,
    name: `Placement ${id}`,
    volume: {
      bounds: { min: [0, 0, 0], maxExclusive: [64, 32, 64] },
      chunkSize: 16,
      chunks: new Map(),
      nonAirCount: 0,
      paletteCardinality: 1,
    },
    transform: { translation: [0, 0, 0], rotationY: 0, mirror: 'none' },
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
    source: { format: 'generated', diagnostics: [] },
    eraseTombstones: new Set(),
  };
}

async function createHarness() {
  const session = new EditorSession();
  session.execute({ type: 'placement:add', placement: createSamplePlacement() });
  const bus = createCommandBus({ session, projectId: 'test-builder-mcp' });
  const exporter = createMcpExporter({
    approvedDirectories: ['/workspace/approved'],
    services: {
      realpath: (p) => p,
      exists: () => false,
      writeTemp: (t) => t,
      readTemp: () => new ArrayBuffer(0),
      rename: () => {},
      remove: () => {},
      sha256: () => 'sum',
      canonicalizeAfterWrite: (p) => p,
      maxExportBytes: 1024 * 1024,
    },
  });

  const server = createMcpCompanionServer({ commandBus: bus, exporter });
  const client = new Client({ name: 'builder-mcp-test', version: '0.1.0' }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  return { client, server, bus, session };
}

console.log('=== Slice 1 Builder Tools MCP Companion Tests ===\n');

// 1. Tool listing & JSON Schema generation
{
  const { client } = await createHarness();
  const res = await client.listTools();
  assertEqual(res.tools.length, TOOL_NAMES.length, 'builder.1: all registered tools listed');

  const toolMap = new Map(res.tools.map((t) => [t.name, t]));
  for (const name of [
    'rotate_clipboard',
    'flip_clipboard',
    'brush_stroke',
    'analyze_chunk_budgets',
    'expand_selection',
    'snap_selection_to_chunks',
  ]) {
    assert(toolMap.has(name), `builder.1: lists ${name}`);
  }

  const rotTool = toolMap.get('rotate_clipboard')!;
  const rotProp = (rotTool.inputSchema as any).properties?.rotationY;
  assertEqual(rotProp?.type, 'number', 'builder.1: rotate_clipboard rotationY schema type is number');
  assert(
    Array.isArray(rotProp?.enum) && rotProp.enum.includes(90) && rotProp.enum.includes(180) && rotProp.enum.includes(270),
    'builder.1: rotate_clipboard rotationY schema enum has [90, 180, 270]',
  );
}

// 2. Pattern + seed in fill_selection, replace_selection, and walls_selection
{
  const { client } = await createHarness();

  const fillRes = await client.callTool({
    name: 'fill_selection',
    arguments: {
      operation: 'fill',
      worldBounds: [0, 0, 0, 6, 1, 6],
      pattern: '50%minecraft:stone_bricks,50%minecraft:mossy_stone_bricks',
      seed: 12345,
      autoConfirm: true,
    },
  });
  assertEqual(fillRes.isError, false, 'builder.2: pattern fill_selection succeeds');
  const fillData = parseContentJson(fillRes);
  assertEqual(fillData.applied, true, 'builder.2: pattern fill_selection applied');
  assertEqual(fillData.changedCells, 36, 'builder.2: pattern fill_selection filled 36 cells');

  const inspectFill = parseContentJson(
    await client.callTool({
      name: 'inspect_region',
      arguments: { worldBounds: [0, 0, 0, 6, 1, 6], maxBlocks: 100 },
    }),
  );
  assert(
    (inspectFill.countsByBlock['minecraft:stone_bricks'] ?? 0) > 0 &&
      (inspectFill.countsByBlock['minecraft:mossy_stone_bricks'] ?? 0) > 0,
    'builder.2: weighted pattern placed both stone_bricks and mossy_stone_bricks',
  );

  // replace_selection with pattern
  const replaceRes = await client.callTool({
    name: 'replace_selection',
    arguments: {
      operation: 'replace',
      worldBounds: [0, 0, 0, 6, 1, 6],
      blockType: 'minecraft:stone_bricks',
      pattern: '50%minecraft:cobblestone,50%minecraft:andesite',
      seed: 99,
      autoConfirm: true,
    },
  });
  assertEqual(replaceRes.isError, false, 'builder.2: pattern replace_selection succeeds');
  const inspectRep = parseContentJson(
    await client.callTool({
      name: 'inspect_region',
      arguments: { worldBounds: [0, 0, 0, 6, 1, 6], maxBlocks: 100 },
    }),
  );
  assertEqual(
    inspectRep.countsByBlock['minecraft:stone_bricks'] ?? 0,
    0,
    'builder.2: stone_bricks fully replaced by pattern',
  );
  assert(
    (inspectRep.countsByBlock['minecraft:cobblestone'] ?? 0) > 0 ||
      (inspectRep.countsByBlock['minecraft:andesite'] ?? 0) > 0,
    'builder.2: pattern replace placed target pattern blocks',
  );

  // walls_selection with pattern
  const wallsRes = await client.callTool({
    name: 'walls_selection',
    arguments: {
      operation: 'walls',
      worldBounds: [10, 0, 10, 15, 3, 15],
      pattern: '50%minecraft:oak_planks,50%minecraft:spruce_planks',
      seed: 7,
      autoConfirm: true,
    },
  });
  assertEqual(wallsRes.isError, false, 'builder.2: pattern walls_selection succeeds');
  const wallsData = parseContentJson(wallsRes);
  assertEqual(wallsData.applied, true, 'builder.2: pattern walls_selection applied');
  assert(wallsData.changedCells > 0, 'builder.2: pattern walls_selection changed cells');
}

// 3. expand_selection and snap_selection_to_chunks
{
  const { client } = await createHarness();

  // Error when no active selection exists
  const noSel = await client.callTool({
    name: 'expand_selection',
    arguments: { direction: 'east', amount: 2 },
  });
  assertEqual(noSel.isError, true, 'builder.3: expand_selection without selection returns error');

  // Create selection [2, 1, 3, 5, 4, 6]
  await client.callTool({
    name: 'create_selection',
    arguments: { bounds: [2, 1, 3, 5, 4, 6], name: 'R-exp' },
  });

  const expRes = await client.callTool({
    name: 'expand_selection',
    arguments: { direction: 'east', amount: 4 },
  });
  assertEqual(expRes.isError, false, 'builder.3: expand_selection succeeds');

  const selAfterExp = parseContentJson(await client.callTool({ name: 'get_selection', arguments: {} }));
  assertEqual(selAfterExp.selection.bounds.minX, 2, 'builder.3: minX unchanged');
  assertEqual(selAfterExp.selection.bounds.maxX, 9, 'builder.3: maxX expanded by 4 (5 -> 9)');

  const listAfterExp = parseContentJson(await client.callTool({ name: 'list_selections', arguments: {} }));
  assertEqual(listAfterExp.regions[0].bounds[3], 9, 'builder.3: savedRegions synced after expand');

  // Snap to chunks
  const snapRes = await client.callTool({
    name: 'snap_selection_to_chunks',
    arguments: {},
  });
  assertEqual(snapRes.isError, false, 'builder.3: snap_selection_to_chunks succeeds');

  const selAfterSnap = parseContentJson(await client.callTool({ name: 'get_selection', arguments: {} }));
  assertEqual(selAfterSnap.selection.bounds.minX, 0, 'builder.3: snapped minX = 0');
  assertEqual(selAfterSnap.selection.bounds.maxX, 16, 'builder.3: snapped maxX = 16');
  assertEqual(selAfterSnap.selection.bounds.minY, 1, 'builder.3: preserved minY = 1');
  assertEqual(selAfterSnap.selection.bounds.maxY, 4, 'builder.3: preserved maxY = 4');
  assertEqual(selAfterSnap.selection.bounds.minZ, 0, 'builder.3: snapped minZ = 0');
  assertEqual(selAfterSnap.selection.bounds.maxZ, 16, 'builder.3: snapped maxZ = 16');
}

// 4. rotate_clipboard and flip_clipboard
{
  const { client } = await createHarness();

  // Empty clipboard error
  const emptyRot = await client.callTool({
    name: 'rotate_clipboard',
    arguments: { rotationY: 90 },
  });
  assertEqual(emptyRot.isError, true, 'builder.4: rotate_clipboard on empty clipboard returns error');

  // Place an asymmetric L-shape + directional stair in [0..2, 0..1, 0..2]
  await client.callTool({
    name: 'set_blocks',
    arguments: {
      voxels: [
        { pos: [0, 0, 0], block: 'minecraft:gold_block' },
        { pos: [1, 0, 0], block: 'minecraft:oak_stairs[facing=north]' },
        { pos: [0, 0, 1], block: 'minecraft:iron_block' },
      ],
    },
  });
  await client.callTool({
    name: 'create_selection',
    arguments: { bounds: [0, 0, 0, 2, 1, 2], name: 'clip-src' },
  });
  const copyRes = await client.callTool({ name: 'copy_selection', arguments: {} });
  assertEqual(copyRes.isError, false, 'builder.4: copy_selection succeeds');

  // Rotate 90 degrees clockwise around Y
  const rotRes = await client.callTool({
    name: 'rotate_clipboard',
    arguments: { rotationY: 90 },
  });
  assertEqual(rotRes.isError, false, 'builder.4: rotate_clipboard 90 succeeds');

  const pasteRot = await client.callTool({
    name: 'paste_clipboard',
    arguments: { targetOrigin: [20, 0, 0] },
  });
  assertEqual(pasteRot.isError, false, 'builder.4: paste_clipboard after rotate succeeds');

  // Selection [0,0,0,2,1,2] copied via session cuboid includes [0..2, 0..1, 0..2] (3x2x3).
  // After 90 deg Y rotation ([z, y, -x] normalized with minZ=-2 -> +2):
  // (1,0,0) -> (0,0,-1) -> (0,0,1) => [20, 0, 1], oak_stairs facing north -> west
  // (0,0,1) -> (1,0,0)  -> (1,0,2) => [21, 0, 2], iron_block
  const rotatedStair = parseContentJson(
    await client.callTool({ name: 'get_block', arguments: { pos: [20, 0, 1] } }),
  );
  assertEqual(rotatedStair.state?.id, 'minecraft:oak_stairs', 'builder.4: rotated stair at expected position [20,0,1]');
  assertEqual(rotatedStair.state?.props?.facing, 'west', 'builder.4: stair facing rotated north -> west');
  const rotatedIron = parseContentJson(
    await client.callTool({ name: 'get_block', arguments: { pos: [21, 0, 2] } }),
  );
  assertEqual(rotatedIron.state?.id, 'minecraft:iron_block', 'builder.4: rotated iron_block at [21,0,2]');

  // Flip across X axis
  const flipRes = await client.callTool({
    name: 'flip_clipboard',
    arguments: { axis: 'x' },
  });
  assertEqual(flipRes.isError, false, 'builder.4: flip_clipboard x succeeds');

  const pasteFlip = await client.callTool({
    name: 'paste_clipboard',
    arguments: { targetOrigin: [40, 0, 0] },
  });
  assertEqual(pasteFlip.isError, false, 'builder.4: paste_clipboard after flip succeeds');

  // Flipping 3-wide x maps (0,0,1)->(2,0,1) => [42, 0, 1] and west -> east; (1,0,2)->(1,0,2) => [41, 0, 2]
  const flippedStair = parseContentJson(
    await client.callTool({ name: 'get_block', arguments: { pos: [42, 0, 1] } }),
  );
  assertEqual(flippedStair.state?.id, 'minecraft:oak_stairs', 'builder.4: flipped stair at expected position [42,0,1]');
  assertEqual(flippedStair.state?.props?.facing, 'east', 'builder.4: stair facing flipped west -> east');
  const flippedIron = parseContentJson(
    await client.callTool({ name: 'get_block', arguments: { pos: [41, 0, 2] } }),
  );
  assertEqual(flippedIron.state?.id, 'minecraft:iron_block', 'builder.4: flipped iron_block at [41,0,2]');
}

// 5. brush_stroke (sphere, symmetry, pattern, dryRun)
{
  const { client, session } = await createHarness();
  const revBeforeDry = session.revision;

  const dryBrush = await client.callTool({
    name: 'brush_stroke',
    arguments: {
      center: [5, 5, 5],
      radius: 2,
      shape: 'sphere',
      block: 'minecraft:stone',
      dryRun: true,
    },
  });
  assert(!dryBrush.isError, 'builder.5: dryRun brush_stroke succeeds');
  const dryData = parseContentJson(dryBrush);
  assert(dryData.changedCells > 0, 'builder.5: dryRun reports changedCells > 0');
  assertEqual(session.revision, revBeforeDry, 'builder.5: dryRun does not mutate revision');

  const symBrush = await client.callTool({
    name: 'brush_stroke',
    arguments: {
      center: [4, 5, 5],
      radius: 1,
      shape: 'cube',
      pattern: '50%minecraft:diamond_block,50%minecraft:emerald_block',
      seed: 42,
      symmetry: { axis: 'x', pivot: [10, 5, 5] },
    },
  });
  assertEqual(symBrush.isError, false, 'builder.5: symmetric pattern brush_stroke succeeds');
  const symData = parseContentJson(symBrush);
  assertEqual(symData.changedCells, 54, 'builder.5: two 3x3x3 cubes = 54 cells');

  const leftBlock = parseContentJson(
    await client.callTool({ name: 'get_block', arguments: { pos: [4, 5, 5] } }),
  );
  const rightBlock = parseContentJson(
    await client.callTool({ name: 'get_block', arguments: { pos: [16, 5, 5] } }),
  );
  assert(
    leftBlock.block === 'minecraft:diamond_block' || leftBlock.block === 'minecraft:emerald_block',
    'builder.5: primary brush center placed pattern block',
  );
  assert(
    rightBlock.block === 'minecraft:diamond_block' || rightBlock.block === 'minecraft:emerald_block',
    'builder.5: mirrored brush center [16,5,5] placed pattern block',
  );
}

// 6. analyze_chunk_budgets
{
  const { client } = await createHarness();
  await client.callTool({
    name: 'set_blocks',
    arguments: {
      voxels: [
        { pos: [1, 1, 1], block: 'minecraft:tripwire' },
        { pos: [2, 1, 1], block: 'minecraft:tripwire' },
        { pos: [3, 1, 1], block: 'minecraft:tripwire' },
        { pos: [4, 1, 1], block: 'minecraft:tripwire' },
        { pos: [17, 1, 1], block: 'minecraft:hopper' },
        { pos: [18, 1, 1], block: 'minecraft:hopper' },
      ],
    },
  });

  const defaultAnalysis = parseContentJson(
    await client.callTool({ name: 'analyze_chunk_budgets', arguments: {} }),
  );
  assertEqual(defaultAnalysis.totalChunks, 2, 'builder.6: detected 2 populated chunks');
  assertEqual(defaultAnalysis.violatingChunks.length, 1, 'builder.6: 1 chunk violates default tripwire limit (4 > 3)');
  assertEqual(defaultAnalysis.violatingChunks[0].chunkX, 0, 'builder.6: chunk (0,0) flagged');

  const customAnalysis = parseContentJson(
    await client.callTool({
      name: 'analyze_chunk_budgets',
      arguments: { limits: { tripwires: 5, hoppers: 1 } },
    }),
  );
  assertEqual(customAnalysis.violatingChunks.length, 1, 'builder.6: 1 chunk violates custom hopper limit (2 > 1)');
  assertEqual(customAnalysis.violatingChunks[0].chunkX, 1, 'builder.6: chunk (1,0) flagged');
}

console.log(`\n=== Slice 1 Builder MCP Companion Test Summary ===`);
console.log(`Passed: ${passed}`);
console.log(`Failed: ${failed}`);

if (failed > 0) {
  process.exit(1);
}
