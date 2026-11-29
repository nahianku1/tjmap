'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  Box,
  Cable,
  CheckCircle2,
  Gauge,
  Layers,
  Link2,
  Loader2,
  MapPin,
  Plus,
  Radio,
  Scissors,
  Sparkles,
  Split,
  Trash2,
  TriangleAlert,
  Unlink,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { CoreEditor } from './core-editor';
import { api, ApiError } from '@/lib/api';
import type {
  Area,
  Core,
  CoreStatus,
  CutRepairStatus,
  CutSeverity,
  FibreLink,
  Olt,
  SubArea,
  Tj,
  TjInput,
  TjType,
  UserFibre,
  UserFibreCore,
} from '@/lib/types';
import {
  assessOpticalPower,
  calculateOutputPower,
  getSplitterLossDb,
  SPLITTER_RATIO_PRESETS,
  SplitRatio,
} from '@/lib/optical';
import {
  findLinkedFibreId,
  findUpstreamPower,
  getTjInputCoreLabel,
} from '@/lib/core-power';
import { SubAreaDialog } from '@/components/directory/sub-area-dialog';
import { TjFrontPanel } from '@/components/tj/tj-front-panel';
import { cn, coordinateText } from '@/lib/utils';
import {
  displayCoreLabel,
  plainColourLabel,
  resolveTubeSizes,
  splitterLegBase,
  splitterLegLabel,
  tiaCoreColor,
  tiaCoreLabel,
  tiaCoreName,
  tubeColor,
  tubeName,
} from '@/lib/fibre-cores';

interface TjFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial?: Tj | null;
  draftPoint?: { lat: number; lng: number } | null;
  draftAddress?: string | null;
  defaultAreaId?: string | null;
  createTjType?: 'box' | 'cut' | null;
  prefillCores?: Core[] | null;
  prefillFibreId?: string | null;
  /** Devices on this map, used to read upstream optical power through the links. */
  tjs: Tj[];
  olts: Olt[];
  links: FibreLink[];
  /** Called after the joint is re-patched onto another cable core. */
  onLinksChanged?: () => void | Promise<void>;
  onSaved: (tj: Tj, mode: 'create' | 'update') => void;
}

// ─── TJ auto-generation helpers ─────────────────────────────────────────────

function tjCodePrefixFromNames(areaName: string, subAreaName: string): string {
  const areaChars = areaName
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 3);
  const subChars = subAreaName
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 3);
  if (areaChars && subChars) return `${areaChars}_${subChars}`;
  return areaChars || subChars || 'TJ';
}

function nextAutoTjCode(areaName: string, subAreaName: string, existingTjs: Tj[]): string {
  const prefix = tjCodePrefixFromNames(areaName, subAreaName);
  const taken = new Set(existingTjs.map((tj) => tj.code.trim().toLowerCase()));
  let n = 1;
  while (taken.has(`tj-${prefix.toLowerCase()}-${n}`)) n += 1;
  return `TJ-${prefix}-${n}`;
}

