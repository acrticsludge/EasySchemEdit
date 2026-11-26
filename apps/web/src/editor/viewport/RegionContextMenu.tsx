// apps/web/src/editor/viewport/RegionContextMenu.tsx
// Compact dark S&box-styled right-click context menu for selected Pos1..Pos2 regions.

import React, { useState, useEffect, useRef } from 'react';
import type { Bounds3i, Vec3i } from '@easyschemedit/domain';

export type StackDirection = 'N' | 'S' | 'E' | 'W' | 'U' | 'D';
export type ExpandDirection = 'north' | 'south' | 'east' | 'west' | 'up' | 'down' | 'all';

export interface RegionContextMenuProps {
  x: number;
  y: number;
  containerWidth: number;
  containerHeight: number;
  bounds: Bounds3i;
  defaultBlockId?: string;
  hasClipboard?: boolean;
  regionCount?: number;
  onFill: (blockId: string) => void;
  onReplace: (fromId: string, toId: string) => void;
  onWalls: (blockId: string) => void;
  onHollow: () => void;
  onStack?: (count: number, offset: Vec3i) => void;
  onMoveRegion?: (offset: Vec3i) => void;
  onExpandRegion?: (direction: ExpandDirection, amount: number) => void;
  onChunkSnapRegion?: () => void;
  onCopy: () => void;
  onCut: () => void;
  onPaste: () => void;
  onDelete: () => void;
  onDeselect: () => void;
  onDeselectAll?: () => void;
  onClose: () => void;
}

type InlineMode = 'none' | 'fill' | 'replace' | 'walls' | 'stack' | 'move' | 'expand';

