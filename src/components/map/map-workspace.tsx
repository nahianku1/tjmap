'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import {
  Cable,
  CheckCheck,
  CheckSquare,
  CopyPlus,
  Loader2,
  RefreshCw,
  RotateCcw,
  Route,
  Trash2,
  Undo2,
  Waypoints,
  WifiOff,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Topbar } from '@/components/dashboard/topbar';
import { Sidebar, type DeviceFilter } from '@/components/dashboard/sidebar';
import { MapFab } from '@/components/map/map-fab';
import { MapOverlay } from '@/components/dashboard/map-overlay';
import { OnuDialog } from '@/components/onu/onu-dialog';
import { TjDetailPanel } from '@/components/map/tj-detail-panel';
import { OltDetailPanel } from '@/components/olt/olt-detail-panel';
import { OnuDetailPanel } from '@/components/onu/onu-detail-panel';
import { OltDialog } from '@/components/olt/olt-dialog';
import { TjFormDialog } from '@/components/map/tj-form-dialog';
import { LinkDialog } from '@/components/map/link-dialog';
import { LinkTypeDialog } from '@/components/map/link-type-dialog';
import { LinkDetailPanel } from '@/components/map/link-detail-panel';
import {
  MapContextMenu,
  type MapContextMenuTarget,
} from '@/components/map/map-context-menu';
import { ConfirmDialog } from '@/components/map/confirm-dialog';
import { LocationSearch } from '@/components/map/location-search';
import { MapTransferDialog } from '@/components/map/map-transfer-dialog';
import { MapExportDialog } from '@/components/map/map-export-dialog';
import { SubAreaDialog } from '@/components/directory/sub-area-dialog';

import { Button } from '@/components/ui/button';
import { BrandMark } from '@/components/brand';
import { api, ApiError, fetcher } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import type {
  Area,
  FibreLink,
  DeviceKind,
  LinkDeviceRef,
  LinkPathPoint,
  Network,
  Olt,
  Onu,
  SubArea,
  Tj,
} from '@/lib/types';
import type { MapMode, MapRouteOverlay } from '@/components/map/network-map';
import { RoutePanel, type RouteEndpoint, type RouteTarget } from '@/components/map/route-panel';
import {
  buildRouteNodes,
  findShortestRoute,
  nearestRouteNode,
  routeKey,
  type RouteNode,
} from '@/lib/route-graph';
import { useStreetApproach, type StreetState } from '@/lib/street-route';
import type { SearchResultItem } from '@/lib/geocoding';
import {
  createMapTransfer,
  createSubAreaTransfer,
  downloadMapTransfer,
  importMapTransfer,
  mapTransferFilename,
} from '@/lib/map-transfer';
import type { KmlImportPayload } from '@/lib/kml';
import { cn, coordinatesText, formatDistance } from '@/lib/utils';
import { routeLengthMeters } from '@/lib/route';
import { devicePorts } from '@/lib/device-ports';
import {
  copyOltInput,
  copyOnuInput,
  copyTjInput,
  copiedLabel,
  COPY_STAGGER,
  nextCopyCode,
  nextCopyName,
  withCopyToken,
  type CopiedDevice,
} from '@/lib/device-copy';
import { tiaCoreColor, tiaCoreLabel, type FibreCableType } from '@/lib/fibre-cores';

const NetworkMap = dynamic(
  () => import('@/components/map/network-map').then((module) => ({ default: module.NetworkMap })),
  { ssr: false, loading: () => <MapSkeleton /> },
);

const fetchNetwork = (path: string) => fetcher<Network>(path);

/** A route endpoint resolved to its graph node (devices) or nearest node (free points). */
type RouteAnchor = {
  key: string;
  snapped: { node: RouteNode; distanceM: number } | null;
};

function snappedAnchorPoint(anchor: RouteAnchor | null): { lat: number; lng: number } | null {
  const node = anchor?.snapped?.node;
  if (!node || node.lat === null || node.lng === null) return null;
  return { lat: node.lat, lng: node.lng };
}

interface LinkDialogState {
  from: LinkDeviceRef | null;
  to: LinkDeviceRef | null;
  link: FibreLink | null;
}

function tjToRef(tj: Tj): LinkDeviceRef {
  return { kind: 'tj', id: tj.id, code: tj.code, name: tj.name, lat: tj.lat, lng: tj.lng };
}

function oltToRef(olt: Olt): LinkDeviceRef {
  return {
    kind: 'olt',
    id: olt.id,
    code: olt.code,
    name: olt.name,
    lat: olt.lat ?? undefined,
    lng: olt.lng ?? undefined,
  };
}

/** Fits a KML folder name into the sub-area name field (2–60 characters). */
function layerSubAreaName(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  const name = clean.length >= 2 ? clean : `${clean || 'KML'} layer`;
  return name.slice(0, 60);
}

function onuToRef(onu: Onu): LinkDeviceRef {
  return {
    kind: 'onu',
    id: onu.id,
    code: onu.fibreId ?? onu.username,
    name: onu.username,
    lat: onu.lat ?? undefined,
    lng: onu.lng ?? undefined,
  };
}

/**
 * The FTTH map workspace. Without `areaId` it renders the national network;
 * with one it scopes the data and camera to a single service area.
 */
