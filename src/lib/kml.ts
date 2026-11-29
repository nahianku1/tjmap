import {
  MAP_TRANSFER_FORMAT,
  MAP_TRANSFER_VERSION,
  type MapTransferFile,
} from './map-transfer';
import type {
  Core,
  DeviceKind,
  FibreLink,
  LinkCore,
  LinkPathPoint,
  Olt,
  Onu,
  Splitter,
  Tj,
  UserFibre,
} from './types';
import { TIA_CORE_NAMES, tiaCoreColor, tiaCoreLabel } from './fibre-cores';

/** How far a route line may sit from its device marker to still count as joined. */
const MAX_ENDPOINT_DISTANCE_M = 300;
const MAX_DEVICES = 500;
const MAX_LINKS = 500;
const MAX_CODE = 40;
const MAX_NAME = 80;
const MAX_FIBRE_ID = 80;
const CORE_LABEL = 'Core 01';
const CORE_COLOR = '#22d3ee';

export interface KmlDeviceCounts {
  tjs: number;
  olts: number;
  onus: number;
  links: number;
  skippedLines: number;
}

/** One KML folder, turned into its own sub-area when imported into an area. */
export interface KmlLayer {
  name: string;
  file: MapTransferFile;
}

/** What the import dialog hands over: the whole snapshot plus optional layers. */
export interface KmlImportPayload {
  file: MapTransferFile;
  /** One entry per KML layer when Google Earth data lands in an area. */
  layers: KmlLayer[] | null;
}

export interface KmlConversion {
  file: MapTransferFile;
  layers: KmlLayer[];
  counts: KmlDeviceCounts;
  warnings: string[];
}

export interface KmlContext {
  area: { id: string; name: string } | null;
  subArea: { id: string; name: string } | null;
}

interface KmlDevice {
  kind: DeviceKind;
  id: string;
  label: string;
  layer: string;
  lat: number;
  lng: number;
  notes: string | null;
  spec: DeviceSpec;
}

/** Core usage parsed out of a placemark's free text. */
interface ParsedCoreUse {
  label: string;
  status: 'free' | 'in_use';
}

/** One splitter output leg and whatever it is patched to. */
interface ParsedOutputLeg {
  label: string;
  status: 'free' | 'in_use';
  remoteCoreLabel: string | null;
  remoteRef: string | null;
  userId: string | null;
}

/** Device details recovered from placemark text (splitter, cores, power, users). */
interface DeviceSpec {
  fibreId: string | null;
  inputCoreCount: number | null;
  inputPowerDbm: number | null;
  cores: ParsedCoreUse[];
  splitter: {
    ratio: string | null;
    inputCoreLabel: string | null;
    inputPowerDbm: number | null;
    outputPowerDbm: number | null;
    outputs: ParsedOutputLeg[];
  } | null;
}

function emptySpec(): DeviceSpec {
  return { fibreId: null, inputCoreCount: null, inputPowerDbm: null, cores: [], splitter: null };
}

interface KmlLine {
  name: string;
  layer: string;
  points: LinkPathPoint[];
}

function localName(element: Element): string {
  return (element.localName ?? element.tagName).toLowerCase();
}

function directChild(element: Element, name: string): Element | null {
  for (const child of Array.from(element.children)) {
    if (localName(child) === name) return child;
  }
  return null;
}

function directText(element: Element, name: string): string | null {
  const value = directChild(element, name)?.textContent?.trim();
  return value ? value : null;
}