export const RegionContextMenu: React.FC<RegionContextMenuProps> = ({
  x,
  y,
  containerWidth,
  containerHeight,
  bounds,
  defaultBlockId = 'minecraft:stone',
  hasClipboard = false,
  regionCount = 0,
  onFill,
  onReplace,
  onWalls,
  onHollow,
  onStack,
  onMoveRegion,
  onExpandRegion,
  onChunkSnapRegion,
  onCopy,
  onCut,
  onPaste,
  onDelete,
  onDeselect,
  onDeselectAll,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);

  const [inlineMode, setInlineMode] = useState<InlineMode>('none');
  const [fillBlock, setFillBlock] = useState<string>(defaultBlockId);
  const [replaceFromBlock, setReplaceFromBlock] = useState<string>('minecraft:stone');
  const [replaceToBlock, setReplaceToBlock] = useState<string>(defaultBlockId || 'minecraft:cobblestone');
  const [wallsBlock, setWallsBlock] = useState<string>(defaultBlockId);
  const [stackCount, setStackCount] = useState<number>(1);
  const [stackDir, setStackDir] = useState<StackDirection>('U');
  const [moveDx, setMoveDx] = useState<number>(0);
  const [moveDy, setMoveDy] = useState<number>(1);
  const [moveDz, setMoveDz] = useState<number>(0);
  const [expandDir, setExpandDir] = useState<ExpandDirection>('up');
  const [expandAmount, setExpandAmount] = useState<number>(1);

  // Close on Escape or click outside
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };

    const handlePointerDownOutside = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerdown', handlePointerDownOutside, true);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerdown', handlePointerDownOutside, true);
    };
  }, [onClose]);

  const dx = Math.max(0, bounds.maxExclusive[0] - bounds.min[0]);
  const dy = Math.max(0, bounds.maxExclusive[1] - bounds.min[1]);
  const dz = Math.max(0, bounds.maxExclusive[2] - bounds.min[2]);
  const totalVolume = dx * dy * dz;

  // Clamping to stay inside the viewport container
  const hasMultiple = regionCount > 1 && !!onDeselectAll;
  const estimatedMenuWidth = 276;
  const extraRows =
    (onStack ? 1 : 0) +
    (onMoveRegion ? 1 : 0) +
    (onExpandRegion ? 1 : 0) +
    (onChunkSnapRegion ? 1 : 0);
  const estimatedMenuHeight =
    inlineMode === 'none' ? (hasMultiple ? 395 : 360) + extraRows * 28 : 440 + extraRows * 28;
  const clampedX = Math.max(8, Math.min(x, containerWidth - estimatedMenuWidth - 8));
  const clampedY = Math.max(8, Math.min(y, Math.max(8, containerHeight - Math.min(estimatedMenuHeight, containerHeight - 16) - 8)));

  const computeStackOffset = (dir: StackDirection): Vec3i => {
    switch (dir) {
      case 'N':
        return [0, 0, -Math.max(1, dz)];
      case 'S':
        return [0, 0, Math.max(1, dz)];
      case 'W':
        return [-Math.max(1, dx), 0, 0];
      case 'E':
        return [Math.max(1, dx), 0, 0];
      case 'U':
        return [0, Math.max(1, dy), 0];
      case 'D':
        return [0, -Math.max(1, dy), 0];
    }
  };

  const handleApplyFill = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const id = fillBlock.trim() || 'minecraft:stone';
    onFill(id);
    onClose();
  };

  const handleApplyReplace = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const fromId = replaceFromBlock.trim() || 'minecraft:stone';
    const toId = replaceToBlock.trim() || 'minecraft:air';
    onReplace(fromId, toId);
    onClose();
  };

  const handleApplyWalls = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const id = wallsBlock.trim() || 'minecraft:stone';
    onWalls(id);
    onClose();
  };

  const handleApplyStack = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!onStack) return;
    const count = Math.max(1, Math.floor(stackCount || 1));
    onStack(count, computeStackOffset(stackDir));
    onClose();
  };

  const handleApplyMove = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!onMoveRegion) return;
    onMoveRegion([Math.trunc(moveDx || 0), Math.trunc(moveDy || 0), Math.trunc(moveDz || 0)]);
    onClose();
  };

  const handleApplyExpand = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!onExpandRegion) return;
    onExpandRegion(expandDir, Math.trunc(expandAmount || 0));
    onClose();
  };

  return (
    <div
      ref={menuRef}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        left: clampedX,
        top: clampedY,
        width: `${estimatedMenuWidth}px`,
        maxHeight: `${Math.max(240, containerHeight - 16)}px`,
        overflowY: 'auto',
        backgroundColor: 'var(--ink-850)',
        border: '1px solid var(--line-strong)',
        borderRadius: '8px',
        boxShadow: '0 10px 30px rgba(0, 0, 0, 0.7), 0 0 1px color-mix(in srgb, var(--text) 10%, transparent)',
        backdropFilter: 'blur(10px)',
        padding: '6px 0',
        color: 'var(--text)',
        fontSize: '12px',
        zIndex: 1000,
        userSelect: 'none',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Header with region bounds & volume */}
      <div
        style={{
          padding: '6px 12px 8px 12px',
          borderBottom: '1px solid var(--line-strong)',
          marginBottom: '4px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontWeight: 700, fontSize: '11px', color: 'var(--text-dim)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
            Region ({dx} × {dy} × {dz})
          </span>
          <span
            style={{
              fontSize: '10px',
              backgroundColor: 'var(--ink-800)',
              padding: '1px 5px',
              borderRadius: '3px',
              color: 'var(--signal)',
              fontWeight: 600,
            }}
          >
            {totalVolume.toLocaleString()} blk
          </span>
        </div>
        <div style={{ fontSize: '10px', color: 'var(--text-faint)', marginTop: '2px', fontFamily: 'monospace' }}>
          [{bounds.min[0]},{bounds.min[1]},{bounds.min[2]}] → [{bounds.maxExclusive[0] - 1},{bounds.maxExclusive[1] - 1},{bounds.maxExclusive[2] - 1}]
        </div>
      </div>

      {/* Fill Action */}
      <div style={{ padding: '0 4px' }}>
        <button
          type="button"
          onClick={() => setInlineMode(inlineMode === 'fill' ? 'none' : 'fill')}
          style={menuItemStyle}
          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--ink-800)')}
          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--signal)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11Z" />
              <path d="m5 2 5 5" />
              <path d="M2 13h15" />
              <path d="M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4Z" />
            </svg>
            Fill...
          </span>
          <span style={{ fontSize: '10px', color: 'var(--text-faint)' }}>{inlineMode === 'fill' ? '▲' : '▶'}</span>
        </button>

        {inlineMode === 'fill' && (
          <form
            onSubmit={handleApplyFill}
            style={inlineFormStyle}
          >
            <div style={{ display: 'flex', gap: '6px' }}>
              <input
                autoFocus
                type="text"
                placeholder="stone or 60% stone, 40% cobblestone"
                value={fillBlock}
                onChange={(e) => setFillBlock(e.target.value)}
                style={inputStyle}
              />
              <button type="submit" style={applyBtnStyle}>
                Apply
              </button>
            </div>
            <div style={{ fontSize: '9px', color: 'var(--text-faint)' }}>
              Weighted patterns supported (e.g. 60% stone, 40% cobblestone)
            </div>
          </form>
        )}
      </div>

      {/* Replace Action */}
      <div style={{ padding: '0 4px' }}>
        <button
          type="button"
          onClick={() => setInlineMode(inlineMode === 'replace' ? 'none' : 'replace')}
          style={menuItemStyle}
          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--ink-800)')}
          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--signal)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M16 3h5v5" />
              <path d="M4 20L21 3" />
              <path d="M21 16v5h-5" />
              <path d="M15 15l6 6" />
              <path d="M4 4l5 5" />
            </svg>
            Replace...
          </span>
          <span style={{ fontSize: '10px', color: 'var(--text-faint)' }}>{inlineMode === 'replace' ? '▲' : '▶'}</span>
        </button>

        {inlineMode === 'replace' && (
          <form
            onSubmit={handleApplyReplace}
            style={inlineFormStyle}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ fontSize: '10px', color: 'var(--text-dim)', width: '32px' }}>From:</span>
              <input
                type="text"
                placeholder="minecraft:stone"
                value={replaceFromBlock}
                onChange={(e) => setReplaceFromBlock(e.target.value)}
                style={inputStyle}
              />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ fontSize: '10px', color: 'var(--text-dim)', width: '32px' }}>To:</span>
              <input
                type="text"
                placeholder="60% stone, 40% cobblestone"
                value={replaceToBlock}
                onChange={(e) => setReplaceToBlock(e.target.value)}
                style={inputStyle}
              />
            </div>
            <button type="submit" style={{ ...applyBtnStyle, width: '100%', marginTop: '2px' }}>
              Replace Blocks
            </button>
          </form>
        )}
      </div>

      {/* Walls Action */}
      <div style={{ padding: '0 4px' }}>
        <button
          type="button"
          onClick={() => setInlineMode(inlineMode === 'walls' ? 'none' : 'walls')}
          style={menuItemStyle}
          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--ink-800)')}
          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--warn)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <path d="M3 9h18" />
              <path d="M3 15h18" />
              <path d="M9 3v6" />
              <path d="M15 9v6" />
              <path d="M9 15v6" />
            </svg>
            Walls...
          </span>
          <span style={{ fontSize: '10px', color: 'var(--text-faint)' }}>{inlineMode === 'walls' ? '▲' : '▶'}</span>
        </button>

        {inlineMode === 'walls' && (
          <form
            onSubmit={handleApplyWalls}
            style={inlineFormStyle}
          >
            <div style={{ display: 'flex', gap: '6px' }}>
              <input
                autoFocus
                type="text"
                placeholder="stone or 60% stone, 40% cobblestone"
                value={wallsBlock}
                onChange={(e) => setWallsBlock(e.target.value)}
                style={inputStyle}
              />
              <button type="submit" style={applyBtnStyle}>
                Apply
              </button>
            </div>
            <div style={{ fontSize: '9px', color: 'var(--text-faint)' }}>
              Weighted patterns supported (e.g. 60% stone, 40% cobblestone)
            </div>
          </form>
        )}
      </div>

      {/* Hollow Action */}
      <div style={{ padding: '0 4px' }}>
        <button
          type="button"
          onClick={() => {
            onHollow();
            onClose();
          }}
          style={menuItemStyle}
          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--ink-800)')}
          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ok)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2" y="2" width="20" height="20" rx="3" />
              <rect x="7" y="7" width="10" height="10" rx="1" strokeDasharray="2 2" />
            </svg>
            Hollow Region
          </span>
        </button>
      </div>

      {/* Stack Action */}
      {onStack && (
        <div style={{ padding: '0 4px' }}>
          <button
            type="button"
            onClick={() => setInlineMode(inlineMode === 'stack' ? 'none' : 'stack')}
            style={menuItemStyle}
            onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--ink-800)')}
            onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ok)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2 2 7l10 5 10-5-10-5z" />
                <path d="m2 12 10 5 10-5" />
                <path d="m2 17 10 5 10-5" />
              </svg>
              Stack...
            </span>
            <span style={{ fontSize: '10px', color: 'var(--text-faint)' }}>{inlineMode === 'stack' ? '▲' : '▶'}</span>
          </button>

          {inlineMode === 'stack' && (
            <form onSubmit={handleApplyStack} style={inlineFormStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '10px', color: 'var(--text-dim)', width: '36px' }}>Count:</span>
                <input
                  type="number"
                  min={1}
                  max={64}
                  value={stackCount}
                  onChange={(e) => setStackCount(Math.max(1, Number(e.target.value) || 1))}
                  style={{ ...inputStyle, width: '60px', flex: 'none' }}
                />
                <div style={{ display: 'flex', gap: '2px', flex: 1 }}>
                  {(['N', 'S', 'E', 'W', 'U', 'D'] as StackDirection[]).map((dir) => {
                    const active = stackDir === dir;
                    return (
                      <button
                        key={dir}
                        type="button"
                        onClick={() => setStackDir(dir)}
                        style={{
                          flex: 1,
                          padding: '3px 0',
                          fontSize: '10px',
                          fontWeight: 600,
                          border: '1px solid',
                          borderColor: active ? 'var(--signal)' : 'var(--line-strong)',
                          backgroundColor: active ? 'var(--signal-wash)' : 'var(--ink-900)',
                          color: active ? 'var(--signal)' : 'var(--text-dim)',
                          borderRadius: '3px',
                          cursor: 'pointer',
                        }}
                      >
                        {dir}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                <span style={{ fontSize: '9px', color: 'var(--text-faint)', fontFamily: 'monospace' }}>
                  step [{computeStackOffset(stackDir).join(', ')}]
                </span>
                <button type="submit" style={applyBtnStyle}>
                  Stack
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Move Region Action */}
      {onMoveRegion && (
        <div style={{ padding: '0 4px' }}>
          <button
            type="button"
            onClick={() => setInlineMode(inlineMode === 'move' ? 'none' : 'move')}
            style={menuItemStyle}
            onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--ink-800)')}
            onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--signal)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 9l-3 3 3 3" />
                <path d="M9 5l3-3 3 3" />
                <path d="M15 19l-3 3-3-3" />
                <path d="M19 9l3 3-3 3" />
                <line x1="2" y1="12" x2="22" y2="12" />
                <line x1="12" y1="2" x2="12" y2="22" />
              </svg>
              Move Region...
            </span>
            <span style={{ fontSize: '10px', color: 'var(--text-faint)' }}>{inlineMode === 'move' ? '▲' : '▶'}</span>
          </button>

          {inlineMode === 'move' && (
            <form onSubmit={handleApplyMove} style={inlineFormStyle}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '4px' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '9px', color: 'var(--text-dim)' }}>
                  <span>dX</span>
                  <input type="number" value={moveDx} onChange={(e) => setMoveDx(Number(e.target.value) || 0)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '9px', color: 'var(--text-dim)' }}>
                  <span>dY</span>
                  <input type="number" value={moveDy} onChange={(e) => setMoveDy(Number(e.target.value) || 0)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '9px', color: 'var(--text-dim)' }}>
                  <span>dZ</span>
                  <input type="number" value={moveDz} onChange={(e) => setMoveDz(Number(e.target.value) || 0)} style={inputStyle} />
                </label>
              </div>
              <button type="submit" style={{ ...applyBtnStyle, width: '100%' }}>
                Move Blocks
              </button>
            </form>
          )}
        </div>
      )}

      {/* Expand Selection Action */}
      {onExpandRegion && (
        <div style={{ padding: '0 4px' }}>
          <button
            type="button"
            onClick={() => setInlineMode(inlineMode === 'expand' ? 'none' : 'expand')}
            style={menuItemStyle}
            onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--ink-800)')}
            onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ok)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M15 3h6v6" />
                <path d="M9 21H3v-6" />
                <path d="m21 3-7 7" />
                <path d="m3 21 7-7" />
              </svg>
              Expand Bounds...
            </span>
            <span style={{ fontSize: '10px', color: 'var(--text-faint)' }}>{inlineMode === 'expand' ? '▲' : '▶'}</span>
          </button>

          {inlineMode === 'expand' && (
            <form onSubmit={handleApplyExpand} style={inlineFormStyle}>
              <div style={{ display: 'flex', gap: '4px' }}>
                <select
                  value={expandDir}
                  onChange={(e) => setExpandDir(e.target.value as ExpandDirection)}
                  style={inputStyle}
                >
                  <option value="up">Up (+Y)</option>
                  <option value="down">Down (-Y)</option>
                  <option value="north">North (-Z)</option>
                  <option value="south">South (+Z)</option>
                  <option value="east">East (+X)</option>
                  <option value="west">West (-X)</option>
                  <option value="all">All Faces</option>
                </select>
                <input
                  type="number"
                  value={expandAmount}
                  onChange={(e) => setExpandAmount(Number(e.target.value) || 0)}
                  style={{ ...inputStyle, width: '58px', flex: 'none' }}
                  title="Amount (negative contracts)"
                />
                <button type="submit" style={applyBtnStyle}>
                  Apply
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Snap to Chunks */}
      {onChunkSnapRegion && (
        <div style={{ padding: '0 4px' }}>
          <button
            type="button"
            onClick={() => {
              onChunkSnapRegion();
              onClose();
            }}
            style={menuItemStyle}
            onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--ink-800)')}
            onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ok)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <path d="M9 3v18M15 3v18M3 9h18M3 15h18" />
              </svg>
              Snap to Chunks
            </span>
          </button>
        </div>
      )}

      {/* Divider */}
      <div style={{ height: '1px', backgroundColor: 'var(--line-strong)', margin: '4px 0' }} />

      {/* Copy */}
      <div style={{ padding: '0 4px' }}>
        <button
          type="button"
          onClick={() => {
            onCopy();
            onClose();
          }}
          style={menuItemStyle}
          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--ink-800)')}
          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--signal)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
              <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
            </svg>
            Copy Region
          </span>
        </button>
      </div>

      {/* Cut */}
      <div style={{ padding: '0 4px' }}>
        <button
          type="button"
          onClick={() => {
            onCut();
            onClose();
          }}
          style={menuItemStyle}
          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--ink-800)')}
          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--signal)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="6" cy="6" r="3" />
              <path d="M8.12 8.12 12 12" />
              <path d="M20 4 8.12 15.88" />
              <circle cx="6" cy="18" r="3" />
              <path d="M14.8 14.8 20 20" />
            </svg>
            Cut Region
          </span>
        </button>
      </div>

      {/* Paste */}
      <div style={{ padding: '0 4px' }}>
        <button
          type="button"
          disabled={!hasClipboard}
          onClick={() => {
            if (!hasClipboard) return;
            onPaste();
            onClose();
          }}
          style={{
            ...menuItemStyle,
            opacity: hasClipboard ? 1 : 0.4,
            cursor: hasClipboard ? 'pointer' : 'not-allowed',
          }}
          onMouseEnter={(e) => {
            if (hasClipboard) e.currentTarget.style.backgroundColor = 'var(--ink-800)';
          }}
          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--signal)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
              <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
            </svg>
            Paste at Pos 1
          </span>
        </button>
      </div>

      {/* Delete Blocks */}
      <div style={{ padding: '0 4px' }}>
        <button
          type="button"
          onClick={() => {
            onDelete();
            onClose();
          }}
          style={{
            ...menuItemStyle,
            color: 'var(--danger)',
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.backgroundColor = 'var(--danger)';
            e.currentTarget.style.color = 'var(--danger)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.backgroundColor = 'transparent';
            e.currentTarget.style.color = 'var(--danger)';
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 6h18" />
              <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
              <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
            </svg>
            Delete Blocks
          </span>
        </button>
      </div>

      {/* Divider */}
      <div style={{ height: '1px', backgroundColor: 'var(--ink-800)', margin: '4px 0' }} />

      {/* Deselect Region */}
      <div style={{ padding: '0 4px' }}>
        <button
          type="button"
          onClick={() => {
            onDeselect();
            onClose();
          }}
          style={{
            ...menuItemStyle,
            color: 'var(--text-dim)',
          }}
          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--ink-800)')}
          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <path d="m15 9-6 6" />
              <path d="m9 9 6 6" />
            </svg>
            Deselect Region
          </span>
        </button>
      </div>

      {/* Deselect All (when regionCount > 1) */}
      {regionCount > 1 && onDeselectAll && (
        <div style={{ padding: '0 4px' }}>
          <button
            type="button"
            onClick={() => {
              onDeselectAll();
              onClose();
            }}
            style={{
              ...menuItemStyle,
              color: 'var(--text-dim)',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--ink-800)')}
            onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect width="18" height="18" x="3" y="3" rx="2" strokeDasharray="3 3" />
                <path d="m15 9-6 6" />
                <path d="m9 9 6 6" />
              </svg>
              Deselect All ({regionCount})
            </span>
          </button>
        </div>
      )}
    </div>
  );
};

