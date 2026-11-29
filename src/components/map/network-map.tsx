'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useTheme } from 'next-themes';
import { Cable, Loader2, X } from 'lucide-react';
import type { DeviceKind, FibreLink, LinkPathPoint, Olt, Onu, Tj } from '@/lib/types';
import type { DevicePort } from '@/lib/device-ports';
import { cn, coordinateText, coordinatesText, formatDistance, primaryCore } from '@/lib/utils';
import { linkColors } from '@/lib/link-colors';
import {
  haversineMeters,
  pathLengthMeters,
  polygonAreaM2,
  polygonPerimeterMeters,
  routeCoordinates,
  routeLengthMeters,
  routeMidpoint,
} from '@/lib/route';
import {
  MeasurePanel,
  type MeasureKind,
  type MeasureMode,
} from '@/components/map/measure-panel';

export type MapMode =
  | 'idle'
  | 'add-tj'
  | 'add-cut-tj'
  | 'add-olt'
  | 'add-onu'
  | 'draw-link'
  /** Click a device, pick a port, click the far device, pick its port — no modal. */
  | 'connect'
  /** Route planner: the next map click sets the endpoint being picked. */
  | 'route'
  /** Multi-select mode: click devices or drag marquee box to select multiple devices. */
  | 'select';

/** Route planner highlight drawn above the cable graph. */
export interface MapRouteOverlay {
  /** Links that make up the shortest path. */
  linkIds: string[];
  /** Approaches from free endpoints to their snapped fibre nodes (street geometry or straight drop). */
  drops: { coordinates: [number, number][] }[];
  /** Free-point start pin. */
  start: { lat: number; lng: number; label: string } | null;
  /** Free-point destination pin. */
  target: { lat: number; lng: number; label: string } | null;
  /** Changes when the path, a free endpoint or a street leg changes. */
  signature: string;
}

interface NetworkMapProps {
  tjs: Tj[];
  links: FibreLink[];
  olts: Olt[];
  onus?: Onu[];
  onSelectOlt: (id: string) => void;
  onSelectOnu?: (id: string) => void;
  mode: MapMode;
  selectedTjId: string | null;
  selectedLinkId: string | null;
  selectedOltId?: string | null;
  selectedOnuId?: string | null;
  focus?: { lng: number; lat: number; zoom?: number; nonce: number } | null;
  /** Area camera. When omitted the map frames the whole country. */
  initialView?: { lat: number; lng: number; zoom: number } | null;
  /** Area extent. Preferred over `initialView` so the whole area always fits. */
  initialBounds?: { minLat: number; maxLat: number; minLng: number; maxLng: number } | null;
  /** Identifies the camera context (e.g. the area id) so switching areas reframes. */
  cameraScope?: string;
  /** True once the view context (e.g. area data) is resolved so the camera can be framed. */
  viewReady?: boolean;
  pinnedLocation?: {
    lat: number;
    lng: number;
    title: string;
    subtitle?: string;
    pinOnly?: boolean;
  } | null;
  onSelectTj: (id: string) => void;
  onSelectLink: (id: string) => void;
  onMapClick: (point: { lng: number; lat: number }) => void;
  /** Latest pointer position over the map, or null once it leaves; used to paste. */
  onPointerMove?: (point: { lat: number; lng: number } | null) => void;
  /** Ctrl/⌘-clicked device: toggled in the copy selection, panel stays closed. */
  onCtrlSelectDevice?: (device: { kind: DeviceKind; id: string }) => void;
  /** Ids in the copy selection, drawn with the copy-ready ring. */
  copySelectedIds?: Set<string>;
  /** Waypoints of the cable route being drawn for a link. */
  drawPath?: LinkPathPoint[];
  onDrawPoint?: (point: { lng: number; lat: number }) => void;
  onMoveDrawPoint?: (index: number, point: { lng: number; lat: number }) => void;
  onFinishDraw?: () => void;
  onBackgroundClick: () => void;
  onClearPinnedLocation?: () => void;
  onAddTjAtPinnedLocation?: (point: { lat: number; lng: number; address: string }) => void;
  onAddOltAtPinnedLocation?: (point: { lat: number; lng: number; address: string }) => void;
  onAddOnuAtPinnedLocation?: (point: { lat: number; lng: number; address: string }) => void;
  /** Admins can drag devices to new coordinates; the move is committed on drop. */
  canMoveDevices?: boolean;
  onMoveDevice?: (move: {
    kind: 'tj' | 'olt' | 'onu';
    id: string;
    lat: number;
    lng: number;
  }) => void;
  /** Saves a dragged cable route (its waypoint coordinates). */
  onMoveLinkPath?: (id: string, path: LinkPathPoint[]) => void;
  /** Device whose ports the connection tool is showing in its anchored popover. */
  connectTarget?: {
    kind: DeviceKind;
    id: string;
    code: string;
    name: string | null;
    lat?: number;
    lng?: number;
  } | null;
  /** Ports of `connectTarget`, free and occupied, for the connection tool. */
  connectPorts?: DevicePort[];
  /** A device was clicked while the connection tool is active. */
  onConnectDevice?: (device: { kind: DeviceKind; id: string }) => void;
  onPickConnectPort?: (label: string) => void;
  onCancelConnectTarget?: () => void;
  /** Shortest-route highlight produced by the route planner. */
  routeOverlay?: MapRouteOverlay | null;
  /** A device was clicked while the route planner is picking endpoints. */
  onRouteDevice?: (device: { kind: DeviceKind; id: string }) => void;
  /** Multi-select devices state */
  selectedDeviceIds?: Set<string>;
  onToggleSelectDevice?: (device: { kind: DeviceKind; id: string }) => void;
  onSelectDevicesInBox?: (devices: Array<{ kind: DeviceKind; id: string }>, append?: boolean) => void;
  /** Right-clicked device; `x`/`y` are client pixels for placing the menu. */
  onContextMenuDevice?: (menu: { kind: DeviceKind; id: string; x: number; y: number }) => void;
  /** Right-clicked cable, resolved with the same hit-test as a left click. */
  onContextMenuLink?: (menu: { id: string; x: number; y: number }) => void;
}

const TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTRIBUTION = '© OpenStreetMap contributors';
const MAX_BOUNDS = L.latLngBounds([
  [18.2, 84.5],
  [28.6, 96.5],
]);
/** Screen-space grab radius for link hit-testing, in pixels. */
const HIT_RADIUS_PX = 12;

const PARALLEL_LINK_GAP_PX = 7;
const PARALLEL_LABEL_GAP_PX = 40;

interface LinkLane {
  /** Perpendicular pixel shift for the line itself. */
  offset: number;
  /** Along-route pixel shift for the link label, so IDs do not stack. */
  stagger: number;
}

function linkEndKey(link: FibreLink, side: 'from' | 'to'): string {
  if (side === 'from') {
    if (link.fromTjId) return `tj:${link.fromTjId}`;
    if (link.fromOltId) return `olt:${link.fromOltId}`;
    if (link.fromOnuId) return `onu:${link.fromOnuId}`;
    return `${link.fromLat.toFixed(5)},${link.fromLng.toFixed(5)}`;
  }
  if (link.toTjId) return `tj:${link.toTjId}`;
  if (link.toOltId) return `olt:${link.toOltId}`;
  if (link.toOnuId) return `onu:${link.toOnuId}`;
  return `${link.toLat.toFixed(5)},${link.toLng.toFixed(5)}`;
}

/**
 * Links between the same two devices otherwise draw on top of each other, so
 * each one is fanned out with a small pixel offset perpendicular to its route.
 */
function linkParallelLanes(links: FibreLink[]): Map<string, LinkLane> {
  const groups = new Map<string, FibreLink[]>();
  links.forEach((link) => {
    const from = linkEndKey(link, 'from');
    const to = linkEndKey(link, 'to');
    const key = from === to ? from : [from, to].sort().join('|');
    const group = groups.get(key);
    if (group) group.push(link);
    else groups.set(key, [link]);
  });

  const lanes = new Map<string, LinkLane>();
  groups.forEach((group) => {
    if (group.length < 2) return;
    const ordered = [...group].sort((a, b) => a.id.localeCompare(b.id));
    ordered.forEach((link, index) => {
      const step = index - (ordered.length - 1) / 2;
      // A link stored in the opposite direction would otherwise offset to the
      // same side as its neighbour.
      const reversed = linkEndKey(link, 'from') !== linkEndKey(ordered[0], 'from');
      lanes.set(link.id, {
        offset: step * PARALLEL_LINK_GAP_PX * (reversed ? -1 : 1),
        stagger: step * PARALLEL_LABEL_GAP_PX,
      });
    });
  });
  return lanes;
}

function samePath(a: LinkPathPoint[], b: LinkPathPoint[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (point, index) =>
        Math.abs(point.lat - b[index].lat) < 1e-7 &&
        Math.abs(point.lng - b[index].lng) < 1e-7,
    )
  );
}

/** Route as Leaflet [lat, lng] pairs. */
function linkRouteLatLngs(link: FibreLink): [number, number][] {
  return routeCoordinates(link.fromLat, link.fromLng, link.toLat, link.toLng, link.path).map(
    ([lng, lat]) => [lat, lng] as [number, number],
  );
}

/**
 * Leaflet has no per-feature line offset, so parallel-link lanes are baked into
 * the geometry: each vertex is shifted perpendicular to the route by the lane's
 * pixel offset, converted to metres at the current zoom.
 */
function offsetRouteLatLngs(
  map: L.Map,
  coords: [number, number][],
  offsetPx: number,
): [number, number][] {
  if (!offsetPx || coords.length < 2) return coords;
  const zoom = map.getZoom();
  const lat0 = coords[0][0];
  const cosLat = Math.cos((lat0 * Math.PI) / 180);
  const metersPerPx = (156543.03392 * cosLat) / Math.pow(2, zoom);
  const offsetM = offsetPx * metersPerPx;
  const mxPerDeg = 111319.490793 * cosLat;
  const myPerDeg = 111319.490793;

  const pts = coords.map(([lat, lng]) => [lng * mxPerDeg, lat * myPerDeg] as const);
  const shifted = pts.map((point, index) => {
    const prev = pts[Math.max(0, index - 1)];
    const next = pts[Math.min(pts.length - 1, index + 1)];
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    // Perpendicular unit normal (-dy, dx) / len.
    return [point[0] - (dy / len) * offsetM, point[1] + (dx / len) * offsetM] as const;
  });
  return shifted.map(([x, y]) => [y / myPerDeg, x / mxPerDeg] as [number, number]);
}

function linkRouteWithLane(
  map: L.Map,
  link: FibreLink,
  lanes: Map<string, LinkLane>,
): [number, number][] {
  const coords = linkRouteLatLngs(link);
  const lane = lanes.get(link.id);
  return lane?.offset ? offsetRouteLatLngs(map, coords, lane.offset) : coords;
}

/** Piecewise-linear width matching the old MapLibre zoom stops. */
function zoomWidth(zoom: number, stops: [number, number][]): number {
  if (zoom <= stops[0][0]) return stops[0][1];
  for (let index = 1; index < stops.length; index += 1) {
    const [z1, w1] = stops[index - 1];
    const [z2, w2] = stops[index];
    if (zoom <= z2) {
      const t = (zoom - z1) / (z2 - z1);
      return w1 + (w2 - w1) * t;
    }
  }
  return stops[stops.length - 1][1];
}

/** Blends a hex colour toward white (ratio > 0) or black (ratio < 0). */
function mixHex(hex: string, ratio: number): string {
  const value = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return hex;
  const target = ratio >= 0 ? 255 : 0;
  const amount = Math.abs(ratio);
  const channels = [0, 2, 4].map((offset) => {
    const channel = parseInt(value.slice(offset, offset + 2), 16);
    return Math.round(channel + (target - channel) * amount)
      .toString(16)
      .padStart(2, '0');
  });
  return `#${channels.join('')}`;
}

/**
 * Colour of the travelling dashes drawn over a span. The dashes are tinted away
 * from the core colour under them, otherwise the animated pattern would sit
 * invisibly on a line of the same colour.
 */
function flowColor(color: string): string {
  const value = color.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return '#67e8f9';
  const [red, green, blue] = [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16));
  const luminance = (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
  return mixHex(color, luminance > 0.6 ? -0.5 : 0.72);
}

/**
 * Splits a Leaflet [lat, lng] route into its two halves at the halfway point,
 * so each end of a span can be drawn in the colour of its own core.
 */
