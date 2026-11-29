export type Role = 'user' | 'admin';

export interface User {
  id: string;
  name: string;
  email: string;
  mobile: string;
  role: Role;
  blocked: boolean;
  createdAt: string;
}

export type TjType = 'box' | 'cut' | 'pon_power';

export type CoreStatus = 'in_use' | 'free' | 'spliced' | 'damaged';

export interface Core {
  label: string;
  color: string;
  count: number;
  status?: CoreStatus;
  powerDbm?: number | null;
  /** Set when a fibre link is patched to this core, so the link can free it later. */
  connectedLinkId?: string | null;
  connectedUserFibreId?: string | null;
  connectedUserCoreLabel?: string | null;
}

export interface UserFibreCore {
  coreIndex: number;
  label: string;
  color: string;
  status: CoreStatus;
  connectedToOutputCore?: boolean;
}

export interface UserFibre {
  id: string;
  outputCoreLabel: string;
  label: string;
  color: string;
  coreCount: number;
  connectedCoreIndex?: number | null;
  cores: UserFibreCore[];
}

export interface Splitter {
  enabled: boolean;
  ratio?: string | null;
  inputCoreLabel?: string | null;
  inputPowerDbm?: number | null;
  lossDb?: number | null;
  outputPowerDbm?: number | null;
  powerStatus?: string | null;
  outputs: Core[];
}

export type CutSeverity = 'minor' | 'major' | 'outage';

export type CutRepairStatus = 'cut_unresolved' | 'splicing_in_progress' | 'restored';

export interface CutData {
  faultDistanceMeters?: number | null;
  cutTime?: string | null;
  damagedCores?: number | null;
  restoredCores?: number | null;
  repairStatus?: CutRepairStatus | null;
  restorationNotes?: string | null;
}

export interface PonData {
  oltName?: string | null;
  ponPort?: string | null;
  wavelength?: string | null;
  inputPowerDbm?: number | null;
  calculatedOutputDbm?: number | null;
  powerStatus?: string | null;
  budgetMarginDb?: number | null;
}

export interface Bounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

export interface District {
  id: string;
  code: string;
  name: string;
  description: string | null;
  lat: number | null;
  lng: number | null;
  zoom: number | null;
  bounds: Bounds | null;
  areaCount: number;
  subAreaCount: number;
  tjCount: number;
  oltCount: number;
  onuCount: number;
  cutCount: number;
  cutLinkCount: number;
  linkCount: number;
  createdAt: string;
  updatedAt: string;
  areas?: Area[];
}

export interface Area {
  id: string;
  districtId: string;
  districtCode: string;
  districtName: string;
  code: string | null;
  name: string;
  description: string | null;
  lat: number | null;
  lng: number | null;
  zoom: number | null;
  bounds: Bounds | null;
  subAreaCount: number;
  tjCount: number;
  oltCount: number;
  onuCount: number;
  cutCount: number;
  cutLinkCount: number;
  linkCount: number;
  createdAt: string;
  updatedAt: string;
  district?: District | null;
}

export interface DistrictInput {
  name: string;
  code?: string;
  description?: string;
}

export type AreaInput = DistrictInput;

/** A placement zone inside a service area; devices and links can be filed under one. */
export interface SubArea {
  id: string;
  areaId: string;
  areaName: string;
  districtId: string;
  districtName: string;
  code: string | null;
  name: string;
  description: string | null;
  tjCount: number;
  oltCount: number;
  onuCount: number;
  linkCount: number;
  createdAt: string;
  updatedAt: string;
}

export type SubAreaInput = DistrictInput;

/** What the server deleted together with a sub-area. */
export interface SubAreaDeleteResult {
  ok: boolean;
  id: string;
  removed?: { tjs: number; olts: number; onus: number; links: number };
}

/** Aggregate result of deleting every sub-area under an area. */
export interface SubAreasDeleteResult {
  ok: boolean;
  areaId: string;
  subAreas: number;
  removed: { tjs: number; olts: number; onus: number; links: number };
}

export type EthernetSpeed = '1G' | '10G' | '40G' | '100G';

export type PortStatus = 'free' | 'in_use';