function nextAutoTjName(areaName: string, subAreaName: string, existingTjs: Tj[]): string {
  const combined = [areaName, subAreaName].filter(Boolean).join(' ').trim();
  if (!combined) return '';
  const base = `${combined} TJ`.slice(0, 80);
  const taken = new Set(existingTjs.map((tj) => (tj.name ?? '').trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let n = 2;
  for (;;) {
    const suffix = ` ${n}`;
    const candidate = `${base.slice(0, Math.max(2, 80 - suffix.length))}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
    n += 1;
  }
}

// ─────────────────────────────────────────────────────────────────────────────

const RATIO_SELECT_ITEMS: { value: SplitRatio; label: string }[] = [
  { value: '1:2', label: '1:2 PLC (~3.6 dB loss)' },
  { value: '1:4', label: '1:4 PLC (~7.2 dB loss)' },
  { value: '1:8', label: '1:8 PLC (~10.5 dB loss)' },
  { value: '1:16', label: '1:16 PLC (~13.8 dB loss)' },
  { value: '1:32', label: '1:32 PLC (~17.1 dB loss)' },
  { value: '1:64', label: '1:64 PLC (~20.5 dB loss)' },
  { value: '50:50', label: '50:50 Coupler (~3.5 dB)' },
  { value: '80:20', label: '80:20 Coupler (Drop: 7.5 dB)' },
  { value: '70:30', label: '70:30 Coupler (Drop: 5.8 dB)' },
  { value: '90:10', label: '90:10 Coupler (Drop: 10.6 dB)' },
];

function generateUserFibreCores(count: number): UserFibreCore[] {
  const safeCount = Math.min(48, Math.max(1, count));
  return Array.from({ length: safeCount }, (_, i) => ({
    coreIndex: i + 1,
    label: tiaCoreLabel(i + 1),
    color: tiaCoreColor(i + 1),
    status: 'free' as CoreStatus,
    connectedToOutputCore: false,
  }));
}

/**
 * One extra splitter leg's stored label, re-addressed under its own splitter's
 * prefix. Newer rows already store `S2:Blue` and keep it (round suffixes like
 * `S2:Blue 2` are meaningful); legacy rows holding a plain colour or the old
 * `S#-L#` token fall back to this splitter's own colour at the leg's position.
 */
function normaliseExtraLegLabel(
  ordinal: number,
  stored: string | null | undefined,
  position: number,
): string {
  const raw = (stored ?? '').trim();
  if (/^S\d+:.+$/.test(raw)) return splitterLegLabel(ordinal, splitterLegBase(raw));
  const legacy =
    /^(?:Blue|Orange|Green|Brown|Slate|White|Red|Black|Yellow|Violet|Rose|Aqua)\s+\d+$/i.test(
      raw,
    ) || /^S\d+-L\d+$/i.test(raw);
  return splitterLegLabel(ordinal, legacy ? tiaCoreName(position + 1) : raw);
}

/** True while a cable link owns this strand, which is what keeps it in use. */
function coreOwnedByLink(core: Core): boolean {
  return Boolean(core.connectedLinkId);
}

/** Keep spare input cores while ensuring every splitter feed exists. */
function inputCoresForFeeds(cores: Core[], feeds: string[]): Core[] {
  const normalisedFeeds = feeds.map((label, index) => label.trim() || `S${index + 1}`);
  const unique = normalisedFeeds.filter((label, index) => normalisedFeeds.indexOf(label) === index);
  const feedLabels = new Set(unique);
  const seen = new Set<string>();
  const result: Core[] = [];

  for (const core of cores) {
    if (seen.has(core.label)) continue;
    seen.add(core.label);
    result.push(
      feedLabels.has(core.label)
        ? {
            ...core,
            count: 1,
            status: coreOwnedByLink(core) ? ('in_use' as const) : ('free' as const),
          }
        : { ...core, count: 1 },
    );
  }

  unique.forEach((label, index) => {
    if (seen.has(label)) return;
    seen.add(label);
    result.push({
      label,
      color: tiaCoreColor(index + 1),
      count: 1,
      status: 'free',
    });
  });

  return result;
}

/**
 * A splitter joint carries only its feed strands: S1 for the first splitter,
 * S2, S3 … for the extras. Cores of the incoming cable that feed no splitter
 * stay on the cable and are not kept on the joint.
 */
function splitterFeedCores(feeds: string[], previous: Core[] = []): Core[] {
  const labels = feeds
    .map((label, index) => label.trim() || `S${index + 1}`)
    .filter((label, index, all) => all.indexOf(label) === index);
  return labels.map((label) => {
    const existing = previous.find((core) => core.label === label);
    // Feed strands are addressed by splitter order and have no colour of their
    // own, so they never show a colour swatch next to their name.
    if (!existing) {
      return { label, color: '', count: 1, status: 'free' as const };
    }
    return {
      ...existing,
      color: '',
      count: 1,
      status: coreOwnedByLink(existing) ? ('in_use' as const) : ('free' as const),
    };
  });
}

/**
 * Splitter feeds are addressed by splitter order (S1, S2 …), never by a TIA
 * colour: legs already use the plain colour names, so a colour feed would share
 * its label with the first leg and make both look in use at once.
 */
function nextFeedLabel(usedLabels: string[]): string {
  const used = new Set(usedLabels.map((label) => label.trim()));
  let ordinal = 1;
  while (used.has(`S${ordinal}`)) ordinal += 1;
  return `S${ordinal}`;
}

/**
 * The drop cables patched to one output core. Shared by every splitter's output
 * core so each leg — primary or extra — offers the same attach/join controls.
 */
function AttachedUserFibres({
  fibres,
  outputCoreDisplayName,
  onAttach,
  onRemoveFibre,
  onUpdateFibre,
  onUpdateCoreCount,
  onUpdateCore,
  onConnectCore,
  onDisconnectCore,
}: {
  fibres: UserFibre[];
  outputCoreDisplayName: string;
  onAttach: () => void;
  onRemoveFibre: (userFibreId: string) => void;
  onUpdateFibre: (userFibreId: string, patch: Partial<UserFibre>) => void;
  onUpdateCoreCount: (userFibreId: string, count: number) => void;
  onUpdateCore: (userFibreId: string, coreIndex: number, patch: Partial<UserFibreCore>) => void;
  onConnectCore: (userFibreId: string, coreIndex: number) => void;
  onDisconnectCore: (userFibreId: string, coreIndex: number) => void;
}) {
  if (fibres.length === 0) {
    return (
      <div className="flex items-center justify-between rounded-xl border border-dashed border-border/70 bg-muted/20 px-3 py-2 text-[11px]">
        <span className="text-muted-foreground text-[10.5px]">
          No user fibre connected to this output core.
        </span>
        <button
          type="button"
          onClick={onAttach}
          className="inline-flex items-center gap-1 font-semibold text-primary hover:underline text-[11px]"
        >
          <Cable className="size-3" />
          + Attach User Fibre
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-2.5 pt-1 border-t border-border/40">
      <div className="flex items-center justify-between text-[10.5px]">
        <span className="font-semibold text-muted-foreground flex items-center gap-1.5">
          <Cable className="size-3 text-sky-500" />
          Attached User Fibre ({fibres.length})
        </span>
        <span className="text-[10px] text-muted-foreground">
          Join a user core below to auto-change both core statuses to In Use
        </span>
      </div>

      {fibres.map((uf) => {
        const splicedCore = uf.cores.find((c) => c.connectedToOutputCore);
        const freeCoresCount = uf.cores.filter(
          (c) => !c.connectedToOutputCore,
        ).length;

        return (
          <div
            key={uf.id}
            className="rounded-xl border border-white/60 bg-white/70 p-2.5 space-y-2.5 dark:border-white/10 dark:bg-white/[0.03]"
          >
            {/* User Fibre Header */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-1 min-w-[180px]">
                <div className="grid size-7 place-items-center rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400 shrink-0">
                  <Cable className="size-3.5" />
                </div>

                <div className="flex items-center gap-1.5 flex-1">
                  <input
                    value={uf.label}
                    onChange={(e) => onUpdateFibre(uf.id, { label: e.target.value })}
                    placeholder="Drop Cable ID / Customer Name"
                    className="h-7 w-full rounded-md border border-border/60 bg-background/50 px-2 text-[11.5px] font-semibold outline-none focus:border-primary"
                  />
                </div>
              </div>

              {/* Core Count Configurator */}
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[10.5px] font-medium text-muted-foreground">
                  Core count:
                </span>
                <div className="flex items-center rounded-lg border border-border bg-background/60 p-0.5">
                  <button
                    type="button"
                    disabled={uf.coreCount <= 1}
                    onClick={() => onUpdateCoreCount(uf.id, uf.coreCount - 1)}
                    className="size-5 rounded flex items-center justify-center text-[11px] font-bold hover:bg-muted disabled:opacity-40"
                  >
                    -
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={48}
                    value={uf.coreCount}
                    onChange={(e) => onUpdateCoreCount(uf.id, Number(e.target.value))}
                    className="w-8 text-center bg-transparent font-mono text-[11px] font-semibold outline-none"
                  />
                  <button
                    type="button"
                    disabled={uf.coreCount >= 48}
                    onClick={() => onUpdateCoreCount(uf.id, uf.coreCount + 1)}
                    className="size-5 rounded flex items-center justify-center text-[11px] font-bold hover:bg-muted disabled:opacity-40"
                  >
                    +
                  </button>
                </div>

                {splicedCore ? (
                  <span className="rounded-md bg-sky-500/15 border border-sky-500/30 px-1.5 py-0.5 text-[9.5px] font-semibold text-sky-700 dark:text-sky-300">
                    ⚡ {displayCoreLabel(splicedCore.label, splicedCore.coreIndex)} Spliced
                  </span>
                ) : (
                  <span className="rounded-md bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                    {freeCoresCount} Cores Free
                  </span>
                )}

                <button
                  type="button"
                  onClick={() => onRemoveFibre(uf.id)}
                  className="grid size-6 place-items-center rounded-md text-muted-foreground/70 transition hover:bg-destructive/10 hover:text-destructive"
                  title="Remove this user fibre"
                >
                  <Trash2 className="size-3" />
                </button>
              </div>
            </div>

            {/* User Fibre Cores Grid */}
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {uf.cores.map((uCore) => {
                const isConnected = Boolean(uCore.connectedToOutputCore);

                return (
                  <div
                    key={`${uf.id}-${uCore.coreIndex}`}
                    className={cn(
                      'flex items-center justify-between gap-2 min-w-0 rounded-lg border p-1.5 transition-colors',
                      isConnected
                        ? 'border-sky-500/50 bg-sky-500/10 dark:border-sky-500/40 dark:bg-sky-500/15'
                        : 'border-border/60 bg-background/50 hover:bg-background/80',
                    )}
                  >
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      {/* Edit Core Color with Picker */}
                      <span
                        className="size-6 shrink-0 rounded-lg border border-white/80 shadow-sm dark:border-white/30"
                        style={{ backgroundColor: uCore.color }}
                        title={`Core colour for ${uCore.label}`}
                      />

                      <div className="flex flex-col min-w-0 gap-0.5">
                        <input
                          value={displayCoreLabel(uCore.label, uCore.coreIndex)}
                          onChange={(e) =>
                            onUpdateCore(uf.id, uCore.coreIndex, {
                              label: e.target.value,
                            })
                          }
                          placeholder={tiaCoreLabel(uCore.coreIndex)}
                          className="h-6 w-full rounded border border-transparent bg-transparent px-1 font-mono text-[11px] font-semibold outline-none transition focus:border-primary/40 focus:bg-background"
                          title="Click to rename core"
                        />

                        <span
                          className={cn(
                            'text-[9px] font-semibold rounded px-1 py-0.2',
                            isConnected
                              ? 'text-sky-600 dark:text-sky-400 bg-sky-500/15'
                              : 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/15',
                          )}
                        >
                          {isConnected ? 'In Use' : 'Free'}
                        </span>
                      </div>
                    </div>

                    {isConnected ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onDisconnectCore(uf.id, uCore.coreIndex)}
                        className="h-6 text-[10px] font-semibold px-2 border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 shrink-0"
                      >
                        <Unlink className="size-2.5 mr-1" />
                        Disconnect
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onConnectCore(uf.id, uCore.coreIndex)}
                        className="h-6 text-[10px] font-semibold px-2 border-sky-500/40 text-sky-600 dark:text-sky-400 hover:bg-sky-500/15 shrink-0"
                      >
                        <Link2 className="size-2.5 mr-1" />
                        Join with {outputCoreDisplayName}
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * One strand of a fibre cut: its TIA colour, its name and the Join toggle that
 * splices it. Shared by the flat strand list and by every tube of a multi-tube
 * cable, so both stay identical apart from their placement.
 */
function CutCoreRow({
  core,
  index,
  displayName,
  isJoined,
  onRename,
  onToggle,
}: {
  core: Core;
  index: number;
  displayName: string;
  isJoined: boolean;
  onRename: (label: string) => void;
  onToggle: () => void;
}) {
  const status = core.status ?? 'free';
  return (
    <div
      className={cn(
        'flex items-center gap-2 rounded-xl border p-2',
        isJoined
          ? 'border-emerald-500/35 bg-emerald-500/[0.06]'
          : status === 'damaged'
            ? 'border-rose-500/35 bg-rose-500/[0.05]'
            : 'border-white/60 bg-white/60 dark:border-white/10 dark:bg-white/[0.03]',
      )}
    >
      <span
        className="size-8 shrink-0 rounded-lg border border-white/70 shadow-inner dark:border-white/20"
        style={{ backgroundColor: core.color }}
        title="Core colour"
      />
      <Input
        value={displayName}
        onChange={(event) => onRename(event.target.value)}
        placeholder={tiaCoreLabel(index + 1)}
        className="h-8 min-w-0 flex-1 text-[12px]"
        aria-label={`Core ${displayName} name`}
      />
      <button
        type="button"
        onClick={onToggle}
        className={cn(
          'inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2.5 text-[10.5px] font-semibold transition',
          isJoined
            ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300'
            : 'border border-sky-500/30 bg-sky-500/10 text-sky-700 hover:bg-sky-500/20 dark:text-sky-300',
        )}
        title={isJoined ? 'Mark as not joined' : 'Join/splice this core'}
      >
        <Link2 className="size-3" />
        {isJoined ? 'Joined' : 'Join core'}
      </button>
    </div>
  );
}

/** An additional splitter in the same joint: one feed core, one ratio, many outputs. */
interface ExtraSplitter {
  id: string;
  inputCoreLabel: string;
  ratio: SplitRatio;
  outputs: Core[];
}

interface FormState {
  code: string;
  name: string;
  tjType: TjType;
  address: string;
  fibreId: string;
  lat: string;
  lng: string;
  notes: string;
  cores: Core[];
  outputCores: Core[];
  userFibres: UserFibre[];
  splitterEnabled: boolean;
  ratio: SplitRatio;
  inputCoreLabel: string;
  /** Extra splitters fitted alongside the primary one. */
  extraSplitters: ExtraSplitter[];
  // Fibre cut details
  isCut: boolean;
  cutReason: string;
  cutSeverity: CutSeverity;
  faultDistanceMeters: string;
  damagedCores: string;
  restoredCores: string;
  repairStatus: CutRepairStatus;
  restorationNotes: string;
  // PON power details
  oltId: string;
  ponPort: string;
  wavelength: string;
  areaId: string;
  subAreaId: string;
}

const EMPTY_FORM: FormState = {
  code: '',
  name: '',
  tjType: 'box',
  address: '',
  fibreId: '',
  lat: '',
  lng: '',
  notes: '',
  cores: [{ label: tiaCoreLabel(1), color: tiaCoreColor(1), count: 1, status: 'free' }],
  outputCores: [],
  userFibres: [],
  splitterEnabled: false,
  ratio: '1:8',
  inputCoreLabel: 'S1',
  extraSplitters: [],
  isCut: false,
  cutReason: '',
  cutSeverity: 'major',
  faultDistanceMeters: '1250',
  damagedCores: '12',
  restoredCores: '0',
  repairStatus: 'cut_unresolved',
  restorationNotes: '',
  oltId: 'none',
  ponPort: '',
  wavelength: '1490nm (GPON Downstream)',
  areaId: 'none',
  subAreaId: 'none',
};

export function TjFormDialog({
  open,
  onOpenChange,
  initial,
  draftPoint,
  draftAddress,
  defaultAreaId,
  createTjType,
  prefillCores,
  prefillFibreId,
  tjs,
  olts,
  links,
  onLinksChanged,
  onSaved,
}: TjFormDialogProps) {
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [areas, setAreas] = useState<Area[]>([]);
  const [subAreas, setSubAreas] = useState<SubArea[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [splitterError, setSplitterError] = useState<string | null>(null);
  const [subAreaFormOpen, setSubAreaFormOpen] = useState(false);
  // Output core moves are queued per splitter and applied with the save, so
  // cancelling the edit leaves the joint untouched.
  const [coreChange, setCoreChange] = useState<{
    scope: number;
    fromLabel: string;
    toLabel: string;
  } | null>(null);
  const [coreMoves, setCoreMoves] = useState<
    { scope: number; fromLabel: string; toLabel: string }[]
  >([]);
  // Auto-generation manual-override flags: when true the user has typed their
  // own value and the auto-generator stops overwriting the field.
  const [codeManual, setCodeManual] = useState(false);
  const [nameManual, setNameManual] = useState(false);
  const [addressManual, setAddressManual] = useState(false);
  const [addressLoading, setAddressLoading] = useState(false);
  // Keep a stable ref of the TJ list for uniqueness checks without causing
  // unnecessary effect re-runs (the array reference changes on every render).
  const tjsRef = { current: tjs };

  // Closing through Cancel, the X, the overlay or Escape discards the draft so
  // the next open rebuilds the form from the joint (or an empty one).
  useEffect(() => {
    if (open) return;
    setForm(EMPTY_FORM);
    setSaving(false);
    setError(null);
    setSplitterError(null);
    setSubAreaFormOpen(false);
    setCoreChange(null);
    setCoreMoves([]);
    setCodeManual(false);
    setNameManual(false);
    setAddressManual(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .areas()
      .then((list) => {
        if (!cancelled) setAreas(list);
      })
      .catch(() => {
        if (!cancelled) setAreas([]);
      });
    api
      .subAreas()
      .then((list) => {
        if (!cancelled) setSubAreas(list);
      })
      .catch(() => {
        if (!cancelled) setSubAreas([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSplitterError(null);
    setCoreChange(null);
    setCoreMoves([]);
    if (initial) {
      // Editing an existing TJ — lock all auto-generated fields so we don't
      // overwrite the operator's saved values.
      setCodeManual(true);
      setNameManual(true);
      setAddressManual(true);
      const tjType = initial.tjType ?? (initial.isCut ? 'cut' : 'box');
      const splitterEnabled = initial.splitter?.enabled ?? false;
      const baseCores =
        initial.cores?.length > 0
          ? initial.cores.map((c) => ({ ...c, count: 1, status: c.status ?? 'free' }))
          : EMPTY_FORM.cores;
      const primaryRatio = (initial.splitter?.ratio as SplitRatio) ?? '1:8';

      // A splitter joint keeps one strand per splitter, addressed S1, S2, S3 …
      // in splitter order. Older builds stored colour names (Blue) or the
      // cable's spare cores here; they collapse to the splitter feeds on open.

      const storedOutputs = (
        initial.outputCores && initial.outputCores.length > 0
          ? initial.outputCores
          : initial.splitter?.outputs ?? []
      ).map((core) => ({ ...core, count: 1, status: core.status ?? 'free' }));
      const outputCores =
        storedOutputs.length > 0
          ? storedOutputs
          : splitterEnabled
            ? generateSplitterOutputs(primaryRatio, null)
            : [];
      const feeds: string[] = [];
      const primaryFeed = splitterEnabled ? 'S1' : null;
      if (primaryFeed) feeds.push(primaryFeed);

      const extraSplitters = (initial.splitters ?? []).slice(1).map((extra, index) => {
        const ordinal = index + 2;
        const ratio = (extra.ratio as SplitRatio) ?? '1:8';
        const stored = (extra.outputs ?? []).map((core, outIndex) => {
          const label = normaliseExtraLegLabel(ordinal, core.label, outIndex);
          const reAddressed = label !== (core.label ?? '').trim();
          return {
            ...core,
            count: 1,
            label,
            // A leg moved onto its own splitter's label space no longer shares
            // marks with the same-named leg of another splitter: link ownership
            // follows the label, so stale in-use marks must not carry over.
            ...(reAddressed ? { status: 'free' as const, connectedLinkId: null } : {}),
          };
        });
        // A splitter always exposes its branches: regenerate missing legs.
        const outputs = stored.length > 0 ? stored : makeExtraOutputs(ratio, null, ordinal);
        // Extra splitters are numbered in order: S2, S3 …
        const inputCoreLabel = `S${ordinal}`;
        feeds.push(inputCoreLabel);
        return {
          id: `splitter-${index + 2}`,
          inputCoreLabel,
          ratio,
          outputs,
        };
      });
      setForm({
        code: initial.code,
        name: initial.name ?? '',
        tjType,
        address: initial.address ?? '',
        fibreId: initial.fibreId ?? '',
        lat: coordinateText(initial.lat),
        lng: coordinateText(initial.lng),
        notes: initial.notes ?? '',
        cores: splitterEnabled ? splitterFeedCores(feeds, baseCores) : baseCores,
        outputCores,
        userFibres: initial.userFibres ?? [],
        splitterEnabled,
        ratio: primaryRatio,
        inputCoreLabel: primaryFeed ?? feeds[0] ?? 'S1',
        extraSplitters,
        isCut: initial.isCut ?? tjType === 'cut',
        cutReason: initial.cutReason ?? '',
        cutSeverity: initial.cutSeverity ?? 'major',
        faultDistanceMeters: initial.cutData?.faultDistanceMeters
          ? String(initial.cutData.faultDistanceMeters)
          : '1250',
        damagedCores: initial.cutData?.damagedCores ? String(initial.cutData.damagedCores) : '12',
        restoredCores: initial.cutData?.restoredCores ? String(initial.cutData.restoredCores) : '0',
        repairStatus: initial.cutData?.repairStatus ?? 'cut_unresolved',
        restorationNotes: initial.cutData?.restorationNotes ?? '',
        oltId: initial.oltId ?? 'none',
        ponPort: initial.ponData?.ponPort ?? '',
        wavelength: initial.ponData?.wavelength ?? '1490nm (GPON Downstream)',
        areaId: initial.areaId ?? 'none',
        subAreaId: initial.subAreaId ?? 'none',
      });
    } else {
      // Creating a new TJ — allow auto-generation unless the map already
      // supplied a draft address (in that case address is considered "set").
      setCodeManual(false);
      setNameManual(false);
      setAddressManual(Boolean(draftAddress));
      const tjType: TjType = createTjType === 'cut' ? 'cut' : 'box';
      const prefill = prefillCores && prefillCores.length > 0 ? prefillCores : null;
      const damaged = prefill ? prefill.filter((c) => (c.status ?? 'damaged') === 'damaged').length : (tjType === 'cut' ? 12 : 0);
      const restored = prefill ? prefill.filter((c) => c.status === 'spliced' || c.status === 'in_use').length : 0;
      setForm({
        ...EMPTY_FORM,
        tjType,
        isCut: tjType === 'cut',
        lat: draftPoint ? coordinateText(draftPoint.lat) : '',
        lng: draftPoint ? coordinateText(draftPoint.lng) : '',
        address: draftAddress || '',
        name: draftAddress ? draftAddress.split(',')[0] : '',
        fibreId: prefillFibreId || '',
        // A cut keeps the cable's own strands (and their damaged/joined state)
        // as seeded, so the tube layout and the core counters stay in step.
        cores:
          prefill && tjType === 'cut'
            ? prefill.map((core) => ({ ...core, count: 1 }))
            : prefill
              ? inputCoresForFeeds(prefill, [prefill[0].label])
              : EMPTY_FORM.cores,
        damagedCores: String(damaged),
        restoredCores: String(restored),
        areaId: defaultAreaId ?? 'none',
        subAreaId: 'none',
      });
    }
  }, [open, initial, draftPoint, draftAddress, defaultAreaId, createTjType, prefillCores, prefillFibreId]);

  function patch(values: Partial<FormState>) {
    setForm((current) => ({ ...current, ...values }));
  }

  const areaSubAreas = subAreas.filter((subArea) => subArea.areaId === form.areaId);
  const activeArea = areas.find((area) => area.id === form.areaId) ?? null;

  /**
   * Tubes behind a fibre cut. A multi-tube cable is spliced tube by tube — every
   * tube carries its own Blue, Orange … strands — so the joint list follows the
   * cable's construction instead of one flat run of repeating colours. A
   * single-tube (standard core) cable keeps the flat list it always had.
   */
  const cutCable = useMemo(() => {
    const fibreId = form.fibreId.trim().toLowerCase();
    if (!fibreId) return null;
    const sameId = links.filter(
      (link) => (link.fibreId ?? '').trim().toLowerCase() === fibreId,
    );
    // A cut cable of this fibre ID is the one being repaired; after an exact
    // strand count, that wins. A size change on the joint must not drop the
    // layout, so any cable with the ID is still used.
    const count = form.cores.length;
    const hasCount = (link: FibreLink) => (link.cores?.length || link.coreCount || 0) === count;
    const isCut = (link: FibreLink) => link.status === 'cut';
    return (
      sameId.find((link) => isCut(link) && hasCount(link)) ??
      sameId.find(hasCount) ??
      sameId.find(isCut) ??
      sameId[0] ??
      null
    );
  }, [form.cores.length, form.fibreId, links]);

  /** Strand count of the cable behind this cut, 0 when the fibre ID is unknown. */
  const cutCableCoreCount = cutCable ? cutCable.cores?.length || cutCable.coreCount || 0 : 0;

  const cutTubeGroups = useMemo(() => {
    const count = form.cores.length;
    if (count === 0) return [];

    let sizes: number[] = [];
    if (cutCable) {
      sizes = resolveTubeSizes(cutCable.tubeSizes, count);
    } else {
      // No cable on this map carries that fibre ID — fall back to tube-prefixed
      // strand names (T1-1 …), which already say which tube each core sits in.
      const tubes = form.cores.map((core) => {
        const match = /^T(\d+)-/i.exec((core.label ?? '').trim());
        return match ? Number(match[1]) : 0;
      });
      if (tubes.every((tube) => tube > 0)) {
        const maxTube = Math.max(...tubes);
        sizes = Array.from(
          { length: maxTube },
          (_, index) => tubes.filter((tube) => tube === index + 1).length,
        );
      }
    }

    if (sizes.length <= 1) return [];
    const groups: { tube: number; size: number; strands: { core: Core; index: number }[] }[] = [];
    let start = 0;
    sizes.forEach((size, tubeIndex) => {
      if (start >= count) return;
      const end = Math.min(count, start + size);
      groups.push({
        tube: tubeIndex + 1,
        size: end - start,
        strands: form.cores
          .slice(start, end)
          .map((core, offset) => ({ core, index: start + offset })),
      });
      start = end;
    });
    return groups.length > 1 ? groups : [];
  }, [cutCable, form.cores]);

  /** Seeds the cut's strand list from the cable its fibre ID names. */
  function loadCutCoresFromCable() {
    if (!cutCable) return;
    const cores = (
      cutCable.cores?.length
        ? cutCable.cores
        : Array.from({ length: cutCable.coreCount || 0 }, (_, index) => ({
            label: tiaCoreLabel(index + 1),
            color: tiaCoreColor(index + 1),
          }))
    ).map((core, index) => ({
      label: core.label || tiaCoreLabel(index + 1),
      color: core.color || tiaCoreColor(index + 1),
      count: 1,
      status: 'damaged' as const,
    }));
    if (cores.length === 0) return;
    patch({ cores, damagedCores: String(cores.length), restoredCores: '0' });
  }

  /** Joins or un-joins one strand, keeping the cut's counters in step. */
  function toggleCutCore(index: number) {
    const current = form.cores[index];
    if (!current) return;
    const joined = current.status === 'spliced' || current.status === 'in_use';
    const nextCores = form.cores.map((core, position) =>
      position === index
        ? { ...core, status: (joined ? 'damaged' : 'spliced') as CoreStatus }
        : core,
    );
    const restored = nextCores.filter(
      (core) => core.status === 'spliced' || core.status === 'in_use',
    ).length;
    const damaged = nextCores.filter((core) => core.status === 'damaged').length;
    patch({
      cores: nextCores,
      restoredCores: String(restored),
      damagedCores: String(damaged),
      repairStatus:
        restored >= nextCores.length && nextCores.length > 0
          ? 'restored'
          : restored > 0
            ? 'splicing_in_progress'
            : form.repairStatus,
    });
  }

  function renameCutCore(index: number, label: string) {
    handleCoresChange(
      form.cores.map((core, position) => (position === index ? { ...core, label } : core)),
    );
  }
  const subAreaValue = areaSubAreas.some((subArea) => subArea.id === form.subAreaId)
    ? form.subAreaId
    : 'none';
  const activeSubArea = areaSubAreas.find((sa) => sa.id === subAreaValue) ?? null;
  const areaShort = activeArea?.name?.trim() || '';
  const subAreaShort = activeSubArea?.name?.trim() || '';

  // Auto-generate TJ code and site name when area / sub-area changes (new TJs only).
  useEffect(() => {
    if (!open || initial) return;
    if (!areaShort && !subAreaShort) return;
    if (!codeManual) {
      const nextCode = nextAutoTjCode(areaShort, subAreaShort, tjsRef.current);
      patch({ code: nextCode });
    }
    if (!nameManual) {
      const nextName = nextAutoTjName(areaShort, subAreaShort, tjsRef.current);
      patch({ name: nextName });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial, areaShort, subAreaShort, codeManual, nameManual]);

  // Reverse-geocode address from lat/lng (debounced 1.5 s, new TJs only).
  useEffect(() => {
    if (!open || initial || addressManual) return;
    const lat = Number(form.lat);
    const lng = Number(form.lng);
    if (!form.lat || !form.lng || !Number.isFinite(lat) || !Number.isFinite(lng)) return;

    setAddressLoading(true);
    const timer = setTimeout(() => {
      fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&accept-language=en`,
        { headers: { 'User-Agent': 'isp-tj-monitoring/1.0' } },
      )
        .then((res) => res.json())
        .then((data: { display_name?: string }) => {
          if (data.display_name) patch({ address: data.display_name });
        })
        .catch(() => {/* silently ignore geocoding errors */})
        .finally(() => setAddressLoading(false));
    }, 1500);

    return () => {
      clearTimeout(timer);
      setAddressLoading(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.lat, form.lng, open, initial, addressManual]);

  // Feed power is no longer entered per core. It is read from the upstream device
  // (OLT PON port or upstream splitter leg) through the link patched to the feed core.
  const linkedFeed = initial ? getTjInputCoreLabel(initial, links) : null;
  const powerCoreLabel = form.splitterEnabled
    ? form.inputCoreLabel || linkedFeed
    : linkedFeed;
  const upstreamPower = initial
    ? findUpstreamPower(initial.id, powerCoreLabel, tjs, olts, links)
    : null;
  const inputPowerNum = upstreamPower?.powerDbm ?? null;
  // The input cable is whatever links into the feed core; its fibre ID follows the link.
  const inputFibreId = initial
    ? findLinkedFibreId(initial.id, powerCoreLabel, links)
    : null;

  useEffect(() => {
    if (!inputFibreId) return;
    setForm((current) =>
      current.fibreId === inputFibreId ? current : { ...current, fibreId: inputFibreId },
    );
  }, [inputFibreId]);

  function upstreamPowerDbm(coreLabel: string | null): number | null {
    if (!initial || !coreLabel) return null;
    return findUpstreamPower(initial.id, coreLabel, tjs, olts, links)?.powerDbm ?? null;
  }

  const splitterLossDb = getSplitterLossDb(form.ratio, 0.2);
  const outputPowerDbm =
    inputPowerNum !== null
      ? calculateOutputPower(inputPowerNum, form.ratio, 0.2)
      : null;
  const powerAssessment = assessOpticalPower(outputPowerDbm);
  // Splitter feeds carry no colour and are addressed by splitter order: S1, S2 …
  const feedNames: Record<string, string> = {};
  if (form.splitterEnabled && form.inputCoreLabel) feedNames[form.inputCoreLabel] = 'S1';
  form.extraSplitters.forEach((extra, index) => {
    if (extra.inputCoreLabel) feedNames[extra.inputCoreLabel] = `S${index + 2}`;
  });
  const feedDisplayName = (label: string | null | undefined) =>
    label ? feedNames[label] ?? displayCoreLabel(label) : '';
  const changeSource = coreChange
    ? outputsForScope(coreChange.scope).find((core) => core.label === coreChange.fromLabel) ?? null
    : null;

  // Keep every splitter leg's stored power in step with the auto-derived output.
  useEffect(() => {
    if (!form.splitterEnabled) return;
    setForm((current) => {
      const unchanged = current.outputCores.every(
        (core) => (core.powerDbm ?? null) === outputPowerDbm,
      );
      if (unchanged) return current;
      return {
        ...current,
        outputCores: current.outputCores.map((core) => ({ ...core, powerDbm: outputPowerDbm })),
      };
    });
  }, [form.splitterEnabled, outputPowerDbm]);

  // Helper to generate optical output cores based on split ratio.
  // Legs always start at Blue and follow the TIA-598 colour sequence; past 12
  // legs the round suffix (`Blue 2`) keeps every leg of this splitter distinct.
  function generateSplitterOutputs(ratio: SplitRatio, power: number | null): Core[] {
    const preset = SPLITTER_RATIO_PRESETS[ratio];
    const count = Math.min(preset ? preset.outputsCount : 8, 32);
    return Array.from({ length: count }, (_value, index) => ({
      label: tiaCoreLabel(index + 1),
      color: tiaCoreColor(index + 1),
      count: 1,
      status: 'free' as const,
      powerDbm: power,
    }));
  }

  // Auto-generate splitter output cores based on current ratio
  function autoPopulateSplitterOutputs(ratioToUse?: SplitRatio) {
    const ratio = ratioToUse ?? form.ratio;
    const outputs = generateSplitterOutputs(ratio, outputPowerDbm);
    patch({ outputCores: outputs });
    toast.success(`Generated ${outputs.length} output cores for ${ratio} split.`);
    return outputs;
  }

  // Handle adding or removing optical splitter:
  // - Enabling: gives it one feed core that stays available for its link.
  // - Disabling: drops that feed core from the input list again.
  function handleToggleSplitter(enabled: boolean) {
    if (enabled) {
      const taken = form.extraSplitters.map((item) => item.inputCoreLabel);
      const legs =
        form.outputCores.length > 0
          ? form.outputCores
          : generateSplitterOutputs(form.ratio, null);
      // The primary splitter is S1 and every extra is S2, S3 …; a splitter joint
      // holds only those feed strands, so the cable's spare cores are dropped and
      // the feed is never left under a colour name like Blue.
      const feedLabel = 'S1';
      const updatedCores = splitterFeedCores([feedLabel, ...taken], form.cores);

      // Derive initial output power from the power arriving on that core's link
      const feedPower = upstreamPowerDbm(feedLabel);
      const initialOutPower =
        feedPower !== null ? calculateOutputPower(feedPower, form.ratio, 0.2) : null;

      const outputs = legs.map((core) => ({ ...core, powerDbm: initialOutPower }));

      setSplitterError(null);
      patch({
        splitterEnabled: true,
        inputCoreLabel: feedLabel,
        cores: updatedCores,
        outputCores: outputs,
      });

      toast.success(`Splitter enabled: input core ${feedLabel} is ready for its link.`);
    } else {
      // Creating a new TJ — allow auto-generation unless the map already
      // supplied a draft address (in that case address is considered "set").
      setCodeManual(false);
      setNameManual(false);
      setAddressManual(Boolean(draftAddress));
      // The removed splitter takes its feed with it; the other splitters keep
      // theirs. With no splitter left the joint is a plain joint again.
      const activeLabel = form.inputCoreLabel;
      const extraFeeds = form.extraSplitters.map((item) => item.inputCoreLabel);
      const updatedCores =
        extraFeeds.length > 0
          ? splitterFeedCores(extraFeeds, form.cores)
          : [
              {
                label: tiaCoreLabel(1),
                color: tiaCoreColor(1),
                count: 1,
                status: 'free' as const,
              },
            ];

      setSplitterError(null);
      patch({
        splitterEnabled: false,
        cores: updatedCores,
      });

      toast.info(`Splitter removed: core ${activeLabel} is free again.`);
    }
  }

  // Handle cores list update from CoreEditor: recalculate the splitter outputs
  // whenever the feeding core (or its upstream link) changes.
  function handleCoresChange(newCores: Core[]) {
    let err = splitterError;

    // Feed rows in a splitter joint are positional (S1, S2 …) and locked, so a
    // rename can only arrive from a plain joint; it still has to follow through
    // to the splitter that owns the strand (primary and extras alike).
    const renames = new Map<string, string>();
    form.cores.forEach((core, index) => {
      const nextLabel = newCores[index]?.label;
      if (nextLabel !== undefined && nextLabel !== core.label) {
        renames.set(core.label, nextLabel);
      }
    });
    const renameOf = (label: string) => renames.get(label) ?? label;
    const inputCoreLabel = renameOf(form.inputCoreLabel);
    const extraSplitters = form.extraSplitters.map((extra) =>
      renames.has(extra.inputCoreLabel)
        ? { ...extra, inputCoreLabel: renameOf(extra.inputCoreLabel) }
        : extra,
    );

    const feedCore = newCores.find((c) => c.label === inputCoreLabel);

    if (form.splitterEnabled) {
      if (!feedCore) {
        err = `Splitter feeding core "${feedDisplayName(inputCoreLabel)}" was removed. Select a free core.`;
      } else if (feedCore.status === 'damaged') {
        err = `Splitter feeding core "${feedDisplayName(feedCore.label)}" is marked as cut/damaged. Splitters require an intact free core.`;
      } else {
      // Creating a new TJ — allow auto-generation unless the map already
      // supplied a draft address (in that case address is considered "set").
      setCodeManual(false);
      setNameManual(false);
      setAddressManual(Boolean(draftAddress));
        err = null;
      }
    }

    // Automatically calculate new output power from the feed core's upstream link
    const feedPower = upstreamPowerDbm(inputCoreLabel);

    const calculatedOutPower =
      feedPower !== null ? calculateOutputPower(feedPower, form.ratio, 0.2) : null;

    const updatedOutputs = form.outputCores.map((out) => ({
      ...out,
      powerDbm: calculatedOutPower,
    }));

    setSplitterError(err);
    patch({
      cores: newCores,
      inputCoreLabel,
      extraSplitters,
      outputCores: updatedOutputs,
    });
  }

  function handleAddOutputCore() {
    const position = form.outputCores.length + 1;
    const newCore: Core = {
      label: tiaCoreLabel(position),
      color: tiaCoreColor(position),
      count: 1,
      status: 'free',
      powerDbm: outputPowerDbm,
    };
    patch({
      outputCores: [...form.outputCores, newCore],
    });
    toast.success(`Added output core ${newCore.label}`);
  }

  function handleUpdateOutputCore(index: number, patchVal: Partial<Core>) {
    const oldCore = form.outputCores[index];
    if (!oldCore) return;

    const updatedOutputs = form.outputCores.map((c, i) => (i === index ? { ...c, ...patchVal } : c));
    let updatedFibres = form.userFibres;

    if (patchVal.label && patchVal.label !== oldCore.label) {
      updatedFibres = form.userFibres.map((uf) =>
        uf.outputCoreLabel === oldCore.label ? { ...uf, outputCoreLabel: patchVal.label! } : uf,
      );
      // A queued move follows its core when the label is renamed.
      setCoreMoves((moves) =>
        moves.map((move) => ({
          ...move,
          fromLabel: move.fromLabel === oldCore.label ? patchVal.label! : move.fromLabel,
          toLabel: move.toLabel === oldCore.label ? patchVal.label! : move.toLabel,
        })),
      );
    }

    patch({
      outputCores: updatedOutputs,
      userFibres: updatedFibres,
    });
  }

  function handleRemoveOutputCore(index: number) {
    const removedCore = form.outputCores[index];
    if (!removedCore) return;

    const newOutputs = form.outputCores.filter((_, i) => i !== index);
    const newFibres = form.userFibres.filter((uf) => uf.outputCoreLabel !== removedCore.label);
    setCoreMoves((moves) =>
      moves.filter(
        (move) => move.fromLabel !== removedCore.label && move.toLabel !== removedCore.label,
      ),
    );

    patch({
      outputCores: newOutputs,
      userFibres: newFibres,
    });
    toast.info(`Removed output core ${removedCore.label}`);
  }

  function handleToggleOutputCoreStatus(index: number) {
    const core = form.outputCores[index];
    if (!core) return;
    const current = core.status ?? 'free';
    const next: CoreStatus = current === 'free' ? 'in_use' : 'free';
    handleUpdateOutputCore(index, { status: next });
  }

  function handleAddUserFibre(outputCoreLabel: string) {
    const newId = `uf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const existing = form.userFibres.filter((uf) => uf.outputCoreLabel === outputCoreLabel);
    const fibreIndex = existing.length + 1;
    const label =
      existing.length === 0 ? outputCoreLabel : `${outputCoreLabel}-${fibreIndex}`;

    const defaultCoreCount = 1;
    const newFibre: UserFibre = {
      id: newId,
      outputCoreLabel,
      label,
      color: '#0284c7',
      coreCount: defaultCoreCount,
      connectedCoreIndex: null,
      cores: generateUserFibreCores(defaultCoreCount),
    };

    patch({
      userFibres: [...form.userFibres, newFibre],
    });
    toast.success(`Added User Fibre for output core "${outputCoreLabel}"`);
  }

  function handleRemoveUserFibre(userFibreId: string) {
    const targetFibre = form.userFibres.find((uf) => uf.id === userFibreId);
    if (!targetFibre) return;

    const outputCoreLabel = targetFibre.outputCoreLabel;
    const remainingFibres = form.userFibres.filter((uf) => uf.id !== userFibreId);

    const anyOtherConnected = remainingFibres.some(
      (uf) => uf.outputCoreLabel === outputCoreLabel && uf.cores.some((c) => c.connectedToOutputCore),
    );

    const updatedOutputCores = form.outputCores.map((oc) => {
      if (oc.label === outputCoreLabel && !anyOtherConnected) {
        return {
          ...oc,
          status: 'free' as CoreStatus,
          connectedUserFibreId: null,
          connectedUserCoreLabel: null,
        };
      }
      return oc;
    });
    const updatedExtraSplitters = form.extraSplitters.map((splitter) => ({
      ...splitter,
      outputs: splitter.outputs.map((oc) =>
        oc.label === outputCoreLabel && !anyOtherConnected
          ? {
              ...oc,
              status: 'free' as CoreStatus,
              connectedUserFibreId: null,
              connectedUserCoreLabel: null,
            }
          : oc,
      ),
    }));

    patch({
      userFibres: remainingFibres,
      outputCores: updatedOutputCores,
      extraSplitters: updatedExtraSplitters,
    });

    toast.info(`Removed User Fibre "${targetFibre.label}"`);
  }

  function handleUpdateUserFibre(userFibreId: string, patchVal: Partial<UserFibre>) {
    const updatedFibres = form.userFibres.map((uf) =>
      uf.id === userFibreId ? { ...uf, ...patchVal } : uf,
    );
    patch({ userFibres: updatedFibres });
  }

  function handleUpdateUserFibreCoreCount(userFibreId: string, newCount: number) {
    const clamped = Math.min(48, Math.max(1, newCount));
    const updatedFibres = form.userFibres.map((uf) => {
      if (uf.id !== userFibreId) return uf;
      const existing = uf.cores;
      let newCores: UserFibreCore[];
      if (clamped > existing.length) {
        const additional = Array.from({ length: clamped - existing.length }, (_, i) => {
          const idx = existing.length + i + 1;
          return {
            coreIndex: idx,
            label: tiaCoreLabel(idx),
            color: tiaCoreColor(idx),
            status: 'free' as CoreStatus,
            connectedToOutputCore: false,
          };
        });
        newCores = [...existing, ...additional];
      } else {
      // Creating a new TJ — allow auto-generation unless the map already
      // supplied a draft address (in that case address is considered "set").
      setCodeManual(false);
      setNameManual(false);
      setAddressManual(Boolean(draftAddress));
        newCores = existing.slice(0, clamped);
      }
      return {
        ...uf,
        coreCount: clamped,
        cores: newCores,
      };
    });

    patch({ userFibres: updatedFibres });
  }

  function handleUpdateUserCore(
    userFibreId: string,
    coreIndex: number,
    patchVal: Partial<UserFibreCore>,
  ) {
    const targetFibre = form.userFibres.find((uf) => uf.id === userFibreId);
    const outputCoreLabel = targetFibre?.outputCoreLabel;

    const updatedUserFibres = form.userFibres.map((uf) => {
      if (uf.id !== userFibreId) return uf;
      const updatedCores = uf.cores.map((c) => {
        if (c.coreIndex === coreIndex) {
          return { ...c, ...patchVal };
        }
        return c;
      });
      return {
        ...uf,
        cores: updatedCores,
      };
    });

    let updatedOutputCores = form.outputCores;
    let updatedExtraSplitters = form.extraSplitters;
    if (patchVal.label && outputCoreLabel) {
      const isThisCoreConnected = targetFibre?.cores.find(
        (c) => c.coreIndex === coreIndex,
      )?.connectedToOutputCore;
      if (isThisCoreConnected) {
        updatedOutputCores = form.outputCores.map((oc) =>
          oc.label === outputCoreLabel ? { ...oc, connectedUserCoreLabel: patchVal.label } : oc,
        );
        updatedExtraSplitters = form.extraSplitters.map((splitter) => ({
          ...splitter,
          outputs: splitter.outputs.map((oc) =>
            oc.label === outputCoreLabel
              ? { ...oc, connectedUserCoreLabel: patchVal.label }
              : oc,
          ),
        }));
      }
    }

    patch({
      userFibres: updatedUserFibres,
      outputCores: updatedOutputCores,
      extraSplitters: updatedExtraSplitters,
    });
  }

  function handleConnectUserCore(userFibreId: string, coreIndex: number) {
    const targetFibre = form.userFibres.find((uf) => uf.id === userFibreId);
    if (!targetFibre) return;

    const outputCoreLabel = targetFibre.outputCoreLabel;

    const updatedUserFibres = form.userFibres.map((uf) => {
      if (uf.id !== userFibreId) return uf;
      const updatedCores = uf.cores.map((c) => {
        if (c.coreIndex === coreIndex) {
          return { ...c, connectedToOutputCore: true, status: 'in_use' as CoreStatus };
        }
        if (c.connectedToOutputCore) {
          return { ...c, connectedToOutputCore: false, status: 'free' as CoreStatus };
        }
        return c;
      });
      return {
        ...uf,
        connectedCoreIndex: coreIndex,
        cores: updatedCores,
      };
    });

    const targetUserCore = targetFibre.cores.find((c) => c.coreIndex === coreIndex);
    const coreLabel = targetUserCore?.label ?? tiaCoreLabel(coreIndex);

    const updatedOutputCores = form.outputCores.map((oc) => {
      if (oc.label === outputCoreLabel) {
        return {
          ...oc,
          status: 'in_use' as CoreStatus,
          connectedUserFibreId: userFibreId,
          connectedUserCoreLabel: coreLabel,
        };
      }
      return oc;
    });
    const updatedExtraSplitters = form.extraSplitters.map((splitter) => ({
      ...splitter,
      outputs: splitter.outputs.map((oc) =>
        oc.label === outputCoreLabel
          ? {
              ...oc,
              status: 'in_use' as CoreStatus,
              connectedUserFibreId: userFibreId,
              connectedUserCoreLabel: coreLabel,
            }
          : oc,
      ),
    }));

    patch({
      userFibres: updatedUserFibres,
      outputCores: updatedOutputCores,
      extraSplitters: updatedExtraSplitters,
    });

    toast.success(`Joined ${coreLabel} with ${outputCoreLabel}`, {
      description: `Both ${outputCoreLabel} and ${coreLabel} status automatically changed to In Use.`,
    });
  }

  function handleDisconnectUserCore(userFibreId: string, coreIndex: number) {
    const targetFibre = form.userFibres.find((uf) => uf.id === userFibreId);
    if (!targetFibre) return;

    const outputCoreLabel = targetFibre.outputCoreLabel;

    const updatedUserFibres = form.userFibres.map((uf) => {
      if (uf.id !== userFibreId) return uf;
      const updatedCores = uf.cores.map((c) => {
        if (c.coreIndex === coreIndex) {
          return { ...c, connectedToOutputCore: false, status: 'free' as CoreStatus };
        }
        return c;
      });
      return {
        ...uf,
        connectedCoreIndex: null,
        cores: updatedCores,
      };
    });

    const anyOtherConnected = updatedUserFibres.some(
      (uf) => uf.outputCoreLabel === outputCoreLabel && uf.cores.some((c) => c.connectedToOutputCore),
    );

    const updatedOutputCores = form.outputCores.map((oc) => {
      if (oc.label === outputCoreLabel) {
        return {
          ...oc,
          status: anyOtherConnected ? ('in_use' as CoreStatus) : ('free' as CoreStatus),
          connectedUserFibreId: anyOtherConnected ? oc.connectedUserFibreId : null,
          connectedUserCoreLabel: anyOtherConnected ? oc.connectedUserCoreLabel : null,
        };
      }
      return oc;
    });
    const updatedExtraSplitters = form.extraSplitters.map((splitter) => ({
      ...splitter,
      outputs: splitter.outputs.map((oc) =>
        oc.label === outputCoreLabel
          ? {
              ...oc,
              status: anyOtherConnected ? ('in_use' as CoreStatus) : ('free' as CoreStatus),
              connectedUserFibreId: anyOtherConnected ? oc.connectedUserFibreId : null,
              connectedUserCoreLabel: anyOtherConnected ? oc.connectedUserCoreLabel : null,
            }
          : oc,
      ),
    }));

    patch({
      userFibres: updatedUserFibres,
      outputCores: updatedOutputCores,
      extraSplitters: updatedExtraSplitters,
    });

    toast.info(`Disconnected from ${outputCoreLabel}`, {
      description: `Core reverted to Free. ${!anyOtherConnected ? `${outputCoreLabel} reverted to Free.` : ''}`,
    });
  }

  /**
   * Output cores of an extra splitter. Every splitter carries the same TIA-598
   * colour sequence, but each leg is stored under its own splitter's prefix
   * (`S2:Blue`) so parallel splitters in one joint never share a label or an
   * in-use mark.
   */
  function makeExtraOutputs(ratio: SplitRatio, power: number | null, ordinal: number): Core[] {
    const preset = SPLITTER_RATIO_PRESETS[ratio];
    const count = Math.min(preset ? preset.outputsCount : 8, 32);
    return Array.from({ length: count }, (_value, index) => ({
      label: splitterLegLabel(ordinal, tiaCoreLabel(index + 1)),
      color: tiaCoreColor(index + 1),
      count: 1,
      status: 'free' as const,
      powerDbm: power,
    }));
  }

  function extraOutputPower(splitter: ExtraSplitter): number | null {
    const feed = upstreamPowerDbm(splitter.inputCoreLabel);
    return feed !== null ? calculateOutputPower(feed, splitter.ratio, 0.2) : null;
  }

  /** Adds a splitter with its own feed core, ratio and auto-generated outputs. */
  function addExtraSplitter() {
    const ratio: SplitRatio = '1:8';
    setForm((current) => {
      // The new feed must differ from every strand already on the joint,
      // including splitter legs, or the port picker cannot tell them apart.
      const feedLabel = nextFeedLabel([
        ...current.cores.map((core) => core.label),
        ...current.outputCores.map((core) => core.label),
        ...current.extraSplitters.flatMap((item) => [
          item.inputCoreLabel,
          ...item.outputs.map((core) => core.label),
        ]),
      ]);
      const feed = upstreamPowerDbm(feedLabel);
      const power = feed !== null ? calculateOutputPower(feed, ratio, 0.2) : null;
      return {
        ...current,
        // Adding a splitter adds its single feed strand to the joint.
        cores: splitterFeedCores(
          [
            ...(current.splitterEnabled ? [current.inputCoreLabel] : []),
            ...current.extraSplitters.map((item) => item.inputCoreLabel),
            feedLabel,
          ],
          current.cores,
        ),
        extraSplitters: [
          ...current.extraSplitters,
          {
            id: `splitter-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            inputCoreLabel: feedLabel,
            ratio,
            outputs: makeExtraOutputs(ratio, power, current.extraSplitters.length + 2),
          },
        ],
      };
    });
  }

  function updateExtraSplitter(index: number, patchVal: Partial<ExtraSplitter>) {
    setForm((current) => ({
      ...current,
      extraSplitters: current.extraSplitters.map((item, position) =>
        position === index ? { ...item, ...patchVal } : item,
      ),
    }));
  }

  function removeExtraSplitter(index: number) {
    setForm((current) => {
      const feedLabel = current.extraSplitters[index]?.inputCoreLabel;
      const remaining = current.extraSplitters.filter((_item, position) => position !== index);
      // The removed splitter takes its input strand with it.
      const feeds = [
        ...(current.splitterEnabled ? [current.inputCoreLabel] : []),
        ...remaining.map((item) => item.inputCoreLabel),
      ].filter((label): label is string => Boolean(label));
      return {
        ...current,
        cores: current.splitterEnabled
          ? splitterFeedCores(feeds, current.cores)
          : current.cores.filter((core) => core.label !== feedLabel),
        extraSplitters: remaining,
      };
    });
  }

  /** Rebuilds one splitter's outputs from its ratio, dropping hand edits. */
  function autoGenerateExtraOutputs(index: number) {
    setForm((current) => {
      const splitter = current.extraSplitters[index];
      if (!splitter) return current;
      const feed = upstreamPowerDbm(splitter.inputCoreLabel);
      const power = feed !== null ? calculateOutputPower(feed, splitter.ratio, 0.2) : null;
      return {
        ...current,
        extraSplitters: current.extraSplitters.map((item, position) =>
          position === index
            ? { ...item, outputs: makeExtraOutputs(item.ratio, power, index + 2) }
            : item,
        ),
      };
    });
  }

  /**
   * Updates one extra-splitter leg. A label rename also re-addresses any user
   * fibre attached to that leg, mirroring the primary output core behaviour.
   */
  function updateExtraOutput(splitterIndex: number, outputIndex: number, patchVal: Partial<Core>) {
    const previousLabel = form.extraSplitters[splitterIndex]?.outputs[outputIndex]?.label;
    if (patchVal.label && previousLabel && patchVal.label !== previousLabel) {
      setCoreMoves((moves) =>
        moves.map((move) => ({
          ...move,
          fromLabel: move.fromLabel === previousLabel ? patchVal.label! : move.fromLabel,
          toLabel: move.toLabel === previousLabel ? patchVal.label! : move.toLabel,
        })),
      );
    }
    setForm((current) => {
      const oldCore = current.extraSplitters[splitterIndex]?.outputs[outputIndex];
      if (!oldCore) return current;
      const labelChanged = patchVal.label !== undefined && patchVal.label !== oldCore.label;
      return {
        ...current,
        userFibres: labelChanged
          ? current.userFibres.map((uf) =>
              uf.outputCoreLabel === oldCore.label
                ? { ...uf, outputCoreLabel: patchVal.label! }
                : uf,
            )
          : current.userFibres,
        extraSplitters: current.extraSplitters.map((item, position) =>
          position === splitterIndex
            ? {
                ...item,
                outputs: item.outputs.map((core, oi) =>
                  oi === outputIndex ? { ...core, ...patchVal } : core,
                ),
              }
            : item,
        ),
      };
    });
  }

  function handleToggleExtraOutputStatus(splitterIndex: number, outputIndex: number) {
    const core = form.extraSplitters[splitterIndex]?.outputs[outputIndex];
    if (!core) return;
    const current = core.status ?? 'free';
    const next: CoreStatus = current === 'free' ? 'in_use' : 'free';
    updateExtraOutput(splitterIndex, outputIndex, { status: next });
  }

  function removeExtraOutput(splitterIndex: number, outputIndex: number) {
    setForm((current) => {
      const removed = current.extraSplitters[splitterIndex]?.outputs[outputIndex];
      if (!removed) return current;
      setCoreMoves((moves) =>
        moves.filter((move) => move.fromLabel !== removed.label && move.toLabel !== removed.label),
      );
      return {
        ...current,
        userFibres: current.userFibres.filter((uf) => uf.outputCoreLabel !== removed.label),
        extraSplitters: current.extraSplitters.map((item, position) =>
          position === splitterIndex
            ? { ...item, outputs: item.outputs.filter((_core, oi) => oi !== outputIndex) }
            : item,
        ),
      };
    });
  }

  function addExtraOutput(splitterIndex: number) {
    setForm((current) => ({
      ...current,
      extraSplitters: current.extraSplitters.map((item, position) => {
        if (position !== splitterIndex) return item;
        const next = item.outputs.length + 1;
        return {
          ...item,
          outputs: [
            ...item.outputs,
            {
              label: splitterLegLabel(splitterIndex + 2, tiaCoreLabel(next)),
              color: tiaCoreColor(next),
              count: 1,
              status: 'free' as const,
              powerDbm: extraOutputPower(item),
            },
          ],
        };
      }),
    }));
  }

  /** Output cores of one splitter: scope 0 is splitter 1, 1+ are the extras. */
  function outputsForScope(scope: number): Core[] {
    if (scope === 0) return form.outputCores;
    return form.extraSplitters[scope - 1]?.outputs ?? [];
  }

  function splitterLabelForScope(scope: number): string {
    return `Splitter ${scope + 1}`;
  }

  /** Every splitter's legs, grouped for the joint-wide move picker. */
  function outputCoreGroups(): { scope: number; label: string; cores: Core[] }[] {
    return [
      { scope: 0, label: 'Splitter 1', cores: form.outputCores },
      ...form.extraSplitters.map((extra, index) => ({
        scope: index + 1,
        label: `Splitter ${index + 2}`,
        cores: extra.outputs,
      })),
    ].filter((group) => group.cores.length > 0);
  }

  /** Free legs across every splitter of this joint that a faulty core can use. */
  function coreMoveTargets(fromLabel: string) {
    return outputCoreGroups().flatMap((group) =>
      group.cores
        .filter(
          (core) =>
            core.label !== fromLabel &&
            (core.status ?? 'free') === 'free' &&
            !core.connectedLinkId &&
            !core.connectedUserFibreId &&
            !coreMoves.some(
              (move) => move.toLabel === core.label && move.fromLabel !== fromLabel,
            ),
        )
        .map((core, position) => ({
          core,
          scope: group.scope,
          splitter: group.label,
          position,
        })),
    );
  }

  function splitterNameForLeg(label: string): string | null {
    return (
      outputCoreGroups().find((group) => group.cores.some((core) => core.label === label))?.label ??
      null
    );
  }

  function pendingCoreMoves(scope: number, fromLabel: string) {
    return coreMoves.filter((move) => move.scope === scope && move.fromLabel === fromLabel);
  }

  function queueCoreMove() {
    if (!coreChange || !coreChange.toLabel) return;
    const move = { ...coreChange };
    setCoreMoves((moves) => [
      ...moves.filter(
        (item) => item.fromLabel !== move.fromLabel && item.toLabel !== move.toLabel,
      ),
      move,
    ]);
    setCoreChange(null);
    toast.info(
      `Will move ${displayCoreLabel(move.fromLabel)} → ${splitterNameForLeg(move.toLabel) ?? ''} ${displayCoreLabel(move.toLabel)} on save.`,
    );
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const lat = Number(form.lat);
    const lng = Number(form.lng);

    if (!form.code.trim()) return setError('Give this TJ a code, e.g. TJ-DHK-009.');
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return setError('Latitude and longitude are required.');
    }
    if (lat < 20.3 || lat > 27.1 || lng < 87.6 || lng > 93.2) {
      return setError('This point sits outside Bangladesh. Pick a coordinate inside the country.');
    }
    if (form.cores.length === 0) return setError('Add at least one input core to this TJ.');

    if (form.splitterEnabled) {
      if (splitterError) {
        return setError(splitterError);
      }
      const feedingCore = form.cores.find((c) => c.label === form.inputCoreLabel);
      if (!feedingCore) {
        return setError(
          `Splitter input core "${feedDisplayName(form.inputCoreLabel)}" does not exist in input cores.`,
        );
      }
      if (feedingCore.status === 'damaged') {
        return setError(`Cannot save: Splitter input core "${feedDisplayName(feedingCore.label)}" is marked as cut/damaged.`);
      }
    }

    // One input core per splitter: no core may feed two splitters at once.
    const splitterFeeds = [
      ...(form.splitterEnabled ? [form.inputCoreLabel] : []),
      ...form.extraSplitters.map((extra) => extra.inputCoreLabel),
    ].filter((label): label is string => Boolean(label));
    const sharedFeed = splitterFeeds.find(
      (label, index) => splitterFeeds.indexOf(label) !== index,
    );
    if (sharedFeed) {
      return setError(
        `Core "${feedDisplayName(sharedFeed)}" feeds more than one splitter. Each splitter needs its own input core.`,
      );
    }

    const isCut = form.tjType === 'cut' || form.isCut;

    const primarySplitter = {
      enabled: form.splitterEnabled,
      ratio: form.splitterEnabled ? form.ratio : null,
      inputCoreLabel: form.splitterEnabled ? form.inputCoreLabel : null,
      inputPowerDbm:
        form.splitterEnabled && inputPowerNum !== null && Number.isFinite(inputPowerNum)
          ? inputPowerNum
          : null,
      lossDb: form.splitterEnabled ? splitterLossDb : null,
      outputPowerDbm: form.splitterEnabled ? outputPowerDbm : null,
      powerStatus: form.splitterEnabled ? powerAssessment?.status ?? null : null,
      outputs: form.splitterEnabled
        ? form.outputCores.map((core) => ({
            ...core,
            count: 1,
            status: core.status ?? 'free',
            powerDbm: outputPowerDbm,
          }))
        : [],
    };

    const payload: TjInput = {
      code: form.code.trim().toUpperCase(),
      name: form.name.trim() || undefined,
      tjType: form.tjType,
      lat,
      lng,
      address: form.address.trim() || undefined,
      notes: form.notes.trim() || undefined,
      fibreId: form.fibreId.trim() || undefined,
      inputPowerDbm: inputPowerNum !== null && Number.isFinite(inputPowerNum) ? inputPowerNum : null,
      // A splitter joint stores only its feed cores: S1, S2, S3 …
      cores: (form.splitterEnabled
        ? splitterFeedCores(splitterFeeds, form.cores)
        : form.cores
      ).map((core) => ({
        ...core,
        count: 1,
        status: core.status ?? 'free',
        // Input power is derived from the linked upstream device, never stored here.
        powerDbm: null,
      })),
      outputCores: form.outputCores.map((core) => ({
        ...core,
        count: 1,
        status: core.status ?? 'free',
        powerDbm: outputPowerDbm,
      })),
      splitter: primarySplitter,
      splitters: [
        primarySplitter,
        ...form.extraSplitters.map((extra, extraIndex) => {
          const ordinal = extraIndex + 2;
          const feedPower = upstreamPowerDbm(extra.inputCoreLabel);
          const outPower = extraOutputPower(extra);
          return {
            enabled: true,
            ratio: extra.ratio,
            inputCoreLabel: extra.inputCoreLabel || null,
            inputPowerDbm: feedPower,
            lossDb: getSplitterLossDb(extra.ratio, 0.2),
            outputPowerDbm: outPower,
            powerStatus: assessOpticalPower(outPower)?.status ?? null,
            // Legs persist under their splitter's own prefix, so a rename keeps
            // them distinct from every other splitter's same-named leg.
            outputs: extra.outputs.map((core, index) => ({
              ...core,
              label: splitterLegLabel(
                ordinal,
                splitterLegBase(core.label).trim() || tiaCoreLabel(index + 1),
              ),
              count: 1,
              status: core.status ?? 'free',
              powerDbm: outPower,
            })),
          };
        }),
      ],
      userFibres: form.userFibres,
      isCut,
      cutReason: isCut ? form.cutReason.trim() || undefined : undefined,
      cutSeverity: isCut ? form.cutSeverity : null,
      cutData:
        form.tjType === 'cut' || isCut
          ? {
              faultDistanceMeters: Number(form.faultDistanceMeters) || null,
              cutTime: new Date().toISOString(),
              damagedCores: Number(form.damagedCores) || null,
              restoredCores: Number(form.restoredCores) || null,
              repairStatus: form.repairStatus,
              restorationNotes: form.restorationNotes.trim() || undefined,
            }
          : null,
      ponData:
        form.tjType === 'pon_power'
          ? {
              oltName: olts.find((olt) => olt.id === form.oltId)?.name ?? undefined,
              ponPort: form.ponPort.trim() || undefined,
              wavelength: form.wavelength,
              inputPowerDbm: inputPowerNum !== null && Number.isFinite(inputPowerNum) ? inputPowerNum : null,
              calculatedOutputDbm: outputPowerDbm,
              powerStatus: powerAssessment?.status ?? 'optimal',
              budgetMarginDb:
                inputPowerNum !== null && Number.isFinite(inputPowerNum)
                  ? Number((inputPowerNum - -27.0).toFixed(2))
                  : null,
            }
          : null,
      areaId: form.areaId === 'none' ? null : form.areaId,
      subAreaId: subAreaValue === 'none' ? null : subAreaValue,
      oltId: form.oltId === 'none' ? null : form.oltId,
    };

    setSaving(true);
    setError(null);
    try {
      const saved = initial ? await api.updateTj(initial.id, payload) : await api.createTj(payload);
      // Legs regenerated by a ratio change drop any queued move that no longer
      // names a live core.
      const liveCoreLabels = new Set([
        ...form.outputCores.map((core) => core.label),
        ...form.extraSplitters.flatMap((splitter) =>
          splitter.outputs.map((core) => core.label),
        ),
      ]);
      const movesToApply = coreMoves.filter(
        (move) => liveCoreLabels.has(move.fromLabel) && liveCoreLabels.has(move.toLabel),
      );
      if (initial && movesToApply.length > 0) {
        // The joint is saved first, then each leg's cables are re-patched onto
        // its new core by the dedicated move endpoint.
        const appliedMoves: typeof movesToApply = [];
        try {
          for (const move of movesToApply) {
            await api.changeTjOutputCore(initial.id, {
              fromLabel: move.fromLabel,
              toLabel: move.toLabel,
            });
            appliedMoves.push(move);
          }
        } catch (moveError) {
          setCoreMoves((moves) => moves.filter((move) => !appliedMoves.includes(move)));
          throw moveError;
        }
        setCoreMoves([]);
        await onLinksChanged?.();
      }
      toast.success(initial ? `${saved.code} updated` : `${saved.code} added to the map`, {
        description:
          form.tjType === 'cut'
            ? 'Fibre cut repair TJ logged.'
            : form.tjType === 'pon_power'
              ? 'PON power telemetry & optical budget saved.'
              : 'TJ details, cores and splitter saved.',
      });
      onSaved(saved, initial ? 'update' : 'create');
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save this TJ.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {form.tjType === 'cut'
              ? initial
                ? `Edit cut ${initial.code}`
                : 'New fibre cut TJ'
              : initial
                ? `Edit ${initial.code}`
                : 'New TJ'}
          </DialogTitle>
          <DialogDescription>
            {form.tjType === 'cut'
              ? 'A fibre cut TJ records the incident, the damaged cores and the splicing progress — no splitter, OLT or core groups.'
              : 'A splitter TJ carries the fibre cores, splitters and power budget for its site.'}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DialogBody className="space-y-5">
          {/* LIVE CLOSURE VIEW */}
          <div className="overflow-hidden rounded-xl border border-border bg-[#070d16]">
            <TjFrontPanel
              code={form.code || initial?.code || null}
              tjType={form.tjType}
              splitterEnabled={form.splitterEnabled}
              ratio={form.ratio}
              inputCoreLabel={form.inputCoreLabel}
              cores={form.cores}
              outputCores={form.outputCores}
              userFibres={form.userFibres}
              extraSplitters={form.extraSplitters.map((extra) => ({
                inputCoreLabel: extra.inputCoreLabel,
                ratio: extra.ratio,
                outputs: extra.outputs,
                inputPowerDbm: upstreamPowerDbm(extra.inputCoreLabel),
                outputPowerDbm: extraOutputPower(extra),
              }))}
              inputPowerDbm={inputPowerNum}
              outputPowerDbm={outputPowerDbm}
              damagedCores={Number(form.damagedCores) || 0}
              restoredCores={Number(form.restoredCores) || 0}
              repairStatus={form.repairStatus}
              className="block h-auto w-full"
            />
          </div>

          {/* BASIC JOINT INFO */}
          <section className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="tj-code">TJ code</Label>
              <Input
                id="tj-code"
                required
                placeholder="TJ-GUL_NIR-1"
                value={form.code}
                onChange={(event) => {
                  const val = event.target.value.toUpperCase();
                  patch({ code: val });
                  setCodeManual(val.trim().length > 0);
                }}
                className="font-mono text-[12px] tracking-wide"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tj-name">Site name / description</Label>
              <Input
                id="tj-name"
                placeholder="Gulshan Nirala TJ"
                value={form.name}
                onChange={(event) => {
                  const val = event.target.value;
                  patch({ name: val });
                  setNameManual(val.trim().length > 0);
                }}
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="tj-address">Address / landmark</Label>
                {addressLoading ? (
                  <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                    <Loader2 className="size-3 animate-spin" />
                    Looking up address…
                  </span>
                ) : !addressManual && form.address ? (
                  <span className="text-[10px] text-emerald-600 dark:text-emerald-400">
                    Auto from coordinates
                  </span>
                ) : null}
              </div>
              <Input
                id="tj-address"
                placeholder="Road 113, Gulshan 2, Dhaka 1212"
                value={form.address}
                onChange={(event) => {
                  patch({ address: event.target.value });
                  setAddressManual(event.target.value.trim().length > 0);
                }}
                className={addressLoading ? 'text-muted-foreground' : ''}
              />
            </div>
          </section>

          {/* COORDINATES & AREA */}
          <section className="grid gap-3 rounded-2xl border border-white/60 bg-white/40 p-3 sm:grid-cols-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="space-y-1.5">
              <Label htmlFor="tj-lat">Latitude</Label>
              <Input
                id="tj-lat"
                required
                inputMode="decimal"
                placeholder="23.7808"
                value={form.lat}
                onChange={(event) => patch({ lat: event.target.value })}
                className="font-mono text-[12px]"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tj-lng">Longitude</Label>
              <Input
                id="tj-lng"
                required
                inputMode="decimal"
                placeholder="90.4160"
                value={form.lng}
                onChange={(event) => patch({ lng: event.target.value })}
                className="font-mono text-[12px]"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tj-fibre">Input Fibre ID</Label>
              <Input
                id="tj-fibre"
                placeholder="F-DHK-GL-09"
                value={form.fibreId}
                onChange={(event) => patch({ fibreId: event.target.value })}
                readOnly={Boolean(inputFibreId)}
                className={cn(
                  'font-mono text-[12px]',
                  inputFibreId && 'bg-muted/40 text-muted-foreground',
                )}
              />
              <p className="text-[9.5px] text-muted-foreground">
                {inputFibreId
                  ? 'Assigned automatically from the cable linked into this TJ.'
                  : 'Set manually, or connect a link to this TJ.'}
              </p>
            </div>
            <div className="space-y-1.5 sm:col-span-3">
              <Label htmlFor="tj-area" className="flex items-center gap-1.5">
                <Layers className="size-3.5 text-primary" />
                Service area
              </Label>
              <Select
                value={form.areaId}
                onValueChange={(value) => patch({ areaId: value, subAreaId: 'none' })}
              >
                <SelectTrigger id="tj-area" className="h-10">
                  <SelectValue placeholder="Assign to an area" />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  <SelectItem value="none">Unassigned</SelectItem>
                  {areas.map((area) => (
                    <SelectItem key={area.id} value={area.id}>
                      {area.districtName} · {area.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 sm:col-span-3">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="tj-sub-area" className="flex items-center gap-1.5">
                  <Layers className="size-3.5 text-teal-500" />
                  Sub-area
                </Label>
                <Button
                  type="button"
                  variant="subtle"
                  size="sm"
                  className="h-7 px-2 text-[10.5px]"
                  disabled={form.areaId === 'none'}
                  title={
                    form.areaId === 'none'
                      ? 'Pick a service area first'
                      : `Create a sub-area in ${activeArea?.name ?? 'this area'}`
                  }
                  onClick={() => setSubAreaFormOpen(true)}
                >
                  <Plus className="size-3" />
                  New
                </Button>
              </div>
              <Select
                value={subAreaValue}
                onValueChange={(value) => patch({ subAreaId: value })}
                disabled={form.areaId === 'none'}
              >
                <SelectTrigger id="tj-sub-area" className="h-10">
                  <SelectValue
                    placeholder={form.areaId === 'none' ? 'Pick a service area first' : 'No sub-area'}
                  />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  <SelectItem value="none">No sub-area</SelectItem>
                  {areaSubAreas.map((subArea) => (
                    <SelectItem key={subArea.id} value={subArea.id}>
                      {subArea.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </section>

          {form.tjType !== 'cut' ? (
            <>
          {/* INPUT FIBRE & CORES */}
          <section className="space-y-3 rounded-2xl border border-white/60 bg-white/40 p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="flex items-center justify-between">
              <Label className="flex items-center gap-1.5 text-[12px] font-semibold">
                <Radio className="size-3.5 text-teal-500" />
                Input Fibre & Cores
              </Label>
              <span className="text-[10px] text-muted-foreground">
                Power read from the linked upstream device
              </span>
            </div>
            <p className="text-[10px] text-muted-foreground leading-relaxed">
              A splitter TJ carries only one input strand per splitter: S1 for the first
              splitter, S2, S3 and so on for the extras. Every branch leaving a splitter is an
              output core, and input power is read automatically from the upstream device on the
              feed core.
            </p>

            <CoreEditor
              value={form.cores}
              onChange={handleCoresChange}
              addLabel="Add input core"
              emptyLabel="No input core"
              splitterCoreLabel={form.inputCoreLabel}
              labelOverrides={feedNames}
              canAdd={false}
              canRemove={false}
              canChangeStatus={false}
            />
          </section>

          {/* OPTICAL SPLITTER & POWER CALCULATION */}
          <section
            id="tj-splitter-1"
            className="rounded-2xl border border-white/60 bg-white/40 p-3 dark:border-white/10 dark:bg-white/[0.03]"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-start gap-2">
                <span className="mt-0.5 grid size-7 place-items-center rounded-lg bg-violet-500/10 text-violet-500">
                  <Split className="size-3.5" />
                </span>
                <div>
                  <p className="text-[12px] font-semibold">Optical Splitter 1</p>
                  <p className="text-[10px] text-muted-foreground">
                    One input core and one split ratio; its output legs are generated below and
                    priced from the feed power.
                  </p>
                </div>
              </div>
              <Switch
                checked={form.splitterEnabled}
                onCheckedChange={handleToggleSplitter}
              />
            </div>

            {form.splitterEnabled ? (
              <div className="mt-3 space-y-3 pt-2 border-t border-border/50">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {/* Connect Input Core */}
                  <div className="space-y-1.5">
                    <Label className="text-[11px]">Splitter input core</Label>
                    <div
                      className={cn(
                        'flex h-9 items-center gap-2 rounded-lg border border-violet-500/30 bg-violet-500/[0.06] px-2',
                        splitterError && 'border-destructive bg-destructive/5',
                      )}
                    >
                      <span className="shrink-0 rounded-md bg-violet-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-violet-700 dark:text-violet-300">
                        S1
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                        Splitter 1 input
                      </span>
                      <span className="ml-auto shrink-0 text-[9.5px] text-muted-foreground">
                        One input per splitter
                      </span>
                    </div>
                    {splitterError ? (
                      <div className="anim-rise mt-2 flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-2 text-[11px] text-destructive">
                        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                        <span className="leading-snug">{splitterError}</span>
                      </div>
                    ) : null}
                  </div>

                  {/* Split Ratio */}
                  <div className="space-y-1.5">
                    <Label htmlFor="splitter-ratio" className="text-[11px]">
                      Split Ratio
                    </Label>
                    <Select
                      value={form.ratio}
                      onValueChange={(ratio) => {
                        const newRatio = ratio as SplitRatio;
                        const newOutputPower =
                          inputPowerNum !== null
                            ? calculateOutputPower(inputPowerNum, newRatio, 0.2)
                            : null;
                        const outputs = generateSplitterOutputs(newRatio, newOutputPower);
                        patch({
                          ratio: newRatio,
                          outputCores: outputs,
                        });
                        toast.info(`Updated to ${newRatio} split. Outputs & power recalculated.`);
                      }}
                    >
                      <SelectTrigger id="splitter-ratio" className="h-9">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {RATIO_SELECT_ITEMS.map((option) => (
                          <SelectItem key={`splitter-1-${option.value}`} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => autoPopulateSplitterOutputs()}
                      className="h-7 w-full gap-1 border-primary/30 text-[10.5px] text-primary hover:bg-primary/10"
                    >
                      <Sparkles className="size-3" />
                      Auto-generate {form.ratio} outputs
                    </Button>
                  </div>
                </div>

                {/* AUTOMATIC POWER CALCULATION CARD */}
                <div
                  className={cn(
                    'rounded-xl border p-3 transition-colors',
                    powerAssessment
                      ? `${powerAssessment.bgTone} ${powerAssessment.borderTone}`
                      : 'border-white/60 bg-white/50 dark:border-white/10 dark:bg-white/[0.04]',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Gauge className="size-4 text-violet-500" />
                      <span className="text-[11.5px] font-semibold">Automatic Optical Power Budget</span>
                    </div>
                    {powerAssessment ? (
                      <span
                        className={cn(
                          'rounded-md border px-2 py-0.5 text-[10px] font-semibold',
                          powerAssessment.badgeTone,
                        )}
                      >
                        {powerAssessment.label}
                      </span>
                    ) : null}
                  </div>

                  {upstreamPower ? (
                    <p className="mt-1 text-[10px] text-muted-foreground">
                      Feed read from {upstreamPower.sourceKind.toUpperCase()} {upstreamPower.sourceCode}
                      {upstreamPower.sourceCore
                        ? ` · ${displayCoreLabel(upstreamPower.sourceCore)}`
                        : ''}{' '}
                      via{' '}
                      {upstreamPower.fibreId}
                    </p>
                  ) : null}

                  <div className="mt-2.5 grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg border border-white/60 bg-white/70 p-1.5 dark:border-white/10 dark:bg-white/[0.05]">
                      <p className="text-[9px] uppercase tracking-wider text-muted-foreground">
                        Feed Core ({feedDisplayName(form.inputCoreLabel)})
                      </p>
                      <p className="mt-0.5 font-mono text-[12px] font-semibold">
                        {inputPowerNum !== null
                          ? `${inputPowerNum > 0 ? `+${inputPowerNum}` : inputPowerNum} dBm`
                          : 'Not set'}
                      </p>
                    </div>
                    <div className="rounded-lg border border-white/60 bg-white/70 p-1.5 dark:border-white/10 dark:bg-white/[0.05]">
                      <p className="text-[9px] uppercase tracking-wider text-muted-foreground">
                        Split Loss ({form.ratio})
                      </p>
                      <p className="mt-0.5 font-mono text-[12px] font-semibold text-rose-500">
                        -{splitterLossDb.toFixed(1)} dB
                      </p>
                    </div>
                    <div className="rounded-lg border border-white/60 bg-white/70 p-1.5 dark:border-white/10 dark:bg-white/[0.05]">
                      <p className="text-[9px] uppercase tracking-wider text-muted-foreground">Output Power</p>
                      <p className="mt-0.5 font-mono text-[12.5px] font-bold text-primary">
                        {outputPowerDbm !== null ? `${outputPowerDbm} dBm` : '—'}
                      </p>
                    </div>
                  </div>

                  {inputPowerNum === null ? (
                    <p className="mt-2 text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                      💡 Link the feed core &quot;{feedDisplayName(form.inputCoreLabel)}&quot; to an upstream OLT or splitter leg to read the input power automatically.
                    </p>
                  ) : powerAssessment ? (
                    <p className="mt-2 text-[10px] text-muted-foreground leading-relaxed">
                      {powerAssessment.description}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}
          </section>

          {/* OUTPUT FIBRE CORES & USER DROP FIBRES */}
          <section className="space-y-3 rounded-2xl border border-white/60 bg-white/40 p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="grid size-7 place-items-center rounded-lg bg-sky-500/10 text-sky-500">
                  <Cable className="size-3.5" />
                </span>
                <div>
                  <p className="text-[12px] font-semibold">
                    {form.splitterEnabled
                      ? `Splitter 1 (${form.ratio}) Outputs & User Drop Cables`
                      : 'Output Fibre Cores & User Drop Cables'}
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {form.splitterEnabled
                      ? `Optical Splitter Branches (${form.ratio}) · Auto-calculated ${outputPowerDbm !== null ? `${outputPowerDbm} dBm` : 'dBm'}`
                      : 'Output distribution cores. Attach user drop cables and join specific cores.'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {form.splitterEnabled ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => autoPopulateSplitterOutputs()}
                    className="h-7 text-[10.5px] gap-1 px-2 border-primary/30 text-primary hover:bg-primary/10"
                  >
                    <Sparkles className="size-3" />
                    Auto-generate {form.ratio} outputs
                  </Button>
                ) : null}

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleAddOutputCore}
                  className="h-7 text-[10.5px] gap-1 px-2"
                >
                  <Plus className="size-3" />
                  Add output core
                </Button>
              </div>
            </div>

            {/* Quick summary stats */}
            {form.outputCores.length > 0 ? (
              <div className="flex items-center justify-between text-[10.5px] text-muted-foreground px-0.5 border-b border-border/40 pb-1.5">
                <span>
                  {form.outputCores.length} {form.outputCores.length === 1 ? 'output core' : 'output cores'}
                </span>
                <span className="flex items-center gap-2">
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                    {form.outputCores.filter((c) => (c.status ?? 'free') === 'free').length} Free
                  </span>
                  <span>·</span>
                  <span className="text-sky-600 dark:text-sky-400 font-medium">
                    {form.outputCores.filter((c) => c.status === 'in_use').length} In Use
                  </span>
                  <span>·</span>
                  <span className="text-violet-600 dark:text-violet-400 font-medium">
                    {form.userFibres.length} User {form.userFibres.length === 1 ? 'Fibre' : 'Fibres'}
                  </span>
                </span>
              </div>
            ) : null}

            {form.outputCores.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border px-3 py-4 text-center text-[11px] text-muted-foreground">
                <p>No output cores added yet.</p>
                {form.splitterEnabled ? (
                  <p className="mt-1">
                    Click{' '}
                    <button
                      type="button"
                      onClick={() => autoPopulateSplitterOutputs()}
                      className="text-primary font-semibold hover:underline"
                    >
                      &quot;Auto-generate {form.ratio} outputs&quot;
                    </button>{' '}
                    or &quot;Add output core&quot; above.
                  </p>
                ) : (
                  <p className="mt-1">
                    Click{' '}
                    <button
                      type="button"
                      onClick={handleAddOutputCore}
                      className="text-primary font-semibold hover:underline"
                    >
                      &quot;Add output core&quot;
                    </button>{' '}
                    to add distribution cores.
                  </p>
                )}
              </div>
            ) : null}

            {/* Output Cores Cards List */}
            <div className="space-y-3">
              {form.outputCores.map((core, coreIndex) => {
                const isOutputInUse = core.status === 'in_use';
                const attachedFibres = form.userFibres.filter((uf) => uf.outputCoreLabel === core.label);
                const hasSpliced = attachedFibres.some((uf) =>
                  uf.cores.some((c) => c.connectedToOutputCore),
                );

                return (
                  <div
                    key={`${core.label}-${coreIndex}`}
                    className={cn(
                      'rounded-2xl border p-3 space-y-3 transition-colors',
                      isOutputInUse
                        ? 'border-sky-500/40 bg-sky-500/[0.04] dark:border-sky-500/25 dark:bg-sky-500/[0.03]'
                        : 'border-emerald-500/30 bg-emerald-500/[0.02] dark:border-emerald-500/20 dark:bg-emerald-500/[0.02]',
                    )}
                  >
                    {/* Output Core Top Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                        <span
                          className="size-7 shrink-0 rounded-lg border border-white/70 shadow-inner dark:border-white/20"
                          style={{ backgroundColor: core.color }}
                          title="Output core colour"
                        />

                        <input
                          value={displayCoreLabel(core.label, coreIndex + 1)}
                          onChange={(e) =>
                            handleUpdateOutputCore(coreIndex, { label: e.target.value })
                          }
                          placeholder={tiaCoreLabel(coreIndex + 1)}
                          className="h-8 min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 text-[12px] font-semibold outline-none transition focus:border-primary/30 focus:bg-white/70 dark:focus:bg-white/[0.06]"
                        />

                        {core.powerDbm !== null && core.powerDbm !== undefined ? (
                          <span className="shrink-0 font-mono text-[11px] font-semibold text-primary px-1.5 py-0.5 rounded bg-primary/10">
                            {core.powerDbm} dBm
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {initial &&
                        (core.status !== 'free' ||
                          attachedFibres.length > 0 ||
                          Boolean(core.connectedLinkId)) ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              setCoreChange({ scope: 0, fromLabel: core.label, toLabel: '' })
                            }
                            className="h-7 gap-1 px-2 text-[10.5px]"
                            title="Move this leg's cables onto a free core of the same splitter"
                          >
                            <ArrowRightLeft className="size-3" />
                            Change core
                          </Button>
                        ) : null}

                        {/* Status Toggle Button */}
                        <button
                          type="button"
                          onClick={() => handleToggleOutputCoreStatus(coreIndex)}
                          title="Click to toggle status: Free or In Use"
                          className={cn(
                            'inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[10.5px] font-semibold transition active:scale-95',
                            isOutputInUse
                              ? 'border border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300 hover:bg-sky-500/25'
                              : 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25',
                          )}
                        >
                          <span
                            className={cn(
                              'size-1.5 rounded-full',
                              isOutputInUse ? 'bg-sky-500' : 'bg-emerald-500',
                            )}
                          />
                          {isOutputInUse ? (
                            <span>In Use{hasSpliced ? ' · Spliced' : ''}</span>
                          ) : (
                            <span>Free (Available)</span>
                          )}
                        </button>

                        {/* Add User Fibre Button */}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => handleAddUserFibre(core.label)}
                          className="h-7 text-[10.5px] gap-1 px-2 border-dashed border-sky-500/40 text-sky-600 dark:text-sky-400 hover:bg-sky-500/10"
                        >
                          <Cable className="size-3" />
                          + User Fibre
                        </Button>

                        {/* Delete output core */}
                        <button
                          type="button"
                          onClick={() => handleRemoveOutputCore(coreIndex)}
                          className="grid size-7 place-items-center rounded-lg text-muted-foreground/70 transition hover:bg-destructive/10 hover:text-destructive active:scale-90"
                          title="Remove output core"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    </div>

                    {pendingCoreMoves(0, core.label).map((move) => (
                      <p
                        key={`${move.fromLabel}-${move.toLabel}`}
                        className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[10px] font-medium text-amber-700 dark:text-amber-300"
                      >
                        Moves to {splitterNameForLeg(move.toLabel) ?? ''}{' '}
                        {displayCoreLabel(move.toLabel)} when you save.
                      </p>
                    ))}

                    {/* ATTACHED USER FIBRES */}
                    {attachedFibres.length > 0 ? (
                      <div className="space-y-2.5 pt-1 border-t border-border/40">
                        <div className="flex items-center justify-between text-[10.5px]">
                          <span className="font-semibold text-muted-foreground flex items-center gap-1.5">
                            <Cable className="size-3 text-sky-500" />
                            Attached User Fibre ({attachedFibres.length})
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            Join a user core below to auto-change both core statuses to In Use
                          </span>
                        </div>

                        {attachedFibres.map((uf) => {
                          const splicedCore = uf.cores.find((c) => c.connectedToOutputCore);
                          const freeCoresCount = uf.cores.filter(
                            (c) => !c.connectedToOutputCore,
                          ).length;

                          return (
                            <div
                              key={uf.id}
                              className="rounded-xl border border-white/60 bg-white/70 p-2.5 space-y-2.5 dark:border-white/10 dark:bg-white/[0.03]"
                            >
                              {/* User Fibre Header */}
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 flex-1 min-w-[180px]">
                                  <div className="grid size-7 place-items-center rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400 shrink-0">
                                    <Cable className="size-3.5" />
                                  </div>

                                  <div className="flex items-center gap-1.5 flex-1">
                                    <input
                                      value={uf.label}
                                      onChange={(e) =>
                                        handleUpdateUserFibre(uf.id, { label: e.target.value })
                                      }
                                      placeholder="Drop Cable ID / Customer Name"
                                      className="h-7 w-full rounded-md border border-border/60 bg-background/50 px-2 text-[11.5px] font-semibold outline-none focus:border-primary"
                                    />
                                  </div>
                                </div>

                                {/* Core Count Configurator */}
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span className="text-[10.5px] font-medium text-muted-foreground">
                                    Core count:
                                  </span>
                                  <div className="flex items-center rounded-lg border border-border bg-background/60 p-0.5">
                                    <button
                                      type="button"
                                      disabled={uf.coreCount <= 1}
                                      onClick={() =>
                                        handleUpdateUserFibreCoreCount(uf.id, uf.coreCount - 1)
                                      }
                                      className="size-5 rounded flex items-center justify-center text-[11px] font-bold hover:bg-muted disabled:opacity-40"
                                    >
                                      -
                                    </button>
                                    <input
                                      type="number"
                                      min={1}
                                      max={48}
                                      value={uf.coreCount}
                                      onChange={(e) =>
                                        handleUpdateUserFibreCoreCount(
                                          uf.id,
                                          Number(e.target.value),
                                        )
                                      }
                                      className="w-8 text-center bg-transparent font-mono text-[11px] font-semibold outline-none"
                                    />
                                    <button
                                      type="button"
                                      disabled={uf.coreCount >= 48}
                                      onClick={() =>
                                        handleUpdateUserFibreCoreCount(uf.id, uf.coreCount + 1)
                                      }
                                      className="size-5 rounded flex items-center justify-center text-[11px] font-bold hover:bg-muted disabled:opacity-40"
                                    >
                                      +
                                    </button>
                                  </div>

                                  {splicedCore ? (
                                    <span className="rounded-md bg-sky-500/15 border border-sky-500/30 px-1.5 py-0.5 text-[9.5px] font-semibold text-sky-700 dark:text-sky-300">
                                      ⚡ {displayCoreLabel(splicedCore.label, splicedCore.coreIndex)} Spliced
                                    </span>
                                  ) : (
                                    <span className="rounded-md bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                                      {freeCoresCount} Cores Free
                                    </span>
                                  )}

                                  <button
                                    type="button"
                                    onClick={() => handleRemoveUserFibre(uf.id)}
                                    className="grid size-6 place-items-center rounded-md text-muted-foreground/70 transition hover:bg-destructive/10 hover:text-destructive"
                                    title="Remove this user fibre"
                                  >
                                    <Trash2 className="size-3" />
                                  </button>
                                </div>
                              </div>

                              {/* User Fibre Cores Grid */}
                              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                                {uf.cores.map((uCore) => {
                                  const isConnected = Boolean(uCore.connectedToOutputCore);

                                  return (
                                    <div
                                      key={`${uf.id}-${uCore.coreIndex}`}
                                      className={cn(
                                        'flex items-center justify-between gap-2 min-w-0 rounded-lg border p-1.5 transition-colors',
                                        isConnected
                                          ? 'border-sky-500/50 bg-sky-500/10 dark:border-sky-500/40 dark:bg-sky-500/15'
                                          : 'border-border/60 bg-background/50 hover:bg-background/80',
                                      )}
                                    >
                                      <div className="flex items-start gap-2 min-w-0 flex-1">
                                        <span
                                          className="size-6 shrink-0 rounded-lg border border-white/80 shadow-sm dark:border-white/30"
                                          style={{ backgroundColor: uCore.color }}
                                          title={`Core colour for ${uCore.label}`}
                                        />

                                        <div className="flex flex-col min-w-0 gap-0.5">
                                          <input
                                            value={displayCoreLabel(uCore.label, uCore.coreIndex)}
                                            onChange={(e) =>
                                              handleUpdateUserCore(uf.id, uCore.coreIndex, {
                                                label: e.target.value,
                                              })
                                            }
                                            placeholder={tiaCoreLabel(uCore.coreIndex)}
                                            className="h-6 w-full rounded border border-transparent bg-transparent px-1 font-mono text-[11px] font-semibold outline-none transition focus:border-primary/40 focus:bg-background"
                                            title="Click to rename core"
                                          />

                                          <span
                                            className={cn(
                                              'text-[9px] font-semibold rounded px-1 py-0.2',
                                              isConnected
                                                ? 'text-sky-600 dark:text-sky-400 bg-sky-500/15'
                                                : 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/15',
                                            )}
                                          >
                                            {isConnected ? 'In Use' : 'Free'}
                                          </span>
                                        </div>
                                      </div>

                                      {isConnected ? (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          onClick={() =>
                                            handleDisconnectUserCore(uf.id, uCore.coreIndex)
                                          }
                                          className="h-6 text-[10px] font-semibold px-2 border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 shrink-0"
                                        >
                                          <Unlink className="size-2.5 mr-1" />
                                          Disconnect
                                        </Button>
                                      ) : (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          onClick={() =>
                                            handleConnectUserCore(uf.id, uCore.coreIndex)
                                          }
                                          className="h-6 text-[10px] font-semibold px-2 border-sky-500/40 text-sky-600 dark:text-sky-400 hover:bg-sky-500/15 shrink-0"
                                        >
                                          <Link2 className="size-2.5 mr-1" />
                                          Join with {displayCoreLabel(core.label, coreIndex + 1)}
                                        </Button>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="flex items-center justify-between rounded-xl border border-dashed border-border/70 bg-muted/20 px-3 py-2 text-[11px]">
                        <span className="text-muted-foreground text-[10.5px]">
                          No user fibre connected to this output core.
                        </span>
                        <button
                          type="button"
                          onClick={() => handleAddUserFibre(core.label)}
                          className="inline-flex items-center gap-1 font-semibold text-primary hover:underline text-[11px]"
                        >
                          <Cable className="size-3" />
                          + Attach User Fibre
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* ADDITIONAL SPLITTERS — each configured exactly like Splitter 1 */}
          <section className="space-y-3 rounded-2xl border border-white/60 bg-white/40 p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-start gap-2">
                <span className="mt-0.5 grid size-7 place-items-center rounded-lg bg-violet-500/10 text-violet-500">
                  <Split className="size-3.5" />
                </span>
                <div>
                  <p className="text-[12px] font-semibold">More splitters in this TJ</p>
                  <p className="text-[10px] text-muted-foreground">
                    Splitter 1 is configured above. Every splitter added here works exactly the
                    same: one feed core, one split ratio and its own output legs.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addExtraSplitter}
                className="h-7 gap-1 border-primary/30 px-2 text-[10.5px] text-primary hover:bg-primary/10"
              >
                <Plus className="size-3" />
                Add more splitter
              </Button>
            </div>

            {form.extraSplitters.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border px-3 py-4 text-center text-[11px] text-muted-foreground">
                <p>No extra splitters fitted.</p>
                <p className="mt-1">
                  Click{' '}
                  <button
                    type="button"
                    onClick={addExtraSplitter}
                    className="text-primary font-semibold hover:underline"
                  >
                    &quot;Add more splitter&quot;
                  </button>{' '}
                  to fit another splitter in this TJ.
                </p>
              </div>
            ) : null}

            {form.extraSplitters.map((extra, index) => {
              const ordinal = index + 2;
              const feedPower = upstreamPowerDbm(extra.inputCoreLabel);
              const outPower = extraOutputPower(extra);
              const loss = getSplitterLossDb(extra.ratio, 0.2);
              const extraAssessment = assessOpticalPower(outPower);
              const extraUpstream = initial
                ? findUpstreamPower(initial.id, extra.inputCoreLabel, tjs, olts, links)
                : null;

              return (
                <div key={extra.id} className="space-y-3">
                  {/* OPTICAL SPLITTER N */}
                  <section
                    id={`tj-splitter-${ordinal}`}
                    className="rounded-2xl border border-white/60 bg-white/40 p-3 dark:border-white/10 dark:bg-white/[0.03]"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-start gap-2">
                        <span className="mt-0.5 grid size-7 place-items-center rounded-lg bg-violet-500/10 text-violet-500">
                          <Split className="size-3.5" />
                        </span>
                        <div>
                          <p className="text-[12px] font-semibold">Optical Splitter {ordinal}</p>
                          <p className="text-[10px] text-muted-foreground">
                            One input core and one split ratio; its output legs are generated below
                            and priced from the feed power.
                          </p>
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => removeExtraSplitter(index)}
                        className="h-7 gap-1 px-2 text-[10.5px] text-muted-foreground hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="size-3" />
                        Remove
                      </Button>
                    </div>

                    <div className="mt-3 space-y-3 pt-2 border-t border-border/50">
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {/* Connect Input Core */}
                        <div className="space-y-1.5">
                          <Label className="text-[11px]">Splitter input core</Label>
                          <div className="flex h-9 items-center gap-2 rounded-lg border border-violet-500/30 bg-violet-500/[0.06] px-2">
                            <span className="shrink-0 rounded-md bg-violet-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-violet-700 dark:text-violet-300">
                              {feedDisplayName(extra.inputCoreLabel) || `S${ordinal}`}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                              Splitter {ordinal} input
                            </span>
                            <span className="ml-auto shrink-0 text-[9.5px] text-muted-foreground">
                              One input per splitter
                            </span>
                          </div>
                        </div>

                        {/* Split Ratio */}
                        <div className="space-y-1.5">
                          <Label htmlFor={`splitter-ratio-${ordinal}`} className="text-[11px]">
                            Split Ratio
                          </Label>
                          <Select
                            value={extra.ratio}
                            onValueChange={(value) => {
                              const ratio = value as SplitRatio;
                              const feed = upstreamPowerDbm(extra.inputCoreLabel);
                              const power =
                                feed !== null ? calculateOutputPower(feed, ratio, 0.2) : null;
                              updateExtraSplitter(index, {
                                ratio,
                                outputs: makeExtraOutputs(ratio, power, ordinal),
                              });
                              toast.info(`Updated to ${ratio} split. Outputs & power recalculated.`);
                            }}
                          >
                            <SelectTrigger id={`splitter-ratio-${ordinal}`} className="h-9">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {RATIO_SELECT_ITEMS.map((option) => (
                                <SelectItem
                                  key={`splitter-${ordinal}-${option.value}`}
                                  value={option.value}
                                >
                                  {option.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => autoGenerateExtraOutputs(index)}
                            className="h-7 w-full gap-1 border-primary/30 text-[10.5px] text-primary hover:bg-primary/10"
                          >
                            <Sparkles className="size-3" />
                            Auto-generate {extra.ratio} outputs
                          </Button>
                        </div>
                      </div>

                      {/* AUTOMATIC POWER CALCULATION CARD */}
                      <div
                        className={cn(
                          'rounded-xl border p-3 transition-colors',
                          extraAssessment
                            ? `${extraAssessment.bgTone} ${extraAssessment.borderTone}`
                            : 'border-white/60 bg-white/50 dark:border-white/10 dark:bg-white/[0.04]',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <Gauge className="size-4 text-violet-500" />
                            <span className="text-[11.5px] font-semibold">
                              Automatic Optical Power Budget
                            </span>
                          </div>
                          {extraAssessment ? (
                            <span
                              className={cn(
                                'rounded-md border px-2 py-0.5 text-[10px] font-semibold',
                                extraAssessment.badgeTone,
                              )}
                            >
                              {extraAssessment.label}
                            </span>
                          ) : null}
                        </div>

                        {extraUpstream ? (
                          <p className="mt-1 text-[10px] text-muted-foreground">
                            Feed read from {extraUpstream.sourceKind.toUpperCase()}{' '}
                            {extraUpstream.sourceCode}
                            {extraUpstream.sourceCore
                              ? ` · ${displayCoreLabel(extraUpstream.sourceCore)}`
                              : ''}{' '}
                            via {extraUpstream.fibreId}
                          </p>
                        ) : null}

                        <div className="mt-2.5 grid grid-cols-3 gap-2 text-center">
                          <div className="rounded-lg border border-white/60 bg-white/70 p-1.5 dark:border-white/10 dark:bg-white/[0.05]">
                            <p className="text-[9px] uppercase tracking-wider text-muted-foreground">
                              Feed Core ({feedDisplayName(extra.inputCoreLabel)})
                            </p>
                            <p className="mt-0.5 font-mono text-[12px] font-semibold">
                              {feedPower !== null
                                ? `${feedPower > 0 ? `+${feedPower}` : feedPower} dBm`
                                : 'Not set'}
                            </p>
                          </div>
                          <div className="rounded-lg border border-white/60 bg-white/70 p-1.5 dark:border-white/10 dark:bg-white/[0.05]">
                            <p className="text-[9px] uppercase tracking-wider text-muted-foreground">
                              Split Loss ({extra.ratio})
                            </p>
                            <p className="mt-0.5 font-mono text-[12px] font-semibold text-rose-500">
                              -{loss.toFixed(1)} dB
                            </p>
                          </div>
                          <div className="rounded-lg border border-white/60 bg-white/70 p-1.5 dark:border-white/10 dark:bg-white/[0.05]">
                            <p className="text-[9px] uppercase tracking-wider text-muted-foreground">
                              Output Power
                            </p>
                            <p className="mt-0.5 font-mono text-[12.5px] font-bold text-primary">
                              {outPower !== null ? `${outPower} dBm` : '—'}
                            </p>
                          </div>
                        </div>

                        {feedPower === null ? (
                          <p className="mt-2 text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                            💡 Link the feed core &quot;{feedDisplayName(extra.inputCoreLabel)}&quot;
                            to an upstream OLT or splitter leg to read the input power
                            automatically.
                          </p>
                        ) : extraAssessment ? (
                          <p className="mt-2 text-[10px] text-muted-foreground leading-relaxed">
                            {extraAssessment.description}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </section>

                  {/* SPLITTER N OUTPUTS & USER DROP CABLES */}
                  <section className="space-y-3 rounded-2xl border border-white/60 bg-white/40 p-3 dark:border-white/10 dark:bg-white/[0.03]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="grid size-7 place-items-center rounded-lg bg-sky-500/10 text-sky-500">
                          <Cable className="size-3.5" />
                        </span>
                        <div>
                          <p className="text-[12px] font-semibold">
                            Splitter {ordinal} ({extra.ratio}) Outputs & User Drop Cables
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            Optical Splitter Branches ({extra.ratio}) · Auto-calculated{' '}
                            {outPower !== null ? `${outPower} dBm` : 'dBm'}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => autoGenerateExtraOutputs(index)}
                          className="h-7 text-[10.5px] gap-1 px-2 border-primary/30 text-primary hover:bg-primary/10"
                        >
                          <Sparkles className="size-3" />
                          Auto-generate {extra.ratio} outputs
                        </Button>

                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => addExtraOutput(index)}
                          className="h-7 text-[10.5px] gap-1 px-2"
                        >
                          <Plus className="size-3" />
                          Add output core
                        </Button>
                      </div>
                    </div>

                    {/* Quick summary stats */}
                    {extra.outputs.length > 0 ? (
                      <div className="flex items-center justify-between text-[10.5px] text-muted-foreground px-0.5 border-b border-border/40 pb-1.5">
                        <span>
                          {extra.outputs.length}{' '}
                          {extra.outputs.length === 1 ? 'output core' : 'output cores'}
                        </span>
                        <span className="flex items-center gap-2">
                          <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                            {extra.outputs.filter((c) => (c.status ?? 'free') === 'free').length}{' '}
                            Free
                          </span>
                          <span>·</span>
                          <span className="text-sky-600 dark:text-sky-400 font-medium">
                            {extra.outputs.filter((c) => c.status === 'in_use').length} In Use
                          </span>
                          <span>·</span>
                          <span className="text-violet-600 dark:text-violet-400 font-medium">
                            {
                              form.userFibres.filter((uf) =>
                                extra.outputs.some((c) => c.label === uf.outputCoreLabel),
                              ).length
                            }{' '}
                            User{' '}
                            {form.userFibres.filter((uf) =>
                              extra.outputs.some((c) => c.label === uf.outputCoreLabel),
                            ).length === 1
                              ? 'Fibre'
                              : 'Fibres'}
                          </span>
                        </span>
                      </div>
                    ) : null}

                    {extra.outputs.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-border px-3 py-4 text-center text-[11px] text-muted-foreground">
                        <p>No output cores added yet.</p>
                        <p className="mt-1">
                          Click{' '}
                          <button
                            type="button"
                            onClick={() => autoGenerateExtraOutputs(index)}
                            className="text-primary font-semibold hover:underline"
                          >
                            &quot;Auto-generate {extra.ratio} outputs&quot;
                          </button>{' '}
                          or &quot;Add output core&quot; above.
                        </p>
                      </div>
                    ) : null}

                    {/* Output Cores Cards List */}
                    <div className="space-y-3">
                      {extra.outputs.map((out, outIndex) => {
                        const isOutputInUse = out.status === 'in_use';
                        const attachedFibres = form.userFibres.filter(
                          (uf) => uf.outputCoreLabel === out.label,
                        );
                        const hasSpliced = attachedFibres.some((uf) =>
                          uf.cores.some((c) => c.connectedToOutputCore),
                        );

                        return (
                          <div
                            key={`${extra.id}-out-${outIndex}`}
                            className={cn(
                              'rounded-2xl border p-3 space-y-3 transition-colors',
                              isOutputInUse
                                ? 'border-sky-500/40 bg-sky-500/[0.04] dark:border-sky-500/25 dark:bg-sky-500/[0.03]'
                                : 'border-emerald-500/30 bg-emerald-500/[0.02] dark:border-emerald-500/20 dark:bg-emerald-500/[0.02]',
                            )}
                          >
                            {/* Output Core Top Bar */}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                                <span
                                  className="size-7 shrink-0 rounded-lg border border-white/70 shadow-inner dark:border-white/20"
                                  style={{ backgroundColor: out.color }}
                                  title="Output core colour"
                                />

                                <input
                                  value={displayCoreLabel(out.label, outIndex + 1)}
                                  onChange={(e) =>
                                    updateExtraOutput(index, outIndex, {
                                      label: splitterLegLabel(
                                        ordinal,
                                        splitterLegBase(e.target.value),
                                      ),
                                    })
                                  }
                                  placeholder={tiaCoreLabel(outIndex + 1)}
                                  className="h-8 min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 text-[12px] font-semibold outline-none transition focus:border-primary/30 focus:bg-white/70 dark:focus:bg-white/[0.06]"
                                />

                                {out.powerDbm !== null && out.powerDbm !== undefined ? (
                                  <span className="shrink-0 font-mono text-[11px] font-semibold text-primary px-1.5 py-0.5 rounded bg-primary/10">
                                    {out.powerDbm} dBm
                                  </span>
                                ) : null}
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                {initial &&
                                (out.status !== 'free' ||
                                  attachedFibres.length > 0 ||
                                  Boolean(out.connectedLinkId)) ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() =>
                                      setCoreChange({
                                        scope: index + 1,
                                        fromLabel: out.label,
                                        toLabel: '',
                                      })
                                    }
                                    className="h-7 gap-1 px-2 text-[10.5px]"
                                    title="Move this leg's cables onto a free core of the same splitter"
                                  >
                                    <ArrowRightLeft className="size-3" />
                                    Change core
                                  </Button>
                                ) : null}

                                {/* Status Toggle Button */}
                                <button
                                  type="button"
                                  onClick={() => handleToggleExtraOutputStatus(index, outIndex)}
                                  title="Click to toggle status: Free or In Use"
                                  className={cn(
                                    'inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[10.5px] font-semibold transition active:scale-95',
                                    isOutputInUse
                                      ? 'border border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300 hover:bg-sky-500/25'
                                      : 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25',
                                  )}
                                >
                                  <span
                                    className={cn(
                                      'size-1.5 rounded-full',
                                      isOutputInUse ? 'bg-sky-500' : 'bg-emerald-500',
                                    )}
                                  />
                                  {isOutputInUse ? (
                                    <span>In Use{hasSpliced ? ' · Spliced' : ''}</span>
                                  ) : (
                                    <span>Free (Available)</span>
                                  )}
                                </button>

                                {/* Add User Fibre Button */}
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => handleAddUserFibre(out.label)}
                                  className="h-7 text-[10.5px] gap-1 px-2 border-dashed border-sky-500/40 text-sky-600 dark:text-sky-400 hover:bg-sky-500/10"
                                >
                                  <Cable className="size-3" />
                                  + User Fibre
                                </Button>

                                {/* Delete output core */}
                                <button
                                  type="button"
                                  onClick={() => removeExtraOutput(index, outIndex)}
                                  className="grid size-7 place-items-center rounded-lg text-muted-foreground/70 transition hover:bg-destructive/10 hover:text-destructive active:scale-90"
                                  title="Remove output core"
                                >
                                  <Trash2 className="size-3.5" />
                                </button>
                              </div>
                            </div>

                            {pendingCoreMoves(index + 1, out.label).map((move) => (
                              <p
                                key={`${move.fromLabel}-${move.toLabel}`}
                                className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[10px] font-medium text-amber-700 dark:text-amber-300"
                              >
                                Moves to {splitterNameForLeg(move.toLabel) ?? ''}{' '}
                        {displayCoreLabel(move.toLabel)} when you save.
                              </p>
                            ))}

                            {/* ATTACHED USER FIBRES */}
                            <AttachedUserFibres
                              fibres={attachedFibres}
                              outputCoreDisplayName={displayCoreLabel(out.label, outIndex + 1)}
                              onAttach={() => handleAddUserFibre(out.label)}
                              onRemoveFibre={handleRemoveUserFibre}
                              onUpdateFibre={handleUpdateUserFibre}
                              onUpdateCoreCount={handleUpdateUserFibreCoreCount}
                              onUpdateCore={handleUpdateUserCore}
                              onConnectCore={handleConnectUserCore}
                              onDisconnectCore={handleDisconnectUserCore}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </section>
                </div>
              );
            })}
          </section>

            </>
          ) : null}

          {/* FIBRE CUT REPAIR DETAILS (shown if Fibre Cut TJ or isCut toggle) */}
          {form.tjType === 'cut' || form.isCut ? (
            <section className="space-y-3 rounded-2xl border border-rose-500/30 bg-rose-500/[0.06] p-3">
              <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
                <Scissors className="size-4" />
                <span className="text-[12px] font-semibold uppercase tracking-[0.1em]">
                  Fibre Cut Incident & Splicing Status
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="cut-severity" className="text-[10.5px]">
                    Severity
                  </Label>
                  <Select
                    value={form.cutSeverity}
                    onValueChange={(value) => patch({ cutSeverity: value as CutSeverity })}
                  >
                    <SelectTrigger id="cut-severity" className="h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="minor">Minor · partial core loss</SelectItem>
                      <SelectItem value="major">Major · distribution link down</SelectItem>
                      <SelectItem value="outage">Outage · full trunk down</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="cut-repair-status" className="text-[10.5px]">
                    Repair Status
                  </Label>
                  <Select
                    value={form.repairStatus}
                    onValueChange={(val) => patch({ repairStatus: val as CutRepairStatus })}
                  >
                    <SelectTrigger id="cut-repair-status" className="h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="cut_unresolved">🔴 Active Cut / Unresolved</SelectItem>
                      <SelectItem value="splicing_in_progress">🟡 Splicing In Progress</SelectItem>
                      <SelectItem value="restored">🟢 Spliced & Restored</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="otdr-distance" className="text-[10.5px]">
                    OTDR Fault Distance (m)
                  </Label>
                  <Input
                    id="otdr-distance"
                    type="number"
                    placeholder="1250"
                    value={form.faultDistanceMeters}
                    onChange={(e) => patch({ faultDistanceMeters: e.target.value })}
                    className="h-9 font-mono text-[11px]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <Label htmlFor="damaged-cores" className="text-[10.5px]">
                    Damaged Cores
                  </Label>
                  <Input
                    id="damaged-cores"
                    type="number"
                    placeholder="0"
                    value={form.damagedCores}
                    readOnly
                    disabled={Boolean(prefillCores && prefillCores.length > 0)}
                    onChange={(e) => patch({ damagedCores: e.target.value })}
                    className="h-9 font-mono text-[11px]"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="restored-cores" className="text-[10.5px]">
                    Restored Cores
                  </Label>
                  <Input
                    id="restored-cores"
                    type="number"
                    placeholder="0"
                    value={form.restoredCores}
                    readOnly
                    onChange={(e) => patch({ restoredCores: e.target.value })}
                    className="h-9 font-mono text-[11px]"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="cut-reason" className="text-[10.5px]">
                  Root Cause / Incident Description
                </Label>
                <Textarea
                  id="cut-reason"
                  placeholder="Road excavation severed the 24F aerial cable near the bridge pillar."
                  value={form.cutReason}
                  onChange={(event) => patch({ cutReason: event.target.value })}
                  className="min-h-[56px] text-[11.5px]"
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor="restoration-notes" className="text-[10.5px]">
                  Restoration / TJ Box Closure Notes
                </Label>
                <Input
                  id="restoration-notes"
                  placeholder="Tray #2 re-spliced with heat shrink tubes; TJ sealed with silica gel."
                  value={form.restorationNotes}
                  onChange={(e) => patch({ restorationNotes: e.target.value })}
                  className="h-9 text-[11.5px]"
                />
              </div>

              <div className="space-y-2 rounded-xl border border-rose-500/20 bg-white/50 p-2.5 dark:border-white/10 dark:bg-white/[0.03]">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <Label className="text-[10.5px] font-semibold">Fibre cores — join/splice each core</Label>
                    {form.fibreId ? (
                      <p className="mt-0.5 text-[10px] text-muted-foreground">
                        Fibre: <span className="font-mono font-semibold text-foreground">{form.fibreId}</span>
                        {cutTubeGroups.length > 0
                          ? ` · ${cutTubeGroups.length} tubes · ${form.cores.length} cores`
                          : ''}
                      </p>
                    ) : null}
                  </div>
                  {cutCable && cutCableCoreCount > 0 && cutCableCoreCount !== form.cores.length ? (
                    <Button
                      type="button"
                      variant="subtle"
                      size="sm"
                      className="h-7 shrink-0 px-2 text-[10.5px]"
                      onClick={loadCutCoresFromCable}
                      title="Replace this joint's strands with the cable's own cores"
                    >
                      <Cable className="size-3" />
                      Reload {cutCableCoreCount} cores
                    </Button>
                  ) : (
                    <span className="text-[10px] text-muted-foreground">
                      {cutTubeGroups.length > 0 ? 'Tube by tube, then join' : 'Edit name, then join'}
                    </span>
                  )}
                </div>
                {form.cores.length === 0 ? (
                  <div className="space-y-1.5 rounded-lg border border-dashed border-border px-3 py-3 text-center">
                    <p className="text-[11px] text-muted-foreground">No cores for this fibre.</p>
                    {cutCable ? (
                      <Button
                        type="button"
                        variant="subtle"
                        size="sm"
                        className="h-7 px-2 text-[10.5px]"
                        onClick={loadCutCoresFromCable}
                      >
                        <Plus className="size-3" />
                        Load {cutCableCoreCount} cores from this cable
                      </Button>
                    ) : null}
                  </div>
                ) : cutTubeGroups.length > 0 ? (
                  <div className="space-y-2">
                    {cutTubeGroups.map((group) => {
                      const joined = group.strands.filter(
                        ({ core }) => core.status === 'spliced' || core.status === 'in_use',
                      ).length;
                      const cut = group.strands.filter(
                        ({ core }) => (core.status ?? 'free') === 'damaged',
                      ).length;
                      return (
                        <div
                          key={`cut-tube-${group.tube}`}
                          className="space-y-1.5 rounded-xl border border-rose-500/15 bg-white/40 p-1.5 dark:border-white/10 dark:bg-white/[0.02]"
                        >
                          <div className="flex items-center gap-2 px-0.5">
                            <span
                              className="size-3 shrink-0 rounded-full border border-white/70 shadow-inner dark:border-white/20"
                              style={{ backgroundColor: tubeColor(group.tube) }}
                              title={`Tube ${group.tube} · TIA ${tubeName(group.tube)}`}
                            />
                            <p className="text-[9.5px] font-semibold uppercase tracking-[0.12em]">
                              Tube {group.tube} · {tubeName(group.tube)}
                            </p>
                            <span className="font-mono text-[9px] text-muted-foreground">
                              {group.size} cores · {joined} joined
                              {cut > 0 ? ` · ${cut} cut` : ''}
                            </span>
                            <span className="h-px flex-1 bg-border/60" />
                          </div>
                          {group.strands.map(({ core, index }) => (
                            <CutCoreRow
                              key={`${core.label}-${index}`}
                              core={core}
                              index={index}
                              displayName={plainColourLabel(displayCoreLabel(core.label, index + 1))}
                              isJoined={core.status === 'spliced' || core.status === 'in_use'}
                              onRename={(label) => renameCutCore(index, label)}
                              onToggle={() => toggleCutCore(index)}
                            />
                          ))}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {form.cores.map((core, index) => (
                      <CutCoreRow
                        key={`${core.label}-${index}`}
                        core={core}
                        index={index}
                        displayName={displayCoreLabel(core.label, index + 1)}
                        isJoined={core.status === 'spliced' || core.status === 'in_use'}
                        onRename={(label) => renameCutCore(index, label)}
                        onToggle={() => toggleCutCore(index)}
                      />
                    ))}
                  </div>
                )}
              </div>
            </section>
          ) : null}

          {/* PON POWER TELEMETRY DETAILS (shown if PON Power TJ) */}
          {form.tjType === 'pon_power' ? (
            <section className="space-y-3 rounded-2xl border border-amber-500/30 bg-amber-500/[0.06] p-3">
              <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
                <Zap className="size-4" />
                <span className="text-[12px] font-semibold uppercase tracking-[0.1em]">
                  PON Optical Power & OLT Telemetry
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2.5">
                <div className="space-y-1">
                  <Label htmlFor="wavelength" className="text-[10.5px]">
                    Wavelength
                  </Label>
                  <Select
                    value={form.wavelength}
                    onValueChange={(val) => patch({ wavelength: val })}
                  >
                    <SelectTrigger id="wavelength" className="h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1490nm (GPON Downstream)">1490 nm (GPON Downstream)</SelectItem>
                      <SelectItem value="1310nm (GPON Upstream)">1310 nm (GPON Upstream)</SelectItem>
                      <SelectItem value="1577nm (XGS-PON Downstream)">1577 nm (XGS-PON 10G)</SelectItem>
                      <SelectItem value="1270nm (XGS-PON Upstream)">1270 nm (XGS-PON Upstream)</SelectItem>
                      <SelectItem value="1550nm (CATV / RF Overlay)">1550 nm (CATV Overlay)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-2.5 text-[11px] leading-relaxed text-amber-900 dark:text-amber-200">
                <p>
                  <strong>Optical Power Budget:</strong> Input core {feedDisplayName(form.inputCoreLabel)} power ({inputPowerNum !== null ? `${inputPowerNum > 0 ? `+${inputPowerNum}` : inputPowerNum} dBm` : 'not set'}) minus{' '}
                  {form.splitterEnabled ? `${splitterLossDb.toFixed(1)} dB splitter loss` : '0 dB loss'} gives{' '}
                  <span className="font-bold font-mono">
                    {outputPowerDbm !== null ? `${outputPowerDbm} dBm` : '—'}
                  </span>{' '}
                  at subscriber drops.
                </p>
              </div>
            </section>
          ) : null}

          {/* GENERAL FIELD NOTES */}
          <section className="space-y-1.5">
            <Label htmlFor="tj-notes">Field notes & splice tray details</Label>
            <Textarea
              id="tj-notes"
              placeholder="Splice tray allocation, enclosure pole mount ID, technician contact…"
              value={form.notes}
              onChange={(event) => patch({ notes: event.target.value })}
              className="min-h-[56px] text-[12px]"
            />
          </section>

          {error ? (
            <div className="flex items-start gap-2 rounded-xl border border-destructive/25 bg-destructive/10 px-3 py-2.5 text-[12px] text-destructive">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              {initial ? 'Save changes' : 'Add TJ'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>

      <Dialog
        open={Boolean(coreChange && changeSource)}
        onOpenChange={(next) => {
          if (!next) setCoreChange(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Change output core</DialogTitle>
            <DialogDescription>
              {coreChange
                ? `${splitterLabelForScope(coreChange.scope)} · move its cable links and user drop cables onto any free leg in this TJ.`
                : ''}
            </DialogDescription>
          </DialogHeader>
          {coreChange && changeSource ? (
            <DialogBody className="space-y-3">
              <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/[0.06] px-2.5 py-2 text-[11.5px]">
                <span
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: changeSource.color }}
                />
                <span className="min-w-0 flex-1 truncate font-semibold">
                  {displayCoreLabel(changeSource.label)}
                </span>
                <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[9.5px] font-semibold text-muted-foreground">
                  {changeSource.status === 'damaged' ? 'Cut' : 'In use'}
                </span>
                <span className="shrink-0 text-[9.5px] uppercase tracking-wide text-muted-foreground">
                  current
                </span>
              </div>

              {coreMoveTargets(coreChange.fromLabel).length === 0 ? (
                <p className="rounded-xl border border-dashed border-border px-3 py-3 text-center text-[11px] text-muted-foreground">
                  This TJ has no free output core to move onto.
                </p>
              ) : (
                <div className="space-y-2">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                    Move onto
                  </p>
                  {outputCoreGroups().map((group) => {
                    const targets = coreMoveTargets(coreChange.fromLabel).filter(
                      (target) => target.scope === group.scope,
                    );
                    if (targets.length === 0) return null;
                    return (
                      <div key={group.scope} className="space-y-1">
                        <p className="text-[9.5px] font-semibold uppercase tracking-[0.1em] text-muted-foreground/80">
                          {group.label}
                        </p>
                        {targets.map(({ core, position }) => (
                          <button
                            key={core.label}
                            type="button"
                            onClick={() =>
                              setCoreChange((current) =>
                                current ? { ...current, toLabel: core.label } : current,
                              )
                            }
                            className={cn(
                              'flex w-full items-center gap-2 rounded-xl border px-2.5 py-1.5 text-left text-[11px] transition',
                              coreChange.toLabel === core.label
                                ? 'border-primary/50 bg-primary/10'
                                : 'border-border/60 hover:border-primary/40',
                            )}
                          >
                            <span
                              className="size-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: core.color }}
                            />
                            <span className="min-w-0 flex-1 truncate font-medium">
                              {displayCoreLabel(core.label, position + 1)}
                            </span>
                            <span className="shrink-0 rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                              Free
                            </span>
                          </button>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}

              <p className="text-[10px] leading-relaxed text-muted-foreground">
                Applied when you save. The old core is left as{' '}
                {changeSource.status === 'damaged' ? 'Cut' : 'Free'}.
              </p>
            </DialogBody>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={() => setCoreChange(null)}>
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={!coreChange?.toLabel} onClick={queueCoreMove}>
              Move cables
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SubAreaDialog
        open={subAreaFormOpen}
        onOpenChange={setSubAreaFormOpen}
        areaId={form.areaId === 'none' ? '' : form.areaId}
        areaName={activeArea ? `${activeArea.districtName} · ${activeArea.name}` : 'this area'}
        onSaved={(saved) => {
          setSubAreas((list) =>
            list.some((item) => item.id === saved.id) ? list : [...list, saved],
          );
          patch({ subAreaId: saved.id });
        }}
      />
    </Dialog>
  );
}
