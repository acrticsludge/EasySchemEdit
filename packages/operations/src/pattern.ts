// packages/operations/src/pattern.ts
// Weighted random block pattern parser & deterministic spatial sampler.
// Pure TypeScript, imports only from @easyschemedit/domain via relative paths.

import type { BlockStateId, Vec3i } from '../../domain/types.ts';
import { blockStateId } from '../../domain/block-state.ts';

export interface WeightedBlockPatternEntry {
  weight: number;
  state: BlockStateId;
}

export interface WeightedBlockPattern {
  entries: WeightedBlockPatternEntry[];
  totalWeight: number;
}

/**
 * Parses block state strings like 'stone', 'minecraft:oak_Planks',
 * 'minecraft:oak_stairs[facing=north,half=bottom]' into canonical BlockStateId.
 */
export function parseVoxelBlockState(input?: string): BlockStateId {
  if (!input || input.trim() === '') {
    return blockStateId('minecraft:stone');
  }
  const trimmed = input.trim();
  let idPart = trimmed;
  let propsPart: string | undefined;

  const bracketIdx = trimmed.indexOf('[');
  if (bracketIdx !== -1) {
    idPart = trimmed.slice(0, bracketIdx);
    const endBracket = trimmed.lastIndexOf(']');
    if (endBracket !== -1 && endBracket > bracketIdx) {
      propsPart = trimmed.slice(bracketIdx + 1, endBracket);
    }
  }

  let id = idPart.trim().toLowerCase();
  if (!id.includes(':')) {
    id = `minecraft:${id}`;
  }

  const props: Record<string, string> = {};
  if (propsPart && propsPart.trim() !== '') {
    const pairs = propsPart.split(',');
    for (const pair of pairs) {
      const eqIdx = pair.indexOf('=');
      if (eqIdx !== -1) {
        const k = pair.slice(0, eqIdx).trim().toLowerCase();
        const v = pair.slice(eqIdx + 1).trim().toLowerCase();
        if (k && v) {
          props[k] = v;
        }
      }
    }
  }

  return blockStateId(id, props);
}

/**
 * Splits a pattern string on commas outside `[...]` block-state brackets.
 */
function splitPatternEntries(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      if (depth > 0) depth--;
    } else if (ch === ',' && depth === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

const WEIGHT_PREFIX_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*%\s*(.+)$/;

/**
 * Parses comma-separated weighted pattern strings such as:
 * - "60% deepslate_bricks, 25% cracked_deepslate_bricks, 15% deepslate_tiles"
 * - "stone, cobblestone" (default weight 1 each)
 * - "50% oak_stairs[facing=north,half=bottom], 50% spruce_stairs[facing=south]"
 */
export function parseWeightedPattern(input: string): WeightedBlockPattern {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new Error('Pattern string must be non-empty');
  }

  const rawEntries = splitPatternEntries(input);
  const entries: WeightedBlockPatternEntry[] = [];
  let totalWeight = 0;

  for (const raw of rawEntries) {
    const trimmed = raw.trim();
    if (trimmed === '') {
      throw new Error(`Empty entry in pattern '${input}'`);
    }

    let weight = 1;
    let blockExpr = trimmed;

    const match = WEIGHT_PREFIX_RE.exec(trimmed);
    if (match) {
      weight = Number(match[1]);
      blockExpr = match[2]!.trim();
    } else if (trimmed.includes('%')) {
      throw new Error(`Invalid weight syntax in pattern entry '${trimmed}'`);
    }

    if (!Number.isFinite(weight) || weight <= 0) {
      throw new Error(`Pattern weight must be > 0, got ${weight} in '${trimmed}'`);
    }
    if (blockExpr === '') {
      throw new Error(`Missing block state in pattern entry '${trimmed}'`);
    }

    const state = parseVoxelBlockState(blockExpr);
    entries.push({ weight, state });
    totalWeight += weight;
  }

  if (entries.length === 0 || totalWeight <= 0) {
    throw new Error(`Pattern '${input}' produced no valid entries`);
  }

  return { entries, totalWeight };
}

/**
 * Deterministic 32-bit spatial hash for (seed, pos) returning a float in [0, 1).
 */
function hashPosition(seed: number, pos: Vec3i): number {
  let h = (seed | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (pos[0] | 0), 0x85ebca6b);
  h = Math.imul((h ^ (h >>> 13)) ^ (pos[1] | 0), 0xc2b2ae35);
  h = Math.imul((h ^ (h >>> 16)) ^ (pos[2] | 0), 0x27d4eb2f);
  h ^= h >>> 15;
  h = Math.imul(h ^ (h >>> 13), 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h ^ (h >>> 15), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/**
 * Samples a BlockStateId from a WeightedBlockPattern.
 * Uses a deterministic spatial hash when `pos` (and optional `seed`) is provided,
 * falling back to `Math.random()` otherwise.
 */
export function sampleWeightedPattern(
  pattern: WeightedBlockPattern,
  seed?: number,
  pos?: Vec3i,
): BlockStateId {
  if (pattern.entries.length === 0 || pattern.totalWeight <= 0) {
    throw new Error('Cannot sample from an empty weighted pattern');
  }
  if (pattern.entries.length === 1) {
    return pattern.entries[0]!.state;
  }

  const u = pos !== undefined ? hashPosition(seed ?? 0, pos) : Math.random();
  let remaining = u * pattern.totalWeight;

  for (const entry of pattern.entries) {
    remaining -= entry.weight;
    if (remaining < 0) {
      return entry.state;
    }
  }

  return pattern.entries[pattern.entries.length - 1]!.state;
}