function splitRouteHalf(coords: [number, number][]): {
  near: [number, number][];
  far: [number, number][];
} {
  if (coords.length < 2) return { near: coords, far: coords };
  const segmentLengths: number[] = [];
  let total = 0;
  for (let index = 1; index < coords.length; index += 1) {
    const length = haversineMeters(
      coords[index - 1][0],
      coords[index - 1][1],
      coords[index][0],
      coords[index][1],
    );
    segmentLengths.push(length);
    total += length;
  }
  if (total === 0) return { near: coords, far: coords };

  let remaining = total / 2;
  for (let index = 0; index < segmentLengths.length; index += 1) {
    if (remaining <= segmentLengths[index]) {
      const ratio = segmentLengths[index] === 0 ? 0 : remaining / segmentLengths[index];
      const [lat1, lng1] = coords[index];
      const [lat2, lng2] = coords[index + 1];
      const middle: [number, number] = [
        lat1 + (lat2 - lat1) * ratio,
        lng1 + (lng2 - lng1) * ratio,
      ];
      return {
        near: [...coords.slice(0, index + 1), middle],
        far: [middle, ...coords.slice(index + 1)],
      };
    }
    remaining -= segmentLengths[index];
  }
  return { near: coords, far: coords };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

/** Lucide-style icon markup shared by the device pins. */
function pinIcon(paths: string, size = 14): string {
  return `<svg class="tj-marker__icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

// Terminal joint: a fibre split/splice node.
const TJ_ICON = pinIcon(
  '<path d="M16 3h5v5"/><path d="M8 3H3v5"/><path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3"/><path d="m15 9 6-6"/>',
);
// OLT: a rack-mounted optical line terminal.
const OLT_ICON = pinIcon(
  '<rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/>',
);
// ONU: the subscriber's wireless router.
const ONU_ICON = pinIcon(
  '<path d="M12 20h.01"/><path d="M2 8.82a15 15 0 0 1 20 0"/><path d="M5 12.859a10 10 0 0 1 14 0"/><path d="M8.5 16.429a5 5 0 0 1 7 0"/>',
);

function buildMarkerContent(tj: Tj): string {
  const isCut = tj.isCut || tj.tjType === 'cut';
  const isPon = tj.tjType === 'pon_power';
  return `
    ${isCut ? '<span class="tj-marker__pulse"></span>' : ''}
    <span class="tj-marker__pin">
      ${TJ_ICON}
      ${isCut ? '<span class="tj-marker__cut-badge">!</span>' : isPon ? '<span class="tj-marker__cut-badge" style="background:#f59e0b;color:#000;font-size:6px;">⚡</span>' : ''}
    </span>
    <span class="tj-marker__chip">${escapeHtml(tj.code)}${isPon ? ' · PON' : ''}</span>
  `;
}

function buildOnuMarkerContent(onu: Onu): string {
  return `
    <span class="onu-marker__pin">
      ${ONU_ICON}
    </span>
    <span class="tj-marker__chip onu-marker__chip">${escapeHtml(onu.username || onu.fibreId || 'ONU')}</span>
  `;
}

function buildOltMarkerContent(olt: Olt): string {
  return `
    <span class="olt-marker__tile">
      ${OLT_ICON}
    </span>
    <span class="tj-marker__chip olt-marker__chip">${escapeHtml(olt.code)}</span>
  `;
}

type MarkerAnchor = 'center' | 'bottom';

interface MarkerEntry {
  marker: L.Marker;
  /** The content element inside the icon wrapper (button/div). */
  el: HTMLElement;
  /** The anchor wrapper — carries pixel offsets for labels. */
  wrap: HTMLElement;
}

/** Wraps content so the marker's visual anchor lands on the coordinate. */
function markerIcon(content: HTMLElement, anchor: MarkerAnchor): L.DivIcon {
  const wrap = document.createElement('div');
  wrap.className = anchor === 'bottom' ? 'mk-bottom' : 'mk-center';
  wrap.appendChild(content);
  return L.divIcon({
    html: wrap,
    className: '',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function makeMarker(
  map: L.Map,
  lat: number,
  lng: number,
  content: HTMLElement,
  anchor: MarkerAnchor = 'center',
  draggable = false,
): MarkerEntry {
  const icon = markerIcon(content, anchor);
  const marker = L.marker([lat, lng], { icon, draggable, keyboard: false });
  marker.addTo(map);
  return { marker, el: content, wrap: icon.options.html as HTMLElement };
}

interface LinkLayerSet {
  link: FibreLink;
  view: number;
  styleKey: string;
  /** The half nearest the from device, drawn in that end's core colour. */
  glow: L.Polyline;
  line: L.Polyline;
  flow: L.Polyline;
  /** The half nearest the to device, drawn in that end's core colour. */
  farGlow: L.Polyline;
  farLine: L.Polyline;
  farFlow: L.Polyline;
}

interface LayerGroups {
  glow: L.FeatureGroup;
  lines: L.FeatureGroup;
  flow: L.FeatureGroup;
  draftGlow: L.Polyline;
  draft: L.Polyline;
  measureArea: L.FeatureGroup;
  measureLine: L.Polyline;
  selected: L.FeatureGroup;
  routeGlow: L.FeatureGroup;
  route: L.FeatureGroup;
  drop: L.FeatureGroup;
}

export function NetworkMap({
  tjs,
  links,
  olts,
  onus = [],
  onSelectOlt,
  onSelectOnu,
  mode,
  selectedTjId,
  selectedLinkId,
  selectedOltId = null,
  selectedOnuId = null,
  focus,
  initialView,
  initialBounds,
  cameraScope,
  viewReady = true,
  pinnedLocation,
  onSelectTj,
  onSelectLink,
  onMapClick,
  onPointerMove,
  onCtrlSelectDevice,
  copySelectedIds,
  drawPath = [],
  onDrawPoint,
  onMoveDrawPoint,
  onFinishDraw,
  onBackgroundClick,
  onClearPinnedLocation,
  onAddTjAtPinnedLocation,
  onAddOltAtPinnedLocation,
  onAddOnuAtPinnedLocation,
  canMoveDevices = false,
  onMoveDevice,
  onMoveLinkPath,
  connectTarget = null,
  connectPorts = [],
  onConnectDevice,
  onPickConnectPort,
  onCancelConnectTarget,
  routeOverlay = null,
  onRouteDevice,
  selectedDeviceIds,
  onToggleSelectDevice,
  onSelectDevicesInBox,
  onContextMenuDevice,
  onContextMenuLink,
}: NetworkMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const [selectionBox, setSelectionBox] = useState<{
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
  } | null>(null);
  const devicesRef = useRef({ tjs, olts, onus });
  devicesRef.current = { tjs, olts, onus };
  const markerRef = useRef<Map<string, MarkerEntry>>(new Map());
  const oltMarkerRef = useRef<Map<string, MarkerEntry>>(new Map());
  const onuMarkerRef = useRef<Map<string, MarkerEntry>>(new Map());
  const labelRef = useRef<Map<string, MarkerEntry>>(new Map());
  const bendMarkerRef = useRef<L.Marker[]>([]);
  const routeMarkerRef = useRef<L.Marker[]>([]);
  const drawCursorRef = useRef<{ lng: number; lat: number } | null>(null);
  const pinnedMarkerRef = useRef<L.Marker | null>(null);
  const routeStartMarkerRef = useRef<L.Marker | null>(null);
  const routeTargetMarkerRef = useRef<L.Marker | null>(null);
  const routeOverlayRef = useRef<MapRouteOverlay | null>(routeOverlay);
  const pointerMoveRef = useRef(onPointerMove);
  pointerMoveRef.current = onPointerMove;
  const { resolvedTheme } = useTheme();
  const [ready, setReady] = useState(false);
  const [zoomVersion, setZoomVersion] = useState(0);
  const [connectAnchor, setConnectAnchor] = useState<{ x: number; y: number } | null>(null);

  const modeRef = useRef<MapMode>(mode);
  const linksRef = useRef(links);
  const selectedLinkRef = useRef(selectedLinkId);
  const drawPathRef = useRef(drawPath);
  drawPathRef.current = drawPath;
  const moveCallbacks = useRef({ onMoveDevice, onMoveLinkPath });
  moveCallbacks.current = { onMoveDevice, onMoveLinkPath };
  const canMoveRef = useRef(canMoveDevices);
  canMoveRef.current = canMoveDevices;
  const groupsRef = useRef<LayerGroups | null>(null);
  const linkSetsRef = useRef<Map<string, LinkLayerSet>>(new Map());
  const selectedLineRef = useRef<L.Polyline | null>(null);
  const projCacheRef = useRef(
    new Map<string, { link: FibreLink; view: number; pts: L.Point[] }>(),
  );
  const zoomVersionRef = useRef(0);
  const resolvedThemeRef = useRef(resolvedTheme);
  zoomVersionRef.current = zoomVersion;
  resolvedThemeRef.current = resolvedTheme ?? 'light';
  const [dragging, setDragging] = useState<{
    kind: 'tj' | 'olt' | 'onu';
    id: string;
    lat: number;
    lng: number;
  } | null>(null);
  const [linkPathPreview, setLinkPathPreview] = useState<{
    id: string;
    path: LinkPathPoint[];
  } | null>(null);
  const linkDragRef = useRef<{
    id: string;
    start: { lng: number; lat: number };
    originalPath: LinkPathPoint[];
    currentPath: LinkPathPoint[];
    moved: boolean;
  } | null>(null);
  /** Set on marker dragend so the trailing click does not add a point. */
  const justDraggedRef = useRef(false);

  // Link endpoints are derived from the live device records rather than trusting
  // the link's stored endpoint coordinates, so a moved device can never leave its
  // spans rendered at the old position. While a device is mid-drag the cursor
  // position is used until the save lands. Lengths are recomputed from the same
  // resolved geometry.
  const viewLinks = useMemo(() => {
    const tjById = new Map(tjs.map((item) => [item.id, item]));
    const oltById = new Map(olts.map((item) => [item.id, item]));
    const onuById = new Map(onus.map((item) => [item.id, item]));

    // Endpoints are always resolved from the live device records. A link's
    // stored from/to coordinates can lag behind (or come back stale after a
    // refetch), which previously made a span jump back to its old position
    // after the device had already been moved.
    const resolveEndpoints = (link: FibreLink) => {
      const fromDevice = link.fromTjId
        ? tjById.get(link.fromTjId)
        : link.fromOltId
          ? oltById.get(link.fromOltId)
          : link.fromOnuId
            ? onuById.get(link.fromOnuId)
            : undefined;
      const toDevice = link.toTjId
        ? tjById.get(link.toTjId)
        : link.toOltId
          ? oltById.get(link.toOltId)
          : link.toOnuId
            ? onuById.get(link.toOnuId)
            : undefined;

      let fromLat = fromDevice?.lat ?? link.fromLat;
      let fromLng = fromDevice?.lng ?? link.fromLng;
      let toLat = toDevice?.lat ?? link.toLat;
      let toLng = toDevice?.lng ?? link.toLng;

      // Follow the cursor while a device is mid-drag, before it is saved.
      if (dragging) {
        if (
          (dragging.kind === 'tj' && link.fromTjId === dragging.id) ||
          (dragging.kind === 'olt' && link.fromOltId === dragging.id) ||
          (dragging.kind === 'onu' && link.fromOnuId === dragging.id)
        ) {
          fromLat = dragging.lat;
          fromLng = dragging.lng;
        }
        if (
          (dragging.kind === 'tj' && link.toTjId === dragging.id) ||
          (dragging.kind === 'olt' && link.toOltId === dragging.id) ||
          (dragging.kind === 'onu' && link.toOnuId === dragging.id)
        ) {
          toLat = dragging.lat;
          toLng = dragging.lng;
        }
      }

      return { fromLat, fromLng, toLat, toLng };
    };

    return links.map((link) => {
      const endpoints = resolveEndpoints(link);
      const pathChanged = linkPathPreview?.id === link.id;
      const path = pathChanged && linkPathPreview ? linkPathPreview.path : link.path;
      const coordsChanged =
        endpoints.fromLat !== link.fromLat ||
        endpoints.fromLng !== link.fromLng ||
        endpoints.toLat !== link.toLat ||
        endpoints.toLng !== link.toLng;
      if (!coordsChanged && !pathChanged) return link;
      return {
        ...link,
        ...endpoints,
        path,
        lengthM: routeLengthMeters(
          endpoints.fromLat,
          endpoints.fromLng,
          endpoints.toLat,
          endpoints.toLng,
          path,
        ),
      };
    });
  }, [links, tjs, olts, onus, dragging, linkPathPreview]);
  const viewLinksRef = useRef(viewLinks);
  viewLinksRef.current = viewLinks;

  // Release the overlay once the saved device arrives at the dragged position.
  useEffect(() => {
    if (!dragging) return;
    const device =
      dragging.kind === 'tj'
        ? tjs.find((item) => item.id === dragging.id)
        : dragging.kind === 'olt'
          ? olts.find((item) => item.id === dragging.id)
          : onus.find((item) => item.id === dragging.id);
    if (!device || device.lat === null || device.lng === null) return;
    if (
      Math.abs(device.lat - dragging.lat) < 1e-7 &&
      Math.abs(device.lng - dragging.lng) < 1e-7
    ) {
      setDragging(null);
    }
  }, [tjs, olts, onus, dragging]);

  // Release the route overlay once the saved link carries the dragged path.
  useEffect(() => {
    if (!linkPathPreview) return;
    const link = links.find((item) => item.id === linkPathPreview.id);
    if (!link) {
      setLinkPathPreview(null);
      return;
    }
    if (samePath(link.path ?? [], linkPathPreview.path)) setLinkPathPreview(null);
  }, [links, linkPathPreview]);

  // Never leave a route overlay behind if its save silently never lands.
  useEffect(() => {
    if (!linkPathPreview) return;
    const timer = window.setTimeout(() => {
      setLinkPathPreview((current) => (current === linkPathPreview ? null : current));
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [linkPathPreview]);

  // Coordinate picker: a click anywhere reads that point's latitude and longitude
  // so it can be copied into a device form.
  const [coordsActive, setCoordsActive] = useState(false);
  const [pickedCoord, setPickedCoord] = useState<{ lat: number; lng: number } | null>(null);
  const [coordsCopied, setCoordsCopied] = useState(false);
  const coordsActiveRef = useRef(false);
  coordsActiveRef.current = coordsActive;

  const [measureMode, setMeasureMode] = useState<MeasureMode>('none');
  const [measureKind, setMeasureKind] = useState<MeasureKind | null>(null);
  const [measurePoints, setMeasurePoints] = useState<LinkPathPoint[]>([]);
  const measureModeRef = useRef<MeasureMode>(measureMode);
  const measurePointsRef = useRef(measurePoints);
  const measureCursorRef = useRef<{ lng: number; lat: number } | null>(null);
  const measureVertexRef = useRef<L.Marker[]>([]);
  const measureLabelRef = useRef<L.Marker[]>([]);
  measureModeRef.current = measureMode;
  measurePointsRef.current = measurePoints;
  const canDragDevice = canMoveDevices && mode === 'idle' && measureMode === 'none' && !coordsActive;

  const appendMeasurePoint = useCallback((point: { lat: number; lng: number }) => {
    setMeasurePoints((current) => {
      const last = current[current.length - 1];
      if (last && Math.abs(last.lat - point.lat) < 1e-7 && Math.abs(last.lng - point.lng) < 1e-7) {
        return current;
      }
      return [...current, point];
    });
  }, []);
  const appendMeasureRef = useRef(appendMeasurePoint);
  appendMeasureRef.current = appendMeasurePoint;

  const startMeasure = useCallback((kind: MeasureKind) => {
    measureCursorRef.current = null;
    setMeasurePoints([]);
    setMeasureKind(kind);
    setMeasureMode(kind);
  }, []);

  const undoMeasure = useCallback(() => {
    setMeasurePoints((current) => current.slice(0, -1));
  }, []);

  const clearMeasure = useCallback(() => {
    measureCursorRef.current = null;
    setMeasurePoints([]);
    setMeasureMode('none');
    setMeasureKind(null);
  }, []);

  const stopCoords = useCallback(() => {
    setCoordsActive(false);
    setPickedCoord(null);
    setCoordsCopied(false);
  }, []);

  const startCoords = useCallback(() => {
    measureCursorRef.current = null;
    setMeasurePoints([]);
    setMeasureMode('none');
    setMeasureKind(null);
    setPickedCoord(null);
    setCoordsCopied(false);
    setCoordsActive(true);
  }, []);

  const copyCoords = useCallback(async () => {
    if (!pickedCoord) return;
    try {
      await navigator.clipboard.writeText(
        coordinatesText(pickedCoord.lat, pickedCoord.lng),
      );
      setCoordsCopied(true);
    } catch {
      // Clipboard access can be refused; the coordinates stay on screen.
    }
  }, [pickedCoord]);

  useEffect(() => {
    if (!coordsCopied) return;
    const timer = window.setTimeout(() => setCoordsCopied(false), 3000);
    return () => window.clearTimeout(timer);
  }, [coordsCopied]);

  const measureDistance = useMemo(() => pathLengthMeters(measurePoints), [measurePoints]);
  const measurePerimeter = useMemo(() => polygonPerimeterMeters(measurePoints), [measurePoints]);
  const measureArea = useMemo(() => polygonAreaM2(measurePoints), [measurePoints]);

  // Splitters carry their own sections so a joint's feed and branches stay apart.
  const connectPortGroups = useMemo(() => {
    const groups: { name: string | null; ports: DevicePort[] }[] = [];
    connectPorts.forEach((port) => {
      const name = port.group ?? null;
      const last = groups[groups.length - 1];
      if (last && last.name === name) last.ports.push(port);
      else groups.push({ name, ports: [port] });
    });
    return groups;
  }, [connectPorts]);
  const measureRenderMode: MeasureMode =
    measureMode !== 'none' ? measureMode : measureKind === 'area' ? 'area' : 'distance';
  const measureRenderModeRef = useRef<MeasureMode>(measureRenderMode);
  measureRenderModeRef.current = measureRenderMode;

  const callbacks = useRef({
    onSelectTj,
    onSelectLink,
    onSelectOlt,
    onSelectOnu,
    onMapClick,
    onBackgroundClick,
    onConnectDevice,
    onRouteDevice,
    onToggleSelectDevice,
    onSelectDevicesInBox,
    onCtrlSelectDevice,
    onContextMenuDevice,
    onContextMenuLink,
  });
  const drawCallbacks = useRef({ onDrawPoint, onMoveDrawPoint, onFinishDraw });
  drawCallbacks.current = { onDrawPoint, onMoveDrawPoint, onFinishDraw };
  modeRef.current = mode;
  linksRef.current = viewLinks;
  selectedLinkRef.current = selectedLinkId;
  callbacks.current = {
    onSelectTj,
    onSelectLink,
    onSelectOlt,
    onSelectOnu,
    onMapClick,
    onBackgroundClick,
    onConnectDevice,
    onRouteDevice,
    onToggleSelectDevice,
    onSelectDevicesInBox,
    onCtrlSelectDevice,
    onContextMenuDevice,
    onContextMenuLink,
  };
  routeOverlayRef.current = routeOverlay;

  const VIEW_KEY = 'fibreAtlas.mapView';
  const frameKeyRef = useRef<string>('default');

  function loadSavedView() {
    if (typeof window === 'undefined') return null;
    try {
      const raw = localStorage.getItem(VIEW_KEY);
      if (!raw) return null;
      const v = JSON.parse(raw);
      if (v && typeof v.lng === 'number' && typeof v.lat === 'number' && typeof v.zoom === 'number') {
        return { lng: v.lng, lat: v.lat, zoom: v.zoom, scope: typeof v.scope === 'string' ? v.scope : null };
      }
    } catch {
      // ignore corrupt storage
    }
    return null;
  }

  function saveView(lng: number, lat: number, zoom: number) {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify({ lng, lat, zoom, scope: frameKeyRef.current }));
    } catch {
      // ignore storage errors
    }
  }

  /**
   * Closest link route to a container point, in pixels. Cached per link per
   * view so mousemove hit-tests stay cheap.
   */
  function nearestLinkAtPoint(
    map: L.Map,
    point: L.Point,
    view: number,
  ): { id: string; distance: number } | null {
    const cache = projCacheRef.current;
    if (cache.size > 4000) cache.clear();
    let best: { id: string; distance: number } | null = null;

    const distToSegment = (
      px: number,
      py: number,
      ax: number,
      ay: number,
      bx: number,
      by: number,
    ) => {
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
      const cx = ax + t * dx;
      const cy = ay + t * dy;
      return Math.hypot(px - cx, py - cy);
    };

    for (const link of linksRef.current) {
      const coords = routeCoordinates(
        link.fromLat,
        link.fromLng,
        link.toLat,
        link.toLng,
        link.path,
      );
      let entry = cache.get(link.id);
      if (!entry || entry.link !== link || entry.view !== view) {
        entry = {
          link,
          view,
          pts: coords.map(([lng, lat]) => map.latLngToContainerPoint([lat, lng])),
        };
        cache.set(link.id, entry);
      }
      const projected = entry.pts;
      let min = Infinity;
      for (let index = 1; index < projected.length; index += 1) {
        const a = projected[index - 1];
        const b = projected[index];
        const d = distToSegment(point.x, point.y, a.x, a.y, b.x, b.y);
        if (d < min) min = d;
      }
      if (min < HIT_RADIUS_PX && (!best || min < best.distance)) {
        best = { id: link.id, distance: min };
      }
    }
    return best;
  }

  useEffect(() => {
    if (!containerRef.current) return;

    let disposed = false;
    const savedView = loadSavedView();

    const map = L.map(containerRef.current, {
      center: savedView ? ([savedView.lat, savedView.lng] as L.LatLngExpression) : ([23.75, 90.28] as L.LatLngExpression),
      zoom: savedView?.zoom ?? 6.3,
      minZoom: 5,
      // Deeper than OSM's native z19 so small premises and individual joints
      // can be separated; the imagery is overzoomed past z19.
      maxZoom: 22,
      maxBounds: MAX_BOUNDS,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      zoomControl: false,
      attributionControl: true,
      boxZoom: false,
      preferCanvas: true,
      keyboard: true,
    });

    L.tileLayer(TILE_URL, {
      subdomains: 'abc',
      // OSM tiles only exist to z19; maxNativeZoom caps requests there while
      // Leaflet keeps overzooming the imagery instead of blanking the map.
      maxNativeZoom: 19,
      maxZoom: 22,
      attribution: TILE_ATTRIBUTION,
    }).addTo(map);

    map.attributionControl?.setPrefix(false);
    mapRef.current = map;
    if (process.env.NODE_ENV !== 'production') {
      (window as unknown as { __fibreMap?: L.Map }).__fibreMap = map;
    }

    const resizeMap = () => {
      try {
        map.invalidateSize();
      } catch {
        // Map torn down mid-resize.
      }
    };
    const rafId = requestAnimationFrame(resizeMap);
    window.addEventListener('resize', resizeMap);

    // Vector overlay groups, bottom to top — same stacking as the old GL layers.
    const groups: LayerGroups = {
      glow: L.featureGroup().addTo(map),
      lines: L.featureGroup().addTo(map),
      flow: L.featureGroup().addTo(map),
      draftGlow: L.polyline([], { interactive: false }).addTo(map),
      draft: L.polyline([], { interactive: false }).addTo(map),
      measureArea: L.featureGroup().addTo(map),
      measureLine: L.polyline([], { interactive: false }).addTo(map),
      selected: L.featureGroup().addTo(map),
      routeGlow: L.featureGroup().addTo(map),
      route: L.featureGroup().addTo(map),
      drop: L.featureGroup().addTo(map),
    };
    groupsRef.current = groups;

    // Leaflet's 'load' event waits for every visible tile image; a slow or
    // blocked tile request would leave the loader up forever. The map is
    // usable as soon as it exists, so reveal it on the next frame instead.
    const readyRaf = requestAnimationFrame(() => {
      if (disposed) return;
      resizeMap();
      setReady(true);
    });

    map.on('error', (event) => {
      if (!disposed) console.warn('[FibreAtlas] map warning', (event as L.ErrorEvent).message ?? event);
    });

    // Remember the last view so it survives page refreshes.
    let saveThrottle: ReturnType<typeof setTimeout> | null = null;
    const onViewChange = () => {
      if (saveThrottle) clearTimeout(saveThrottle);
      saveThrottle = setTimeout(() => {
        const c = map.getCenter();
        saveView(c.lng, c.lat, map.getZoom());
      }, 400);
    };
    map.on('moveend', onViewChange);
    map.on('zoomend', () => {
      onViewChange();
      setZoomVersion((version) => version + 1);
    });

    map.on('click', (event) => {
      if (justDraggedRef.current) {
        justDraggedRef.current = false;
        return;
      }
      // Ctrl/⌘-click only ever picks a device to copy; a link or the bare map
      // must not react to it.
      const native = event.originalEvent as MouseEvent | undefined;
      if (native?.ctrlKey || native?.metaKey) return;
      const point = { lng: event.latlng.lng, lat: event.latlng.lat };
      if (coordsActiveRef.current) {
        setPickedCoord(point);
        setCoordsCopied(false);
        return;
      }
      if (measureModeRef.current !== 'none') {
        appendMeasureRef.current(point);
        return;
      }
      if (modeRef.current === 'draw-link') {
        drawCallbacks.current.onDrawPoint?.(point);
        return;
      }
      if (modeRef.current === 'connect') {
        drawCallbacks.current.onDrawPoint?.(point);
        return;
      }
      if (modeRef.current === 'route') {
        callbacks.current.onMapClick(point);
        return;
      }
      if (
        modeRef.current === 'add-tj' ||
        modeRef.current === 'add-cut-tj' ||
        modeRef.current === 'add-olt' ||
        modeRef.current === 'add-onu'
      ) {
        callbacks.current.onMapClick(point);
        return;
      }
      const hit = nearestLinkAtPoint(map, event.containerPoint, zoomVersionRef.current);
      if (hit) {
        callbacks.current.onSelectLink(hit.id);
        return;
      }
      callbacks.current.onBackgroundClick();
    });

    // Right-click a cable opens its menu at the pointer. Device markers stop
    // their own contextmenu events, so this only ever resolves links.
    map.on('contextmenu', (event) => {
      if (!callbacks.current.onContextMenuLink) return;
      const hit = nearestLinkAtPoint(map, event.containerPoint, zoomVersionRef.current);
      if (!hit) return;
      event.originalEvent.preventDefault();
      callbacks.current.onContextMenuLink({
        id: hit.id,
        x: event.originalEvent.clientX,
        y: event.originalEvent.clientY,
      });
    });

    map.on('dblclick', () => {
      if (measureModeRef.current !== 'none') {
        measureCursorRef.current = null;
        setMeasureMode('none');
        return;
      }
      if (modeRef.current === 'draw-link') drawCallbacks.current.onFinishDraw?.();
    });

    // Grab a cable route and slide its drawn waypoints with the pointer. The
    // device endpoints stay fixed, so the span and its length change live.
    map.on('mousedown', (event) => {
      // Only a left press grabs a cable; a right press opens its menu instead.
      if (event.originalEvent.button !== 0) return;
      if (modeRef.current !== 'idle' || measureModeRef.current !== 'none') return;
      if (!canMoveRef.current) return;
      // Don't steal the press from a device marker being dragged.
      const target = event.originalEvent.target as HTMLElement | null;
      if (target?.closest('.leaflet-marker-icon')) return;
      const hit = nearestLinkAtPoint(map, event.containerPoint, zoomVersionRef.current);
      if (!hit) return;
      const link = linksRef.current.find((item) => item.id === hit.id);
      if (!link) return;
      const originalPath = (link.path ?? []).map((point) => ({
        lat: point.lat,
        lng: point.lng,
      }));
      linkDragRef.current = {
        id: link.id,
        start: { lng: event.latlng.lng, lat: event.latlng.lat },
        originalPath,
        currentPath: originalPath,
        moved: false,
      };
      map.dragging.disable();
      map.getContainer().style.cursor = 'grabbing';
    });

    const finishLinkDrag = () => {
      const drag = linkDragRef.current;
      if (!drag) return;
      linkDragRef.current = null;
      map.dragging.enable();
      map.getContainer().style.cursor = '';
      if (!drag.moved) {
        setLinkPathPreview(null);
        return;
      }
      setLinkPathPreview({ id: drag.id, path: drag.currentPath });
      moveCallbacks.current.onMoveLinkPath?.(drag.id, drag.currentPath);
      const settledPath = drag.currentPath;
      window.setTimeout(() => {
        setLinkPathPreview((current) =>
          current && current.id === drag.id && samePath(current.path, settledPath)
            ? null
            : current,
        );
      }, 8000);
    };
    window.addEventListener('mouseup', finishLinkDrag);

    let boxSelectStart: { x: number; y: number } | null = null;
    let boxSelectMoved = false;

    const handleBoxSelectMouseDown = (event: L.LeafletMouseEvent) => {
      // A right press opens a device or cable menu, never a marquee.
      if (event.originalEvent.button !== 0) return;
      const isSelectMode = modeRef.current === 'select';
      const isShift = event.originalEvent.shiftKey;
      if (!isSelectMode && !isShift) return;

      map.dragging.disable();
      boxSelectStart = { x: event.containerPoint.x, y: event.containerPoint.y };
      boxSelectMoved = false;
    };
    map.on('mousedown', handleBoxSelectMouseDown);

    const finishBoxSelect = (event: MouseEvent) => {
      if (!boxSelectStart) return;
      const start = boxSelectStart;
      boxSelectStart = null;
      setSelectionBox(null);
      map.dragging.enable();

      if (!boxSelectMoved) return;

      const rect = map.getContainer().getBoundingClientRect();
      const currentX = event.clientX - rect.left;
      const currentY = event.clientY - rect.top;

      const p1 = map.containerPointToLatLng(L.point(Math.min(start.x, currentX), Math.min(start.y, currentY)));
      const p2 = map.containerPointToLatLng(L.point(Math.max(start.x, currentX), Math.max(start.y, currentY)));
      const minLng = Math.min(p1.lng, p2.lng);
      const maxLng = Math.max(p1.lng, p2.lng);
      const minLat = Math.min(p1.lat, p2.lat);
      const maxLat = Math.max(p1.lat, p2.lat);

      const inside: Array<{ kind: DeviceKind; id: string }> = [];
      devicesRef.current.tjs.forEach((tj) => {
        if (tj.lat >= minLat && tj.lat <= maxLat && tj.lng >= minLng && tj.lng <= maxLng) {
          inside.push({ kind: 'tj', id: tj.id });
        }
      });
      devicesRef.current.olts.forEach((olt) => {
        if (olt.lat !== null && olt.lng !== null && olt.lat >= minLat && olt.lat <= maxLat && olt.lng >= minLng && olt.lng <= maxLng) {
          inside.push({ kind: 'olt', id: olt.id });
        }
      });
      devicesRef.current.onus.forEach((onu) => {
        if (onu.lat !== null && onu.lng !== null && onu.lat >= minLat && onu.lat <= maxLat && onu.lng >= minLng && onu.lng <= maxLng) {
          inside.push({ kind: 'onu', id: onu.id });
        }
      });

      if (inside.length > 0) {
        callbacks.current.onSelectDevicesInBox?.(inside, true);
      }
    };
    window.addEventListener('mouseup', finishBoxSelect);

    let cursorRaf = 0;
    map.on('mousemove', (event) => {
      pointerMoveRef.current?.({ lat: event.latlng.lat, lng: event.latlng.lng });
      const point = event.containerPoint;
      if (boxSelectStart) {
        const dx = Math.abs(point.x - boxSelectStart.x);
        const dy = Math.abs(point.y - boxSelectStart.y);
        if (dx > 4 || dy > 4) {
          boxSelectMoved = true;
          setSelectionBox({
            startX: boxSelectStart.x,
            startY: boxSelectStart.y,
            currentX: point.x,
            currentY: point.y,
          });
        }
        return;
      }
      const activeLinkDrag = linkDragRef.current;
      if (activeLinkDrag) {
        const link = linksRef.current.find((item) => item.id === activeLinkDrag.id);
        if (link) {
          const dLng = event.latlng.lng - activeLinkDrag.start.lng;
          const dLat = event.latlng.lat - activeLinkDrag.start.lat;
          const basePath = activeLinkDrag.originalPath.length
            ? activeLinkDrag.originalPath
            : [
                {
                  lat: (link.fromLat + link.toLat) / 2,
                  lng: (link.fromLng + link.toLng) / 2,
                },
              ];
          const movedPath = basePath.map((point2) => ({
            lat: point2.lat + dLat,
            lng: point2.lng + dLng,
          }));
          activeLinkDrag.currentPath = movedPath;
          if (Math.abs(dLat) > 1e-9 || Math.abs(dLng) > 1e-9) activeLinkDrag.moved = true;
          if (activeLinkDrag.moved) {
            setLinkPathPreview({ id: activeLinkDrag.id, path: movedPath });
          }
        }
        map.getContainer().style.cursor = 'grabbing';
        return;
      }
      if (coordsActiveRef.current) {
        map.getContainer().style.cursor = 'crosshair';
        return;
      }
      if (measureModeRef.current !== 'none') {
        map.getContainer().style.cursor = 'crosshair';
        measureCursorRef.current = { lng: event.latlng.lng, lat: event.latlng.lat };
        syncMeasureOverlay(groups, measurePointsRef.current, measureCursorRef.current, measureModeRef.current, resolvedThemeRef.current !== 'light');
        return;
      }
      if (modeRef.current === 'draw-link' || modeRef.current === 'connect') {
        map.getContainer().style.cursor = 'crosshair';
        drawCursorRef.current = { lng: event.latlng.lng, lat: event.latlng.lat };
        if (drawPathRef.current.length > 0) {
          syncDraftOverlay(groups, drawPathRef.current, drawCursorRef.current);
        }
        return;
      }
      if (
        modeRef.current === 'add-tj' ||
        modeRef.current === 'add-cut-tj' ||
        modeRef.current === 'add-olt' ||
        modeRef.current === 'add-onu' ||
        modeRef.current === 'route'
      ) {
        map.getContainer().style.cursor = 'crosshair';
        return;
      }
      if (modeRef.current === 'select') {
        map.getContainer().style.cursor = 'crosshair';
        return;
      }
      // Pointer cursor over fibre links, throttled to one hit-test per frame.
      if (!cursorRaf) {
        cursorRaf = requestAnimationFrame(() => {
          cursorRaf = 0;
          const hit = nearestLinkAtPoint(map, point, zoomVersionRef.current);
          map.getContainer().style.cursor = hit ? 'pointer' : '';
        });
      }
    });

    // Leaving the map (not merely a marker) clears the paste point.
    const handlePointerLeave = () => pointerMoveRef.current?.(null);
    containerRef.current?.addEventListener('mouseleave', handlePointerLeave);

    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(containerRef.current);

    return () => {
      disposed = true;
      if (saveThrottle) clearTimeout(saveThrottle);
      if (cursorRaf) cancelAnimationFrame(cursorRaf);
      cancelAnimationFrame(readyRaf);
      window.removeEventListener('mouseup', finishLinkDrag);
      window.removeEventListener('mouseup', finishBoxSelect);
      map.off('mousedown', handleBoxSelectMouseDown);
      map.off('moveend', onViewChange);
      map.off('zoomend', onViewChange);
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resizeMap);
      containerRef.current?.removeEventListener('mouseleave', handlePointerLeave);
      observer.disconnect();
      markerRef.current.forEach((entry) => entry.marker.remove());
      markerRef.current.clear();
      oltMarkerRef.current.forEach((entry) => entry.marker.remove());
      oltMarkerRef.current.clear();
      onuMarkerRef.current.forEach((entry) => entry.marker.remove());
      onuMarkerRef.current.clear();
      labelRef.current.forEach((entry) => entry.marker.remove());
      labelRef.current.clear();
      bendMarkerRef.current.forEach((marker) => marker.remove());
      bendMarkerRef.current = [];
      routeMarkerRef.current.forEach((marker) => marker.remove());
      routeMarkerRef.current = [];
      measureVertexRef.current.forEach((marker) => marker.remove());
      measureVertexRef.current = [];
      measureLabelRef.current.forEach((marker) => marker.remove());
      measureLabelRef.current = [];
      linkSetsRef.current.forEach((set) => {
        set.glow.remove();
        set.line.remove();
        set.flow.remove();
        set.farGlow.remove();
        set.farLine.remove();
        set.farFlow.remove();
      });
      linkSetsRef.current.clear();
      groupsRef.current = null;
      mapRef.current = null;
      try {
        map.remove();
      } catch {
        // Map already torn down.
      }
      setReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const framedRef = useRef<{ map: L.Map; key: string } | null>(null);

  // Camera key: the area is framed once when its context resolves. Later data
  // changes never move the camera, so it stays where the user left it until they
  // pan or zoom — switching to another area changes the scope and reframes.
  const frameKey = cameraScope ?? 'default';
  frameKeyRef.current = frameKey;

  // Frame the selected area exactly: its own joints plus OLTs, then its recorded
  // extent, then its parent district — the country only when no area is selected.
  // A view saved for this same area wins instead, so a hard refresh lands on the
  // exact centre and zoom the user left rather than a recomputed fit.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !viewReady) return;
    if (framedRef.current?.map === map && framedRef.current.key === frameKey) return;
    framedRef.current = { map, key: frameKey };

    const saved = loadSavedView();
    if (saved && saved.scope === frameKey) return;

    if (initialBounds) {
      map.fitBounds(
        L.latLngBounds(
          [initialBounds.minLat, initialBounds.minLng],
          [initialBounds.maxLat, initialBounds.maxLng],
        ),
        {
          paddingTopLeft: L.point(70, 80),
          paddingBottomRight: L.point(70, 100),
          maxZoom: 15.5,
          animate: false,
        },
      );
    } else if (initialView) {
      map.setView([initialView.lat, initialView.lng], initialView.zoom, { animate: false });
    } else {
      map.fitBounds(L.latLngBounds([[20.7, 87.9], [26.9, 92.8]]), {
        paddingTopLeft: L.point(70, 70),
        paddingBottomRight: L.point(70, 110),
        animate: false,
      });
    }
    const centre = map.getCenter();
    saveView(centre.lng, centre.lat, map.getZoom());
    // Deliberately keyed on the scope only: re-running on every data refresh would
    // yank a camera the user has moved. The first resolved extent wins per area.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, viewReady, frameKey]);

  // Animated camera move for explicit focus requests (search results).
  // Google Maps style fly: curves to the target, then map stays static unless user pans/zooms.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !focus) return;
    map.flyTo(L.latLng(focus.lat, focus.lng), focus.zoom ?? 14, {
      duration: 1.6,
    });
  }, [focus, ready]);

  /** Shared refresh for the travelling-dash animation on active spans. */
  useEffect(() => {
    const groups = groupsRef.current;
    if (!groups || !ready) return;
    const dashFrames = [
      '1 4',
      '1.5 4',
      '2 4',
      '2.5 4',
      '3 4',
      '3.5 4',
      '4 4',
      '4.5 4',
    ];
    let frame = 0;
    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (groups.flow.getLayers().length === 0) return;
      frame = (frame + 1) % dashFrames.length;
      groups.flow.eachLayer((layer) => {
        const path = layer as L.Polyline;
        if (path.options.opacity !== 0) path.setStyle({ dashArray: dashFrames[frame] });
      });
    }, 160);
    return () => window.clearInterval(interval);
  }, [ready]);

  // Drop cached screen-space projections whenever link geometry updates.
  useEffect(() => {
    projCacheRef.current.clear();
  }, [links]);

  // Keep fibre data in sync with server state and live drag positions.
  useEffect(() => {
    const map = mapRef.current;
    const groups = groupsRef.current;
    if (!map || !groups || !ready) return;

    const dark = resolvedTheme !== 'light';
    const zoom = map.getZoom();
    const lanes = linkParallelLanes(viewLinks);
    const wanted = new Set<string>();
    const devices = { tjs, olts, onus };
    const glowWidth = zoomWidth(zoom, [[4, 5], [10, 8], [15, 11]]);
    const lineWidth = zoomWidth(zoom, [[4, 1.2], [10, 2], [15, 3]]);
    const cutLineWidth = zoomWidth(zoom, [[4, 1.4], [10, 2.2], [15, 3.2]]);
    const flowWidth = zoomWidth(zoom, [[6, 0.7], [12, 1.5]]);
    const cutGlow = dark ? '#fb7185' : '#e11d48';
    const cutLine = dark ? '#fb7185' : '#dc2626';

    viewLinks.forEach((link) => {
      wanted.add(link.id);
      const coords = linkRouteWithLane(map, link, lanes);
      const { near, far } = splitRouteHalf(coords);
      const isCut = link.status === 'cut';
      const colors = linkColors(link, devices);
      // Each half takes the colour of the core patched at the end it reaches, so
      // a TJ–ONU drop shows the joint's core and the ONU's strand at once.
      const nearColor = isCut ? cutLine : colors.from;
      const farColor = isCut ? cutLine : colors.to;
      const styleKey = `${link.status}|${nearColor}|${farColor}|${dark}|${Math.round(zoom * 4)}`;

      let set = linkSetsRef.current.get(link.id);
      if (!set) {
        const mk = (
          parent: L.FeatureGroup,
          points: [number, number][],
          weight: number,
          extra: L.PolylineOptions,
        ) => L.polyline(points, { interactive: false, weight, ...extra }).addTo(parent);

        set = {
          link,
          view: zoomVersion,
          styleKey: '',
          glow: mk(groups.glow, near, glowWidth, {
            color: isCut ? cutGlow : nearColor,
            opacity: dark ? 0.35 : 0.18,
          }),
          line: mk(groups.lines, near, isCut ? cutLineWidth : lineWidth, {
            color: nearColor,
            opacity: 0.95,
          }),
          flow: mk(groups.flow, near, flowWidth, {
            color: flowColor(nearColor),
            opacity: isCut ? 0 : 0.85,
            dashArray: '1 4',
          }),
          farGlow: mk(groups.glow, far, glowWidth, {
            color: isCut ? cutGlow : farColor,
            opacity: dark ? 0.35 : 0.18,
          }),
          farLine: mk(groups.lines, far, isCut ? cutLineWidth : lineWidth, {
            color: farColor,
            opacity: 0.95,
          }),
          farFlow: mk(groups.flow, far, flowWidth, {
            color: flowColor(farColor),
            opacity: isCut ? 0 : 0.85,
            dashArray: '1 4',
          }),
        };
        linkSetsRef.current.set(link.id, set);
      } else {
        // Unchanged links keep their object identity through viewLinks, so a
        // drag only repaints the spans that actually moved.
        const needsCoords = set.link !== link || set.view !== zoomVersion;
        if (needsCoords) {
          set.glow.setLatLngs(near);
          set.line.setLatLngs(near);
          set.flow.setLatLngs(near);
          set.farGlow.setLatLngs(far);
          set.farLine.setLatLngs(far);
          set.farFlow.setLatLngs(far);
          set.link = link;
          set.view = zoomVersion;
        }
        if (set.styleKey !== styleKey) {
          set.styleKey = styleKey;
          const weight = isCut ? cutLineWidth : lineWidth;
          set.glow.setStyle({
            color: isCut ? cutGlow : nearColor,
            opacity: dark ? 0.35 : 0.18,
            weight: glowWidth,
          });
          set.line.setStyle({
            color: nearColor,
            opacity: 0.95,
            weight,
            dashArray: isCut ? '3 2' : undefined,
          });
          set.flow.setStyle({
            color: flowColor(nearColor),
            opacity: isCut ? 0 : 0.85,
            weight: flowWidth,
          });
          set.farGlow.setStyle({
            color: isCut ? cutGlow : farColor,
            opacity: dark ? 0.35 : 0.18,
            weight: glowWidth,
          });
          set.farLine.setStyle({
            color: farColor,
            opacity: 0.95,
            weight,
            dashArray: isCut ? '3 2' : undefined,
          });
          set.farFlow.setStyle({
            color: flowColor(farColor),
            opacity: isCut ? 0 : 0.85,
            weight: flowWidth,
          });
        }
      }
    });

    linkSetsRef.current.forEach((set, id) => {
      if (!wanted.has(id)) {
        set.glow.remove();
        set.line.remove();
        set.flow.remove();
        set.farGlow.remove();
        set.farLine.remove();
        set.farFlow.remove();
        linkSetsRef.current.delete(id);
      }
    });

    // Selected-span overlay keeps the same parallel lane as its own line.
    if (selectedLineRef.current) {
      selectedLineRef.current.remove();
      selectedLineRef.current = null;
    }
    const selected = viewLinks.find((link) => link.id === selectedLinkId);
    if (selected) {
      selectedLineRef.current = L.polyline(linkRouteWithLane(map, selected, lanes), {
        interactive: false,
        color: '#f8fafc',
        weight: 3.4,
        opacity: 0.9,
        dashArray: '4 3',
      }).addTo(groups.selected);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewLinks, selectedLinkId, ready, zoomVersion, resolvedTheme, tjs, olts, onus]);

  // Route highlight and final-approach line.
  useEffect(() => {
    const groups = groupsRef.current;
    if (!groups || !ready) return;
    const map = mapRef.current;
    const lanes = map ? linkParallelLanes(viewLinks) : new Map<string, LinkLane>();

    groups.routeGlow.clearLayers();
    groups.route.clearLayers();
    groups.drop.clearLayers();
    const routeLinks = routeOverlay
      ? viewLinks.filter((link) => routeOverlay.linkIds.includes(link.id))
      : [];
    routeLinks.forEach((link) => {
      const coords = map ? linkRouteWithLane(map, link, lanes) : linkRouteLatLngs(link);
      L.polyline(coords, {
        interactive: false,
        color: '#f59e0b',
        weight: 10,
        opacity: 0.4,
      }).addTo(groups.routeGlow);
      L.polyline(coords, {
        interactive: false,
        color: '#fbbf24',
        weight: zoomWidth(map?.getZoom() ?? 10, [[4, 3.4], [10, 4.6], [15, 6]]),
        opacity: 0.95,
      }).addTo(groups.route);
    });
    (routeOverlay?.drops ?? []).forEach((drop) => {
      if (drop.coordinates.length > 1) {
        L.polyline(
          drop.coordinates.map(([lng, lat]) => [lat, lng] as [number, number]),
          { interactive: false, color: '#f59e0b', weight: 2.4, opacity: 0.9, dashArray: '2 3' },
        ).addTo(groups.drop);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewLinks, routeOverlay, ready, zoomVersion]);

  // Pins for free-point route endpoints.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    routeStartMarkerRef.current?.remove();
    routeStartMarkerRef.current = null;
    routeTargetMarkerRef.current?.remove();
    routeTargetMarkerRef.current = null;
    const addPin = (
      point: { lat: number; lng: number; label: string } | null,
      tone: string,
    ): L.Marker | null => {
      if (!point) return null;
      const element = document.createElement('div');
      element.className = `flex -translate-y-1 items-center gap-1 rounded-full border border-white/80 px-2 py-0.5 text-[9.5px] font-semibold text-slate-950 shadow-[0_10px_24px_-10px_rgba(15,23,42,0.55)] ${tone}`;
      element.innerHTML = `<span class="size-1.5 rounded-full bg-slate-950"></span>${escapeHtml(point.label)}`;
      const marker = L.marker([point.lat, point.lng], {
        icon: markerIcon(element, 'bottom'),
        interactive: false,
      }).addTo(map);
      return marker;
    };
    routeStartMarkerRef.current = addPin(routeOverlay?.start ?? null, 'bg-emerald-400');
    routeTargetMarkerRef.current = addPin(routeOverlay?.target ?? null, 'bg-amber-500');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    routeOverlay?.start?.lat,
    routeOverlay?.start?.lng,
    routeOverlay?.start?.label,
    routeOverlay?.target?.lat,
    routeOverlay?.target?.lng,
    routeOverlay?.target?.label,
    ready,
  ]);

  // Frame a freshly computed route.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !routeOverlay) return;
    const bounds = L.latLngBounds([]);
    const extend = (lat: number, lng: number) => bounds.extend([lat, lng]);
    routeOverlay.linkIds.forEach((id) => {
      const link = viewLinks.find((item) => item.id === id);
      if (!link) return;
      extend(link.fromLat, link.fromLng);
      extend(link.toLat, link.toLng);
      (link.path ?? []).forEach((point) => extend(point.lat, point.lng));
    });
    // Street detours can be far longer than the cable path; only frame them when
    // there is no cable span between the two snapped nodes.
    if (routeOverlay.linkIds.length === 0) {
      routeOverlay.drops.forEach((drop) => drop.coordinates.forEach(([lng, lat]) => extend(lat, lng)));
    }
    if (routeOverlay.start) extend(routeOverlay.start.lat, routeOverlay.start.lng);
    if (routeOverlay.target) extend(routeOverlay.target.lat, routeOverlay.target.lng);
    if (!bounds.isValid()) return;
    // Frame the path, then ease in past the fit so short spans read clearly.
    const wide = window.innerWidth >= 768;
    const paddingTopLeft = wide ? L.point(80, 60) : L.point(40, 60);
    const paddingBottomRight = wide ? L.point(420, 80) : L.point(40, 80);
    const zoom = map.getBoundsZoom(bounds, false, L.point(
      (paddingTopLeft.x + paddingBottomRight.x) / 2,
      (paddingTopLeft.y + paddingBottomRight.y) / 2,
    ));
    const targetZoom = Math.min((zoom ?? map.getZoom()) + 0.2, map.getMaxZoom());
    map.flyTo(bounds.getCenter(), targetZoom, { duration: 0.9 });
    // `routeOverlay.signature` changes when the path, endpoints or street legs change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeOverlay?.signature, ready]);

  // Draft route being drawn in the link dialog.
  useEffect(() => {
    const groups = groupsRef.current;
    if (!groups || !ready) return;
    const drawing = mode === 'draw-link' || mode === 'connect';
    syncDraftOverlay(groups, drawing ? drawPath : [], drawing ? drawCursorRef.current : null);
  }, [drawPath, mode, ready, zoomVersion]);

  // Draggable waypoint dots while drawing.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    routeMarkerRef.current.forEach((marker) => marker.remove());
    routeMarkerRef.current = [];
    if (mode !== 'draw-link' && mode !== 'connect') return;

    drawPath.forEach((point, index) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = 'route-vertex';
      element.title = `Bend ${index + 1} — drag to move`;
      element.setAttribute('aria-label', `Route bend ${index + 1}`);
      Object.assign(element.style, {
        width: '12px',
        height: '12px',
        borderRadius: '9999px',
        background: '#67e8f9',
        border: '2px solid #0b1220',
        boxShadow: '0 0 0 2px rgba(103,232,249,0.35)',
        cursor: 'grab',
      });

      const marker = L.marker([point.lat, point.lng], {
        icon: markerIcon(element, 'center'),
        draggable: true,
        keyboard: false,
      }).addTo(map);
      marker.on('dragstart', () => {
        justDraggedRef.current = true;
      });
      marker.on('dragend', () => {
        const position = marker.getLatLng();
        justDraggedRef.current = true;
        window.setTimeout(() => {
          justDraggedRef.current = false;
        }, 0);
        drawCallbacks.current.onMoveDrawPoint?.(index, {
          lat: position.lat,
          lng: position.lng,
        });
      });
      routeMarkerRef.current.push(marker);
    });
  }, [drawPath, mode, ready]);

  // Measurement overlay follows the click path and the live cursor preview.
  useEffect(() => {
    const groups = groupsRef.current;
    if (!groups || !ready) return;
    syncMeasureOverlay(
      groups,
      measurePoints,
      measureMode === 'none' ? null : measureCursorRef.current,
      measureRenderMode,
      resolvedTheme !== 'light',
    );
  }, [measurePoints, measureMode, measureRenderMode, ready, zoomVersion, resolvedTheme]);

  // Measure dots and per-segment distances.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    measureVertexRef.current.forEach((marker) => marker.remove());
    measureVertexRef.current = [];
    measureLabelRef.current.forEach((marker) => marker.remove());
    measureLabelRef.current = [];
    if (measurePoints.length === 0) return;

    const dark = resolvedTheme !== 'light';
    const vertexColor = dark ? '#67e8f9' : '#111827';
    const vertexBorder = dark ? '#0b1220' : '#ffffff';

    measurePoints.forEach((point, index) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = 'measure-vertex';
      element.setAttribute('aria-label', `Measure point ${index + 1}`);
      Object.assign(element.style, {
        width: '10px',
        height: '10px',
        borderRadius: '9999px',
        background: vertexColor,
        border: `2px solid ${vertexBorder}`,
        boxShadow: '0 1px 3px rgba(2,6,23,0.35)',
        cursor: measureMode === 'none' ? 'default' : 'grab',
      });

      const marker = L.marker([point.lat, point.lng], {
        icon: markerIcon(element, 'center'),
        draggable: measureMode !== 'none',
        keyboard: false,
      }).addTo(map);
      marker.on('dragstart', () => {
        justDraggedRef.current = true;
      });
      marker.on('dragend', () => {
        const position = marker.getLatLng();
        justDraggedRef.current = true;
        window.setTimeout(() => {
          justDraggedRef.current = false;
        }, 0);
        setMeasurePoints((current) =>
          current.map((item, i) =>
            i === index ? { lat: position.lat, lng: position.lng } : item,
          ),
        );
      });
      measureVertexRef.current.push(marker);
    });

    if (measureKind === 'distance' && measurePoints.length >= 2) {
      for (let index = 1; index < measurePoints.length; index += 1) {
        const from = measurePoints[index - 1];
        const to = measurePoints[index];
        const element = document.createElement('div');
        element.textContent = formatDistance(
          haversineMeters(from.lat, from.lng, to.lat, to.lng),
        );
        Object.assign(element.style, {
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          fontSize: '9px',
          padding: '2px 5px',
          borderRadius: '5px',
          color: dark ? '#e2e8f0' : '#0f172a',
          background: dark ? 'rgba(7,11,20,0.82)' : 'rgba(255,255,255,0.92)',
          border: `1px solid ${dark ? 'rgba(255,255,255,0.1)' : 'rgba(15,23,42,0.12)'}`,
          whiteSpace: 'nowrap',
          pointerEvents: 'none',
        });
        const marker = L.marker(
          [(from.lat + to.lat) / 2, (from.lng + to.lng) / 2],
          { icon: markerIcon(element, 'center'), interactive: false },
        ).addTo(map);
        measureLabelRef.current.push(marker);
      }
    }
  }, [measurePoints, measureKind, measureMode, ready, resolvedTheme]);

  // Keep the coordinate the picker read pinned on the map.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !pickedCoord) return;
    const marker = L.circleMarker([pickedCoord.lat, pickedCoord.lng], {
      radius: 7,
      color: '#6366f1',
      weight: 2.5,
      fillColor: '#6366f1',
      fillOpacity: 0.3,
      interactive: false,
    }).addTo(map);
    return () => {
      marker.remove();
    };
  }, [pickedCoord, ready]);

  // Starting another map tool ends any measurement in progress.
  useEffect(() => {
    if (mode === 'idle') return;
    measureCursorRef.current = null;
    setMeasureMode('none');
    setMeasureKind(null);
    setMeasurePoints([]);
    setCoordsActive(false);
    setPickedCoord(null);
  }, [mode]);

  // Escape finishes the current measurement (its result stays on the map).
  useEffect(() => {
    if (measureMode === 'none' && !coordsActive) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      measureCursorRef.current = null;
      setMeasureMode('none');
      setCoordsActive(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [measureMode, coordsActive]);

  // Double-click finishes the route or measurement instead of zooming.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (mode === 'draw-link' || measureMode !== 'none') map.doubleClickZoom.disable();
    else map.doubleClickZoom.enable();
  }, [mode, measureMode, ready]);

  // Sync joint markers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    const live = new Set(tjs.map((tj) => tj.id));
    markerRef.current.forEach((entry, id) => {
      if (!live.has(id)) {
        entry.marker.remove();
        markerRef.current.delete(id);
      }
    });

    tjs.forEach((tj) => {
      let entry = markerRef.current.get(tj.id);
      if (!entry) {
        let dragged = false;
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'tj-marker';
        element.setAttribute('aria-label', `${tj.code}${tj.name ? ` — ${tj.name}` : ''}`);
        element.innerHTML = buildMarkerContent(tj);
        element.addEventListener('click', (event) => {
          event.stopPropagation();
          if (dragged) return;
          if (event.ctrlKey || event.metaKey) {
            callbacks.current.onCtrlSelectDevice?.({ kind: 'tj', id: tj.id });
            return;
          }
          if (event.shiftKey || modeRef.current === 'select') {
            callbacks.current.onToggleSelectDevice?.({ kind: 'tj', id: tj.id });
            return;
          }
          const position = entry?.marker.getLatLng();
          const point = position
            ? { lat: position.lat, lng: position.lng }
            : { lat: tj.lat, lng: tj.lng };
          if (measureModeRef.current !== 'none') {
            appendMeasureRef.current(point);
            return;
          }
          if (modeRef.current === 'draw-link') {
            drawCallbacks.current.onDrawPoint?.(point);
            return;
          }
          if (modeRef.current === 'connect') {
            callbacks.current.onConnectDevice?.({ kind: 'tj', id: tj.id });
            return;
          }
          if (modeRef.current === 'route') {
            callbacks.current.onRouteDevice?.({ kind: 'tj', id: tj.id });
            return;
          }
          callbacks.current.onSelectTj(tj.id);
        });

        // Right-click opens the device menu here; ctrl/⌘-click stays the copy
        // gesture, since macOS reports it as a context menu rather than a click.
        element.addEventListener('contextmenu', (event) => {
          // A real right-click (button 2) always opens the menu; only macOS's
          // ctrl+click, reported as button 0, keeps the copy gesture.
          if ((event.ctrlKey || event.metaKey) && event.button !== 2) {
            event.preventDefault();
            event.stopPropagation();
            callbacks.current.onCtrlSelectDevice?.({ kind: 'tj', id: tj.id });
            return;
          }
          if (!callbacks.current.onContextMenuDevice) return;
          event.preventDefault();
          event.stopPropagation();
          callbacks.current.onContextMenuDevice({
            kind: 'tj',
            id: tj.id,
            x: event.clientX,
            y: event.clientY,
          });
        });

        const created = makeMarker(map, tj.lat, tj.lng, element, 'center', canDragDevice);
        created.marker.on('dragstart', () => {
          dragged = true;
          justDraggedRef.current = true;
        });
        created.marker.on('drag', () => {
          const position = created.marker.getLatLng();
          setDragging({ kind: 'tj', id: tj.id, lat: position.lat, lng: position.lng });
        });
        created.marker.on('dragend', () => {
          const position = created.marker.getLatLng();
          setDragging({ kind: 'tj', id: tj.id, lat: position.lat, lng: position.lng });
          justDraggedRef.current = true;
          window.setTimeout(() => {
            justDraggedRef.current = false;
          }, 0);
          moveCallbacks.current.onMoveDevice?.({
            kind: 'tj',
            id: tj.id,
            lat: position.lat,
            lng: position.lng,
          });
          window.setTimeout(() => {
            dragged = false;
          }, 250);
          // If the save fails the overlay must not keep the link lines at a
          // position the device never reached.
          window.setTimeout(() => {
            setDragging((current) =>
              current &&
              current.kind === 'tj' &&
              current.id === tj.id &&
              Math.abs(current.lat - position.lat) < 1e-9 &&
              Math.abs(current.lng - position.lng) < 1e-9
                ? null
                : current,
            );
          }, 8000);
        });
        entry = created;
        markerRef.current.set(tj.id, entry);
      } else {
        entry.marker.setLatLng([tj.lat, tj.lng]);
        if (canDragDevice) entry.marker.dragging?.enable();
        else entry.marker.dragging?.disable();
      }

      const element = entry.el;
      const isCut = tj.isCut || tj.tjType === 'cut';
      const isPon = tj.tjType === 'pon_power';
      element.classList.add('tj-marker');
      element.classList.toggle('is-cut', isCut);
      element.classList.toggle('is-pon', isPon);
      element.style.setProperty('--core-color', primaryCore(tj.cores));
      element.innerHTML = buildMarkerContent(tj);
      const isMulti = selectedDeviceIds?.has(tj.id) ?? false;
      const isCopyReady = copySelectedIds?.has(tj.id) ?? false;
      element.classList.toggle('is-multi-selected', isMulti);
      element.classList.toggle('is-copy-selected', isCopyReady);
      element.classList.toggle('is-selected', tj.id === selectedTjId || isMulti);
      entry.marker.setZIndexOffset(
        isMulti ? 25 : isCopyReady ? 24 : tj.id === selectedTjId ? 6 : 0,
      );
    });
  }, [tjs, selectedTjId, selectedDeviceIds, copySelectedIds, ready, canDragDevice]);

  // Sync OLT cabinet markers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    const live = new Set(olts.map((olt) => olt.id));
    oltMarkerRef.current.forEach((entry, id) => {
      if (!live.has(id)) {
        entry.marker.remove();
        oltMarkerRef.current.delete(id);
      }
    });

    olts.forEach((olt) => {
      if (olt.lat === null || olt.lng === null) return;
      let entry = oltMarkerRef.current.get(olt.id);
      if (!entry) {
        let dragged = false;
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'olt-marker';
        element.setAttribute('aria-label', `${olt.code} — ${olt.name}`);
        element.innerHTML = buildOltMarkerContent(olt);
        element.addEventListener('click', (event) => {
          event.stopPropagation();
          if (dragged) return;
          if (event.ctrlKey || event.metaKey) {
            callbacks.current.onCtrlSelectDevice?.({ kind: 'olt', id: olt.id });
            return;
          }
          if (event.shiftKey || modeRef.current === 'select') {
            callbacks.current.onToggleSelectDevice?.({ kind: 'olt', id: olt.id });
            return;
          }
          const position = entry?.marker.getLatLng();
          const point = position
            ? { lat: position.lat, lng: position.lng }
            : { lat: olt.lat!, lng: olt.lng! };
          if (measureModeRef.current !== 'none') {
            appendMeasureRef.current(point);
            return;
          }
          if (modeRef.current === 'draw-link') {
            drawCallbacks.current.onDrawPoint?.(point);
            return;
          }
          if (modeRef.current === 'connect') {
            callbacks.current.onConnectDevice?.({ kind: 'olt', id: olt.id });
            return;
          }
          if (modeRef.current === 'route') {
            callbacks.current.onRouteDevice?.({ kind: 'olt', id: olt.id });
            return;
          }
          callbacks.current.onSelectOlt(olt.id);
        });

        // Right-click opens the cabinet menu; ctrl/⌘-click still copies.
        element.addEventListener('contextmenu', (event) => {
          // A real right-click (button 2) always opens the menu; only macOS's
          // ctrl+click, reported as button 0, keeps the copy gesture.
          if ((event.ctrlKey || event.metaKey) && event.button !== 2) {
            event.preventDefault();
            event.stopPropagation();
            callbacks.current.onCtrlSelectDevice?.({ kind: 'olt', id: olt.id });
            return;
          }
          if (!callbacks.current.onContextMenuDevice) return;
          event.preventDefault();
          event.stopPropagation();
          callbacks.current.onContextMenuDevice({
            kind: 'olt',
            id: olt.id,
            x: event.clientX,
            y: event.clientY,
          });
        });

        const created = makeMarker(map, olt.lat, olt.lng, element, 'center', canDragDevice);
        created.marker.on('dragstart', () => {
          dragged = true;
          justDraggedRef.current = true;
        });
        created.marker.on('drag', () => {
          const position = created.marker.getLatLng();
          setDragging({ kind: 'olt', id: olt.id, lat: position.lat, lng: position.lng });
        });
        created.marker.on('dragend', () => {
          const position = created.marker.getLatLng();
          setDragging({ kind: 'olt', id: olt.id, lat: position.lat, lng: position.lng });
          justDraggedRef.current = true;
          window.setTimeout(() => {
            justDraggedRef.current = false;
          }, 0);
          moveCallbacks.current.onMoveDevice?.({
            kind: 'olt',
            id: olt.id,
            lat: position.lat,
            lng: position.lng,
          });
          window.setTimeout(() => {
            dragged = false;
          }, 250);
          window.setTimeout(() => {
            setDragging((current) =>
              current &&
              current.kind === 'olt' &&
              current.id === olt.id &&
              Math.abs(current.lat - position.lat) < 1e-9 &&
              Math.abs(current.lng - position.lng) < 1e-9
                ? null
                : current,
            );
          }, 8000);
        });
        entry = created;
        oltMarkerRef.current.set(olt.id, entry);
      } else {
        entry.marker.setLatLng([olt.lat, olt.lng]);
        if (canDragDevice) entry.marker.dragging?.enable();
        else entry.marker.dragging?.disable();
      }

      const element = entry.el;
      element.innerHTML = buildOltMarkerContent(olt);
      element.setAttribute('aria-label', `${olt.code} — ${olt.name}`);
      const isMulti = selectedDeviceIds?.has(olt.id) ?? false;
      const isCopyReady = copySelectedIds?.has(olt.id) ?? false;
      element.classList.toggle('is-multi-selected', isMulti);
      element.classList.toggle('is-copy-selected', isCopyReady);
      element.classList.toggle('is-selected', olt.id === selectedOltId || isMulti);
      entry.marker.setZIndexOffset(
        isMulti ? 25 : isCopyReady ? 24 : olt.id === selectedOltId ? 6 : 0,
      );
    });
  }, [olts, selectedOltId, selectedDeviceIds, copySelectedIds, ready, canDragDevice]);

  // Sync ONU markers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    const live = new Set(onus.map((onu) => onu.id));
    onuMarkerRef.current.forEach((entry, id) => {
      if (!live.has(id)) {
        entry.marker.remove();
        onuMarkerRef.current.delete(id);
      }
    });

    onus.forEach((onu) => {
      if (onu.lat === null || onu.lng === null) return;
      let entry = onuMarkerRef.current.get(onu.id);
      if (!entry) {
        let dragged = false;
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'onu-marker';
        element.setAttribute(
          'aria-label',
          `ONU ${onu.username}${onu.fibreId ? ` — ${onu.fibreId}` : ''}`,
        );
        element.innerHTML = buildOnuMarkerContent(onu);
        element.addEventListener('click', (event) => {
          event.stopPropagation();
          if (dragged) return;
          if (event.ctrlKey || event.metaKey) {
            callbacks.current.onCtrlSelectDevice?.({ kind: 'onu', id: onu.id });
            return;
          }
          if (event.shiftKey || modeRef.current === 'select') {
            callbacks.current.onToggleSelectDevice?.({ kind: 'onu', id: onu.id });
            return;
          }
          const position = entry?.marker.getLatLng();
          const point = position
            ? { lat: position.lat, lng: position.lng }
            : { lat: onu.lat!, lng: onu.lng! };
          if (measureModeRef.current !== 'none') {
            appendMeasureRef.current(point);
            return;
          }
          if (modeRef.current === 'draw-link') {
            drawCallbacks.current.onDrawPoint?.(point);
            return;
          }
          if (modeRef.current === 'connect') {
            callbacks.current.onConnectDevice?.({ kind: 'onu', id: onu.id });
            return;
          }
          if (modeRef.current === 'route') {
            callbacks.current.onRouteDevice?.({ kind: 'onu', id: onu.id });
            return;
          }
          callbacks.current.onSelectOnu?.(onu.id);
        });

        // Right-click opens the ONU menu; ctrl/⌘-click still copies.
        element.addEventListener('contextmenu', (event) => {
          // A real right-click (button 2) always opens the menu; only macOS's
          // ctrl+click, reported as button 0, keeps the copy gesture.
          if ((event.ctrlKey || event.metaKey) && event.button !== 2) {
            event.preventDefault();
            event.stopPropagation();
            callbacks.current.onCtrlSelectDevice?.({ kind: 'onu', id: onu.id });
            return;
          }
          if (!callbacks.current.onContextMenuDevice) return;
          event.preventDefault();
          event.stopPropagation();
          callbacks.current.onContextMenuDevice({
            kind: 'onu',
            id: onu.id,
            x: event.clientX,
            y: event.clientY,
          });
        });

        const created = makeMarker(map, onu.lat, onu.lng, element, 'center', canDragDevice);
        created.marker.on('dragstart', () => {
          dragged = true;
          justDraggedRef.current = true;
        });
        created.marker.on('drag', () => {
          const position = created.marker.getLatLng();
          setDragging({ kind: 'onu', id: onu.id, lat: position.lat, lng: position.lng });
        });
        created.marker.on('dragend', () => {
          const position = created.marker.getLatLng();
          setDragging({ kind: 'onu', id: onu.id, lat: position.lat, lng: position.lng });
          justDraggedRef.current = true;
          window.setTimeout(() => {
            justDraggedRef.current = false;
          }, 0);
          moveCallbacks.current.onMoveDevice?.({
            kind: 'onu',
            id: onu.id,
            lat: position.lat,
            lng: position.lng,
          });
          window.setTimeout(() => {
            dragged = false;
          }, 250);
          window.setTimeout(() => {
            setDragging((current) =>
              current &&
              current.kind === 'onu' &&
              current.id === onu.id &&
              Math.abs(current.lat - position.lat) < 1e-9 &&
              Math.abs(current.lng - position.lng) < 1e-9
                ? null
                : current,
            );
          }, 8000);
        });
        entry = created;
        onuMarkerRef.current.set(onu.id, entry);
      } else {
        entry.marker.setLatLng([onu.lat, onu.lng]);
        if (canDragDevice) entry.marker.dragging?.enable();
        else entry.marker.dragging?.disable();
      }

      const element = entry.el;
      element.innerHTML = buildOnuMarkerContent(onu);
      element.setAttribute(
        'aria-label',
        `ONU ${onu.username}${onu.fibreId ? ` — ${onu.fibreId}` : ''}`,
      );
      const isMulti = selectedDeviceIds?.has(onu.id) ?? false;
      const isCopyReady = copySelectedIds?.has(onu.id) ?? false;
      element.classList.toggle('is-multi-selected', isMulti);
      element.classList.toggle('is-copy-selected', isCopyReady);
      element.classList.toggle('is-selected', onu.id === selectedOnuId || isMulti);
      entry.marker.setZIndexOffset(
        isMulti ? 25 : isCopyReady ? 24 : onu.id === selectedOnuId ? 6 : 0,
      );
    });
  }, [onus, selectedOnuId, selectedDeviceIds, copySelectedIds, ready, canDragDevice]);

  // Mid-span fibre labels. Markers are reused so dragging only moves them and
  // updates the live distance instead of rebuilding the overlay every frame.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    const live = new Set(viewLinks.map((link) => link.id));
    labelRef.current.forEach((entry, id) => {
      if (!live.has(id)) {
        entry.marker.remove();
        labelRef.current.delete(id);
      }
    });

    const lanes = linkParallelLanes(viewLinks);
    viewLinks.forEach((link) => {
      const movedWithDrag = Boolean(
        (dragging &&
          ((dragging.kind === 'tj' &&
            (link.fromTjId === dragging.id || link.toTjId === dragging.id)) ||
            (dragging.kind === 'olt' &&
              (link.fromOltId === dragging.id || link.toOltId === dragging.id)) ||
            (dragging.kind === 'onu' &&
              (link.fromOnuId === dragging.id || link.toOnuId === dragging.id)))) ||
          linkPathPreview?.id === link.id,
      );

      const [midLng, midLat] = routeMidpoint(
        link.fromLat,
        link.fromLng,
        link.toLat,
        link.toLng,
        link.path,
      );

      let entry = labelRef.current.get(link.id);
      if (!entry) {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'link-label';
        element.setAttribute('aria-label', `Fibre link ${link.fibreId}`);
        element.addEventListener('click', (event) => {
          event.stopPropagation();
          callbacks.current.onSelectLink(link.id);
        });
        entry = makeMarker(map, midLat, midLng, element, 'center');
        // The chip must win over the spans and any device pin it lands on.
        entry.marker.setZIndexOffset(30);
        labelRef.current.set(link.id, entry);
      }

      // A label marker can outlive a hot reload or a map re-init, so it is
      // re-attached and shown again on every pass.
      if (!map.hasLayer(entry.marker)) entry.marker.addTo(map);
      entry.marker.setLatLng([midLat, midLng]);
      // Keep the label beside its own line when several share one device pair,
      // and slide it along the route so the fibre IDs do not stack.
      const lane = lanes.get(link.id);
      if (lane && (lane.offset !== 0 || lane.stagger !== 0)) {
        const fromPoint = map.latLngToContainerPoint([link.fromLat, link.fromLng]);
        const toPoint = map.latLngToContainerPoint([link.toLat, link.toLng]);
        const dx = toPoint.x - fromPoint.x;
        const dy = toPoint.y - fromPoint.y;
        const length = Math.hypot(dx, dy) || 1;
        const ux = dx / length;
        const uy = dy / length;
        entry.wrap.style.transform = `translate(calc(-50% + ${(uy * lane.offset + ux * lane.stagger).toFixed(1)}px), calc(-50% + ${(-ux * lane.offset + uy * lane.stagger).toFixed(1)}px))`;
      } else {
        entry.wrap.style.transform = '';
      }
      const element = entry.el;
      element.dataset.status = link.status;
      element.textContent = movedWithDrag
        ? `${link.fibreId} · ${formatDistance(link.lengthM)}`
        : link.fibreId;
      element.style.display = '';
      element.style.visibility = '';
      element.style.opacity = '';
    });
  }, [viewLinks, ready, dragging, linkPathPreview, zoomVersion]);

  // Google-Maps-style bend editing for the selected link: drag a solid handle to
  // move an existing bend, or drag a midpoint handle to add a new bend.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    bendMarkerRef.current.forEach((marker) => marker.remove());
    bendMarkerRef.current = [];
    if (!selectedLinkId || !canDragDevice || dragging) return;
    const link = links.find((item) => item.id === selectedLinkId);
    if (!link) return;

    const savedPath = link.path ?? [];
    const route = [
      { lat: link.fromLat, lng: link.fromLng },
      ...savedPath,
      { lat: link.toLat, lng: link.toLng },
    ];

    const makeHandle = (ghost: boolean) => {
      const element = document.createElement('div');
      element.style.cssText = [
        `width:${ghost ? 10 : 13}px`,
        `height:${ghost ? 10 : 13}px`,
        'border-radius:9999px',
        `background:${ghost ? 'rgba(34,211,238,0.55)' : '#ffffff'}`,
        'border:2px solid #06b6d4',
        'box-shadow:0 1px 4px rgba(2,6,23,0.45)',
        'cursor:grab',
        ghost ? 'opacity:0.85' : '',
      ].join(';');
      element.title = ghost ? 'Drag to add a bend' : 'Drag to move this bend';
      return element;
    };

    const bindDrag = (marker: L.Marker, buildPath: (lat: number, lng: number) => LinkPathPoint[]) => {
      marker.on('drag', () => {
        const position = marker.getLatLng();
        setLinkPathPreview({
          id: link.id,
          path: buildPath(position.lat, position.lng),
        });
      });
      marker.on('dragend', () => {
        const position = marker.getLatLng();
        justDraggedRef.current = true;
        window.setTimeout(() => {
          justDraggedRef.current = false;
        }, 0);
        const path = buildPath(position.lat, position.lng);
        setLinkPathPreview({ id: link.id, path });
        moveCallbacks.current.onMoveLinkPath?.(link.id, path);
      });
    };

    savedPath.forEach((point, index) => {
      const marker = L.marker([point.lat, point.lng], {
        icon: markerIcon(makeHandle(false), 'center'),
        draggable: true,
        keyboard: false,
      }).addTo(map);

      const pathWithPoint = (lat: number, lng: number) =>
        savedPath.map((item, itemIndex) =>
          itemIndex === index ? { lat, lng } : { lat: item.lat, lng: item.lng },
        );
      bindDrag(marker, pathWithPoint);
      bendMarkerRef.current.push(marker);
    });

    // A drag from a midpoint inserts one new bend for that segment.
    for (let segment = 0; segment < route.length - 1; segment += 1) {
      const start = route[segment];
      const end = route[segment + 1];
      const marker = L.marker([(start.lat + end.lat) / 2, (start.lng + end.lng) / 2], {
        icon: markerIcon(makeHandle(true), 'center'),
        draggable: true,
        keyboard: false,
      }).addTo(map);

      const pathWithInsertedBend = (lat: number, lng: number) => {
        const next = savedPath.map((item) => ({ lat: item.lat, lng: item.lng }));
        next.splice(segment, 0, { lat, lng });
        return next;
      };
      bindDrag(marker, pathWithInsertedBend);
      bendMarkerRef.current.push(marker);
    }
  }, [selectedLinkId, links, ready, canDragDevice, dragging]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.getContainer().style.cursor =
      mode === 'add-tj' ||
      mode === 'add-cut-tj' ||
      mode === 'add-olt' ||
      mode === 'add-onu' ||
      mode === 'draw-link' ||
      mode === 'route' ||
      mode === 'select' ||
      coordsActive ||
      measureMode !== 'none'
        ? 'crosshair'
        : '';
  }, [mode, measureMode, coordsActive, ready]);

  // Google Maps style location search pin marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    if (pinnedMarkerRef.current) {
      pinnedMarkerRef.current.remove();
      pinnedMarkerRef.current = null;
    }

    if (!pinnedLocation) return;

    const el = document.createElement('div');
    el.className = cn(
      'location-pin-container',
      pinnedLocation.pinOnly && 'location-pin-container--pin-only',
    );

    if (pinnedLocation.pinOnly) {
      el.innerHTML = `
        <div class="location-pin-pulse"></div>
        <div class="location-pin-marker" title="${escapeHtml(pinnedLocation.title)}" style="cursor: pointer;">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/>
            <circle cx="12" cy="10" r="3"/>
          </svg>
        </div>
      `;

      const pinMarker = el.querySelector('.location-pin-marker');
      pinMarker?.addEventListener('click', (e) => {
        e.stopPropagation();
        onClearPinnedLocation?.();
      });
    } else {
      el.innerHTML = `
        <div class="location-pin-pulse"></div>
        <div class="location-pin-marker" title="${escapeHtml(pinnedLocation.title)}">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/>
            <circle cx="12" cy="10" r="3"/>
          </svg>
        </div>
        <div class="location-pin-card">
          <div class="location-pin-card__header">
            <div class="location-pin-card__title">${escapeHtml(pinnedLocation.title)}</div>
            <button type="button" class="location-pin-card__close" aria-label="Dismiss pin" title="Dismiss pin">✕</button>
          </div>
          ${
            pinnedLocation.subtitle
              ? `<div class="location-pin-card__subtitle">${escapeHtml(pinnedLocation.subtitle)}</div>`
              : ''
          }
          <div class="location-pin-card__coords">${coordinateText(pinnedLocation.lat)}° N, ${coordinateText(pinnedLocation.lng)}° E</div>
          <div class="location-pin-card__actions">
            <button type="button" class="location-pin-card__btn-add location-pin-card__btn-add-tj">
              + Add TJ Here
            </button>
            <button type="button" class="location-pin-card__btn-add location-pin-card__btn-add-olt">
              + Add OLT Here
            </button>
            <button type="button" class="location-pin-card__btn-add location-pin-card__btn-add-onu">
              + Add ONU Here
            </button>
          </div>
        </div>
      `;

      const closeBtn = el.querySelector('.location-pin-card__close');
      closeBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        onClearPinnedLocation?.();
      });

      const addTjBtn = el.querySelector('.location-pin-card__btn-add-tj');
      addTjBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        onAddTjAtPinnedLocation?.({
          lat: pinnedLocation.lat,
          lng: pinnedLocation.lng,
          address: pinnedLocation.title,
        });
      });

      const addOltBtn = el.querySelector('.location-pin-card__btn-add-olt');
      addOltBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        onAddOltAtPinnedLocation?.({
          lat: pinnedLocation.lat,
          lng: pinnedLocation.lng,
          address: pinnedLocation.title,
        });
      });

      const addOnuBtn = el.querySelector('.location-pin-card__btn-add-onu');
      addOnuBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        onAddOnuAtPinnedLocation?.({
          lat: pinnedLocation.lat,
          lng: pinnedLocation.lng,
          address: pinnedLocation.title,
        });
      });
    }

    const marker = L.marker([pinnedLocation.lat, pinnedLocation.lng], {
      icon: markerIcon(el, 'bottom'),
    }).addTo(map);

    pinnedMarkerRef.current = marker;

    return () => {
      marker.remove();
      pinnedMarkerRef.current = null;
    };
  }, [pinnedLocation, ready, onClearPinnedLocation, onAddTjAtPinnedLocation, onAddOltAtPinnedLocation, onAddOnuAtPinnedLocation]);

  // Keep the connection tool's port popover pinned to its device while the map moves.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !connectTarget || connectTarget.lat == null || connectTarget.lng == null) {
      setConnectAnchor(null);
      return;
    }
    const targetLng = connectTarget.lng;
    const targetLat = connectTarget.lat;
    const place = () => {
      const point = map.latLngToContainerPoint([targetLat, targetLng]);
      const width = containerRef.current?.clientWidth ?? 800;
      setConnectAnchor({
        x: Math.min(Math.max(point.x, 132), Math.max(132, width - 132)),
        y: point.y,
      });
    };
    place();
    map.on('move', place);
    map.on('zoom', place);
    map.on('resize', place);
    return () => {
      map.off('move', place);
      map.off('zoom', place);
      map.off('resize', place);
    };
  }, [connectTarget, ready]);

  return (
    <div className="map-frame">
      <div ref={containerRef} className="absolute inset-0" />
      {connectTarget ? (
        <div
          className="absolute z-30 w-[252px]"
          style={
            connectAnchor
              ? {
                  left: connectAnchor.x,
                  top: Math.max(8, connectAnchor.y - 16),
                  transform: 'translate(-50%, -100%)',
                }
              : { left: '50%', top: 88, transform: 'translateX(-50%)' }
          }
        >
          <div className="overflow-hidden rounded-2xl border border-white/60 bg-background/95 shadow-2xl backdrop-blur dark:border-white/10">
            <div className="flex items-center gap-2 border-b border-border/60 px-2.5 py-2">
              <span className="grid size-6 shrink-0 place-items-center rounded-lg bg-primary/12 text-primary">
                <Cable className="size-3.5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-[11px] font-semibold">{connectTarget.code}</p>
                <p className="text-[8.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  {connectTarget.kind.toUpperCase()} · pick a port
                </p>
              </div>
              <button
                type="button"
                aria-label="Close port picker"
                onClick={() => onCancelConnectTarget?.()}
                className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition hover:bg-muted hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </div>
            <div className="max-h-64 overflow-y-auto p-1">
              {connectPorts.length === 0 ? (
                <p className="px-2 py-3 text-center text-[10.5px] text-muted-foreground">
                  This device has no ports to patch.
                </p>
              ) : (
                connectPortGroups.map((group, groupIndex) => (
                  <div key={group.name ?? `ports-${groupIndex}`}>
                    {group.name ? (
                      <p className="px-2 pb-0.5 pt-1.5 text-[8px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                        {group.name}
                      </p>
                    ) : null}
                    {group.ports.map((port, portIndex) => (
                      <button
                        key={`${group.name ?? `ports-${groupIndex}`}-${portIndex}`}
                        type="button"
                        aria-label={`${connectTarget.code} port ${port.name ?? port.label}`}
                        disabled={port.used}
                        onClick={() => onPickConnectPort?.(port.label)}
                        className={cn(
                          'flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left transition',
                          port.used
                            ? 'cursor-not-allowed opacity-45'
                            : 'hover:bg-primary/10',
                        )}
                      >
                        <span
                          className={cn(
                            'inline-block size-2.5 shrink-0 rounded-full border border-white/70 dark:border-slate-900',
                            !port.color && 'border-dashed border-muted-foreground/50 bg-transparent',
                          )}
                          style={port.color ? { backgroundColor: port.color } : undefined}
                        />
                        <span
                          className="min-w-0 flex-1 truncate font-mono text-[10.5px] font-semibold"
                          title={port.name && port.name !== port.label ? `Port ${port.label}` : undefined}
                        >
                          {port.name ?? port.label}
                        </span>
                        <span className="max-w-[86px] truncate text-[8.5px] text-muted-foreground">
                          {port.hint}
                        </span>
                        <span
                          className={cn(
                            'shrink-0 rounded px-1 py-0.5 text-[8px] font-semibold uppercase tracking-wide',
                            port.used
                              ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                              : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
                          )}
                        >
                          {port.used ? 'in use' : 'free'}
                        </span>
                      </button>
                    ))}
                  </div>
                ))
              )}
            </div>
            <div className="border-t border-border/60 px-2.5 py-1.5 text-[8.5px] text-muted-foreground">
              Occupied ports stay disabled · Esc cancels
            </div>
          </div>
        </div>
      ) : null}
      {ready && mode !== 'draw-link' && mode !== 'connect' ? (
        <MeasurePanel
          mode={coordsActive ? 'coords' : measureMode}
          kind={measureKind}
          points={measurePoints.length}
          distanceM={measureDistance}
          areaM2={measureArea}
          perimeterM={measurePerimeter}
          onStart={startMeasure}
          onUndo={undoMeasure}
          onClear={coordsActive ? stopCoords : clearMeasure}
          coords={pickedCoord}
          coordsCopied={coordsCopied}
          onStartCoords={startCoords}
          onCopyCoords={copyCoords}
        />
      ) : null}
      {selectionBox ? (
        <div
          className="pointer-events-none absolute z-30 rounded border-2 border-dashed border-rose-500 bg-rose-500/20 backdrop-blur-[0.5px]"
          style={{
            left: Math.min(selectionBox.startX, selectionBox.currentX),
            top: Math.min(selectionBox.startY, selectionBox.currentY),
            width: Math.abs(selectionBox.currentX - selectionBox.startX),
            height: Math.abs(selectionBox.currentY - selectionBox.startY),
          }}
        />
      ) : null}
      {!ready ? (
        <div className="pointer-events-none absolute inset-0 z-[3] grid place-items-center bg-background/70 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-3 text-muted-foreground">
            <span className="relative grid size-12 place-items-center rounded-2xl border border-primary/20 bg-primary/10">
              <Loader2 className="size-5 animate-spin text-primary" />
            </span>
            <p className="text-[11px] font-semibold uppercase tracking-[0.2em]">
              {cameraScope === 'national' ? 'Rendering national network…' : 'Rendering service area…'}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ---------- Overlay sync helpers (module scope, Leaflet layers) ---------- */

function syncDraftOverlay(
  groups: LayerGroups,
  path: LinkPathPoint[],
  cursor: { lng: number; lat: number } | null,
) {
  const coords: [number, number][] = path.map((point) => [point.lat, point.lng]);
  if (cursor && coords.length > 0) coords.push([cursor.lat, cursor.lng]);
  const hasLine = coords.length >= 2;
  groups.draftGlow.setLatLngs(hasLine ? coords : []);
  groups.draft.setLatLngs(hasLine ? coords : []);
  groups.draftGlow.setStyle({ color: '#000000', weight: 10, opacity: hasLine ? 0.25 : 0 });
  groups.draft.setStyle({
    color: '#000000',
    weight: 3,
    opacity: hasLine ? 0.95 : 0,
    dashArray: '3 2',
  });
}

function syncMeasureOverlay(
  groups: LayerGroups,
  points: LinkPathPoint[],
  cursor: { lng: number; lat: number } | null,
  mode: MeasureMode,
  dark: boolean,
) {
  if (points.length === 0) {
    groups.measureArea.clearLayers();
    groups.measureLine.setLatLngs([]);
    groups.measureLine.setStyle({ opacity: 0 });
    return;
  }

  const base = points.map((point) => [point.lat, point.lng] as [number, number]);
  const last = base[base.length - 1];
  const preview =
    cursor && (Math.abs(cursor.lng - points[points.length - 1].lng) > 1e-12 || Math.abs(cursor.lat - points[points.length - 1].lat) > 1e-12)
      ? [...base, [cursor.lat, cursor.lng] as [number, number]]
      : base;

  const closed = mode === 'area' && preview.length >= 3;
  const ring = closed ? [...preview, preview[0]] : preview;

  groups.measureLine.setLatLngs(ring.length >= 2 ? ring : []);
  groups.measureLine.setStyle({
    color: dark ? '#e2e8f0' : '#0f172a',
    weight: 2.2,
    opacity: ring.length >= 2 ? 1 : 0,
    dashArray: '4 3',
  });

  groups.measureArea.clearLayers();
  if (closed) {
    L.polygon(ring, {
      interactive: false,
      color: dark ? '#e2e8f0' : '#0f172a',
      weight: 0,
      fillColor: dark ? '#e2e8f0' : '#0f172a',
      fillOpacity: 0.12,
    }).addTo(groups.measureArea);
  }
}
