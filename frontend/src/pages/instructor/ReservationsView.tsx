import apiClient from '@/lib/api-client';
import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import {
  Calendar as CalendarIcon, Clock, MapPin, User, CheckCircle2,
  Plus, Trash2, Edit3, X, ChevronLeft, ChevronRight, ChevronDown,
  Sparkles, Grid, List, RefreshCw, Monitor, Download,
  Lock, Unlock, Wrench, AlertTriangle, Eye, Bell, Send, ShieldCheck, Search
} from 'lucide-react';

export type ReservationStatus =
  | 'Pending'
  | 'Approved'
  | 'In Progress'
  | 'Rejected'
  | 'Under Maintenance';

export interface ReservationItem {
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

export interface ReservationsViewProps {
  campusName?: string;
  onTriggerNotification?: (msg: string) => void;
}

interface DynamicLabSummary {
  id: string;
  labName: string;
  shortName: string;
  totalPcs: number;
  availablePcs: number;
  inUsePcs: number;
  maintenancePcs: number;
  offlinePcs: number;
  labCondition: 'Ready' | 'In Session' | 'Under Maintenance' | 'Offline';
}

// Shared Sync Keys (Aligned 1:1 with Admin MaintenanceView, LabAvailabilityView, NotificationBell & StudentPortal)
const SHARED_RESERVATIONS_KEY = 'labtrack_reservations_shared_v4';
const SHARED_WORKSTATIONS_KEY = 'labtrack_workstations_v4';
const SHARED_MAINT_TASKS_KEY = 'labtrack_admin_maint_tasks_v4';
const CROSS_NOTIF_KEY = 'labtrack_cross_notifications_v1';
const REALTIME_CHANNEL_NAME = 'labtrack_realtime_bus';

const DEFAULT_FALLBACK_LABS = [
  { id: 'LAB-101', labName: 'ComLab 1 (Networking & ICT)', capacity: 6 },
  { id: 'LAB-102', labName: 'ComLab 2 (Multimedia & Graphics)', capacity: 6 },
  { id: 'LAB-103', labName: 'ComLab 3 (AI & Software Eng)', capacity: 6 }
];

const getTodayIsoDate = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const formatReadableDate = (iso: string): string => {
  const parts = (iso || '').split('-').map(Number);
  if (parts.length !== 3 || !parts[0]) return iso;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return d.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  });
};

const parsePcNumber = (val: string): number | null => {
  const m = String(val || '').match(/\d+/);
  return m ? parseInt(m[0], 10) : null;
};

const labsMatch = (labA: string, labB: string): boolean => {
  const a = String(labA || '').split('(')[0].trim().toLowerCase();
  const b = String(labB || '').split('(')[0].trim().toLowerCase();
  if (!a || !b || a === 'all' || b === 'all' || a === 'all labs' || b === 'all labs') return true;
  return a.includes(b) || b.includes(a);
};

