// apps/web/src/editor/workflows/ShapeBuilderDialog.tsx
// Modal dialog for generating 3D geometric shapes via @easyschemedit/operations generateShape.

import React, { useState, useEffect } from 'react';
import type { Vec3i } from '@easyschemedit/domain';
import {
  generateShape,
  type EditorSession,
  type ShapeKind,
  type ShapeGenerationSpec,
} from '@easyschemedit/operations';

export interface ShapeBuilderDialogProps {
  session: EditorSession;
  isOpen: boolean;
  onClose: () => void;
  defaultCenter?: Vec3i;
  defaultBlockId?: string;
}

const SHAPE_KINDS: Array<{ kind: ShapeKind; label: string }> = [
  { kind: 'box', label: 'Box' },
  { kind: 'sphere', label: 'Sphere' },
  { kind: 'ellipsoid', label: 'Ellipsoid' },
  { kind: 'cylinder', label: 'Cylinder' },
  { kind: 'pyramid', label: 'Pyramid' },
  { kind: 'cone', label: 'Cone' },
  { kind: 'arch', label: 'Arch' },
  { kind: 'line', label: 'Line' },
  { kind: 'roof', label: 'Roof' },
  { kind: 'stairs', label: 'Stairs' },
  { kind: 'torus', label: 'Torus' },
];

