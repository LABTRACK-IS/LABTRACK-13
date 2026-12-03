import apiClient from '@/lib/api-client';
import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Wrench, Calendar, CheckCircle2, Plus,
  Download, RefreshCw, X, Search, Check, Trash2,
  ChevronLeft, ChevronRight, Edit3, Eye, Sparkles, Monitor,
  User, Printer, QrCode, ShieldAlert, Grid, Bell,
  ShieldCheck, PowerOff, XCircle
} from 'lucide-react';

export type AvailabilityState = 'Available' | 'In Use' | 'Maintenance' | 'Offline';
export type ReservationStatus =
  | 'Pending'
  | 'Approved'
  | 'In Progress'
  | 'Rejected'
  | 'Under Maintenance';

export interface Workstation {
  id: string;
  dbId?: string;
  lab: string;
  status: 'OPERATIONAL' | 'UNDER_MAINTENANCE' | 'OUT_OF_ORDER';
  availabilityStatus?: AvailabilityState;
  cpu: string;
  ram: string;
  storage: string;
  ping: string;
  activeUser: string;
  adminNote?: string;
  ip: string;
  temp: string;
  cpuLoad?: number;
  tempC?: number;
  power: string;
  score: string;
  scheduleDay?: string;
  scheduleTime?: string;
}

export interface DeskScheduleSlot {
  id: string;
  pcId: string;
  lab?: string;
  user: string;
  purpose?: string;
  day: string;
  dateString?: string;
  time?: string;
  status: 'Approved' | 'Pending' | 'Rejected' | 'In Progress';
}

export interface SharedReservationItem {
  id: string;
  dbId?: string;
  title: string;
  labRoom: string;
  reservedBy: string;
  instructorEmail?: string;
  date: string;
  startTime: string;
  endTime: string;
  purpose: string;
  status: ReservationStatus;
  pcsReserved: number;
  adminNote?: string;
  createdAtMs?: number;
}

export interface MaintenanceTask {
  id: string;
  dbId?: string;
  title: string;
  lab: string;
  pcRange: string;
  category: 'PREVENTIVE' | 'SOFTWARE' | 'HARDWARE' | 'CLEANING' | 'INSPECTION';
  scheduledDate: string;
  cost: number;
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
  color: string;
  notes?: string;
}

interface MaintenanceViewProps {
  campusName?: string;
  selectedCampus?: string;
  campusInfo?: any;
  workstations?: Workstation[];
  setWorkstations?: React.Dispatch<React.SetStateAction<Workstation[]>>;
  selectedAssetCard?: Workstation | null;
  setSelectedAssetCard?: (pc: Workstation) => void;
  deskSchedules?: DeskScheduleSlot[];
  searchQuery?: string;
  setSearchQuery?: (q: string) => void;
  setIsAddAssetOpen?: (open: boolean) => void;
  setIsQrModalOpen?: (open: boolean) => void;
  onDrilldown?: (info: string) => void;
  onTriggerNotification?: (msg: string) => void;
  triggerNotification?: (msg: string) => void;
}

// Shared Sync Keys (1:1 Aligned with Instructor ReservationsView, LabAvailabilityView & StudentPortal)
const SHARED_RESERVATIONS_KEY = 'labtrack_reservations_shared_v4';
const SHARED_WORKSTATIONS_KEY = 'labtrack_workstations_v4';
const SHARED_MAINT_TASKS_KEY = 'labtrack_admin_maint_tasks_v4';
const CROSS_NOTIF_KEY = 'labtrack_cross_notifications_v1';
const REALTIME_CHANNEL_NAME = 'labtrack_realtime_bus';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const getTodayIsoDate = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
};

const getDayNameFromIso = (isoDate: string): string => {
  const parts = (isoDate || '').split('-').map(Number);
  if (parts.length !== 3 || !parts[0]) return 'Mon';
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return DAY_NAMES[d.getDay()] || 'Mon';
};

const getCategoryBadgeColor = (cat: string): string => {
  const c = (cat || '').toUpperCase();
  if (c === 'HARDWARE') return 'bg-amber-500';
  if (c === 'CLEANING') return 'bg-emerald-500';
  if (c === 'INSPECTION') return 'bg-purple-500';
  if (c === 'SOFTWARE') return 'bg-cyan-500';
  return 'bg-blue-600';
};

const formatPeso = (val: number): string =>
  '₱' + (Number(val) || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

const parsePcNumber = (val: string): number | null => {
  const m = String(val || '').match(/\d+/);
  return m ? parseInt(m[0], 10) : null;
};

// Smart PC-Range Matcher ("PC-001", "PC-001 to PC-008", "PC-001, PC-005", "ALL")
const doesPcMatchMaintenanceTask = (
  pcNumber: string,
  nodeLab: string,
  taskPcRange: string,
  taskLab: string
): boolean => {
  const cleanTaskLab = String(taskLab || '').split('(')[0].trim().toLowerCase();
  const cleanNodeLab = String(nodeLab || '').split('(')[0].trim().toLowerCase();
  if (
    cleanTaskLab &&
    cleanTaskLab !== 'all' &&
    cleanTaskLab !== 'all labs' &&
    !cleanNodeLab.includes(cleanTaskLab) &&
    !cleanTaskLab.includes(cleanNodeLab)
  ) {
    return false;
  }

  const rangeRaw = String(taskPcRange || '').trim().toUpperCase();
  if (!rangeRaw) return false;
  if (rangeRaw === 'ALL' || rangeRaw.includes('ALL PC') || rangeRaw.includes('ALL WORKSTATION')) {
    return true;
  }

  const targetNum = parsePcNumber(pcNumber);
  const cleanPc = pcNumber.trim().toUpperCase();

  const rangeMatch = rangeRaw.match(/(\d+)\s*(?:TO|-|–|~)\s*(?:PC-?)?(\d+)/i);
  if (rangeMatch && targetNum !== null) {
    const start = Math.min(parseInt(rangeMatch[1], 10), parseInt(rangeMatch[2], 10));
    const end = Math.max(parseInt(rangeMatch[1], 10), parseInt(rangeMatch[2], 10));
    if (targetNum >= start && targetNum <= end) return true;
  }

  const tokens = rangeRaw.split(/[,;&]+/).map((s) => s.trim()).filter(Boolean);
  for (const tok of tokens) {
    if (tok === cleanPc) return true;
    const tokNum = parsePcNumber(tok);
    if (tokNum !== null && targetNum !== null && tokNum === targetNum) return true;
  }
  return false;
};

const broadcastRealtimeEvent = (type: string, payload?: any) => {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(REALTIME_CHANNEL_NAME);
      ch.postMessage({ type, payload, ts: Date.now() });
      ch.close();
    }
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent('labtrack:realtime-sync', { detail: { type, payload } }));
  } catch {}
};

const pushCrossRoleNotification = (entry: {
  targetRole: 'ADMIN' | 'INSTRUCTOR' | 'STUDENT';
  targetTab?: string;
  title: string;
  message: string;
  lab: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL' | 'SUCCESS';
  reservationId?: string;
}) => {
  try {
    const raw = JSON.parse(localStorage.getItem(CROSS_NOTIF_KEY) || '[]');
    const list = Array.isArray(raw) ? raw : [];
    const nextItem = {
      id: `CNTF-${Date.now()}-${Math.floor(Math.random() * 999)}`,
      ...entry,
      isRead: false,
      createdAtMs: Date.now(),
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };
    localStorage.setItem(CROSS_NOTIF_KEY, JSON.stringify([nextItem, ...list].slice(0, 80)));
    broadcastRealtimeEvent('NOTIFICATION_PUSH', nextItem);
    window.dispatchEvent(new CustomEvent('labtrack:notifications-updated'));
  } catch {}
};

const resolveAvailabilityState = (pc: Partial<Workstation>): AvailabilityState => {
  if (pc.availabilityStatus) return pc.availabilityStatus;
  if (pc.status === 'UNDER_MAINTENANCE') return 'Maintenance';
  if (pc.status === 'OUT_OF_ORDER') return 'Offline';
  const userStr = (pc.activeUser || '').toLowerCase();
  if (
    userStr &&
    !userStr.includes('available') &&
    !userStr.includes('ready') &&
    !userStr.includes('none') &&
    !userStr.includes('idle')
  ) {
    return 'In Use';
  }
  return 'Available';
};

const mapAvailabilityToAdminStatus = (avail: AvailabilityState): Workstation['status'] => {
  if (avail === 'Maintenance') return 'UNDER_MAINTENANCE';
  if (avail === 'Offline') return 'OUT_OF_ORDER';
  return 'OPERATIONAL';
};

const normalizeSharedNodeToAdminWorkstation = (raw: any, idx: number): Workstation => {
  const code = String(raw.pcNumber || raw.id || `PC-${String(idx + 1).padStart(3, '0')}`).toUpperCase();
  const lab = raw.labRoom || raw.lab || 'ComLab 1 (Networking & ICT)';
  const rawSt = String(raw.availabilityStatus || raw.status || 'Available');

  let avail: AvailabilityState = 'Available';
  if (rawSt === 'In Use' || rawSt === 'IN_USE') avail = 'In Use';
  else if (rawSt === 'Maintenance' || rawSt === 'UNDER_MAINTENANCE') avail = 'Maintenance';
  else if (rawSt === 'Offline' || rawSt === 'OUT_OF_ORDER') avail = 'Offline';

  const specsParts = String(raw.specs || '').split('/').map((s: string) => s.trim());
  const tempNum = Number(raw.tempC) || parseInt(String(raw.temp || '38'), 10) || 38;
  const cpuNum =
    typeof raw.cpuLoad === 'number'
      ? raw.cpuLoad
      : avail === 'In Use'
      ? 52
      : avail === 'Maintenance'
      ? 14
      : avail === 'Offline'
      ? 0
      : 8;

  const activeUser =
    avail === 'Available'
      ? 'Available / Ready'
      : avail === 'Maintenance'
      ? raw.assignedUser || 'Locked (Maintenance)'
      : avail === 'Offline'
      ? 'Offline / Powered Down'
      : raw.assignedUser || raw.activeUser || 'Active Student Session';

  return {
    id: code,
    dbId: raw.dbId,
    lab,
    status: mapAvailabilityToAdminStatus(avail),
    availabilityStatus: avail,
    cpu: raw.cpu || specsParts[0] || 'Core i7-13700',
    ram: raw.ram || specsParts[1] || '32GB DDR5',
    storage: raw.storage || specsParts[2] || 'RTX 4060 / 1TB NVMe',
    ping: avail === 'Offline' ? 'TIMEOUT' : '1ms',
    activeUser,
    adminNote: raw.adminSyncSource || raw.adminNote || `Admin Synced: ${avail}`,
    ip: raw.ipAddress || raw.ip || `10.101.0.${101 + idx}`,
    temp: `${tempNum}°C`,
    cpuLoad: cpuNum,
    tempC: tempNum,
    power: avail === 'Offline' ? '0W' : avail === 'In Use' ? '165W' : '95W',
    score: avail === 'Offline' ? '0%' : avail === 'Maintenance' ? '76%' : '98%',
    scheduleDay: raw.scheduleDay,
    scheduleTime: raw.scheduleTime
  };
};

