// apps/web/src/editor/panels/MaterialListPanel.tsx
// Material List Panel React component (Slice E3.8, SUBSPEC-D §2.4, §5.7, SUBSPEC-G §6.4).
// Displays material counts with mode toggle (Effective Composite vs Per-Placement),
// search filter, sorting, stack/shulker conversions, row hover, and CSV/JSON export.

import React, { useState, useEffect, useCallback } from 'react';
import {
  DEFAULT_CHUNK_BUDGET_LIMITS,
  type MaterialListController,
  type MaterialListMode,
  type SortOrder,
  type MaterialItem,
  type ChunkBudgetRow,
} from './panels-controller.ts';

export interface MaterialListPanelProps {
  controller: MaterialListController;
  placements?: Array<{ id: string; name: string }>;
  onHoverBlock?: (blockId: string | null) => void;
  className?: string;
}

export function MaterialListPanel({
  controller,
  placements,
  onHoverBlock,
  className,
}: MaterialListPanelProps): React.ReactElement {
  const [, setTick] = useState(0);
  const [copyFeedback, setCopyFeedback] = useState<'csv' | 'json' | null>(null);
  const [activeTab, setActiveTab] = useState<'blocks' | 'chunk-budget'>('blocks');
  const [tripwireLimit, setTripwireLimit] = useState<number>(DEFAULT_CHUNK_BUDGET_LIMITS.tripwires);

  const forceUpdate = useCallback(() => {
    setTick((t) => t + 1);
  }, []);

  useEffect(() => {
    controller.setActive(true);
    const unsub = controller.subscribe(forceUpdate);
    void controller.refresh();
    return () => {
      controller.setActive(false);
      unsub();
    };
  }, [controller, forceUpdate]);

  const mode = controller.getMode();
  const placementId = controller.getPlacementId();
  const searchQuery = controller.getSearchQuery();
  const sortOrder = controller.getSortOrder();
  const items = controller.getFilteredItems();
  const totalFilteredBlocks = controller.getTotalFilteredBlocks();
  const totalBlocks = controller.getTotalBlocks();
  const totalTypes = controller.getTotalTypes();
  const chunkBudget = activeTab === 'chunk-budget'
    ? controller.getChunkBudgets({ tripwires: tripwireLimit })
    : null;

  const handleCopyCsv = async () => {
    const csv = controller.toCsv();
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(csv);
      }
      setCopyFeedback('csv');
      setTimeout(() => setCopyFeedback(null), 2000);
    } catch (err) {
      console.error('Failed to copy CSV:', err);
    }
  };

  const handleCopyJson = async () => {
    const json = controller.toJson();
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(json);
      }
      setCopyFeedback('json');
      setTimeout(() => setCopyFeedback(null), 2000);
    } catch (err) {
      console.error('Failed to copy JSON:', err);
    }
  };

  return (
    <div
      className={`material-list-panel ${className ?? ''}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        width: '100%',
        backgroundColor: 'var(--color-bg-secondary, var(--ink-850))',
        color: 'var(--color-text-primary, var(--text))',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: '13px',
        boxSizing: 'border-box',
        overflow: 'hidden',
      }}
    >
      {/* ── Top Header Toolbar ── */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 12px',
          backgroundColor: 'var(--color-bg-tertiary, var(--ink-700))',
          borderBottom: '1px solid var(--color-border-subtle, var(--line-strong))',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        {/* Left: Tab toggle, Mode toggle & Placement selector */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600, fontSize: '13px' }}>Materials</span>

          {/* Blocks | Chunk Budget Tab Toggle */}
          <div
            role="tablist"
            aria-label="Materials View"
            style={{
              display: 'flex',
              backgroundColor: 'var(--ink-850)',
              borderRadius: '4px',
              padding: '2px',
              border: '1px solid var(--line-strong)',
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'blocks'}
              onClick={() => setActiveTab('blocks')}
              style={{
                padding: '3px 10px',
                borderRadius: '3px',
                border: 'none',
                backgroundColor: activeTab === 'blocks' ? 'var(--signal)' : 'transparent',
                color: activeTab === 'blocks' ? 'var(--ink-900)' : 'var(--text-dim)',
                fontWeight: activeTab === 'blocks' ? 600 : 400,
                fontSize: '11px',
                cursor: 'pointer',
              }}
            >
              Blocks
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'chunk-budget'}
              onClick={() => setActiveTab('chunk-budget')}
              style={{
                padding: '3px 10px',
                borderRadius: '3px',
                border: 'none',
                backgroundColor: activeTab === 'chunk-budget' ? 'var(--signal)' : 'transparent',
                color: activeTab === 'chunk-budget' ? 'var(--ink-900)' : 'var(--text-dim)',
                fontWeight: activeTab === 'chunk-budget' ? 600 : 400,
                fontSize: '11px',
                cursor: 'pointer',
              }}
            >
              Chunk Budget
            </button>
          </div>

          {activeTab === 'blocks' && (
            <>
              {/* Mode Toggle */}
              <div style={{ display: 'flex', backgroundColor: 'var(--ink-850)', borderRadius: '4px', padding: '2px' }}>
                <button
                  type="button"
                  onClick={() => void controller.setMode('effective')}
                  style={{
                    padding: '3px 10px',
                    borderRadius: '3px',
                    border: 'none',
                    backgroundColor: mode === 'effective' ? 'var(--signal)' : 'transparent',
                    color: mode === 'effective' ? 'var(--text)' : 'var(--text-dim)',
                    fontWeight: mode === 'effective' ? 600 : 400,
                    fontSize: '11px',
                    cursor: 'pointer',
                  }}
                >
                  Effective Composite
                </button>
                <button
                  type="button"
                  onClick={() => void controller.setMode('perPlacement')}
                  style={{
                    padding: '3px 10px',
                    borderRadius: '3px',
                    border: 'none',
                    backgroundColor: mode === 'perPlacement' ? 'var(--signal)' : 'transparent',
                    color: mode === 'perPlacement' ? 'var(--text)' : 'var(--text-dim)',
                    fontWeight: mode === 'perPlacement' ? 600 : 400,
                    fontSize: '11px',
                    cursor: 'pointer',
                  }}
                >
                  Per-Placement
                </button>
              </div>

              {/* Placement selector dropdown when in perPlacement mode */}
              {mode === 'perPlacement' && placements && placements.length > 0 && (
                <select
                  value={placementId ?? ''}
                  onChange={(e) => void controller.setPlacementId(e.target.value ? e.target.value : undefined)}
                  style={{
                    padding: '3px 8px',
                    backgroundColor: 'var(--ink-700)',
                    color: 'var(--text)',
                    border: '1px solid var(--line-strong)',
                    borderRadius: '4px',
                    fontSize: '11px',
                  }}
                >
                  <option value="">All Placements</option>
                  {placements.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}

              {/* Summary Badge */}
              <span
                style={{
                  padding: '2px 8px',
                  borderRadius: '4px',
                  fontSize: '11px',
                  backgroundColor: 'color-mix(in srgb, var(--signal) 15%, transparent)',
                  color: 'var(--signal)',
                  border: '1px solid var(--signal)',
                }}
              >
                {totalBlocks} Blocks ({totalTypes} Types)
              </span>
            </>
          )}
        </div>

        {/* Right: Export buttons */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <button
            type="button"
            onClick={() => void handleCopyCsv()}
            style={{
              padding: '4px 10px',
              backgroundColor: copyFeedback === 'csv' ? 'var(--ok)' : 'var(--ink-700)',
              color: 'var(--text)',
              border: '1px solid var(--line-strong)',
              borderRadius: '4px',
              fontSize: '11px',
              fontWeight: 500,
              cursor: 'pointer',
              transition: 'background-color 0.15s ease',
            }}
          >
            {copyFeedback === 'csv' ? '✓ Copied CSV' : 'Copy CSV'}
          </button>

          <button
            type="button"
            onClick={() => void handleCopyJson()}
            style={{
              padding: '4px 10px',
              backgroundColor: copyFeedback === 'json' ? 'var(--ok)' : 'var(--ink-700)',
              color: 'var(--text)',
              border: '1px solid var(--line-strong)',
              borderRadius: '4px',
              fontSize: '11px',
              fontWeight: 500,
              cursor: 'pointer',
              transition: 'background-color 0.15s ease',
            }}
          >
            {copyFeedback === 'json' ? '✓ Copied JSON' : 'Copy JSON'}
          </button>
        </div>
      </header>

      {activeTab === 'chunk-budget' && chunkBudget ? (
        <>
          {/* ── Chunk Budget Sub-toolbar ── */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '6px 12px',
              backgroundColor: 'var(--ink-800)',
              borderBottom: '1px solid var(--ink-700)',
              fontSize: '12px',
              gap: '12px',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <label
                htmlFor="ese-tripwire-limit"
                style={{ color: 'var(--text-dim)', fontSize: '11px', fontWeight: 500 }}
              >
                Tripwire Limit:
              </label>
              <input
                id="ese-tripwire-limit"
                type="number"
                min={0}
                value={tripwireLimit}
                onChange={(e) => {
                  const val = Math.max(0, Math.floor(Number(e.target.value) || 0));
                  setTripwireLimit(val);
                }}
                style={{
                  width: '60px',
                  padding: '3px 6px',
                  backgroundColor: 'var(--ink-850)',
                  border: '1px solid var(--line-strong)',
                  borderRadius: '4px',
                  color: 'var(--text)',
                  fontSize: '11px',
                  fontFamily: 'monospace',
                }}
              />
              <span style={{ fontSize: '11px', color: 'var(--text-faint)' }}>
                (16×16 world chunks)
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span
                style={{
                  padding: '2px 8px',
                  borderRadius: '4px',
                  fontSize: '11px',
                  backgroundColor: 'var(--ink-850)',
                  border: '1px solid var(--line-strong)',
                  color: 'var(--text-dim)',
                }}
              >
                {chunkBudget.totalChunks} Chunks
              </span>
              <span
                style={{
                  padding: '2px 8px',
                  borderRadius: '4px',
                  fontSize: '11px',
                  fontWeight: 600,
                  backgroundColor:
                    chunkBudget.violatingChunks.length > 0
                      ? 'color-mix(in srgb, var(--danger) 18%, transparent)'
                      : 'color-mix(in srgb, var(--ok) 15%, transparent)',
                  border:
                    chunkBudget.violatingChunks.length > 0
                      ? '1px solid var(--danger)'
                      : '1px solid var(--ok)',
                  color: chunkBudget.violatingChunks.length > 0 ? 'var(--danger)' : 'var(--ok)',
                }}
              >
                {chunkBudget.violatingChunks.length > 0
                  ? `${chunkBudget.violatingChunks.length} Over Limit`
                  : 'All Within Limit'}
              </span>
            </div>
          </div>

          {/* ── Chunk Budget Table ── */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '0 12px 12px 12px' }}>
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                fontSize: '12px',
                textAlign: 'left',
              }}
            >
              <thead>
                <tr
                  style={{
                    position: 'sticky',
                    top: 0,
                    backgroundColor: 'var(--color-bg-secondary, var(--ink-850))',
                    borderBottom: '1px solid var(--line-strong)',
                    color: 'var(--text-dim)',
                    fontSize: '11px',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                    zIndex: 1,
                  }}
                >
                  <th style={{ padding: '8px 6px' }}>Chunk (cx, cz)</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>Tripwires</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>Dispensers</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>Hoppers</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>Pistons</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>Observers</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>Containers</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {chunkBudget.chunks.length === 0 ? (
                  <tr>
                    <td
                      colSpan={8}
                      style={{
                        padding: '32px 16px',
                        textAlign: 'center',
                        color: 'var(--text-faint)',
                      }}
                    >
                      No visible chunks found in current project.
                    </td>
                  </tr>
                ) : (
                  chunkBudget.chunks.map((row: ChunkBudgetRow) => {
                    const isOver = row.violations.length > 0;
                    const lim = chunkBudget.limits;
                    return (
                      <tr
                        key={`${row.chunkX},${row.chunkZ}`}
                        style={{
                          borderBottom: '1px solid var(--line)',
                          backgroundColor: isOver
                            ? 'color-mix(in srgb, var(--danger) 14%, transparent)'
                            : 'transparent',
                        }}
                      >
                        <td
                          style={{
                            padding: '6px 6px',
                            fontFamily: 'monospace',
                            fontWeight: 600,
                            color: isOver ? 'var(--danger)' : 'var(--signal)',
                          }}
                          title={`World X:[${row.chunkX * 16}..${row.chunkX * 16 + 15}], Z:[${row.chunkZ * 16}..${row.chunkZ * 16 + 15}]`}
                        >
                          ({row.chunkX}, {row.chunkZ})
                        </td>
                        <td
                          style={{
                            padding: '6px 6px',
                            textAlign: 'right',
                            fontWeight: row.tripwires > lim.tripwires ? 700 : 400,
                            color: row.tripwires > lim.tripwires ? 'var(--danger)' : 'var(--text)',
                          }}
                        >
                          {row.tripwires}
                        </td>
                        <td
                          style={{
                            padding: '6px 6px',
                            textAlign: 'right',
                            fontWeight: row.dispensers > lim.dispensers ? 700 : 400,
                            color: row.dispensers > lim.dispensers ? 'var(--danger)' : 'var(--text)',
                          }}
                        >
                          {row.dispensers}
                        </td>
                        <td
                          style={{
                            padding: '6px 6px',
                            textAlign: 'right',
                            fontWeight: row.hoppers > lim.hoppers ? 700 : 400,
                            color: row.hoppers > lim.hoppers ? 'var(--danger)' : 'var(--text)',
                          }}
                        >
                          {row.hoppers}
                        </td>
                        <td
                          style={{
                            padding: '6px 6px',
                            textAlign: 'right',
                            fontWeight: row.pistons > lim.pistons ? 700 : 400,
                            color: row.pistons > lim.pistons ? 'var(--danger)' : 'var(--text)',
                          }}
                        >
                          {row.pistons}
                        </td>
                        <td
                          style={{
                            padding: '6px 6px',
                            textAlign: 'right',
                            fontWeight: row.observers > lim.observers ? 700 : 400,
                            color: row.observers > lim.observers ? 'var(--danger)' : 'var(--text)',
                          }}
                        >
                          {row.observers}
                        </td>
                        <td
                          style={{
                            padding: '6px 6px',
                            textAlign: 'right',
                            fontWeight: row.containers > lim.containers ? 700 : 400,
                            color: row.containers > lim.containers ? 'var(--danger)' : 'var(--text)',
                          }}
                        >
                          {row.containers}
                        </td>
                        <td
                          style={{
                            padding: '6px 6px',
                            textAlign: 'right',
                            fontSize: '11px',
                            fontWeight: isOver ? 600 : 400,
                            color: isOver ? 'var(--danger)' : 'var(--ok)',
                          }}
                        >
                          {isOver ? row.violations.join(', ') : 'OK'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <>
          {/* ── Sub-toolbar: Search & Sort ── */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '6px 12px',
              backgroundColor: 'var(--ink-800)',
              borderBottom: '1px solid var(--ink-700)',
              fontSize: '12px',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            {/* Search input */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: 1, maxWidth: '320px' }}>
              <span style={{ color: 'var(--text-dim)' }}>🔍</span>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => controller.setSearchQuery(e.target.value)}
                placeholder="Filter blocks (e.g. stone)..."
                style={{
                  width: '100%',
                  padding: '4px 8px',
                  backgroundColor: 'var(--ink-700)',
                  border: '1px solid var(--line-strong)',
                  borderRadius: '4px',
                  color: 'var(--text)',
                  fontSize: '11px',
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => controller.setSearchQuery('')}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--text-dim)',
                    cursor: 'pointer',
                    fontSize: '12px',
                  }}
                >
                  ✕
                </button>
              )}
            </div>

            {/* Sort Selector */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ color: 'var(--text-dim)' }}>Sort by:</span>
              <select
                value={sortOrder}
                onChange={(e) => controller.setSortOrder(e.target.value as SortOrder)}
                style={{
                  padding: '3px 8px',
                  backgroundColor: 'var(--ink-700)',
                  color: 'var(--text)',
                  border: '1px solid var(--line-strong)',
                  borderRadius: '4px',
                  fontSize: '11px',
                }}
              >
                <option value="count-desc">Count (High to Low)</option>
                <option value="count-asc">Count (Low to High)</option>
                <option value="id-asc">Block Name (A-Z)</option>
              </select>
            </div>
          </div>

          {/* ── Material Table ── */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '0 12px 12px 12px' }}>
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                fontSize: '12px',
                textAlign: 'left',
              }}
            >
              <thead>
                <tr
                  style={{
                    position: 'sticky',
                    top: 0,
                    backgroundColor: 'var(--color-bg-secondary, var(--ink-850))',
                    borderBottom: '1px solid var(--line-strong)',
                    color: 'var(--text-dim)',
                    fontSize: '11px',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                    zIndex: 1,
                  }}
                >
                  <th style={{ padding: '8px 6px' }}>Block ID</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>Count</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>Stacks (64)</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>Shulker Boxes</th>
                  <th style={{ padding: '8px 6px', textAlign: 'right' }}>Share</th>
                </tr>
              </thead>
              <tbody>
                {items.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      style={{
                        padding: '32px 16px',
                        textAlign: 'center',
                        color: 'var(--text-faint)',
                      }}
                    >
                      {searchQuery ? `No blocks matching "${searchQuery}"` : 'No materials found in current selection.'}
                    </td>
                  </tr>
                ) : (
                  items.map((item: MaterialItem) => (
                    <tr
                      key={item.blockId}
                      onMouseEnter={() => onHoverBlock?.(item.blockId)}
                      onMouseLeave={() => onHoverBlock?.(null)}
                      style={{
                        borderBottom: '1px solid var(--line)',
                        cursor: 'default',
                        transition: 'background-color 0.1s ease',
                      }}
                      onMouseOver={(e) => {
                        e.currentTarget.style.backgroundColor = 'var(--ink-700)';
                      }}
                      onMouseOut={(e) => {
                        e.currentTarget.style.backgroundColor = 'transparent';
                      }}
                    >
                      {/* Block ID */}
                      <td style={{ padding: '6px 6px', fontFamily: 'monospace', color: 'var(--signal)' }}>
                        {item.blockId}
                      </td>

                      {/* Count */}
                      <td style={{ padding: '6px 6px', textAlign: 'right', fontWeight: 600, color: 'var(--text)' }}>
                        {item.count.toLocaleString()}
                      </td>

                      {/* Stacks */}
                      <td style={{ padding: '6px 6px', textAlign: 'right', color: 'var(--text)' }}>
                        {item.stacks > 0 ? (
                          <>
                            <span style={{ fontWeight: 500, color: 'var(--text)' }}>{item.stacks} st</span>
                            {item.remainder > 0 && <span style={{ color: 'var(--text-dim)' }}> + {item.remainder}</span>}
                          </>
                        ) : (
                          <span style={{ color: 'var(--text-dim)' }}>{item.remainder}</span>
                        )}
                      </td>

                      {/* Shulker Boxes (1728 blocks) */}
                      <td style={{ padding: '6px 6px', textAlign: 'right', color: 'var(--text-dim)' }}>
                        {item.shulkerBoxes >= 0.01 ? `${item.shulkerBoxes} SB` : '< 0.01 SB'}
                      </td>

                      {/* Percentage */}
                      <td style={{ padding: '6px 6px', textAlign: 'right', color: 'var(--text-dim)' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <div
                            style={{
                              width: '40px',
                              height: '4px',
                              backgroundColor: 'var(--line-strong)',
                              borderRadius: '2px',
                              overflow: 'hidden',
                            }}
                          >
                            <div
                              style={{
                                width: `${Math.min(100, item.percentage)}%`,
                                height: '100%',
                                backgroundColor: 'var(--signal)',
                              }}
                            />
                          </div>
                          <span style={{ minWidth: '42px', textAlign: 'right' }}>
                            {item.percentage.toFixed(1)}%
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
