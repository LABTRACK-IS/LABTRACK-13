import React, { useState, useRef, useMemo, useEffect, useCallback } from 'react';
import {
  CheckCircle2,
  Clock,
  Wrench,
  Trash2,
  Search,
  Upload,
  Paperclip,
  ShieldAlert,
  X,
  Save,
  Eye,
  Laptop,
  Tag,
  AlertCircle,
  FileText,
  Activity,
  Layers,
  CheckCircle,
  Sparkles,
  RefreshCw,
  Download,
  Edit3,
  Monitor,
  ClipboardList,
  Image as ImageIcon,
  ShieldCheck,
} from 'lucide-react';
import { apiClient } from '@/lib/api-client';
import { useRealtime } from '@/hooks/useRealtime';

export type PriorityLevel = 'Low' | 'Medium' | 'High' | 'Urgent';
export type TicketStatus = 'Pending' | 'In Progress' | 'Resolved' | 'Cancelled';

export interface IssueTicket {
  id: string;
  ticketNo: string;
  lab: string;
  workstation: string;
  category: string;
  priority: PriorityLevel;
  title: string;
  description: string;
  status: TicketStatus;
  reportedBy: string;
  createdAt: string;
  attachmentUrl?: string;
  timeline?: { status: string; date: string; updatedBy: string }[];
}

const STORAGE_KEY = 'labtrack_real_instructor_requests_v1';
const PHOTO_CACHE_KEY = 'labtrack_report_photos';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ============================================================================
// SMART AUTO-DETECT ISSUE CATEGORY & PRIORITY ENGINE
// ============================================================================
const autoDetectIssueClassification = (
  titleText: string,
  descText: string
): { category: string; priority: PriorityLevel } => {
  const combined = `${titleText} ${descText}`.toLowerCase();

  let category = 'Hardware Issue';
  if (
    combined.includes('network') ||
    combined.includes('lan') ||
    combined.includes('internet') ||
    combined.includes('dhcp') ||
    combined.includes('ip') ||
    combined.includes('rj45') ||
    combined.includes('wifi')
  ) {
    category = 'Network / Connectivity';
  } else if (
    combined.includes('python') ||
    combined.includes('windows') ||
    combined.includes('os') ||
    combined.includes('software') ||
    combined.includes('bsod') ||
    combined.includes('driver') ||
    combined.includes('cuda') ||
    combined.includes('ide')
  ) {
    category = 'Software / OS';
  } else if (
    combined.includes('mouse') ||
    combined.includes('keyboard') ||
    combined.includes('cable') ||
    combined.includes('hdmi') ||
    combined.includes('usb') ||
    combined.includes('headset')
  ) {
    category = 'Peripheral / Cable';
  } else if (
    combined.includes('aircon') ||
    combined.includes('power') ||
    combined.includes('avr') ||
    combined.includes('ups') ||
    combined.includes('outlet') ||
    combined.includes('breaker')
  ) {
    category = 'Facility / Power';
  }

  let priority: PriorityLevel = 'Medium';
  if (
    combined.includes('urgent') ||
    combined.includes('smoke') ||
    combined.includes('burned') ||
    combined.includes('no power') ||
    combined.includes('overheat') ||
    combined.includes('all pc') ||
    combined.includes('no lan') ||
    combined.includes('dead')
  ) {
    priority = 'Urgent';
  } else if (
    combined.includes('flicker') ||
    combined.includes('black screen') ||
    combined.includes('bsod') ||
    combined.includes('crash') ||
    combined.includes('disconnect') ||
    combined.includes('gpu')
  ) {
    priority = 'High';
  } else if (combined.includes('slow') || combined.includes('minor') || combined.includes('keycap')) {
    priority = 'Low';
  }

  return { category, priority };
};

const normalizePriority = (raw: unknown): PriorityLevel => {
  const u = String(raw || '').toUpperCase();
  if (u.includes('CRIT') || u.includes('URG')) return 'Urgent';
  if (u.includes('HIGH')) return 'High';
  if (u.includes('LOW')) return 'Low';
  return 'Medium';
};

const normalizeStatus = (raw: unknown): TicketStatus => {
  const u = String(raw || '').toUpperCase().replace('_', ' ');
  if (u.includes('RESOLV') || u.includes('COMPLET') || u.includes('CLOSED')) return 'Resolved';
  if (u.includes('PROGRESS') || u.includes('REVIEW') || u.includes('APPROV') || u.includes('ASSIGN')) {
    return 'In Progress';
  }
  if (u.includes('CANCEL') || u.includes('REJECT')) return 'Cancelled';
  return 'Pending';
};

