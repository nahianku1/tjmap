import type { Core, DeviceKind, FibreLink, Olt, Onu, Tj, UserFibreCore } from './types';

const FALLBACK_COLOR = '#22d3ee';

/** Colour of a joint strand: an input core, a splitter leg or a user-fibre core. */
function tjCoreColor(tj: Tj | undefined, label: string | null): string | null {
  if (!tj || !label) return null;
  const splitters = tj.splitters?.length ? tj.splitters : tj.splitter ? [tj.splitter] : [];
  const pools: (Core | UserFibreCore)[][] = [
    tj.cores ?? [],
    tj.outputCores ?? [],
    ...splitters.map((splitter) => splitter?.outputs ?? []),
    ...(tj.userFibres ?? []).map((fibre) => fibre.cores ?? []),
  ];
  for (const pool of pools) {
    const core = pool.find((item) => item.label === label);
    if (core?.color) return core.color;
  }
  return null;
}

/** The core label recorded for one end of the span: the first connected strand. */
function connectedLabel(link: FibreLink, end: 'from' | 'to'): string | null {
  const stored = end === 'from' ? link.fromCoreLabel : link.toCoreLabel;
  if (stored) return stored;
  const key = end === 'from' ? 'fromCoreLabel' : 'toCoreLabel';
  return (link.cores ?? []).find((core) => core[key])?.[key] ?? null;
}

/**
 * Colour of the cable strand landing on one end. OLTs and ONUs have no coloured
 * cores of their own, so their end takes the colour of the strand patched there.
 */
function strandColor(link: FibreLink, end: 'from' | 'to'): string | null {
  const keys = {
    from: 'fromCoreLabel',
    to: 'toCoreLabel',
  } as const;
  const key = keys[end];
  const label = connectedLabel(link, end);
  const cores = link.cores ?? [];
  const row =
    (label ? cores.find((core) => core[key] === label) : undefined) ??
    cores.find((core) => core.status === 'connected') ??
    cores[0];
  return row?.color ?? null;
}

export interface LinkColors {
  /** Colour drawn at the from end of the span. */
  from: string;
  /** Colour drawn at the to end of the span. */
  to: string;
  /** True when both ends share one colour, so the span is drawn in one colour. */
  solid: boolean;
}

/**
 * A span is coloured by the cores patched at its ends instead of a manual link
 * colour: an OLT–TJ span takes the joint's core colour end to end, and a TJ–ONU
 * drop takes both the joint's core colour and the ONU's strand colour.
 */
export function linkColors(
  link: FibreLink,
  devices: { tjs: Tj[]; olts: Olt[]; onus: Onu[] },
): LinkColors {
  const tjById = new Map(devices.tjs.map((tj) => [tj.id, tj]));
  const fromStrand = strandColor(link, 'from');
  const toStrand = strandColor(link, 'to');

  const endColor = (end: 'from' | 'to', kind: DeviceKind): string => {
    const strand = end === 'from' ? fromStrand : toStrand;
    if (kind === 'tj') {
      const tj = tjById.get((end === 'from' ? link.fromTjId : link.toTjId) ?? '');
      const color = tjCoreColor(tj, connectedLabel(link, end));
      if (color) return color;
    }
    return strand ?? FALLBACK_COLOR;
  };

  const from = endColor('from', link.fromKind);
  const to = endColor('to', link.toKind);
  const kinds = new Set<DeviceKind>([link.fromKind, link.toKind]);

  // A cabinet has no cores of its own, so the span keeps the joint's core colour
  // all the way to the OLT.
  if (kinds.has('olt') && kinds.has('tj')) {
    const jointColor = link.fromKind === 'tj' ? from : to;
    return { from: jointColor, to: jointColor, solid: true };
  }

  return { from, to, solid: from === to };
}