function stripHtml(value: string): string {
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Like stripHtml but keeps block boundaries as line breaks for spec parsing. */
function stripHtmlLines(value: string): string[] {
  return value
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|tr|td|h[1-6]|ul|ol|table|dd|dt)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/** Folder names above a placemark, outermost first (e.g. “Network / OLT cabinets”). */
function folderPath(placemark: Element): string {
  const parts: string[] = [];
  let parent = placemark.parentElement;
  while (parent) {
    if (localName(parent) === 'folder') {
      const name = directText(parent, 'name');
      if (name) parts.unshift(name);
    }
    parent = parent.parentElement;
  }
  return parts.join(' / ');
}

/**
 * The Google Earth layer a placemark belongs to: the outermost folder under the
 * document. Placemarks outside any folder fall back to the document name.
 */
function layerName(placemark: Element, fallback: string): string {
  let name: string | null = null;
  let parent = placemark.parentElement;
  while (parent) {
    if (localName(parent) === 'folder') {
      const folderName = directText(parent, 'name');
      if (folderName) name = folderName;
    }
    parent = parent.parentElement;
  }
  return name?.trim() || fallback;
}

/** Values from ExtendedData that usually carry the device category. */
function typeHints(placemark: Element): string {
  const values: string[] = [];
  for (const element of Array.from(placemark.querySelectorAll('SimpleData, Data'))) {
    const key = (element.getAttribute('name') ?? '').toLowerCase();
    if (!/type|kind|category|class|device/.test(key)) continue;
    const value =
      localName(element) === 'data'
        ? (element.querySelector('value')?.textContent ?? '')
        : (element.textContent ?? '');
    if (value.trim()) values.push(value.trim());
  }
  return values.join(' ');
}

function classify(name: string, hints: string, path: string): DeviceKind {
  const haystack = `${path} ${hints} ${name}`.toLowerCase();
  const startsWith = (prefix: string) => name.trim().toLowerCase().startsWith(prefix);
  if (startsWith('olt') || /\bolts?\b/.test(haystack)) return 'olt';
  if (startsWith('onu') || /\bonus?\b/.test(haystack)) return 'onu';
  return 'tj';
}

/** Parses KML “lng,lat[,alt]” tuples separated by whitespace. */
function parseCoordinateList(text: string | null | undefined): { lat: number; lng: number }[] {
  if (!text) return [];
  const points: { lat: number; lng: number }[] = [];
  for (const tuple of text.trim().split(/\s+/)) {
    const [lngRaw, latRaw] = tuple.split(',');
    const lng = Number(lngRaw);
    const lat = Number(latRaw);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
    points.push({ lat, lng });
  }
  return points;
}

function haversineMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function nearestDevice(
  point: { lat: number; lng: number },
  devices: KmlDevice[],
): { device: KmlDevice; distance: number } | null {
  let best: { device: KmlDevice; distance: number } | null = null;
  for (const device of devices) {
    const distance = haversineMeters(point, device);
    if (!best || distance < best.distance) best = { device, distance };
  }
  return best;
}

function deviceCores() {
  return [{ label: CORE_LABEL, color: CORE_COLOR, count: 1, status: 'free' as const }];
}

function now(): string {
  return new Date().toISOString();
}

function specCore(label: string, fallbackIndex: number): Core {
  const known = TIA_CORE_NAMES.some(
    (name) => name.toLowerCase() === label.toLowerCase(),
  );
  const position = known ? tiaPosition(label) : fallbackIndex;
  return {
    label,
    color: tiaCoreColor(position),
    count: 1,
    status: 'free',
  };
}

function toTj(device: KmlDevice): Tj {
  const spec = device.spec;
  const cores: Core[] =
    spec.cores.length > 0
      ? spec.cores.map((core, index) => ({
          ...specCore(core.label, index + 1),
          status: core.status,
        }))
      : deviceCores();

  const userFibres: UserFibre[] = [];
  const splitter: Splitter | null = spec.splitter
    ? {
        enabled: true,
        ratio: spec.splitter.ratio,
        inputCoreLabel: spec.splitter.inputCoreLabel,
        inputPowerDbm: spec.splitter.inputPowerDbm,
        outputPowerDbm: spec.splitter.outputPowerDbm,
        outputs: spec.splitter.outputs.map((leg, index) => {
          let connectedUserFibreId: string | null = null;
          if (leg.userId) {
            const fibreId = `uf-${device.id}-${userFibres.length + 1}`;
            userFibres.push({
              id: fibreId,
              outputCoreLabel: leg.label,
              label: leg.userId,
              color: '#0284c7',
              coreCount: 1,
              connectedCoreIndex: null,
              cores: [
                {
                  coreIndex: 1,
                  label: leg.remoteCoreLabel ?? tiaCoreLabel(1),
                  color: tiaCoreColor(tiaPosition(leg.remoteCoreLabel)),
                  status: 'in_use',
                  connectedToOutputCore: true,
                },
              ],
            });
            connectedUserFibreId = fibreId;
          }
          return {
            ...specCore(leg.label, index + 1),
            status: leg.status,
            connectedUserCoreLabel: leg.remoteCoreLabel,
            connectedUserFibreId,
          };
        }),
      }
    : null;

  return {
    id: device.id,
    code: device.label.slice(0, MAX_CODE),
    name: null,
    tjType: 'box',
    lat: device.lat,
    lng: device.lng,
    address: null,
    notes: device.notes,
    fibreId: spec.fibreId,
    inputPowerDbm: spec.splitter?.inputPowerDbm ?? spec.inputPowerDbm,
    cores,
    outputCores: [],
    splitter: splitter ?? { enabled: false, outputs: [] },
    splitters: splitter ? [splitter] : [],
    userFibres,
    isCut: false,
    cutReason: null,
    cutSeverity: null,
    cutData: null,
    ponData: null,
    areaId: null,
    areaName: null,
    districtId: null,
    districtName: null,
    oltId: null,
    olt: null,
    createdAt: now(),
    updatedAt: now(),
  };
}

function toOlt(device: KmlDevice): Olt {
  return {
    id: device.id,
    code: device.label.slice(0, MAX_CODE),
    name: device.label.slice(0, MAX_NAME),
    brand: null,
    ponPort: null,
    uplinkPort: null,
    ponPorts: [],
    ethernetPorts: [],
    fibreId: null,
    notes: device.notes,
    areaId: null,
    areaName: null,
    subAreaId: null,
    subAreaName: null,
    districtId: null,
    districtName: null,
    lat: device.lat,
    lng: device.lng,
    tjCount: 0,
    createdAt: now(),
    updatedAt: now(),
  };
}

function toOnu(device: KmlDevice, index: number): Onu {
  return {
    id: device.id,
    username: device.label.slice(0, MAX_NAME),
    macAddress: null,
    vlanId: null,
    fibreId: `KML-ONU-${index + 1}`,
    ponType: 'gpon',
    onuClass: 'B+',
    // One PON input port, like a real ONU: no colour and no core name.
    cores: [{ label: 'PON', status: 'free' }],
    notes: device.notes,
    lat: device.lat,
    lng: device.lng,
    areaId: null,
    areaName: null,
    subAreaId: null,
    subAreaName: null,
    districtId: null,
    districtName: null,
    createdAt: now(),
    updatedAt: now(),
  };
}

function toLink(
  id: string,
  fibreId: string,
  from: KmlDevice,
  to: KmlDevice,
  path: LinkPathPoint[],
  notes: string | null,
): FibreLink {
  const cores: LinkCore[] = [
    {
      index: 1,
      label: CORE_LABEL,
      color: CORE_COLOR,
      status: 'connected',
      fromCoreLabel: CORE_LABEL,
      toCoreLabel: CORE_LABEL,
    },
  ];
  return {
    id,
    fromKind: from.kind,
    toKind: to.kind,
    fromTjId: from.kind === 'tj' ? from.id : null,
    fromOltId: from.kind === 'olt' ? from.id : null,
    fromOnuId: from.kind === 'onu' ? from.id : null,
    toTjId: to.kind === 'tj' ? to.id : null,
    toOltId: to.kind === 'olt' ? to.id : null,
    toOnuId: to.kind === 'onu' ? to.id : null,
    fromCode: from.label,
    toCode: to.label,
    fromName: null,
    toName: null,
    fromLat: from.lat,
    fromLng: from.lng,
    toLat: to.lat,
    toLng: to.lng,
    fibreId,
    cableType: null,
    coreCount: 1,
    fromCoreLabel: CORE_LABEL,
    toCoreLabel: CORE_LABEL,
    cores,
    path,
    subAreaId: null,
    subAreaName: null,
    status: 'active',
    lengthM: null,
    attenuationDbPerKm: 0.5,
    spliceCount: 0,
    connectionLossDb: 0.2,
    color: null,
    notes,
    createdAt: now(),
    updatedAt: now(),
  };
}

const TIA_NAME_RE = new RegExp(`\\b(${TIA_CORE_NAMES.join('|')})\\b`, 'i');

/** Canonical TIA colour name found in a text fragment, or null. */
function colourIn(text: string): string | null {
  const match = text.match(TIA_NAME_RE);
  if (!match) return null;
  const index = TIA_CORE_NAMES.findIndex(
    (name) => name.toLowerCase() === match[1].toLowerCase(),
  );
  return index >= 0 ? TIA_CORE_NAMES[index] : null;
}

/** 1-based TIA position of a colour name (1 when unknown). */
function tiaPosition(label: string | null | undefined): number {
  const index = TIA_CORE_NAMES.findIndex(
    (name) => name.toLowerCase() === (label ?? '').toLowerCase(),
  );
  return index >= 0 ? index + 1 : 1;
}

function capColour(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
}

/** Every ExtendedData value on the placemark, joined as extra parse text. */
function extendedText(placemark: Element): string {
  const values: string[] = [];
  for (const element of Array.from(placemark.querySelectorAll('SimpleData, Data'))) {
    const value =
      localName(element) === 'data'
        ? (element.querySelector('value')?.textContent ?? element.textContent ?? '')
        : (element.textContent ?? '');
    if (value.trim()) values.push(value.trim());
  }
  return values.join('\n');
}

/**
 * Reads the free-text conventions used on joint markers — e.g.
 * "Input Fiber: 4C, Fid-9277", numbered core lines ("1. Blue (Input Core)
 * X 1:8 Splitter", "2. Orange = free"), a splitter block with
 * "Input Laser: -8dbm / Output Laser: -19dbm" and output legs like
 * "3. Green + Blue (2C-76526) (User-Id=Redbasuda)" — into the fields the app
 * models: incoming cores, splitter ratio/powers, output legs, user fibres.
 */
function parseDeviceSpec(text: string): DeviceSpec {
  const spec = emptySpec();
  const input = text.match(/input\s*fib(?:er|re)\s*:\s*(?:\((\d+)\s*C\)|(\d+)\s*C)?[^,\n]*,?\s*Fid[-\s#]?([A-Za-z0-9-]+)/i);
  if (input) {
    spec.inputCoreCount = Number(input[1] ?? input[2]) || null;
    spec.fibreId = input[3];
  }

  const inputPower =
    text.match(/input\s+(?:laser|power|dbm)\s*[:=]?\s*(-?\d+(?:\.\d+)?)\s*dbm/i) ??
    text.match(/input\s*[:=]\s*(-?\d+(?:\.\d+)?)\s*dbm/i);
  if (inputPower) spec.inputPowerDbm = Number(inputPower[1]);

  const outputSectionAt = text.search(/output\s*core/i);
  const inputSection = outputSectionAt >= 0 ? text.slice(0, outputSectionAt) : text;
  const outputSection = outputSectionAt >= 0 ? text.slice(outputSectionAt) : '';

  const ratioMatch = text.match(/(\d{1,2})\s*:\s*(\d{1,3})\s*split/i);
  const fallbackRatio = ratioMatch ? null : text.match(/\b1\s*:\s*(\d{1,3})\b/);
  const ratio = ratioMatch ? `${ratioMatch[1]}:${ratioMatch[2]}` : fallbackRatio ? `1:${fallbackRatio[1]}` : null;
  const outputPower = text.match(/output\s+(?:laser|power|dbm)\s*[:=]?\s*(-?\d+(?:\.\d+)?)\s*dbm/i);

  const cores = new Map<string, ParsedCoreUse>();
  let inputCoreLabel: string | null = null;
  for (const rawLine of inputSection.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /input\s*fib|output|laser|dbm|^-{3,}$/.test(line)) continue;
    const colour = colourIn(line);
    if (!colour) continue;
    const feedsSplitter = /input\s*core|splitter|X\s*\d+\s*:/i.test(line);
    const status: ParsedCoreUse['status'] = feedsSplitter ? 'in_use' : 'free';
    if (feedsSplitter && !inputCoreLabel) inputCoreLabel = colour;
    const existing = cores.get(colour);
    if (!existing || (existing.status === 'free' && status === 'in_use')) {
      cores.set(colour, { label: colour, status });
    }
  }
  spec.cores = [...cores.values()];

  const outputs: ParsedOutputLeg[] = [];
  for (const rawLine of outputSection.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /output\s*core\s*:?$/i.test(line)) continue;
    const colour = colourIn(line);
    if (!colour) continue;
    const rest = line.slice(line.toLowerCase().indexOf(colour.toLowerCase()) + colour.length);
    const leg: ParsedOutputLeg = {
      label: colour,
      status: 'free',
      remoteCoreLabel: null,
      remoteRef: null,
      userId: null,
    };
    if (!/\bfree\b/i.test(rest)) {
      leg.status = 'in_use';
      leg.remoteCoreLabel = colourIn(rest);
      const user = rest.match(/user[-\s]?id\s*=\s*([^)\s]+)/i);
      if (user) leg.userId = user[1];
      const refs = [...rest.matchAll(/\(([^)]+)\)/g)]
        .map((match) => match[1].trim())
        .filter((value) => value && !/user[-\s]?id/i.test(value));
      if (refs.length > 0) leg.remoteRef = refs.join(', ');
    }
    outputs.push(leg);
  }

  if (ratio || inputCoreLabel || outputs.length > 0) {
    spec.splitter = {
      ratio,
      inputCoreLabel,
      inputPowerDbm: inputPower ? Number(inputPower[1]) : null,
      outputPowerDbm: outputPower ? Number(outputPower[1]) : null,
      outputs,
    };
  }
  return spec;
}