export function MapWorkspace({ areaId }: { areaId?: string }) {
  const router = useRouter();
  const { status, isAdmin } = useAuth();

  const { data: area } = useSWR<Area>(
    status === 'authenticated' && areaId ? `/areas/${areaId}` : null,
    fetcher,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const { data, error, isLoading, mutate } = useSWR<Network>(
    status === 'authenticated' ? (areaId ? `/areas/${areaId}/network` : '/tjs/network') : null,
    fetchNetwork,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  // The map works against local device/link state so an optimistic move can be
  // applied and kept. SWR data is copied in whenever a fresh payload arrives.
  const [localTjs, setLocalTjs] = useState<Tj[]>(data?.tjs ?? []);
  const [localOlts, setLocalOlts] = useState<Olt[]>(data?.olts ?? []);
  const [localOnus, setLocalOnus] = useState<Onu[]>(data?.onus ?? []);
  const [localLinks, setLinks] = useState<FibreLink[]>(data?.links ?? []);
  const tjs = localTjs;
  const olts = localOlts;
  const onus = localOnus;
  const links = localLinks;
  const cutTjCount = useMemo(() => tjs.filter((tj) => tj.isCut).length, [tjs]);
  const cutLinkCount = useMemo(() => links.filter((link) => link.status === 'cut').length, [links]);
  const cutCount = cutTjCount + cutLinkCount;

  const [mode, setMode] = useState<MapMode>('idle');
  const [selectedTjId, setSelectedTjId] = useState<string | null>(null);
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null);
  const [selectedOltId, setSelectedOltId] = useState<string | null>(null);
  const [selectedOnuId, setSelectedOnuId] = useState<string | null>(null);
  const [oltForm, setOltForm] = useState<{
    olt: Olt | null;
    point: { lat: number; lng: number } | null;
  } | null>(null);
  const [oltToDelete, setOltToDelete] = useState<Olt | null>(null);
  const [focus, setFocus] = useState<{ lng: number; lat: number; zoom?: number; nonce: number } | null>(null);

  const [filter, setFilter] = useState<DeviceFilter>('all');
  const [search, setSearch] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [subAreaDialogOpen, setSubAreaDialogOpen] = useState(false);
  // Sub-area layers unchecked in the sidebar disappear from the map.
  const [hiddenSubAreaIds, setHiddenSubAreaIds] = useState<string[]>([]);

  const [tjFormOpen, setTjFormOpen] = useState(false);
  const [editingTj, setEditingTj] = useState<Tj | null>(null);
  const [draftPoint, setDraftPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [draftAddress, setDraftAddress] = useState<string | null>(null);
  const [createTjType, setCreateTjType] = useState<'box' | 'cut' | null>(null);
  const [prefillTjCores, setPrefillTjCores] = useState<import('@/lib/types').Core[] | null>(null);
  const [prefillTjFibreId, setPrefillTjFibreId] = useState<string | null>(null);
  const [joinRestoreLink, setJoinRestoreLink] = useState<FibreLink | null>(null);
  const [onuForm, setOnuForm] = useState<{
    onu: Onu | null;
    point: { lat: number; lng: number } | null;
  } | null>(null);
  const [onuToDelete, setOnuToDelete] = useState<Onu | null>(null);
  const [pinnedLocation, setPinnedLocation] = useState<{
    lat: number;
    lng: number;
    title: string;
    subtitle?: string;
    pinOnly?: boolean;
  } | null>(null);
  const [linkDialog, setLinkDialog] = useState<LinkDialogState | null>(null);
  // Map connection tool: click device → pick port → click far device → pick port.
  const [connectFrom, setConnectFrom] = useState<{ ref: LinkDeviceRef; port: string } | null>(null);
  const [connectTarget, setConnectTarget] = useState<LinkDeviceRef | null>(null);
  const [connectBends, setConnectBends] = useState<LinkPathPoint[]>([]);
  /** Ports picked on the map, still to be confirmed in the cable form. */
  const [linkDialogPorts, setLinkDialogPorts] = useState<{ from: string; to: string } | null>(null);
  const [linkDialogInitialPath, setLinkDialogInitialPath] = useState<LinkPathPoint[] | null>(null);
  /** Cable construction picker opened before the map picks ports. */
  const [linkTypePicker, setLinkTypePicker] = useState<{ ref: LinkDeviceRef | null } | null>(null);
  const [connectFibreType, setConnectFibreType] = useState<FibreCableType>('tube');
  const connecting = mode === 'connect';
  /** The cable form handed the map over to polygon-style route drawing. */
  const [drawingRoute, setDrawingRoute] = useState(false);
  const [linkPath, setLinkPath] = useState<LinkPathPoint[]>([]);
  const [tjToDelete, setTjToDelete] = useState<Tj | null>(null);
  const [linkToDelete, setLinkToDelete] = useState<FibreLink | null>(null);
  /** Device or cable the map's right-click menu is open for. */
  const [contextMenu, setContextMenu] = useState<MapContextMenuTarget | null>(null);
  const [selectedDevices, setSelectedDevices] = useState<
    Map<string, { kind: 'tj' | 'olt' | 'onu'; id: string }>
  >(new Map());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  /** Devices held by Ctrl+C, and the map point Ctrl+V pastes them at. */
  const [clipboard, setClipboard] = useState<CopiedDevice[] | null>(null);
  // The "copied" pill is only a confirmation, so it fades out on its own; the
  // clipboard itself stays loaded for Ctrl+V.
  const [clipboardPillVisible, setClipboardPillVisible] = useState(false);
  /** Devices Ctrl/⌘-clicked on the map: the explicit sources for Ctrl+C. */
  const [copyTargets, setCopyTargets] = useState<CopiedDevice[]>([]);
  /** Guards a held-down Ctrl+V from creating the same copy twice. */
  const pastingRef = useRef(false);
  const pointerRef = useRef<{ lat: number; lng: number } | null>(null);
  const copySelectedIds = useMemo(
    () => new Set(copyTargets.map((item) => item.device.id)),
    [copyTargets],
  );
  const [transferOpen, setTransferOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  /** Per-sub-area actions from the inventory cards. */
  const [subAreaForm, setSubAreaForm] = useState<SubArea | null>(null);
  const [subAreaToDelete, setSubAreaToDelete] = useState<SubArea | null>(null);
  const [deletingSubArea, setDeletingSubArea] = useState(false);
  const [subAreaExport, setSubAreaExport] = useState<SubArea | null>(null);
  const [subAreaImport, setSubAreaImport] = useState<SubArea | null>(null);
  const [deleteAllSubAreasOpen, setDeleteAllSubAreasOpen] = useState(false);
  const [deletingAllSubAreas, setDeletingAllSubAreas] = useState(false);

  // Shortest-route planner: two endpoints (device or free map point), the cable
  // path between their snapped nodes and an optional street leg at either end.
  const [routeOpen, setRouteOpen] = useState(false);
  const [routeStart, setRouteStart] = useState<RouteTarget | null>(null);
  const [routeTarget, setRouteTarget] = useState<RouteTarget | null>(null);
  const [routePicking, setRoutePicking] = useState<RouteEndpoint | null>(null);
  const [routeStreetEnabled, setRouteStreetEnabled] = useState(true);

  const routeNodes = useMemo(() => buildRouteNodes(tjs, olts, onus), [tjs, olts, onus]);
  const routeOrigin = useMemo<RouteAnchor | null>(() => {
    if (!routeStart) return null;
    if (routeStart.kind === 'device') return { key: routeStart.key, snapped: null };
    const snapped = nearestRouteNode(routeStart.lat, routeStart.lng, routeNodes);
    return snapped ? { key: snapped.node.key, snapped } : null;
  }, [routeStart, routeNodes]);
  const routeDestination = useMemo<RouteAnchor | null>(() => {
    if (!routeTarget) return null;
    if (routeTarget.kind === 'device') return { key: routeTarget.key, snapped: null };
    const snapped = nearestRouteNode(routeTarget.lat, routeTarget.lng, routeNodes);
    return snapped ? { key: snapped.node.key, snapped } : null;
  }, [routeTarget, routeNodes]);
  const route = useMemo(() => {
    if (!routeOrigin || !routeDestination) return null;
    // Prefer a healthy path; fall back to spans marked as cut so the planner
    // still explains how the target could be reached.
    return (
      findShortestRoute(routeOrigin.key, routeDestination.key, routeNodes, tjs, links) ??
      findShortestRoute(routeOrigin.key, routeDestination.key, routeNodes, tjs, links, {
        allowCut: true,
      })
    );
  }, [routeOrigin, routeDestination, routeNodes, tjs, links]);

  const routeStartPoint = routeStart?.kind === 'point' ? routeStart : null;
  const routeTargetPoint = routeTarget?.kind === 'point' ? routeTarget : null;
  const routeStartStreet = useStreetApproach(
    routeOpen && routeStreetEnabled,
    routeStartPoint,
    snappedAnchorPoint(routeOrigin),
  );
  const routeTargetStreet = useStreetApproach(
    routeOpen && routeStreetEnabled,
    routeTargetPoint,
    snappedAnchorPoint(routeDestination),
  );

  const routeOverlay = useMemo<MapRouteOverlay | null>(() => {
    if (!route) return null;
    const drops: { coordinates: [number, number][] }[] = [];
    const addDrop = (
      point: { lat: number; lng: number } | null,
      anchor: RouteAnchor | null,
      street: StreetState,
    ) => {
      const node = anchor?.snapped?.node;
      if (!point || !node || node.lat === null || node.lng === null) return;
      drops.push({
        coordinates:
          street.status === 'ready' && street.coordinates
            ? street.coordinates
            : [
                [node.lng, node.lat],
                [point.lng, point.lat],
              ],
      });
    };
    addDrop(routeStartPoint, routeOrigin, routeStartStreet);
    addDrop(routeTargetPoint, routeDestination, routeTargetStreet);
    return {
      linkIds: route.hops.map((hop) => hop.link.id),
      drops,
      start: routeStartPoint
        ? { lat: routeStartPoint.lat, lng: routeStartPoint.lng, label: routeStartPoint.label }
        : null,
      target: routeTargetPoint
        ? { lat: routeTargetPoint.lat, lng: routeTargetPoint.lng, label: routeTargetPoint.label }
        : null,
      signature: `${route.nodes.map((node) => node.key).join('>')}|${
        routeStartPoint ? `${routeStartPoint.lat},${routeStartPoint.lng}` : 'device'
      }|${routeTargetPoint ? `${routeTargetPoint.lat},${routeTargetPoint.lng}` : 'device'}|${
        routeStartStreet.status
      }:${routeStartStreet.distanceM ?? 0}|${routeTargetStreet.status}:${
        routeTargetStreet.distanceM ?? 0
      }`,
    };
  }, [route, routeStartPoint, routeTargetPoint, routeOrigin, routeDestination, routeStartStreet, routeTargetStreet]);

  const closeRoute = useCallback(() => {
    setRouteOpen(false);
    setRoutePicking(null);
    if (mode === 'route') setMode('idle');
  }, [mode]);

  const toggleRoute = useCallback(() => {
    if (routeOpen) {
      closeRoute();
      return;
    }
    setSelectedTjId(null);
    setSelectedLinkId(null);
    setSelectedOltId(null);
    setSelectedOnuId(null);
    setPinnedLocation(null);
    setRouteOpen(true);
  }, [routeOpen, closeRoute]);

  const toggleRoutePicking = useCallback(
    (which: RouteEndpoint) => {
      const next = routePicking === which ? null : which;
      setRoutePicking(next);
      setMode(next ? 'route' : 'idle');
    },
    [routePicking],
  );

  const handleRouteDevice = useCallback(
    (device: { kind: DeviceKind; id: string }) => {
      const key = routeKey(device.kind, device.id);
      if (!routeStart || routePicking === 'start') {
        setRouteStart({ kind: 'device', key });
      } else {
        setRouteTarget({ kind: 'device', key });
      }
      setRoutePicking(null);
      setMode('idle');
    },
    [routeStart, routePicking],
  );

  const selectedTj = useMemo(
    () => tjs.find((tj) => tj.id === selectedTjId) ?? null,
    [tjs, selectedTjId],
  );
  const selectedOlt = useMemo(
    () => olts.find((olt) => olt.id === selectedOltId) ?? null,
    [olts, selectedOltId],
  );
  const selectedOnu = useMemo(
    () => onus.find((onu) => onu.id === selectedOnuId) ?? null,
    [onus, selectedOnuId],
  );
  const selectedLink = useMemo(
    () => links.find((link) => link.id === selectedLinkId) ?? null,
    [links, selectedLinkId],
  );
  // A fibre connected to the ONU being edited owns its fibre ID, so that field
  // stays read-only while the cable is attached.
  const onuFormLinkedFibreId = useMemo(() => {
    const onuId = onuForm?.onu?.id;
    if (!onuId) return null;
    const link = links.find((item) => item.fromOnuId === onuId || item.toOnuId === onuId);
    return link?.fibreId ?? null;
  }, [links, onuForm]);

  // Layer visibility: devices and links filed under a hidden sub-area are not
  // drawn on the map. Unassigned items always stay visible.
  const hiddenSubAreaSet = useMemo(() => new Set(hiddenSubAreaIds), [hiddenSubAreaIds]);
  const visibleTjs = useMemo(
    () =>
      hiddenSubAreaSet.size === 0
        ? tjs
        : tjs.filter((tj) => !tj.subAreaId || !hiddenSubAreaSet.has(tj.subAreaId)),
    [tjs, hiddenSubAreaSet],
  );
  const visibleOlts = useMemo(
    () =>
      hiddenSubAreaSet.size === 0
        ? olts
        : olts.filter((olt) => !olt.subAreaId || !hiddenSubAreaSet.has(olt.subAreaId)),
    [olts, hiddenSubAreaSet],
  );
  const visibleOnus = useMemo(
    () =>
      hiddenSubAreaSet.size === 0
        ? onus
        : onus.filter((onu) => !onu.subAreaId || !hiddenSubAreaSet.has(onu.subAreaId)),
    [onus, hiddenSubAreaSet],
  );
  const visibleLinks = useMemo(() => {
    if (hiddenSubAreaSet.size === 0) return links;
    // A span also leaves the map when either endpoint device does, otherwise the
    // line would hang in space with no marker at its end.
    const visibleDeviceIds = new Set([
      ...visibleTjs.map((tj) => tj.id),
      ...visibleOlts.map((olt) => olt.id),
      ...visibleOnus.map((onu) => onu.id),
    ]);
    return links.filter((link) => {
      if (link.subAreaId && hiddenSubAreaSet.has(link.subAreaId)) return false;
      const endpointIds = [
        link.fromTjId,
        link.fromOltId,
        link.fromOnuId,
        link.toTjId,
        link.toOltId,
        link.toOnuId,
      ];
      return endpointIds.every((id) => !id || visibleDeviceIds.has(id));
    });
  }, [links, visibleTjs, visibleOlts, visibleOnus, hiddenSubAreaSet]);

  const toggleSubAreaVisibility = (subAreaId: string, visible: boolean) => {
    setHiddenSubAreaIds((current) => {
      if (visible) return current.filter((id) => id !== subAreaId);
      return current.includes(subAreaId) ? current : [...current, subAreaId];
    });
    if (visible) return;
    // Close a detail panel whose asset just left the map.
    const hiddenDeviceIds = new Set([
      ...tjs.filter((tj) => tj.subAreaId === subAreaId).map((tj) => tj.id),
      ...olts.filter((olt) => olt.subAreaId === subAreaId).map((olt) => olt.id),
      ...onus.filter((onu) => onu.subAreaId === subAreaId).map((onu) => onu.id),
    ]);
    if (selectedTjId && hiddenDeviceIds.has(selectedTjId)) setSelectedTjId(null);
    if (selectedOltId && hiddenDeviceIds.has(selectedOltId)) setSelectedOltId(null);
    if (selectedOnuId && hiddenDeviceIds.has(selectedOnuId)) setSelectedOnuId(null);
    const selectedSpan = links.find((link) => link.id === selectedLinkId);
    if (
      selectedSpan &&
      (selectedSpan.subAreaId === subAreaId ||
        [selectedSpan.fromTjId, selectedSpan.fromOltId, selectedSpan.fromOnuId,
          selectedSpan.toTjId, selectedSpan.toOltId, selectedSpan.toOnuId].some(
          (id) => id && hiddenDeviceIds.has(id),
        ))
    ) {
      setSelectedLinkId(null);
    }
  };

  // Camera for the selected area. It is built from the area's own joints, OLTs and ONUs
  // (the network payload is already filtered by area on the server), so opening an
  // area always frames that area — never the national map and never another
  // district. `bounds` is preferred so the whole area fits; a centre/zoom is only
  // used when the area has no mapped assets yet.
  const initialCamera = useMemo<{
    bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number } | null;
    view: { lat: number; lng: number; zoom: number } | null;
  }>(() => {
    if (!areaId) return { bounds: null, view: null };

    const points: { lat: number; lng: number }[] = [];
    for (const tj of tjs) points.push({ lat: tj.lat, lng: tj.lng });
    for (const olt of olts) {
      if (olt.lat !== null && olt.lng !== null) points.push({ lat: olt.lat, lng: olt.lng });
    }
    for (const onu of onus) {
      if (onu.lat !== null && onu.lng !== null) points.push({ lat: onu.lat, lng: onu.lng });
    }

    if (points.length > 0) {
      const lats = points.map((point) => point.lat);
      const lngs = points.map((point) => point.lng);
      const minLat = Math.min(...lats);
      const maxLat = Math.max(...lats);
      const minLng = Math.min(...lngs);
      const maxLng = Math.max(...lngs);
      // Breathing room so markers are not glued to the edge, and so a single
      // joint still resolves to a sensible street-level zoom.
      const padLat = Math.max((maxLat - minLat) * 0.12, 0.0035);
      const padLng = Math.max((maxLng - minLng) * 0.12, 0.0035);
      return {
        bounds: {
          minLat: minLat - padLat,
          maxLat: maxLat + padLat,
          minLng: minLng - padLng,
          maxLng: maxLng + padLng,
        },
        view: null,
      };
    }

    // No joints or OLTs in this area yet: fall back to the area record itself,
    // then to its own parent district (never another district, never the country).
    if (area?.bounds) return { bounds: area.bounds, view: null };
    if (area && area.lat !== null && area.lng !== null) {
      return { bounds: null, view: { lat: area.lat, lng: area.lng, zoom: area.zoom ?? 13 } };
    }

    const parent = area?.district ?? null;
    if (parent?.bounds) return { bounds: parent.bounds, view: null };
    if (parent && parent.lat !== null && parent.lng !== null) {
      return { bounds: null, view: { lat: parent.lat, lng: parent.lng, zoom: parent.zoom ?? 10 } };
    }

    return { bounds: null, view: null };
  }, [areaId, area, tjs, olts]);

  useEffect(() => {
    if (status === 'anonymous') router.replace('/login');
  }, [status, router]);

  useEffect(() => {
    setHiddenSubAreaIds([]);
  }, [areaId]);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (selectedDevices.size > 0 || mode === 'select') {
          setSelectedDevices(new Map());
          if (mode === 'select') setMode('idle');
          return;
        }
        if (mode === 'draw-link') {
          setDrawingRoute(false);
          setMode('idle');
          return;
        }
        if (mode === 'connect') {
          setConnectFrom(null);
          setConnectTarget(null);
          setConnectBends([]);
          setMode('idle');
          return;
        }
        if (mode !== 'idle') {
          setMode('idle');
          if (mode === 'route') setRoutePicking(null);
        }
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedDevices.size > 0 && isAdmin) {
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
          return;
        }
        event.preventDefault();
        setBulkDeleteOpen(true);
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [mode, selectedDevices, isAdmin]);

  useEffect(() => {
    function handleSidebarKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key === 'b') {
        event.preventDefault();
        setSidebarCollapsed((c) => !c);
      }
    }
    window.addEventListener('keydown', handleSidebarKey);
    return () => window.removeEventListener('keydown', handleSidebarKey);
  }, []);

  // Mobile inventory drawer: close on Escape or when the desktop rail appears.
  useEffect(() => {
    if (!mobileSidebarOpen) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileSidebarOpen(false);
    };
    const desktop = window.matchMedia('(min-width: 1024px)');
    const handleDesktop = () => {
      if (desktop.matches) setMobileSidebarOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    desktop.addEventListener('change', handleDesktop);
    return () => {
      window.removeEventListener('keydown', handleKey);
      desktop.removeEventListener('change', handleDesktop);
    };
  }, [mobileSidebarOpen]);

  // Mirror fresh server payloads into the local state the map renders from.
  useEffect(() => {
    setLocalTjs(data?.tjs ?? []);
    setLocalOlts(data?.olts ?? []);
    setLocalOnus(data?.onus ?? []);
    setLinks(data?.links ?? []);
  }, [data]);

  /**
   * Optimistically removes one or more devices and all their links from local state,
   * then frees the cores on every other device that those links connected to.
   * Call this right after the API delete succeeds, before mutate().
   */
  const applyMultipleDeviceDeletions = useCallback(
    (devices: Array<{ id: string; kind: 'tj' | 'olt' | 'onu' }>) => {
      if (devices.length === 0) return;
      const tjIds = new Set(devices.filter((d) => d.kind === 'tj').map((d) => d.id));
      const oltIds = new Set(devices.filter((d) => d.kind === 'olt').map((d) => d.id));
      const onuIds = new Set(devices.filter((d) => d.kind === 'onu').map((d) => d.id));

      // Collect every link that touched any deleted device.
      setLinks((prevLinks) => {
        const dying = prevLinks.filter((l) => {
          if (l.fromTjId && tjIds.has(l.fromTjId)) return true;
          if (l.toTjId && tjIds.has(l.toTjId)) return true;
          if (l.fromOltId && oltIds.has(l.fromOltId)) return true;
          if (l.toOltId && oltIds.has(l.toOltId)) return true;
          if (l.fromOnuId && onuIds.has(l.fromOnuId)) return true;
          if (l.toOnuId && onuIds.has(l.toOnuId)) return true;
          return false;
        });
        const dyingIds = new Set(dying.map((l) => l.id));
        const dyingPrefixes = [...dyingIds].map((id) => `uf-link-${id}-`);

        // Free TJ cores/outputs/splitter legs connected via any dying link.
        setLocalTjs((prevTjs) =>
          prevTjs
            .filter((tj) => !tjIds.has(tj.id))
            .map((tj) => {
              const freeCore = (core: import('@/lib/types').Core) => {
                const lid = (core as { connectedLinkId?: string }).connectedLinkId;
                return lid && dyingIds.has(lid)
                  ? { ...core, status: 'free' as const, connectedLinkId: undefined }
                  : core;
              };
              const freeSplitter = (sp: import('@/lib/types').Tj['splitter']) =>
                sp ? { ...sp, outputs: (sp.outputs ?? []).map(freeCore) } : sp;
              return {
                ...tj,
                cores: (tj.cores ?? []).map(freeCore),
                outputCores: (tj.outputCores ?? []).map(freeCore),
                splitter: freeSplitter(tj.splitter),
                splitters: (tj.splitters ?? []).map(freeSplitter),
                userFibres: (tj.userFibres ?? []).filter(
                  (uf) => !dyingPrefixes.some((p) => String((uf as { id?: string }).id ?? '').startsWith(p)),
                ),
              };
            }),
        );

        // Free ONU cores connected via any dying link.
        setLocalOnus((prevOnus) =>
          prevOnus
            .filter((onu) => !onuIds.has(onu.id))
            .map((onu) => ({
              ...onu,
              cores: (onu.cores ?? []).map((core) => {
                const lid = (core as { connectedLinkId?: string }).connectedLinkId;
                return lid && dyingIds.has(lid)
                  ? { ...core, status: 'free' as const, connectedLinkId: undefined }
                  : core;
              }),
            })),
        );

        // Remove OLTs from local list if any were deleted.
        if (oltIds.size > 0) {
          setLocalOlts((prevOlts) => prevOlts.filter((o) => !oltIds.has(o.id)));
        }

        // Return links without the dying ones.
        return prevLinks.filter((l) => !dyingIds.has(l.id));
      });
    },
    [],
  );

  const applyDeviceDeletion = useCallback(
    (deletedDeviceId: string, deletedKind: 'tj' | 'olt' | 'onu') => {
      applyMultipleDeviceDeletions([{ id: deletedDeviceId, kind: deletedKind }]);
    },
    [applyMultipleDeviceDeletions],
  );

  const selectedDeviceIds = useMemo(
    () => new Set(selectedDevices.keys()),
    [selectedDevices],
  );

  const selectionBreakdown = useMemo(() => {
    let tjCount = 0;
    let oltCount = 0;
    let onuCount = 0;
    selectedDevices.forEach((d) => {
      if (d.kind === 'tj') tjCount++;
      else if (d.kind === 'olt') oltCount++;
      else if (d.kind === 'onu') onuCount++;
    });
    const parts: string[] = [];
    if (tjCount > 0) parts.push(`${tjCount} TJ${tjCount > 1 ? 's' : ''}`);
    if (oltCount > 0) parts.push(`${oltCount} OLT${oltCount > 1 ? 's' : ''}`);
    if (onuCount > 0) parts.push(`${onuCount} ONU${onuCount > 1 ? 's' : ''}`);
    return {
      total: selectedDevices.size,
      tjCount,
      oltCount,
      onuCount,
      summary: parts.join(', ') || `${selectedDevices.size} devices`,
    };
  }, [selectedDevices]);

  const handleToggleSelectDevice = useCallback(
    (device: { kind: 'tj' | 'olt' | 'onu'; id: string }) => {
      setSelectedDevices((prev) => {
        const next = new Map(prev);
        if (next.has(device.id)) {
          next.delete(device.id);
        } else {
          next.set(device.id, device);
        }
        return next;
      });
      setSelectedTjId(null);
      setSelectedOltId(null);
      setSelectedOnuId(null);
      setSelectedLinkId(null);
    },
    [],
  );

  const handleSelectDevicesInBox = useCallback(
    (devices: Array<{ kind: 'tj' | 'olt' | 'onu'; id: string }>, append = true) => {
      setSelectedDevices((prev) => {
        const next = append ? new Map(prev) : new Map();
        devices.forEach((d) => next.set(d.id, d));
        return next;
      });
      setSelectedTjId(null);
      setSelectedOltId(null);
      setSelectedOnuId(null);
      setSelectedLinkId(null);
    },
    [],
  );

  const handleSelectAllVisible = useCallback(() => {
    setSelectedDevices((prev) => {
      const next = new Map(prev);
      visibleTjs.forEach((tj) => next.set(tj.id, { kind: 'tj', id: tj.id }));
      visibleOlts.forEach((olt) => next.set(olt.id, { kind: 'olt', id: olt.id }));
      visibleOnus.forEach((onu) => next.set(onu.id, { kind: 'onu', id: onu.id }));
      return next;
    });
  }, [visibleTjs, visibleOlts, visibleOnus]);

  const handleClearSelection = useCallback(() => {
    setSelectedDevices(new Map());
    if (mode === 'select') {
      setMode('idle');
    }
  }, [mode]);

  async function confirmBulkDelete() {
    if (selectedDevices.size === 0) return;
    setBulkDeleting(true);
    try {
      const devicesToDelete = Array.from(selectedDevices.values());
      const results = await Promise.allSettled(
        devicesToDelete.map((device) => {
          if (device.kind === 'tj') return api.deleteTj(device.id);
          if (device.kind === 'olt') return api.deleteOlt(device.id);
          return api.deleteOnu(device.id);
        }),
      );

      const succeeded = devicesToDelete.filter((_, idx) => results[idx].status === 'fulfilled');
      const failed = devicesToDelete.filter((_, idx) => results[idx].status === 'rejected');

      if (succeeded.length > 0) {
        applyMultipleDeviceDeletions(succeeded);
        toast.success(`Deleted ${succeeded.length} device${succeeded.length === 1 ? '' : 's'}`, {
          description: 'Connected links were removed and device cores were automatically freed.',
        });
      }

      if (failed.length > 0) {
        toast.error(`Failed to delete ${failed.length} device${failed.length === 1 ? '' : 's'}`);
      }

      setSelectedDevices(new Map());
      setBulkDeleteOpen(false);
      if (mode === 'select') setMode('idle');
      await mutate();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete selected devices');
    } finally {
      setBulkDeleting(false);
    }
  }

  const focusOn = useCallback((tj: Tj) => {
    setFocus({ lng: tj.lng, lat: tj.lat, zoom: 13.4, nonce: Date.now() });
  }, []);

  const handleSelectTj = useCallback((id: string) => {
    setCopyTargets([]);
    setSelectedTjId(id);
    setSelectedLinkId(null);
    setSelectedOltId(null);
    setSelectedOnuId(null);
  }, []);

  const handleSelectLink = useCallback(
    (id: string) => {
      if (!links.some((item) => item.id === id)) return;
      setCopyTargets([]);
      setSelectedTjId(null);
      setSelectedOltId(null);
      setSelectedOnuId(null);
      setSelectedLinkId(id);
    },
    [links],
  );

  const handleSelectOlt = useCallback((id: string) => {
    setCopyTargets([]);
    setSelectedOltId(id);
    setSelectedTjId(null);
    setSelectedLinkId(null);
    setSelectedOnuId(null);
  }, []);

  const handleSelectOnu = useCallback((id: string) => {
    setCopyTargets([]);
    setSelectedOnuId(id);
    setSelectedTjId(null);
    setSelectedOltId(null);
    setSelectedLinkId(null);
  }, []);

  // ── Copy / paste on the map ─────────────────────────────────────────────
  // A plain left click opens the details panel; Ctrl/⌘+click toggles a device
  // in the copy selection and leaves the panel closed. Ctrl+C snapshots the
  // whole selection and Ctrl+V creates independent copies where the pointer is.
  // Links are never copyable.
  const handleCtrlSelectDevice = useCallback(
    (device: { kind: DeviceKind; id: string }) => {
      let target: CopiedDevice | null = null;
      if (device.kind === 'tj') {
        const tj = tjs.find((item) => item.id === device.id);
        if (tj) target = { kind: 'tj', device: tj };
      } else if (device.kind === 'olt') {
        const olt = olts.find((item) => item.id === device.id);
        if (olt) target = { kind: 'olt', device: olt };
      } else {
        const onu = onus.find((item) => item.id === device.id);
        if (onu) target = { kind: 'onu', device: onu };
      }
      if (!target) return;
      const picked = target;
      setCopyTargets((current) => {
        const alreadyPicked = current.some(
          (item) => item.kind === picked.kind && item.device.id === picked.device.id,
        );
        if (alreadyPicked) {
          return current.filter(
            (item) => !(item.kind === picked.kind && item.device.id === picked.device.id),
          );
        }
        return [...current, picked];
      });
    },
    [olts, onus, tjs],
  );

  const pasteCopiedDevices = useCallback(async () => {
    if (!clipboard || clipboard.length === 0 || pastingRef.current) return;
    if (!isAdmin) {
      toast.error('Viewer seat', { description: 'Only admins can add devices.' });
      return;
    }

    const pointer = pointerRef.current;
    const takenCodes = new Set(
      [
        ...tjs.map((tj) => tj.code),
        ...olts.map((olt) => olt.code),
        ...onus.map((onu) => onu.username),
      ].map((value) => value.toLowerCase()),
    );
    const takenNames = new Set(olts.map((olt) => olt.name.toLowerCase()));

    // Every copy of a batch gets its own grid cell around the pointer (or around
    // its own source when the pointer has left the map), never the same spot.
    const step = COPY_STAGGER * 2;
    const positions = clipboard.map((source, index) => {
      const baseLat = pointer?.lat ?? source.device.lat;
      const baseLng = pointer?.lng ?? source.device.lng;
      if (baseLat === null || baseLng === null) return null;
      return {
        lat: baseLat + Math.floor(index / 3) * step,
        lng: baseLng + (index % 3) * step,
      };
    });
    if (positions.every((point) => point === null)) {
      toast.error('Point at the map first', {
        description: 'Hover where the copies should go, then press Ctrl+V.',
      });
      return;
    }

    const placementFor = (source: CopiedDevice, point: { lat: number; lng: number }) => {
      const device = source.device;
      const area = areaId ?? device.areaId ?? null;
      const sameArea = !areaId || !device.areaId || areaId === device.areaId;
      return {
        lat: point.lat,
        lng: point.lng,
        areaId: area,
        subAreaId: sameArea ? (device.subAreaId ?? null) : null,
      };
    };
    const codeFor = (source: CopiedDevice) => {
      if (source.kind === 'tj') return nextCopyCode(source.device.code, takenCodes, 40);
      if (source.kind === 'olt') return nextCopyCode(source.device.code, takenCodes, 14);
      return nextCopyCode(source.device.username, takenCodes, 80);
    };
    const nameFor = (source: CopiedDevice) => {
      if (source.kind === 'tj') {
        return source.device.name ? nextCopyName(source.device.name, takenNames, 120) : undefined;
      }
      if (source.kind === 'olt') return nextCopyName(source.device.name, takenNames, 80);
      return undefined;
    };
    const maxCodeLength = (source: CopiedDevice) =>
      source.kind === 'olt' ? 14 : source.kind === 'onu' ? 80 : 40;
    const createCopy = (
      source: CopiedDevice,
      placement: { lat: number; lng: number; areaId: string | null; subAreaId: string | null },
      code: string,
      name?: string,
    ) => {
      if (source.kind === 'tj') {
        return api.createTj(copyTjInput(source.device, { ...placement, code, name }));
      }
      if (source.kind === 'olt') {
        return api.createOlt(
          copyOltInput(source.device, { ...placement, code, name: name ?? source.device.name }),
        );
      }
      return api.createOnu(copyOnuInput(source.device, { ...placement, username: code }));
    };

    pastingRef.current = true;
    const created: { kind: CopiedDevice['kind']; id: string }[] = [];
    let failed = 0;
    let failure: unknown = null;
    try {
      for (let index = 0; index < clipboard.length; index += 1) {
        const source = clipboard[index];
        const point = positions[index];
        if (!point) {
          failed += 1;
          continue;
        }
        const placement = placementFor(source, point);
        const code = codeFor(source);
        const name = nameFor(source);
        // Reserve this copy's names so the next one takes the following suffix.
        takenCodes.add(code.toLowerCase());
        if (name) takenNames.add(name.toLowerCase());
        try {
          try {
            const saved = await createCopy(source, placement, code, name);
            created.push({ kind: source.kind, id: saved.id });
          } catch (err) {
            // Device codes are unique network-wide, so a copy can still collide
            // with a device filed in another area; retry once with a token.
            if (!(err instanceof ApiError) || (err.status !== 400 && err.status !== 409)) throw err;
            const saved = await createCopy(
              source,
              placement,
              withCopyToken(code, maxCodeLength(source)),
              source.kind === 'olt' && name ? withCopyToken(name, 80) : name,
            );
            created.push({ kind: source.kind, id: saved.id });
          }
        } catch (err) {
          failed += 1;
          failure = err;
        }
      }

      await mutate();
      // Adding devices never opens a panel by itself; the toast is the only
      // confirmation, and the user can click a copy to inspect it.
      if (created.length > 0) {
        const title = created.length === 1 ? 'Device pasted' : `${created.length} devices pasted`;
        const first = positions.find(
          (point): point is { lat: number; lng: number } => point !== null,
        );
        if (first) {
          toast.success(title, {
            description: `Placed around ${coordinatesText(first.lat, first.lng)}.`,
          });
        } else {
          toast.success(title);
        }
      }
      if (failed > 0) {
        toast.error(
          failed === 1 ? 'One device could not be pasted' : `${failed} devices could not be pasted`,
          {
            description:
              failure instanceof ApiError ? failure.message : 'The server rejected the copy.',
          },
        );
      }
      // Stagger the next paste instead of stacking it on the same coordinate.
      if (pointer) {
        pointerRef.current = { lat: pointer.lat + COPY_STAGGER, lng: pointer.lng + COPY_STAGGER };
      }
    } finally {
      pastingRef.current = false;
    }
  }, [areaId, clipboard, isAdmin, mutate, olts, onus, tjs]);

  useEffect(() => {
    if (!clipboard || clipboard.length === 0) {
      setClipboardPillVisible(false);
      return;
    }
    setClipboardPillVisible(true);
    const timer = window.setTimeout(() => setClipboardPillVisible(false), 3000);
    return () => window.clearTimeout(timer);
  }, [clipboard]);

  // Ctrl+C snapshots the Ctrl+clicked devices (or the one whose panel is open);
  // Ctrl+V drops the whole batch at the pointer. A link is never copied, and the
  // shortcut says so instead of silently doing nothing.
  useEffect(() => {
    function isTypingTarget(target: EventTarget | null) {
      const element = target as HTMLElement | null;
      if (!element) return false;
      return (
        element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable
      );
    }
    function handleCopyPaste(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== 'c' && key !== 'v') return;
      // The detail sheets stay open while a device is selected, so only the
      // add/edit forms block the shortcuts.
      const formOpen =
        tjFormOpen ||
        Boolean(oltForm) ||
        Boolean(onuForm) ||
        Boolean(linkDialog) ||
        Boolean(linkTypePicker) ||
        Boolean(subAreaForm) ||
        Boolean(subAreaExport) ||
        Boolean(subAreaImport) ||
        transferOpen ||
        exportOpen;
      if (isTypingTarget(event.target) || formOpen) return;

      if (key === 'c') {
        const selection: CopiedDevice[] =
          copyTargets.length > 0
            ? copyTargets
            : selectedTj
              ? [{ kind: 'tj', device: selectedTj }]
              : selectedOlt
                ? [{ kind: 'olt', device: selectedOlt }]
                : selectedOnu
                  ? [{ kind: 'onu', device: selectedOnu }]
                  : [];
        if (selection.length === 0) {
          if (selectedLink) {
            setClipboard(null);
            toast.error("Links can't be copied", {
              description: 'Ctrl+click a TJ, OLT or ONU to select it for copying.',
            });
          }
          return;
        }
        event.preventDefault();
        setClipboard(selection);
        toast.success(
          selection.length === 1
            ? `${copiedLabel(selection[0])} copied`
            : `${selection.length} devices copied`,
          {
            description: 'Hover the map and press Ctrl+V to paste the copies.',
            duration: 3000,
          },
        );
        return;
      }

      if (!clipboard || clipboard.length === 0 || pastingRef.current) return;
      event.preventDefault();
      void pasteCopiedDevices();
    }
    window.addEventListener('keydown', handleCopyPaste);
    return () => window.removeEventListener('keydown', handleCopyPaste);
  }, [
    clipboard,
    copyTargets,
    exportOpen,
    linkDialog,
    linkTypePicker,
    oltForm,
    onuForm,
    pasteCopiedDevices,
    selectedLink,
    selectedOlt,
    selectedOnu,
    selectedTj,
    subAreaExport,
    subAreaForm,
    subAreaImport,
    tjFormOpen,
    transferOpen,
  ]);

  // The route stays highlighted; clicking a joint in the chain opens its panel.
  const handleRouteNodeSelect = useCallback(
    (node: { kind: DeviceKind; id: string }) => {
      closeRoute();
      if (node.kind === 'tj') handleSelectTj(node.id);
      else if (node.kind === 'olt') handleSelectOlt(node.id);
      else handleSelectOnu(node.id);
    },
    [closeRoute, handleSelectTj, handleSelectOlt, handleSelectOnu],
  );

  const handleMapClick = useCallback(
    (point: { lng: number; lat: number }) => {
      if (mode === 'route') {
        const picked: RouteTarget = {
          kind: 'point',
          lat: point.lat,
          lng: point.lng,
          label: coordinatesText(point.lat, point.lng),
        };
        if (routePicking === 'start') {
          setRouteStart(picked);
        } else {
          setRouteTarget(picked);
        }
        setRoutePicking(null);
        setMode('idle');
        return;
      }
      if (!isAdmin) {
        toast.error('Viewer seat', { description: 'Only admins can add TJs.' });
        setMode('idle');
        return;
      }
      if (mode === 'add-olt') {
        setOltForm({ olt: null, point: { lat: point.lat, lng: point.lng } });
        setSelectedOltId(null);
        setMode('idle');
        return;
      }
      if (mode === 'add-tj') {
        setDraftPoint({ lat: point.lat, lng: point.lng });
        setEditingTj(null);
        setCreateTjType('box');
        setTjFormOpen(true);
        setMode('idle');
        return;
      }
      if (mode === 'add-cut-tj') {
        setDraftPoint({ lat: point.lat, lng: point.lng });
        setEditingTj(null);
        setCreateTjType('cut');
        setTjFormOpen(true);
        setMode('idle');
        return;
      }
      if (mode === 'add-onu') {
        setSelectedOnuId(null);
        setOnuForm({ onu: null, point: { lat: point.lat, lng: point.lng } });
        setMode('idle');
        return;
      }
    },
    [isAdmin, mode, routePicking],
  );

  const handleBackgroundClick = useCallback(() => {
    if (mode === 'idle') {
      setCopyTargets([]);
      setSelectedLinkId(null);
      setSelectedOltId(null);
      setSelectedOnuId(null);
      setPinnedLocation(null);
    }
  }, [mode]);

  const startAddSplitterTjMode = useCallback(() => {
    if (!isAdmin) return;
    setSelectedTjId(null);
    setMode('add-tj');
    toast.info('Add Splitter TJ', {
      description: area
        ? `Click the map inside ${area.name} to place it.`
        : 'Click the map inside Bangladesh to place it.',
    });
  }, [isAdmin, area]);

  const startAddCutTjMode = useCallback(() => {
    if (!isAdmin) return;
    setSelectedTjId(null);
    setMode('add-cut-tj');
    toast.info('Add Fibre Cut TJ', {
      description: area
        ? `Click the map inside ${area.name} to place the cut TJ.`
        : 'Click the map inside Bangladesh to place the cut TJ.',
    });
  }, [isAdmin, area]);

  const startAddOltMode = useCallback(() => {
    if (!isAdmin) return;
    setSelectedTjId(null);
    setSelectedOltId(null);
    setMode('add-olt');
    toast.info('Add OLT mode', {
      description: area
        ? `Click where the cabinet sits inside ${area.name}.`
        : 'Click where the OLT cabinet sits on the map.',
    });
  }, [isAdmin, area]);

  const startAddOnuMode = useCallback(() => {
    if (!isAdmin) return;
    setSelectedTjId(null);
    setSelectedOltId(null);
    setSelectedOnuId(null);
    setMode('add-onu');
    toast.info('Add ONU', {
      description: area
        ? `Click the map inside ${area.name} to place the ONU.`
        : 'Click the map inside Bangladesh to place the ONU.',
    });
  }, [isAdmin, area]);

  /**
   * Enter the map connection tool: no dialog, ports are picked in a popover on
   * each device and clicks on the map draw the cable's polygon route.
   */
  const startConnect = useCallback(
    (ref?: LinkDeviceRef | null) => {
      if (!isAdmin) {
        toast.error('Viewer seat', { description: 'Only admins can connect fibre.' });
        return;
      }
      setSelectedTjId(null);
      setSelectedOltId(null);
      setSelectedOnuId(null);
      setSelectedLinkId(null);
      setConnectFrom(null);
      setConnectBends([]);
      setConnectTarget(ref ?? null);
      setMode('connect');
      toast.info(ref ? `Connect ${ref.code}` : 'Connect a cable', {
        description: ref
          ? 'Pick a free port on this device, then click the far device and pick its port.'
          : 'Click a device and pick a port, then click the far device. Click empty map to bend the route.',
      });
    },
    [isAdmin],
  );

  /** Ask which cable construction to build before any port is picked. */
  const requestLink = useCallback(
    (ref: LinkDeviceRef | null) => {
      if (!isAdmin) {
        toast.error('Viewer seat', { description: 'Only admins can connect fibre.' });
        return;
      }
      setLinkTypePicker({ ref });
    },
    [isAdmin],
  );

  const startLinkMode = useCallback(() => {
    requestLink(null);
  }, [requestLink]);

  const chooseLinkType = useCallback(
    (type: FibreCableType) => {
      const ref = linkTypePicker?.ref ?? null;
      setLinkTypePicker(null);
      setConnectFibreType(type);
      startConnect(ref);
    },
    [linkTypePicker, startConnect],
  );

  const cancelConnect = useCallback(() => {
    setMode('idle');
    setConnectFrom(null);
    setConnectTarget(null);
    setConnectBends([]);
  }, []);

  const cancelMode = useCallback(() => {
    setMode('idle');
  }, []);

  const openExport = useCallback(() => {
    if (!data) {
      toast.error('The map is still loading', { description: 'Try exporting again in a moment.' });
      return;
    }
    setExportOpen(true);
  }, [data]);

  const exportMap = useCallback(
    (fileName: string) => {
      if (!data) return;
      const snapshot = createMapTransfer(
        { olts, tjs, links, onus },
        area ? { id: area.id, name: `${area.districtName} · ${area.name}` } : null,
        data.subAreas ?? [],
      );
      downloadMapTransfer(snapshot, mapTransferFilename(area?.name ?? null, fileName));
      toast.success('Map exported', {
        description: `${snapshot.olts.length} OLT · ${snapshot.tjs.length} TJ · ${snapshot.onus.length} ONU · ${snapshot.links.length} links${snapshot.subAreas.length > 0 ? ` · ${snapshot.subAreas.length} sub-area${snapshot.subAreas.length === 1 ? '' : 's'}` : ''}`,
      });
    },
    [data, olts, tjs, links, onus, area],
  );

  const importMap = useCallback(
    async (payload: KmlImportPayload, options: { replace: boolean }) => {
      const { file, layers } = payload;

      // Google Earth files imported into an area keep their layers: each folder
      // becomes its own sub-area and its devices and links are filed there.
      if (layers && layers.length > 0 && areaId) {
        const existing = await api.subAreas(areaId);
        const byName = new Map(existing.map((subArea) => [subArea.name.toLowerCase(), subArea]));
        const idMap = new Map<string, string>();
        const targets: SubArea[] = [];
        const totals = { olts: 0, tjs: 0, onus: 0, links: 0, removed: 0, renamed: 0, skippedLinks: 0 };

        try {
          for (const [index, layer] of layers.entries()) {
            const name = layerSubAreaName(layer.name);
            const subArea =
              byName.get(name.toLowerCase()) ?? (await api.createSubArea(areaId, { name }));
            byName.set(subArea.name.toLowerCase(), subArea);
            targets.push(subArea);

            // Codes are unique network-wide; reload between layers so devices
            // created for earlier layers are counted.
            const scope = await api.network();
            const result = await importMapTransfer(
              { ...layer.file, areaId, subAreaId: subArea.id, links: [] },
              areaId,
              { tjs: scope.tjs, olts: scope.olts, onus: scope.onus },
              {
                replaceExisting: options.replace && index === 0,
                current: options.replace && index === 0 ? { tjs, olts, onus, links } : undefined,
                targetSubAreaId: subArea.id,
                sharedIdMap: idMap,
              },
            );
            totals.olts += result.olts;
            totals.tjs += result.tjs;
            totals.onus += result.onus;
            totals.removed += result.removed;
            totals.renamed += result.renamed;
          }

          // Links come last so a line in one layer can join devices created for
          // another layer. Fibre IDs are only unique inside one area/sub-area,
          // so reload before each layer — links created by earlier layers in the
          // same scope must count as taken.
          for (const [index, layer] of layers.entries()) {
            if (layer.file.links.length === 0) continue;
            const subArea = targets[index];
            const linkScope = await api.network();
            const result = await importMapTransfer(
              {
                ...layer.file,
                areaId,
                subAreaId: subArea.id,
                olts: [],
                tjs: [],
                onus: [],
              },
              areaId,
              { tjs: [], olts: [], links: linkScope.links },
              { targetSubAreaId: subArea.id, sharedIdMap: idMap },
            );
            totals.links += result.links;
            totals.skippedLinks += result.skippedLinks;
          }
        } catch (error) {
          await mutate();
          throw error;
        }

        await mutate();
        toast.success(options.replace ? 'Map replaced' : 'Map imported', {
          description: `${totals.olts} OLT · ${totals.tjs} TJ · ${totals.onus} ONU · ${totals.links} links filed into ${targets.length} sub-area${targets.length === 1 ? '' : 's'}${totals.removed > 0 ? ` · ${totals.removed} old device${totals.removed === 1 ? '' : 's'} removed` : ''}${totals.renamed > 0 ? ` · ${totals.renamed} code${totals.renamed === 1 ? '' : 's'} adjusted` : ''}${totals.skippedLinks > 0 ? ` · ${totals.skippedLinks} link${totals.skippedLinks === 1 ? '' : 's'} skipped` : ''}`,
        });
        return;
      }

      // Codes are unique across the whole network, so load the full inventory and
      // suffix any imported code/name that is already in use.
      const scope = await api.network();
      const result = await importMapTransfer(
        file,
        areaId ?? null,
        { tjs: scope.tjs, olts: scope.olts, onus: scope.onus, links: scope.links },
        {
          replaceExisting: options.replace,
          current: { tjs, olts, onus, links },
        },
      ).catch(async (error: unknown) => {
        // A replace can fail midway; refresh so a retry starts from the real state.
        await mutate();
        throw error;
      });
      await mutate();
      toast.success(options.replace ? 'Map replaced' : 'Map imported', {
        description: `${result.olts} OLT · ${result.tjs} TJ · ${result.onus} ONU · ${result.links} links${result.removed > 0 ? ` · ${result.removed} old device${result.removed === 1 ? '' : 's'} removed` : ''}${result.renamed > 0 ? ` · ${result.renamed} code${result.renamed === 1 ? '' : 's'} adjusted` : ''}${result.skippedLinks > 0 ? ` · ${result.skippedLinks} link${result.skippedLinks === 1 ? '' : 's'} skipped` : ''}`,
      });
    },
    [areaId, tjs, olts, onus, links, mutate],
  );

  /** Devices and links currently filed under one sub-area. */
  const subAreaSnapshot = useCallback(
    (subArea: SubArea) => ({
      tjs: tjs.filter((tj) => tj.subAreaId === subArea.id),
      olts: olts.filter((olt) => olt.subAreaId === subArea.id),
      onus: onus.filter((onu) => onu.subAreaId === subArea.id),
      links: links.filter((link) => link.subAreaId === subArea.id),
    }),
    [tjs, olts, onus, links],
  );

  const countSubArea = useCallback(
    (subArea: SubArea | null) => {
      if (!subArea) return { olts: 0, tjs: 0, onus: 0, links: 0 };
      const scope = subAreaSnapshot(subArea);
      return {
        olts: scope.olts.length,
        tjs: scope.tjs.length,
        onus: scope.onus.length,
        links: scope.links.length,
      };
    },
    [subAreaSnapshot],
  );

  const exportSubArea = useCallback(
    (fileName: string) => {
      if (!subAreaExport) return;
      const snapshot = createSubAreaTransfer(
        { olts, tjs, links, onus },
        area ? { id: area.id, name: `${area.districtName} · ${area.name}` } : null,
        { id: subAreaExport.id, name: subAreaExport.name },
      );
      downloadMapTransfer(
        snapshot,
        mapTransferFilename(
          area ? `${area.name} ${subAreaExport.name}` : subAreaExport.name,
          fileName,
        ),
      );
      toast.success(`${subAreaExport.name} exported`, {
        description: `${snapshot.olts.length} OLT · ${snapshot.tjs.length} TJ · ${snapshot.onus.length} ONU · ${snapshot.links.length} links`,
      });
    },
    [subAreaExport, area, olts, tjs, links, onus],
  );

  const importSubArea = useCallback(
    async (payload: KmlImportPayload, options: { replace: boolean }) => {
      const target = subAreaImport;
      if (!target) return;
      // Codes stay unique network-wide, so conflict checks use the full inventory.
      const scope = await api.network();
      const result = await importMapTransfer(
        payload.file,
        areaId ?? null,
        { tjs: scope.tjs, olts: scope.olts, onus: scope.onus, links: scope.links },
        {
          replaceExisting: options.replace,
          current: subAreaSnapshot(target),
          targetSubAreaId: target.id,
        },
      ).catch(async (error: unknown) => {
        await mutate();
        throw error;
      });
      await mutate();
      toast.success(options.replace ? `${target.name} replaced` : `Imported into ${target.name}`, {
        description: `${result.olts} OLT · ${result.tjs} TJ · ${result.onus} ONU · ${result.links} links${result.removed > 0 ? ` · ${result.removed} old device${result.removed === 1 ? '' : 's'} removed` : ''}${result.renamed > 0 ? ` · ${result.renamed} code${result.renamed === 1 ? '' : 's'} adjusted` : ''}${result.skippedLinks > 0 ? ` · ${result.skippedLinks} link${result.skippedLinks === 1 ? '' : 's'} skipped` : ''}`,
      });
    },
    [subAreaImport, areaId, subAreaSnapshot, mutate],
  );

  const confirmDeleteSubArea = useCallback(async () => {
    const target = subAreaToDelete;
    if (!target) return;
    setDeletingSubArea(true);
    try {
      const result = await api.deleteSubArea(target.id);
      setHiddenSubAreaIds((ids) => ids.filter((id) => id !== target.id));
      setSubAreaToDelete(null);
      const removed = result.removed;
      toast.success(`${target.name} deleted`, {
        description: removed
          ? `${removed.tjs} TJ · ${removed.olts} OLT · ${removed.onus} ONU · ${removed.links} link${removed.links === 1 ? '' : 's'} removed`
          : 'Its devices and links were removed too.',
      });
      await mutate();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete this sub-area');
    } finally {
      setDeletingSubArea(false);
    }
  }, [subAreaToDelete, mutate]);

  const confirmDeleteAllSubAreas = useCallback(async () => {
    if (!areaId) return;
    setDeletingAllSubAreas(true);
    try {
      const result = await api.deleteSubAreas(areaId);
      setHiddenSubAreaIds([]);
      setDeleteAllSubAreasOpen(false);
      const removed = result.removed;
      toast.success(`All ${result.subAreas} sub-area${result.subAreas === 1 ? '' : 's'} deleted`, {
        description: `${removed.tjs} TJ · ${removed.olts} OLT · ${removed.onus} ONU · ${removed.links} link${removed.links === 1 ? '' : 's'} removed`,
      });
      await mutate();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete the sub-areas');
    } finally {
      setDeletingAllSubAreas(false);
    }
  }, [areaId, mutate]);

  const handleLocationSelect = useCallback(
    (item: SearchResultItem) => {
      const isDevice =
        item.type === 'tj' || item.type === 'olt' || item.type === 'onu' || item.type === 'link';

      const unhideSubAreaIfNeeded = (subAreaId?: string | null) => {
        if (subAreaId) {
          setHiddenSubAreaIds((current) => current.filter((id) => id !== subAreaId));
        }
      };

      if (item.type === 'tj' && item.tjId) {
        const tj = tjs.find((t) => t.id === item.tjId);
        const targetLat = tj ? tj.lat : item.lat;
        const targetLng = tj ? tj.lng : item.lng;
        unhideSubAreaIfNeeded(tj?.subAreaId ?? item.subAreaId);
        setSelectedTjId(item.tjId);
        setSelectedLinkId(null);
        setSelectedOltId(null);
        setSelectedOnuId(null);
        setPinnedLocation({
          lat: targetLat,
          lng: targetLng,
          title: tj?.code ?? item.title,
          subtitle: tj?.name ?? item.subtitle,
          pinOnly: true,
        });
        setFocus({
          lng: targetLng,
          lat: targetLat,
          zoom: 18.5,
          nonce: Date.now(),
        });
      } else if (item.type === 'olt' && item.oltId) {
        const olt = olts.find((o) => o.id === item.oltId);
        const targetLat = olt?.lat ?? item.lat;
        const targetLng = olt?.lng ?? item.lng;
        unhideSubAreaIfNeeded(olt?.subAreaId ?? item.subAreaId);
        setSelectedOltId(item.oltId);
        setSelectedTjId(null);
        setSelectedLinkId(null);
        setSelectedOnuId(null);
        setPinnedLocation({
          lat: targetLat,
          lng: targetLng,
          title: olt?.code ?? item.title,
          subtitle: olt?.name ?? item.subtitle,
          pinOnly: true,
        });
        setFocus({
          lng: targetLng,
          lat: targetLat,
          zoom: 18.5,
          nonce: Date.now(),
        });
      } else if (item.type === 'onu' && item.onuId) {
        const onu = onus.find((o) => o.id === item.onuId);
        const targetLat = onu?.lat ?? item.lat;
        const targetLng = onu?.lng ?? item.lng;
        unhideSubAreaIfNeeded(onu?.subAreaId ?? item.subAreaId);
        setSelectedOnuId(item.onuId);
        setSelectedTjId(null);
        setSelectedOltId(null);
        setSelectedLinkId(null);
        setPinnedLocation({
          lat: targetLat,
          lng: targetLng,
          title: onu?.username ?? item.title,
          subtitle: onu?.areaName ?? item.subtitle,
          pinOnly: true,
        });
        setFocus({
          lng: targetLng,
          lat: targetLat,
          zoom: 18.5,
          nonce: Date.now(),
        });
      } else if (item.type === 'link' && item.linkId) {
        const link = links.find((l) => l.id === item.linkId);
        unhideSubAreaIfNeeded(link?.subAreaId ?? item.subAreaId);
        setSelectedLinkId(item.linkId);
        setSelectedTjId(null);
        setSelectedOltId(null);
        setSelectedOnuId(null);
        setPinnedLocation({
          lat: item.lat,
          lng: item.lng,
          title: link?.fibreId ?? item.title,
          subtitle: item.subtitle,
          pinOnly: true,
        });
        setFocus({
          lng: item.lng,
          lat: item.lat,
          zoom: 17.5,
          nonce: Date.now(),
        });
      } else {
        // Other (places, raw coordinates, OpenStreetMap) - shows text and button group box
        setPinnedLocation({
          lat: item.lat,
          lng: item.lng,
          title: item.title,
          subtitle: item.subtitle,
          pinOnly: false,
        });
        setFocus({
          lng: item.lng,
          lat: item.lat,
          zoom: 18,
          nonce: Date.now(),
        });
      }
    },
    [tjs, olts, onus, links],
  );

  const handleClearPinnedLocation = useCallback(() => {
    setPinnedLocation(null);
    setDraftAddress(null);
  }, []);

  const handleAddTjAtPinnedLocation = useCallback(
    (point: { lat: number; lng: number; address: string }) => {
      setDraftPoint({ lat: point.lat, lng: point.lng });
      setDraftAddress(point.address);
      setEditingTj(null);
      setCreateTjType('box');
      setTjFormOpen(true);
      setPinnedLocation(null);
    },
    [],
  );

  const handleAddOltAtPinnedLocation = useCallback(
    (point: { lat: number; lng: number; address: string }) => {
      setOltForm({ olt: null, point: { lat: point.lat, lng: point.lng } });
      setPinnedLocation(null);
    },
    [],
  );

  const handleAddOnuAtPinnedLocation = useCallback(
    (point: { lat: number; lng: number; address: string }) => {
      setSelectedOnuId(null);
      setOnuForm({ onu: null, point: { lat: point.lat, lng: point.lng } });
      setPinnedLocation(null);
    },
    [],
  );

  /**
   * Keep the URL on the area a device was just saved into, so reloading the page
   * reopens that area instead of falling back to the national map.
   */
  const focusDeviceArea = useCallback(
    (deviceAreaId?: string | null) => {
      if (!deviceAreaId || deviceAreaId === areaId) return;
      router.push(`/areas/${deviceAreaId}`);
    },
    [areaId, router],
  );

  /**
   * Opens the fibre-cut joint for a cut cable: the repair TJ starts at the middle
   * of the cable's drawn route, with every strand of that cable waiting to join.
   */
  const handleJoinLink = useCallback((link: FibreLink) => {
    const points = [
      { lat: link.fromLat, lng: link.fromLng },
      ...(link.path ?? []),
      { lat: link.toLat, lng: link.toLng },
    ];
    let midLat = (link.fromLat + link.toLat) / 2;
    let midLng = (link.fromLng + link.toLng) / 2;
    if (points.length >= 2) {
      const segs: number[] = [];
      let total = 0;
      for (let i = 0; i < points.length - 1; i++) {
        const dLat = points[i + 1].lat - points[i].lat;
        const midLatRad = ((points[i].lat + points[i + 1].lat) / 2) * (Math.PI / 180);
        const dLng = (points[i + 1].lng - points[i].lng) * Math.cos(midLatRad);
        const d = Math.sqrt(dLat * dLat + dLng * dLng);
        segs.push(d);
        total += d;
      }
      if (total > 0) {
        let target = total / 2;
        for (let i = 0; i < segs.length; i++) {
          if (target <= segs[i] || i === segs.length - 1) {
            const t = segs[i] === 0 ? 0 : target / segs[i];
            midLat = points[i].lat + (points[i + 1].lat - points[i].lat) * t;
            midLng = points[i].lng + (points[i + 1].lng - points[i].lng) * t;
            break;
          }
          target -= segs[i];
        }
      }
    }

    const cores = (
      link.cores?.length
        ? link.cores
        : Array.from({ length: link.coreCount || 0 }, (_, i) => ({
            label: tiaCoreLabel(i + 1),
            color: tiaCoreColor(i + 1),
          }))
    ).map((c, i) => ({
      label: c.label || tiaCoreLabel(i + 1),
      color: c.color || tiaCoreColor(i + 1),
      count: 1,
      status: 'damaged' as const,
    }));
    setJoinRestoreLink(link);
    setSelectedLinkId(null);
    setDraftPoint({ lat: midLat, lng: midLng });
    setDraftAddress(`Cut repair · ${link.fibreId} (${link.fromCode} → ${link.toCode})`);
    setEditingTj(null);
    setCreateTjType('cut');
    setPrefillTjCores(cores);
    setPrefillTjFibreId(link.fibreId);
    setTjFormOpen(true);
  }, []);

  /**
   * Marks a span cut and damages the cores patched through it, so the connected
   * devices show the break straight away.
   */
  const handleCutLink = useCallback(
    async (link: FibreLink) => {
      try {
        const updated = await api.updateLink(link.id, { status: 'cut' });
        toast.success(`Link ${updated.fibreId} marked as cut`, {
          description: 'Use Join to open the fibre cut modal, join cores, and restore it.',
        });
        // Optimistically reflect the cut on the link and its connected cores.
        setLinks((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
        const damageCoresOnTj = (tj: import('@/lib/types').Tj): import('@/lib/types').Tj => {
          const markDamaged = (core: import('@/lib/types').Core) =>
            (core as { connectedLinkId?: string }).connectedLinkId === updated.id
              ? { ...core, status: 'damaged' as const }
              : core;
          const damageSplitter = (sp: import('@/lib/types').Tj['splitter']) =>
            sp ? { ...sp, outputs: (sp.outputs ?? []).map(markDamaged) } : sp;
          return {
            ...tj,
            cores: (tj.cores ?? []).map(markDamaged),
            outputCores: (tj.outputCores ?? []).map(markDamaged),
            splitter: damageSplitter(tj.splitter),
            splitters: (tj.splitters ?? []).map(damageSplitter),
          };
        };
        setLocalTjs((prev) => prev.map(damageCoresOnTj));
        setLocalOnus((prev) =>
          prev.map((onu) => ({
            ...onu,
            cores: (onu.cores ?? []).map((core) =>
              (core as { connectedLinkId?: string }).connectedLinkId === updated.id
                ? { ...core, status: 'damaged' as const }
                : core,
            ),
          })),
        );
        await mutate();
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : 'Could not mark this link as cut');
      }
    },
    [mutate],
  );

  // The right-click menu only stores the id the map reported; its heading and
  // actions are resolved from current state so a rename or a cut shows up.
  const contextMenuInfo = useMemo(() => {
    if (!contextMenu) return null;
    if (contextMenu.kind === 'link') {
      const link = links.find((item) => item.id === contextMenu.id);
      if (!link) return null;
      return {
        label: link.fibreId,
        muted: `${link.fromCode} → ${link.toCode}`,
        canCut: link.status !== 'cut',
        canJoin: link.status === 'cut',
      };
    }
    if (contextMenu.kind === 'tj') {
      const tj = tjs.find((item) => item.id === contextMenu.id);
      return tj ? { label: tj.code, muted: tj.name, canCut: false, canJoin: false } : null;
    }
    if (contextMenu.kind === 'olt') {
      const olt = olts.find((item) => item.id === contextMenu.id);
      return olt ? { label: olt.code, muted: olt.name, canCut: false, canJoin: false } : null;
    }
    const onu = onus.find((item) => item.id === contextMenu.id);
    return onu
      ? { label: onu.username, muted: onu.fibreId ? `Fibre ${onu.fibreId}` : null, canCut: false, canJoin: false }
      : null;
  }, [contextMenu, links, tjs, olts, onus]);

  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  const handleContextMenuEdit = useCallback(() => {
    if (!contextMenu) return;
    if (contextMenu.kind === 'tj') {
      const tj = tjs.find((item) => item.id === contextMenu.id);
      if (!tj) return;
      setEditingTj(tj);
      setTjFormOpen(true);
      return;
    }
    if (contextMenu.kind === 'olt') {
      const olt = olts.find((item) => item.id === contextMenu.id);
      if (olt) setOltForm({ olt, point: null });
      return;
    }
    if (contextMenu.kind === 'onu') {
      const onu = onus.find((item) => item.id === contextMenu.id);
      if (onu) setOnuForm({ onu, point: null });
      return;
    }
    const link = links.find((item) => item.id === contextMenu.id);
    if (link) setLinkDialog({ from: null, to: null, link });
  }, [contextMenu, tjs, olts, onus, links]);

  const handleContextMenuDelete = useCallback(() => {
    if (!contextMenu) return;
    if (contextMenu.kind === 'tj') {
      const tj = tjs.find((item) => item.id === contextMenu.id);
      if (tj) setTjToDelete(tj);
      return;
    }
    if (contextMenu.kind === 'olt') {
      const olt = olts.find((item) => item.id === contextMenu.id);
      if (olt) setOltToDelete(olt);
      return;
    }
    if (contextMenu.kind === 'onu') {
      const onu = onus.find((item) => item.id === contextMenu.id);
      if (onu) setOnuToDelete(onu);
      return;
    }
    const link = links.find((item) => item.id === contextMenu.id);
    if (!link) return;
    setSelectedLinkId((current) => (current === link.id ? null : current));
    setLinkToDelete(link);
  }, [contextMenu, tjs, olts, onus, links]);

  const handleContextMenuCut = useCallback(() => {
    if (!contextMenu || contextMenu.kind !== 'link') return;
    const link = links.find((item) => item.id === contextMenu.id);
    if (link && link.status !== 'cut') void handleCutLink(link);
  }, [contextMenu, links, handleCutLink]);

  const handleContextMenuJoin = useCallback(() => {
    if (!contextMenu || contextMenu.kind !== 'link') return;
    const link = links.find((item) => item.id === contextMenu.id);
    if (link && link.status === 'cut') handleJoinLink(link);
  }, [contextMenu, links, handleJoinLink]);

  const handleTjSaved = useCallback(
    async (saved: Tj) => {
      const wasNewJoint = !editingTj;
      if (!wasNewJoint) setSelectedTjId(saved.id);
      setEditingTj(null);
      setDraftPoint(null);
      setPrefillTjCores(null);
      setPrefillTjFibreId(null);

      const linkToRestore = joinRestoreLink;
      setJoinRestoreLink(null);
      if (linkToRestore) {
        try {
          const updated = await api.updateLink(linkToRestore.id, { status: 'active' });
          toast.success(`Link ${updated.fibreId} restored`, {
            description: 'Cores joined and the link is back in service.',
          });
          // Restoring a cut is part of adding the repair TJ, so the link panel
          // stays closed; the toast confirms the link is back in service.
          // Optimistically restore cores on connected devices from 'damaged' → 'in_use'.
          setLinks((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
          const restoreCoresOnTj = (tj: import('@/lib/types').Tj): import('@/lib/types').Tj => {
            const markInUse = (core: import('@/lib/types').Core) =>
              (core as { connectedLinkId?: string }).connectedLinkId === updated.id && core.status === 'damaged'
                ? { ...core, status: 'in_use' as const }
                : core;
            const restoreSplitter = (sp: import('@/lib/types').Tj['splitter']) =>
              sp ? { ...sp, outputs: (sp.outputs ?? []).map(markInUse) } : sp;
            return {
              ...tj,
              cores: (tj.cores ?? []).map(markInUse),
              outputCores: (tj.outputCores ?? []).map(markInUse),
              splitter: restoreSplitter(tj.splitter),
              splitters: (tj.splitters ?? []).map(restoreSplitter),
            };
          };
          setLocalTjs((prev) => prev.map(restoreCoresOnTj));
          setLocalOnus((prev) =>
            prev.map((onu) => ({
              ...onu,
              cores: (onu.cores ?? []).map((core) =>
                (core as { connectedLinkId?: string }).connectedLinkId === updated.id && core.status === 'damaged'
                  ? { ...core, status: 'in_use' as const }
                  : core,
              ),
            })),
          );
        } catch (err) {
          toast.error(err instanceof ApiError ? err.message : 'Cores saved, but could not auto-restore the link.');
        }
      }

      await mutate();
      if (wasNewJoint) focusDeviceArea(saved.areaId);
    },
    [mutate, joinRestoreLink, editingTj, focusDeviceArea],
  );

  const handleDeviceMove = useCallback(
    async (move: { kind: 'tj' | 'olt' | 'onu'; id: string; lat: number; lng: number }) => {
      const deviceCode =
        move.kind === 'tj'
          ? tjs.find((item) => item.id === move.id)?.code
          : move.kind === 'olt'
            ? olts.find((item) => item.id === move.id)?.code
            : onus.find((item) => item.id === move.id)?.username;

      const endpointFor = (link: FibreLink, side: 'from' | 'to') => {
        if (side === 'from') {
          if (link.fromTjId) return { kind: 'tj' as const, id: link.fromTjId };
          if (link.fromOltId) return { kind: 'olt' as const, id: link.fromOltId };
          if (link.fromOnuId) return { kind: 'onu' as const, id: link.fromOnuId };
          return null;
        }
        if (link.toTjId) return { kind: 'tj' as const, id: link.toTjId };
        if (link.toOltId) return { kind: 'olt' as const, id: link.toOltId };
        if (link.toOnuId) return { kind: 'onu' as const, id: link.toOnuId };
        return null;
      };

      // Only the device the user dragged changes place; everything else on the
      // map stays where it is and its spans are re-terminated onto the new spot.
      const origin =
        move.kind === 'tj'
          ? tjs.find((item) => item.id === move.id)
          : move.kind === 'olt'
            ? olts.find((item) => item.id === move.id)
            : onus.find((item) => item.id === move.id);
      const dLat = origin?.lat != null ? move.lat - origin.lat : 0;
      const dLng = origin?.lng != null ? move.lng - origin.lng : 0;
      const movedDevices = new Map<
        string,
        { kind: DeviceKind; id: string; lat: number; lng: number }
      >();
      movedDevices.set(`${move.kind}:${move.id}`, {
        kind: move.kind,
        id: move.id,
        lat: move.lat,
        lng: move.lng,
      });

      const movedFor = (link: FibreLink, side: 'from' | 'to') => {
        const endpoint = endpointFor(link, side);
        return endpoint ? movedDevices.get(`${endpoint.kind}:${endpoint.id}`) ?? null : null;
      };

      // Re-anchor a span against the moved endpoint, keeping its drawn bends.
      const withMovedDevices = (link: FibreLink): FibreLink => {
        const from = movedFor(link, 'from');
        const to = movedFor(link, 'to');
        if (!from && !to) return link;
        const fromLat = from?.lat ?? link.fromLat;
        const fromLng = from?.lng ?? link.fromLng;
        const toLat = to?.lat ?? link.toLat;
        const toLng = to?.lng ?? link.toLng;
        // The drawn bends travel with the device so the whole route moves.
        const path = link.path.map((point) => ({
          lat: point.lat + dLat,
          lng: point.lng + dLng,
        }));
        return {
          ...link,
          fromLat,
          fromLng,
          toLat,
          toLng,
          path,
          lengthM: routeLengthMeters(fromLat, fromLng, toLat, toLng, path),
        };
      };

      const previousTjs = tjs;
      const previousOlts = olts;
      const previousOnus = onus;
      const previousLinks = links;

      // Apply the move on screen first; it must never wait on a refetch.
      setLocalTjs((current) =>
        current.map((tj) => {
          const moved = movedDevices.get(`tj:${tj.id}`);
          return moved ? { ...tj, lat: moved.lat, lng: moved.lng } : tj;
        }),
      );
      setLocalOlts((current) =>
        current.map((olt) => {
          const moved = movedDevices.get(`olt:${olt.id}`);
          return moved ? { ...olt, lat: moved.lat, lng: moved.lng } : olt;
        }),
      );
      setLocalOnus((current) =>
        current.map((onu) => {
          const moved = movedDevices.get(`onu:${onu.id}`);
          return moved ? { ...onu, lat: moved.lat, lng: moved.lng } : onu;
        }),
      );
      const nextLinks = links.map(withMovedDevices);
      setLinks(nextLinks);

      try {
        // 1. Save the new coordinates for the dragged device and every device
        //    wired to it, which travelled by the same offset.
        await Promise.all(
          [...movedDevices.values()].map((device) =>
            device.kind === 'tj'
              ? api.updateTj(device.id, { lat: device.lat, lng: device.lng })
              : device.kind === 'olt'
                ? api.updateOlt(device.id, { lat: device.lat, lng: device.lng })
                : api.updateOnu(device.id, { lat: device.lat, lng: device.lng }),
          ),
        );

        // 2. Persist every span whose endpoint moved so the server recomputes and
        //    stores its fibre length from the new coordinates.
        const affected = nextLinks.filter(
          (link) => movedFor(link, 'from') || movedFor(link, 'to'),
        );
        const savedLinks = await Promise.all(
          affected.map((link) => api.updateLink(link.id, { path: link.path })),
        );

        // Keep the server's recalculated spans (length + endpoint values).
        if (savedLinks.length > 0) {
          const savedById = new Map(savedLinks.map((link) => [link.id, link]));
          setLinks((current) => current.map((item) => savedById.get(item.id) ?? item));
        }

        toast.success(`${deviceCode ?? 'Device'} moved`, {
          id: 'device-move',
          description: `Saved the new position and ${affected.length} fibre length${
            affected.length === 1 ? '' : 's'
          }.`,
        });
      } catch (err) {
        // Nothing was saved, so put the map back exactly where it was.
        setLocalTjs(previousTjs);
        setLocalOlts(previousOlts);
        setLocalOnus(previousOnus);
        setLinks(previousLinks);
        toast.error(err instanceof ApiError ? err.message : 'Could not save this device move');
      }
    },
    [tjs, olts, onus, links],
  );

  const handleMoveLinkPath = useCallback(
    async (id: string, path: { lat: number; lng: number }[]) => {
      const previousLinks = links;

      // Apply the new route and its recomputed length immediately.
      setLinks((current) =>
        current.map((link) =>
          link.id === id
            ? {
                ...link,
                path,
                lengthM: routeLengthMeters(
                  link.fromLat,
                  link.fromLng,
                  link.toLat,
                  link.toLng,
                  path,
                ),
              }
            : link,
        ),
      );

      try {
        const updated = await api.updateLink(id, { path });
        setLinks((current) => current.map((item) => (item.id === id ? updated : item)));
        toast.success(`Link ${updated.fibreId} rerouted`, {
          id: 'link-route-move',
          description: `${formatDistance(updated.lengthM)} of fibre.`,
        });
      } catch (err) {
        setLinks(previousLinks);
        toast.error(err instanceof ApiError ? err.message : 'Could not save this route');
      }
    },
    [links],
  );

  const handleLinkSaved = useCallback(
    async (saved: FibreLink) => {
      // A link into a TJ's feed core is that joint's input cable, so carry its
      // fibre ID onto the joint without making the user retype it.
      const sides = [
        { tjId: saved.fromTjId, side: 'from' as const },
        { tjId: saved.toTjId, side: 'to' as const },
      ];
      for (const { tjId, side } of sides) {
        if (!tjId) continue;
        const tj = tjs.find((item) => item.id === tjId);
        if (!tj || tj.fibreId === saved.fibreId) continue;
        const localCores = (saved.cores ?? [])
          .map((core) => (side === 'from' ? core.fromCoreLabel : core.toCoreLabel))
          .filter((label): label is string => Boolean(label));
        const direct = side === 'from' ? saved.fromCoreLabel : saved.toCoreLabel;
        if (direct && !localCores.includes(direct)) localCores.push(direct);
        const feed = tj.splitter?.enabled ? tj.splitter.inputCoreLabel : null;
        // With no core labels on the link there is nothing to compare, so the
        // cable attached to the joint is still taken as its input fibre.
        const shouldAssign = feed
          ? localCores.length === 0 || localCores.includes(feed)
          : !tj.fibreId || localCores.length === 0;
        if (!shouldAssign) continue;
        try {
          await api.updateTj(tj.id, { fibreId: saved.fibreId });
        } catch {
          // The link itself is saved; failing to sync the label must not undo it.
        }
      }

      // The cable linked to an ONU is that subscriber's drop fibre, so the ONU
      // takes the link's fibre ID instead of keeping a stale or blank value.
      const onuIds = [
        saved.fromKind === 'onu' ? saved.fromOnuId : null,
        saved.toKind === 'onu' ? saved.toOnuId : null,
      ];
      for (const onuId of onuIds) {
        if (!onuId) continue;
        const onu = onus.find((item) => item.id === onuId);
        if (!onu || onu.fibreId === saved.fibreId) continue;
        try {
          await api.updateOnu(onuId, { fibreId: saved.fibreId });
        } catch {
          // The link itself is saved; failing to sync the label must not undo it.
        }
      }

      // Apply the saved optical parameters straight away so every panel reading
      // localLinks recomputes the chain before the refetch lands.
      // A brand-new cable is added without opening anything; only editing an
      // existing one brings its panel back.
      const wasNewLink = !links.some((item) => item.id === saved.id);
      setLinks((current) =>
        current.some((item) => item.id === saved.id)
          ? current.map((item) => (item.id === saved.id ? saved : item))
          : [...current, saved],
      );
      if (!wasNewLink) setSelectedLinkId(saved.id);
      await mutate();
    },
    [mutate, tjs, onus, links],
  );

  /**
   * Port picked in the connection popover. The first end arms the cable; the
   * second opens the cable form with both ports filled in, so the fibre ID,
   * tubes and optical parameters are set before anything is saved.
   */
  const handlePickConnectPort = useCallback(
    (port: string) => {
      const target = connectTarget;
      if (!target) return;
      const targetPorts = devicePorts(target.kind, target.id, { tjs, olts, onus });
      if (!targetPorts.some((entry) => entry.label === port)) return;

      if (!connectFrom) {
        setConnectFrom({ ref: target, port });
        setConnectTarget(null);
        toast.success(`From ${target.code} · ${port}`, {
          description: 'Now click the device at the far end and pick its port.',
        });
        return;
      }

      if (connectFrom.ref.kind === target.kind && connectFrom.ref.id === target.id) {
        setConnectFrom({ ref: target, port });
        setConnectTarget(null);
        toast.info(`From port set to ${port}`, { description: 'Now click the far device.' });
        return;
      }

      // Both ends are chosen: hand them to the cable form instead of saving now.
      const fromRef = connectFrom.ref;
      const fromPort = connectFrom.port;
      const bends = connectBends;
      setMode('idle');
      setConnectFrom(null);
      setConnectTarget(null);
      setConnectBends([]);
      setLinkDialogInitialPath(bends);
      setLinkDialogPorts({ from: fromPort, to: port });
      setLinkDialog({ from: fromRef, to: target, link: null });
      toast.info('Name the new cable', {
        description: `${fromRef.code} ${fromPort} → ${target.code} ${port}. Set its fibre ID, tubes and optical parameters, then create it.`,
      });
    },
    [connectTarget, connectFrom, connectBends, tjs, olts, onus],
  );

  const handleLinkFrom = useCallback(
    (tj: Tj) => {
      requestLink(tjToRef(tj));
    },
    [requestLink],
  );

  const handleLinkFromOlt = useCallback(
    (olt: Olt) => {
      requestLink(oltToRef(olt));
    },
    [requestLink],
  );

  const handleLinkFromOnu = useCallback(
    (onu: Onu) => {
      requestLink(onuToRef(onu));
    },
    [requestLink],
  );

  /** Resolve a map marker click back to the device record it stands for. */
  const deviceRef = useCallback(
    ({ kind, id }: { kind: DeviceKind; id: string }): LinkDeviceRef | null => {
      if (kind === 'tj') {
        const tj = tjs.find((item) => item.id === id);
        return tj ? tjToRef(tj) : null;
      }
      if (kind === 'olt') {
        const olt = olts.find((item) => item.id === id);
        return olt ? oltToRef(olt) : null;
      }
      const onu = onus.find((item) => item.id === id);
      return onu ? onuToRef(onu) : null;
    },
    [tjs, olts, onus],
  );

  const handleConnectDevice = useCallback(
    (device: { kind: DeviceKind; id: string }) => {
      const ref = deviceRef(device);
      if (!ref) return;
      setConnectTarget(ref);
    },
    [deviceRef],
  );

  const connectPorts = useMemo(
    () =>
      connectTarget
        ? devicePorts(connectTarget.kind, connectTarget.id, { tjs, olts, onus })
        : [],
    [connectTarget, tjs, olts, onus],
  );

  const handleConnectBend = useCallback((point: { lat: number; lng: number }) => {
    setConnectBends((current) => {
      const last = current[current.length - 1];
      if (last && Math.abs(last.lat - point.lat) < 1e-5 && Math.abs(last.lng - point.lng) < 1e-5) {
        return current;
      }
      return [...current, point];
    });
  }, []);

  const handleConnectMovePoint = useCallback(
    (index: number, point: { lat: number; lng: number }) => {
      // Bend 0 is the from-device anchor when the first port is already chosen.
      const offset = connectFrom ? 1 : 0;
      if (index < offset) return;
      setConnectBends((current) =>
        current.map((item, position) => (position === index - offset ? point : item)),
      );
    },
    [connectFrom],
  );

  /** Device ends of the cable being drawn, so the polygon closes on both. */
  const drawAnchors = useMemo(() => {
    const point = (lat?: number | null, lng?: number | null): LinkPathPoint | null =>
      lat != null && lng != null ? { lat, lng } : null;
    const link = linkDialog?.link ?? null;
    if (link) {
      return { from: point(link.fromLat, link.fromLng), to: point(link.toLat, link.toLng) };
    }
    return {
      from: point(linkDialog?.from?.lat, linkDialog?.from?.lng),
      to: point(linkDialog?.to?.lat, linkDialog?.to?.lng),
    };
  }, [linkDialog]);

  /** Hand the map over to route drawing from the cable form, and take it back. */
  const setRouteDrawing = useCallback((next: boolean) => {
    setDrawingRoute(next);
    setMode(next ? 'draw-link' : 'idle');
  }, []);

  const handleDrawRoutePoint = useCallback((point: { lat: number; lng: number }) => {
    setLinkPath((current) => {
      const last = current[current.length - 1];
      if (last && Math.abs(last.lat - point.lat) < 1e-5 && Math.abs(last.lng - point.lng) < 1e-5) {
        return current;
      }
      return [...current, point];
    });
  }, []);

  const handleDrawRouteMovePoint = useCallback(
    (index: number, point: { lat: number; lng: number }) => {
      // Bend 0 is the from-device anchor that closes the drawn route.
      const offset = drawAnchors.from ? 1 : 0;
      if (index < offset) return;
      setLinkPath((current) =>
        current.map((item, position) => (position === index - offset ? point : item)),
      );
    },
    [drawAnchors],
  );

  async function confirmDeleteTj() {
    if (!tjToDelete) return;
    setDeleting(true);
    try {
      const deleted = tjToDelete;
      await api.deleteTj(deleted.id);
      toast.success(`${deleted.code} deleted`, { description: 'Its links were removed too.' });
      if (selectedTjId === deleted.id) setSelectedTjId(null);
      setTjToDelete(null);
      applyDeviceDeletion(deleted.id, 'tj');
      await mutate();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete this TJ');
    } finally {
      setDeleting(false);
    }
  }

  async function confirmDeleteOnu() {
    if (!onuToDelete) return;
    setDeleting(true);
    try {
      const deleted = onuToDelete;
      await api.deleteOnu(deleted.id);
      toast.success(`${deleted.username} deleted`);
      if (selectedOnuId === deleted.id) setSelectedOnuId(null);
      setOnuToDelete(null);
      applyDeviceDeletion(deleted.id, 'onu');
      await mutate();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete this ONU');
    } finally {
      setDeleting(false);
    }
  }

  async function confirmDeleteLink() {
    if (!linkToDelete) return;
    setDeleting(true);
    try {
      const deleted = linkToDelete;
      await api.deleteLink(deleted.id);
      toast.success(`Link ${deleted.fibreId} deleted`, {
        description: 'Its cores are free again on both devices.',
      });
      if (selectedLinkId === deleted.id) setSelectedLinkId(null);
      setLinkToDelete(null);

      // Optimistically remove link and free cores on connected devices immediately.
      setLinks((prev) => prev.filter((l) => l.id !== deleted.id));
      const freeCoresOnTj = (tj: import('@/lib/types').Tj): import('@/lib/types').Tj => {
        const freeCore = (core: import('@/lib/types').Core) =>
          (core as { connectedLinkId?: string }).connectedLinkId === deleted.id
            ? { ...core, status: 'free' as const, connectedLinkId: undefined }
            : core;
        const freeSplitter = (sp: import('@/lib/types').Tj['splitter']) =>
          sp ? { ...sp, outputs: (sp.outputs ?? []).map(freeCore) } : sp;
        return {
          ...tj,
          cores: (tj.cores ?? []).map(freeCore),
          outputCores: (tj.outputCores ?? []).map(freeCore),
          splitter: freeSplitter(tj.splitter),
          splitters: (tj.splitters ?? []).map(freeSplitter),
          userFibres: (tj.userFibres ?? []).filter(
            (uf) => !String((uf as { id?: string }).id ?? '').startsWith(`uf-link-${deleted.id}-`),
          ),
        };
      };
      setLocalTjs((prev) => prev.map(freeCoresOnTj));
      setLocalOnus((prev) =>
        prev.map((onu) => ({
          ...onu,
          cores: (onu.cores ?? []).map((core) =>
            (core as { connectedLinkId?: string }).connectedLinkId === deleted.id
              ? { ...core, status: 'free' as const, connectedLinkId: undefined }
              : core,
          ),
        })),
      );

      await mutate();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete this link');
    } finally {
      setDeleting(false);
    }
  }

  if (status === 'loading') {
    return (
      <div className="app-canvas grain grid h-[100dvh] place-items-center">
        <div className="flex flex-col items-center gap-4">
          <BrandMark className="size-12" />
          <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            Restoring session
          </p>
        </div>
      </div>
    );
  }

  if (status === 'anonymous') {
    return <div className="app-canvas h-[100dvh]" />;
  }

  const inventory = (close?: () => void) => (
    <Sidebar
      tjs={tjs}
      olts={olts}
      onus={onus}
      links={links}
      loading={isLoading}
      selectedId={selectedTjId}
      selectedLinkId={selectedLinkId}
      selectedOltId={selectedOltId}
      selectedOnuId={selectedOnuId}
      filter={filter}
      search={search}
      onSearchChange={setSearch}
      onFilterChange={setFilter}
      onSelect={(tj) => {
        close?.();
        handleSelectTj(tj.id);
      }}
      onSelectOlt={(olt) => {
        close?.();
        handleSelectOlt(olt.id);
      }}
      onSelectOnu={(onu) => {
        close?.();
        handleSelectOnu(onu.id);
      }}
      onSelectLink={(link) => {
        close?.();
        handleSelectLink(link.id);
      }}
      onClose={close}
      areaId={areaId ?? null}
      areaName={area?.name ?? null}
      subAreas={data?.subAreas ?? []}
      isAdmin={isAdmin}
      onCreateSubArea={areaId ? () => setSubAreaDialogOpen(true) : undefined}
      hiddenSubAreaIds={hiddenSubAreaIds}
      onToggleSubAreaVisibility={toggleSubAreaVisibility}
      onEditSubArea={setSubAreaForm}
      onDeleteSubArea={setSubAreaToDelete}
      onDeleteAllSubAreas={() => setDeleteAllSubAreasOpen(true)}
      onExportSubArea={setSubAreaExport}
      onImportSubArea={setSubAreaImport}
    />
  );

  return (
    <div className="app-canvas grain relative h-[100dvh] w-full overflow-hidden">
      <div className="relative flex h-full w-full flex-col overflow-hidden app-shell">
        <Topbar
          tjCount={tjs.length}
          oltCount={olts.length}
          onuCount={onus.length}
          linkCount={links.length}
          cutCount={cutCount}
          subAreaCount={areaId ? (data?.subAreas?.length ?? 0) : undefined}
          contextLabel={area ? `${area.districtName} · ${area.name}` : undefined}
          sidebarOpen={!sidebarCollapsed}
          onToggleSidebar={() => {
            if (window.matchMedia('(min-width: 1024px)').matches) {
              setSidebarCollapsed((c) => !c);
            } else {
              setMobileSidebarOpen(true);
            }
          }}
          onExportMap={openExport}
          onImportMap={isAdmin ? () => setTransferOpen(true) : undefined}
          back={
            areaId
              ? { href: area ? `/districts/${area.districtId}` : '/', label: area ? area.districtName : 'Districts' }
              : undefined
          }
        />

        <div className="flex min-h-0 flex-1">
          <aside
            className={cn(
              'hidden shrink-0 border-r border-white/40 lg:flex lg:flex-col overflow-hidden transition-all duration-300 ease-in-out dark:border-white/[0.06]',
              sidebarCollapsed ? 'lg:w-0 lg:border-r-0' : 'lg:w-[330px]',
            )}
          >
            {inventory()}
          </aside>

          <main className="relative min-h-0 min-w-0 flex-1">
            <NetworkMap
              tjs={visibleTjs}
              links={visibleLinks}
              olts={visibleOlts}
              onus={visibleOnus}
              onSelectOlt={handleSelectOlt}
              onSelectOnu={handleSelectOnu}
              mode={mode}
              drawPath={
                connecting
                  ? connectFrom && connectFrom.ref.lat != null && connectFrom.ref.lng != null
                    ? [{ lat: connectFrom.ref.lat, lng: connectFrom.ref.lng }, ...connectBends]
                    : connectBends
                  : drawingRoute
                    ? [
                        ...(drawAnchors.from ? [drawAnchors.from] : []),
                        ...linkPath,
                        ...(drawAnchors.to ? [drawAnchors.to] : []),
                      ]
                    : []
              }
              onDrawPoint={
                connecting
                  ? handleConnectBend
                  : drawingRoute
                    ? handleDrawRoutePoint
                    : undefined
              }
              onMoveDrawPoint={
                connecting
                  ? handleConnectMovePoint
                  : drawingRoute
                    ? handleDrawRouteMovePoint
                    : undefined
              }
              onFinishDraw={drawingRoute ? () => setRouteDrawing(false) : undefined}
              connectTarget={connecting ? connectTarget : null}
              connectPorts={connecting ? connectPorts : []}
              onConnectDevice={handleConnectDevice}
              onPickConnectPort={(port) => {
                void handlePickConnectPort(port);
              }}
              onCancelConnectTarget={() => setConnectTarget(null)}
              selectedTjId={selectedTjId}
              selectedLinkId={selectedLinkId}
              selectedOltId={selectedOltId}
              selectedOnuId={selectedOnuId}
              focus={focus}
              viewReady={!areaId || Boolean(area) || Boolean(data) || Boolean(error)}
              initialView={initialCamera.view}
              initialBounds={initialCamera.bounds}
              cameraScope={areaId ?? 'national'}
              onSelectTj={handleSelectTj}
              onSelectLink={handleSelectLink}
              onMapClick={handleMapClick}
              onPointerMove={(point) => {
                pointerRef.current = point;
              }}
              onCtrlSelectDevice={handleCtrlSelectDevice}
              copySelectedIds={copySelectedIds}
              onBackgroundClick={handleBackgroundClick}
              pinnedLocation={pinnedLocation}
              onClearPinnedLocation={handleClearPinnedLocation}
              onAddTjAtPinnedLocation={handleAddTjAtPinnedLocation}
              onAddOltAtPinnedLocation={handleAddOltAtPinnedLocation}
              onAddOnuAtPinnedLocation={handleAddOnuAtPinnedLocation}
              canMoveDevices={isAdmin}
              onMoveDevice={handleDeviceMove}
              onMoveLinkPath={handleMoveLinkPath}
              routeOverlay={routeOverlay}
              onRouteDevice={handleRouteDevice}
              selectedDeviceIds={selectedDeviceIds}
              onToggleSelectDevice={handleToggleSelectDevice}
              onSelectDevicesInBox={handleSelectDevicesInBox}
              onContextMenuDevice={isAdmin ? setContextMenu : undefined}
              onContextMenuLink={
                isAdmin ? (menu) => setContextMenu({ kind: 'link', ...menu }) : undefined
              }
            />

            <MapContextMenu
              target={contextMenu}
              label={contextMenuInfo?.label ?? null}
              muted={contextMenuInfo?.muted ?? null}
              onEdit={handleContextMenuEdit}
              onDelete={handleContextMenuDelete}
              onCut={contextMenuInfo?.canCut ? handleContextMenuCut : null}
              onJoin={contextMenuInfo?.canJoin ? handleContextMenuJoin : null}
              onClose={closeContextMenu}
            />

            <LocationSearch
              tjs={tjs}
              olts={olts}
              onus={onus}
              links={links}
              onSelectLocation={handleLocationSelect}
              onClearPinned={handleClearPinnedLocation}
              activePinned={pinnedLocation ? { title: pinnedLocation.title } : null}
            />

            <RoutePanel
              open={routeOpen}
              onClose={closeRoute}
              tjs={tjs}
              olts={olts}
              onus={onus}
              start={routeStart}
              onStartChange={setRouteStart}
              startSnapped={routeOrigin?.snapped ?? null}
              startStreet={routeStartStreet}
              target={routeTarget}
              onTargetChange={setRouteTarget}
              snapped={routeTargetPoint ? routeDestination?.snapped ?? null : null}
              street={routeTargetStreet}
              picking={routePicking}
              onTogglePicking={toggleRoutePicking}
              route={route}
              streetEnabled={routeStreetEnabled}
              onStreetEnabled={setRouteStreetEnabled}
              onSelectNode={handleRouteNodeSelect}
            />



            <MapOverlay
              mode={mode}
              tjs={visibleTjs}
              links={visibleLinks}
              onCancelMode={cancelMode}
            />

            {(copyTargets.length > 0 || (clipboardPillVisible && (clipboard?.length ?? 0) > 0)) && (
              <div className="pointer-events-none absolute inset-x-0 bottom-5 z-30 flex justify-center px-4">
                <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-white/60 bg-background/95 py-1.5 pl-3 pr-1.5 text-[10.5px] shadow-xl backdrop-blur dark:border-white/10">
                  <CopyPlus className="size-3.5 shrink-0 text-cyan-500" />
                  <span className="font-semibold text-foreground">
                    {copyTargets.length > 0
                      ? `${copyTargets.length} device${copyTargets.length === 1 ? '' : 's'} selected`
                      : `${clipboard?.length ?? 0} device${(clipboard?.length ?? 0) === 1 ? '' : 's'} copied`}
                  </span>
                  <span className="hidden text-muted-foreground sm:inline">
                    {copyTargets.length > 0
                      ? 'Ctrl+C to copy · Ctrl+V to paste'
                      : 'Ctrl+V on the map to paste'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setCopyTargets([]);
                      setClipboard(null);
                    }}
                    aria-label="Clear the copy selection"
                    className="grid size-6 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              </div>
            )}

            {drawingRoute ? (
              <div className="pointer-events-none absolute inset-x-0 top-4 z-30 flex justify-center px-4">
                <div className="pointer-events-auto flex w-full max-w-2xl flex-wrap items-center gap-2 rounded-2xl border border-white/60 bg-background/95 p-2.5 shadow-xl backdrop-blur dark:border-white/10">
                  <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                    <Waypoints className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-primary">
                      Drawing route
                      {linkDialog?.link
                        ? ''
                        : connectFibreType === 'core'
                          ? ' · 12-core cable'
                          : ' · multi-tube cable'}
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      Click the map to add a bend and drag a dot to move it. {linkPath.length} bend
                      {linkPath.length === 1 ? '' : 's'} · double-click or press Done to return to the
                      cable form.
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={linkPath.length === 0}
                      onClick={() => setLinkPath((current) => current.slice(0, -1))}
                    >
                      <Undo2 className="size-3.5" />
                      Undo
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={linkPath.length === 0}
                      onClick={() => setLinkPath([])}
                    >
                      <Trash2 className="size-3.5" />
                      Clear
                    </Button>
                    <Button type="button" size="sm" onClick={() => setRouteDrawing(false)}>
                      <CheckCheck className="size-3.5" />
                      Done
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}

            {connecting ? (
              <div className="pointer-events-none absolute inset-x-0 top-4 z-30 flex justify-center px-4">
                <div className="pointer-events-auto flex w-full max-w-2xl flex-wrap items-center gap-2 rounded-2xl border border-white/60 bg-background/95 p-2.5 shadow-xl backdrop-blur dark:border-white/10">
                  <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                    <Cable className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-primary">
                      Connecting cable · {connectFibreType === 'core' ? '12-core' : 'multi-tube'}
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      {connectFrom
                        ? `From ${connectFrom.ref.code} · ${connectFrom.port} — pick the far port to open the cable form.`
                        : 'Click a device and pick the port to start from.'}{' '}
                      {connectBends.length} bend{connectBends.length === 1 ? '' : 's'} · click the map to
                      draw the cable route
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={connectBends.length === 0}
                      onClick={() => setConnectBends((current) => current.slice(0, -1))}
                    >
                      <Undo2 className="size-3.5" />
                      Undo
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={connectBends.length === 0}
                      onClick={() => setConnectBends([])}
                    >
                      <Trash2 className="size-3.5" />
                      Clear
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={cancelConnect}>
                      <X className="size-3.5" />
                      Cancel
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}

            {(mode === 'select' || selectedDevices.size > 0) && (
              <div className="pointer-events-none absolute inset-x-0 top-4 z-30 flex justify-center px-4">
                <div className="pointer-events-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-background/95 p-2.5 shadow-2xl backdrop-blur dark:border-rose-500/30">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-400">
                      <CheckSquare className="size-5" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-foreground">
                          {selectionBreakdown.total === 0 ? 'Multi-Select Mode' : `${selectionBreakdown.total} Device${selectionBreakdown.total === 1 ? '' : 's'} Selected`}
                        </span>
                        {selectionBreakdown.total > 0 && (
                          <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                            {selectionBreakdown.summary}
                          </span>
                        )}
                      </div>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {selectionBreakdown.total === 0
                          ? 'Click devices or drag a box across the map to select'
                          : 'Click more devices or drag to add to selection'}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 gap-1 text-xs"
                      onClick={handleSelectAllVisible}
                      title="Select all visible devices on current map"
                    >
                      <CheckCheck className="size-3.5" />
                      Select All
                    </Button>
                    {selectionBreakdown.total > 0 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-8 gap-1 text-xs text-muted-foreground"
                        onClick={() => setSelectedDevices(new Map())}
                      >
                        <RotateCcw className="size-3.5" />
                        Clear
                      </Button>
                    )}
                    {isAdmin && selectionBreakdown.total > 0 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        className="h-8 gap-1.5 font-medium text-xs shadow-md shadow-destructive/20"
                        onClick={() => setBulkDeleteOpen(true)}
                      >
                        <Trash2 className="size-3.5" />
                        Delete ({selectionBreakdown.total})
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-8 px-2 text-muted-foreground"
                      onClick={handleClearSelection}
                      title="Exit multi-select mode"
                    >
                      <X className="size-4" />
                    </Button>
                  </div>
                </div>
              </div>
            )}

            <div className="pointer-events-none absolute bottom-[6.15rem] right-[5.7rem] z-20 flex items-center gap-2 sm:bottom-[6.45rem] sm:right-[6.1rem]">
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    if (mode === 'select') {
                      setMode('idle');
                      setSelectedDevices(new Map());
                    } else {
                      setMode('select');
                      if (routeOpen) closeRoute();
                    }
                  }}
                  aria-label="Select multiple devices"
                  aria-pressed={mode === 'select' || selectedDevices.size > 0}
                  title="Select multiple devices (or Shift+Click / Drag on map)"
                  className={cn(
                    'pointer-events-auto relative grid size-11 place-items-center rounded-xl border shadow-[0_12px_28px_-14px_rgba(15,23,42,0.55)] backdrop-blur-xl transition',
                    mode === 'select' || selectedDevices.size > 0
                      ? 'border-rose-400/60 bg-rose-500 text-white shadow-rose-500/25'
                      : 'border-white/60 bg-white/85 text-foreground hover:bg-white dark:border-white/10 dark:bg-slate-900/85 dark:hover:bg-slate-900',
                  )}
                >
                  <CheckSquare className="size-5" />
                  {selectedDevices.size > 0 && (
                    <span className="absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full bg-rose-600 text-[10px] font-bold text-white ring-2 ring-background">
                      {selectedDevices.size > 99 ? '99+' : selectedDevices.size}
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={toggleRoute}
                aria-label="Shortest route planner"
                aria-pressed={routeOpen}
                title="Shortest route"
                className={cn(
                  'pointer-events-auto grid size-11 place-items-center rounded-xl border shadow-[0_12px_28px_-14px_rgba(15,23,42,0.55)] backdrop-blur-xl transition',
                  routeOpen
                    ? 'border-amber-400/60 bg-amber-500 text-slate-950'
                    : 'border-white/60 bg-white/85 text-foreground hover:bg-white dark:border-white/10 dark:bg-slate-900/85 dark:hover:bg-slate-900',
                )}
              >
                <Route className="size-5" />
              </button>
            </div>

            {connecting ? null : (
              <MapFab
                isAdmin={isAdmin}
                mode={mode}
                onAddSplitterTj={startAddSplitterTjMode}
                onAddCutTj={startAddCutTjMode}
                onAddOlt={startAddOltMode}
                onAddLink={startLinkMode}
                onAddOnu={startAddOnuMode}
              />
            )}

            {error ? (
              <div className="absolute left-1/2 top-4 z-20 flex w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 items-center gap-2.5 rounded-2xl border border-destructive/25 bg-destructive/10 px-3 py-2.5 backdrop-blur">
                <WifiOff className="size-4 shrink-0 text-destructive" />
                <p className="min-w-0 flex-1 text-[11px] font-medium text-destructive">
                  {error instanceof Error ? error.message : 'Could not load the network.'}
                </p>
                <Button size="sm" variant="ghost" onClick={() => mutate()} className="h-7 px-2 text-destructive">
                  <RefreshCw className="size-3" />
                  Retry
                </Button>
              </div>
            ) : null}


          </main>
        </div>
      </div>

      {mobileSidebarOpen ? (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Network inventory">
          <button
            type="button"
            aria-label="Close inventory"
            className="absolute inset-0 cursor-default bg-slate-950/45 backdrop-blur-[2px]"
            onClick={() => setMobileSidebarOpen(false)}
          />
          <div className="absolute inset-y-0 left-0 flex w-[86vw] max-w-[330px] flex-col overflow-hidden border-r border-white/60 bg-background shadow-2xl dark:border-white/10">
            {inventory(() => setMobileSidebarOpen(false))}
          </div>
        </div>
      ) : null}

      <LinkDetailPanel
        link={selectedLink}
        isAdmin={isAdmin}
        onClose={() => setSelectedLinkId(null)}
        onEdit={(link) => {
          setSelectedLinkId(null);
          setLinkDialog({ from: null, to: null, link });
        }}
        onCut={(link) => {
          void handleCutLink(link);
        }}
        onJoin={handleJoinLink}
        onDelete={(link) => {
          setSelectedLinkId(null);
          setLinkToDelete(link);
        }}
      />

      <OltDetailPanel
        olt={selectedOlt}
        links={links}
        isAdmin={isAdmin}
        onClose={() => setSelectedOltId(null)}
        onEdit={(olt) => setOltForm({ olt, point: null })}
        onLinkFrom={handleLinkFromOlt}
        onSelectLink={(link) => handleSelectLink(link.id)}
        onDelete={(olt) => setOltToDelete(olt)}
      />

      <OltDialog
        open={Boolean(oltForm)}
        onOpenChange={(open) => {
          if (!open) setOltForm(null);
        }}
        olt={oltForm?.olt ?? null}
        olts={olts}
        draftPoint={oltForm?.point ?? null}
        defaultAreaId={areaId ?? null}
        links={links}
        onLinksChanged={async () => {
          await mutate();
        }}
        onSaved={async (saved) => {
          const wasNewCabinet = !oltForm?.olt;
          setOltForm(null);
          if (!wasNewCabinet) setSelectedOltId(saved.id);
          await mutate();
          if (wasNewCabinet) focusDeviceArea(saved.areaId);
        }}
      />

      {areaId && area ? (
        <SubAreaDialog
          open={subAreaDialogOpen || Boolean(subAreaForm)}
          onOpenChange={(open) => {
            if (open) return;
            setSubAreaDialogOpen(false);
            setSubAreaForm(null);
          }}
          areaId={areaId}
          areaName={area.name}
          subArea={subAreaForm}
          onSaved={async () => {
            await mutate();
          }}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(subAreaToDelete)}
        onOpenChange={(open) => {
          if (!open) setSubAreaToDelete(null);
        }}
        title={`Delete ${subAreaToDelete?.name ?? 'sub-area'}?`}
        description="The sub-area is removed together with every TJ, OLT, ONU and link filed under it. Links reaching outside devices are removed too. This cannot be undone."
        confirmLabel="Delete sub-area"
        loading={deletingSubArea}
        onConfirm={confirmDeleteSubArea}
      />

      <ConfirmDialog
        open={deleteAllSubAreasOpen}
        onOpenChange={setDeleteAllSubAreasOpen}
        title="Delete all sub-areas?"
        description={`Every sub-area in ${area?.name ?? 'this area'} is removed together with every TJ, OLT, ONU and link filed under them. Links reaching outside devices are removed too. This cannot be undone.`}
        confirmLabel="Delete all sub-areas"
        loading={deletingAllSubAreas}
        onConfirm={confirmDeleteAllSubAreas}
      />

      <MapExportDialog
        open={Boolean(subAreaExport)}
        onOpenChange={(open) => {
          if (!open) setSubAreaExport(null);
        }}
        title={subAreaExport ? `Export ${subAreaExport.name}` : 'Export sub-area'}
        scopeLabel={subAreaExport ? `sub-area ${subAreaExport.name}` : null}
        defaultFileName={mapTransferFilename(
          area && subAreaExport ? `${area.name} ${subAreaExport.name}` : (subAreaExport?.name ?? null),
        )}
        counts={countSubArea(subAreaExport)}
        onExport={exportSubArea}
      />

      <MapTransferDialog
        open={Boolean(subAreaImport)}
        onOpenChange={(open) => {
          if (!open) setSubAreaImport(null);
        }}
        targetLabel={
          subAreaImport
            ? `${area ? `${area.districtName} · ${area.name} — ` : ''}${subAreaImport.name}`
            : null
        }
        targetAreaId={areaId ?? null}
        targetSubArea={
          subAreaImport ? { id: subAreaImport.id, name: subAreaImport.name } : null
        }
        scopeArea={area ? { id: area.id, name: area.name } : null}
        currentCounts={countSubArea(subAreaImport)}
        onImport={importSubArea}
      />

      <MapExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        defaultFileName={mapTransferFilename(area?.name ?? null)}
        counts={{ olts: olts.length, tjs: tjs.length, onus: onus.length, links: links.length }}
        subAreaCount={data?.subAreas?.length ?? 0}
        onExport={exportMap}
      />

      <MapTransferDialog
        open={transferOpen}
        onOpenChange={setTransferOpen}
        targetLabel={area ? `${area.districtName} · ${area.name}` : null}
        targetAreaId={areaId ?? null}
        scopeArea={area ? { id: area.id, name: area.name } : null}
        currentCounts={{
          olts: olts.length,
          tjs: tjs.length,
          onus: onus.length,
          links: links.length,
        }}
        onImport={importMap}
      />

      <OnuDetailPanel
        onu={selectedOnu}
        tjs={tjs}
        olts={olts}
        links={links}
        isAdmin={isAdmin}
        onClose={() => setSelectedOnuId(null)}
        onEdit={(onu) => setOnuForm({ onu, point: null })}
        onLinkFrom={handleLinkFromOnu}
        onSelectLink={(link) => handleSelectLink(link.id)}
        onDelete={(onu) => setOnuToDelete(onu)}
      />

      <TjDetailPanel
        tj={selectedTj}
        tjs={tjs}
        olts={olts}
        links={links}
        isAdmin={isAdmin}
        onClose={() => setSelectedTjId(null)}
        onEdit={(tj) => {
          setEditingTj(tj);
          setTjFormOpen(true);
        }}
        onDelete={(tj) => setTjToDelete(tj)}
        onLinkFrom={handleLinkFrom}
        onSelectLink={(link) => handleSelectLink(link.id)}
      />

      <TjFormDialog
        open={tjFormOpen}
        onOpenChange={(open) => {
          setTjFormOpen(open);
          if (!open) {
            setEditingTj(null);
            setDraftPoint(null);
            setDraftAddress(null);
            setCreateTjType(null);
            setPrefillTjCores(null);
            setPrefillTjFibreId(null);
            setJoinRestoreLink(null);
          }
        }}
        initial={editingTj}
        draftPoint={draftPoint}
        draftAddress={draftAddress}
        defaultAreaId={areaId ?? null}
        createTjType={createTjType}
        prefillCores={prefillTjCores}
        prefillFibreId={prefillTjFibreId}
        tjs={tjs}
        olts={olts}
        links={links}
        onLinksChanged={async () => {
          await mutate();
        }}
        onSaved={handleTjSaved}
      />

      <LinkTypeDialog
        open={Boolean(linkTypePicker)}
        onOpenChange={(open) => {
          if (!open) setLinkTypePicker(null);
        }}
        deviceCode={linkTypePicker?.ref?.code ?? null}
        onSelect={chooseLinkType}
      />

      <LinkDialog
        open={Boolean(linkDialog)}
        onOpenChange={(open) => {
          if (!open) {
            setDrawingRoute(false);
            if (mode === 'draw-link') setMode('idle');
            setLinkDialog(null);
            setLinkDialogPorts(null);
            setLinkDialogInitialPath(null);
            setLinkPath([]);
          }
        }}
        tjs={tjs}
        olts={olts}
        onus={onus}
        links={links}
        from={linkDialog?.from ?? null}
        to={linkDialog?.to ?? null}
        fromPort={linkDialogPorts?.from ?? null}
        toPort={linkDialogPorts?.to ?? null}
        initialPath={linkDialogInitialPath}
        fibreType={connectFibreType}
        drawingRoute={drawingRoute}
        onRequestDraw={() => setRouteDrawing(!drawingRoute)}
        link={linkDialog?.link ?? null}
        path={linkPath}
        onPathChange={setLinkPath}
        onSaved={handleLinkSaved}
        onRequestDelete={(link) => {
          setLinkDialog(null);
          setLinkToDelete(link);
        }}
      />

      <ConfirmDialog
        open={Boolean(oltToDelete)}
        onOpenChange={(open) => {
          if (!open) setOltToDelete(null);
        }}
        title={`Delete ${oltToDelete?.name ?? 'OLT'}?`}
        description="The OLT is removed and its TJs keep their location but lose the OLT link."
        confirmLabel="Delete OLT"
        loading={deleting}
        onConfirm={async () => {
          if (!oltToDelete) return;
          setDeleting(true);
          try {
            const deleted = oltToDelete;
            await api.deleteOlt(deleted.id);
            toast.success(`${deleted.name} deleted`);
            setSelectedOltId(null);
            setOltToDelete(null);
            applyDeviceDeletion(deleted.id, 'olt');
            await mutate();
          } catch (err) {
            toast.error(err instanceof ApiError ? err.message : 'Could not delete this OLT');
          } finally {
            setDeleting(false);
          }
        }}
      />

      <OnuDialog
        open={Boolean(onuForm)}
        onOpenChange={(open) => {
          if (!open) setOnuForm(null);
        }}
        onu={onuForm?.onu ?? null}
        draftPoint={onuForm?.point ?? null}
        defaultAreaId={areaId ?? null}
        linkedFibreId={onuFormLinkedFibreId}
        links={links}
        onLinksChanged={async () => {
          await mutate();
        }}
        onSaved={async (saved) => {
          const wasNewOnu = !onuForm?.onu;
          setOnuForm(null);
          if (!wasNewOnu) setSelectedOnuId(saved.id);
          await mutate();
          if (wasNewOnu) focusDeviceArea(saved.areaId);
        }}
      />

      <ConfirmDialog
        open={Boolean(onuToDelete)}
        onOpenChange={(open) => {
          if (!open) setOnuToDelete(null);
        }}
        title={`Delete ${onuToDelete?.username ?? 'ONU'}?`}
        description="The ONU is removed from the map and its service area."
        confirmLabel="Delete ONU"
        loading={deleting}
        onConfirm={confirmDeleteOnu}
      />

      <ConfirmDialog
        open={Boolean(tjToDelete)}
        onOpenChange={(open) => {
          if (!open) setTjToDelete(null);
        }}
        title={`Delete ${tjToDelete?.code ?? 'TJ'}?`}
        description="This removes the TJ and every link attached to it. This cannot be undone."
        confirmLabel="Delete TJ"
        loading={deleting}
        onConfirm={confirmDeleteTj}
      />

      <ConfirmDialog
        open={Boolean(linkToDelete)}
        onOpenChange={(open) => {
          if (!open) setLinkToDelete(null);
        }}
        title={`Delete link ${linkToDelete?.fibreId ?? ''}?`}
        description="The fibre is removed and every core it connected becomes free again on both devices."
        confirmLabel="Delete link"
        loading={deleting}
        onConfirm={confirmDeleteLink}
      />

      <ConfirmDialog
        open={bulkDeleteOpen}
        onOpenChange={setBulkDeleteOpen}
        title={`Delete ${selectionBreakdown.total} devices?`}
        description={`This will permanently remove ${selectionBreakdown.summary}. All links connected to these devices will also be removed, and connected cores on other devices will be freed automatically.`}
        confirmLabel={`Delete ${selectionBreakdown.total} Devices`}
        loading={bulkDeleting}
        onConfirm={confirmBulkDelete}
      />
    </div>
  );
}

function MapSkeleton() {
  return (
    <div className="map-frame grid place-items-center bg-gradient-to-br from-slate-100 to-slate-200 dark:from-[#070b14] dark:to-[#0b1220]">
      <div className="absolute inset-0 bg-grid opacity-40" />
      <div className="relative flex flex-col items-center gap-3 text-muted-foreground">
        <BrandMark className="size-11 anim-float" />
        <p className="text-[10px] font-semibold uppercase tracking-[0.2em]">Loading map engine</p>
      </div>
    </div>
  );
}
