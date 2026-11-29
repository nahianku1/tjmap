'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link2, Pencil, Scissors, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface MapContextMenuTarget {
  kind: 'tj' | 'olt' | 'onu' | 'link';
  id: string;
  /** Client coordinates of the right-click that opened the menu. */
  x: number;
  y: number;
}

interface MapContextMenuProps {
  target: MapContextMenuTarget | null;
  /** Heading for the clicked item, e.g. its code or fibre ID. */
  label: string | null;
  muted?: string | null;
  onEdit: () => void;
  onDelete: () => void;
  /** Cables only: marks the span cut. Omitted for joints, cabinets and ONUs. */
  onCut?: (() => void) | null;
  /** Cables only: a cut span joins instead of cutting. */
  onJoin?: (() => void) | null;
  onClose: () => void;
}

const EDGE_PADDING = 8;

export function MapContextMenu({
  target,
  label,
  muted,
  onEdit,
  onDelete,
  onCut,
  onJoin,
  onClose,
}: MapContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  // Clamp to the viewport so a right-click near an edge still shows the menu.
  useLayoutEffect(() => {
    if (!target) {
      setPosition(null);
      return;
    }
    const width = menuRef.current?.offsetWidth ?? 196;
    const height = menuRef.current?.offsetHeight ?? 168;
    setPosition({
      left: Math.max(EDGE_PADDING, Math.min(target.x + 4, window.innerWidth - width - EDGE_PADDING)),
      top: Math.max(EDGE_PADDING, Math.min(target.y + 4, window.innerHeight - height - EDGE_PADDING)),
    });
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', onClose);
    // The menu is pinned to a screen point, so panning or zooming the map (or
    // scrolling the page) would leave it floating over the wrong spot.
    window.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('scroll', onClose, true);
    };
  }, [target, onClose]);

  if (!target) return null;

  const run = (action: () => void) => {
    onClose();
    action();
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={label ? `${label} actions` : 'Map actions'}
      style={{ left: position?.left ?? target.x, top: position?.top ?? target.y }}
      className="fixed z-[70] w-[196px] overflow-hidden rounded-xl border border-white/70 bg-white/95 p-1.5 text-sm shadow-[0_24px_60px_-24px_rgba(15,23,42,0.55)] backdrop-blur-2xl dark:border-white/10 dark:bg-[#0c1220]/95"
    >
      <div className="px-2.5 pb-1.5 pt-1">
        <p className="truncate text-[11px] font-semibold tracking-tight text-foreground">
          {label ?? 'Selection'}
        </p>
        {muted ? <p className="truncate text-[10px] text-muted-foreground">{muted}</p> : null}
      </div>
      <div className="my-1 h-px bg-border/60" />
      <button
        type="button"
        role="menuitem"
        onClick={() => run(onEdit)}
        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
      >
        <Pencil className="size-3.5 shrink-0 text-muted-foreground" />
        Edit
      </button>
      {onCut ? (
        <button
          type="button"
          role="menuitem"
          onClick={() => run(onCut)}
          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
        >
          <Scissors className="size-3.5 shrink-0 text-rose-500" />
          Cut link
        </button>
      ) : null}
      {onJoin ? (
        <button
          type="button"
          role="menuitem"
          onClick={() => run(onJoin)}
          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
        >
          <Link2 className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          Join link
        </button>
      ) : null}
      <button
        type="button"
        role="menuitem"
        onClick={() => run(onDelete)}
        className={cn(
          'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition',
          'text-rose-600 hover:bg-rose-500/10 focus-visible:bg-rose-500/10 focus-visible:outline-none dark:text-rose-400',
        )}
      >
        <Trash2 className="size-3.5 shrink-0" />
        Delete
      </button>
    </div>
  );
}