/** Unions two parsed specs; the richer value wins field by field. */
function mergeSpecs(a: DeviceSpec, b: DeviceSpec): DeviceSpec {
  const merged = emptySpec();
  merged.fibreId = a.fibreId ?? b.fibreId;
  merged.inputCoreCount = a.inputCoreCount ?? b.inputCoreCount;
  merged.inputPowerDbm = a.inputPowerDbm ?? b.inputPowerDbm;

  const cores = new Map<string, ParsedCoreUse>();
  for (const core of [...a.cores, ...b.cores]) {
    const existing = cores.get(core.label);
    if (!existing || (existing.status === 'free' && core.status === 'in_use')) {
      cores.set(core.label, core);
    }
  }
  merged.cores = [...cores.values()];

  if (a.splitter || b.splitter) {
    const sa = a.splitter;
    const sb = b.splitter;
    const outputs = new Map<string, ParsedOutputLeg>();
    for (const leg of [...(sa?.outputs ?? []), ...(sb?.outputs ?? [])]) {
      const existing = outputs.get(leg.label);
      if (!existing || (existing.status === 'free' && leg.status === 'in_use')) {
        outputs.set(leg.label, leg);
      }
    }
    merged.splitter = {
      ratio: sa?.ratio ?? sb?.ratio ?? null,
      inputCoreLabel: sa?.inputCoreLabel ?? sb?.inputCoreLabel ?? null,
      inputPowerDbm: sa?.inputPowerDbm ?? sb?.inputPowerDbm ?? null,
      outputPowerDbm: sa?.outputPowerDbm ?? sb?.outputPowerDbm ?? null,
      outputs: [...outputs.values()],
    };
  }
  return merged;
}