const normalizePhotoUrl = (raw: unknown): string | undefined => {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined') return undefined;
  if (trimmed.startsWith('data:image/') || trimmed.startsWith('blob:') || /^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (/^(\/9j\/|iVBORw0KGgo|R0lGOD|UklGR)/.test(trimmed)) {
    const mime = trimmed.startsWith('iVBOR') ? 'image/png' : 'image/jpeg';
    return `data:${mime};base64,${trimmed}`;
  }
  const baseUrl = String(apiClient.defaults.baseURL || '').replace(/\/$/, '');
  const cleanPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return baseUrl && /^https?:\/\//i.test(baseUrl) ? `${baseUrl}${cleanPath}` : cleanPath;
};

// ============================================================================
// LEVITATING 3D ISOMETRIC DIAGNOSTIC & HARDWARE REPAIR RIG ILLUSTRATION
// ============================================================================
const IsometricDiagnosticRig: React.FC<{ openCount: number }> = ({ openCount }) => {
  return (
    <div className="w-20 h-16 shrink-0 relative flex items-center justify-center">
      <svg
        viewBox="0 0 140 118"
        className="w-full h-full diag-rig-float drop-shadow-[0_10px_14px_rgba(15,23,42,0.55)]"
      >
        <defs>
          <linearGradient id="diagBlueCoreGrad3D" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#60a5fa" stopOpacity="0.96" />
            <stop offset="55%" stopColor="#2563eb" stopOpacity="0.92" />
            <stop offset="100%" stopColor="#1e3a8a" stopOpacity="0.98" />
          </linearGradient>
        </defs>

        <polygon points="70,106 8,82 70,56 132,82" fill="#1e293b" stroke="#60a5fa" strokeWidth="1.6" />
        <polygon points="8,82 70,106 70,115 8,90" fill="#0f172a" />
        <polygon points="132,82 70,106 70,115 132,90" fill="#020617" />

        <polyline
          points="40,82 70,94 104,78"
          fill="none"
          stroke="#93c5fd"
          strokeWidth="1.5"
          strokeDasharray="4 3"
          className="diag-circuit-flow"
        />

        <g>
          <polygon points="96,18 116,10 131,16 111,24" fill="#334155" stroke="#93c5fd" strokeWidth="0.9" />
          <polygon points="96,18 111,24 111,75 96,69" fill="#0f172a" stroke="#60a5fa" strokeWidth="1.3" />
          <polygon points="111,24 131,16 131,67 111,75" fill="#1e293b" stroke="#3b82f6" strokeWidth="1.1" />
          <ellipse
            cx="103.5"
            cy="37"
            rx="4.5"
            ry="7"
            fill="none"
            stroke="#fbbf24"
            strokeWidth="1.7"
            strokeDasharray="3 2"
            className="animate-pulse"
            style={{ transformOrigin: '103.5px 37px', animationDuration: '2.2s' }}
          />
          <ellipse
            cx="103.5"
            cy="55"
            rx="4.5"
            ry="7"
            fill="none"
            stroke="#38bdf8"
            strokeWidth="1.7"
            strokeDasharray="3 2"
            className="animate-pulse"
            style={{ transformOrigin: '103.5px 55px', animationDuration: '2.2s' }}
          />
          <line x1="121" y1="24" x2="121" y2="65" stroke="#60a5fa" strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="121" cy="21" r="2" fill="#ffffff" className="animate-ping" />
          <circle cx="121" cy="21" r="2" fill="#ffffff" />
        </g>

        <g>
          <polygon points="50,79 68,72 78,76 60,83" fill="#475569" />
          <polygon points="58,58 65,56 65,77 58,79" fill="#334155" />
          <polygon points="20,20 84,6 89,9 25,23" fill="#64748b" />
          <polygon points="84,6 89,9 89,53 84,50" fill="#1e293b" />
          <polygon points="20,20 84,6 84,51 20,65" fill="#0f172a" stroke="#bfdbfe" strokeWidth="1.5" />
          <polygon points="23,23 81,10 81,48 23,61" fill="url(#diagBlueCoreGrad3D)" />
          <line x1="28" y1="28" x2="54" y2="22" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" />
          <line x1="28" y1="34" x2="70" y2="25" stroke="#dbeafe" strokeWidth="1.6" strokeOpacity="0.9" strokeLinecap="round" />
          <line x1="28" y1="40" x2="60" y2="33" stroke="#fbbf24" strokeWidth="1.8" strokeLinecap="round" />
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
            {openCount} FAULTS
          </text>
        </g>

        <polygon points="30,83 74,68 82,73 38,88" fill="#0f172a" stroke="#60a5fa" strokeWidth="1.1" />
        <line x1="35" y1="83" x2="73" y2="70" stroke="#dbeafe" strokeWidth="1.6" strokeDasharray="3 2" />
        <ellipse cx="90" cy="74" rx="4.5" ry="3" fill="#0f172a" stroke="#fbbf24" strokeWidth="1.1" />
      </svg>
    </div>
  );
};

// ============================================================================
// REALISTIC 3D MINI DESKTOP PC DIAGNOSTIC RIG
// ============================================================================
const MiniFaultPcRig: React.FC<{
  status: TicketStatus;
  priority: PriorityLevel;
  wsCode: string;
  size?: 'sm' | 'lg';
}> = ({ status, priority, wsCode, size = 'sm' }) => {
  const isResolved = status === 'Resolved';
  const isInProgress = status === 'In Progress';
  const isUrgent = priority === 'Urgent' && !isResolved;

  const accentHex = isResolved
    ? '#10b981'
    : isUrgent
    ? '#f43f5e'
    : isInProgress
    ? '#38bdf8'
    : '#f59e0b';

  const scrTop = isResolved
    ? '#047857'
    : isUrgent
    ? '#be123c'
    : isInProgress
    ? '#1d4ed8'
    : '#b45309';

  const sizeClass = size === 'lg' ? 'w-28 h-20' : 'w-14 h-11';
  const uid = `fault-pc-${wsCode.replace(/[^a-zA-Z0-9]/g, '')}-${status}-${size}`;

  return (
    <div className={`${sizeClass} shrink-0 relative flex items-center justify-center select-none`}>
      <svg viewBox="0 0 120 84" className="w-full h-full drop-shadow-[0_4px_6px_rgba(15,23,42,0.3)]">
        <defs>
          <linearGradient id={uid} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={scrTop} />
            <stop offset="100%" stopColor="#0f172a" />
          </linearGradient>
        </defs>

        <rect x="6" y="68" width="108" height="10" rx="4" fill="#0f172a" stroke={accentHex} strokeWidth="1" strokeOpacity="0.6" />
        <rect x="38" y="54" width="8" height="14" rx="1.5" fill="#475569" />
        <polygon points="30,68 54,68 58,72 26,72" fill="#64748b" />
        <rect x="10" y="10" width="64" height="45" rx="4.5" fill="#0f172a" stroke="#475569" strokeWidth="1.8" />
        <rect x="13" y="13" width="58" height="38" rx="2.5" fill={`url(#${uid})`} stroke={accentHex} strokeWidth="0.9" />

        <line x1="18" y1="20" x2="40" y2="20" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" />
        <line x1="18" y1="26" x2="54" y2="26" stroke={accentHex} strokeWidth="1.6" strokeLinecap="round" />
        <text x="42" y="42" textAnchor="middle" fill="#ffffff" fontSize="9.5" fontFamily="monospace" fontWeight="900">
          {wsCode.slice(0, 7)}
        </text>

        <rect x="80" y="10" width="28" height="60" rx="3.5" fill="#1e293b" stroke="#64748b" strokeWidth="1.3" />
        <rect x="83" y="14" width="22" height="44" rx="2" fill="#020617" stroke={accentHex} strokeWidth="0.9" />

        <g className="animate-pulse" style={{ transformOrigin: '94px 27px', animationDuration: isUrgent ? '0.6s' : '1.6s' }}>
          <circle cx="94" cy="27" r="5.5" fill="none" stroke={accentHex} strokeWidth="1.5" strokeDasharray="3 2" />
          <circle cx="94" cy="27" r="1.8" fill="#ffffff" />
        </g>

        <g className="animate-pulse" style={{ transformOrigin: '94px 45px', animationDuration: isUrgent ? '0.6s' : '1.6s' }}>
          <circle cx="94" cy="45" r="5.5" fill="none" stroke={accentHex} strokeWidth="1.5" strokeDasharray="3 2" />
          <circle cx="94" cy="45" r="1.8" fill={accentHex} />
        </g>

        <polygon points="16,70 62,70 65,75 13,75" fill="#1e293b" stroke={accentHex} strokeWidth="0.8" />
        <ellipse cx="72" cy="72.5" rx="3.5" ry="2.2" fill="#1e293b" stroke={accentHex} strokeWidth="0.8" />
      </svg>
    </div>
  );
};

// ============================================================================
// READ-ONLY LIVE ADMIN STATUS PROGRESS TRACKER (FOR INSTRUCTOR REQUESTS)
// ============================================================================
const AdminProgressTracker: React.FC<{ status: TicketStatus }> = ({ status }) => {
  if (status === 'Cancelled') {
    return (
      <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-100 border border-slate-300 text-[10px] font-mono font-black text-slate-600">
        <X className="w-3.5 h-3.5 text-slate-500" />
        <span>CANCELLED BY ADMIN</span>
      </div>
    );
  }

  const currentStep = status === 'Resolved' ? 3 : status === 'In Progress' ? 2 : 1;
  const steps = [
    { num: 1, label: 'Submitted' },
    { num: 2, label: 'Admin In Progress' },
    { num: 3, label: 'Resolved' },
  ];

  return (
    <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        {steps.map((step, idx) => {
          const isDone = currentStep > step.num;
          const isCurrent = currentStep === step.num;
          return (
            <React.Fragment key={step.num}>
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className={`w-5 h-5 rounded-full flex items-center justify-center text-[9.5px] font-mono font-black shrink-0 ${
                    isDone || (step.num === 3 && isCurrent)
                      ? 'bg-emerald-600 text-white'
                      : isCurrent
                      ? step.num === 2
                        ? 'bg-blue-600 text-white animate-pulse'
                        : 'bg-amber-500 text-slate-950'
                      : 'bg-slate-200 text-slate-500'
                  }`}
                >
                  {isDone || (step.num === 3 && isCurrent) ? '✓' : step.num}
                </span>
                <span
                  className={`text-[10px] font-black truncate ${
                    isDone || (step.num === 3 && isCurrent)
                      ? 'text-emerald-700'
                      : isCurrent
                      ? step.num === 2
                        ? 'text-blue-700'
                        : 'text-amber-700'
                      : 'text-slate-400'
                  }`}
                >
                  {step.label}
                </span>
              </div>
              {idx < steps.length - 1 && (
                <div
                  className={`flex-1 h-1 rounded-full ${
                    currentStep > step.num ? 'bg-emerald-500' : 'bg-slate-200'
                  }`}
                />
              )}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};

const QUICK_ISSUE_TEMPLATES = [
  {
    label: 'Monitor Flicker',
    lab: 'ComLab 2 (Multimedia & Graphics)',
    ws: 'PC-014',
    category: 'Hardware Issue',
    priority: 'High' as PriorityLevel,
    title: 'Monitor Display Flickering Continuously',
    desc: 'The 27" IPS LED monitor repeatedly goes black every 5 seconds while running 3D graphics software.',
  },
  {
    label: 'No LAN / DHCP',
    lab: 'ComLab 1 (Networking & ICT)',
    ws: 'PC-003',
    category: 'Network / Connectivity',
    priority: 'Urgent' as PriorityLevel,
    title: 'No LAN Network Signal / DHCP Timeout',
    desc: 'RJ45 Cat6 port is loose. Workstation cannot acquire an IPv4 address from the VLAN 101 DHCP server.',
  },
  {
    label: 'CPU Overheating',
    lab: 'ComLab 3 (AI & Software Eng)',
    ws: 'PC-026',
    category: 'Hardware Issue',
    priority: 'Urgent' as PriorityLevel,
    title: 'CPU Thermal Threshold Exceeded (86°C)',
    desc: 'Workstation cooling fan RPM dropping under load; requires thermal paste servicing and fan check.',
  },
  {
    label: 'CUDA / VENV Error',
    lab: 'ComLab 3 (AI & Software Eng)',
    ws: 'PC-022',
    category: 'Software / OS',
    priority: 'Low' as PriorityLevel,
    title: 'Python VENV & CUDA Kernel Mismatch',
    desc: 'Jupyter Notebook failing to import installed PyTorch CUDA v12.4 runtime libraries.',
  },
];

export const ReportProblemView: React.FC = () => {
  const mainFileInputRef = useRef<HTMLInputElement | null>(null);
  const editFileInputRef = useRef<HTMLInputElement | null>(null);
  const hasHydratedRef = useRef(false);

  // Real logged-in Instructor identity
  const currentInstructor = useMemo(() => {
    try {
      const raw =
        sessionStorage.getItem('labtrack_user') || localStorage.getItem('labtrack_user');
      if (raw) {
        const u = JSON.parse(raw);
        return {
          id: String(u.id || u.userId || '').trim(),
          name: String(
            u.fullName ||
              `${u.firstName || ''} ${u.lastName || ''}`.trim() ||
              u.name ||
              u.email ||
              'Faculty Instructor'
          ).trim(),
        };
      }
    } catch {}
    return { id: '', name: 'Faculty Instructor' };
  }, []);

  // Live laboratory map for real backend IDs
  const [laboratoryMap, setLaboratoryMap] = useState<Record<string, string>>({});
  const [labSuggestions, setLabSuggestions] = useState<string[]>([
    'ComLab 1 (Networking & ICT)',
    'ComLab 2 (Multimedia & Graphics)',
    'ComLab 3 (AI & Software Eng)',
  ]);

  // Left Box: New Issue Form State (UNTOUCHED STRUCTURE)
  const initialForm = {
    lab: 'ComLab 1 (Networking & ICT)',
    workstation: 'PC-008',
    category: 'Hardware Issue',
    priority: 'Medium' as PriorityLevel,
    title: '',
    description: '',
    attachmentUrl: '',
  };

  const [formData, setFormData] = useState(initialForm);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // 100% Real Persistent Tickets State (ZERO hardcoded dummy seed tickets)
  const [tickets, setTickets] = useState<IssueTicket[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });

  // Right Box ("My Requests") Filter & Modal States
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [priorityFilter, setPriorityFilter] = useState<string>('All');
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [selectedTicketView, setSelectedTicketView] = useState<IssueTicket | null>(null);
  const [editingTicket, setEditingTicket] = useState<IssueTicket | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);

  // Delete Confirmation State
  const [ticketToDelete, setTicketToDelete] = useState<IssueTicket | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  }, []);

  const cacheTicketPhoto = useCallback((id: string, workstation: string, desc: string, photo?: string) => {
    if (!photo) return;
    try {
      const cache = JSON.parse(localStorage.getItem(PHOTO_CACHE_KEY) || '{}');
      if (id) cache[id] = photo;
      if (desc) cache[desc.trim().slice(0, 60)] = photo;
      if (workstation && desc) cache[`${workstation.toUpperCase()}:${desc.trim().slice(0, 40)}`] = photo;
      localStorage.setItem(PHOTO_CACHE_KEY, JSON.stringify(cache));
    } catch {}
  }, []);

  // Persist real tickets cleanly (including empty array after deleting last request)
  useEffect(() => {
    if (!hasHydratedRef.current) {
      hasHydratedRef.current = true;
      return;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(tickets));
    } catch {}
  }, [tickets]);

  const mapApiToTicket = useCallback(
    (item: any, photoCache: Record<string, string>): IssueTicket => {
      const id = String(item.id || `t-${Date.now()}-${Math.random()}`);
      const ws = String(item.workstationCode || item.workstationNumber || item.workstationId || item.workstation || 'PC-001');
      const desc = String(item.description || '');
      const title = String(item.title || item.category || 'Problem Report');
      const createdRaw = item.reportedAt || item.reportedAtUtc || item.createdAtUtc || item.createdAt;
      const formattedDate =
        createdRaw && !isNaN(new Date(createdRaw).getTime())
          ? new Date(createdRaw).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' })
          : String(createdRaw || 'Just now');

      const cachedPhoto =
        photoCache[id] ||
        photoCache[desc.trim().slice(0, 60)] ||
        photoCache[`${ws.toUpperCase()}:${desc.trim().slice(0, 40)}`];

      const resolvedPhoto =
        normalizePhotoUrl(item.attachmentUrl || item.photoUrl || item.imageUrl || item.photoData) ||
        normalizePhotoUrl(cachedPhoto);

      const st = normalizeStatus(item.status);
      const reporter = String(
        item.reportedByName || item.reporterName || item.facultyName || item.reportedBy || currentInstructor.name
      );

      const defaultTimeline = [
        { status: 'Submitted by Instructor', date: formattedDate, updatedBy: reporter },
      ];
      if (st === 'In Progress') {
        defaultTimeline.push({
          status: 'In Progress — Assigned by Admin',
          date: item.updatedAtUtc
            ? new Date(item.updatedAtUtc).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' })
            : 'Updated by Admin',
          updatedBy: 'Admin Service Desk',
        });
      } else if (st === 'Resolved') {
        defaultTimeline.push({
          status: 'Resolved & Closed by Admin',
          date: item.resolvedAtUtc || item.updatedAtUtc
            ? new Date(item.resolvedAtUtc || item.updatedAtUtc).toLocaleString('en-US', {
                dateStyle: 'short',
                timeStyle: 'short',
              })
            : 'Completed',
          updatedBy: 'Admin Service Desk',
        });
      }

      return {
        id,
        ticketNo: String(
          item.ticketNo || item.code || `TK-${id.slice(0, 8).toUpperCase()}`
        ),
        lab: String(item.labName || item.laboratoryName || item.lab || 'Unassigned Lab'),
        workstation: ws,
        category: String(item.category || 'Hardware Issue'),
        priority: normalizePriority(item.priority || item.severity),
        title,
        description: desc,
        status: st,
        reportedBy: reporter,
        createdAt: formattedDate,
        attachmentUrl: resolvedPhoto,
        timeline: Array.isArray(item.timeline) && item.timeline.length > 0 ? item.timeline : defaultTimeline,
      };
    },
    [currentInstructor.name]
  );

  // FETCH LIVE INSTRUCTOR REQUESTS + REAL LABORATORIES FROM BACKEND
  const fetchTickets = useCallback(
    async (showSpinner = false) => {
      try {
        if (showSpinner) setIsSyncing(true);

        const [labsRes, mineRes] = await Promise.allSettled([
          apiClient.get('/api/v1/laboratories'),
          apiClient
            .get('/api/v1/problem-reports/mine')
            .catch(() => apiClient.get('/api/v1/problem-reports?pageNumber=1&pageSize=100')),
        ]);

        if (labsRes.status === 'fulfilled' && labsRes.value) {
          const lData = labsRes.value.data?.data?.items || labsRes.value.data?.data || labsRes.value.data || [];
          if (Array.isArray(lData) && lData.length > 0) {
            const map: Record<string, string> = {};
            const names: string[] = [];
            lData.forEach((lab: any) => {
              if (lab.id && lab.name) {
                const nameStr = String(lab.name);
                names.push(nameStr);
                map[nameStr.toLowerCase()] = String(lab.id);
                map[nameStr.toLowerCase().replace(/\s*\([^)]*\)/g, '').trim()] = String(lab.id);
              }
            });
            setLaboratoryMap(map);
            if (names.length > 0) setLabSuggestions(Array.from(new Set(names)));
          }
        }

        if (mineRes.status === 'fulfilled' && mineRes.value) {
          const raw = mineRes.value.data?.data || mineRes.value.data || [];
          const items: any[] = Array.isArray(raw) ? raw : raw?.items || [];

          let photoCache: Record<string, string> = {};
          try {
            photoCache = JSON.parse(localStorage.getItem(PHOTO_CACHE_KEY) || '{}');
          } catch {}

          // Keep strictly this instructor's submitted requests if the fallback endpoint returned all reports
          const filteredForInstructor = items.filter((item: any) => {
            if (!currentInstructor.id && !currentInstructor.name) return true;
            const repUid = String(item.reportedByUserId || item.reporterId || item.userId || '').trim();
            const repName = String(item.reportedByName || item.reporterName || item.facultyName || '').trim();
            const repRole = String(item.reporterRole || item.role || '').toUpperCase();
            if (repUid && currentInstructor.id) {
              return repUid.toLowerCase() === currentInstructor.id.toLowerCase();
            }
            if (repName && currentInstructor.name && repName.toLowerCase().includes(currentInstructor.name.toLowerCase())) {
              return true;
            }
            return repRole.includes('FACULTY') || repRole.includes('INSTRUCTOR');
          });

          const apiMapped = filteredForInstructor.map((item) => mapApiToTicket(item, photoCache));
          setTickets(apiMapped);

          setSelectedTicketView((prev) => {
            if (!prev) return null;
            return apiMapped.find((t) => t.id === prev.id) || prev;
          });
        }
      } catch {
        // Keep current synced state
      } finally {
        if (showSpinner) setIsSyncing(false);
      }
    },
    [currentInstructor, mapApiToTicket]
  );

  useRealtime(() => void fetchTickets(false));

  useEffect(() => {
    void fetchTickets(true);
    const poll = setInterval(() => void fetchTickets(false), 10000);
    return () => clearInterval(poll);
  }, [fetchTickets]);

  // Image Upload Handler (Left Submit Form)
  const handleMainAttachmentUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (!file.type.startsWith('image/')) {
        showToast('Please select a valid image file (PNG, JPG, WEBP).');
        return;
      }
      const reader = new FileReader();
      reader.onloadend = () => {
        if (reader.result) {
          setFormData((prev) => ({ ...prev, attachmentUrl: reader.result as string }));
          showToast('Photo evidence attached to report!');
        }
      };
      reader.readAsDataURL(file);
    }
  };

  // Image Upload Handler (Edit Request Modal)
  const handleEditAttachmentUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file && editingTicket) {
      if (!file.type.startsWith('image/')) {
        showToast('Please select a valid image file (PNG, JPG, WEBP).');
        return;
      }
      const reader = new FileReader();
      reader.onloadend = () => {
        if (reader.result) {
          setEditingTicket((prev) => (prev ? { ...prev, attachmentUrl: reader.result as string } : null));
          showToast('Updated photo evidence on request.');
        }
      };
      reader.readAsDataURL(file);
    }
  };

  // CREATE Ticket (Real Backend API + Photo Sync to Admin Service Desk)
  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!formData.lab.trim() || !formData.title.trim() || !formData.description.trim()) {
      showToast('Please complete the laboratory name, title, and issue description.');
      return;
    }

    setIsSubmitting(true);
    const nowFormatted = new Date().toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' });
    const labClean = formData.lab.trim();
    const labKey = labClean.toLowerCase();
    const laboratoryId =
      laboratoryMap[labKey] ||
      laboratoryMap[labKey.replace(/\s*\([^)]*\)/g, '').trim()] ||
      '00000000-0000-0000-0000-000000000000';

    const wsCode = formData.workstation.trim().toUpperCase();
    const severityMap: Record<PriorityLevel, string> = {
      Urgent: 'Critical',
      High: 'High',
      Medium: 'Medium',
      Low: 'Low',
    };

    try {
      const payload = {
        reportedByUserId: currentInstructor.id || '00000000-0000-0000-0000-000000000000',
        reporterId: currentInstructor.id || '00000000-0000-0000-0000-000000000000',
        reportedByName: currentInstructor.name,
        reporterRole: 'FACULTY',
        laboratoryId,
        laboratoryName: labClean,
        labName: labClean,
        workstationId: wsCode,
        workstationNumber: wsCode,
        title: formData.title.trim(),
        category: formData.category,
        priority: formData.priority === 'Urgent' ? 'CRITICAL' : formData.priority.toUpperCase(),
        severity: severityMap[formData.priority],
        description: formData.description.trim(),
        attachmentUrl: formData.attachmentUrl || null,
        reportedAtUtc: new Date().toISOString(),
      };

      const res = await apiClient.post('/api/v1/problem-reports', payload).catch(() => null);
      const createdData = res?.data?.data || res?.data;
      const newId = String(createdData?.id || `REQ-${Date.now()}`);

      if (formData.attachmentUrl) {
        cacheTicketPhoto(newId, wsCode, formData.description.trim(), formData.attachmentUrl);
      }

      const newTicket: IssueTicket = {
        id: newId,
        ticketNo: String(createdData?.ticketNo || `TK-${newId.slice(0, 8).toUpperCase()}`),
        lab: labClean,
        workstation: wsCode,
        category: formData.category,
        priority: formData.priority,
        title: formData.title.trim(),
        description: formData.description.trim(),
        status: 'Pending',
        reportedBy: currentInstructor.name,
        createdAt: nowFormatted,
        attachmentUrl: formData.attachmentUrl || undefined,
        timeline: [
          {
            status: 'Submitted by Instructor (Awaiting Admin Review)',
            date: nowFormatted,
            updatedBy: currentInstructor.name,
          },
        ],
      };

      setTickets((prev) => [newTicket, ...prev]);
      showToast(`Submitted request ${newTicket.ticketNo} (${wsCode}) to Admin Service Desk.`);
      setFormData(initialForm);
      if (mainFileInputRef.current) mainFileInputRef.current.value = '';
    } finally {
      setIsSubmitting(false);
    }
  };

  // EDIT Instructor's Own Request (Report Details Only — Status stays Admin-managed)
  const handleSaveEditedTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTicket) return;

    const updated: IssueTicket = {
      ...editingTicket,
      workstation: editingTicket.workstation.trim().toUpperCase(),
      lab: editingTicket.lab.trim(),
      title: editingTicket.title.trim(),
      description: editingTicket.description.trim(),
    };

    if (updated.attachmentUrl) {
      cacheTicketPhoto(updated.id, updated.workstation, updated.description, updated.attachmentUrl);
    }

    if (UUID_REGEX.test(updated.id)) {
      await apiClient
        .put(`/api/v1/problem-reports/${updated.id}`, {
          title: updated.title,
          description: updated.description,
          category: updated.category,
          priority: updated.priority === 'Urgent' ? 'CRITICAL' : updated.priority.toUpperCase(),
          laboratoryName: updated.lab,
          workstationId: updated.workstation,
          attachmentUrl: updated.attachmentUrl || null,
        })
        .catch(() => {});
    }

    setTickets((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    if (selectedTicketView?.id === updated.id) {
      setSelectedTicketView(updated);
    }
    setEditingTicket(null);
    showToast(`Updated your request ${updated.ticketNo}.`);
  };

  // DELETE Instructor's Own Request
  const handleConfirmDelete = async () => {
    if (!ticketToDelete) return;
    const id = ticketToDelete.id;
    const ticketNo = ticketToDelete.ticketNo;
    setDeletingId(id);
    setTicketToDelete(null);

    try {
      await apiClient.delete(`/api/v1/problem-reports/${id}`).catch(() => {});
    } catch {}

    setTimeout(() => {
      setTickets((prev) => prev.filter((t) => t.id !== id));
      if (selectedTicketView?.id === id) setSelectedTicketView(null);
      setDeletingId(null);
      showToast(`Deleted request ${ticketNo}.`);
    }, 300);
  };

  // EXPORT CSV
  const handleExportCsv = () => {
    const headers = ['Ticket No,Laboratory,Workstation,Category,Priority,Admin Status,Title,Description,Reported By,Created At'];
    const rows = filteredTickets.map(
      (t) =>
        `"${t.ticketNo}","${t.lab}","${t.workstation}","${t.category}","${t.priority}","${t.status}","${t.title.replace(
          /"/g,
          '""'
        )}","${t.description.replace(/"/g, '""')}","${t.reportedBy}","${t.createdAt}"`
    );
    const csvContent = 'data:text/csv;charset=utf-8,' + [headers, ...rows].join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', `JRMSU_My_Problem_Requests_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast('Exported My Problem Requests to CSV.');
  };

  // FILTERED REQUESTS
  const filteredTickets = useMemo(() => {
    const search = searchTerm.trim().toLowerCase();
    return tickets.filter((t) => {
      const matchesSearch =
        !search ||
        t.title.toLowerCase().includes(search) ||
        t.description.toLowerCase().includes(search) ||
        t.workstation.toLowerCase().includes(search) ||
        t.ticketNo.toLowerCase().includes(search) ||
        t.lab.toLowerCase().includes(search) ||
        t.category.toLowerCase().includes(search);
      const matchesStatus = statusFilter === 'All' || t.status === statusFilter;
      const matchesPriority = priorityFilter === 'All' || t.priority === priorityFilter;
      return matchesSearch && matchesStatus && matchesPriority;
    });
  }, [tickets, searchTerm, statusFilter, priorityFilter]);

  // REAL METRIC COUNTERS
  const totalCount = tickets.length;
  const pendingCount = tickets.filter((t) => t.status === 'Pending').length;
  const inProgressCount = tickets.filter((t) => t.status === 'In Progress').length;
  const resolvedCount = tickets.filter((t) => t.status === 'Resolved').length;

  const getPriorityBadge = (priority: PriorityLevel) => {
    switch (priority) {
      case 'Urgent':
        return 'bg-rose-100 text-rose-800 border-rose-300 shadow-[0_2px_0_#fda4af]';
      case 'High':
        return 'bg-amber-100 text-amber-900 border-amber-300 shadow-[0_2px_0_#fcd34d]';
      case 'Medium':
        return 'bg-blue-100 text-blue-800 border-blue-300 shadow-[0_2px_0_#93c5fd]';
      case 'Low':
        return 'bg-emerald-100 text-emerald-800 border-emerald-300 shadow-[0_2px_0_#6ee7b7]';
    }
  };

  const getStatusBadge = (status: TicketStatus) => {
    switch (status) {
      case 'Pending':
        return 'bg-amber-500 text-slate-950 shadow-[0_2px_0_#78350f]';
      case 'In Progress':
        return 'bg-blue-600 text-white shadow-[0_2px_0_#1e3a8a]';
      case 'Resolved':
        return 'bg-emerald-600 text-white shadow-[0_2px_0_#064e3b]';
      case 'Cancelled':
        return 'bg-slate-400 text-white';
    }
  };

  return (
    <div className="prob-3d-shell p-5 sm:p-7 rounded-[2.5rem] text-slate-800 font-sans select-none space-y-6 relative">
      {/* 3D EXTRUDED SHELL & PERSPECTIVE TILT STYLES */}
      <style>{`
        .prob-3d-shell {
          background: linear-gradient(180deg, #ffffff 0%, #f1f5f9 100%);
          border: 2px solid #cbd5e1;
          box-shadow:
            0 12px 0 #94a3b8,
            0 28px 55px -12px rgba(15, 23, 42, 0.24),
            inset 0 2px 0 #ffffff;
        }
        .prob-panel-3d {
          background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
          border: 2px solid #cbd5e1;
          box-shadow:
            0 8px 0 #cbd5e1,
            0 16px 28px rgba(15, 23, 42, 0.08),
            inset 0 2px 0 #ffffff;
        }
        .prob-card-3d-lift {
          transition:
            transform 0.24s cubic-bezier(0.22, 1, 0.36, 1),
            box-shadow 0.24s ease,
            opacity 0.24s ease;
          transform: perspective(900px) translateZ(0);
        }
        .prob-card-3d-lift:hover {
          transform: perspective(900px) translate3d(0, -4px, 10px) rotateX(1.6deg);
        }
        .prob-btn-3d {
          box-shadow: 0 4px 0 #1e3a8a, 0 8px 16px rgba(37, 99, 235, 0.25);
          transition: transform 0.15s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.15s ease;
        }
        .prob-btn-3d:hover {
          transform: translateY(-2px);
          box-shadow: 0 6px 0 #1e3a8a, 0 12px 22px rgba(37, 99, 235, 0.35);
        }
        .prob-btn-3d:active {
          transform: translateY(3px);
          box-shadow: 0 1px 0 #1e3a8a;
        }
        @keyframes diagRigFloat3D {
          0%, 100% { transform: translateY(0px) rotate(0deg); }
          50% { transform: translateY(-4px) rotate(1deg); }
        }
        .diag-rig-float {
          animation: diagRigFloat3D 3.2s ease-in-out infinite;
        }
        @keyframes diagCircuitDash {
          to { stroke-dashoffset: -28; }
        }
        .diag-circuit-flow {
          animation: diagCircuitDash 1.4s linear infinite;
        }
        @keyframes diagHoloSweep {
          0% { transform: translateX(-130%) skewX(-22deg); }
          55%, 100% { transform: translateX(230%) skewX(-22deg); }
        }
        .diag-holo-shimmer::after {
          content: '';
          position: absolute;
          top: 0;
          left: 0;
          width: 40%;
          height: 100%;
          background: linear-gradient(90deg, transparent, rgba(147, 197, 253, 0.14), rgba(255, 255, 255, 0.2), transparent);
          animation: diagHoloSweep 4.8s ease-in-out infinite;
          pointer-events: none;
        }
      `}</style>

      {/* HIDDEN FILE INPUTS */}
      <input
        type="file"
        ref={mainFileInputRef}
        onChange={handleMainAttachmentUpload}
        accept="image/*"
        className="hidden"
      />
      <input
        type="file"
        ref={editFileInputRef}
        onChange={handleEditAttachmentUpload}
        accept="image/*"
        className="hidden"
      />

      {/* DYNAMIC DATALIST SUGGESTIONS */}
      <datalist id="lab-room-suggestions">
        {labSuggestions.map((lab) => (
          <option key={lab} value={lab} />
        ))}
      </datalist>

      <datalist id="ws-code-suggestions">
        <option value="PC-001" />
        <option value="PC-003" />
        <option value="PC-008" />
        <option value="PC-014" />
        <option value="PC-019" />
        <option value="PC-022" />
        <option value="PC-026" />
      </datalist>

      {/* LIVE TOAST BANNER */}
      {toastMessage && (
        <div className="bg-gradient-to-r from-slate-900 via-blue-900 to-slate-900 text-white p-3.5 px-6 rounded-2xl shadow-xl flex items-center justify-between transition-all border-2 border-blue-400/50">
          <div className="flex items-center gap-3">
            <Sparkles className="w-5 h-5 text-sky-300 animate-pulse" />
            <span className="text-xs font-black tracking-wide font-mono">{toastMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            className="text-[10px] bg-white/20 hover:bg-white/30 font-mono px-2.5 py-0.5 rounded-full font-bold cursor-pointer"
          >
            Close
          </button>
        </div>
      )}

      {/* =====================================================================
          1. 3D SLATE-BLUE COMMAND HEADER BAR
         ===================================================================== */}
      <div className="diag-holo-shimmer relative overflow-hidden p-5 sm:p-6 rounded-3xl bg-gradient-to-r from-slate-900 via-blue-900 to-slate-900 text-white border-2 border-blue-400/40 shadow-[0_8px_0_#0f172a,0_20px_35px_rgba(15,23,42,0.4)] flex flex-col xl:flex-row items-start xl:items-center justify-between gap-4">
        <div className="flex items-center gap-4 relative z-10">
          <IsometricDiagnosticRig openCount={pendingCount + inProgressCount} />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 bg-emerald-500/20 text-emerald-300 rounded-full font-mono font-black text-[10px] border border-emerald-400/40 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                <span>SYNCED WITH ADMIN SERVICE DESK</span>
              </span>
              <span className="px-2.5 py-0.5 bg-blue-500/20 text-sky-200 rounded-full font-mono font-black text-[10px] border border-blue-400/40">
                INSTRUCTOR: {currentInstructor.name}
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight mt-1">
              Report a Problem &amp; My Requests Tracker
            </h1>
            <p className="text-xs text-slate-300 font-medium mt-0.5">
              Submit workstation faults and monitor live Admin repair progress across your submitted requests
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 relative z-10">
          <button
            type="button"
            onClick={() => {
              void fetchTickets(true);
              showToast('Synchronized your requests with Admin Service Desk.');
            }}
            className="px-3.5 py-2.5 bg-slate-800 hover:bg-slate-700 text-sky-200 rounded-2xl border border-slate-600 shadow-[0_4px_0_#020617] text-xs font-black flex items-center gap-1.5 cursor-pointer active:translate-y-0.5 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>Sync Desk</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredTickets.length === 0}
            className="px-3.5 py-2.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 rounded-2xl border border-slate-600 shadow-[0_4px_0_#020617] text-xs font-black flex items-center gap-1.5 cursor-pointer active:translate-y-0.5 transition"
          >
            <Download className="w-3.5 h-3.5 text-sky-300" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* =====================================================================
          2. 4 EXTRUDED 3D KPI COUNTER CUBES (CLICK TO FILTER)
         ===================================================================== */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div
          onClick={() => setStatusFilter('All')}
          className={`prob-card-3d-lift bg-gradient-to-br from-slate-800 via-blue-900 to-slate-900 text-white p-5 rounded-3xl border-2 cursor-pointer flex items-center justify-between ${
            statusFilter === 'All'
              ? 'border-sky-300 ring-4 ring-blue-400/25 shadow-[0_7px_0_#0f172a]'
              : 'border-blue-400/50 shadow-[0_6px_0_#0f172a]'
          }`}
        >
          <div>
            <span className="text-[10px] font-mono font-black text-sky-300 block uppercase tracking-wider">
              MY REQUESTS
            </span>
            <span className="text-2xl sm:text-3xl font-black font-mono mt-0.5 block">{totalCount} Reports</span>
            <span className="text-[11px] text-slate-300 font-bold">Total submitted requests</span>
          </div>
          <div className="p-3 bg-white/15 border border-white/25 rounded-2xl">
            <Layers className="w-6 h-6 text-sky-300" />
          </div>
        </div>

        <div
          onClick={() => setStatusFilter(statusFilter === 'Pending' ? 'All' : 'Pending')}
          className={`prob-card-3d-lift bg-gradient-to-br from-amber-500 via-orange-600 to-amber-800 text-white p-5 rounded-3xl border-2 cursor-pointer flex items-center justify-between ${
            statusFilter === 'Pending'
              ? 'border-white ring-4 ring-amber-400/30 shadow-[0_7px_0_#78350f]'
              : 'border-amber-300/60 shadow-[0_6px_0_#78350f]'
          }`}
        >
          <div>
            <span className="text-[10px] font-mono font-black text-amber-100 block uppercase tracking-wider">
              PENDING REVIEW
            </span>
            <span className="text-2xl sm:text-3xl font-black font-mono mt-0.5 block">{pendingCount} Waiting</span>
            <span className="text-[11px] text-amber-100 font-bold">Awaiting Admin action</span>
          </div>
          <div className="p-3 bg-white/15 border border-white/25 rounded-2xl">
            <Clock className="w-6 h-6 text-yellow-200" />
          </div>
        </div>

        <div
          onClick={() => setStatusFilter(statusFilter === 'In Progress' ? 'All' : 'In Progress')}
          className={`prob-card-3d-lift bg-gradient-to-br from-blue-600 via-indigo-700 to-slate-900 text-white p-5 rounded-3xl border-2 cursor-pointer flex items-center justify-between ${
            statusFilter === 'In Progress'
              ? 'border-white ring-4 ring-blue-400/30 shadow-[0_7px_0_#1e3a8a]'
              : 'border-indigo-400/50 shadow-[0_6px_0_#1e3a8a]'
          }`}
        >
          <div>
            <span className="text-[10px] font-mono font-black text-indigo-200 block uppercase tracking-wider">
              IN PROGRESS
            </span>
            <span className="text-2xl sm:text-3xl font-black font-mono mt-0.5 block">{inProgressCount} Active</span>
            <span className="text-[11px] text-indigo-200 font-bold">Being fixed by Admin/Tech</span>
          </div>
          <div className="p-3 bg-white/15 border border-white/25 rounded-2xl">
            <Activity className="w-6 h-6 text-sky-300 animate-pulse" />
          </div>
        </div>

        <div
          onClick={() => setStatusFilter(statusFilter === 'Resolved' ? 'All' : 'Resolved')}
          className={`prob-card-3d-lift bg-gradient-to-br from-emerald-600 via-teal-700 to-emerald-900 text-white p-5 rounded-3xl border-2 cursor-pointer flex items-center justify-between ${
            statusFilter === 'Resolved'
              ? 'border-white ring-4 ring-emerald-400/30 shadow-[0_7px_0_#064e3b]'
              : 'border-emerald-400/50 shadow-[0_6px_0_#064e3b]'
          }`}
        >
          <div>
            <span className="text-[10px] font-mono font-black text-emerald-200 block uppercase tracking-wider">
              RESOLVED
            </span>
            <span className="text-2xl sm:text-3xl font-black font-mono mt-0.5 block">{resolvedCount} Fixed</span>
            <span className="text-[11px] text-emerald-200 font-bold">Completed by Admin</span>
          </div>
          <div className="p-3 bg-white/15 border border-white/25 rounded-2xl">
            <CheckCircle className="w-6 h-6 text-emerald-200" />
          </div>
        </div>
      </div>

      {/* =====================================================================
          3. MAIN TWO-COLUMN WORKSPACE GRID
             - LEFT (5 COLS): SUBMIT PROBLEM REPORT (KEPT INTACT)
             - RIGHT (7 COLS): NEW "MY REQUESTS" UI/UX (FULL DETAILS + EDIT/DELETE ONLY)
         ===================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN (5 COLS): SUBMIT PROBLEM REPORT (UNTOUCHED LAYOUT) */}
        <div className="lg:col-span-5 prob-panel-3d p-6 rounded-3xl space-y-5">
          <div className="flex items-center justify-between border-b-2 border-slate-100 pb-3.5">
            <div>
              <span className="text-[10px] font-mono font-black text-blue-600 uppercase block">
                INSTANT ADMIN SERVICE DESK DISPATCH
              </span>
              <h2 className="text-base sm:text-lg font-black text-slate-900 flex items-center gap-2">
                <Wrench className="w-4 h-4 text-blue-600" />
                <span>Submit Problem Report</span>
              </h2>
            </div>
            <span className="px-2.5 py-1 rounded-xl bg-blue-50 text-blue-800 border border-blue-200 font-mono text-[10px] font-black">
              AUTO-SYNC
            </span>
          </div>

          <div className="space-y-1.5">
            <span className="text-[10px] font-mono font-black text-slate-400 uppercase block">
              1-Click Quick Fault Templates:
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {QUICK_ISSUE_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.label}
                  type="button"
                  onClick={() =>
                    setFormData({
                      ...formData,
                      lab: tpl.lab,
                      workstation: tpl.ws,
                      category: tpl.category,
                      priority: tpl.priority,
                      title: tpl.title,
                      description: tpl.desc,
                    })
                  }
                  className="p-2 rounded-xl bg-slate-50 hover:bg-blue-50 border border-slate-200 hover:border-blue-400 text-left transition cursor-pointer flex items-center justify-between text-[10.5px] font-bold text-slate-700"
                >
                  <span className="truncate">{tpl.label}</span>
                  <span className="font-mono text-[9px] text-blue-600 font-black ml-1 shrink-0">{tpl.ws}</span>
                </button>
              ))}
            </div>
          </div>

          <form onSubmit={handleCreateTicket} className="space-y-4 text-xs font-bold text-slate-700">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block mb-1 flex items-center gap-1.5">
                  <Laptop className="w-3.5 h-3.5 text-blue-600" /> Laboratory Room
                </label>
                <input
                  type="text"
                  list="lab-room-suggestions"
                  placeholder="Select or type custom lab..."
                  value={formData.lab}
                  onChange={(e) => setFormData({ ...formData, lab: e.target.value })}
                  className="w-full bg-slate-50 border-2 border-slate-300 rounded-xl p-2.5 font-bold text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white transition"
                  required
                />
              </div>

              <div>
                <label className="block mb-1 flex items-center gap-1">
                  <Monitor className="w-3.5 h-3.5 text-blue-600" /> PC / Unit
                </label>
                <input
                  type="text"
                  list="ws-code-suggestions"
                  placeholder="e.g. PC-008"
                  value={formData.workstation}
                  onChange={(e) => setFormData({ ...formData, workstation: e.target.value })}
                  className="w-full bg-slate-50 border-2 border-slate-300 rounded-xl p-2.5 font-mono font-black text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white transition"
                  required
                />
              </div>
            </div>

            <div>
              <label className="block mb-1">Issue Title (Auto-Detects Category &amp; Priority)</label>
              <input
                type="text"
                placeholder="Brief summary of the problem..."
                value={formData.title}
                onChange={(e) => {
                  const val = e.target.value;
                  const detected = autoDetectIssueClassification(val, formData.description);
                  setFormData({
                    ...formData,
                    title: val,
                    category: detected.category,
                    priority: detected.priority,
                  });
                }}
                className="w-full bg-slate-50 border-2 border-slate-300 rounded-xl p-2.5 font-black text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white transition"
                required
              />
            </div>

            <div>
              <label className="block mb-1 flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5 text-blue-600" /> Auto-Detected Category
              </label>
              <select
                value={formData.category}
                onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                className="w-full bg-slate-50 border-2 border-slate-300 rounded-xl p-2.5 font-black text-slate-900 focus:outline-none focus:border-blue-600 cursor-pointer transition"
              >
                <option value="Hardware Issue">Hardware Issue</option>
                <option value="Software / OS">Software / OS</option>
                <option value="Network / Connectivity">Network / Connectivity</option>
                <option value="Peripheral / Cable">Peripheral / Cable</option>
                <option value="Facility / Power">Facility / Power</option>
              </select>
            </div>

            <div>
              <label className="block mb-1.5 flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 text-blue-600" /> Priority Level
              </label>
              <div className="grid grid-cols-4 gap-2">
                {(['Low', 'Medium', 'High', 'Urgent'] as PriorityLevel[]).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setFormData({ ...formData, priority: p })}
                    className={`py-2 rounded-xl text-[11px] font-mono font-black transition cursor-pointer border-2 ${
                      formData.priority === p
                        ? p === 'Urgent'
                          ? 'bg-rose-600 text-white border-rose-700 shadow-[0_3px_0_#881337] -translate-y-0.5'
                          : p === 'High'
                          ? 'bg-amber-500 text-slate-950 border-amber-600 shadow-[0_3px_0_#78350f] -translate-y-0.5'
                          : p === 'Medium'
                          ? 'bg-blue-600 text-white border-blue-700 shadow-[0_3px_0_#1e3a8a] -translate-y-0.5'
                          : 'bg-emerald-600 text-white border-emerald-700 shadow-[0_3px_0_#064e3b] -translate-y-0.5'
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block mb-1">Detailed Diagnostic Description</label>
              <textarea
                placeholder="Provide detailed information regarding the workstation problem..."
                value={formData.description}
                onChange={(e) => {
                  const val = e.target.value;
                  const detected = autoDetectIssueClassification(formData.title, val);
                  setFormData({
                    ...formData,
                    description: val,
                    category: detected.category,
                    priority: detected.priority,
                  });
                }}
                className="w-full bg-slate-50 border-2 border-slate-300 rounded-xl p-2.5 text-slate-900 font-medium focus:outline-none focus:border-blue-600 focus:bg-white transition h-20 resize-none"
                required
              />
            </div>

            <div>
              <label className="block mb-1 flex items-center gap-1.5">
                <Paperclip className="w-3.5 h-3.5 text-blue-600" /> Photo / Screenshot Evidence
              </label>

              {formData.attachmentUrl ? (
                <div className="relative rounded-2xl overflow-hidden border-2 border-blue-300 group">
                  <img src={formData.attachmentUrl} alt="Preview" className="w-full h-28 object-cover" />
                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, attachmentUrl: '' })}
                    className="absolute top-2 right-2 p-1.5 bg-rose-600 text-white rounded-full transition shadow-md hover:scale-105 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => mainFileInputRef.current?.click()}
                  className="w-full py-3 bg-slate-50 hover:bg-blue-50/50 border-2 border-dashed border-slate-300 hover:border-blue-400 rounded-2xl text-slate-600 flex items-center justify-center gap-2 cursor-pointer transition"
                >
                  <Upload className="w-4 h-4 text-blue-600" />
                  <span className="font-black">Attach Photo / Screenshot</span>
                </button>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t-2 border-slate-100">
              <button
                type="button"
                onClick={() => setFormData(initialForm)}
                className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-black rounded-xl transition cursor-pointer"
              >
                Reset
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="prob-btn-3d px-6 py-2.5 bg-blue-600 hover:bg-blue-500 text-white font-black rounded-xl transition cursor-pointer flex items-center gap-1.5"
              >
                <Save className="w-4 h-4" />
                <span>{isSubmitting ? 'Submitting...' : 'Submit Ticket'}</span>
              </button>
            </div>
          </form>
        </div>

        {/* ===================================================================
            RIGHT COLUMN (7 COLS): REDESIGNED "MY REQUESTS" PANEL (INSTRUCTOR ROLE)
            - Shows FULL report details & live Admin status progress per unit
            - Instructor can ONLY View, Edit own report, and Delete own report
            - ZERO Approve / Start Repair / Resolve buttons (Admin-only)
           =================================================================== */}
        <div className="lg:col-span-7">
          <div className="prob-panel-3d rounded-3xl overflow-hidden">
            {/* Modern Dark Header Strip for My Requests */}
            <div className="p-5 bg-gradient-to-r from-slate-900 via-slate-900 to-blue-950 text-white border-b-2 border-blue-500/30 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-xl bg-blue-500/20 border border-blue-400/40 text-sky-300">
                    <ClipboardList className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-black tracking-tight text-white">
                      My Requests ({filteredTickets.length})
                    </h2>
                    <p className="text-[11px] text-slate-300 font-medium">
                      Live unit repair status updated by Admin • Edit or delete your submitted requests
                    </p>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-xl bg-white/10 border border-white/15 text-[10px] font-mono font-bold text-sky-200 flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  Admin-Controlled Status
                </span>
              </div>

              {/* Clean Search & Pill Filters */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-sky-300 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="Search my requests by ticket #, PC unit, lab, or details..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="w-full bg-slate-950/80 border border-slate-700 focus:border-sky-400 rounded-xl pl-9 pr-8 py-2 text-xs font-bold text-white placeholder:text-slate-400 outline-none"
                  />
                  {searchTerm && (
                    <button
                      type="button"
                      onClick={() => setSearchTerm('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <select
                  value={priorityFilter}
                  onChange={(e) => setPriorityFilter(e.target.value)}
                  className="bg-slate-950/80 border border-slate-700 rounded-xl px-3 py-2 text-xs font-black text-sky-200 outline-none cursor-pointer"
                >
                  <option value="All">All Priorities</option>
                  <option value="Urgent">Urgent</option>
                  <option value="High">High</option>
                  <option value="Medium">Medium</option>
                  <option value="Low">Low</option>
                </select>
              </div>

              {/* Status Quick Tabs */}
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-black">
                {[
                  { id: 'All', label: `All (${totalCount})` },
                  { id: 'Pending', label: `Pending (${pendingCount})` },
                  { id: 'In Progress', label: `In Progress (${inProgressCount})` },
                  { id: 'Resolved', label: `Resolved (${resolvedCount})` },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatusFilter(tab.id)}
                    className={`px-3 py-1 rounded-xl transition cursor-pointer ${
                      statusFilter === tab.id
                        ? 'bg-sky-400 text-slate-950 shadow-xs'
                        : 'bg-slate-800/80 text-slate-300 hover:text-white border border-slate-700'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {/* FULL-DETAIL MY REQUESTS FEED */}
            <div className="p-5 space-y-4 max-h-[640px] overflow-y-auto bg-slate-50/70">
              {filteredTickets.length === 0 ? (
                <div className="p-10 text-center bg-white rounded-2xl border-2 border-dashed border-slate-300 text-slate-400 space-y-2">
                  <ShieldAlert className="w-9 h-9 mx-auto text-slate-300" />
                  <p className="text-xs font-black text-slate-700">
                    {tickets.length === 0
                      ? 'No submitted problem requests yet'
                      : 'No requests match your current search or filter'}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {tickets.length === 0
                      ? 'Use the Submit Problem Report form on the left to file a unit issue.'
                      : 'Clear your search filter to see all of your submitted requests.'}
                  </p>
                </div>
              ) : (
                filteredTickets.map((ticket) => {
                  const isBeingDeleted = deletingId === ticket.id;
                  return (
                    <div
                      key={ticket.id}
                      className={`prob-card-3d-lift bg-white rounded-2xl border-2 border-slate-200 hover:border-blue-400 shadow-[0_5px_0_#e2e8f0] overflow-hidden ${
                        isBeingDeleted ? 'opacity-0 -translate-x-12 scale-95 pointer-events-none' : ''
                      }`}
                    >
                      {/* Request Header: Ticket No, Unit, Lab, Priority & Admin Status */}
                      <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-[11px] font-black text-sky-300 bg-slate-900 px-2.5 py-0.5 rounded-lg">
                            {ticket.ticketNo}
                          </span>
                          <span className="px-2.5 py-0.5 rounded-lg bg-blue-100 text-blue-900 font-mono text-[10.5px] font-black border border-blue-200">
                            {ticket.workstation}
                          </span>
                          <span className="text-[11px] font-black text-slate-700">
                            {ticket.lab}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-2 py-0.5 rounded-lg text-[10px] font-mono font-black border ${getPriorityBadge(
                              ticket.priority
                            )}`}
                          >
                            {ticket.priority}
                          </span>
                          <span
                            className={`px-2.5 py-0.5 rounded-lg text-[10px] font-mono font-black ${getStatusBadge(
                              ticket.status
                            )}`}
                          >
                            {ticket.status}
                          </span>
                        </div>
                      </div>

                      {/* Full Request Details Body */}
                      <div className="p-4 space-y-3">
                        <div className="flex items-start gap-3.5">
                          <div className="p-1.5 rounded-2xl bg-slate-900 border border-slate-700 shrink-0">
                            <MiniFaultPcRig
                              status={ticket.status}
                              priority={ticket.priority}
                              wsCode={ticket.workstation}
                              size="sm"
                            />
                          </div>

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-sm font-black text-slate-900">{ticket.title}</h3>
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[9.5px] font-mono font-bold text-slate-600">
                                {ticket.category}
                              </span>
                            </div>
                            <p className="text-xs text-slate-700 font-medium leading-relaxed whitespace-pre-wrap">
                              {ticket.description}
                            </p>
                          </div>

                          {ticket.attachmentUrl && (
                            <button
                              type="button"
                              onClick={() => setLightboxUrl(ticket.attachmentUrl!)}
                              className="w-16 h-16 rounded-xl overflow-hidden border-2 border-blue-300 bg-slate-900 shrink-0 cursor-pointer hover:scale-105 transition"
                              title="Click to zoom uploaded photo"
                            >
                              <img
                                src={ticket.attachmentUrl}
                                alt="Uploaded Evidence"
                                className="w-full h-full object-cover"
                              />
                            </button>
                          )}
                        </div>

                        {/* Live Read-Only Admin Status Progress Stepper */}
                        <AdminProgressTracker status={ticket.status} />

                        {/* Clean Instructor Footer: View Details + Edit + Delete ONLY */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-[11px]">
                          <div className="flex items-center gap-3 text-slate-500 font-mono text-[10.5px]">
                            <span className="flex items-center gap-1">
                              <Clock className="w-3.5 h-3.5 text-blue-600" />
                              {ticket.createdAt}
                            </span>
                            {ticket.attachmentUrl && (
                              <button
                                type="button"
                                onClick={() => setLightboxUrl(ticket.attachmentUrl!)}
                                className="text-blue-700 hover:underline font-bold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <ImageIcon className="w-3.5 h-3.5" /> Photo Attached
                              </button>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setSelectedTicketView(ticket)}
                              className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 font-black text-[11px] rounded-xl border border-slate-300 transition cursor-pointer flex items-center gap-1"
                            >
                              <Eye className="w-3.5 h-3.5 text-blue-600" />
                              <span>Details</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setEditingTicket(ticket)}
                              className="px-3 py-1.5 bg-blue-50 hover:bg-blue-600 text-blue-700 hover:text-white font-black text-[11px] rounded-xl border border-blue-200 transition cursor-pointer flex items-center gap-1"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>Edit</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setTicketToDelete(ticket)}
                              className="px-3 py-1.5 bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white font-black text-[11px] rounded-xl border border-rose-200 transition cursor-pointer flex items-center gap-1"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>

      {/* =====================================================================
          4. MODALS (PHOTO LIGHTBOX, DELETE, EDIT MY REQUEST, READ-ONLY DETAILS)
         ===================================================================== */}

      {/* PHOTO LIGHTBOX MODAL */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-[60] bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-slate-900 rounded-3xl p-4 max-w-2xl w-full border-2 border-blue-400/60 space-y-3"
          >
            <div className="flex justify-between items-center text-white">
              <span className="text-xs font-mono font-black text-sky-300">UPLOADED PHOTO EVIDENCE</span>
              <button
                type="button"
                onClick={() => setLightboxUrl(null)}
                className="p-1.5 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="rounded-2xl overflow-hidden bg-black flex items-center justify-center max-h-[72vh]">
              <img src={lightboxUrl} alt="Full Evidence" className="max-h-[70vh] w-auto object-contain" />
            </div>
          </div>
        </div>
      )}

      {/* DELETE CONFIRMATION MODAL */}
      {ticketToDelete && (
        <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 w-full max-w-sm border-2 border-rose-400 shadow-[0_10px_0_#9f1239,0_25px_50px_rgba(0,0,0,0.5)] space-y-4 text-center">
            <div className="w-12 h-12 bg-rose-100 text-rose-600 rounded-2xl flex items-center justify-center mx-auto border border-rose-200">
              <Trash2 className="w-6 h-6" />
            </div>

            <div className="space-y-1">
              <h3 className="text-base font-black text-slate-900">Delete My Request?</h3>
              <p className="text-xs text-slate-500 font-medium">
                Are you sure you want to delete request{' '}
                <span className="font-black text-slate-900">{ticketToDelete.ticketNo}</span> ({ticketToDelete.title})?
              </p>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setTicketToDelete(null)}
                className="flex-1 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black rounded-xl transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                className="flex-1 py-2.5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-black rounded-xl transition cursor-pointer shadow-[0_4px_0_#881337]"
              >
                Delete Request
              </button>
            </div>
          </div>
        </div>
      )}

      {/* EDIT MY REQUEST MODAL (REPORT DETAILS ONLY — STATUS IS READ-ONLY / ADMIN-MANAGED) */}
      {editingTicket && (
        <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveEditedTicket}
            className="bg-white rounded-3xl p-6 w-full max-w-md border-2 border-blue-400 shadow-[0_12px_0_#1e3a8a,0_25px_50px_rgba(0,0,0,0.5)] space-y-4 max-h-[92vh] overflow-y-auto"
          >
            <div className="flex justify-between items-center border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-blue-600" /> Edit My Request ({editingTicket.ticketNo})
                </h3>
                <p className="text-[10.5px] text-slate-500 font-medium">
                  Admin Status: <strong className="text-blue-700">{editingTicket.status}</strong> (Read-Only)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingTicket(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs font-bold text-slate-700">
              <div>
                <label className="block mb-1">Issue Title</label>
                <input
                  type="text"
                  value={editingTicket.title}
                  onChange={(e) => setEditingTicket({ ...editingTicket, title: e.target.value })}
                  className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl font-black text-slate-900 outline-none focus:border-blue-600"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1">Laboratory</label>
                  <input
                    type="text"
                    list="lab-room-suggestions"
                    value={editingTicket.lab}
                    onChange={(e) => setEditingTicket({ ...editingTicket, lab: e.target.value })}
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl font-bold text-slate-900 outline-none focus:border-blue-600"
                    required
                  />
                </div>
                <div>
                  <label className="block mb-1">Workstation</label>
                  <input
                    type="text"
                    list="ws-code-suggestions"
                    value={editingTicket.workstation}
                    onChange={(e) => setEditingTicket({ ...editingTicket, workstation: e.target.value })}
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl font-mono font-black text-slate-900 outline-none focus:border-blue-600"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1">Category</label>
                  <select
                    value={editingTicket.category}
                    onChange={(e) => setEditingTicket({ ...editingTicket, category: e.target.value })}
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl font-bold text-slate-900 outline-none focus:border-blue-600"
                  >
                    <option value="Hardware Issue">Hardware Issue</option>
                    <option value="Software / OS">Software / OS</option>
                    <option value="Network / Connectivity">Network / Connectivity</option>
                    <option value="Peripheral / Cable">Peripheral / Cable</option>
                    <option value="Facility / Power">Facility / Power</option>
                  </select>
                </div>
                <div>
                  <label className="block mb-1">Priority</label>
                  <select
                    value={editingTicket.priority}
                    onChange={(e) =>
                      setEditingTicket({ ...editingTicket, priority: e.target.value as PriorityLevel })
                    }
                    className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl font-black text-slate-900 outline-none focus:border-blue-600"
                  >
                    <option value="Low">Low</option>
                    <option value="Medium">Medium</option>
                    <option value="High">High</option>
                    <option value="Urgent">Urgent</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block mb-1">Description</label>
                <textarea
                  rows={3}
                  value={editingTicket.description}
                  onChange={(e) => setEditingTicket({ ...editingTicket, description: e.target.value })}
                  className="w-full bg-slate-50 border-2 border-slate-300 p-2.5 rounded-xl text-slate-900 outline-none focus:border-blue-600 resize-none"
                  required
                />
              </div>

              <div>
                <label className="block mb-1">Photo Evidence</label>
                {editingTicket.attachmentUrl ? (
                  <div className="relative rounded-2xl overflow-hidden border-2 border-blue-300">
                    <img src={editingTicket.attachmentUrl} alt="Evidence" className="w-full h-28 object-cover" />
                    <button
                      type="button"
                      onClick={() => setEditingTicket({ ...editingTicket, attachmentUrl: undefined })}
                      className="absolute top-2 right-2 p-1.5 bg-rose-600 text-white rounded-full cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => editFileInputRef.current?.click()}
                    className="w-full py-2.5 bg-slate-50 hover:bg-blue-50 border-2 border-dashed border-slate-300 rounded-xl text-slate-600 font-black flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Upload className="w-4 h-4 text-blue-600" /> Attach Photo
                  </button>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingTicket(null)}
                className="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl text-xs font-black cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="prob-btn-3d px-5 py-2 bg-blue-600 text-white rounded-xl text-xs font-black cursor-pointer"
              >
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {/* READ-ONLY FULL REQUEST DETAILS & LIVE ADMIN PROGRESS MODAL */}
      {selectedTicketView && (
        <div
          onClick={() => setSelectedTicketView(null)}
          className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-3xl p-6 w-full max-w-lg border-2 border-blue-400 shadow-[0_12px_0_#1e3a8a,0_25px_50px_rgba(0,0,0,0.5)] space-y-4 max-h-[92vh] overflow-y-auto"
          >
            <div className="flex justify-between items-center border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <FileText className="w-5 h-5 text-blue-600" />
                <h3 className="text-base font-black text-slate-900">
                  Request Details — {selectedTicketView.ticketNo}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTicketView(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-gradient-to-r from-slate-900 via-blue-900 to-slate-900 text-white p-4 rounded-2xl border border-blue-400/40 flex items-center justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`px-2 py-0.5 rounded-md font-mono text-[9.5px] font-black ${getStatusBadge(
                      selectedTicketView.status
                    )}`}
                  >
                    {selectedTicketView.status}
                  </span>
                  <span className="text-[10px] font-mono text-sky-300 font-bold">
                    {selectedTicketView.category} • {selectedTicketView.priority}
                  </span>
                </div>
                <p className="font-black text-white text-sm">{selectedTicketView.title}</p>
                <p className="text-xs font-mono text-slate-300">
                  {selectedTicketView.lab} •{' '}
                  <strong className="text-sky-300">{selectedTicketView.workstation}</strong>
                </p>
              </div>
              <div className="p-1.5 rounded-2xl bg-slate-950/80 border border-slate-700 shrink-0">
                <MiniFaultPcRig
                  status={selectedTicketView.status}
                  priority={selectedTicketView.priority}
                  wsCode={selectedTicketView.workstation}
                  size="lg"
                />
              </div>
            </div>

            <div className="space-y-3 text-xs">
              {/* READ-ONLY LIVE ADMIN STATUS TRACKER */}
              <div className="space-y-1">
                <span className="text-[10px] font-mono font-black text-blue-700 uppercase block">
                  Live Admin Repair Progress (Read-Only):
                </span>
                <AdminProgressTracker status={selectedTicketView.status} />
              </div>

              <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200">
                <span className="text-[10px] text-slate-400 font-black uppercase block mb-1">
                  Full Diagnostic Description
                </span>
                <p className="text-slate-800 leading-relaxed font-semibold whitespace-pre-wrap">
                  {selectedTicketView.description}
                </p>
              </div>

              {selectedTicketView.attachmentUrl && (
                <div>
                  <span className="text-[10px] text-slate-400 font-black uppercase block mb-1">
                    Attached Photo Evidence
                  </span>
                  <img
                    src={selectedTicketView.attachmentUrl}
                    alt="Evidence"
                    onClick={() => setLightboxUrl(selectedTicketView.attachmentUrl!)}
                    className="w-full max-h-52 object-contain bg-slate-950 rounded-2xl border-2 border-slate-200 cursor-pointer"
                  />
                </div>
              )}

              {selectedTicketView.timeline && selectedTicketView.timeline.length > 0 && (
                <div className="pt-1">
                  <span className="text-[10px] text-slate-400 font-black uppercase block mb-1.5">
                    Activity Timeline
                  </span>
                  <div className="space-y-1.5 max-h-28 overflow-y-auto pr-1">
                    {selectedTicketView.timeline.map((item, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between p-2.5 bg-slate-50 rounded-xl border border-slate-200 text-[11px]"
                      >
                        <span className="font-black text-slate-800">{item.status}</span>
                        <span className="text-slate-500 font-mono text-[10px]">
                          {item.date} • {item.updatedBy}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const target = selectedTicketView;
                    setSelectedTicketView(null);
                    setEditingTicket(target);
                  }}
                  className="px-4 py-2 bg-blue-50 hover:bg-blue-600 text-blue-700 hover:text-white rounded-xl text-xs font-black border border-blue-200 transition cursor-pointer flex items-center gap-1"
                >
                  <Edit3 className="w-3.5 h-3.5" /> Edit Request
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = selectedTicketView;
                    setSelectedTicketView(null);
                    setTicketToDelete(target);
                  }}
                  className="px-4 py-2 bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white rounded-xl text-xs font-black border border-rose-200 transition cursor-pointer flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </button>
              </div>

              <button
                type="button"
                onClick={() => setSelectedTicketView(null)}
                className="px-5 py-2 bg-slate-900 text-sky-300 rounded-xl text-xs font-black cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ReportProblemView;