const menuItemStyle: React.CSSProperties = {
  width: '100%',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '6px 8px',
  border: 'none',
  borderRadius: '4px',
  backgroundColor: 'transparent',
  color: 'var(--text)',
  fontSize: '12px',
  fontWeight: 500,
  cursor: 'pointer',
  textAlign: 'left',
  transition: 'background-color 0.12s ease',
  outline: 'none',
};

const inlineFormStyle: React.CSSProperties = {
  padding: '6px 8px',
  backgroundColor: 'var(--ink-800)',
  border: '1px solid var(--line-strong)',
  borderRadius: '6px',
  margin: '2px 0 4px 0',
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
};

const inputStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: '4px 6px',
  backgroundColor: 'var(--ink-900)',
  border: '1px solid var(--line-strong)',
  borderRadius: '4px',
  color: 'var(--text)',
  fontSize: '11px',
  fontFamily: 'monospace',
  outline: 'none',
};

const applyBtnStyle: React.CSSProperties = {
  padding: '4px 10px',
  backgroundColor: 'var(--signal)',
  border: 'none',
  borderRadius: '4px',
  color: 'var(--ink-900)',
  fontSize: '11px',
  fontWeight: 600,
  cursor: 'pointer',
  transition: 'background-color 0.12s ease',
};