const convertAdminWorkstationToSharedNode = (pc: Workstation) => {
  const avail = resolveAvailabilityState(pc);
  const tempNum = pc.tempC || parseInt(String(pc.temp || '38'), 10) || 38;
  const cpuNum =
    typeof pc.cpuLoad === 'number'
      ? pc.cpuLoad
      : avail === 'In Use'
      ? 54
      : avail === 'Maintenance'
      ? 14
      : avail === 'Offline'
      ? 0
      : 8;

  return {
    id: `ws-${pc.id.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
    dbId: pc.dbId,
    pcNumber: pc.id.toUpperCase(),
    labRoom: pc.lab,
    ipAddress: pc.ip,
    specs: `${pc.cpu} / ${pc.ram} / ${pc.storage}`,
    cpu: pc.cpu,
    ram: pc.ram,
    storage: pc.storage,
    status: avail,
    availabilityStatus: avail,
    assignedUser:
      avail === 'Available'
        ? undefined
        : pc.activeUser === 'Available / Ready'
        ? 'Active Session'
        : pc.activeUser,
    adminSyncSource:
      pc.adminNote ||
      (avail === 'Available' ? 'Admin Fleet: Authorized & Available' : `Admin Override: ${avail}`),
    cpuLoad: cpuNum,
    tempC: tempNum,
    scheduleDay: pc.scheduleDay,
    scheduleTime: pc.scheduleTime
  };
};

// ============================================================================
// REALISTIC 3D ISOMETRIC DESKTOP WORKSTATION RIG
// ============================================================================
const IsometricDesktopRig: React.FC<{
  status: Workstation['status'];
  availabilityStatus?: AvailabilityState;
  code: string;
  size?: 'sm' | 'lg';
}> = ({ status, availabilityStatus, code, size = 'sm' }) => {
  const avail =
    availabilityStatus ||
    (status === 'UNDER_MAINTENANCE'
      ? 'Maintenance'
      : status === 'OUT_OF_ORDER'
      ? 'Offline'
      : 'Available');

  const isMaint = avail === 'Maintenance';
  const isOut = avail === 'Offline';
  const isInUse = avail === 'In Use';

  const neonHex = isOut ? '#ef4444' : isMaint ? '#f59e0b' : isInUse ? '#38bdf8' : '#10b981';
  const secondaryHex = isOut ? '#dc2626' : isMaint ? '#d97706' : isInUse ? '#2563eb' : '#059669';
  const screenGradId = `iso-rig-${code.replace(/[^a-zA-Z0-9]/g, '')}-${avail}-${size}`;

  return (
    <div className={size === 'lg' ? 'w-28 h-24 shrink-0' : 'w-18 h-14 shrink-0'}>
      <svg viewBox="0 0 140 115" className="w-full h-full drop-shadow-[0_10px_12px_rgba(15,23,42,0.45)]">
        <defs>
          <linearGradient id={screenGradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={neonHex} stopOpacity="0.95" />
            <stop offset="50%" stopColor={secondaryHex} stopOpacity="0.88" />
            <stop offset="100%" stopColor="#020617" stopOpacity="0.96" />
          </linearGradient>
        </defs>

        <polygon points="70,106 10,82 70,58 130,82" fill="#1e293b" stroke={neonHex} strokeWidth="1.3" />
        <polygon points="10,82 70,106 70,113 10,89" fill="#0f172a" />
        <polygon points="130,82 70,106 70,113 130,89" fill="#020617" />

        <g>
          <polygon points="98,20 116,12 130,18 112,26" fill="#334155" stroke="#64748b" strokeWidth="0.8" />
          <polygon points="98,20 112,26 112,74 98,68" fill="#020617" stroke={neonHex} strokeWidth="1.2" />
          <polygon points="112,26 130,18 130,66 112,74" fill="#0f172a" stroke="#475569" strokeWidth="1" />
          <ellipse cx="105" cy="39" rx="4.2" ry="6.5" fill="none" stroke={neonHex} strokeWidth="1.5" strokeDasharray="3 2" />
          <ellipse cx="105" cy="56" rx="4.2" ry="6.5" fill="none" stroke={neonHex} strokeWidth="1.5" strokeDasharray="3 2" />
          <line x1="121" y1="26" x2="121" y2="64" stroke={neonHex} strokeWidth="2" strokeLinecap="round" />
          <circle cx="121" cy="23" r="1.8" fill="#ffffff" />
        </g>

        <g>
          <polygon points="52,78 68,72 78,76 62,82" fill="#475569" />
          <polygon points="60,58 66,56 66,76 60,78" fill="#334155" />
          <polygon points="22,22 84,8 88,11 26,25" fill="#475569" />
          <polygon points="84,8 88,11 88,53 84,50" fill="#1e293b" />
          <polygon points="22,22 84,8 84,52 22,66" fill="#0f172a" stroke="#94a3b8" strokeWidth="1.5" />
          <polygon points="25,25 81,12 81,49 25,62" fill={`url(#${screenGradId})`} />
          <line x1="30" y1="30" x2="54" y2="24" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" />
          <line x1="30" y1="36" x2="68" y2="27" stroke="#e2e8f0" strokeWidth="1.6" strokeOpacity="0.8" strokeLinecap="round" />
          <text x="53" y="51" textAnchor="middle" fill="#ffffff" fontSize="9" fontWeight="900" fontFamily="monospace" transform="skewY(-12)">
            {code}
          </text>
        </g>

        <polygon points="32,82 74,68 82,73 40,87" fill="#0f172a" stroke={neonHex} strokeWidth="1" />
        <line x1="37" y1="82" x2="73" y2="70" stroke="#cbd5e1" strokeWidth="1.5" strokeDasharray="3 2" />
        <ellipse cx="90" cy="74" rx="4.5" ry="3" fill="#0f172a" stroke={neonHex} strokeWidth="1" />
      </svg>
    </div>
  );
};

// Default ComLab 1–3 Baseline Seed (Aligned 1:1 with Instructor LabAvailabilityView)
const INITIAL_SHARED_FLEET_SEED: Workstation[] = [
  { id: 'PC-001', lab: 'ComLab 1 (Networking & ICT)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Core i7-13700', ram: '32GB DDR5', storage: 'RTX 4060 / 1TB NVMe', ping: '1ms', activeUser: 'Available / Ready', ip: '10.101.0.101', temp: '38°C', cpuLoad: 8, tempC: 38, power: '95W', score: '98%' },
  { id: 'PC-002', lab: 'ComLab 1 (Networking & ICT)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Core i7-13700', ram: '32GB DDR5', storage: 'RTX 4060 / 1TB NVMe', ping: '1ms', activeUser: 'Available / Ready', ip: '10.101.0.102', temp: '39°C', cpuLoad: 9, tempC: 39, power: '95W', score: '98%' },
  { id: 'PC-003', lab: 'ComLab 1 (Networking & ICT)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Core i7-13700', ram: '32GB DDR5', storage: 'RTX 4060 / 1TB NVMe', ping: '1ms', activeUser: 'Available / Ready', ip: '10.101.0.103', temp: '37°C', cpuLoad: 6, tempC: 37, power: '90W', score: '99%' },
  { id: 'PC-004', lab: 'ComLab 1 (Networking & ICT)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Core i7-13700', ram: '32GB DDR5', storage: 'RTX 4060 / 1TB NVMe', ping: '1ms', activeUser: 'Available / Ready', ip: '10.101.0.104', temp: '38°C', cpuLoad: 7, tempC: 38, power: '95W', score: '98%' },
  { id: 'PC-005', lab: 'ComLab 1 (Networking & ICT)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Core i7-13700', ram: '32GB DDR5', storage: 'RTX 4060 / 1TB NVMe', ping: '1ms', activeUser: 'Available / Ready', ip: '10.101.0.105', temp: '39°C', cpuLoad: 9, tempC: 39, power: '95W', score: '97%' },
  { id: 'PC-008', lab: 'ComLab 1 (Networking & ICT)', status: 'OPERATIONAL', availabilityStatus: 'In Use', cpu: 'Core i7-13700', ram: '32GB DDR5', storage: 'RTX 4060 / 1TB NVMe', ping: '1ms', activeUser: '2024-IS-0142 (Maria Clara Santos)', ip: '10.101.0.108', temp: '58°C', cpuLoad: 54, tempC: 58, power: '165W', score: '96%' },

  { id: 'PC-011', lab: 'ComLab 2 (Multimedia & Graphics)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Ryzen 7 7700X', ram: '32GB DDR5', storage: 'RTX 4070 Super', ping: '1ms', activeUser: 'Available / Ready', ip: '10.102.0.111', temp: '39°C', cpuLoad: 10, tempC: 39, power: '105W', score: '98%' },
  { id: 'PC-012', lab: 'ComLab 2 (Multimedia & Graphics)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Ryzen 7 7700X', ram: '32GB DDR5', storage: 'RTX 4070 Super', ping: '1ms', activeUser: 'Available / Ready', ip: '10.102.0.112', temp: '40°C', cpuLoad: 11, tempC: 40, power: '105W', score: '97%' },
  { id: 'PC-014', lab: 'ComLab 2 (Multimedia & Graphics)', status: 'UNDER_MAINTENANCE', availabilityStatus: 'Maintenance', cpu: 'Ryzen 7 7700X', ram: '32GB DDR5', storage: 'RTX 4070 Super', ping: '12ms', activeUser: 'Admin Service Desk (Maint)', ip: '10.102.0.114', temp: '43°C', cpuLoad: 14, tempC: 43, power: '65W', score: '76%' },
  { id: 'PC-015', lab: 'ComLab 2 (Multimedia & Graphics)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Ryzen 7 7700X', ram: '32GB DDR5', storage: 'RTX 4070 Super', ping: '1ms', activeUser: 'Available / Ready', ip: '10.102.0.115', temp: '38°C', cpuLoad: 7, tempC: 38, power: '98W', score: '99%' },
  { id: 'PC-018', lab: 'ComLab 2 (Multimedia & Graphics)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Ryzen 7 7700X', ram: '32GB DDR5', storage: 'RTX 4070 Super', ping: '1ms', activeUser: 'Available / Ready', ip: '10.102.0.118', temp: '38°C', cpuLoad: 8, tempC: 38, power: '98W', score: '98%' },
  { id: 'PC-019', lab: 'ComLab 2 (Multimedia & Graphics)', status: 'UNDER_MAINTENANCE', availabilityStatus: 'Maintenance', cpu: 'Ryzen 7 7700X', ram: '32GB DDR5', storage: 'RTX 4070 Super', ping: '15ms', activeUser: 'NIC Port Inspection', ip: '10.102.0.119', temp: '41°C', cpuLoad: 10, tempC: 41, power: '60W', score: '78%' },

  { id: 'PC-021', lab: 'ComLab 3 (AI & Software Eng)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Core i9-14900K', ram: '64GB DDR5', storage: 'RTX 4080 / 2TB NVMe', ping: '1ms', activeUser: 'Available / Ready', ip: '10.103.0.121', temp: '37°C', cpuLoad: 7, tempC: 37, power: '120W', score: '99%' },
  { id: 'PC-022', lab: 'ComLab 3 (AI & Software Eng)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Core i9-14900K', ram: '64GB DDR5', storage: 'RTX 4080 / 2TB NVMe', ping: '1ms', activeUser: 'Available / Ready', ip: '10.103.0.122', temp: '36°C', cpuLoad: 5, tempC: 36, power: '115W', score: '99%' },
  { id: 'PC-023', lab: 'ComLab 3 (AI & Software Eng)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Core i9-14900K', ram: '64GB DDR5', storage: 'RTX 4080 / 2TB NVMe', ping: '1ms', activeUser: 'Available / Ready', ip: '10.103.0.123', temp: '37°C', cpuLoad: 8, tempC: 37, power: '118W', score: '98%' },
  { id: 'PC-024', lab: 'ComLab 3 (AI & Software Eng)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Core i9-14900K', ram: '64GB DDR5', storage: 'RTX 4080 / 2TB NVMe', ping: '1ms', activeUser: 'Available / Ready', ip: '10.103.0.124', temp: '38°C', cpuLoad: 9, tempC: 38, power: '120W', score: '98%' },
  { id: 'PC-025', lab: 'ComLab 3 (AI & Software Eng)', status: 'OPERATIONAL', availabilityStatus: 'Available', cpu: 'Core i9-14900K', ram: '64GB DDR5', storage: 'RTX 4080 / 2TB NVMe', ping: '1ms', activeUser: 'Available / Ready', ip: '10.103.0.125', temp: '37°C', cpuLoad: 6, tempC: 37, power: '115W', score: '99%' },
  { id: 'PC-026', lab: 'ComLab 3 (AI & Software Eng)', status: 'OUT_OF_ORDER', availabilityStatus: 'Offline', cpu: 'Core i9-14900K', ram: '64GB DDR5', storage: 'RTX 4080 / 2TB NVMe', ping: 'TIMEOUT', activeUser: 'Offline / Power Supply Check', ip: '10.103.0.126', temp: '29°C', cpuLoad: 0, tempC: 29, power: '0W', score: '0%' }
];

export const MaintenanceView: React.FC<MaintenanceViewProps> = ({
  campusName,
  selectedCampus,
  workstations: propWorkstations = [],
  setWorkstations: propSetWorkstations,
  selectedAssetCard: propSelectedAssetCard = null,
  setSelectedAssetCard: propSetSelectedAssetCard,
  onDrilldown,
  onTriggerNotification,
  triggerNotification
}) => {
  const activeCampus = selectedCampus || campusName || 'JRMSU Dapitan Main Campus';
  const [liveToast, setLiveToast] = useState<string | null>(null);
  const [incomingAlertBanner, setIncomingAlertBanner] = useState<string | null>(null);

  const notify = useCallback(
    (msg: string) => {
      setLiveToast(msg);
      setTimeout(() => setLiveToast(null), 3800);
      if (onTriggerNotification) onTriggerNotification(msg);
      else if (triggerNotification) triggerNotification(msg);
    },
    [onTriggerNotification, triggerNotification]
  );

  // Unified Calendar State (Current Month & Today)
  const [activeMonthDate, setActiveMonthDate] = useState<Date>(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayIsoDate());

  // Filters & Tabs
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [wsLabTab, setWsLabTab] = useState<string>('ALL');
  const [wsAvailFilter, setWsAvailFilter] = useState<'ALL' | AvailabilityState>('ALL');
  const [resFilterStatus, setResFilterStatus] = useState<'ALL' | ReservationStatus>('ALL');
  const [activeBottomTab, setActiveBottomTab] = useState<
    'REQUESTS' | 'MATRIX_3D' | 'WORKSTATIONS' | 'MAINTENANCE'
  >('REQUESTS');

  // Authoritative Workstations State (100% Synced with Instructor LabAvailabilityView)
  const [localWorkstations, setLocalWorkstations] = useState<Workstation[]>(() => {
    try {
      const savedShared = localStorage.getItem(SHARED_WORKSTATIONS_KEY);
      if (savedShared) {
        const parsed = JSON.parse(savedShared);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((item: any, idx: number) => normalizeSharedNodeToAdminWorkstation(item, idx));
        }
      }
    } catch {}
    if (propWorkstations && propWorkstations.length > 0) {
      return propWorkstations.map((item, idx) => normalizeSharedNodeToAdminWorkstation(item, idx));
    }
    return INITIAL_SHARED_FLEET_SEED;
  });

  const [selectedPcCard, setSelectedPcCard] = useState<Workstation | null>(
    propSelectedAssetCard || localWorkstations[0] || INITIAL_SHARED_FLEET_SEED[0]
  );

  const persistFleetToSharedStorage = useCallback((fleet: Workstation[], emit = true) => {
    try {
      const sharedNodes = fleet.map(convertAdminWorkstationToSharedNode);
      localStorage.setItem(SHARED_WORKSTATIONS_KEY, JSON.stringify(sharedNodes));
      const overrides: Record<string, AvailabilityState> = {};
      sharedNodes.forEach((node) => {
        overrides[node.pcNumber.toUpperCase()] = node.status;
      });
      localStorage.setItem('labtrack_admin_pc_overrides', JSON.stringify(overrides));
    } catch {}
    if (emit) broadcastRealtimeEvent('WORKSTATIONS_UPDATED', { count: fleet.length });
  }, []);

  const updateWorkstationsList = useCallback(
    (updater: Workstation[] | ((prev: Workstation[]) => Workstation[])) => {
      setLocalWorkstations((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        persistFleetToSharedStorage(next, true);
        if (propSetWorkstations) queueMicrotask(() => propSetWorkstations(next));
        return next;
      });
    },
    [persistFleetToSharedStorage, propSetWorkstations]
  );

  // Shared Instructor Reservations State
  const [instructorReservations, setInstructorReservations] = useState<SharedReservationItem[]>(() => {
    try {
      const saved =
        localStorage.getItem(SHARED_RESERVATIONS_KEY) ||
        localStorage.getItem('labtrack_reservations_v3');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });

  const saveInstructorReservationsShared = useCallback(
    (next: SharedReservationItem[], emit = true) => {
      try {
        localStorage.setItem(SHARED_RESERVATIONS_KEY, JSON.stringify(next));
        localStorage.setItem('labtrack_reservations_v3', JSON.stringify(next));
      } catch {}
      if (emit) broadcastRealtimeEvent('RESERVATIONS_UPDATED', { count: next.length });
    },
    []
  );

  // Shared Preventive Maintenance Tasks
  const [tasks, setTasks] = useState<MaintenanceTask[]>(() => {
    try {
      const saved = localStorage.getItem(SHARED_MAINT_TASKS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });

  const saveTasksShared = useCallback((next: MaintenanceTask[], emit = true) => {
    try {
      localStorage.setItem(SHARED_MAINT_TASKS_KEY, JSON.stringify(next));
    } catch {}
    if (emit) broadcastRealtimeEvent('MAINTENANCE_UPDATED', { count: next.length });
  }, []);

  const [isLoadingData, setIsLoadingData] = useState(false);

  // Modals
  const [inspectingRequest, setInspectingRequest] = useState<SharedReservationItem | null>(null);
  const [decisionNote, setDecisionNote] = useState<string>('');
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<MaintenanceTask | null>(null);
  const [inspectingTask, setInspectingTask] = useState<MaintenanceTask | null>(null);
  const [inspectingAsset, setInspectingAsset] = useState<Workstation | null>(null);
  const [deletingTaskId, setDeletingTaskId] = useState<string | null>(null);

  const [isRegisterAssetModalOpen, setIsRegisterAssetModalOpen] = useState(false);
  const [isQrModalOpenLocal, setIsQrModalOpenLocal] = useState(false);
  const [editingAsset, setEditingAsset] = useState<Workstation | null>(null);
  const [deletingAssetId, setDeletingAssetId] = useState<string | null>(null);

  // Form States: New Maintenance Task
  const [newTask, setNewTask] = useState<{
    title: string;
    lab: string;
    category: MaintenanceTask['category'];
    scheduledDate: string;
    cost: number;
    notes: string;
  }>({
    title: '',
    lab: 'ComLab 1 (Networking & ICT)',
    category: 'PREVENTIVE',
    scheduledDate: getTodayIsoDate(),
    cost: 1500,
    notes: ''
  });
  const [newTaskPcRange, setNewTaskPcRange] = useState<string>('PC-001');

  // Form States: Register New Workstation
  const [newAssetCode, setNewAssetCode] = useState('');
  const [newAssetLab, setNewAssetLab] = useState('ComLab 1 (Networking & ICT)');
  const [newAssetAvailability, setNewAssetAvailability] = useState<AvailabilityState>('Available');
  const [newAssetCpu, setNewAssetCpu] = useState('Core i7-13700');
  const [newAssetRam, setNewAssetRam] = useState('32GB DDR5');
  const [newAssetStorage, setNewAssetStorage] = useState('RTX 4060 / 1TB NVMe');
  const [newAssetIp, setNewAssetIp] = useState('10.101.0.127');

  // Form States: Edit Workstation
  const [editNodeId, setEditNodeId] = useState('');
  const [editLab, setEditLab] = useState('');
  const [editAvailability, setEditAvailability] = useState<AvailabilityState>('Available');
  const [editCpu, setEditCpu] = useState('');
  const [editRam, setEditRam] = useState('');
  const [editStorage, setEditStorage] = useState('');
  const [editIp, setEditIp] = useState('');
  const [editActiveUser, setEditActiveUser] = useState('');

  // Dynamic Labs derived from Admin Registered Workstations
  const dynamicLabNames = useMemo(() => {
    const map = new Map<string, string>();
    localWorkstations.forEach((w) => {
      const full = w.lab.trim();
      const short = full.split('(')[0].trim();
      if (!map.has(short.toLowerCase())) map.set(short.toLowerCase(), full);
    });
    if (map.size === 0) {
      map.set('comlab 1', 'ComLab 1 (Networking & ICT)');
      map.set('comlab 2', 'ComLab 2 (Multimedia & Graphics)');
      map.set('comlab 3', 'ComLab 3 (AI & Software Eng)');
    }
    return Array.from(map.values());
  }, [localWorkstations]);

  const syncSharedFromBus = useCallback(() => {
    try {
      const rawRes = localStorage.getItem(SHARED_RESERVATIONS_KEY);
      if (rawRes) {
        const parsed: SharedReservationItem[] = JSON.parse(rawRes);
        if (Array.isArray(parsed)) setInstructorReservations(parsed);
      }
    } catch {}

    try {
      const rawWs = localStorage.getItem(SHARED_WORKSTATIONS_KEY);
      if (rawWs) {
        const parsedWs = JSON.parse(rawWs);
        if (Array.isArray(parsedWs) && parsedWs.length > 0) {
          setLocalWorkstations(
            parsedWs.map((item: any, idx: number) => normalizeSharedNodeToAdminWorkstation(item, idx))
          );
        }
      }
    } catch {}
  }, []);

  const fetchAllData = useCallback(
    async (showSpin = false) => {
      try {
        if (showSpin) setIsLoadingData(true);
        syncSharedFromBus();

        const [mntRes, resvRes] = await Promise.allSettled([
          apiClient.get('/api/v1/maintenance/records'),
          apiClient.get('/api/v1/reservations?pageNumber=1&pageSize=100')
        ]);

        if (mntRes.status === 'fulfilled') {
          const data =
            mntRes.value.data?.data?.items ||
            mntRes.value.data?.data ||
            mntRes.value.data ||
            [];
          if (Array.isArray(data) && data.length > 0) {
            const mappedTasks: MaintenanceTask[] = data.map((raw: any, idx: number) => {
              const rawLab = String(raw.lab || raw.workstationCodes || 'ComLab 1 (Networking & ICT)');
              const parts = rawLab.includes('|')
                ? rawLab.split('|').map((s: string) => s.trim())
                : [rawLab, 'PC-001'];
              const cat = String(raw.category || 'PREVENTIVE').toUpperCase() as MaintenanceTask['category'];
              return {
                id: typeof raw.id === 'string' && raw.id.startsWith('MNT-') ? raw.id : `MNT-${101 + idx}`,
                dbId: raw.id,
                title: raw.title || 'Scheduled Maintenance',
                lab: parts[0] || 'ComLab 1 (Networking & ICT)',
                pcRange: parts[1] || 'PC-001',
                category: ['PREVENTIVE', 'SOFTWARE', 'HARDWARE', 'CLEANING', 'INSPECTION'].includes(cat)
                  ? cat
                  : 'PREVENTIVE',
                scheduledDate: raw.scheduledDate || getTodayIsoDate(),
                cost: Number(raw.cost) || 0,
                status:
                  raw.status === 'COMPLETED'
                    ? 'COMPLETED'
                    : raw.status === 'IN_PROGRESS'
                    ? 'IN_PROGRESS'
                    : 'PENDING',
                color: getCategoryBadgeColor(cat),
                notes: raw.notes || ''
              };
            });
            setTasks((prev) => {
              const map = new Map<string, MaintenanceTask>();
              prev.forEach((p) => map.set(p.id, p));
              mappedTasks.forEach((m) => {
                if (!map.has(m.id)) map.set(m.id, m);
              });
              const merged = Array.from(map.values());
              saveTasksShared(merged, false);
              return merged;
            });
          }
        }

        if (resvRes.status === 'fulfilled') {
          const rItems =
            resvRes.value.data?.data?.items ||
            resvRes.value.data?.data ||
            resvRes.value.data ||
            [];
          if (Array.isArray(rItems) && rItems.length > 0) {
            setInstructorReservations((prev) => {
              const map = new Map<string, SharedReservationItem>();
              prev.forEach((p) => map.set(p.id, p));
              rItems.forEach((r: any, idx: number) => {
                const id = String(r.id || `RES-API-${idx}`);
                if (map.has(id)) return;
                const rawSt = String(r.status || 'Pending');
                const status: ReservationStatus = rawSt.toLowerCase().includes('approv')
                  ? 'Approved'
                  : rawSt.toLowerCase().includes('rej') || rawSt.toLowerCase().includes('cancel')
                  ? 'Rejected'
                  : rawSt.toLowerCase().includes('maint')
                  ? 'Under Maintenance'
                  : rawSt.toLowerCase().includes('prog')
                  ? 'In Progress'
                  : 'Pending';
                map.set(id, {
                  id,
                  dbId: r.id ? String(r.id) : undefined,
                  title: r.title || String(r.purpose || 'Lab Reservation').split(' - ')[0],
                  labRoom: r.labName || r.laboratoryName || 'ComLab 1 (Networking & ICT)',
                  reservedBy: r.requestedByName || r.instructorName || 'Faculty Instructor',
                  date: r.startTime ? String(r.startTime).split('T')[0] : getTodayIsoDate(),
                  startTime: r.startTime
                    ? new Date(r.startTime).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
                    : '08:00 AM',
                  endTime: r.endTime
                    ? new Date(r.endTime).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
                    : '10:00 AM',
                  purpose: r.purpose || 'Laboratory Class Session',
                  status,
                  pcsReserved: Number(r.pcsReserved) || 6
                });
              });
              const merged = Array.from(map.values()).sort(
                (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)
              );
              saveInstructorReservationsShared(merged, false);
              return merged;
            });
          }
        }
      } catch {
      } finally {
        if (showSpin) setIsLoadingData(false);
      }
    },
    [syncSharedFromBus, saveTasksShared, saveInstructorReservationsShared]
  );

  // Seed shared storage once on mount if empty
  useEffect(() => {
    if (!localStorage.getItem(SHARED_WORKSTATIONS_KEY)) {
      persistFleetToSharedStorage(INITIAL_SHARED_FLEET_SEED, false);
    }
  }, [persistFleetToSharedStorage]);

  // Real-time BroadcastChannel + storage sync
  useEffect(() => {
    void fetchAllData(false);

    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel(REALTIME_CHANNEL_NAME);
        channel.onmessage = (evt) => {
          const msgType = evt?.data?.type;
          if (msgType === 'RESERVATIONS_UPDATED' || msgType === 'WORKSTATIONS_UPDATED') {
            syncSharedFromBus();
          } else if (
            msgType === 'NOTIFICATION_PUSH' &&
            evt?.data?.payload?.targetRole === 'ADMIN'
          ) {
            const p = evt.data.payload;
            setIncomingAlertBanner(`${p.title} — ${p.message}`);
            syncSharedFromBus();
          }
        };
      }
    } catch {}

    const handleStorage = (e: StorageEvent) => {
      if (e.key === SHARED_RESERVATIONS_KEY || e.key === SHARED_WORKSTATIONS_KEY) {
        syncSharedFromBus();
      }
    };

    window.addEventListener('storage', handleStorage);
    const poll = setInterval(() => syncSharedFromBus(), 3000);

    return () => {
      if (channel) channel.close();
      window.removeEventListener('storage', handleStorage);
      clearInterval(poll);
    };
  }, [fetchAllData, syncSharedFromBus]);

  // Computed Stats
  const wsSummary = useMemo(() => {
    const total = localWorkstations.length;
    const available = localWorkstations.filter((w) => resolveAvailabilityState(w) === 'Available').length;
    const inUse = localWorkstations.filter((w) => resolveAvailabilityState(w) === 'In Use').length;
    const maintenance = localWorkstations.filter((w) => resolveAvailabilityState(w) === 'Maintenance').length;
    const offline = localWorkstations.filter((w) => resolveAvailabilityState(w) === 'Offline').length;
    return { total, available, inUse, maintenance, offline };
  }, [localWorkstations]);

  const pendingReservationCount = useMemo(
    () => instructorReservations.filter((r) => r.status === 'Pending').length,
    [instructorReservations]
  );

  const totalCost = useMemo(() => tasks.reduce((sum, t) => sum + (Number(t.cost) || 0), 0), [tasks]);
  const completedCount = useMemo(() => tasks.filter((t) => t.status === 'COMPLETED').length, [tasks]);
  const activeTaskCount = useMemo(() => tasks.filter((t) => t.status !== 'COMPLETED').length, [tasks]);

  // Calendar Days
  const calendarDays = useMemo(() => {
    const year = activeMonthDate.getFullYear();
    const month = activeMonthDate.getMonth();
    const firstDayIndex = new Date(year, month, 1).getDay();
    const totalDaysInMonth = new Date(year, month + 1, 0).getDate();
    const daysArray: Array<{ dayNumber: number; dateString: string; dayName: string } | null> = [];
    for (let i = 0; i < firstDayIndex; i++) daysArray.push(null);
    for (let day = 1; day <= totalDaysInMonth; day++) {
      const dateString = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      daysArray.push({
        dayNumber: day,
        dateString,
        dayName: DAY_NAMES[new Date(year, month, day).getDay()] || 'Mon'
      });
    }
    return daysArray;
  }, [activeMonthDate]);

  const currentMonthYearHeader = useMemo(
    () => activeMonthDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
    [activeMonthDate]
  );

  const selectedDateMaintenanceTasks = useMemo(
    () => tasks.filter((t) => t.scheduledDate === selectedDate),
    [tasks, selectedDate]
  );

  const selectedDateReservations = useMemo(
    () => instructorReservations.filter((r) => r.date === selectedDate),
    [instructorReservations, selectedDate]
  );

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tasks.filter((t) => {
      const matchesSearch =
        !q ||
        t.title.toLowerCase().includes(q) ||
        t.lab.toLowerCase().includes(q) ||
        t.pcRange.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q);
      const matchesCategory = categoryFilter === 'ALL' || t.category === categoryFilter;
      const matchesStatus = statusFilter === 'ALL' || t.status === statusFilter;
      return matchesSearch && matchesCategory && matchesStatus;
    });
  }, [tasks, searchQuery, categoryFilter, statusFilter]);

  const filteredWorkstations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return localWorkstations.filter((pc) => {
      const matchesSearch =
        !q ||
        pc.id.toLowerCase().includes(q) ||
        pc.lab.toLowerCase().includes(q) ||
        pc.activeUser.toLowerCase().includes(q) ||
        pc.ip.toLowerCase().includes(q) ||
        pc.cpu.toLowerCase().includes(q);
      const avail = resolveAvailabilityState(pc);
      const matchesStatus = wsAvailFilter === 'ALL' || avail === wsAvailFilter;
      const matchesLab =
        wsLabTab === 'ALL' || pc.lab.toLowerCase().includes(wsLabTab.toLowerCase());
      return matchesSearch && matchesStatus && matchesLab;
    });
  }, [localWorkstations, searchQuery, wsAvailFilter, wsLabTab]);

  const filteredReservations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return instructorReservations.filter((r) => {
      if (resFilterStatus !== 'ALL' && r.status !== resFilterStatus) return false;
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        r.reservedBy.toLowerCase().includes(q) ||
        r.labRoom.toLowerCase().includes(q) ||
        r.purpose.toLowerCase().includes(q)
      );
    });
  }, [instructorReservations, resFilterStatus, searchQuery]);

  const getLabPcSummary = useCallback(
    (labRoom: string) => {
      const short = labRoom.split('(')[0].trim().toLowerCase();
      const labPcs = localWorkstations.filter((w) => w.lab.toLowerCase().includes(short));
      const available = labPcs.filter((w) => resolveAvailabilityState(w) === 'Available').length;
      const maintenance = labPcs.filter((w) => resolveAvailabilityState(w) === 'Maintenance').length;
      const offline = labPcs.filter((w) => resolveAvailabilityState(w) === 'Offline').length;
      return { total: labPcs.length, available, maintenance, offline };
    },
    [localWorkstations]
  );

  // ============================================================================
  // ADMIN RESERVATION DECISION (APPROVE / REJECT / UNDER MAINTENANCE / AVAILABLE / OFFLINE)
  // ============================================================================
  const handleAdminReservationDecision = async (
    req: SharedReservationItem,
    action: 'APPROVE' | 'REJECT' | 'UNDER_MAINTENANCE' | 'SET_LAB_AVAILABLE' | 'SET_LAB_OFFLINE'
  ) => {
    const noteText = decisionNote.trim();
    const shortLab = req.labRoom.split('(')[0].trim();

    let nextResStatus: ReservationStatus = 'Approved';
    let defaultNote = '';
    let labPcOverride: AvailabilityState | null = null;
    let severity: 'SUCCESS' | 'WARNING' | 'CRITICAL' | 'INFO' = 'SUCCESS';

    if (action === 'APPROVE') {
      nextResStatus = 'Approved';
      defaultNote = noteText || `Approved by Admin — ${shortLab} ready for class.`;
      severity = 'SUCCESS';
    } else if (action === 'SET_LAB_AVAILABLE') {
      nextResStatus = 'Approved';
      defaultNote = noteText || `Admin marked ${shortLab} AVAILABLE & Approved reservation.`;
      labPcOverride = 'Available';
      severity = 'SUCCESS';
    } else if (action === 'UNDER_MAINTENANCE') {
      nextResStatus = 'Under Maintenance';
      defaultNote = noteText || `${shortLab} placed UNDER MAINTENANCE by Admin.`;
      labPcOverride = 'Maintenance';
      severity = 'WARNING';
    } else if (action === 'SET_LAB_OFFLINE') {
      nextResStatus = 'Rejected';
      defaultNote = noteText || `${shortLab} is currently OFFLINE / unavailable.`;
      labPcOverride = 'Offline';
      severity = 'CRITICAL';
    } else {
      nextResStatus = 'Rejected';
      defaultNote = noteText || `Reservation declined by Admin.`;
      severity = 'WARNING';
    }

    const updatedResList = instructorReservations.map((r) =>
      r.id === req.id ? { ...r, status: nextResStatus, adminNote: defaultNote } : r
    );
    setInstructorReservations(updatedResList);
    saveInstructorReservationsShared(updatedResList, true);

    if (labPcOverride) {
      const labKey = shortLab.toLowerCase();
      updateWorkstationsList((prev) =>
        prev.map((pc) => {
          if (!pc.lab.toLowerCase().includes(labKey)) return pc;
          return {
            ...pc,
            status: mapAvailabilityToAdminStatus(labPcOverride!),
            availabilityStatus: labPcOverride!,
            activeUser:
              labPcOverride === 'Available'
                ? 'Available / Ready'
                : labPcOverride === 'Maintenance'
                ? `Admin Maintenance: ${defaultNote}`
                : 'Offline / Powered Down',
            adminNote: defaultNote,
            cpuLoad: labPcOverride === 'Offline' ? 0 : labPcOverride === 'Maintenance' ? 12 : 8,
            tempC: labPcOverride === 'Offline' ? 28 : labPcOverride === 'Maintenance' ? 42 : 38,
            temp: labPcOverride === 'Offline' ? '28°C' : labPcOverride === 'Maintenance' ? '42°C' : '38°C'
          };
        })
      );
    }

    pushCrossRoleNotification({
      targetRole: 'INSTRUCTOR',
      targetTab: 'reservations',
      title: `Reservation ${nextResStatus}: ${req.title}`,
      message: `${shortLab} (${req.date} • ${req.startTime} - ${req.endTime}) — ${defaultNote}`,
      lab: req.labRoom,
      severity,
      reservationId: req.id
    });

    pushCrossRoleNotification({
      targetRole: 'STUDENT',
      title:
        labPcOverride === 'Maintenance'
          ? `Lab Under Maintenance: ${shortLab}`
          : labPcOverride === 'Offline'
          ? `Lab Offline: ${shortLab}`
          : `Lab Schedule ${nextResStatus}: ${shortLab}`,
      message: `${req.title} (${req.reservedBy}) on ${req.date} (${req.startTime} - ${req.endTime}) • ${defaultNote}`,
      lab: req.labRoom,
      severity,
      reservationId: req.id
    });

    if (req.dbId) {
      const apiAction =
        nextResStatus === 'Approved' ? 'approve' : nextResStatus === 'Rejected' ? 'reject' : null;
      if (apiAction) {
        apiClient.patch(`/api/v1/reservations/${req.dbId}/${apiAction}`, { remarks: defaultNote }).catch(() => {});
      }
    }

    apiClient
      .post('/api/v1/notifications', {
        title: `Reservation ${nextResStatus}: ${req.title}`,
        message: defaultNote,
        severity,
        category: 'schedule',
        labName: req.labRoom
      })
      .catch(() => {});

    setInspectingRequest(null);
    setDecisionNote('');
    notify(`Decision saved: "${req.title}" -> ${nextResStatus.toUpperCase()} (Instructor & Student notified!).`);
  };

  // ============================================================================
  // WORKSTATION CRUD (SYNCS 1:1 TO INSTRUCTOR LAB AVAILABILITY & STUDENT GATE)
  // ============================================================================
  const handleSetWorkstationAvailability = async (
    pc: Workstation,
    nextAvail: AvailabilityState,
    e?: React.MouseEvent
  ) => {
    if (e) e.stopPropagation();
    const nextActiveUser =
      nextAvail === 'Available'
        ? 'Available / Ready'
        : nextAvail === 'Maintenance'
        ? 'Locked (Admin Maintenance)'
        : nextAvail === 'Offline'
        ? 'Offline / Powered Down'
        : pc.activeUser && !pc.activeUser.includes('Available') && !pc.activeUser.includes('Locked')
        ? pc.activeUser
        : 'Active Lab Session';

    updateWorkstationsList((prev) =>
      prev.map((item) =>
        item.id === pc.id
          ? {
              ...item,
              status: mapAvailabilityToAdminStatus(nextAvail),
              availabilityStatus: nextAvail,
              activeUser: nextActiveUser,
              adminNote: `Admin Set: ${nextAvail}`,
              cpuLoad: nextAvail === 'In Use' ? 52 : nextAvail === 'Maintenance' ? 14 : nextAvail === 'Offline' ? 0 : 8,
              tempC: nextAvail === 'In Use' ? 58 : nextAvail === 'Maintenance' ? 42 : nextAvail === 'Offline' ? 28 : 38,
              temp: nextAvail === 'In Use' ? '58°C' : nextAvail === 'Maintenance' ? '42°C' : nextAvail === 'Offline' ? '28°C' : '38°C'
            }
          : item
      )
    );

    if (nextAvail === 'Maintenance' || nextAvail === 'Offline') {
      pushCrossRoleNotification({
        targetRole: 'STUDENT',
        title: `${pc.id} ${nextAvail === 'Maintenance' ? 'Under Maintenance' : 'Offline'}`,
        message: `${pc.id} in ${pc.lab.split('(')[0].trim()} is currently ${nextAvail} and blocked from QR check-in.`,
        lab: pc.lab,
        severity: nextAvail === 'Offline' ? 'CRITICAL' : 'WARNING'
      });
    }

    if (pc.dbId) {
      apiClient.patch(`/api/v1/workstations/${pc.dbId}/status`, { status: nextAvail }).catch(() => {});
    }

    notify(`Synced ${pc.id} to "${nextAvail.toUpperCase()}" across Instructor & Student Portals!`);
  };

  const handleRegisterAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = (newAssetCode || `PC-${String(localWorkstations.length + 1).padStart(3, '0')}`)
      .trim()
      .toUpperCase();

    const tempVal =
      newAssetAvailability === 'In Use' ? 56 : newAssetAvailability === 'Maintenance' ? 42 : newAssetAvailability === 'Offline' ? 28 : 38;
    const cpuVal =
      newAssetAvailability === 'In Use' ? 48 : newAssetAvailability === 'Maintenance' ? 14 : newAssetAvailability === 'Offline' ? 0 : 8;

    const newPc: Workstation = {
      id: code,
      lab: newAssetLab.trim() || 'ComLab 1 (Networking & ICT)',
      status: mapAvailabilityToAdminStatus(newAssetAvailability),
      availabilityStatus: newAssetAvailability,
      cpu: newAssetCpu.trim() || 'Core i7-13700',
      ram: newAssetRam.trim() || '32GB DDR5',
      storage: newAssetStorage.trim() || 'RTX 4060 / 1TB NVMe',
      ping: newAssetAvailability === 'Offline' ? 'TIMEOUT' : '1ms',
      activeUser:
        newAssetAvailability === 'Available'
          ? 'Available / Ready'
          : newAssetAvailability === 'Maintenance'
          ? 'Locked (Admin Maintenance)'
          : newAssetAvailability === 'Offline'
          ? 'Offline / Powered Down'
          : 'Active Student Session',
      adminNote: `Admin Provisioned: ${newAssetAvailability}`,
      ip: newAssetIp.trim() || '10.101.0.127',
      temp: `${tempVal}°C`,
      cpuLoad: cpuVal,
      tempC: tempVal,
      power: newAssetAvailability === 'Offline' ? '0W' : '110W',
      score: newAssetAvailability === 'Offline' ? '0%' : '99%'
    };

    updateWorkstationsList((prev) => [newPc, ...prev.filter((item) => item.id.toUpperCase() !== code)]);
    setSelectedPcCard(newPc);
    setIsRegisterAssetModalOpen(false);
    setNewAssetCode('');

    apiClient
      .post('/api/v1/workstations', {
        laboratoryName: newPc.lab,
        code: newPc.id,
        name: `Workstation ${newPc.id}`,
        status: newAssetAvailability,
        ipAddress: newPc.ip,
        osVersion: `${newPc.cpu} / ${newPc.ram} / ${newPc.storage}`
      })
      .catch(() => {});

    notify(`Added ${newPc.id} (${newAssetAvailability}) to ${newPc.lab} — Live in Instructor Lab Availability!`);
  };

  const handleOpenEditModal = (pc: Workstation) => {
    const avail = resolveAvailabilityState(pc);
    setEditingAsset(pc);
    setEditNodeId(pc.id);
    setEditLab(pc.lab);
    setEditAvailability(avail);
    setEditCpu(pc.cpu);
    setEditRam(pc.ram);
    setEditStorage(pc.storage || 'RTX 4060 / 1TB NVMe');
    setEditIp(pc.ip || '10.101.0.101');
    setEditActiveUser(pc.activeUser || 'Available / Ready');
  };

  const handleUpdateAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAsset) return;
    const formattedNodeId = editNodeId.trim().toUpperCase();
    const formattedLab = editLab.trim();

    const resolvedUser =
      editAvailability === 'Available'
        ? 'Available / Ready'
        : editAvailability === 'Maintenance' && editActiveUser === 'Available / Ready'
        ? 'Locked (Admin Maintenance)'
        : editAvailability === 'Offline'
        ? 'Offline / Powered Down'
        : editActiveUser.trim() || 'Active Session';

    updateWorkstationsList((prev) =>
      prev.map((pc) =>
        pc.id === editingAsset.id
          ? {
              ...pc,
              id: formattedNodeId,
              lab: formattedLab,
              status: mapAvailabilityToAdminStatus(editAvailability),
              availabilityStatus: editAvailability,
              cpu: editCpu.trim(),
              ram: editRam.trim(),
              storage: editStorage.trim(),
              ip: editIp.trim(),
              activeUser: resolvedUser,
              adminNote: `Admin Synced: ${editAvailability}`
            }
          : pc
      )
    );

    if (editingAsset.dbId) {
      apiClient
        .put(`/api/v1/workstations/${editingAsset.dbId}`, {
          code: formattedNodeId,
          name: `Workstation ${formattedNodeId}`,
          status: editAvailability,
          ipAddress: editIp.trim(),
          osVersion: `${editCpu} / ${editRam} / ${editStorage}`
        })
        .catch(() => {});
    }

    notify(`Updated ${formattedNodeId} (${editAvailability}) — Synced to Instructor Lab Availability!`);
    setEditingAsset(null);
  };

  const handleDeleteAssetConfirm = async () => {
    if (!deletingAssetId) return;
    const targetCode = deletingAssetId.trim().toUpperCase();
    const targetPc = localWorkstations.find((pc) => pc.id.toUpperCase() === targetCode);

    updateWorkstationsList((prev) => prev.filter((pc) => pc.id.toUpperCase() !== targetCode));

    if (targetPc?.dbId) {
      apiClient.delete(`/api/v1/workstations/${targetPc.dbId}`).catch(() => {});
    }

    notify(`Removed ${targetCode} from Admin Fleet & Instructor Lab Availability.`);
    setDeletingAssetId(null);
  };

  // ============================================================================
  // MAINTENANCE TASK CRUD (AUTO-LOCKS & UNLOCKS PC RANGE ACROSS ALL PORTALS!)
  // ============================================================================
  const applyMaintenanceLockToFleet = useCallback(
    (task: MaintenanceTask, lockMode: 'LOCK' | 'UNLOCK', remainingActiveTasks: MaintenanceTask[]) => {
      let affectedCount = 0;
      updateWorkstationsList((prev) =>
        prev.map((pc) => {
          const matches = doesPcMatchMaintenanceTask(pc.id, pc.lab, task.pcRange, task.lab);
          if (!matches) return pc;
          affectedCount += 1;

          if (lockMode === 'LOCK') {
            return {
              ...pc,
              status: 'UNDER_MAINTENANCE',
              availabilityStatus: 'Maintenance',
              activeUser: `Admin Maint: ${task.category}`,
              adminNote: `Preventive Maintenance (${task.scheduledDate}): ${task.title}`,
              cpuLoad: 12,
              tempC: 41,
              temp: '41°C'
            };
          }

          const stillCovered = remainingActiveTasks.find(
            (other) =>
              other.status !== 'COMPLETED' &&
              doesPcMatchMaintenanceTask(pc.id, pc.lab, other.pcRange, other.lab)
          );
          if (stillCovered) return pc;

          return {
            ...pc,
            status: 'OPERATIONAL',
            availabilityStatus: 'Available',
            activeUser: 'Available / Ready',
            adminNote: 'Admin Fleet: Authorized & Available',
            cpuLoad: 8,
            tempC: 38,
            temp: '38°C'
          };
        })
      );
      return affectedCount;
    },
    [updateWorkstationsList]
  );

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTask.title.trim() || !newTask.lab.trim()) {
      notify('Please complete all required maintenance fields.');
      return;
    }

    const tempId = `MNT-${Date.now().toString().slice(-4)}`;
    const created: MaintenanceTask = {
      id: tempId,
      title: newTask.title.trim(),
      lab: newTask.lab.trim(),
      pcRange: newTaskPcRange.trim() || 'PC-001',
      category: newTask.category,
      scheduledDate: newTask.scheduledDate,
      cost: Number(newTask.cost) || 0,
      status: 'IN_PROGRESS',
      color: getCategoryBadgeColor(newTask.category),
      notes: newTask.notes
    };

    const nextTasks = [created, ...tasks];
    setTasks(nextTasks);
    saveTasksShared(nextTasks, true);
    setSelectedDate(created.scheduledDate);
    setIsAddModalOpen(false);

    const lockedCount = applyMaintenanceLockToFleet(created, 'LOCK', nextTasks);

    pushCrossRoleNotification({
      targetRole: 'INSTRUCTOR',
      targetTab: 'lab_availability',
      title: `Preventive Maintenance Scheduled: ${created.lab.split('(')[0].trim()}`,
      message: `${created.title} (${created.pcRange}) on ${created.scheduledDate} — ${lockedCount} workstation(s) placed under Maintenance.`,
      lab: created.lab,
      severity: 'WARNING'
    });

    pushCrossRoleNotification({
      targetRole: 'STUDENT',
      title: `Workstation Maintenance Notice: ${created.pcRange}`,
      message: `${created.lab.split('(')[0].trim()} (${created.pcRange}) is under maintenance: "${created.title}" (${created.scheduledDate}). QR check-in is temporarily locked.`,
      lab: created.lab,
      severity: 'WARNING'
    });

    apiClient
      .post('/api/v1/maintenance/records', {
        Title: created.title,
        Lab: `${created.lab} | ${created.pcRange}`,
        Category: created.category,
        Notes: created.notes || '',
        Cost: created.cost,
        ScheduledDate: created.scheduledDate,
        Status: created.status
      })
      .then((res) => {
        const savedId = res.data?.data?.id;
        if (savedId) {
          setTasks((prev) => {
            const u = prev.map((t) => (t.id === tempId ? { ...t, dbId: savedId } : t));
            saveTasksShared(u, false);
            return u;
          });
        }
      })
      .catch(() => {});

    setNewTaskPcRange('PC-001');
    setNewTask({
      title: '',
      lab: dynamicLabNames[0] || 'ComLab 1 (Networking & ICT)',
      category: 'PREVENTIVE',
      scheduledDate: selectedDate,
      cost: 1500,
      notes: ''
    });

    notify(
      `Maintenance ${created.id} created — Locked ${lockedCount} PC(s) in Instructor Lab Availability & Student QR Gate!`
    );
  };

  const handleSaveEditTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTask) return;

    const updated: MaintenanceTask = {
      ...editingTask,
      color: getCategoryBadgeColor(editingTask.category)
    };
    const nextTasks = tasks.map((t) => (t.id === updated.id ? updated : t));
    setTasks(nextTasks);
    saveTasksShared(nextTasks, true);
    setEditingTask(null);

    if (updated.status === 'COMPLETED') {
      applyMaintenanceLockToFleet(updated, 'UNLOCK', nextTasks);
    } else {
      applyMaintenanceLockToFleet(updated, 'LOCK', nextTasks);
    }

    if (updated.dbId) {
      apiClient
        .put(`/api/v1/maintenance/records/${updated.dbId}`, {
          Title: updated.title,
          Lab: `${updated.lab} | ${updated.pcRange}`,
          Category: updated.category,
          Notes: updated.notes || '',
          Cost: updated.cost,
          ScheduledDate: updated.scheduledDate,
          Status: updated.status
        })
        .catch(() => {});
    }
    notify(`Updated Maintenance Task ${updated.id} & synced workstation locks.`);
  };

  const handleToggleStatus = async (task: MaintenanceTask) => {
    const nextStatus: MaintenanceTask['status'] =
      task.status === 'COMPLETED' ? 'IN_PROGRESS' : 'COMPLETED';

    const nextTasks = tasks.map((t) => (t.id === task.id ? { ...t, status: nextStatus } : t));
    setTasks(nextTasks);
    saveTasksShared(nextTasks, true);

    if (nextStatus === 'COMPLETED') {
      applyMaintenanceLockToFleet(task, 'UNLOCK', nextTasks);
      pushCrossRoleNotification({
        targetRole: 'INSTRUCTOR',
        targetTab: 'lab_availability',
        title: `Maintenance Completed: ${task.lab.split('(')[0].trim()}`,
        message: `"${task.title}" (${task.pcRange}) is completed. Workstations are now Available.`,
        lab: task.lab,
        severity: 'SUCCESS'
      });
    } else {
      applyMaintenanceLockToFleet(task, 'LOCK', nextTasks);
    }

    if (task.dbId) {
      apiClient
        .put(`/api/v1/maintenance/records/${task.dbId}`, {
          Title: task.title,
          Lab: `${task.lab} | ${task.pcRange}`,
          Category: task.category,
          Notes: task.notes || '',
          Cost: task.cost,
          ScheduledDate: task.scheduledDate,
          Status: nextStatus
        })
        .catch(() => {});
    }

    notify(
      nextStatus === 'COMPLETED'
        ? `Task ${task.id} COMPLETED — Workstations (${task.pcRange}) restored to Available!`
        : `Task ${task.id} reopened — Workstations (${task.pcRange}) locked for Maintenance.`
    );
  };

  const handleDeleteTask = async (id: string) => {
    const target = tasks.find((t) => t.id === id);
    const remaining = tasks.filter((t) => t.id !== id);
    setTasks(remaining);
    saveTasksShared(remaining, true);
    setDeletingTaskId(null);

    if (target) applyMaintenanceLockToFleet(target, 'UNLOCK', remaining);

    if (target?.dbId) {
      apiClient.delete(`/api/v1/maintenance/records/${target.dbId}`).catch(() => {});
    }
    notify(`Maintenance Task ${id} deleted and covered PCs restored.`);
  };

  const handleExportCsv = () => {
    const csvRows = [
      ['PC Number', 'Laboratory', 'Status', 'Assigned User', 'IP Address', 'CPU', 'RAM', 'Storage'],
      ...localWorkstations.map((w) => [
        w.id,
        `"${w.lab}"`,
        resolveAvailabilityState(w),
        `"${w.activeUser}"`,
        w.ip,
        `"${w.cpu}"`,
        `"${w.ram}"`,
        `"${w.storage}"`
      ])
    ];
    const csvContent = 'data:text/csv;charset=utf-8,' + csvRows.map((e) => e.join(',')).join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', `JRMSU_Synced_Fleet_${selectedDate}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    notify('Exported Synchronized Fleet CSV.');
  };

  const getResBadgeCls = (status: ReservationStatus) => {
    switch (status) {
      case 'Approved':
        return 'bg-emerald-600 text-white';
      case 'In Progress':
        return 'bg-blue-600 text-white';
      case 'Pending':
        return 'bg-amber-400 text-slate-950';
      case 'Under Maintenance':
        return 'bg-orange-600 text-white';
      default:
        return 'bg-rose-600 text-white';
    }
  };

  return (
    <div className="deck-extruded-shell p-5 sm:p-7 rounded-[2.5rem] space-y-6 font-sans select-none relative">
      {/* 3D EXTRUDED DEPTH & TACTILE KEYCAP STYLES */}
      <style>{`
        .deck-extruded-shell {
          background: linear-gradient(180deg, #ffffff 0%, #eaf0f7 100%);
          border: 2px solid #cbd5e1;
          box-shadow:
            0 12px 0 #94a3b8,
            0 28px 56px -12px rgba(15, 23, 42, 0.26),
            inset 0 2px 0 #ffffff;
        }
        .card-extruded-lift {
          transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.22s ease;
          transform: perspective(900px) translateZ(0);
        }
        .card-extruded-lift:hover {
          transform: perspective(900px) translate3d(0, -3px, 8px);
        }
        .keycap-tactile {
          box-shadow: 0 4px 0 #cbd5e1, 0 6px 12px rgba(15, 23, 42, 0.08);
          transition: transform 0.15s ease, box-shadow 0.15s ease;
        }
        .keycap-tactile:hover {
          transform: translateY(-2px);
          box-shadow: 0 6px 0 #94a3b8, 0 10px 18px rgba(15, 23, 42, 0.14);
        }
        .keycap-tactile-active {
          box-shadow: 0 5px 0 #1e3a8a, 0 12px 24px rgba(37, 99, 235, 0.4);
          transform: translateY(-3px);
        }
        .vault-obsidian-dark {
          background: linear-gradient(145deg, #0f172a 0%, #020617 100%);
          border: 2px solid #334155;
          box-shadow: 0 8px 0 #020617, 0 18px 35px rgba(2, 6, 23, 0.4);
        }
        .btn-press-bevel {
          box-shadow: 0 4px 0 #1e3a8a, 0 8px 16px rgba(37, 99, 235, 0.28);
          transition: transform 0.15s ease, box-shadow 0.15s ease;
        }
        .btn-press-bevel:hover {
          transform: translateY(-2px);
          box-shadow: 0 6px 0 #1e3a8a, 0 12px 22px rgba(37, 99, 235, 0.35);
        }
        .btn-press-bevel:active {
          transform: translateY(3px);
          box-shadow: 0 1px 0 #1e3a8a;
        }
      `}</style>

      {/* DYNAMIC DATALISTS */}
      <datalist id="mnt-lab-list">
        {dynamicLabNames.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>

      <datalist id="workstation-node-datalist">
        {localWorkstations.map((w) => (
          <option key={w.id} value={w.id}>
            {w.id} • {w.lab} ({resolveAvailabilityState(w)})
          </option>
        ))}
        <option value="PC-001 to PC-008" />
        <option value="PC-011 to PC-019" />
        <option value="PC-021 to PC-026" />
        <option value="ALL" />
      </datalist>

      {/* INCOMING INSTRUCTOR REQUEST ALERT BANNER */}
      {incomingAlertBanner && (
        <div className="bg-gradient-to-r from-amber-500 via-orange-500 to-rose-600 text-white p-3.5 px-6 rounded-2xl shadow-[0_6px_0_#7c2d12] flex items-center justify-between border-2 border-amber-200 animate-in slide-in-from-top duration-300">
          <div className="flex items-center gap-3">
            <Bell className="w-5 h-5 text-yellow-100 animate-bounce shrink-0" />
            <span className="text-xs font-black font-mono">{incomingAlertBanner}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setActiveBottomTab('REQUESTS');
                setIncomingAlertBanner(null);
              }}
              className="text-[10px] bg-slate-950 text-amber-300 px-3 py-1 rounded-xl font-black cursor-pointer"
            >
              Review Now
            </button>
            <button
              type="button"
              onClick={() => setIncomingAlertBanner(null)}
              className="text-[10px] bg-white/20 hover:bg-white/30 px-2.5 py-1 rounded-xl font-bold cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* LIVE TOAST FEEDBACK */}
      {liveToast && !incomingAlertBanner && (
        <div className="bg-gradient-to-r from-slate-950 via-blue-950 to-slate-900 text-white p-3.5 px-6 rounded-2xl shadow-xl flex items-center justify-between border-2 border-cyan-400 animate-in slide-in-from-top duration-300">
          <div className="flex items-center gap-3">
            <Sparkles className="w-5 h-5 text-amber-300" />
            <span className="text-xs font-black tracking-wide font-mono">{liveToast}</span>
          </div>
          <button
            type="button"
            onClick={() => setLiveToast(null)}
            className="text-[10px] bg-white/20 hover:bg-white/30 font-mono px-2.5 py-0.5 rounded-full font-bold cursor-pointer"
          >
            Close
          </button>
        </div>
      )}

      {/* =====================================================================
          1. 3D OBSIDIAN COMMAND HEADER (KEEPS ADD/REGISTER WORKSTATION AT TOP)
         ===================================================================== */}
      <div className="p-5 sm:p-6 rounded-3xl bg-gradient-to-r from-slate-950 via-blue-950 to-slate-900 text-white border-2 border-cyan-500/45 shadow-[0_9px_0_#0b1224,0_22px_38px_rgba(2,6,23,0.45)] flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="p-3.5 bg-gradient-to-br from-amber-400 to-orange-500 text-slate-950 rounded-2xl shadow-[0_5px_0_#78350f,0_0_24px_rgba(245,158,11,0.45)]">
            <Wrench className="w-7 h-7 stroke-[2.5]" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xl sm:text-2xl font-black text-white tracking-tight">
                Assets, Reservations &amp; Preventive Maintenance
              </h3>
              <span className="px-3 py-0.5 rounded-full text-[10px] font-mono font-black bg-emerald-500/20 text-emerald-300 border border-emerald-400/50">
                ● SYNCED: INSTRUCTOR + STUDENT GATE
              </span>
            </div>
            <p className="text-xs text-slate-300 mt-1 font-medium">
              Approve Instructor lab bookings, manage workstations, and auto-lock maintenance PCs • {activeCampus}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              void fetchAllData(true);
              notify('Synchronized Fleet, Instructor Reservations & Maintenance Tasks.');
            }}
            className="px-3.5 py-2.5 bg-slate-800 hover:bg-slate-700 text-cyan-300 font-black text-xs rounded-2xl border border-slate-600 shadow-[0_4px_0_#020617] active:translate-y-0.5 transition cursor-pointer flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingData ? 'animate-spin' : ''}`} />
            <span>Sync</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const nextNum = localWorkstations.length + 1;
              setNewAssetCode(`PC-${String(nextNum).padStart(3, '0')}`);
              setIsRegisterAssetModalOpen(true);
            }}
            className="btn-press-bevel px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white font-black text-xs rounded-2xl transition cursor-pointer flex items-center gap-1.5"
          >
            <Monitor className="w-4 h-4" />
            <span>Add / Register Workstation</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setNewTask((prev) => ({ ...prev, scheduledDate: selectedDate }));
              setIsAddModalOpen(true);
            }}
            className="px-4 py-2.5 bg-gradient-to-r from-cyan-400 to-blue-500 hover:from-cyan-300 hover:to-blue-400 text-slate-950 font-black text-xs rounded-2xl shadow-[0_5px_0_#1e3a8a] active:translate-y-0.5 transition cursor-pointer flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4 stroke-[3]" />
            <span>Add Maintenance Task</span>
          </button>
        </div>
      </div>

      {/* =====================================================================
          2. 5 INTERACTIVE 3D KPI CUBES
         ===================================================================== */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <button
          type="button"
          onClick={() => {
            setActiveBottomTab('REQUESTS');
            setResFilterStatus('Pending');
          }}
          className="card-extruded-lift text-left p-4 sm:p-5 rounded-3xl bg-gradient-to-br from-amber-500 via-orange-600 to-rose-700 text-white border-2 border-amber-300/70 shadow-[0_8px_0_#7c2d12] cursor-pointer flex items-center justify-between"
        >
          <div>
            <span className="text-[10px] font-mono font-black uppercase text-amber-100 block">
              PENDING REQUESTS
            </span>
            <p className="text-2xl sm:text-3xl font-black font-mono mt-0.5">
              {pendingReservationCount} New
            </p>
            <span className="text-[10px] text-amber-100 font-bold">Instructor Bookings</span>
          </div>
          <div className="p-3 rounded-2xl bg-white/15 border border-white/25">
            <Bell className={`w-5 h-5 text-yellow-200 ${pendingReservationCount > 0 ? 'animate-bounce' : ''}`} />
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveBottomTab('MATRIX_3D');
            setWsAvailFilter('ALL');
          }}
          className="card-extruded-lift text-left p-4 sm:p-5 rounded-3xl bg-gradient-to-br from-slate-800 via-blue-950 to-slate-900 text-white border-2 border-cyan-400/50 shadow-[0_8px_0_#0f172a] cursor-pointer flex items-center justify-between"
        >
          <div>
            <span className="text-[10px] font-mono font-black uppercase text-cyan-300 block">
              TOTAL FLEET
            </span>
            <p className="text-2xl sm:text-3xl font-black font-mono mt-0.5">{wsSummary.total} PCs</p>
            <span className="text-[10px] text-slate-300 font-bold">{dynamicLabNames.length} Active Labs</span>
          </div>
          <div className="p-3 rounded-2xl bg-white/10 border border-white/20">
            <Monitor className="w-5 h-5 text-cyan-300" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveBottomTab('MATRIX_3D');
            setWsAvailFilter('Available');
          }}
          className="card-extruded-lift text-left p-4 sm:p-5 rounded-3xl bg-gradient-to-br from-emerald-600 via-teal-700 to-emerald-900 text-white border-2 border-emerald-400/50 shadow-[0_8px_0_#064e3b] cursor-pointer flex items-center justify-between"
        >
          <div>
            <span className="text-[10px] font-mono font-black uppercase text-emerald-200 block">
              AVAILABLE PCS
            </span>
            <p className="text-2xl sm:text-3xl font-black font-mono mt-0.5">{wsSummary.available} Free</p>
            <span className="text-[10px] text-emerald-200 font-bold">Ready for Students</span>
          </div>
          <div className="p-3 rounded-2xl bg-white/15 border border-white/25">
            <CheckCircle2 className="w-5 h-5 text-emerald-200" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveBottomTab('MATRIX_3D');
            setWsAvailFilter('Maintenance');
          }}
          className="card-extruded-lift text-left p-4 sm:p-5 rounded-3xl bg-gradient-to-br from-blue-600 via-indigo-700 to-slate-900 text-white border-2 border-blue-400/50 shadow-[0_8px_0_#1e3a8a] cursor-pointer flex items-center justify-between"
        >
          <div>
            <span className="text-[10px] font-mono font-black uppercase text-sky-200 block">
              LOCKED / MAINT
            </span>
            <p className="text-2xl sm:text-3xl font-black font-mono mt-0.5">
              {wsSummary.maintenance + wsSummary.offline} PCs
            </p>
            <span className="text-[10px] text-sky-200 font-bold">
              {wsSummary.maintenance} Maint • {wsSummary.offline} Off
            </span>
          </div>
          <div className="p-3 rounded-2xl bg-white/15 border border-white/25">
            <Wrench className="w-5 h-5 text-sky-200" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveBottomTab('MAINTENANCE')}
          className="card-extruded-lift text-left p-4 sm:p-5 rounded-3xl bg-gradient-to-br from-purple-600 via-indigo-700 to-slate-900 text-white border-2 border-purple-400/50 shadow-[0_8px_0_#312e81] cursor-pointer flex items-center justify-between col-span-2 sm:col-span-1"
        >
          <div>
            <span className="text-[10px] font-mono font-black uppercase text-purple-200 block">
              MAINT BUDGET
            </span>
            <p className="text-2xl sm:text-3xl font-black font-mono mt-0.5">{formatPeso(totalCost)}</p>
            <span className="text-[10px] text-purple-200 font-bold">
              {activeTaskCount} Open • {completedCount} Done
            </span>
          </div>
          <div className="p-3 rounded-2xl bg-white/15 border border-white/25">
            <Calendar className="w-5 h-5 text-purple-200" />
          </div>
        </button>
      </div>

      {/* =====================================================================
          3. 3-COLUMN COMMAND MATRIX (INCOMING REQUESTS + CALENDAR + SYNC VAULT)
         ===================================================================== */}
      <div className="bg-slate-100/90 p-5 rounded-[2rem] border-2 border-slate-300 shadow-inner">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          {/* LEFT (4 COLS): INCOMING INSTRUCTOR RESERVATION REQUESTS */}
          <div className="lg:col-span-4 bg-white p-5 rounded-3xl border-2 border-slate-300 shadow-[0_7px_0_#cbd5e1] flex flex-col justify-between space-y-3">
            <div className="space-y-3">
              <div className="flex items-center justify-between border-b-2 border-slate-100 pb-2.5">
                <div>
                  <span className="text-[10px] font-mono font-black text-amber-600 uppercase block">
                    REAL-TIME APPROVAL QUEUE
                  </span>
                  <h4 className="text-sm font-black text-slate-900 flex items-center gap-1.5">
                    <Bell className="w-4 h-4 text-amber-500" />
                    <span>Instructor Requests</span>
                  </h4>
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-amber-400 text-slate-950 font-mono text-[10px] font-black">
                  {pendingReservationCount} Pending
                </span>
              </div>

              <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
                {instructorReservations.length === 0 ? (
                  <div className="p-8 text-center rounded-2xl bg-slate-50 border-2 border-dashed border-slate-200 text-slate-400 space-y-1.5">
                    <Calendar className="w-7 h-7 mx-auto text-slate-300" />
                    <p className="text-xs font-black text-slate-600">No instructor reservations yet</p>
                    <p className="text-[10.5px]">
                      New requests submitted by Instructors will appear here automatically.
                    </p>
                  </div>
                ) : (
                  instructorReservations.slice(0, 8).map((req) => {
                    const labInfo = getLabPcSummary(req.labRoom);
                    const isPending = req.status === 'Pending';
                    return (
                      <div
                        key={req.id}
                        onClick={() => {
                          setInspectingRequest(req);
                          setDecisionNote(req.adminNote || '');
                        }}
                        className={`card-extruded-lift p-3.5 rounded-2xl border-2 cursor-pointer space-y-2 ${
                          isPending
                            ? 'bg-gradient-to-r from-amber-50 via-white to-orange-50 border-amber-400 shadow-[0_4px_0_#fcd34d]'
                            : 'bg-slate-50 border-slate-200 hover:border-blue-400 shadow-[0_3px_0_#cbd5e1]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <span
                              className={`px-2 py-0.5 rounded text-[9px] font-mono font-black uppercase ${getResBadgeCls(
                                req.status
                              )}`}
                            >
                              {req.status}
                            </span>
                            <p className="text-xs font-black text-slate-900 truncate mt-1">
                              {req.title}
                            </p>
                          </div>
                          <span className="text-[9.5px] font-mono font-black px-2 py-0.5 rounded-lg bg-slate-900 text-cyan-300 shrink-0">
                            {req.pcsReserved} PCs
                          </span>
                        </div>

                        <div className="text-[10.5px] font-semibold text-slate-600 space-y-0.5">
                          <p className="flex items-center gap-1.5 text-slate-800 font-bold truncate">
                            <User className="w-3 h-3 text-blue-600 shrink-0" />
                            <span>{req.reservedBy}</span>
                          </p>
                          <p className="font-mono text-[10px] text-blue-700 truncate">
                            {req.labRoom.split('(')[0].trim()} • {req.date} ({req.startTime} - {req.endTime})
                          </p>
                        </div>

                        <div className="pt-1.5 border-t border-slate-200/70 flex items-center justify-between text-[10px] font-mono">
                          <span className="text-emerald-700 font-black">
                            {labInfo.available}/{labInfo.total} PCs Free
                          </span>
                          <span className="text-blue-600 font-black">Click to Review →</span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setActiveBottomTab('REQUESTS')}
              className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-cyan-300 font-black text-xs rounded-2xl shadow-[0_4px_0_#020617] cursor-pointer transition"
            >
              View All Requests ({instructorReservations.length})
            </button>
          </div>

          {/* CENTER (5 COLS): UNIFIED TACTILE KEYCAP CALENDAR */}
          <div className="lg:col-span-5 bg-white p-5 rounded-3xl border-2 border-slate-300 shadow-[0_7px_0_#cbd5e1] flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex justify-between items-center">
                <div>
                  <span className="text-[10px] font-mono font-black text-blue-600 uppercase block">
                    UNIFIED MAINTENANCE &amp; RESERVATION CALENDAR
                  </span>
                  <h4 className="text-lg font-black text-slate-900">{currentMonthYearHeader}</h4>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setActiveMonthDate((p) => new Date(p.getFullYear(), p.getMonth() - 1, 1))
                    }
                    className="p-2 bg-slate-100 hover:bg-slate-200 rounded-xl border border-slate-300 shadow-[0_3px_0_#94a3b8] cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4 text-slate-800" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const now = new Date();
                      setActiveMonthDate(new Date(now.getFullYear(), now.getMonth(), 1));
                      setSelectedDate(getTodayIsoDate());
                    }}
                    className="px-2.5 py-1.5 bg-blue-600 text-white rounded-xl font-mono text-[10px] font-black shadow-[0_3px_0_#1e3a8a] cursor-pointer"
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setActiveMonthDate((p) => new Date(p.getFullYear(), p.getMonth() + 1, 1))
                    }
                    className="p-2 bg-slate-100 hover:bg-slate-200 rounded-xl border border-slate-300 shadow-[0_3px_0_#94a3b8] cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4 text-slate-800" />
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between text-[10px] font-mono font-black bg-slate-900 text-white px-3.5 py-2 rounded-2xl border border-slate-700">
                <span className="flex items-center gap-1.5 text-amber-300">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-500 inline-block" />
                  MAINTENANCE TASK
                </span>
                <span className="flex items-center gap-1.5 text-emerald-300">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 inline-block" />
                  INSTRUCTOR RESERVATION
                </span>
              </div>

              <div className="grid grid-cols-7 gap-1.5 text-center text-xs font-black">
                {DAY_NAMES.map((day) => (
                  <span key={day} className="text-[10px] font-mono text-slate-500 py-1 uppercase">
                    {day}
                  </span>
                ))}

                {calendarDays.map((item, idx) => {
                  if (!item) return <div key={`empty-${idx}`} className="py-2" />;
                  const { dayNumber, dateString } = item;
                  const hasMaint = tasks.some((t) => t.scheduledDate === dateString);
                  const hasRes = instructorReservations.some((r) => r.date === dateString);
                  const isSelected = selectedDate === dateString;

                  return (
                    <button
                      key={dateString}
                      type="button"
                      onClick={() => setSelectedDate(dateString)}
                      className={`py-2 rounded-2xl text-xs font-mono font-black cursor-pointer relative flex flex-col items-center justify-center border ${
                        isSelected
                          ? 'bg-gradient-to-b from-blue-500 to-blue-700 text-white border-blue-400 keycap-tactile-active z-10'
                          : hasMaint && hasRes
                          ? 'bg-gradient-to-b from-amber-50 to-emerald-50 text-slate-900 border-blue-300 keycap-tactile'
                          : hasMaint
                          ? 'bg-amber-50 text-amber-900 border-amber-300 keycap-tactile'
                          : hasRes
                          ? 'bg-emerald-50 text-emerald-900 border-emerald-300 keycap-tactile'
                          : 'bg-slate-50 text-slate-800 border-slate-200 keycap-tactile'
                      }`}
                    >
                      <span>{dayNumber}</span>
                      <div className="flex items-center gap-1 absolute bottom-1">
                        {hasMaint && (
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isSelected ? 'bg-amber-300' : 'bg-rose-500'
                            }`}
                          />
                        )}
                        {hasRes && (
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isSelected ? 'bg-cyan-200' : 'bg-emerald-500'
                            }`}
                          />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* DAILY AGENDA WELL */}
            <div className="bg-slate-950 text-white p-3.5 rounded-2xl border-2 border-slate-800 shadow-inner space-y-2">
              <div className="flex items-center justify-between text-[10.5px] font-mono border-b border-slate-800 pb-1.5">
                <span className="font-black text-cyan-300">
                  AGENDA // {selectedDate} ({getDayNameFromIso(selectedDate).toUpperCase()})
                </span>
                <span className="text-slate-400">
                  {selectedDateMaintenanceTasks.length} Maint • {selectedDateReservations.length} Res
                </span>
              </div>

              <div className="space-y-1.5 max-h-32 overflow-y-auto pr-1">
                {selectedDateMaintenanceTasks.map((m) => (
                  <div
                    key={m.id}
                    onClick={() => setInspectingTask(m)}
                    className="p-2 rounded-xl bg-slate-900 border border-rose-500/40 hover:border-rose-400 flex items-center justify-between gap-2 text-[10.5px] cursor-pointer"
                  >
                    <span className="truncate font-bold">
                      <strong className="text-rose-400 mr-1.5">{m.pcRange}</strong>
                      {m.title}
                    </span>
                    <span className="font-mono text-[9.5px] text-amber-300 shrink-0">{m.status}</span>
                  </div>
                ))}

                {selectedDateReservations.map((r) => (
                  <div
                    key={r.id}
                    onClick={() => {
                      setInspectingRequest(r);
                      setDecisionNote(r.adminNote || '');
                    }}
                    className="p-2 rounded-xl bg-slate-900 border border-emerald-500/40 hover:border-emerald-400 flex items-center justify-between gap-2 text-[10.5px] cursor-pointer"
                  >
                    <span className="truncate font-bold">
                      <strong className="text-emerald-300 mr-1.5">{r.labRoom.split('(')[0].trim()}</strong>
                      {r.title} ({r.reservedBy})
                    </span>
                    <span className="font-mono text-[9.5px] text-cyan-300 shrink-0">{r.status}</span>
                  </div>
                ))}

                {selectedDateMaintenanceTasks.length === 0 &&
                  selectedDateReservations.length === 0 && (
                    <p className="text-center py-3 text-[10.5px] font-mono text-slate-500">
                      No maintenance tasks or reservations on {selectedDate}.
                    </p>
                  )}
              </div>
            </div>
          </div>

          {/* RIGHT (3 COLS): OBSIDIAN LIVE SYNC & TOOLS VAULT */}
          <div className="lg:col-span-3 vault-obsidian-dark text-white p-5 rounded-3xl space-y-4 flex flex-col justify-between">
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                <span className="text-[10px] font-mono font-black text-cyan-400 uppercase tracking-widest">
                  Live Sync &amp; Tools Vault
                </span>
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
              </div>

              <div className="space-y-2.5 text-xs font-mono">
                <div className="p-3 rounded-2xl bg-slate-900 border border-slate-800 flex justify-between items-center">
                  <span className="text-slate-300">Available PCs</span>
                  <strong className="text-emerald-400">{wsSummary.available}/{wsSummary.total}</strong>
                </div>
                <div className="p-3 rounded-2xl bg-slate-900 border border-slate-800 flex justify-between items-center">
                  <span className="text-slate-300">In Use (QR)</span>
                  <strong className="text-sky-300">{wsSummary.inUse} Active</strong>
                </div>
                <div className="p-3 rounded-2xl bg-slate-900 border border-slate-800 flex justify-between items-center">
                  <span className="text-slate-300">Maint Locked</span>
                  <strong className="text-amber-300">{wsSummary.maintenance} Blocked</strong>
                </div>
                <div className="p-3 rounded-2xl bg-slate-900 border border-slate-800 flex justify-between items-center">
                  <span className="text-slate-300">Offline PCs</span>
                  <strong className="text-rose-400">{wsSummary.offline} Offline</strong>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setIsQrModalOpenLocal(true)}
                className="w-full py-2.5 bg-slate-800 hover:bg-slate-700 text-white font-black text-xs rounded-2xl border border-slate-600 cursor-pointer flex items-center justify-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5 text-cyan-300" /> Print QR Tags
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="w-full py-2.5 bg-slate-800 hover:bg-slate-700 text-cyan-300 font-black text-xs rounded-2xl border border-slate-600 cursor-pointer flex items-center justify-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" /> Export Fleet CSV
              </button>
              <button
                type="button"
                onClick={() => {
                  persistFleetToSharedStorage(localWorkstations, true);
                  saveTasksShared(tasks, true);
                  saveInstructorReservationsShared(instructorReservations, true);
                  notify('Force-synced Fleet, Maintenance Locks & Reservations to Instructor & Student Portals!');
                }}
                className="w-full py-3 bg-gradient-to-r from-cyan-400 to-blue-500 hover:from-cyan-300 hover:to-blue-400 text-slate-950 font-black text-xs rounded-2xl shadow-[0_4px_0_#1e3a8a] active:translate-y-0.5 transition cursor-pointer flex items-center justify-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4" /> Sync All Portals
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* =====================================================================
          4. BOTTOM WORKSPACE NAVIGATION TABS + SEARCH
         ===================================================================== */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveBottomTab('REQUESTS')}
            className={`px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer flex items-center gap-1.5 ${
              activeBottomTab === 'REQUESTS'
                ? 'bg-slate-900 text-amber-300 shadow-[0_4px_0_#b45309]'
                : 'bg-white text-slate-700 border border-slate-300 shadow-[0_3px_0_#cbd5e1]'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            <span>Instructor Requests ({instructorReservations.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveBottomTab('MATRIX_3D')}
            className={`px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer flex items-center gap-1.5 ${
              activeBottomTab === 'MATRIX_3D'
                ? 'bg-slate-900 text-cyan-300 shadow-[0_4px_0_#0284c7]'
                : 'bg-white text-slate-700 border border-slate-300 shadow-[0_3px_0_#cbd5e1]'
            }`}
          >
            <Grid className="w-3.5 h-3.5" />
            <span>3D PC Rigs ({localWorkstations.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveBottomTab('WORKSTATIONS')}
            className={`px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer ${
              activeBottomTab === 'WORKSTATIONS'
                ? 'bg-slate-900 text-cyan-300 shadow-[0_4px_0_#0284c7]'
                : 'bg-white text-slate-700 border border-slate-300 shadow-[0_3px_0_#cbd5e1]'
            }`}
          >
            Workstation Table ({localWorkstations.length})
          </button>

          <button
            type="button"
            onClick={() => setActiveBottomTab('MAINTENANCE')}
            className={`px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer ${
              activeBottomTab === 'MAINTENANCE'
                ? 'bg-slate-900 text-cyan-300 shadow-[0_4px_0_#0284c7]'
                : 'bg-white text-slate-700 border border-slate-300 shadow-[0_3px_0_#cbd5e1]'
            }`}
          >
            Maintenance Work Orders ({tasks.length})
          </button>
        </div>

        <div className="flex items-center gap-2 bg-white px-3.5 py-2 rounded-2xl border-2 border-slate-300 shadow-inner w-full md:w-72 focus-within:border-blue-600">
          <Search className="w-4 h-4 text-blue-600 shrink-0" />
          <input
            type="text"
            placeholder="Search PC, request, task, lab..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="bg-transparent border-none text-xs font-bold outline-none w-full text-slate-900 placeholder-slate-400"
          />
        </div>
      </div>

      {/* =====================================================================
          5A. TAB: INCOMING INSTRUCTOR RESERVATION REQUESTS
         ===================================================================== */}
      {activeBottomTab === 'REQUESTS' && (
        <div className="bg-white p-5 sm:p-6 rounded-3xl border-2 border-slate-300 shadow-[0_7px_0_#cbd5e1] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-slate-100 pb-4">
            <div>
              <span className="text-[10px] font-mono font-black text-amber-600 uppercase">
                INSTRUCTOR RESERVATION APPROVAL DESK
              </span>
              <h4 className="text-lg font-black text-slate-900">
                Incoming Lab Reservation Requests ({filteredReservations.length})
              </h4>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(['ALL', 'Pending', 'Approved', 'Under Maintenance', 'Rejected'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setResFilterStatus(st)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-black cursor-pointer transition ${
                    resFilterStatus === st
                      ? 'bg-slate-900 text-amber-300 shadow-[0_3px_0_#b45309]'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          {filteredReservations.length === 0 ? (
            <div className="p-10 text-center rounded-2xl bg-slate-50 border-2 border-dashed border-slate-200 text-slate-400 space-y-1.5">
              <Calendar className="w-8 h-8 mx-auto text-slate-300" />
              <p className="text-xs font-black text-slate-700">No reservation requests match this filter.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filteredReservations.map((req) => {
                const labSummary = getLabPcSummary(req.labRoom);
                return (
                  <div
                    key={req.id}
                    onClick={() => {
                      setInspectingRequest(req);
                      setDecisionNote(req.adminNote || '');
                    }}
                    className={`card-extruded-lift p-4 rounded-2xl border-2 cursor-pointer flex flex-col justify-between space-y-3 ${
                      req.status === 'Pending'
                        ? 'bg-amber-50/70 border-amber-400 shadow-[0_6px_0_#fcd34d]'
                        : 'bg-white border-slate-200 hover:border-blue-400 shadow-[0_5px_0_#cbd5e1]'
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`px-2.5 py-0.5 rounded-lg text-[10px] font-mono font-black uppercase ${getResBadgeCls(
                            req.status
                          )}`}
                        >
                          {req.status}
                        </span>
                        <span className="font-mono text-[10px] font-black text-slate-500">
                          {req.date}
                        </span>
                      </div>

                      <h5 className="text-sm font-black text-slate-900 leading-snug">{req.title}</h5>
                      <p className="text-xs text-slate-600 line-clamp-2 font-medium">{req.purpose}</p>

                      <div className="p-2.5 rounded-xl bg-slate-900 text-white text-[10.5px] font-mono space-y-1">
                        <div className="flex justify-between">
                          <span className="text-sky-300 font-black">{req.labRoom.split('(')[0].trim()}</span>
                          <span className="text-emerald-300 font-black">
                            {labSummary.available}/{labSummary.total} PCs Free
                          </span>
                        </div>
                        <div className="flex justify-between text-slate-300">
                          <span>{req.reservedBy}</span>
                          <span>
                            {req.startTime} - {req.endTime}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div
                      className="grid grid-cols-3 gap-1.5 pt-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => void handleAdminReservationDecision(req, 'APPROVE')}
                        className="py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-[10.5px] shadow-[0_3px_0_#064e3b] cursor-pointer"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleAdminReservationDecision(req, 'UNDER_MAINTENANCE')}
                        className="py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[10.5px] shadow-[0_3px_0_#78350f] cursor-pointer"
                      >
                        Maint
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setInspectingRequest(req);
                          setDecisionNote(req.adminNote || '');
                        }}
                        className="py-1.5 rounded-xl bg-slate-900 hover:bg-blue-600 text-sky-300 hover:text-white font-black text-[10.5px] cursor-pointer"
                      >
                        Inspect
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          5B. TAB: 3D PC RIGS FLOOR MATRIX
         ===================================================================== */}
      {activeBottomTab === 'MATRIX_3D' && (
        <div className="bg-white p-5 sm:p-6 rounded-3xl border-2 border-slate-300 shadow-[0_7px_0_#cbd5e1] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-slate-100 pb-4">
            <div>
              <span className="text-[10px] font-mono font-black text-blue-600 uppercase">
                TWO-WAY SYNCED 3D WORKSTATION FLOOR MATRIX
              </span>
              <h4 className="text-lg font-black text-slate-900">
                Registered Desktop Rigs ({filteredWorkstations.length} Shown)
              </h4>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setWsLabTab('ALL')}
                className={`px-3 py-1.5 rounded-xl text-xs font-black cursor-pointer ${
                  wsLabTab === 'ALL'
                    ? 'bg-blue-600 text-white shadow-[0_3px_0_#1e3a8a]'
                    : 'bg-slate-100 text-slate-700'
                }`}
              >
                All Labs
              </button>
              {dynamicLabNames.map((name) => {
                const short = name.split('(')[0].trim();
                return (
                  <button
                    key={short}
                    type="button"
                    onClick={() => setWsLabTab(short)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-black cursor-pointer ${
                      wsLabTab === short
                        ? 'bg-blue-600 text-white shadow-[0_3px_0_#1e3a8a]'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {short}
                  </button>
                );
              })}

              <select
                value={wsAvailFilter}
                onChange={(e: any) => setWsAvailFilter(e.target.value)}
                className="px-3 py-1.5 bg-slate-900 text-cyan-300 border border-slate-700 rounded-xl text-xs font-mono font-black outline-none cursor-pointer"
              >
                <option value="ALL">All Status ({wsSummary.total})</option>
                <option value="Available">Available ({wsSummary.available})</option>
                <option value="In Use">In Use ({wsSummary.inUse})</option>
                <option value="Maintenance">Maintenance ({wsSummary.maintenance})</option>
                <option value="Offline">Offline ({wsSummary.offline})</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 p-4 bg-slate-100/90 rounded-3xl border-2 border-slate-200 shadow-inner">
            {filteredWorkstations.map((pc) => {
              const avail = resolveAvailabilityState(pc);
              return (
                <div
                  key={pc.id}
                  onClick={() => setInspectingAsset(pc)}
                  className={`card-extruded-lift p-4 rounded-2xl border-2 cursor-pointer flex flex-col justify-between space-y-3 ${
                    avail === 'In Use'
                      ? 'bg-gradient-to-b from-slate-900 via-blue-950 to-slate-900 text-white border-cyan-400/70 shadow-[0_6px_0_#0f172a]'
                      : avail === 'Available'
                      ? 'bg-white text-slate-800 border-emerald-400 shadow-[0_6px_0_#6ee7b7]'
                      : avail === 'Maintenance'
                      ? 'bg-amber-50/95 text-amber-950 border-amber-400 shadow-[0_6px_0_#fcd34d]'
                      : 'bg-rose-50/95 text-rose-950 border-rose-300 shadow-[0_6px_0_#fda4af]'
                  }`}
                >
                  <div className="flex justify-between items-center text-xs font-mono font-black">
                    <span>{pc.id}</span>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[9px] uppercase ${
                        avail === 'In Use'
                          ? 'bg-blue-600 text-white'
                          : avail === 'Available'
                          ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                          : avail === 'Maintenance'
                          ? 'bg-amber-200 text-amber-950'
                          : 'bg-rose-200 text-rose-900'
                      }`}
                    >
                      {avail}
                    </span>
                  </div>

                  <div className="flex items-center gap-3 bg-slate-900/95 rounded-2xl p-2.5 border border-slate-800 text-white">
                    <IsometricDesktopRig status={pc.status} availabilityStatus={avail} code={pc.id} />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="text-xs font-black text-white truncate">{pc.lab.split('(')[0].trim()}</p>
                      <p className="text-[10px] font-mono text-cyan-300 truncate">{pc.activeUser}</p>
                      <p className="text-[9.5px] font-mono text-slate-400 truncate">{pc.ip} • {pc.temp}</p>
                    </div>
                  </div>

                  <div className="space-y-2 pt-1" onClick={(e) => e.stopPropagation()}>
                    <select
                      value={avail}
                      onChange={(e) =>
                        void handleSetWorkstationAvailability(pc, e.target.value as AvailabilityState)
                      }
                      className="w-full bg-slate-900 text-cyan-300 font-mono font-black text-[10.5px] px-2.5 py-1.5 rounded-xl border border-slate-700 outline-none cursor-pointer"
                    >
                      <option value="Available">✓ AVAILABLE / READY</option>
                      <option value="In Use">● In Use (Occupied)</option>
                      <option value="Maintenance">🔧 Under Maintenance</option>
                      <option value="Offline">✕ Offline / Outage</option>
                    </select>

                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenEditModal(pc)}
                        className="py-1.5 px-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl font-black text-[10.5px] shadow-[0_2px_0_#1e3a8a] cursor-pointer flex items-center justify-center gap-1"
                      >
                        <Edit3 className="w-3 h-3" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingAssetId(pc.id)}
                        className="py-1.5 px-2.5 bg-rose-600 hover:bg-rose-500 text-white rounded-xl font-black text-[10.5px] shadow-[0_2px_0_#881337] cursor-pointer flex items-center justify-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" /> Delete
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* =====================================================================
          5C. TAB: WORKSTATION INVENTORY TABLE
         ===================================================================== */}
      {activeBottomTab === 'WORKSTATIONS' && (
        <div className="bg-white p-5 sm:p-6 rounded-3xl border-2 border-slate-300 shadow-[0_7px_0_#cbd5e1] space-y-4">
          <div className="overflow-x-auto rounded-2xl border-2 border-slate-200">
            <table className="w-full text-left text-xs font-semibold">
              <thead className="bg-slate-900 text-cyan-300 font-mono font-black uppercase text-[10px]">
                <tr>
                  <th className="p-3.5">PC Tag</th>
                  <th className="p-3.5">Laboratory</th>
                  <th className="p-3.5">IP &amp; Specs</th>
                  <th className="p-3.5">Live Sync Status</th>
                  <th className="p-3.5">User / Note</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 bg-white">
                {filteredWorkstations.map((pc) => {
                  const avail = resolveAvailabilityState(pc);
                  return (
                    <tr
                      key={pc.id}
                      onClick={() => {
                        setSelectedPcCard(pc);
                        if (propSetSelectedAssetCard) propSetSelectedAssetCard(pc);
                      }}
                      className={`hover:bg-blue-50/60 cursor-pointer ${
                        selectedPcCard?.id === pc.id ? 'bg-blue-50/80' : ''
                      }`}
                    >
                      <td className="p-3.5 font-mono font-black text-slate-900">{pc.id}</td>
                      <td className="p-3.5 font-extrabold text-blue-900">{pc.lab}</td>
                      <td className="p-3.5">
                        <span className="font-mono text-slate-600 block">{pc.ip}</span>
                        <span className="text-[10.5px] text-slate-500">{pc.cpu} / {pc.ram}</span>
                      </td>
                      <td className="p-3.5" onClick={(e) => e.stopPropagation()}>
                        <select
                          value={avail}
                          onChange={(e) =>
                            void handleSetWorkstationAvailability(pc, e.target.value as AvailabilityState)
                          }
                          className={`px-3 py-1 rounded-xl font-mono font-black text-[10px] border cursor-pointer outline-none ${
                            avail === 'Available'
                              ? 'bg-emerald-500 text-white border-emerald-600'
                              : avail === 'In Use'
                              ? 'bg-blue-600 text-white border-blue-700'
                              : avail === 'Maintenance'
                              ? 'bg-amber-500 text-slate-950 border-amber-600'
                              : 'bg-rose-600 text-white border-rose-700'
                          }`}
                        >
                          <option value="Available" className="bg-slate-900 text-emerald-300">AVAILABLE</option>
                          <option value="In Use" className="bg-slate-900 text-sky-300">IN USE</option>
                          <option value="Maintenance" className="bg-slate-900 text-amber-300">MAINTENANCE</option>
                          <option value="Offline" className="bg-slate-900 text-rose-300">OFFLINE</option>
                        </select>
                      </td>
                      <td className="p-3.5">
                        <span className="font-bold text-slate-800 block">{pc.activeUser}</span>
                        {pc.adminNote && <span className="text-[10px] font-mono text-slate-400">{pc.adminNote}</span>}
                      </td>
                      <td className="p-3.5 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (onDrilldown) {
                                onDrilldown(`Workstation ${pc.id} (${pc.lab}): ${avail}`);
                              } else {
                                setInspectingAsset(pc);
                              }
                            }}
                            className="px-2.5 py-1.5 bg-slate-900 text-cyan-300 rounded-xl font-black text-[10.5px] cursor-pointer"
                          >
                            Inspect
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenEditModal(pc)}
                            className="px-2.5 py-1.5 bg-blue-600 text-white rounded-xl font-black text-[10.5px] cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingAssetId(pc.id)}
                            className="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white rounded-xl border border-rose-200 font-black text-[10.5px] cursor-pointer"
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =====================================================================
          5D. TAB: SCHEDULED MAINTENANCE WORK ORDERS
         ===================================================================== */}
      {activeBottomTab === 'MAINTENANCE' && (
        <div className="bg-white p-5 sm:p-6 rounded-3xl border-2 border-slate-300 shadow-[0_7px_0_#cbd5e1] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-slate-100 pb-4">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-black">
              {['ALL', 'PREVENTIVE', 'HARDWARE', 'SOFTWARE', 'CLEANING', 'INSPECTION'].map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`px-3 py-1.5 rounded-xl cursor-pointer ${
                    categoryFilter === cat
                      ? 'bg-blue-600 text-white shadow-[0_3px_0_#1e3a8a]'
                      : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-1.5 bg-slate-100 border-2 border-slate-300 rounded-xl text-xs font-black text-slate-800 outline-none cursor-pointer"
            >
              <option value="ALL">All Status</option>
              <option value="PENDING">Pending</option>
              <option value="IN_PROGRESS">In Progress</option>
              <option value="COMPLETED">Completed</option>
            </select>
          </div>

          <div className="overflow-x-auto rounded-2xl border-2 border-slate-200">
            <table className="w-full text-left text-xs font-semibold">
              <thead className="bg-slate-900 font-mono font-black uppercase text-[10px] text-cyan-300">
                <tr>
                  <th className="p-3.5">Task ID</th>
                  <th className="p-3.5">Title &amp; Category</th>
                  <th className="p-3.5">Laboratory &amp; PC Range</th>
                  <th className="p-3.5">Date</th>
                  <th className="p-3.5 text-right">Cost</th>
                  <th className="p-3.5 text-center">Status</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredTasks.length > 0 ? (
                  filteredTasks.map((t) => (
                    <tr key={t.id} className="hover:bg-blue-50/50">
                      <td className="p-3.5 font-mono font-black text-blue-700">{t.id}</td>
                      <td className="p-3.5">
                        <div className="font-black text-slate-900">{t.title}</div>
                        <span className="text-[10px] font-mono text-slate-500">{t.category}</span>
                      </td>
                      <td className="p-3.5">
                        <div className="font-extrabold text-slate-900">{t.lab}</div>
                        <span className="font-mono text-[11px] font-black text-amber-700">
                          Locked: {t.pcRange}
                        </span>
                      </td>
                      <td className="p-3.5 font-mono text-slate-600">{t.scheduledDate}</td>
                      <td className="p-3.5 text-right font-mono font-black">{formatPeso(t.cost)}</td>
                      <td className="p-3.5 text-center">
                        <span
                          className={`px-2.5 py-1 rounded-xl font-mono text-[10px] font-black ${
                            t.status === 'COMPLETED'
                              ? 'bg-emerald-500 text-white'
                              : t.status === 'IN_PROGRESS'
                              ? 'bg-amber-500 text-slate-950'
                              : 'bg-blue-600 text-white'
                          }`}
                        >
                          {t.status}
                        </span>
                      </td>
                      <td className="p-3.5 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setInspectingTask(t)}
                            className="p-1.5 bg-slate-100 hover:bg-indigo-600 text-slate-700 hover:text-white rounded-xl border border-slate-300 cursor-pointer"
                            title="Inspect"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingTask(t)}
                            className="p-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl cursor-pointer"
                            title="Edit"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleStatus(t)}
                            className="p-1.5 bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white rounded-xl border border-emerald-200 cursor-pointer"
                            title="Complete / Reopen (Auto-Unlocks PCs)"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingTaskId(t.id)}
                            className="p-1.5 bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white rounded-xl border border-rose-200 cursor-pointer"
                            title="Delete"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-slate-400 font-bold">
                      No maintenance work orders yet. Click &quot;Add Maintenance Task&quot; above to schedule one.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =====================================================================
          6. MODALS
         ===================================================================== */}

      {/* MODAL A: ADMIN RESERVATION REQUEST DECISION INSPECTOR */}
      {inspectingRequest && (() => {
        const labStats = getLabPcSummary(inspectingRequest.labRoom);
        return (
          <div className="fixed inset-0 z-[100] bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white rounded-3xl p-6 w-full max-w-lg max-h-[92vh] overflow-y-auto border-2 border-amber-400 shadow-[0_12px_0_#78350f,0_25px_50px_rgba(0,0,0,0.55)] space-y-4">
              <div className="flex justify-between items-center border-b border-slate-200 pb-3">
                <div className="flex items-center gap-2">
                  <Bell className="w-5 h-5 text-amber-600" />
                  <h3 className="text-base font-black text-slate-900">
                    Instructor Reservation Request
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectingRequest(null)}
                  className="text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-4 rounded-2xl bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 text-white border border-blue-400/40 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <h4 className="text-sm font-black text-white">{inspectingRequest.title}</h4>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono font-black shrink-0 ${getResBadgeCls(
                      inspectingRequest.status
                    )}`}
                  >
                    {inspectingRequest.status}
                  </span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">{inspectingRequest.purpose}</p>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                  <span className="text-[10px] text-slate-400 font-mono uppercase block">Instructor</span>
                  <strong className="text-slate-900 font-black">{inspectingRequest.reservedBy}</strong>
                </div>
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                  <span className="text-[10px] text-slate-400 font-mono uppercase block">Laboratory</span>
                  <strong className="text-blue-700 font-black">{inspectingRequest.labRoom}</strong>
                </div>
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                  <span className="text-[10px] text-slate-400 font-mono uppercase block">Date &amp; Time</span>
                  <strong className="font-mono text-slate-900 font-black">
                    {inspectingRequest.date} • {inspectingRequest.startTime} - {inspectingRequest.endTime}
                  </strong>
                </div>
                <div className="p-3 bg-emerald-50 rounded-xl border border-emerald-200">
                  <span className="text-[10px] text-emerald-700 font-mono uppercase block">Live PC Readiness</span>
                  <strong className="font-mono text-emerald-800 font-black">
                    {labStats.available}/{labStats.total} Free (Req: {inspectingRequest.pcsReserved})
                  </strong>
                </div>
              </div>

              <div className="text-xs font-bold text-slate-700">
                <label className="block mb-1">Admin Response Note (Sent to Instructor &amp; Student)</label>
                <input
                  type="text"
                  placeholder="e.g. Approved — all PCs ready, or Under Maintenance until 2 PM..."
                  value={decisionNote}
                  onChange={(e) => setDecisionNote(e.target.value)}
                  className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl text-slate-900 outline-none focus:border-blue-600"
                />
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-200">
                <span className="text-[10px] font-mono font-black text-slate-500 uppercase block">
                  Select Admin Action (Auto-Notifies Instructor &amp; Updates Lab Status)
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void handleAdminReservationDecision(inspectingRequest, 'APPROVE')}
                    className="py-2.5 px-3 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-black shadow-[0_4px_0_#064e3b] cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <CheckCircle2 className="w-4 h-4" /> Approve Booking
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleAdminReservationDecision(inspectingRequest, 'SET_LAB_AVAILABLE')}
                    className="py-2.5 px-3 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-black shadow-[0_4px_0_#1e3a8a] cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <Monitor className="w-4 h-4" /> Set Lab Available &amp; Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleAdminReservationDecision(inspectingRequest, 'UNDER_MAINTENANCE')}
                    className="py-2.5 px-3 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl text-xs font-black shadow-[0_4px_0_#78350f] cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <Wrench className="w-4 h-4" /> Under Maintenance (Lock PCs)
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleAdminReservationDecision(inspectingRequest, 'SET_LAB_OFFLINE')}
                    className="py-2.5 px-3 bg-slate-900 hover:bg-slate-800 text-rose-300 rounded-xl text-xs font-black shadow-[0_4px_0_#020617] cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <PowerOff className="w-4 h-4" /> Set Lab Offline
                  </button>
                </div>

                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleAdminReservationDecision(inspectingRequest, 'REJECT')}
                    className="flex-1 py-2.5 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-black shadow-[0_4px_0_#881337] cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <XCircle className="w-4 h-4" /> Reject Request
                  </button>
                  <button
                    type="button"
                    onClick={() => setInspectingRequest(null)}
                    className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-black cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* MODAL B: ADD MAINTENANCE TASK */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 w-full max-w-md max-h-[90vh] overflow-y-auto shadow-[0_12px_0_#1e3a8a,0_25px_50px_rgba(0,0,0,0.5)] space-y-4 border-2 border-blue-400">
            <div className="flex justify-between items-center border-b border-slate-200 pb-3">
              <h4 className="text-base font-black text-slate-900 flex items-center gap-2">
                <Plus className="w-4 h-4 text-blue-600" />
                <span>Add Preventive Maintenance Task</span>
              </h4>
              <button type="button" onClick={() => setIsAddModalOpen(false)} className="cursor-pointer text-slate-400">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 rounded-2xl bg-amber-50 border border-amber-300 text-[11px] font-bold text-amber-900">
              All PCs inside the range (e.g. <strong>PC-001</strong>, <strong>PC-001 to PC-005</strong>, or <strong>ALL</strong>) will automatically become <strong>Under Maintenance</strong> in Instructor Lab Availability and block Student QR check-in.
            </div>

            <form onSubmit={handleCreateTask} className="space-y-3 text-xs font-bold text-slate-700">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1">Laboratory</label>
                  <input
                    type="text"
                    list="mnt-lab-list"
                    value={newTask.lab}
                    onChange={(e) => setNewTask({ ...newTask, lab: e.target.value })}
                    className="w-full px-3 py-2.5 bg-slate-50 border-2 border-slate-300 rounded-xl outline-none focus:border-blue-600 font-bold"
                    required
                  />
                </div>
                <div>
                  <label className="block mb-1">PCs / Range to Lock</label>
                  <input
                    type="text"
                    list="workstation-node-datalist"
                    value={newTaskPcRange}
                    onChange={(e) => setNewTaskPcRange(e.target.value)}
                    placeholder="e.g. PC-001 or PC-001 to PC-008"
                    className="w-full px-3 py-2.5 bg-slate-50 border-2 border-slate-300 rounded-xl outline-none focus:border-blue-600 font-mono font-bold"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block mb-1">Maintenance Reason / Task Title</label>
                <input
                  type="text"
                  placeholder="e.g. Thermal Paste Replacement / Hardware Repair"
                  value={newTask.title}
                  onChange={(e) => setNewTask({ ...newTask, title: e.target.value })}
                  className="w-full px-3 py-2.5 bg-slate-50 border-2 border-slate-300 rounded-xl outline-none focus:border-blue-600"
                  required
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block mb-1">Category</label>
                  <select
                    value={newTask.category}
                    onChange={(e) =>
                      setNewTask({ ...newTask, category: e.target.value as MaintenanceTask['category'] })
                    }
                    className="w-full px-2 py-2 bg-slate-50 border-2 border-slate-300 rounded-xl font-bold"
                  >
                    <option value="PREVENTIVE">PREVENTIVE</option>
                    <option value="HARDWARE">HARDWARE</option>
                    <option value="SOFTWARE">SOFTWARE</option>
                    <option value="CLEANING">CLEANING</option>
                    <option value="INSPECTION">INSPECTION</option>
                  </select>
                </div>

                <div>
                  <label className="block mb-1">Date</label>
                  <input
                    type="date"
                    value={newTask.scheduledDate}
                    onChange={(e) => setNewTask({ ...newTask, scheduledDate: e.target.value })}
                    className="w-full px-2 py-2 bg-slate-50 border-2 border-slate-300 rounded-xl"
                    required
                  />
                </div>

                <div>
                  <label className="block mb-1">Cost (₱)</label>
                  <input
                    type="number"
                    value={newTask.cost}
                    onChange={(e) => setNewTask({ ...newTask, cost: Number(e.target.value) })}
                    className="w-full px-2 py-2 bg-slate-50 border-2 border-slate-300 rounded-xl"
                  />
                </div>
              </div>

              <div>
                <label className="block mb-1">Notes</label>
                <textarea
                  value={newTask.notes}
                  onChange={(e) => setNewTask({ ...newTask, notes: e.target.value })}
                  placeholder="Additional servicing details..."
                  className="w-full px-3 py-2 bg-slate-50 border-2 border-slate-300 rounded-xl h-16 resize-none outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 text-slate-700 font-bold rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-press-bevel px-5 py-2 bg-blue-600 text-white font-black rounded-xl cursor-pointer"
                >
                  Save &amp; Lock PCs
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL C: EDIT MAINTENANCE TASK */}
      {editingTask && (
        <div className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 w-full max-w-md max-h-[90vh] overflow-y-auto shadow-[0_12px_0_#1e3a8a,0_25px_50px_rgba(0,0,0,0.5)] space-y-4 border-2 border-blue-400">
            <div className="flex justify-between items-center border-b border-slate-200 pb-3">
              <h4 className="text-base font-black text-slate-900">Edit Task ({editingTask.id})</h4>
              <button type="button" onClick={() => setEditingTask(null)} className="cursor-pointer text-slate-400">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEditTask} className="space-y-3 text-xs font-bold text-slate-700">
              <div>
                <label className="block mb-1">Task Title</label>
                <input
                  type="text"
                  value={editingTask.title}
                  onChange={(e) => setEditingTask({ ...editingTask, title: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-50 border-2 border-slate-300 rounded-xl"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1">Laboratory</label>
                  <input
                    type="text"
                    list="mnt-lab-list"
                    value={editingTask.lab}
                    onChange={(e) => setEditingTask({ ...editingTask, lab: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border-2 border-slate-300 rounded-xl"
                    required
                  />
                </div>
                <div>
                  <label className="block mb-1">PC Range</label>
                  <input
                    type="text"
                    value={editingTask.pcRange}
                    onChange={(e) => setEditingTask({ ...editingTask, pcRange: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border-2 border-slate-300 rounded-xl font-mono"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block mb-1">Status</label>
                  <select
                    value={editingTask.status}
                    onChange={(e) => setEditingTask({ ...editingTask, status: e.target.value as any })}
                    className="w-full px-2 py-2 bg-slate-50 border-2 border-slate-300 rounded-xl"
                  >
                    <option value="PENDING">PENDING</option>
                    <option value="IN_PROGRESS">IN_PROGRESS</option>
                    <option value="COMPLETED">COMPLETED</option>
                  </select>
                </div>
                <div>
                  <label className="block mb-1">Date</label>
                  <input
                    type="date"
                    value={editingTask.scheduledDate}
                    onChange={(e) => setEditingTask({ ...editingTask, scheduledDate: e.target.value })}
                    className="w-full px-2 py-2 bg-slate-50 border-2 border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block mb-1">Cost (₱)</label>
                  <input
                    type="number"
                    value={editingTask.cost}
                    onChange={(e) => setEditingTask({ ...editingTask, cost: Number(e.target.value) })}
                    className="w-full px-2 py-2 bg-slate-50 border-2 border-slate-300 rounded-xl"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setEditingTask(null)}
                  className="px-4 py-2 bg-slate-100 text-slate-700 font-bold rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-press-bevel px-5 py-2 bg-blue-600 text-white font-black rounded-xl cursor-pointer"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL D: REGISTER NEW WORKSTATION ASSET */}
      {isRegisterAssetModalOpen && (
        <div className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white p-6 rounded-3xl shadow-[0_12px_0_#1e3a8a,0_25px_50px_rgba(0,0,0,0.5)] max-w-md w-full max-h-[90vh] overflow-y-auto space-y-4 border-2 border-blue-400">
            <div className="flex justify-between items-center border-b border-slate-200 pb-3">
              <h3 className="font-black text-slate-900 text-base flex items-center gap-2">
                <Monitor className="w-5 h-5 text-blue-600" />
                <span>Add / Register Workstation</span>
              </h3>
              <button type="button" onClick={() => setIsRegisterAssetModalOpen(false)} className="cursor-pointer text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleRegisterAsset} className="space-y-3 text-xs font-bold text-slate-700">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1">Workstation Tag</label>
                  <input
                    type="text"
                    placeholder="e.g. PC-027"
                    value={newAssetCode}
                    onChange={(e) => setNewAssetCode(e.target.value)}
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl font-mono font-black text-slate-900"
                    required
                  />
                </div>
                <div>
                  <label className="block mb-1">Laboratory Room</label>
                  <input
                    type="text"
                    list="mnt-lab-list"
                    value={newAssetLab}
                    onChange={(e) => setNewAssetLab(e.target.value)}
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl font-bold text-slate-900"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {(['Available', 'In Use', 'Maintenance', 'Offline'] as const).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setNewAssetAvailability(opt)}
                    className={`py-2 px-2.5 rounded-xl font-mono text-[10.5px] font-black border-2 cursor-pointer ${
                      newAssetAvailability === opt
                        ? 'bg-blue-600 text-white border-blue-700'
                        : 'bg-slate-50 text-slate-600 border-slate-200'
                    }`}
                  >
                    {opt}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1">CPU</label>
                  <input
                    type="text"
                    value={newAssetCpu}
                    onChange={(e) => setNewAssetCpu(e.target.value)}
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl"
                    required
                  />
                </div>
                <div>
                  <label className="block mb-1">RAM</label>
                  <input
                    type="text"
                    value={newAssetRam}
                    onChange={(e) => setNewAssetRam(e.target.value)}
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1">GPU / Storage</label>
                  <input
                    type="text"
                    value={newAssetStorage}
                    onChange={(e) => setNewAssetStorage(e.target.value)}
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl"
                    required
                  />
                </div>
                <div>
                  <label className="block mb-1">Static IP</label>
                  <input
                    type="text"
                    value={newAssetIp}
                    onChange={(e) => setNewAssetIp(e.target.value)}
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl font-mono"
                    required
                  />
                </div>
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsRegisterAssetModalOpen(false)}
                  className="w-1/2 py-2.5 bg-slate-100 text-slate-700 font-black rounded-2xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-press-bevel w-1/2 py-2.5 bg-blue-600 text-white font-black rounded-2xl cursor-pointer"
                >
                  Save &amp; Sync
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL E: EDIT WORKSTATION */}
      {editingAsset && (
        <div className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white p-6 rounded-3xl shadow-[0_12px_0_#1e3a8a,0_25px_50px_rgba(0,0,0,0.5)] max-w-md w-full max-h-[90vh] overflow-y-auto space-y-4 border-2 border-blue-400">
            <div className="flex justify-between items-center border-b border-slate-200 pb-3">
              <h3 className="font-black text-slate-900 text-base">Edit Workstation ({editingAsset.id})</h3>
              <button type="button" onClick={() => setEditingAsset(null)} className="cursor-pointer text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleUpdateAsset} className="space-y-3 text-xs font-bold">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 mb-1">PC Tag</label>
                  <input
                    type="text"
                    value={editNodeId}
                    onChange={(e) => setEditNodeId(e.target.value)}
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl font-mono font-black"
                    required
                  />
                </div>
                <div>
                  <label className="block text-slate-700 mb-1">Laboratory</label>
                  <input
                    type="text"
                    list="mnt-lab-list"
                    value={editLab}
                    onChange={(e) => setEditLab(e.target.value)}
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {(['Available', 'In Use', 'Maintenance', 'Offline'] as const).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setEditAvailability(opt)}
                    className={`py-2 px-2.5 rounded-xl font-mono text-[10.5px] font-black border-2 cursor-pointer ${
                      editAvailability === opt
                        ? 'bg-blue-600 text-white border-blue-700'
                        : 'bg-slate-50 text-slate-600 border-slate-200'
                    }`}
                  >
                    {opt}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 mb-1">Active User</label>
                  <input
                    type="text"
                    value={editActiveUser}
                    onChange={(e) => setEditActiveUser(e.target.value)}
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 mb-1">IP Address</label>
                  <input
                    type="text"
                    value={editIp}
                    onChange={(e) => setEditIp(e.target.value)}
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl font-mono"
                  />
                </div>
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingAsset(null)}
                  className="w-1/2 py-2.5 bg-slate-100 text-slate-700 font-black rounded-2xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-press-bevel w-1/2 py-2.5 bg-blue-600 text-white font-black rounded-2xl cursor-pointer"
                >
                  Save &amp; Sync
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL F: INSPECT TASK OR WORKSTATION */}
      {(inspectingTask || inspectingAsset) && (
        <div className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 w-full max-w-sm shadow-[0_12px_0_#1e3a8a,0_25px_50px_rgba(0,0,0,0.5)] border-2 border-blue-400 space-y-4">
            <div className="flex justify-between items-center border-b border-slate-200 pb-3">
              <h4 className="text-base font-black text-slate-900">
                {inspectingTask ? `Task (${inspectingTask.id})` : `Workstation (${inspectingAsset?.id})`}
              </h4>
              <button
                type="button"
                onClick={() => {
                  setInspectingTask(null);
                  setInspectingAsset(null);
                }}
                className="cursor-pointer text-slate-400"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {inspectingTask ? (
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 text-xs space-y-2">
                <div className="flex justify-between"><span className="text-slate-400">Title:</span><strong>{inspectingTask.title}</strong></div>
                <div className="flex justify-between"><span className="text-slate-400">Lab:</span><strong className="text-blue-700">{inspectingTask.lab}</strong></div>
                <div className="flex justify-between"><span className="text-slate-400">Locked PCs:</span><strong className="font-mono text-amber-700">{inspectingTask.pcRange}</strong></div>
                <div className="flex justify-between"><span className="text-slate-400">Date:</span><strong className="font-mono">{inspectingTask.scheduledDate}</strong></div>
                <div className="flex justify-between"><span className="text-slate-400">Cost:</span><strong className="text-emerald-600">{formatPeso(inspectingTask.cost)}</strong></div>
              </div>
            ) : inspectingAsset ? (
              <div className="space-y-3">
                <div className="bg-slate-900 p-3 rounded-2xl flex items-center justify-center">
                  <IsometricDesktopRig
                    status={inspectingAsset.status}
                    availabilityStatus={resolveAvailabilityState(inspectingAsset)}
                    code={inspectingAsset.id}
                    size="lg"
                  />
                </div>
                <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 text-xs space-y-1.5">
                  <div className="flex justify-between"><span className="text-slate-400">Status:</span><strong className="text-emerald-600 font-mono">{resolveAvailabilityState(inspectingAsset)}</strong></div>
                  <div className="flex justify-between"><span className="text-slate-400">Lab:</span><strong className="text-blue-600">{inspectingAsset.lab}</strong></div>
                  <div className="flex justify-between"><span className="text-slate-400">IP:</span><strong className="font-mono">{inspectingAsset.ip}</strong></div>
                  <div className="flex justify-between"><span className="text-slate-400">Specs:</span><strong>{inspectingAsset.cpu} / {inspectingAsset.ram}</strong></div>
                </div>
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => {
                setInspectingTask(null);
                setInspectingAsset(null);
              }}
              className="w-full bg-slate-900 text-white font-black py-2.5 rounded-2xl text-xs cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* MODAL G: DELETE CONFIRMATIONS */}
      {(deletingTaskId || deletingAssetId) && (
        <div className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 max-w-sm w-full space-y-4 text-center shadow-[0_10px_0_#9f1239,0_25px_50px_rgba(0,0,0,0.5)] border-2 border-rose-400">
            <div className="w-12 h-12 bg-rose-50 text-rose-600 rounded-2xl flex items-center justify-center mx-auto border border-rose-200">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <div>
              <h4 className="font-black text-slate-900 text-base">
                {deletingTaskId ? `Delete Task ${deletingTaskId}?` : `Delete Workstation ${deletingAssetId}?`}
              </h4>
              <p className="text-xs text-slate-500 mt-1">
                {deletingTaskId
                  ? 'Deleting this task will automatically unlock any workstations covered by it.'
                  : 'This removes the workstation from both Admin Fleet and Instructor Lab Availability.'}
              </p>
            </div>
            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setDeletingTaskId(null);
                  setDeletingAssetId(null);
                }}
                className="flex-1 py-2.5 bg-slate-100 text-slate-700 font-bold text-xs rounded-2xl cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (deletingTaskId) void handleDeleteTask(deletingTaskId);
                  else void handleDeleteAssetConfirm();
                }}
                className="flex-1 py-2.5 bg-rose-600 text-white font-black text-xs rounded-2xl shadow-[0_4px_0_#881337] cursor-pointer"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL H: PRINT QR TAGS */}
      {isQrModalOpenLocal && (
        <div className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 max-w-lg w-full max-h-[90vh] overflow-y-auto space-y-4 shadow-[0_12px_0_#1e3a8a,0_25px_50px_rgba(0,0,0,0.5)] border-2 border-blue-400">
            <div className="flex justify-between items-center border-b border-slate-200 pb-3">
              <h4 className="text-base font-black text-slate-900 flex items-center gap-2">
                <QrCode className="w-5 h-5 text-blue-600" />
                <span>Workstation QR Tags ({localWorkstations.length})</span>
              </h4>
              <button type="button" onClick={() => setIsQrModalOpenLocal(false)} className="cursor-pointer text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-3 max-h-72 overflow-y-auto p-1">
              {localWorkstations.map((pc) => (
                <div key={pc.id} className="p-3 rounded-2xl border-2 border-slate-200 text-center space-y-1 bg-slate-50">
                  <QrCode className="w-10 h-10 text-slate-900 mx-auto" />
                  <p className="text-xs font-mono font-black text-blue-700">{pc.id}</p>
                  <p className="text-[10px] font-bold text-slate-500">{pc.lab.split('(')[0].trim()}</p>
                </div>
              ))}
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setIsQrModalOpenLocal(false)}
                className="w-1/2 py-2.5 bg-slate-100 text-slate-700 font-black rounded-2xl text-xs cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  window.print();
                  setIsQrModalOpenLocal(false);
                }}
                className="btn-press-bevel w-1/2 py-2.5 bg-blue-600 text-white font-black rounded-2xl text-xs cursor-pointer flex items-center justify-center gap-1.5"
              >
                <Printer className="w-4 h-4" /> Print
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default MaintenanceView;