export interface PonPort {
  label: string;
  /** Optional friendly name, e.g. "Gulshan feeder"; the label stays the hardware port id. */
  name?: string | null;
  outputDbm: number | null;
  /** Optional service VLAN assigned to this port (1–4094). */
  vlanId?: number | null;
  /** Server-derived: in use while a joint is served through this port. */
  status?: PortStatus;
  joints?: number;
  /** Server-derived: ONUs provisioned downstream of this port. */
  onus?: number;
  /** ONUs this port can serve, from the OLT technology (GPON 128, EPON 64). */
  capacity?: number;
  /** Server-derived: the port has no free ONU slot left. */
  full?: boolean;
}

export interface EthernetPort {
  label: string;
  speed: EthernetSpeed;
  /** Optional service VLAN assigned to this port (1–4094). */
  vlanId?: number | null;
  /** Server-derived: in use while it carries the OLT uplink. */
  status?: PortStatus;
}

export interface Olt {
  id: string;
  code: string;
  name: string;
  oltType?: string;
  brand?: string | null;
  ponPort: string | null;
  uplinkPort: string | null;
  ponPorts: PonPort[];
  ethernetPorts: EthernetPort[];
  /** Feed cable patched into the cabinet; null until set manually or from a link. */
  fibreId: string | null;
  notes: string | null;
  areaId: string | null;
  areaName: string | null;
  subAreaId?: string | null;
  subAreaName?: string | null;
  districtId: string | null;
  districtName: string | null;
  lat: number | null;
  lng: number | null;
  tjCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface OltInput {
  name: string;
  code?: string;
  oltType?: string;
  brand?: string | null;
  ponPort?: string;
  uplinkPort?: string;
  ponPorts?: PonPort[];
  ethernetPorts?: EthernetPort[];
  fibreId?: string | null;
  areaId?: string | null;
  subAreaId?: string | null;
  lat?: number;
  lng?: number;
  notes?: string;
}

/** The OLT summary embedded on a joint. */
export interface TjOlt {
  id: string;
  code: string | null;
  name: string | null;
  ponPort: string | null;
  uplinkPort: string | null;
}

export interface Tj {
  id: string;
  code: string;
  name: string | null;
  tjType: TjType;
  lat: number;
  lng: number;
  address: string | null;
  notes: string | null;
  fibreId: string | null;
  inputPowerDbm?: number | null;
  cores: Core[];
  outputCores?: Core[];
  splitter: Splitter;
  /** Every splitter fitted in this joint; `splitter` is the first of them. */
  splitters?: Splitter[];
  userFibres?: UserFibre[];
  isCut: boolean;
  cutReason: string | null;
  cutSeverity: CutSeverity | null;
  cutData?: CutData | null;
  ponData?: PonData | null;
  areaId: string | null;
  areaName: string | null;
  subAreaId?: string | null;
  subAreaName?: string | null;
  districtId: string | null;
  districtName: string | null;
  oltId: string | null;
  olt: TjOlt | null;
  createdAt: string;
  updatedAt: string;
}

export type LinkStatus = 'active' | 'cut';

export type DeviceKind = 'tj' | 'olt' | 'onu';

/** A device endpoint in the Add Link dialog (terminal joint or OLT cabinet). */
export interface LinkDeviceRef {
  kind: DeviceKind;
  id: string;
  code: string;
  name: string | null;
  lat?: number;
  lng?: number;
}

/** A bend in a hand-drawn cable route (intermediate waypoint, not an endpoint). */
export interface LinkPathPoint {
  lat: number;
  lng: number;
}

export type PonType = 'epon' | 'gpon';

export type OnuClass = 'A' | 'B' | 'B+' | 'C' | 'C+' | 'C++' | 'PX10' | 'PX20' | 'PX30';

export interface LinkCore {
  index: number;
  label: string;
  color: string;
  status: 'connected' | 'free';
  fromCoreLabel: string | null;
  toCoreLabel: string | null;
  /** Extra loss this strand carries, in dB (0 for a healthy core). */
  lossDb?: number;
}

export interface FibreLink {
  id: string;
  fromKind: DeviceKind;
  toKind: DeviceKind;
  fromTjId: string | null;
  fromOltId: string | null;
  fromOnuId: string | null;
  toTjId: string | null;
  toOltId: string | null;
  toOnuId: string | null;
  fromCode: string;
  toCode: string;
  fromName: string | null;
  toName: string | null;
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
  fibreId: string;
  cableType: string | null;
  coreCount: number;
  /** Cores carried by each tube of a multi-tube cable, in cable order. */
  tubeSizes?: number[];
  fromCoreLabel?: string | null;
  toCoreLabel?: string | null;
  cores: LinkCore[];
  /** Duct waypoints drawn on the map; empty means a straight span. */
  path: LinkPathPoint[];
  /** Area the span is filed under; with the sub-area it scopes the fibre ID. */
  areaId?: string | null;
  subAreaId?: string | null;
  subAreaName?: string | null;
  status: LinkStatus;
  lengthM: number | null;
  /** Fibre attenuation at the working wavelength, in dB per kilometre. */
  attenuationDbPerKm: number;
  /** Fusion splices inside this span (each costs a fixed splice loss). */
  spliceCount: number;
  /** Total connector / patch-panel loss at both ends of the span. */
  connectionLossDb: number;
  /** Optional map colour; null uses the default link styling. */
  color: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OnuCore {
  /** Internal key of the single PON input port; never shown as a port name. */
  label: string;
  status: CoreStatus;
  /** Set when a fibre link uses this port, so the link can free it later. */
  connectedLinkId?: string | null;
}

export interface Onu {
  id: string;
  username: string;
  macAddress?: string | null;
  vlanId?: number | null;
  fibreId: string | null;
  ponType: PonType;
  onuClass: OnuClass;
  cores: OnuCore[];
  notes?: string | null;
  lat: number | null;
  lng: number | null;
  areaId?: string | null;
  areaName?: string | null;
  subAreaId?: string | null;
  subAreaName?: string | null;
  districtId?: string | null;
  districtName?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface OnuInput {
  username: string;
  macAddress?: string;
  vlanId?: number | null;
  fibreId?: string | null;
  ponType?: PonType;
  onuClass?: OnuClass;
  areaId?: string | null;
  subAreaId?: string | null;
  lat?: number;
  lng?: number;
  notes?: string;
}

export interface Network {
  tjs: Tj[];
  links: FibreLink[];
  olts: Olt[];
  onus?: Onu[];
  /** Present on area networks: the sub-areas devices can be filed under. */
  subAreas?: SubArea[];
}

export interface AuthResponse {
  accessToken: string;
  expiresIn: number;
  user: User;
}

export interface TjInput {
  code: string;
  name?: string;
  tjType?: TjType;
  lat: number;
  lng: number;
  address?: string;
  notes?: string;
  fibreId?: string;
  inputPowerDbm?: number | null;
  cores: Core[];
  outputCores?: Core[];
  splitter: Splitter;
  /** Every splitter fitted in this joint; `splitter` is the first of them. */
  splitters?: Splitter[];
  userFibres?: UserFibre[];
  isCut: boolean;
  cutReason?: string;
  cutSeverity?: CutSeverity | null;
  cutData?: CutData | null;
  ponData?: PonData | null;
  areaId?: string | null;
  subAreaId?: string | null;
  oltId?: string | null;
}

export interface LinkInput {
  fromTjId?: string;
  fromOltId?: string;
  fromOnuId?: string;
  toTjId?: string;
  toOltId?: string;
  toOnuId?: string;
  fibreId: string;
  cableType?: string;
  fromCoreLabel?: string | null;
  toCoreLabel?: string | null;
  coreCount: number;
  /** Cores carried by each tube of a multi-tube cable, in cable order. */
  tubeSizes?: number[];
  status: LinkStatus;
  subAreaId?: string | null;
  notes?: string;
  attenuationDbPerKm?: number;
  spliceCount?: number;
  connectionLossDb?: number;
  color?: string | null;
  cores?: Omit<LinkCore, 'status'>[];
  path?: LinkPathPoint[];
}

export type LinkUpdate = Partial<
  Omit<
    LinkInput,
    'fromTjId' | 'fromOltId' | 'fromOnuId' | 'toTjId' | 'toOltId' | 'toOnuId'
  >
>;