const doesPcMatchMaintenanceTask = (
  pcNumber: string,
  nodeLab: string,
  taskPcRange: string,
  taskLab: string
): boolean => {
  if (!labsMatch(nodeLab, taskLab)) return false;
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

const parseTimeToMinutes = (timeStr: string): number => {
  if (!timeStr) return 480;
  const clean = timeStr.trim().toUpperCase();
  const parts = clean.split(/\s+/);
  const [hStr, mStr] = (parts[0] || '08:00').split(':');
  let h = parseInt(hStr, 10);
  if (isNaN(h)) h = 8;
  const m = parseInt(mStr, 10) || 0;
  const period = parts[1] || 'AM';
  if (period === 'PM' && h !== 12) h += 12;
  if (period === 'AM' && h === 12) h = 0;
  return h * 60 + m;
};

const parseTimeTo24 = (timeStr: string): string => {
  const parts = timeStr.trim().split(/\s+/);
  const timePart = parts[0];
  const period = (parts[1] || 'AM').toUpperCase();
  const [h, m] = timePart.split(':').map(Number);
  let hour24 = isNaN(h) ? 8 : h;
  if (period === 'PM' && hour24 !== 12) hour24 += 12;
  if (period === 'AM' && hour24 === 12) hour24 = 0;
  return `${String(hour24).padStart(2, '0')}:${String(m || 0).padStart(2, '0')}:00`;
};

const suggestNextSlotForLab = (
  labName: string,
  dateIso: string,
  existing: ReservationItem[]
): { startTime: string; endTime: string } => {
  const slots = [
    { startTime: '08:00 AM', endTime: '10:00 AM' },
    { startTime: '10:00 AM', endTime: '12:00 PM' },
    { startTime: '01:00 PM', endTime: '03:00 PM' },
    { startTime: '03:00 PM', endTime: '05:00 PM' }
  ];
  const dayRes = existing.filter(
    (r) => r.date === dateIso && r.status !== 'Rejected' && labsMatch(r.labRoom, labName)
  );
  for (const s of slots) {
    const sMin = parseTimeToMinutes(s.startTime);
    const eMin = parseTimeToMinutes(s.endTime);
    const overlaps = dayRes.some((r) => {
      const rS = parseTimeToMinutes(r.startTime);
      const rE = parseTimeToMinutes(r.endTime);
      return sMin < rE && eMin > rS;
    });
    if (!overlaps) return s;
  }
  return slots[0];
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

// ============================================================================
// DUAL LABORATORY ROOM COMBOBOX (TYPE CUSTOM ROOM OR SELECT LIVE ADMIN LAB)
// ============================================================================
const DualLabRoomPicker: React.FC<{
  value: string;
  onChange: (val: string, matchedLab?: DynamicLabSummary) => void;
  labs: DynamicLabSummary[];
  placeholder?: string;
}> = ({ value, onChange, labs, placeholder = 'Type or choose a laboratory room...' }) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const filteredLabs = useMemo(() => {
    const q = value.trim().toLowerCase();
    if (!q) return labs;
    const exactExists = labs.some((l) => l.labName.toLowerCase() === q);
    if (exactExists) return labs;
    return labs.filter(
      (l) => l.labName.toLowerCase().includes(q) || l.shortName.toLowerCase().includes(q)
    );
  }, [labs, value]);

  const isCustomTyped =
    value.trim().length > 0 &&
    !labs.some((l) => l.labName.toLowerCase() === value.trim().toLowerCase());

  return (
    <div className="relative" ref={containerRef}>
      <div className="relative">
        <MapPin className="w-3.5 h-3.5 text-blue-600 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={value}
          onFocus={() => setIsOpen(true)}
          onChange={(e) => {
            const nextVal = e.target.value;
            const exact = labs.find((l) => l.labName.toLowerCase() === nextVal.trim().toLowerCase());
            onChange(nextVal, exact);
            setIsOpen(true);
          }}
          placeholder={placeholder}
          className="w-full bg-slate-50 pl-8 pr-9 py-2.5 rounded-xl border-2 border-slate-300 text-slate-900 font-bold text-xs focus:border-blue-600 focus:bg-white outline-none transition"
          required
        />
        <button
          type="button"
          onClick={() => setIsOpen((prev) => !prev)}
          title="Toggle laboratory options"
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 cursor-pointer transition"
        >
          <ChevronDown className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </button>
      </div>

      {isOpen && (
        <div className="absolute left-0 right-0 top-full mt-1.5 z-40 bg-white rounded-2xl border-2 border-blue-400 shadow-[0_12px_28px_rgba(15,23,42,0.22)] max-h-52 overflow-y-auto divide-y divide-slate-100">
          <div className="px-3 py-1.5 bg-slate-50 text-[9.5px] font-mono font-black text-slate-500 uppercase flex items-center justify-between">
            <span>Select Registered Lab or Type Custom</span>
            <span className="text-blue-600">{labs.length} Synced</span>
          </div>

          {filteredLabs.map((lab) => {
            const isSelected = value.trim().toLowerCase() === lab.labName.toLowerCase();
            return (
              <button
                key={lab.id}
                type="button"
                onClick={() => {
                  onChange(lab.labName, lab);
                  setIsOpen(false);
                }}
                className={`w-full text-left px-3 py-2.5 flex items-center justify-between gap-2 transition cursor-pointer ${
                  isSelected ? 'bg-blue-50 text-blue-950' : 'hover:bg-slate-50 text-slate-800'
                }`}
              >
                <div className="min-w-0">
                  <p className="text-xs font-black truncate">{lab.labName}</p>
                  <span className="text-[10px] font-mono text-slate-500">
                    {lab.availablePcs}/{lab.totalPcs} PCs Free
                    {lab.maintenancePcs > 0 ? ` • ${lab.maintenancePcs} Maint` : ''}
                  </span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-[9px] font-mono font-black shrink-0 ${
                    lab.labCondition === 'Under Maintenance'
                      ? 'bg-amber-100 text-amber-800 border border-amber-300'
                      : lab.labCondition === 'Offline'
                      ? 'bg-rose-100 text-rose-700 border border-rose-300'
                      : lab.labCondition === 'In Session'
                      ? 'bg-sky-100 text-sky-800 border border-sky-300'
                      : 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                  }`}
                >
                  {lab.labCondition}
                </span>
              </button>
            );
          })}

          {isCustomTyped && (
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="w-full text-left px-3 py-2.5 bg-blue-50/60 hover:bg-blue-100/70 text-blue-900 flex items-center justify-between gap-2 cursor-pointer transition"
            >
              <div className="min-w-0">
                <span className="text-[9.5px] font-mono font-black uppercase text-blue-600 block">
                  Custom Laboratory Room
                </span>
                <span className="text-xs font-black truncate block">Use &ldquo;{value.trim()}&rdquo;</span>
              </div>
              <span className="px-2 py-0.5 rounded-md bg-blue-600 text-white font-mono text-[9px] font-black shrink-0">
                CUSTOM
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};

// ============================================================================
// LEVITATING 3D ISOMETRIC INSTRUCTOR SCHEDULER RIG
// ============================================================================
const IsometricReservationRig: React.FC<{ activeCount: number }> = ({ activeCount }) => (
  <div className="w-22 h-18 shrink-0 relative flex items-center justify-center">
    <div
      className="absolute inset-1 rounded-full blur-lg opacity-45 pointer-events-none res-glow-breathe"
      style={{ background: 'radial-gradient(circle, #38bdf8 0%, transparent 72%)' }}
    />
    <svg
      viewBox="0 0 140 118"
      className="w-full h-full res-rig-float drop-shadow-[0_12px_16px_rgba(15,23,42,0.65)] relative z-10"
    >
      <defs>
        <linearGradient id="blueResCoreGrad3D" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#60a5fa" stopOpacity="0.98" />
          <stop offset="55%" stopColor="#2563eb" stopOpacity="0.94" />
          <stop offset="100%" stopColor="#0f172a" stopOpacity="0.98" />
        </linearGradient>
      </defs>

      <polygon points="70,106 8,82 70,56 132,82" fill="#1e293b" stroke="#60a5fa" strokeWidth="1.7" />
      <polygon points="8,82 70,106 70,115 8,90" fill="#0f172a" />
      <polygon points="132,82 70,106 70,115 132,90" fill="#020617" />

      <polyline
        points="40,82 70,94 104,78"
        fill="none"
        stroke="#38bdf8"
        strokeWidth="1.6"
        strokeDasharray="4 3"
        className="res-circuit-flow"
      />

      <g>
        <polygon points="96,18 116,10 131,16 111,24" fill="#334155" stroke="#93c5fd" strokeWidth="0.9" />
        <polygon points="96,18 111,24 111,75 96,69" fill="#0f172a" stroke="#60a5fa" strokeWidth="1.3" />
        <polygon points="111,24 131,16 131,67 111,75" fill="#1e293b" stroke="#3b82f6" strokeWidth="1.1" />

        <g className="res-fan-spin" style={{ transformOrigin: '103.5px 37px' }}>
          <circle cx="103.5" cy="37" r="4.8" fill="none" stroke="#93c5fd" strokeWidth="1.5" strokeDasharray="3 2" />
          <line x1="103.5" y1="33" x2="103.5" y2="41" stroke="#93c5fd" strokeWidth="1.2" />
          <line x1="99.5" y1="37" x2="107.5" y2="37" stroke="#93c5fd" strokeWidth="1.2" />
        </g>

        <g className="res-fan-spin" style={{ transformOrigin: '103.5px 55px', animationDuration: '4.2s' }}>
          <circle cx="103.5" cy="55" r="4.8" fill="none" stroke="#34d399" strokeWidth="1.5" strokeDasharray="3 2" />
          <line x1="103.5" y1="51" x2="103.5" y2="59" stroke="#34d399" strokeWidth="1.2" />
          <line x1="99.5" y1="55" x2="107.5" y2="55" stroke="#34d399" strokeWidth="1.2" />
        </g>

        <line x1="121" y1="24" x2="121" y2="65" stroke="#60a5fa" strokeWidth="2.4" strokeLinecap="round" />
        <circle cx="121" cy="21" r="2.1" fill="#ffffff" className="animate-ping" />
        <circle cx="121" cy="21" r="2.1" fill="#ffffff" />
      </g>

      <g>
        <polygon points="50,79 68,72 78,76 60,83" fill="#475569" />
        <polygon points="58,58 65,56 65,77 58,79" fill="#334155" />
        <polygon points="20,20 84,6 89,9 25,23" fill="#64748b" />
        <polygon points="84,6 89,9 89,53 84,50" fill="#1e293b" />
        <polygon points="20,20 84,6 84,51 20,65" fill="#0f172a" stroke="#bfdbfe" strokeWidth="1.5" />
        <polygon points="23,23 81,10 81,48 23,61" fill="url(#blueResCoreGrad3D)" />
        <line x1="28" y1="28" x2="54" y2="22" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" />
        <line x1="28" y1="34" x2="70" y2="25" stroke="#dbeafe" strokeWidth="1.6" strokeOpacity="0.9" strokeLinecap="round" />
        <line x1="28" y1="40" x2="60" y2="33" stroke="#34d399" strokeWidth="1.8" strokeLinecap="round" />
        <text
          x="52"
          y="50"
          textAnchor="middle"
          fill="#ffffff"
          fontSize="8.5"
          fontWeight="900"
          fontFamily="monospace"
          transform="skewY(-12)"
        >
          {activeCount} SCHED
        </text>
      </g>

      <polygon points="30,83 74,68 82,73 38,88" fill="#0f172a" stroke="#60a5fa" strokeWidth="1.1" />
      <line x1="35" y1="83" x2="73" y2="70" stroke="#dbeafe" strokeWidth="1.6" strokeDasharray="3 2" />
      <ellipse cx="90" cy="74" rx="4.5" ry="3" fill="#0f172a" stroke="#34d399" strokeWidth="1.1" />
    </svg>
  </div>
);

export const ReservationsView: React.FC<ReservationsViewProps> = ({
  campusName = 'JRMSU Dapitan Main Campus',
  onTriggerNotification
}) => {
  const activeCampus = campusName || 'JRMSU Dapitan Main Campus';

  // Active Instructor Identity from Session
  const currentInstructor = useMemo(() => {
    try {
      const raw = sessionStorage.getItem('labtrack_user');
      if (raw) {
        const u = JSON.parse(raw);
        const full = `${u.firstName || ''} ${u.lastName || ''}`.trim();
        return {
          name: String(u.fullName || full || u.name || u.email || 'Faculty Instructor').trim(),
          email: String(u.email || 'instructor@jrmsu.edu.ph').trim().toLowerCase()
        };
      }
    } catch {}
    return { name: 'Faculty Instructor', email: 'instructor@jrmsu.edu.ph' };
  }, []);

  // Right Box View Mode: Calendar vs View My Reservations
  const [rightPanelMode, setRightPanelMode] = useState<'calendar' | 'my_reservations'>('calendar');
  const [calendarRefDate, setCalendarRefDate] = useState<Date>(() => new Date());
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayIsoDate());
  const [statusQuickFilter, setStatusQuickFilter] = useState<'All' | ReservationStatus>('All');
  const [myResSearch, setMyResSearch] = useState<string>('');

  // Toast & Live Admin Decision Popup Banner
  const [liveToast, setLiveToast] = useState<string | null>(null);
  const [adminUpdateBanner, setAdminUpdateBanner] = useState<string | null>(null);
  const [isLoadingData, setIsLoadingData] = useState<boolean>(false);

  // Modals
  const [isAddModalOpen, setIsAddModalOpen] = useState<boolean>(false);
  const [isLockedCardModal, setIsLockedCardModal] = useState<boolean>(false);
  const [inspectReservation, setInspectReservation] = useState<ReservationItem | null>(null);
  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [reservationToDelete, setReservationToDelete] = useState<ReservationItem | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Reservation Form States
  const [newTitle, setNewTitle] = useState<string>('');
  const [newLabRoom, setNewLabRoom] = useState<string>('ComLab 1 (Networking & ICT)');
  const [newDate, setNewDate] = useState<string>(getTodayIsoDate());
  const [newStartTime, setNewStartTime] = useState<string>('08:00 AM');
  const [newEndTime, setNewEndTime] = useState<string>('10:00 AM');
  const [newPurpose, setNewPurpose] = useState<string>('');
  const [newPcsReserved, setNewPcsReserved] = useState<number>(6);

  // Dynamic Workstations, Preventive Maintenance Tasks & Labs (Synced 1:1 with Admin MaintenanceView)
  const [adminWorkstations, setAdminWorkstations] = useState<any[]>(() => {
    try {
      const saved = localStorage.getItem(SHARED_WORKSTATIONS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return [];
  });

  const [adminMaintTasks, setAdminMaintTasks] = useState<any[]>(() => {
    try {
      const saved = localStorage.getItem(SHARED_MAINT_TASKS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed.filter((t: any) => t && t.status !== 'COMPLETED');
      }
    } catch {}
    return [];
  });

  const [apiLabs, setApiLabs] = useState<any[]>(DEFAULT_FALLBACK_LABS);

  // Unified Reservations State (Shared with Admin MaintenanceView + PostgreSQL API)
  const [reservations, setReservations] = useState<ReservationItem[]>(() => {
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

  const prevStatusMapRef = useRef({} as Record<string, ReservationStatus>);

  const triggerToast = useCallback(
    (msg: string) => {
      setLiveToast(msg);
      setTimeout(() => setLiveToast(null), 3800);
      if (onTriggerNotification) onTriggerNotification(msg);
    },
    [onTriggerNotification]
  );

  const saveReservationsShared = useCallback((next: ReservationItem[], emitBus = true) => {
    try {
      localStorage.setItem(SHARED_RESERVATIONS_KEY, JSON.stringify(next));
      localStorage.setItem('labtrack_reservations_v3', JSON.stringify(next));
    } catch {}
    if (emitBus) {
      broadcastRealtimeEvent('RESERVATIONS_UPDATED', { count: next.length });
    }
  }, []);

  // Reconcile Shared State (Admin Workstations + Maintenance Tasks + Reservation Decisions)
  const reconcileSharedState = useCallback(
    (detectAdminDecision = true) => {
      try {
        const rawWs = localStorage.getItem(SHARED_WORKSTATIONS_KEY);
        if (rawWs) {
          const parsedWs = JSON.parse(rawWs);
          if (Array.isArray(parsedWs)) setAdminWorkstations(parsedWs);
        }
      } catch {}

      try {
        const rawMaint = localStorage.getItem(SHARED_MAINT_TASKS_KEY);
        if (rawMaint) {
          const parsedMaint = JSON.parse(rawMaint);
          if (Array.isArray(parsedMaint)) {
            setAdminMaintTasks(parsedMaint.filter((t: any) => t && t.status !== 'COMPLETED'));
          }
        }
      } catch {}

      try {
        const rawRes = localStorage.getItem(SHARED_RESERVATIONS_KEY);
        if (rawRes) {
          const parsedRes: ReservationItem[] = JSON.parse(rawRes);
          if (Array.isArray(parsedRes)) {
            const prevKeys = Object.keys(prevStatusMapRef.current);
            if (detectAdminDecision && prevKeys.length > 0) {
              for (const item of parsedRes) {
                const oldSt = prevStatusMapRef.current[item.id];
                if (oldSt && oldSt !== item.status) {
                  const msg = `Admin updated "${item.title}" (${item.labRoom.split('(')[0].trim()}) → ${item.status.toUpperCase()}${
                    item.adminNote ? ` (${item.adminNote})` : ''
                  }`;
                  setAdminUpdateBanner(msg);
                  triggerToast(msg);
                  setTimeout(() => setAdminUpdateBanner(null), 7000);
                }
              }
            }
            const nextMap: Record<string, ReservationStatus> = {};
            parsedRes.forEach((r) => {
              nextMap[r.id] = r.status;
            });
            prevStatusMapRef.current = nextMap;
            setReservations(parsedRes);
          }
        }
      } catch {}
    },
    [triggerToast]
  );

  // Fetch Live Labs, Maintenance Records & Reservations from Backend API + Shared State
  const fetchAllData = useCallback(
    async (showSpin = false) => {
      if (showSpin) setIsLoadingData(true);
      try {
        reconcileSharedState(false);

        const [labsRes, resvRes, maintRes] = await Promise.all([
          apiClient.get('/api/v1/laboratories').catch(() => null),
          apiClient.get('/api/v1/reservations?pageNumber=1&pageSize=100').catch(() => null),
          apiClient.get('/api/v1/maintenance/records').catch(() => null)
        ]);

        const labsData = labsRes?.data?.data?.items || labsRes?.data?.data || labsRes?.data || [];
        if (Array.isArray(labsData) && labsData.length > 0) {
          setApiLabs(labsData);
        }

        const maintData = maintRes?.data?.data || maintRes?.data || [];
        if (Array.isArray(maintData) && maintData.length > 0) {
          const activeApiMaint = maintData.filter((m: any) => String(m.status || '').toUpperCase() !== 'COMPLETED');
          if (activeApiMaint.length > 0) {
            setAdminMaintTasks((prev) => {
              const map = new Map<string, any>();
              prev.forEach((p) => map.set(String(p.id), p));
              activeApiMaint.forEach((m: any) => {
                if (!map.has(String(m.id))) map.set(String(m.id), m);
              });
              return Array.from(map.values());
            });
          }
        }

        const resvData = resvRes?.data?.data?.items || resvRes?.data?.data || resvRes?.data || [];
        if (Array.isArray(resvData) && resvData.length > 0) {
          const mappedFromApi: ReservationItem[] = resvData.map((r: any, idx: number) => {
            const rawStatus = String(r.status || 'Pending');
            const normStatus: ReservationStatus = rawStatus.toLowerCase().includes('maint')
              ? 'Under Maintenance'
              : rawStatus.toLowerCase().includes('approv') || rawStatus.toLowerCase().includes('confirm')
              ? 'Approved'
              : rawStatus.toLowerCase().includes('prog')
              ? 'In Progress'
              : rawStatus.toLowerCase().includes('rej') || rawStatus.toLowerCase().includes('cancel')
              ? 'Rejected'
              : 'Pending';

            const purposeRaw = String(r.purpose || '');
            const titleGuess =
              r.title ||
              (purposeRaw.includes(' - ') ? purposeRaw.split(' - ')[0] : purposeRaw) ||
              'Laboratory Class Session';

            return {
              id: r.id ? String(r.id) : `RES-API-${100 + idx}`,
              dbId: r.id ? String(r.id) : undefined,
              title: titleGuess,
              labRoom: r.labRoom || r.laboratoryName || r.labName || 'ComLab 1 (Networking & ICT)',
              reservedBy: r.reservedBy || r.instructorName || r.requestedByName || currentInstructor.name,
              date: r.date || (r.startTimeUtc ? String(r.startTimeUtc).split('T')[0] : getTodayIsoDate()),
              startTime:
                r.startTime ||
                (r.startTimeUtc
                  ? new Date(r.startTimeUtc).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
                  : '08:00 AM'),
              endTime:
                r.endTime ||
                (r.endTimeUtc
                  ? new Date(r.endTimeUtc).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
                  : '10:00 AM'),
              purpose: purposeRaw || 'Scheduled laboratory class session.',
              status: normStatus,
              pcsReserved: Number(r.pcsReserved) || 6,
              adminNote: r.remarks || r.adminNote || undefined
            };
          });

          setReservations((prev) => {
            const map = new Map<string, ReservationItem>();
            prev.forEach((p) => map.set(p.id, p));
            mappedFromApi.forEach((apiItem) => {
              if (!map.has(apiItem.id)) map.set(apiItem.id, apiItem);
            });
            const merged = Array.from(map.values()).sort(
              (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)
            );
            const nextStatusMap: Record<string, ReservationStatus> = {};
            merged.forEach((m) => {
              nextStatusMap[m.id] = m.status;
            });
            prevStatusMapRef.current = nextStatusMap;
            saveReservationsShared(merged, false);
            return merged;
          });
        }
      } catch {
      } finally {
        if (showSpin) setIsLoadingData(false);
      }
    },
    [reconcileSharedState, currentInstructor.name, saveReservationsShared]
  );

  useEffect(() => {
    void fetchAllData(false);

    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel(REALTIME_CHANNEL_NAME);
        channel.onmessage = (evt) => {
          const msgType = evt?.data?.type;
          if (
            msgType === 'RESERVATIONS_UPDATED' ||
            msgType === 'WORKSTATIONS_UPDATED' ||
            msgType === 'MAINTENANCE_UPDATED'
          ) {
            reconcileSharedState(true);
          } else if (
            msgType === 'NOTIFICATION_PUSH' &&
            evt?.data?.payload?.targetRole === 'INSTRUCTOR'
          ) {
            const p = evt.data.payload;
            setAdminUpdateBanner(`${p.title}: ${p.message}`);
            triggerToast(`${p.title}: ${p.message}`);
            reconcileSharedState(false);
          }
        };
      }
    } catch {}

    const handleStorage = (e: StorageEvent) => {
      if (
        e.key === SHARED_RESERVATIONS_KEY ||
        e.key === SHARED_WORKSTATIONS_KEY ||
        e.key === SHARED_MAINT_TASKS_KEY
      ) {
        reconcileSharedState(true);
      }
    };

    const handleCustomSync = () => reconcileSharedState(true);

    window.addEventListener('storage', handleStorage);
    window.addEventListener('labtrack:realtime-sync', handleCustomSync);
    const poll = setInterval(() => reconcileSharedState(true), 3000);

    return () => {
      if (channel) channel.close();
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('labtrack:realtime-sync', handleCustomSync);
      clearInterval(poll);
    };
  }, [fetchAllData, reconcileSharedState, triggerToast]);

  // ============================================================================
  // DYNAMIC LABS COMPUTED FROM ADMIN WORKSTATIONS + ACTIVE MAINTENANCE TASKS
  // ============================================================================
  const dynamicLabs: DynamicLabSummary[] = useMemo(() => {
    const labMap = new Map<string, DynamicLabSummary>();

    if (adminWorkstations.length > 0) {
      adminWorkstations.forEach((ws: any, idx: number) => {
        const labName = String(ws.labRoom || ws.lab || 'ComLab 1 (Networking & ICT)').trim();
        const pcCode = String(ws.pcNumber || ws.id || `PC-${idx + 1}`).trim().toUpperCase();
        const shortName = labName.split('(')[0].trim();
        const key = shortName.toLowerCase();
        const existing = labMap.get(key) || {
          id: `DLAB-${idx + 1}`,
          labName,
          shortName,
          totalPcs: 0,
          availablePcs: 0,
          inUsePcs: 0,
          maintenancePcs: 0,
          offlinePcs: 0,
          labCondition: 'Ready' as const
        };

        const matchedTask = adminMaintTasks.find((t: any) =>
          doesPcMatchMaintenanceTask(pcCode, labName, t.pcRange, t.lab)
        );
        const rawSt = matchedTask
          ? 'Maintenance'
          : String(ws.availabilityStatus || ws.status || 'Available');

        existing.totalPcs += 1;
        if (rawSt === 'In Use' || rawSt === 'IN_USE') existing.inUsePcs += 1;
        else if (rawSt === 'Maintenance' || rawSt === 'UNDER_MAINTENANCE') existing.maintenancePcs += 1;
        else if (rawSt === 'Offline' || rawSt === 'OUT_OF_ORDER') existing.offlinePcs += 1;
        else existing.availablePcs += 1;

        labMap.set(key, existing);
      });
    } else {
      apiLabs.forEach((l: any, idx: number) => {
        const labName = String(l.labName || l.name || `ComLab ${idx + 1}`);
        const shortName = labName.split('(')[0].trim();
        const cap = Number(l.capacity) || 6;
        labMap.set(shortName.toLowerCase(), {
          id: String(l.id || `LAB-${idx + 1}`),
          labName,
          shortName,
          totalPcs: cap,
          availablePcs: cap,
          inUsePcs: 0,
          maintenancePcs: 0,
          offlinePcs: 0,
          labCondition: 'Ready'
        });
      });
    }

    const todayIso = getTodayIsoDate();
    return Array.from(labMap.values()).map((lab) => {
      const hasInSession = reservations.some(
        (r) => r.date === todayIso && r.status === 'In Progress' && labsMatch(r.labRoom, lab.shortName)
      );

      let labCondition: DynamicLabSummary['labCondition'] = 'Ready';
      if (lab.totalPcs > 0 && lab.offlinePcs === lab.totalPcs) {
        labCondition = 'Offline';
      } else if (lab.totalPcs > 0 && lab.availablePcs === 0 && lab.maintenancePcs > 0) {
        labCondition = 'Under Maintenance';
      } else if (hasInSession || lab.inUsePcs > 0) {
        labCondition = 'In Session';
      }

      return { ...lab, labCondition };
    });
  }, [adminWorkstations, adminMaintTasks, apiLabs, reservations]);

  // Real-Time Time Validation & Conflict Detection (Reservations + Admin Preventive Maintenance)
  const isTimeRangeValid = useMemo(() => {
    return parseTimeToMinutes(newEndTime) > parseTimeToMinutes(newStartTime);
  }, [newStartTime, newEndTime]);

  const conflictingReservation = useMemo(() => {
    if (!isTimeRangeValid || !newLabRoom.trim()) return undefined;
    const newStartMins = parseTimeToMinutes(newStartTime);
    const newEndMins = parseTimeToMinutes(newEndTime);

    return reservations.find((r) => {
      if (r.status === 'Rejected') return false;
      if (r.date !== newDate) return false;
      if (!labsMatch(r.labRoom, newLabRoom)) return false;
      const rStart = parseTimeToMinutes(r.startTime);
      const rEnd = parseTimeToMinutes(r.endTime);
      return newStartMins < rEnd && newEndMins > rStart;
    });
  }, [reservations, newLabRoom, newDate, newStartTime, newEndTime, isTimeRangeValid]);

  const conflictingMaintTask = useMemo(() => {
    if (!newLabRoom.trim()) return undefined;
    return adminMaintTasks.find((t: any) => {
      if (!t || t.status === 'COMPLETED') return false;
      if (!labsMatch(t.lab || '', newLabRoom)) return false;
      return t.scheduledDate === newDate || String(t.status || '').toUpperCase() === 'IN_PROGRESS';
    });
  }, [adminMaintTasks, newLabRoom, newDate]);

  // Click Lab Card -> Pre-filled Quick Booking Modal (with option to unlock and edit!)
  const handleOpenLabCardReservation = (lab: DynamicLabSummary) => {
    const targetDate = selectedDate || getTodayIsoDate();
    const nextSlot = suggestNextSlotForLab(lab.labName, targetDate, reservations);
    setNewLabRoom(lab.labName);
    setNewDate(targetDate);
    setNewStartTime(nextSlot.startTime);
    setNewEndTime(nextSlot.endTime);
    setNewPcsReserved(Math.max(1, lab.availablePcs || lab.totalPcs));
    setNewTitle('');
    setNewPurpose('');
    setIsLockedCardModal(true);
    setIsAddModalOpen(true);
  };

  // Click New Reservation -> Full Booking Modal with Dual Lab Room Input/Select
  const handleOpenFullNewReservation = () => {
    const defaultLab = dynamicLabs[0];
    const targetDate = selectedDate || getTodayIsoDate();
    const labName = defaultLab?.labName || 'ComLab 1 (Networking & ICT)';
    const nextSlot = suggestNextSlotForLab(labName, targetDate, reservations);
    setNewLabRoom(labName);
    setNewDate(targetDate);
    setNewStartTime(nextSlot.startTime);
    setNewEndTime(nextSlot.endTime);
    setNewPcsReserved(Math.max(1, defaultLab?.availablePcs || defaultLab?.totalPcs || 6));
    setNewTitle('');
    setNewPurpose('');
    setIsLockedCardModal(false);
    setIsAddModalOpen(true);
  };

  // ============================================================================
  // CRUD: CREATE RESERVATION (PENDING FOR ADMIN + AUTO NOTIFY ADMIN & STUDENT)
  // ============================================================================
  const handleAddReservation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newLabRoom.trim() || !newPurpose.trim() || !isTimeRangeValid) return;

    const startDateTime = `${newDate}T${parseTimeTo24(newStartTime)}`;
    const endDateTime = `${newDate}T${parseTimeTo24(newEndTime)}`;

    const matchedLab = apiLabs.find((l: any) => labsMatch(String(l.name || l.labName || ''), newLabRoom));
    const matchedLabId = matchedLab?.id || matchedLab?.labId || null;

    const tempId = `RES-${Date.now().toString().slice(-6)}`;
    const newItem: ReservationItem = {
      id: tempId,
      title: newTitle.trim(),
      labRoom: newLabRoom.trim(),
      reservedBy: currentInstructor.name,
      instructorEmail: currentInstructor.email,
      date: newDate,
      startTime: newStartTime.trim(),
      endTime: newEndTime.trim(),
      purpose: newPurpose.trim(),
      status: 'Pending',
      pcsReserved: Math.max(1, Number(newPcsReserved) || 1),
      createdAtMs: Date.now()
    };

    const nextList = [newItem, ...reservations];
    setReservations(nextList);
    prevStatusMapRef.current[newItem.id] = newItem.status;
    saveReservationsShared(nextList, true);
    setSelectedDate(newItem.date);
    setIsAddModalOpen(false);
    setNewTitle('');
    setNewPurpose('');

    pushCrossRoleNotification({
      targetRole: 'ADMIN',
      targetTab: 'maintenance',
      title: `New Lab Reservation Request: ${newItem.title}`,
      message: `${newItem.reservedBy} requested ${newItem.labRoom} (${newItem.pcsReserved} PCs) on ${newItem.date} (${newItem.startTime} - ${newItem.endTime}). Pending approval.`,
      lab: newItem.labRoom,
      severity: conflictingMaintTask || conflictingReservation ? 'CRITICAL' : 'WARNING',
      reservationId: newItem.id
    });

    pushCrossRoleNotification({
      targetRole: 'STUDENT',
      title: `Upcoming Lab Reservation: ${newItem.labRoom.split('(')[0].trim()}`,
      message: `${newItem.title} by ${newItem.reservedBy} on ${newItem.date} (${newItem.startTime} - ${newItem.endTime}) • Pending Admin Approval.`,
      lab: newItem.labRoom,
      severity: 'INFO',
      reservationId: newItem.id
    });

    triggerToast(`Submitted "${newItem.title}" (${newItem.labRoom}) as PENDING — Admin & Student portals notified!`);

    if (matchedLabId) {
      apiClient
        .post('/api/v1/reservations', {
          labId: matchedLabId,
          purpose: `${newItem.title} - ${newItem.purpose}`,
          startTime: startDateTime,
          endTime: endDateTime
        })
        .then((res) => {
          const savedId = res?.data?.data?.id || res?.data?.id;
          if (savedId) {
            setReservations((prev) => {
              const updated = prev.map((r) =>
                r.id === tempId ? { ...r, dbId: String(savedId) } : r
              );
              saveReservationsShared(updated, false);
              return updated;
            });
          }
        })
        .catch(() => {});
    }

    apiClient
      .post('/api/v1/notifications', {
        title: `New Reservation Request: ${newItem.title}`,
        message: `${newItem.reservedBy} requested ${newItem.labRoom} on ${newItem.date} (${newItem.startTime} - ${newItem.endTime}).`,
        severity: 'WARNING',
        category: 'schedule',
        labName: newItem.labRoom
      })
      .catch(() => {});
  };

  // CRUD: UPDATE (Full Dual Lab Room & Schedule Editing while Pending)
  const handleSaveEdit = () => {
    if (!inspectReservation) return;
    if (!inspectReservation.title.trim() || !inspectReservation.labRoom.trim()) return;
    if (parseTimeToMinutes(inspectReservation.endTime) <= parseTimeToMinutes(inspectReservation.startTime)) {
      triggerToast('End Time must be later than Start Time.');
      return;
    }

    const nextList = reservations.map((r) =>
      r.id === inspectReservation.id ? inspectReservation : r
    );
    setReservations(nextList);
    saveReservationsShared(nextList, true);
    setSelectedDate(inspectReservation.date);
    setIsEditing(false);

    pushCrossRoleNotification({
      targetRole: 'ADMIN',
      targetTab: 'maintenance',
      title: `Reservation Updated: ${inspectReservation.title}`,
      message: `${inspectReservation.reservedBy} updated reservation details for ${inspectReservation.labRoom} (${inspectReservation.date} • ${inspectReservation.startTime} - ${inspectReservation.endTime}).`,
      lab: inspectReservation.labRoom,
      severity: 'INFO',
      reservationId: inspectReservation.id
    });

    triggerToast(`Updated reservation "${inspectReservation.title}" (${inspectReservation.labRoom}).`);
  };

  // CRUD: DELETE
  const handleConfirmDelete = async () => {
    if (!reservationToDelete) return;
    const target = reservationToDelete;
    setDeletingId(target.id);
    setReservationToDelete(null);

    const dbTargetId = target.dbId || target.id;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(dbTargetId))) {
      await apiClient
        .delete(`/api/v1/enterprise/soft-delete/Reservations/${dbTargetId}`)
        .catch(() => {});
    }

    setTimeout(() => {
      setReservations((prev) => {
        const next = prev.filter((r) => r.id !== target.id);
        saveReservationsShared(next, true);
        return next;
      });
      if (inspectReservation?.id === target.id) setInspectReservation(null);
      setDeletingId(null);

      pushCrossRoleNotification({
        targetRole: 'ADMIN',
        targetTab: 'maintenance',
        title: `Reservation Cancelled: ${target.title}`,
        message: `${target.reservedBy} cancelled their booking for ${target.labRoom} on ${target.date}.`,
        lab: target.labRoom,
        severity: 'INFO'
      });

      triggerToast(`Deleted reservation "${target.title}".`);
    }, 240);
  };

  const handleExportCsv = () => {
    const csvRows = [
      ['Reservation ID', 'Course / Subject', 'Laboratory Room', 'Reserved By', 'Date', 'Start Time', 'End Time', 'PCs Reserved', 'Status', 'Purpose'],
      ...reservations.map((r) => [
        r.id,
        `"${r.title.replace(/"/g, '""')}"`,
        `"${r.labRoom}"`,
        `"${r.reservedBy}"`,
        r.date,
        r.startTime,
        r.endTime,
        r.pcsReserved,
        r.status,
        `"${(r.purpose || '').replace(/"/g, '""')}"`
      ])
    ];
    const csvContent = 'data:text/csv;charset=utf-8,' + csvRows.map((r) => r.join(',')).join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', `JRMSU_Instructor_Reservations_${getTodayIsoDate()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    triggerToast('Exported Reservations Timetable to CSV.');
  };

  // Accurate Calendar Month Grid (Includes Both Reservations & Admin Maintenance Dates)
  const calendarMeta = useMemo(() => {
    const year = calendarRefDate.getFullYear();
    const month = calendarRefDate.getMonth();
    const firstDayWeekday = new Date(year, month, 1).getDay();
    const totalDays = new Date(year, month + 1, 0).getDate();
    const monthLabel = calendarRefDate.toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric'
    });
    const todayIso = getTodayIsoDate();

    const days = Array.from({ length: totalDays }, (_, i) => {
      const dayNum = i + 1;
      const formattedDate = `${year}-${String(month + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
      const dayReservations = reservations.filter((r) => r.date === formattedDate);
      const dayMaint = adminMaintTasks.filter((t: any) => t.scheduledDate === formattedDate);
      return {
        dayNum,
        formattedDate,
        isToday: formattedDate === todayIso,
        count: dayReservations.length,
        items: dayReservations,
        hasReservation: dayReservations.length > 0,
        maintCount: dayMaint.length,
        maintItems: dayMaint
      };
    });

    return { year, month, firstDayWeekday, monthLabel, days };
  }, [calendarRefDate, reservations, adminMaintTasks]);

  const selectedDateReservations = useMemo(
    () => reservations.filter((r) => r.date === selectedDate),
    [reservations, selectedDate]
  );

  const selectedDateMaintTasks = useMemo(
    () => adminMaintTasks.filter((t: any) => t.scheduledDate === selectedDate),
    [adminMaintTasks, selectedDate]
  );

  const todayIso = getTodayIsoDate();
  const todaysReservations = useMemo(
    () => reservations.filter((r) => r.date === todayIso),
    [reservations, todayIso]
  );

  const myReservationsFiltered = useMemo(() => {
    const q = myResSearch.trim().toLowerCase();
    return reservations.filter((r) => {
      const matchesStatus = statusQuickFilter === 'All' || r.status === statusQuickFilter;
      const matchesQuery =
        !q ||
        r.title.toLowerCase().includes(q) ||
        r.labRoom.toLowerCase().includes(q) ||
        r.date.toLowerCase().includes(q) ||
        r.status.toLowerCase().includes(q) ||
        (r.purpose || '').toLowerCase().includes(q);
      return matchesStatus && matchesQuery;
    });
  }, [reservations, statusQuickFilter, myResSearch]);

  const pendingCount = useMemo(() => reservations.filter((r) => r.status === 'Pending').length, [reservations]);
  const approvedCount = useMemo(() => reservations.filter((r) => r.status === 'Approved').length, [reservations]);
  const inProgressCount = useMemo(() => reservations.filter((r) => r.status === 'In Progress').length, [reservations]);
  const rejectedCount = useMemo(
    () => reservations.filter((r) => r.status === 'Rejected' || r.status === 'Under Maintenance').length,
    [reservations]
  );

  const getStatusBadgeCls = (status: ReservationStatus) => {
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
    <div className="inst-blue-3d-shell p-5 sm:p-7 rounded-[2.5rem] text-slate-800 font-sans select-none space-y-6 relative">
      {/* ENHANCED 3D EXTRUDED DEPTH, TACTILE KEYCAPS & GLASS HIGHLIGHTS */}
      <style>{`
        .inst-blue-3d-shell {
          background: linear-gradient(180deg, #ffffff 0%, #eaf0f7 100%);
          border: 2px solid #cbd5e1;
          box-shadow:
            0 14px 0 #94a3b8,
            0 32px 64px -14px rgba(15, 23, 42, 0.28),
            inset 0 2px 0 #ffffff;
        }
        .inst-blue-panel-3d {
          background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
          border: 2px solid #cbd5e1;
          box-shadow:
            0 10px 0 #cbd5e1,
            0 20px 36px rgba(15, 23, 42, 0.1),
            inset 0 2px 0 #ffffff;
        }
        .res-card-3d-lift {
          transition:
            transform 0.24s cubic-bezier(0.22, 1, 0.36, 1),
            box-shadow 0.24s ease,
            border-color 0.2s ease,
            opacity 0.24s ease;
          transform: perspective(900px) translateZ(0);
          transform-style: preserve-3d;
        }
        .res-card-3d-lift:hover {
          transform: perspective(900px) translate3d(0, -4px, 10px) rotateX(2deg);
        }
        .res-card-3d-lift:active {
          transform: perspective(900px) translate3d(0, 2px, 0) scale(0.985);
        }
        .res-keycap-3d {
          transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.16s ease, border-color 0.16s ease;
        }
        .res-keycap-3d:hover {
          transform: translateY(-3px);
        }
        .res-keycap-3d:active {
          transform: translateY(2px);
        }
        .inst-blue-btn-3d {
          box-shadow:
            0 4px 0 #1e3a8a,
            0 8px 16px rgba(37, 99, 235, 0.28),
            inset 0 1px 0 rgba(255, 255, 255, 0.35);
          transition: transform 0.15s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.15s ease;
        }
        .inst-blue-btn-3d:hover:not(:disabled) {
          transform: translateY(-2px);
          box-shadow:
            0 6px 0 #1e3a8a,
            0 12px 22px rgba(37, 99, 235, 0.38),
            inset 0 1px 0 rgba(255, 255, 255, 0.45);
        }
        .inst-blue-btn-3d:active:not(:disabled) {
          transform: translateY(2px);
          box-shadow: 0 1px 0 #1e3a8a;
        }
        @keyframes resRigFloat3D {
          0%, 100% { transform: translateY(0px) rotate(0deg); }
          50% { transform: translateY(-4px) rotate(1deg); }
        }
        .res-rig-float { animation: resRigFloat3D 3.6s ease-in-out infinite; }
        @keyframes resFanSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .res-fan-spin { animation: resFanSpin 3.4s linear infinite; }
        @keyframes resCircuitDash { to { stroke-dashoffset: -28; } }
        .res-circuit-flow { animation: resCircuitDash 2s linear infinite; }
        @keyframes resGlowBreathe {
          0%, 100% { opacity: 0.32; transform: scale(0.95); }
          50% { opacity: 0.58; transform: scale(1.06); }
        }
        .res-glow-breathe { animation: resGlowBreathe 4s ease-in-out infinite; }
        @keyframes resHoloSweep {
          0% { transform: translateX(-130%) skewX(-22deg); }
          55%, 100% { transform: translateX(240%) skewX(-22deg); }
        }
        .res-holo-shimmer::after {
          content: '';
          position: absolute;
          top: 0;
          left: 0;
          width: 38%;
          height: 100%;
          background: linear-gradient(90deg, transparent, rgba(147, 197, 253, 0.15), rgba(255, 255, 255, 0.2), transparent);
          animation: resHoloSweep 5.6s ease-in-out infinite;
          pointer-events: none;
        }
      `}</style>

      <datalist id="time-slot-suggestions">
        <option value="07:30 AM" />
        <option value="08:00 AM" />
        <option value="09:00 AM" />
        <option value="10:00 AM" />
        <option value="11:00 AM" />
        <option value="12:00 PM" />
        <option value="01:00 PM" />
        <option value="02:00 PM" />
        <option value="03:00 PM" />
        <option value="04:00 PM" />
        <option value="05:00 PM" />
      </datalist>

      {/* LIVE ADMIN DECISION POPUP BANNER */}
      {adminUpdateBanner && (
        <div className="bg-gradient-to-r from-emerald-600 via-teal-600 to-blue-700 text-white p-3.5 px-5 rounded-2xl shadow-[0_6px_0_#064e3b,0_16px_30px_rgba(16,185,129,0.35)] flex items-center justify-between border-2 border-emerald-300 animate-in slide-in-from-top duration-300">
          <div className="flex items-center gap-3">
            <Bell className="w-5 h-5 text-yellow-200 animate-bounce shrink-0" />
            <span className="text-xs font-black font-mono">{adminUpdateBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setAdminUpdateBanner(null)}
            className="text-[10px] bg-white/20 hover:bg-white/30 px-2.5 py-0.5 rounded-full font-black cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* LIVE TOAST FEEDBACK */}
      {liveToast && !adminUpdateBanner && (
        <div className="bg-gradient-to-r from-slate-900 via-blue-900 to-slate-900 text-white p-3.5 px-6 rounded-2xl shadow-xl flex items-center justify-between border-2 border-blue-400/50 animate-in slide-in-from-top duration-300">
          <div className="flex items-center gap-3">
            <Sparkles className="w-4 h-4 text-sky-300" />
            <span className="text-xs font-black font-mono">{liveToast}</span>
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
          1. OBSIDIAN SLATE-BLUE COMMAND HEADER
         ===================================================================== */}
      <div className="res-holo-shimmer relative overflow-hidden p-5 sm:p-6 rounded-3xl bg-gradient-to-r from-slate-950 via-blue-950 to-slate-900 text-white border-2 border-blue-400/45 shadow-[0_10px_0_#0b1224,0_24px_40px_rgba(15,23,42,0.45),inset_0_1px_0_rgba(147,197,253,0.35)] flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
        <div className="flex items-center gap-4 relative z-10">
          <IsometricReservationRig activeCount={reservations.length} />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 bg-emerald-500/20 text-emerald-300 rounded-full font-mono font-black text-[10px] border border-emerald-400/40 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                <span>LIVE ADMIN-CONNECTED SYNC</span>
              </span>
              <span className="px-2.5 py-0.5 bg-slate-800/80 text-slate-200 rounded-full font-mono font-black text-[10px] border border-slate-600 flex items-center gap-1">
                <MapPin className="w-3 h-3 text-sky-300" /> {activeCampus}
              </span>
              {adminMaintTasks.length > 0 && (
                <span className="px-2.5 py-0.5 bg-amber-500/20 text-amber-300 rounded-full font-mono font-black text-[10px] border border-amber-400/40 flex items-center gap-1">
                  <Wrench className="w-3 h-3" /> {adminMaintTasks.length} Active Maint
                </span>
              )}
            </div>
            <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight mt-1">
              Lab Reservations &amp; Class Schedules
            </h1>
            <p className="text-xs text-slate-300 font-medium mt-0.5">
              Synced with Admin Preventive Maintenance &amp; Workstation Fleet • Logged in as{' '}
              <strong className="text-sky-200">{currentInstructor.name}</strong>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 relative z-10 shrink-0">
          <button
            type="button"
            onClick={() => {
              void fetchAllData(true);
              triggerToast('Synced live room availability, maintenance schedule, and reservations with Admin.');
            }}
            className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-sky-200 rounded-2xl border border-slate-600 shadow-[0_4px_0_#020617] text-xs font-black flex items-center gap-1.5 cursor-pointer active:translate-y-0.5 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingData ? 'animate-spin' : ''}`} />
            <span>Sync</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={reservations.length === 0}
            className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 disabled:opacity-45 text-slate-200 rounded-2xl border border-slate-600 shadow-[0_4px_0_#020617] text-xs font-black flex items-center gap-1.5 cursor-pointer active:translate-y-0.5 transition"
          >
            <Download className="w-3.5 h-3.5 text-sky-300" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* =====================================================================
          2. CLEAN TWO-COLUMN WORKSPACE
         ===================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* LEFT PANEL (5 COLS): TODAY'S LAB OVERVIEW + TODAY'S RESERVATIONS */}
        <div className="lg:col-span-5 flex flex-col">
          <div className="inst-blue-panel-3d p-5 sm:p-6 rounded-3xl space-y-5 h-full flex flex-col justify-between">
            <div className="space-y-4">
              <div className="flex justify-between items-center border-b-2 border-slate-100 pb-3.5">
                <div>
                  <span className="text-[10px] font-mono font-black text-blue-600 uppercase block">
                    ADMIN-SYNCED ROOM TELEMETRY
                  </span>
                  <h2 className="text-base sm:text-lg font-black text-slate-900 tracking-tight">
                    Today&apos;s Lab Overview
                  </h2>
                </div>
                <span className="px-3 py-1 bg-slate-900 text-sky-200 rounded-xl text-xs font-mono font-black shadow-[0_4px_0_#020617]">
                  {new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                </span>
              </div>

              {/* Dynamic Extruded Lab Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {dynamicLabs.map((lab) => {
                  const labTodayBookings = todaysReservations.filter((r) =>
                    labsMatch(r.labRoom, lab.shortName)
                  );
                  const primaryBooking = labTodayBookings[0];
                  const readyPct =
                    lab.totalPcs > 0
                      ? Math.round((lab.availablePcs / lab.totalPcs) * 100)
                      : 100;

                  const isMaintBlocked =
                    lab.labCondition === 'Under Maintenance' || lab.labCondition === 'Offline';

                  return (
                    <div
                      key={lab.id}
                      onClick={() => handleOpenLabCardReservation(lab)}
                      title="Click card to reserve this laboratory"
                      className={`res-card-3d-lift res-holo-shimmer relative overflow-hidden p-4 rounded-2xl border-2 space-y-2.5 cursor-pointer flex flex-col justify-between text-white ${
                        isMaintBlocked
                          ? 'bg-gradient-to-br from-slate-900 via-amber-950 to-slate-900 border-amber-400/65 shadow-[0_7px_0_#451a03,0_14px_24px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(253,230,138,0.25)]'
                          : 'bg-gradient-to-br from-slate-900 via-blue-900 to-slate-950 border-blue-400/50 hover:border-sky-300 shadow-[0_7px_0_#0b1224,0_14px_24px_rgba(15,23,42,0.28),inset_0_1px_0_rgba(147,197,253,0.28)]'
                      }`}
                    >
                      <div className="flex justify-between items-start gap-2 relative z-10">
                        <span className="text-[10.5px] font-mono font-black uppercase text-sky-300 tracking-wider truncate">
                          {lab.shortName}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[8.5px] font-mono font-black shrink-0 inline-flex items-center gap-1 ${
                            lab.labCondition === 'Under Maintenance'
                              ? 'bg-amber-400 text-slate-950'
                              : lab.labCondition === 'Offline'
                              ? 'bg-rose-600 text-white'
                              : lab.labCondition === 'In Session'
                              ? 'bg-sky-400 text-slate-950'
                              : 'bg-emerald-500/25 text-emerald-300 border border-emerald-400/40'
                          }`}
                        >
                          {lab.labCondition === 'Under Maintenance' && <Wrench className="w-2.5 h-2.5" />}
                          {lab.labCondition.toUpperCase()}
                        </span>
                      </div>

                      <div className="relative z-10">
                        <p className="text-xs font-black text-white truncate">
                          {primaryBooking ? primaryBooking.title : 'Open for Reservation'}
                        </p>
                        <p className="text-[10px] font-mono text-slate-300 truncate mt-0.5">
                          {primaryBooking
                            ? `${primaryBooking.startTime} - ${primaryBooking.endTime} • ${primaryBooking.status}`
                            : 'Click card to reserve slot'}
                        </p>
                      </div>

                      <div className="space-y-1.5 pt-1.5 border-t border-white/10 relative z-10">
                        <div className="flex justify-between items-center text-[10px] font-mono">
                          <span className="text-emerald-300 font-black">
                            {lab.availablePcs}/{lab.totalPcs} PCs Free
                          </span>
                          <span className="text-amber-300 font-bold">
                            {lab.maintenancePcs > 0 ? `${lab.maintenancePcs} Maint` : 'Book +'}
                          </span>
                        </div>
                        <div className="w-full h-2 bg-slate-950/90 rounded-full overflow-hidden p-0.5 border border-white/10">
                          <div
                            className={`h-full rounded-full transition-all duration-500 ${
                              isMaintBlocked
                                ? 'bg-gradient-to-r from-amber-500 to-yellow-300'
                                : 'bg-gradient-to-r from-emerald-400 via-teal-300 to-sky-300'
                            }`}
                            style={{ width: `${Math.max(10, readyPct)}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* TODAY'S RESERVATIONS LIST */}
              <div className="pt-3 border-t-2 border-slate-100 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-black text-slate-900 uppercase tracking-wider font-mono flex items-center gap-1.5">
                    <CalendarIcon className="w-3.5 h-3.5 text-blue-600" />
                    <span>Today&apos;s Reservations ({todaysReservations.length})</span>
                  </h3>
                  <span className="text-[10px] font-mono font-bold text-slate-400">
                    Admin approval synced
                  </span>
                </div>

                <div className="space-y-2.5 max-h-52 overflow-y-auto pr-1">
                  {todaysReservations.length === 0 ? (
                    <div className="p-4 text-center rounded-2xl bg-slate-50 border-2 border-dashed border-slate-200 text-slate-400 text-[11px] font-bold">
                      No reservations added for today yet. Click any lab card above to reserve.
                    </div>
                  ) : (
                    todaysReservations.map((res) => {
                      const isDeleting = deletingId === res.id;
                      return (
                        <div
                          key={res.id}
                          onClick={() => {
                            setInspectReservation(res);
                            setIsEditing(false);
                          }}
                          className={`res-card-3d-lift p-3 rounded-2xl bg-white border-2 border-slate-200 hover:border-blue-400 shadow-[0_5px_0_#cbd5e1] cursor-pointer flex items-center justify-between gap-2 transition ${
                            isDeleting ? 'opacity-0 translate-x-8 pointer-events-none' : ''
                          }`}
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`px-2 py-0.5 rounded-md text-[9px] font-mono font-black uppercase shrink-0 ${getStatusBadgeCls(
                                  res.status
                                )}`}
                              >
                                {res.status}
                              </span>
                              <p className="text-xs font-black text-slate-900 truncate">{res.title}</p>
                            </div>
                            <p className="text-[10px] font-mono text-slate-500 truncate">
                              {res.labRoom.split('(')[0].trim()} • {res.startTime} - {res.endTime} • {res.pcsReserved} PCs
                            </p>
                          </div>

                          <div
                            className="flex items-center gap-1 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setInspectReservation(res);
                                setIsEditing(true);
                              }}
                              className="p-1.5 rounded-xl bg-slate-100 hover:bg-blue-600 text-slate-600 hover:text-white border border-slate-200 shadow-[0_2px_0_#cbd5e1] transition cursor-pointer"
                              title="Edit Reservation"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setReservationToDelete(res)}
                              className="p-1.5 rounded-xl bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white border border-rose-200 shadow-[0_2px_0_#fecdd3] transition cursor-pointer"
                              title="Delete Reservation"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            {/* 4 Interactive Status KPI Cubes */}
            <div className="pt-4 border-t-2 border-slate-100 grid grid-cols-4 gap-2 text-center">
              {(
                [
                  { key: 'Pending', label: 'Pending', count: pendingCount, activeCls: 'bg-amber-500 text-slate-950 border-amber-600 shadow-[0_5px_0_#78350f]', idleCls: 'bg-amber-50 text-amber-900 border-amber-200 shadow-[0_4px_0_#fde68a]' },
                  { key: 'Approved', label: 'Approved', count: approvedCount, activeCls: 'bg-emerald-600 text-white border-emerald-700 shadow-[0_5px_0_#064e3b]', idleCls: 'bg-emerald-50 text-emerald-900 border-emerald-200 shadow-[0_4px_0_#a7f3d0]' },
                  { key: 'In Progress', label: 'Active', count: inProgressCount, activeCls: 'bg-blue-600 text-white border-blue-700 shadow-[0_5px_0_#1e3a8a]', idleCls: 'bg-blue-50 text-blue-900 border-blue-200 shadow-[0_4px_0_#bfdbfe]' },
                  { key: 'Rejected', label: 'Alerts', count: rejectedCount, activeCls: 'bg-rose-600 text-white border-rose-700 shadow-[0_5px_0_#881337]', idleCls: 'bg-rose-50 text-rose-900 border-rose-200 shadow-[0_4px_0_#fecdd3]' }
                ] as const
              ).map((kpi) => (
                <button
                  key={kpi.key}
                  type="button"
                  onClick={() => {
                    setStatusQuickFilter(statusQuickFilter === kpi.key ? 'All' : kpi.key);
                    setRightPanelMode('my_reservations');
                  }}
                  className={`res-card-3d-lift p-2.5 rounded-2xl border-2 cursor-pointer ${
                    statusQuickFilter === kpi.key && rightPanelMode === 'my_reservations'
                      ? kpi.activeCls
                      : kpi.idleCls
                  }`}
                >
                  <p className="text-[9.5px] font-mono font-black uppercase">{kpi.label}</p>
                  <p className="text-lg font-black font-mono">{kpi.count}</p>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* RIGHT PANEL (7 COLS): CALENDAR & MY RESERVATIONS */}
        <div className="lg:col-span-7 flex flex-col">
          <div className="inst-blue-panel-3d p-5 sm:p-6 rounded-3xl space-y-4 h-full flex flex-col justify-between">
            <div className="space-y-4">
              {/* HEADER */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-b-2 border-slate-100 pb-3.5">
                <div className="min-w-0">
                  <span className="text-[10px] font-mono font-black text-blue-600 uppercase block">
                    {rightPanelMode === 'calendar'
                      ? 'SCHEDULE CALENDAR MATRIX'
                      : 'MY SUBMITTED RESERVATIONS'}
                  </span>
                  <h2 className="text-base sm:text-lg font-black text-slate-900 tracking-tight truncate">
                    {rightPanelMode === 'calendar'
                      ? 'Laboratory Schedule Calendar'
                      : `My Reservations (${myReservationsFiltered.length})`}
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {rightPanelMode === 'my_reservations' && statusQuickFilter !== 'All' && (
                    <button
                      type="button"
                      onClick={() => setStatusQuickFilter('All')}
                      className="px-2.5 py-1.5 rounded-xl bg-amber-100 text-amber-900 border border-amber-300 font-mono text-[10px] font-black cursor-pointer"
                    >
                      {statusQuickFilter} ×
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      setRightPanelMode(rightPanelMode === 'calendar' ? 'my_reservations' : 'calendar')
                    }
                    className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-sky-300 font-black text-[11px] border border-slate-700 shadow-[0_3px_0_#020617] active:translate-y-0.5 transition cursor-pointer flex items-center gap-1.5"
                  >
                    {rightPanelMode === 'calendar' ? (
                      <>
                        <List className="w-3.5 h-3.5" />
                        <span>View My Reservations ({reservations.length})</span>
                      </>
                    ) : (
                      <>
                        <Grid className="w-3.5 h-3.5" />
                        <span>Calendar Grid</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleOpenFullNewReservation}
                    className="inst-blue-btn-3d px-3 py-1.5 rounded-xl bg-gradient-to-b from-blue-500 to-blue-600 hover:from-blue-400 hover:to-blue-600 text-white font-black text-[11px] cursor-pointer flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5 stroke-[3]" />
                    <span>New Reservation</span>
                  </button>
                </div>
              </div>

              {/* VIEW A: KEYCAP CALENDAR + SELECTED-DATE INSPECTOR */}
              {rightPanelMode === 'calendar' ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between bg-gradient-to-r from-slate-950 via-blue-950 to-slate-900 text-white px-4 py-2.5 rounded-2xl border-2 border-blue-400/40 shadow-[0_5px_0_#0b1224]">
                    <button
                      type="button"
                      onClick={() =>
                        setCalendarRefDate(
                          new Date(calendarRefDate.getFullYear(), calendarRefDate.getMonth() - 1, 1)
                        )
                      }
                      className="px-2.5 py-1 hover:bg-white/10 rounded-xl text-sky-300 cursor-pointer flex items-center gap-1 text-xs font-mono font-bold transition"
                    >
                      <ChevronLeft className="w-4 h-4" /> Prev
                    </button>

                    <div className="flex items-center gap-2">
                      <CalendarIcon className="w-4 h-4 text-sky-300" />
                      <span className="font-mono font-black text-sm tracking-wide">
                        {calendarMeta.monthLabel}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setCalendarRefDate(new Date());
                          setSelectedDate(getTodayIsoDate());
                        }}
                        className="px-2.5 py-1 bg-blue-500/25 hover:bg-blue-500/40 text-sky-200 border border-blue-400/40 rounded-lg text-[10px] font-mono font-black cursor-pointer transition"
                      >
                        Today
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setCalendarRefDate(
                            new Date(calendarRefDate.getFullYear(), calendarRefDate.getMonth() + 1, 1)
                          )
                        }
                        className="px-2.5 py-1 hover:bg-white/10 rounded-xl text-sky-300 cursor-pointer flex items-center gap-1 text-xs font-mono font-bold transition"
                      >
                        Next <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-7 gap-2 text-center text-[10px] font-mono font-black text-slate-500 uppercase tracking-wider">
                    <div>Sun</div>
                    <div>Mon</div>
                    <div>Tue</div>
                    <div>Wed</div>
                    <div>Thu</div>
                    <div>Fri</div>
                    <div>Sat</div>
                  </div>

                  <div className="grid grid-cols-7 gap-2 p-2.5 rounded-2xl bg-slate-100/80 border-2 border-slate-200 shadow-inner">
                    {Array.from({ length: calendarMeta.firstDayWeekday }, (_, idx) => (
                      <div
                        key={`empty-${idx}`}
                        className="h-14 rounded-xl bg-slate-200/35 border border-dashed border-slate-300/60"
                      />
                    ))}

                    {calendarMeta.days.map((item) => {
                      const isSelected = selectedDate === item.formattedDate;
                      return (
                        <button
                          key={item.formattedDate}
                          type="button"
                          onClick={() => setSelectedDate(item.formattedDate)}
                          className={`res-keycap-3d h-14 p-1.5 rounded-xl border-2 text-left flex flex-col justify-between cursor-pointer ${
                            isSelected
                              ? 'bg-gradient-to-b from-blue-500 to-blue-700 text-white border-sky-300 shadow-[0_5px_0_#1e3a8a,0_10px_18px_rgba(37,99,235,0.35)]'
                              : item.hasReservation
                              ? 'bg-gradient-to-b from-white to-blue-50 border-blue-400 text-blue-950 shadow-[0_4px_0_#93c5fd]'
                              : item.maintCount > 0
                              ? 'bg-amber-50/90 border-amber-400 text-amber-950 shadow-[0_4px_0_#fcd34d]'
                              : item.isToday
                              ? 'bg-white border-blue-500 text-blue-900 shadow-[0_4px_0_#60a5fa]'
                              : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-700 shadow-[0_4px_0_#cbd5e1]'
                          }`}
                        >
                          <div className="flex items-center justify-between w-full gap-0.5">
                            <span
                              className={`text-[10.5px] font-mono font-black ${
                                item.isToday && !isSelected
                                  ? 'bg-blue-600 text-white px-1.5 rounded-md'
                                  : ''
                              }`}
                            >
                              {item.dayNum}
                            </span>
                            <div className="flex items-center gap-0.5">
                              {item.maintCount > 0 && (
                                <span
                                  title={`${item.maintCount} Admin Maintenance Task(s)`}
                                  className="p-0.5 rounded bg-amber-400 text-slate-950"
                                >
                                  <Wrench className="w-2.5 h-2.5" />
                                </span>
                              )}
                              {item.hasReservation && (
                                <span
                                  className={`text-[9px] px-1.5 rounded-md font-mono font-black ${
                                    isSelected
                                      ? 'bg-white text-blue-700'
                                      : 'bg-blue-600 text-white'
                                  }`}
                                >
                                  {item.count}
                                </span>
                              )}
                            </div>
                          </div>

                          {item.hasReservation ? (
                            <span
                              className={`text-[8.5px] font-mono font-bold truncate w-full px-1 py-0.5 rounded ${
                                isSelected
                                  ? 'bg-white/20 text-white'
                                  : 'bg-blue-100/80 text-blue-900 border border-blue-200'
                              }`}
                            >
                              {item.items[0]?.title}
                            </span>
                          ) : item.maintCount > 0 ? (
                            <span
                              className={`text-[8px] font-mono font-black truncate w-full ${
                                isSelected ? 'text-amber-200' : 'text-amber-700'
                              }`}
                            >
                              Maint
                            </span>
                          ) : (
                            <span
                              className={`text-[8px] font-mono self-end ${
                                isSelected ? 'text-sky-200' : 'text-slate-300'
                              }`}
                            >
                              {item.isToday ? 'Today' : '—'}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* SELECTED-DATE DETAILS INSPECTOR (RESERVATIONS + ADMIN MAINTENANCE) */}
                  <div className="p-4 rounded-2xl bg-gradient-to-b from-slate-900 to-slate-950 text-white border-2 border-blue-500/40 shadow-[0_6px_0_#020617,inset_0_1px_0_rgba(147,197,253,0.2)] space-y-2.5">
                    <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                      <span className="text-[11px] font-mono font-black text-sky-300">
                        SCHEDULE // {formatReadableDate(selectedDate).toUpperCase()}
                      </span>
                      <span className="text-[10px] font-mono font-black px-2 py-0.5 rounded-lg bg-blue-500/20 text-sky-200 border border-blue-400/40">
                        {selectedDateReservations.length} Scheduled
                      </span>
                    </div>

                    {selectedDateMaintTasks.length > 0 && (
                      <div className="space-y-1.5">
                        {selectedDateMaintTasks.map((mt: any, idx: number) => (
                          <div
                            key={mt.id || idx}
                            className="p-2.5 rounded-xl bg-amber-950/60 border border-amber-400/45 flex items-center justify-between gap-2 text-[11px]"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <Wrench className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                              <div className="min-w-0">
                                <p className="font-black text-amber-200 truncate">
                                  Admin Maintenance: {mt.title}
                                </p>
                                <p className="text-[10px] font-mono text-amber-300/80 truncate">
                                  {mt.lab} • {mt.pcRange}
                                </p>
                              </div>
                            </div>
                            <span className="px-2 py-0.5 rounded bg-amber-400 text-slate-950 font-mono text-[9px] font-black shrink-0">
                              {mt.status || 'SCHEDULED'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {selectedDateReservations.length === 0 ? (
                      <div className="py-4 text-center space-y-1">
                        <p className="text-xs font-black text-slate-300">
                          No reservations scheduled on this date
                        </p>
                        <p className="text-[10.5px] text-slate-500">
                          Click &quot;New Reservation&quot; above or select any Lab Card on the left to reserve {selectedDate}.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
                        {selectedDateReservations.map((res) => (
                          <div
                            key={res.id}
                            onClick={() => {
                              setInspectReservation(res);
                              setIsEditing(false);
                            }}
                            className="p-3 rounded-xl bg-slate-900/90 border border-slate-700 hover:border-sky-400 shadow-[0_3px_0_#020617] transition cursor-pointer flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`px-2 py-0.5 rounded text-[9px] font-mono font-black uppercase ${getStatusBadgeCls(
                                    res.status
                                  )}`}
                                >
                                  {res.status}
                                </span>
                                <span className="text-xs font-black text-white truncate">
                                  {res.title}
                                </span>
                              </div>
                              <p className="text-[10.5px] font-mono text-sky-300 truncate">
                                {res.labRoom} • {res.startTime} – {res.endTime} • {res.pcsReserved} PCs
                              </p>
                            </div>

                            <div
                              className="flex items-center gap-1 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setInspectReservation(res);
                                  setIsEditing(false);
                                }}
                                className="p-1.5 rounded-lg bg-slate-800 hover:bg-blue-600 text-sky-300 hover:text-white cursor-pointer"
                                title="View Details"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setInspectReservation(res);
                                  setIsEditing(true);
                                }}
                                className="p-1.5 rounded-lg bg-slate-800 hover:bg-blue-600 text-slate-200 hover:text-white cursor-pointer"
                                title="Edit"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setReservationToDelete(res)}
                                className="p-1.5 rounded-lg bg-rose-950 hover:bg-rose-600 text-rose-300 hover:text-white cursor-pointer"
                                title="Delete"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                /* VIEW B: VIEW MY RESERVATIONS LIST (WITH SEARCH + FULL CRUD) */
                <div className="space-y-3">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-blue-600 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={myResSearch}
                      onChange={(e) => setMyResSearch(e.target.value)}
                      placeholder="Search course, laboratory room, date, or status..."
                      className="w-full bg-slate-50 pl-9 pr-3 py-2.5 rounded-xl border-2 border-slate-200 focus:border-blue-500 focus:bg-white text-xs font-bold text-slate-900 outline-none"
                    />
                  </div>

                  <div className="space-y-3 max-h-[470px] overflow-y-auto pr-1">
                    {myReservationsFiltered.length === 0 ? (
                      <div className="p-10 text-center bg-slate-50 rounded-2xl border-2 border-dashed border-slate-300 space-y-2">
                        <CalendarIcon className="w-8 h-8 text-slate-300 mx-auto" />
                        <p className="text-xs font-black text-slate-700">No Matching Reservations</p>
                        <p className="text-[11px] text-slate-400">
                          Click &quot;New Reservation&quot; above or tap a lab card on the left to submit a request.
                        </p>
                      </div>
                    ) : (
                      myReservationsFiltered.map((res) => {
                        const isBeingDeleted = deletingId === res.id;
                        return (
                          <div
                            key={res.id}
                            onClick={() => {
                              if (!isBeingDeleted) {
                                setInspectReservation(res);
                                setIsEditing(false);
                              }
                            }}
                            className={`res-card-3d-lift p-4 bg-white hover:bg-blue-50/40 rounded-2xl border-2 border-slate-200 hover:border-blue-400 shadow-[0_5px_0_#cbd5e1] transition-all cursor-pointer flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 ${
                              isBeingDeleted ? 'opacity-0 translate-x-10 scale-95 pointer-events-none' : ''
                            }`}
                          >
                            <div className="space-y-1.5 min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`px-2.5 py-0.5 rounded-lg text-[10px] font-mono font-black uppercase ${getStatusBadgeCls(
                                    res.status
                                  )}`}
                                >
                                  {res.status}
                                </span>
                                <h3 className="text-xs sm:text-sm font-black text-slate-900 truncate">
                                  {res.title}
                                </h3>
                              </div>

                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 font-semibold">
                                <span className="flex items-center gap-1 text-slate-900 font-black">
                                  <MapPin className="w-3.5 h-3.5 text-blue-600" /> {res.labRoom}
                                </span>
                                <span className="flex items-center gap-1 font-mono text-blue-700 font-bold">
                                  <CalendarIcon className="w-3 h-3" /> {res.date}
                                </span>
                                <span className="flex items-center gap-1 font-mono text-indigo-700 font-bold">
                                  <Clock className="w-3 h-3" /> {res.startTime} - {res.endTime}
                                </span>
                                <span className="flex items-center gap-1">
                                  <User className="w-3 h-3 text-slate-400" /> {res.reservedBy}
                                </span>
                              </div>

                              {res.adminNote && (
                                <p className="text-[10.5px] font-mono font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg w-fit">
                                  Admin Note: {res.adminNote}
                                </p>
                              )}
                            </div>

                            <div
                              className="flex items-center gap-1.5 self-end sm:self-center shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <span className="px-2.5 py-1 bg-slate-900 text-sky-300 rounded-xl text-[10px] font-mono font-black shadow-[0_2px_0_#020617]">
                                <Monitor className="w-3 h-3 inline mr-1" />
                                {res.pcsReserved} PCs
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setInspectReservation(res);
                                  setIsEditing(true);
                                }}
                                className="p-1.5 bg-slate-100 hover:bg-blue-600 text-slate-700 hover:text-white rounded-xl border border-slate-300 shadow-[0_2px_0_#cbd5e1] transition cursor-pointer"
                                title="Edit Reservation"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setReservationToDelete(res)}
                                className="p-1.5 bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white rounded-xl border border-rose-200 shadow-[0_2px_0_#fecdd3] transition cursor-pointer"
                                title="Delete Reservation"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* =====================================================================
          3. MODALS (DELETE, INSPECT/EDIT, AND CREATE WITH DUAL LAB PICKER)
         ===================================================================== */}

      {/* DELETE CONFIRMATION MODAL */}
      {reservationToDelete && (
        <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 w-full max-w-sm border-2 border-rose-400 shadow-[0_10px_0_#9f1239,0_25px_50px_rgba(0,0,0,0.5)] space-y-4 text-center">
            <div className="w-12 h-12 bg-rose-100 text-rose-600 rounded-2xl flex items-center justify-center mx-auto border border-rose-200">
              <Trash2 className="w-6 h-6" />
            </div>

            <div className="space-y-1">
              <h3 className="text-base font-black text-slate-900">Delete Reservation?</h3>
              <p className="text-xs text-slate-500 font-medium">
                Remove <span className="font-black text-slate-900">{reservationToDelete.title}</span> (
                {reservationToDelete.labRoom}) on {reservationToDelete.date}?
              </p>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReservationToDelete(null)}
                className="flex-1 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black rounded-xl transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                className="flex-1 py-2.5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-black rounded-xl transition cursor-pointer shadow-[0_4px_0_#881337]"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* INSPECT & EDIT RESERVATION MODAL (DUAL LAB ROOM EDITABLE WHILE PENDING) */}
      {inspectReservation && (
        <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 w-full max-w-md max-h-[92vh] overflow-y-auto border-2 border-blue-400 shadow-[0_12px_0_#1e3a8a,0_25px_50px_rgba(0,0,0,0.5)] space-y-4">
            <div className="flex justify-between items-center border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <CalendarIcon className="w-5 h-5 text-blue-600" />
                <h3 className="text-base font-black text-slate-900">
                  {isEditing ? 'Edit My Reservation' : 'Reservation Details'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setInspectReservation(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {isEditing ? (
              <div className="space-y-3 text-xs font-bold text-slate-700">
                <div>
                  <label className="block mb-1">Reservation Title / Course Subject</label>
                  <input
                    type="text"
                    value={inspectReservation.title}
                    onChange={(e) =>
                      setInspectReservation({ ...inspectReservation, title: e.target.value })
                    }
                    className="w-full bg-slate-50 p-2.5 rounded-xl border-2 border-slate-300 text-slate-900 font-black focus:border-blue-600 outline-none"
                  />
                </div>

                {inspectReservation.status === 'Pending' ? (
                  <>
                    <div>
                      <label className="block mb-1">
                        Laboratory Room <span className="text-[10px] text-blue-600 font-semibold">(Type or Select)</span>
                      </label>
                      <DualLabRoomPicker
                        value={inspectReservation.labRoom}
                        labs={dynamicLabs}
                        onChange={(val, matched) =>
                          setInspectReservation({
                            ...inspectReservation,
                            labRoom: val,
                            pcsReserved: matched
                              ? Math.max(1, matched.availablePcs || matched.totalPcs)
                              : inspectReservation.pcsReserved
                          })
                        }
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block mb-1">Schedule Date</label>
                        <input
                          type="date"
                          value={inspectReservation.date}
                          onChange={(e) =>
                            setInspectReservation({ ...inspectReservation, date: e.target.value })
                          }
                          className="w-full bg-slate-50 p-2.5 rounded-xl border-2 border-slate-300 text-slate-900 font-mono font-black focus:border-blue-600 outline-none"
                        />
                      </div>
                      <div>
                        <label className="block mb-1">PCs Reserved</label>
                        <input
                          type="number"
                          min={1}
                          max={60}
                          value={inspectReservation.pcsReserved}
                          onChange={(e) =>
                            setInspectReservation({
                              ...inspectReservation,
                              pcsReserved: Math.max(1, Number(e.target.value) || 1)
                            })
                          }
                          className="w-full bg-slate-50 p-2.5 rounded-xl border-2 border-slate-300 text-slate-900 font-mono font-black focus:border-blue-600 outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block mb-1">Start Time</label>
                        <input
                          type="text"
                          list="time-slot-suggestions"
                          value={inspectReservation.startTime}
                          onChange={(e) =>
                            setInspectReservation({ ...inspectReservation, startTime: e.target.value })
                          }
                          className="w-full bg-slate-50 p-2.5 rounded-xl border-2 border-slate-300 text-slate-900 font-mono font-bold focus:border-blue-600 outline-none"
                        />
                      </div>
                      <div>
                        <label className="block mb-1">End Time</label>
                        <input
                          type="text"
                          list="time-slot-suggestions"
                          value={inspectReservation.endTime}
                          onChange={(e) =>
                            setInspectReservation({ ...inspectReservation, endTime: e.target.value })
                          }
                          className="w-full bg-slate-50 p-2.5 rounded-xl border-2 border-slate-300 text-slate-900 font-mono font-bold focus:border-blue-600 outline-none"
                        />
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="p-3 rounded-2xl bg-slate-100 border border-slate-200 grid grid-cols-2 gap-2 text-[11px]">
                    <div>
                      <span className="text-[9.5px] font-mono text-slate-400 uppercase block">Laboratory Room</span>
                      <strong className="text-slate-900">{inspectReservation.labRoom}</strong>
                    </div>
                    <div>
                      <span className="text-[9.5px] font-mono text-slate-400 uppercase block">Admin Status</span>
                      <strong className="font-mono text-emerald-700">{inspectReservation.status}</strong>
                    </div>
                    <div className="col-span-2">
                      <span className="text-[9.5px] font-mono text-slate-400 uppercase block">Locked Slot</span>
                      <strong className="font-mono text-blue-700">
                        {inspectReservation.date} ({inspectReservation.startTime} - {inspectReservation.endTime}) • {inspectReservation.pcsReserved} PCs
                      </strong>
                    </div>
                  </div>
                )}

                <div>
                  <label className="block mb-1">Purpose / Laboratory Activities</label>
                  <textarea
                    rows={3}
                    value={inspectReservation.purpose}
                    onChange={(e) =>
                      setInspectReservation({ ...inspectReservation, purpose: e.target.value })
                    }
                    className="w-full bg-slate-50 p-2.5 rounded-xl border-2 border-slate-300 text-slate-900 font-medium focus:border-blue-600 outline-none resize-none"
                  />
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setIsEditing(false)}
                    className="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl text-xs font-black cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveEdit}
                    className="inst-blue-btn-3d px-5 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-black cursor-pointer"
                  >
                    Save Changes
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4 text-xs">
                <div className="bg-gradient-to-r from-slate-900 via-blue-900 to-slate-900 text-white p-4 rounded-2xl border border-blue-400/40 space-y-2">
                  <div className="flex justify-between items-start gap-2">
                    <span className="font-black text-white text-sm">{inspectReservation.title}</span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono font-black shrink-0 ${getStatusBadgeCls(
                        inspectReservation.status
                      )}`}
                    >
                      {inspectReservation.status}
                    </span>
                  </div>
                  <p className="text-slate-300 font-medium leading-relaxed">
                    {inspectReservation.purpose}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-slate-700 font-semibold">
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                    <span className="text-[10px] text-slate-400 font-bold uppercase block">Laboratory Room</span>
                    <span className="font-black text-slate-900">{inspectReservation.labRoom}</span>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                    <span className="text-[10px] text-slate-400 font-bold uppercase block">Reserved By</span>
                    <span className="font-black text-slate-900">{inspectReservation.reservedBy}</span>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                    <span className="text-[10px] text-slate-400 font-bold uppercase block">Schedule Date &amp; Time</span>
                    <span className="font-mono font-black text-blue-700">
                      {inspectReservation.date} • {inspectReservation.startTime} - {inspectReservation.endTime}
                    </span>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                    <span className="text-[10px] text-slate-400 font-bold uppercase block">PCs Reserved</span>
                    <span className="font-mono font-black text-indigo-700">
                      {inspectReservation.pcsReserved} Workstations
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] font-bold text-amber-900 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    {inspectReservation.status === 'Pending'
                      ? 'Waiting for Admin approval in Preventive Maintenance.'
                      : `Admin Status: ${inspectReservation.status}${
                          inspectReservation.adminNote ? ` — ${inspectReservation.adminNote}` : ''
                        }`}
                  </span>
                </div>

                <div className="flex justify-between items-center pt-2 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setReservationToDelete(inspectReservation)}
                    className="text-rose-600 hover:underline font-black cursor-pointer flex items-center gap-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete Reservation
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditing(true)}
                    className="px-4 py-2 bg-slate-900 text-sky-300 rounded-xl text-xs font-black cursor-pointer flex items-center gap-1.5"
                  >
                    <Edit3 className="w-3.5 h-3.5" /> Edit Details
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* CREATE RESERVATION MODAL (DUAL LABORATORY ROOM INPUT/OPTIONS + LIVE CHECKS) */}
      {isAddModalOpen && (
        <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleAddReservation}
            className="bg-white rounded-3xl p-6 w-full max-w-md max-h-[92vh] overflow-y-auto border-2 border-blue-400 shadow-[0_12px_0_#1e3a8a,0_25px_50px_rgba(0,0,0,0.5)] space-y-4"
          >
            <div className="flex justify-between items-center border-b border-slate-200 pb-3">
              <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                <Plus className="w-5 h-5 text-blue-600" />
                <span>
                  {isLockedCardModal
                    ? `Reserve ${newLabRoom.split('(')[0].trim()}`
                    : 'New Laboratory Reservation'}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => setIsAddModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* LIVE STATUS / CONFLICT / MAINTENANCE BANNER */}
            <div
              className={`p-3 rounded-2xl border-2 text-xs font-mono flex items-center gap-2.5 ${
                !isTimeRangeValid
                  ? 'bg-rose-950 text-rose-200 border-rose-400'
                  : conflictingMaintTask || conflictingReservation
                  ? 'bg-amber-950 text-amber-200 border-amber-400'
                  : 'bg-slate-900 text-sky-300 border-blue-400/50'
              }`}
            >
              {!isTimeRangeValid || conflictingMaintTask || conflictingReservation ? (
                <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              )}
              <div>
                <span className="text-[9.5px] font-black uppercase block">
                  {!isTimeRangeValid
                    ? 'INVALID TIME RANGE'
                    : conflictingMaintTask
                    ? 'ADMIN PREVENTIVE MAINTENANCE ACTIVE ON THIS LAB'
                    : conflictingReservation
                    ? 'TIME SLOT OVERLAP — SENT FOR ADMIN REVIEW'
                    : 'STATUS: PENDING ADMIN APPROVAL'}
                </span>
                <span className="text-[11px] font-bold text-white">
                  {!isTimeRangeValid
                    ? 'End Time must be later than Start Time.'
                    : conflictingMaintTask
                    ? `${conflictingMaintTask.title} (${conflictingMaintTask.pcRange}) • ${conflictingMaintTask.scheduledDate}`
                    : conflictingReservation
                    ? `Overlaps with "${conflictingReservation.title}" (${conflictingReservation.startTime} - ${conflictingReservation.endTime})`
                    : 'Admin & Student portals will be notified automatically upon submit.'}
                </span>
              </div>
            </div>

            {isLockedCardModal ? (
              <div className="space-y-3.5 text-xs font-bold text-slate-700">
                <div className="p-3.5 rounded-2xl bg-slate-900 text-white border-2 border-slate-700 space-y-2.5">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-2 gap-2">
                    <span className="text-[10px] font-mono font-black text-sky-300 uppercase flex items-center gap-1.5">
                      <Lock className="w-3 h-3" /> Pre-Filled Slot Details
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsLockedCardModal(false)}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-blue-600 text-sky-300 hover:text-white font-mono text-[9.5px] font-black flex items-center gap-1 cursor-pointer transition"
                    >
                      <Unlock className="w-2.5 h-2.5" /> Edit Room / Time
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-[11px]">
                    <div className="bg-slate-950/80 p-2.5 rounded-xl border border-slate-800">
                      <span className="text-[9px] font-mono text-slate-400 uppercase block">
                        Laboratory Room
                      </span>
                      <strong className="text-white block truncate mt-0.5">{newLabRoom}</strong>
                    </div>
                    <div className="bg-slate-950/80 p-2.5 rounded-xl border border-slate-800">
                      <span className="text-[9px] font-mono text-slate-400 uppercase block">
                        Reserved By (Instructor)
                      </span>
                      <strong className="text-emerald-300 block truncate mt-0.5">
                        {currentInstructor.name}
                      </strong>
                    </div>
                    <div className="bg-slate-950/80 p-2.5 rounded-xl border border-slate-800">
                      <span className="text-[9px] font-mono text-slate-400 uppercase block">
                        Schedule Date
                      </span>
                      <strong className="font-mono text-sky-300 block mt-0.5">{newDate}</strong>
                    </div>
                    <div className="bg-slate-950/80 p-2.5 rounded-xl border border-slate-800">
                      <span className="text-[9px] font-mono text-slate-400 uppercase block">
                        PCs Reserved
                      </span>
                      <strong className="font-mono text-white block mt-0.5">
                        {newPcsReserved} Workstations
                      </strong>
                    </div>
                    <div className="bg-slate-950/80 p-2.5 rounded-xl border border-slate-800">
                      <span className="text-[9px] font-mono text-slate-400 uppercase block">
                        Start Time
                      </span>
                      <strong className="font-mono text-sky-300 block mt-0.5">{newStartTime}</strong>
                    </div>
                    <div className="bg-slate-950/80 p-2.5 rounded-xl border border-slate-800">
                      <span className="text-[9px] font-mono text-slate-400 uppercase block">
                        End Time
                      </span>
                      <strong className="font-mono text-sky-300 block mt-0.5">{newEndTime}</strong>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block mb-1 text-slate-900">
                    Reservation Title / Course Subject <span className="text-rose-600">*</span>
                  </label>
                  <input
                    type="text"
                    autoFocus
                    placeholder="e.g. IS 301 — Enterprise Systems Practical Lab"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    className="w-full bg-slate-50 p-3 rounded-xl border-2 border-blue-300 text-slate-900 font-black focus:border-blue-600 focus:bg-white outline-none"
                    required
                  />
                </div>

                <div>
                  <label className="block mb-1 text-slate-900">
                    Purpose / Laboratory Activities <span className="text-rose-600">*</span>
                  </label>
                  <textarea
                    rows={3}
                    placeholder="Describe the class activity, exam, or lab requirements..."
                    value={newPurpose}
                    onChange={(e) => setNewPurpose(e.target.value)}
                    className="w-full bg-slate-50 p-3 rounded-xl border-2 border-blue-300 text-slate-900 font-medium focus:border-blue-600 focus:bg-white outline-none resize-none"
                    required
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-xs font-bold text-slate-700">
                <div>
                  <label className="block mb-1">
                    Reservation Title / Course Subject <span className="text-rose-600">*</span>
                  </label>
                  <input
                    type="text"
                    autoFocus
                    placeholder="e.g. IS 301 Enterprise Architecture Practical"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    className="w-full bg-slate-50 p-2.5 rounded-xl border-2 border-slate-300 text-slate-900 font-black focus:border-blue-600 focus:bg-white outline-none"
                    required
                  />
                </div>

                {/* DUAL LABORATORY ROOM (TYPE CUSTOM ROOM OR PICK FROM LIVE DROPDOWN) */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label>
                      Laboratory Room <span className="text-rose-600">*</span>
                    </label>
                    <span className="text-[10px] font-mono font-bold text-blue-600">
                      Type or Choose Option
                    </span>
                  </div>
                  <DualLabRoomPicker
                    value={newLabRoom}
                    labs={dynamicLabs}
                    onChange={(val, matched) => {
                      setNewLabRoom(val);
                      if (matched) {
                        setNewPcsReserved(Math.max(1, matched.availablePcs || matched.totalPcs));
                      }
                    }}
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block mb-1">Reserved By (Instructor)</label>
                    <input
                      type="text"
                      value={currentInstructor.name}
                      readOnly
                      className="w-full bg-slate-100 p-2.5 rounded-xl border-2 border-slate-200 text-slate-600 font-bold outline-none cursor-not-allowed"
                    />
                  </div>
                  <div>
                    <label className="block mb-1">PCs Reserved</label>
                    <input
                      type="number"
                      min={1}
                      max={60}
                      value={newPcsReserved}
                      onChange={(e) => setNewPcsReserved(Math.max(1, Number(e.target.value) || 1))}
                      className="w-full bg-slate-50 p-2.5 rounded-xl border-2 border-slate-300 text-slate-900 font-mono font-black focus:border-blue-600 focus:bg-white outline-none"
                      required
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block mb-1">Schedule Date</label>
                    <input
                      type="date"
                      value={newDate}
                      onChange={(e) => setNewDate(e.target.value)}
                      className="w-full bg-slate-50 p-2.5 rounded-xl border-2 border-slate-300 text-slate-900 font-mono font-black text-[11px] focus:border-blue-600 focus:bg-white outline-none"
                      required
                    />
                  </div>
                  <div>
                    <label className="block mb-1">Start Time</label>
                    <input
                      type="text"
                      list="time-slot-suggestions"
                      value={newStartTime}
                      onChange={(e) => setNewStartTime(e.target.value)}
                      className="w-full bg-slate-50 p-2.5 rounded-xl border-2 border-slate-300 text-slate-900 font-mono font-bold text-[11px] focus:border-blue-600 focus:bg-white outline-none"
                      required
                    />
                  </div>
                  <div>
                    <label className="block mb-1">End Time</label>
                    <input
                      type="text"
                      list="time-slot-suggestions"
                      value={newEndTime}
                      onChange={(e) => setNewEndTime(e.target.value)}
                      className={`w-full bg-slate-50 p-2.5 rounded-xl border-2 text-slate-900 font-mono font-bold text-[11px] focus:bg-white outline-none ${
                        !isTimeRangeValid
                          ? 'border-rose-400 focus:border-rose-600'
                          : 'border-slate-300 focus:border-blue-600'
                      }`}
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="block mb-1">
                    Purpose / Laboratory Activities <span className="text-rose-600">*</span>
                  </label>
                  <textarea
                    rows={3}
                    placeholder="Describe the laboratory activity..."
                    value={newPurpose}
                    onChange={(e) => setNewPurpose(e.target.value)}
                    className="w-full bg-slate-50 p-2.5 rounded-xl border-2 border-slate-300 text-slate-900 font-medium focus:border-blue-600 focus:bg-white outline-none resize-none"
                    required
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setIsAddModalOpen(false)}
                className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-black cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!isTimeRangeValid || !newLabRoom.trim() || !newTitle.trim() || !newPurpose.trim()}
                className="inst-blue-btn-3d px-5 py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl text-xs font-black cursor-pointer flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Submit Reservation</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default ReservationsView;