interface ParsedKml {
  devices: KmlDevice[];
  links: FibreLink[];
  /** Layer names in document order. */
  layers: string[];
  linksByLayer: Map<string, FibreLink[]>;
  skippedLines: number;
  warnings: string[];
}

/** Converts KML placemarks: points become devices, lines become fibre links. */
export function parseKml(kml: string): ParsedKml {
  const doc = new DOMParser().parseFromString(kml, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('That KML file could not be read. Export it again from Google Earth or My Maps.');
  }

  const placemarks = Array.from(doc.querySelectorAll('Placemark'));
  if (placemarks.length === 0) {
    throw new Error('No placemarks were found in this file.');
  }

  const documentElement = Array.from(doc.getElementsByTagName('Document'))[0] ?? null;
  const defaultLayer =
    (documentElement ? directText(documentElement, 'name') : null)?.trim() || 'KML import';

  const devices: KmlDevice[] = [];
  const lines: KmlLine[] = [];
  const layerOrder: string[] = [];
  const warnings: string[] = [];
  let truncatedDevices = false;
  let truncatedLines = false;

  const rememberLayer = (layer: string) => {
    if (!layerOrder.includes(layer)) layerOrder.push(layer);
  };

  for (const placemark of placemarks) {
    const name = directText(placemark, 'name') ?? '';
    const description = directText(placemark, 'description');
    const notes = description ? stripHtml(description).slice(0, 400) || null : null;
    const spec = parseDeviceSpec(
      [name, ...stripHtmlLines(description ?? ''), extendedText(placemark)].join('\n'),
    );
    const path = folderPath(placemark);
    const hints = typeHints(placemark);
    const layer = layerName(placemark, defaultLayer);

    for (const point of Array.from(placemark.getElementsByTagName('Point'))) {
      const coords = parseCoordinateList(point.getElementsByTagName('coordinates')[0]?.textContent);
      for (const coordinate of coords) {
        if (devices.length >= MAX_DEVICES) {
          truncatedDevices = true;
          break;
        }
        const kind = classify(name, hints, path);
        const fallback = `KML-${kind.toUpperCase()}-${devices.length + 1}`;
        const trimmed = name.trim();
        rememberLayer(layer);
        devices.push({
          kind,
          id: `kml-device-${devices.length + 1}`,
          label: trimmed.length >= 2 ? trimmed.slice(0, MAX_NAME) : fallback,
          layer,
          lat: coordinate.lat,
          lng: coordinate.lng,
          notes,
          spec,
        });
      }
    }

    for (const line of Array.from(placemark.getElementsByTagName('LineString'))) {
      const coords = parseCoordinateList(line.getElementsByTagName('coordinates')[0]?.textContent);
      if (coords.length < 2) continue;
      if (lines.length >= MAX_LINKS) {
        truncatedLines = true;
        continue;
      }
      lines.push({ name: name.trim(), layer, points: coords });
    }
  }

  if (truncatedDevices) {
    warnings.push(`Only the first ${MAX_DEVICES} device markers were converted.`);
  }
  if (truncatedLines) {
    warnings.push(`Only the first ${MAX_LINKS} route lines were converted.`);
  }
  if (devices.length === 0) {
    warnings.push('The file has no point placemarks, so no devices were created.');
  }

  // Placemark sets often repeat the same joint/OLT/ONU; merge them into one
  // device, unioning whatever splitter/core/power details each copy carried.
  const mergedDevices: KmlDevice[] = [];
  const deviceIndex = new Map<string, KmlDevice>();
  let mergedDuplicates = 0;
  for (const device of devices) {
    const key = `${device.kind}:${device.label.trim().toLowerCase()}`;
    const existing = deviceIndex.get(key);
    if (!existing) {
      deviceIndex.set(key, device);
      mergedDevices.push(device);
      continue;
    }
    mergedDuplicates += 1;
    existing.spec = mergeSpecs(existing.spec, device.spec);
    if (!existing.notes && device.notes) existing.notes = device.notes;
  }
  if (mergedDuplicates > 0) {
    warnings.push(`${mergedDuplicates} duplicate device marker${mergedDuplicates === 1 ? ' was' : 's were'} merged into the existing device${mergedDuplicates === 1 ? '' : 's'}.`);
  }

  const links: FibreLink[] = [];
  const linksByLayer = new Map<string, FibreLink[]>();
  const seenLinks = new Set<string>();
  let duplicateLinks = 0;
  let skippedLines = 0;
  for (const [index, line] of lines.entries()) {
    const first = line.points[0];
    const last = line.points[line.points.length - 1];
    const from = nearestDevice(first, mergedDevices);
    const to = nearestDevice(last, mergedDevices);
    if (
      !from ||
      !to ||
      from.distance > MAX_ENDPOINT_DISTANCE_M ||
      to.distance > MAX_ENDPOINT_DISTANCE_M ||
      from.device.id === to.device.id
    ) {
      skippedLines += 1;
      continue;
    }
    const fibreId =
      line.name.length >= 2 ? line.name.slice(0, MAX_FIBRE_ID) : `KML-LINK-${index + 1}`;
    const path = line.points.slice(1, -1).map((point) => ({ lat: point.lat, lng: point.lng }));
    const link = toLink(
      `kml-link-${links.length + 1}`,
      fibreId,
      from.device,
      to.device,
      path,
      null,
    );
    // The same span drawn twice merges into one link.
    const linkKey = [from.device.id, to.device.id].sort().join('|') + `|${fibreId.toLowerCase()}`;
    if (seenLinks.has(linkKey)) {
      duplicateLinks += 1;
      continue;
    }
    seenLinks.add(linkKey);
    links.push(link);
    rememberLayer(line.layer);
    const bucket = linksByLayer.get(line.layer);
    if (bucket) bucket.push(link);
    else linksByLayer.set(line.layer, [link]);
  }
  if (duplicateLinks > 0) {
    warnings.push(`${duplicateLinks} duplicate route line${duplicateLinks === 1 ? ' was' : 's were'} merged into the existing link${duplicateLinks === 1 ? '' : 's'}.`);
  }
  if (skippedLines > 0) {
    warnings.push(
      `${skippedLines} route line${skippedLines === 1 ? '' : 's'} had no device marker within ${MAX_ENDPOINT_DISTANCE_M} m of the ends and ${skippedLines === 1 ? 'was' : 'were'} skipped.`,
    );
  }

  return { devices: mergedDevices, links, layers: layerOrder, linksByLayer, skippedLines, warnings };
}

