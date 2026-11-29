import type { Core, Olt, OltInput, Onu, OnuInput, Splitter, Tj, TjInput } from '@/lib/types';

/** The single device held by Ctrl+C. Links are deliberately not copyable. */
export type CopiedDevice =
  | { kind: 'tj'; device: Tj }
  | { kind: 'olt'; device: Olt }
  | { kind: 'onu'; device: Onu };

/** Nudge applied after a paste so repeated copies never stack on one coordinate. */
export const COPY_STAGGER = 0.00012;

interface Placement {
  lat: number;
  lng: number;
  areaId: string | null;
  subAreaId: string | null;
}

/** A `-COPY`, `-COPY2`, … code that no known device already uses. */
export function nextCopyCode(base: string, taken: Set<string>, maxLength: number): string {
  let attempt = 1;
  for (;;) {
    const suffix = attempt === 1 ? '-COPY' : `-COPY${attempt}`;
    const head = base.slice(0, Math.max(2, maxLength - suffix.length));
    const candidate = `${head}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
    attempt += 1;
  }
}

/** A `<name> copy`, `<name> copy 2`, … name that is free among `taken`. */
export function nextCopyName(base: string, taken: Set<string>, maxLength: number): string {
  let attempt = 1;
  for (;;) {
    const suffix = attempt === 1 ? ' copy' : ` copy ${attempt}`;
    const head = base.slice(0, Math.max(2, maxLength - suffix.length));
    const candidate = `${head}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
    attempt += 1;
  }
}

/** Adds a short random token, used when a copied code collides outside this map. */
export function withCopyToken(value: string, maxLength: number): string {
  const suffix = `-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  return `${value.slice(0, Math.max(2, maxLength - suffix.length))}${suffix}`;
}

/** A fresh locally-administered unicast address for a copied ONU. */
export function freshMacAddress(): string {
  const bytes = Array.from({ length: 5 }, () => Math.floor(Math.random() * 256));
  return ['02', ...bytes.map((byte) => byte.toString(16).padStart(2, '0').toUpperCase())].join(':');
}

/** What the toast calls a copied device. */
export function copiedLabel(copied: CopiedDevice): string {
  return copied.kind === 'onu' ? copied.device.username : copied.device.code;
}

/** A duplicated core starts unpatched: no link, no user fibre, no reading. */
function freeCore(core: Core): Core {
  return { label: core.label, color: core.color, count: core.count, status: 'free' };
}

function copySplitter(splitter: Splitter): Splitter {
  return {
    enabled: splitter.enabled,
    ratio: splitter.ratio ?? null,
    inputCoreLabel: splitter.inputCoreLabel ?? null,
    lossDb: splitter.lossDb ?? null,
    outputs: (splitter.outputs ?? []).map(freeCore),
  };
}

/**
 * A joint copy keeps its hardware layout (cores, splitters, type) but carries
 * none of the source's links, splices, fibres or power readings.
 */
export function copyTjInput(
  tj: Tj,
  placement: Placement & { code: string; name?: string },
): TjInput {
  const splitters = (tj.splitters?.length ? tj.splitters : [tj.splitter])
    .filter(Boolean)
    .map(copySplitter);
  return {
    code: placement.code,
    name: placement.name,
    // The server treats tjType 'cut' as a live fault, so a copy is a plain box.
    tjType: tj.tjType === 'cut' ? 'box' : tj.tjType,
    lat: placement.lat,
    lng: placement.lng,
    notes: tj.notes ?? undefined,
    cores: (tj.cores ?? []).map(freeCore),
    outputCores: (tj.outputCores ?? []).map(freeCore),
    splitter: splitters[0] ?? { enabled: false, ratio: null, outputs: [] },
    splitters,
    isCut: false,
    areaId: placement.areaId,
    subAreaId: placement.subAreaId,
  };
}

/**
 * An OLT copy keeps its chassis, ports and output levels, but starts with no
 * feed cable, no port VLANs and no member joints.
 */
export function copyOltInput(
  olt: Olt,
  placement: Placement & { code: string; name: string },
): OltInput {
  return {
    name: placement.name,
    code: placement.code,
    oltType: olt.oltType,
    brand: olt.brand ?? null,
    ponPort: olt.ponPort ?? undefined,
    uplinkPort: olt.uplinkPort ?? undefined,
    ponPorts: (olt.ponPorts ?? []).map((port) => ({
      label: port.label,
      name: port.name ?? null,
      outputDbm: port.outputDbm ?? null,
      vlanId: null,
    })),
    ethernetPorts: (olt.ethernetPorts ?? []).map((port) => ({
      label: port.label,
      speed: port.speed,
      vlanId: null,
    })),
    notes: olt.notes ?? undefined,
    areaId: placement.areaId,
    subAreaId: placement.subAreaId,
    lat: placement.lat,
    lng: placement.lng,
  };
}

/**
 * An ONU copy is a new subscriber: fresh MAC, no VLAN (the server assigns one)
 * and no drop cable, so it shares nothing with the original.
 */
export function copyOnuInput(
  onu: Onu,
  placement: Placement & { username: string },
): OnuInput {
  return {
    username: placement.username,
    macAddress: freshMacAddress(),
    vlanId: null,
    ponType: onu.ponType,
    onuClass: onu.onuClass,
    notes: onu.notes ?? undefined,
    areaId: placement.areaId,
    subAreaId: placement.subAreaId,
    lat: placement.lat,
    lng: placement.lng,
  };
}