export function ShapeBuilderDialog({
  session,
  isOpen,
  onClose,
  defaultCenter = [0, 64, 0],
  defaultBlockId = 'minecraft:stone_bricks',
}: ShapeBuilderDialogProps): React.ReactElement | null {
  const [kind, setKind] = useState<ShapeKind>('sphere');
  const [block, setBlock] = useState<string>(defaultBlockId);
  const [cx, setCx] = useState<number>(defaultCenter[0]);
  const [cy, setCy] = useState<number>(defaultCenter[1]);
  const [cz, setCz] = useState<number>(defaultCenter[2]);
  const [radius, setRadius] = useState<number>(5);
  const [height, setHeight] = useState<number>(8);
  const [hollow, setHollow] = useState<boolean>(false);
  const [createNewPlacement, setCreateNewPlacement] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setBlock(defaultBlockId || 'minecraft:stone_bricks');
      setCx(defaultCenter[0]);
      setCy(defaultCenter[1]);
      setCz(defaultCenter[2]);
      setErrorMessage(null);
    }
  }, [isOpen, defaultBlockId, defaultCenter]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleGenerate = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const center: Vec3i = [Math.trunc(cx || 0), Math.trunc(cy || 0), Math.trunc(cz || 0)];
    const r = Math.max(1, Math.trunc(radius || 1));
    const h = Math.max(1, Math.trunc(height || 1));
    const trimmedBlock = block.trim() || 'minecraft:stone_bricks';

    const spec: ShapeGenerationSpec = {
      kind,
      block: trimmedBlock,
      center,
      radius: r,
      height: h,
      hollow,
      createNewPlacement,
      placementName: `Shape: ${kind}`,
    };

    if (kind === 'box' || kind === 'roof') {
      spec.width = r * 2 + 1;
      spec.depth = r * 2 + 1;
    } else if (kind === 'arch') {
      spec.width = Math.max(3, r * 2 + 1);
      spec.depth = 3;
    } else if (kind === 'ellipsoid') {
      spec.radiusX = r;
      spec.radiusY = Math.max(1, Math.round(h / 2));
      spec.radiusZ = r;
    } else if (kind === 'line' || kind === 'stairs') {
      spec.from = center;
      spec.to = [center[0] + r, center[1] + h, center[2]];
      if (kind === 'stairs') spec.width = 3;
    } else if (kind === 'torus') {
      spec.innerRadius = Math.max(1, Math.min(r - 1, Math.floor(h / 3) || 2));
    }

    try {
      const res = generateShape(session, spec);
      if (!res.ok) {
        setErrorMessage(res.error ?? 'Failed to generate shape');
        return;
      }
      onClose();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to generate shape');
    }
  };

  return (
    <div
      role="dialog"
      aria-labelledby="shape-builder-title"
      aria-modal="true"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.65)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 9999,
        padding: '16px',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '440px',
          backgroundColor: 'var(--ink-850)',
          border: '1px solid var(--line-strong)',
          borderRadius: '8px',
          boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.55)',
          color: 'var(--text)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            backgroundColor: 'var(--ink-800)',
            borderBottom: '1px solid var(--line-strong)',
          }}
        >
          <h2 id="shape-builder-title" style={{ margin: 0, fontSize: '14px', fontWeight: 600 }}>
            3D Shape Builder
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close shape builder"
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--text-dim)',
              fontSize: '16px',
              cursor: 'pointer',
              padding: '2px 4px',
              lineHeight: 1,
            }}
          >
            ✕
          </button>
        </header>

        <form
          onSubmit={handleGenerate}
          style={{
            padding: '16px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            fontSize: '12px',
          }}
        >
          <label style={fieldLabelStyle}>
            <span>Shape Kind</span>
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as ShapeKind)}
              style={fieldInputStyle}
            >
              {SHAPE_KINDS.map((s) => (
                <option key={s.kind} value={s.kind}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>

          <label style={fieldLabelStyle}>
            <span>Block</span>
            <input
              type="text"
              value={block}
              onChange={(e) => setBlock(e.target.value)}
              placeholder="minecraft:stone_bricks"
              style={{ ...fieldInputStyle, fontFamily: 'monospace' }}
            />
          </label>

          <div style={fieldLabelStyle}>
            <span>Center [X, Y, Z]</span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
              <input
                type="number"
                aria-label="Center X"
                value={cx}
                onChange={(e) => setCx(Number(e.target.value) || 0)}
                style={{ ...fieldInputStyle, fontFamily: 'monospace' }}
              />
              <input
                type="number"
                aria-label="Center Y"
                value={cy}
                onChange={(e) => setCy(Number(e.target.value) || 0)}
                style={{ ...fieldInputStyle, fontFamily: 'monospace' }}
              />
              <input
                type="number"
                aria-label="Center Z"
                value={cz}
                onChange={(e) => setCz(Number(e.target.value) || 0)}
                style={{ ...fieldInputStyle, fontFamily: 'monospace' }}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
            <label style={fieldLabelStyle}>
              <span>Radius</span>
              <input
                type="number"
                min={1}
                max={128}
                value={radius}
                onChange={(e) => setRadius(Math.max(1, Number(e.target.value) || 1))}
                style={{ ...fieldInputStyle, fontFamily: 'monospace' }}
              />
            </label>

            <label style={fieldLabelStyle}>
              <span>Height</span>
              <input
                type="number"
                min={1}
                max={256}
                value={height}
                onChange={(e) => setHeight(Math.max(1, Number(e.target.value) || 1))}
                style={{ ...fieldInputStyle, fontFamily: 'monospace' }}
              />
            </label>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: '2px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', color: 'var(--text-dim)' }}>
              <input
                type="checkbox"
                checked={hollow}
                onChange={(e) => setHollow(e.target.checked)}
                style={{ accentColor: 'var(--signal)' }}
              />
              <span>Hollow</span>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', color: 'var(--text-dim)' }}>
              <input
                type="checkbox"
                checked={createNewPlacement}
                onChange={(e) => setCreateNewPlacement(e.target.checked)}
                style={{ accentColor: 'var(--signal)' }}
              />
              <span>New placement</span>
            </label>
          </div>

          {errorMessage && (
            <div
              style={{
                padding: '8px 10px',
                backgroundColor: 'color-mix(in srgb, var(--danger) 15%, transparent)',
                border: '1px solid var(--danger)',
                borderRadius: '4px',
                color: 'var(--danger)',
                fontSize: '11px',
              }}
            >
              {errorMessage}
            </div>
          )}

          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: '8px',
              paddingTop: '8px',
              borderTop: '1px solid var(--line-strong)',
            }}
          >
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '6px 12px',
                backgroundColor: 'var(--ink-800)',
                border: '1px solid var(--line-strong)',
                borderRadius: '4px',
                color: 'var(--text-dim)',
                fontSize: '12px',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              style={{
                padding: '6px 14px',
                backgroundColor: 'var(--signal)',
                border: 'none',
                borderRadius: '4px',
                color: 'var(--ink-900)',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Generate
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

const fieldLabelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  color: 'var(--text-dim)',
  fontSize: '11px',
  fontWeight: 500,
};

const fieldInputStyle: React.CSSProperties = {
  width: '100%',
  padding: '6px 8px',
  backgroundColor: 'var(--ink-900)',
  border: '1px solid var(--line-strong)',
  borderRadius: '4px',
  color: 'var(--text)',
  fontSize: '12px',
  outline: 'none',
};