/** Builds the app's import snapshot from converted KML content. */
export function kmlToMapTransfer(kml: string, context: KmlContext): KmlConversion {
  const parsed = parseKml(kml);

  function buildFile(devices: KmlDevice[], links: FibreLink[]): MapTransferFile {
    const tjs: Tj[] = [];
    const olts: Olt[] = [];
    const onus: Onu[] = [];
    let onuIndex = 0;
    for (const device of devices) {
      if (device.kind === 'olt') olts.push(toOlt(device));
      else if (device.kind === 'onu') onus.push(toOnu(device, onuIndex++));
      else tjs.push(toTj(device));
    }
    return {
      format: MAP_TRANSFER_FORMAT,
      version: MAP_TRANSFER_VERSION,
      exportedAt: new Date().toISOString(),
      areaId: context.area?.id ?? null,
      areaName: context.area?.name ?? null,
      subAreaId: context.subArea?.id ?? null,
      subAreaName: context.subArea?.name ?? null,
      subAreas: context.subArea ? [{ id: context.subArea.id, name: context.subArea.name }] : [],
      olts,
      tjs,
      onus,
      links,
    };
  }

  const file = buildFile(parsed.devices, parsed.links);
  const layers = parsed.layers.map((name) => ({
    name,
    file: buildFile(
      parsed.devices.filter((device) => device.layer === name),
      parsed.linksByLayer.get(name) ?? [],
    ),
  }));

  return {
    file,
    layers,
    counts: {
      tjs: file.tjs.length,
      olts: file.olts.length,
      onus: file.onus.length,
      links: file.links.length,
      skippedLines: parsed.skippedLines,
    },
    warnings: parsed.warnings,
  };
}

/** Reads a plain .kml file and converts it to the map format. */
export async function convertKmlFile(file: File, context: KmlContext): Promise<KmlConversion> {
  const kml = await file.text();

  if (!/<kml[\s>]/i.test(kml) && !/<Placemark[\s>]/i.test(kml)) {
    throw new Error('That file does not contain KML placemarks.');
  }
  return kmlToMapTransfer(kml, context);
}
