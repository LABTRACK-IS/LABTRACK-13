import '@/components/SkeletonLoader3D';
import React, { useState, useRef, useEffect, useCallback, useMemo, useLayoutEffect } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, Clock, CheckCircle2,
  X, Home, Bell, User, Send, ShieldAlert, Laptop,
  Trash2, ChevronRight, BookOpen, LogOut, ChevronDown,
  Award, Download, ShieldCheck,
  QrCode, Activity, FileText, Sparkles, MapPin,
  UserCheck, Zap, Monitor, Check, Calendar,
  Printer, Wrench, RefreshCw, Loader2
} from 'lucide-react';
import { usePcSession } from '@/hooks/usePcSession';
import { apiClient } from '@/lib/api-client';
import { useAuth } from '@/context/auth-context';

const COMPLETE_PROBLEM_CATEGORIES = [
  'No Display / Black Screen',
  'No Power / Will Not Turn On',
  'Keyboard Problem / Keys Not Working',
  'Mouse Disconnected / Unresponsive',
  'Monitor Flicker / Glitch / Lines',
  'Internet / Network Offline',
  'Audio / Headset No Sound',
  'Software / OS / Application Error',
  'System Lag / Freezing / Slow OS',
  'Missing Equipment / Stolen Cable',
  'Physical Damage / Broken Desk or Chair',
  'Overheating / Noisy Fan',
  'Others'
];

// ============================================================================
// PRESENCE SENSOR & AUTOMATION TIMINGS
// ============================================================================
const TAB_SWITCH_GRACE_MS = 60_000;      // 60s Green tolerance kapag lumipat ng tab saglit
const MAX_AWAY_ABANDON_MS = 600_000;     // 10 mins away -> automatic timeout
const YELLOW_TO_MODAL_DELAY_MS = 3_000;  // 3s Yellow warning kapag AFK sa page bago ang 59s modal
const AFK_IDLE_THRESHOLD_MS = 300_000;   // 5 mins walang galaw sa page -> Yellow -> 59s modal
const WARNING_COUNTDOWN_SECONDS = 59;    // 59s countdown bago auto-logout
const HEARTBEAT_INTERVAL_MS = 59_000;    // 59s periodic backend heartbeat sync
const REALTIME_POLL_MS = 10_000;         // 10s live backend poll for reservations, labs, maintenance & notifs

const SESSION_STARTED_AT_KEY = 'labtrack_session_started_at';
const WARNING_DEADLINE_KEY = 'labtrack_warning_deadline';
const HIDDEN_AT_KEY = 'labtrack_hidden_at';
const REALTIME_CHANNEL_NAME = 'labtrack_realtime_bus';

interface WorkstationBlockInfo {
  blocked: true;
  mode: 'Maintenance' | 'Offline';
  title: string;
  reason: string;
  lab: string;
  station: string;
  scheduledDate?: string;
  category?: string;
}

interface StudentNotificationItem {
  id: string;
  dbId?: string;
  title: string;
  desc: string;
  time: string;
  unread: boolean;
  timestampMs: number;
}

interface LiveSessionRecord {
  sessionId: string;
  workstationId: string | null;
  workstationCode: string;
  laboratoryId: string | null;
  laboratoryName: string;
  campusName: string;
  timeInUtc: string;
  studentId: string;
  studentName: string;
}

const parsePcNumber = (val: any): number | null => {
  if (!val) return null;
  const str = String(val).toUpperCase().trim();
  const match = str.match(/\d+/);
  return match ? parseInt(match[0], 10) : null;
};

const formatPcCode = (val: any): string => {
  const num = parsePcNumber(val);
  return num !== null ? `PC-${String(num).padStart(3, '0')}` : String(val || '').toUpperCase().trim();
};

// DYNAMIC WS FORMAT HELPER (PC-001 -> WS-01, PC-005 -> WS-05)
const formatWs = (val: any) => {
  if (!val) return 'WS-00';
  const num = parsePcNumber(val);
  return num !== null ? `WS-${String(num).padStart(2, '0')}` : 'WS-00';
};

const unwrapList = (res: any): any[] => {
  const root = res?.data;
  if (!root) return [];
  const inner = root.data ?? root;
  if (Array.isArray(inner)) return inner;
  if (Array.isArray(inner?.items)) return inner.items;
  if (Array.isArray(inner?.records)) return inner.records;
  if (Array.isArray(inner?.results)) return inner.results;
  return [];
};

const labsMatch = (labA: string, labB: string): boolean => {
  const a = String(labA || '').toLowerCase().trim();
  const b = String(labB || '').toLowerCase().trim();
  if (!a || !b || a === 'all' || b === 'all' || a === 'all labs' || b === 'all labs') {
    return true;
  }
  const numA = a.match(/comlab\s*(\d+)|lab\s*(\d+)|cl-?0?(\d+)/i);
  const numB = b.match(/comlab\s*(\d+)|lab\s*(\d+)|cl-?0?(\d+)/i);
  const digitA = numA ? (numA[1] || numA[2] || numA[3]) : null;
  const digitB = numB ? (numB[1] || numB[2] || numB[3]) : null;
  if (digitA && digitB) return digitA === digitB;

  const shortA = a.split('(')[0].trim();
  const shortB = b.split('(')[0].trim();
  return a.includes(shortB) || b.includes(shortA);
};

const doesPcMatchMaintenanceRange = (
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

const evaluateBackendWorkstationBlock = (
  pcCode: string,
  labHint: string,
  workstations: any[],
  maintTasks: any[],
  openReports: any[]
): WorkstationBlockInfo | null => {
  if (!pcCode || pcCode === 'FULL' || pcCode === 'SYNCING') return null;
  const cleanPc = pcCode.trim().toUpperCase();
  const targetNum = parsePcNumber(cleanPc);

  const matchedNode = workstations.find((w: any) => {
    const wCode = String(w.workstationCode || w.pcNumber || w.code || w.name || '').trim().toUpperCase();
    const wLab = String(w.laboratoryName || w.labName || w.labRoom || w.lab || '');
    if (labHint && wLab && !labsMatch(wLab, labHint)) return false;
    if (wCode === cleanPc) return true;
    const wNum = parsePcNumber(wCode);
    return targetNum !== null && wNum !== null && wNum === targetNum;
  });

  const effectiveLab = String(
    matchedNode?.laboratoryName ||
    matchedNode?.labName ||
    matchedNode?.labRoom ||
    labHint ||
    ''
  );

  // 1. Live Backend Maintenance Tasks
  const activeMaint = maintTasks.find((t: any) => {
    if (!t) return false;
    const st = String(t.status || '').toUpperCase();
    if (st === 'COMPLETED' || st === 'DONE' || st === 'CANCELLED') return false;
    const range = String(t.pcRange || t.workstationCode || t.workstation || t.targetPcs || '');
    const tLab = String(t.laboratoryName || t.labName || t.lab || '');
    return doesPcMatchMaintenanceRange(cleanPc, effectiveLab, range, tLab);
  });

  if (activeMaint) {
    return {
      blocked: true,
      mode: 'Maintenance',
      title: activeMaint.title || 'Scheduled Preventive Maintenance',
      reason:
        activeMaint.notes ||
        activeMaint.description ||
        `${cleanPc} is currently included in active ${activeMaint.category || 'PREVENTIVE'} maintenance.`,
      lab: activeMaint.laboratoryName || activeMaint.labName || activeMaint.lab || effectiveLab,
      station: cleanPc,
      scheduledDate: activeMaint.scheduledDate || activeMaint.scheduledDateUtc,
      category: activeMaint.category
    };
  }

  // 2. Authoritative Backend Workstation Status
  if (matchedNode) {
    const rawSt = String(matchedNode.availabilityStatus || matchedNode.status || '').toUpperCase();
    if (rawSt.includes('MAINT') || rawSt === 'UNDER_REPAIR') {
      return {
        blocked: true,
        mode: 'Maintenance',
        title: 'Workstation Under Maintenance',
        reason:
          matchedNode.maintenanceReason ||
          matchedNode.notes ||
          `${cleanPc} is locked by the Lab Administrator for maintenance.`,
        lab: effectiveLab,
        station: cleanPc
      };
    }
    if (rawSt === 'OFFLINE' || rawSt === 'OUT_OF_ORDER' || rawSt === 'DEFECTIVE' || rawSt === 'UNAVAILABLE') {
      return {
        blocked: true,
        mode: 'Offline',
        title: 'Workstation Offline / Out of Order',
        reason:
          matchedNode.notes ||
          `${cleanPc} is currently offline or out of order. Please scan another available workstation.`,
        lab: effectiveLab,
        station: cleanPc
      };
    }
  }

  // 3. Open Blocking Service Desk Hardware Reports from Backend
  const openReport = openReports.find((r: any) => {
    if (!r) return false;
    const st = String(r.status || '').toUpperCase();
    if (st === 'RESOLVED' || st === 'CLOSED' || st === 'DISMISSED') return false;
    const severity = String(r.severity || r.priority || '').toUpperCase();
    const isBlocking = Boolean(r.locksWorkstation) || severity === 'CRITICAL' || st === 'IN_PROGRESS';
    if (!isBlocking) return false;
    const rCode = String(r.workstationCode || r.workstation || r.pcNumber || '').trim().toUpperCase();
    if (!rCode) return false;
    if (rCode === cleanPc) return true;
    const rNum = parsePcNumber(rCode);
    return targetNum !== null && rNum !== null && rNum === targetNum;
  });

  if (openReport) {
    return {
      blocked: true,
      mode: 'Maintenance',
      title: 'Workstation Under Repair',
      reason: openReport.description || `An active service ticket is currently open for ${cleanPc}.`,
      lab: openReport.labName || openReport.laboratoryName || effectiveLab,
      station: cleanPc,
      category: openReport.category || 'HARDWARE'
    };
  }

  return null;
};

const broadcastRealtimePing = (type: string, payload?: any) => {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(REALTIME_CHANNEL_NAME);
      ch.postMessage({ type, payload, ts: Date.now() });
      ch.close();
    }
  } catch {}
};

const getOrCreateSessionUuid = (): string => {
  try {
    let id = sessionStorage.getItem('labtrack_session_uuid');
    if (!id) {
      id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
              const r = (Math.random() * 16) | 0;
              const v = c === 'x' ? r : (r & 0x3) | 0x8;
              return v.toString(16);
            });
      sessionStorage.setItem('labtrack_session_uuid', id);
    }
    return id;
  } catch {
    return 'temp-' + Date.now();
  }
};

const getOrCreateSessionStartMs = (): number => {
  try {
    const saved = sessionStorage.getItem(SESSION_STARTED_AT_KEY);
    if (saved) {
      const parsed = Number(saved);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    const now = Date.now();
    sessionStorage.setItem(SESSION_STARTED_AT_KEY, String(now));
    return now;
  } catch {
    return Date.now();
  }
};

const getApiBaseUrl = (): string => {
  const base = (apiClient.defaults?.baseURL || '').trim();
  return base.replace(/\/+$/, '');
};

const sendKeepalivePost = (endpoint: string, payload: Record<string, any>) => {
  const url = `${getApiBaseUrl()}${endpoint}`;
  const body = JSON.stringify(payload);
  const token = sessionStorage.getItem('labtrack_token');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  try {
    fetch(url, {
      method: 'POST',
      headers,
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
    try {
      if (navigator.sendBeacon) {
        const blob = new Blob([body], { type: 'application/json' });
        navigator.sendBeacon(url, blob);
      }
    } catch {}
  }
};

const formatDateTimeShort = (isoOrDate?: string | number | Date | null): string => {
  if (!isoOrDate) return 'Just now';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return 'Just now';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
};

// Optimize uploaded phone/PC image so Admin Portal renders it crisply without payload rejections
const compressPhotoForUpload = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const rawDataUrl = String(reader.result || '');
      const img = new Image();
      img.onerror = () => resolve(rawDataUrl);
      img.onload = () => {
        try {
          const maxDim = 1280;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(rawDataUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          const optimized = canvas.toDataURL('image/jpeg', 0.82);
          resolve(optimized || rawDataUrl);
        } catch {
          resolve(rawDataUrl);
        }
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
  });

export const StudentPortalPage: React.FC = () => {
  const { user } = useAuth();
  const { workstationId: pathParam } = useParams<{ workstationId: string }>();
  const [searchParams] = useSearchParams();

  const pcFromQuery = searchParams.get('pc');
  const labFromQuery = searchParams.get('lab');
  const campusFromQuery = searchParams.get('campus');
  const capacityFromQuery = parseInt(searchParams.get('capacity') || '61', 10);

  const hasEntryParams = Boolean(labFromQuery || pcFromQuery || pathParam);

  const [sessionRecord, setSessionRecord] = useState<LiveSessionRecord | null>(null);
  const [assignedPc, setAssignedPc] = useState<string>(() => {
    const raw = pcFromQuery || pathParam;
    if (raw) return formatPcCode(raw);
    const saved = sessionStorage.getItem('labtrack_claimed_pc');
    return saved && saved !== 'PC-FULL' ? saved : 'SYNCING';
  });
  const [isInitializingSession, setIsInitializingSession] = useState<boolean>(hasEntryParams);
  const [workstationBlock, setWorkstationBlock] = useState<WorkstationBlockInfo | null>(null);
  const [liveBannerToast, setLiveBannerToast] = useState<{ title: string; desc: string } | null>(null);

  // Real Backend Data (Zero localStorage, Zero Hardcode)
  const [notifications, setNotifications] = useState<StudentNotificationItem[]>([]);
  const [historyData, setHistoryData] = useState<any[]>([]);
  const [liveLabs, setLiveLabs] = useState<any[]>([]);
  const [studentReportsCount, setStudentReportsCount] = useState<number>(0);
  const [matchedWorkstationMeta, setMatchedWorkstationMeta] = useState<any | null>(null);

  // Real Backend Telemetry Metrics
  const [apiLatencyMs, setApiLatencyMs] = useState<number>(0);
  const [heartbeatStats, setHeartbeatStats] = useState<{ sent: number; ok: number }>({ sent: 0, ok: 0 });

  const sessionUuidRef = useRef<string>(getOrCreateSessionUuid());
  const sessionStartMsRef = useRef<number>(getOrCreateSessionStartMs());
  const hasRecordedTimeInRef = useRef<boolean>(false);
  const dismissedNotifIdsRef = useRef<Set<string>>(new Set());
  const seenNotifIdsRef = useRef<Set<string>>(new Set());
  const initialNotifSyncDoneRef = useRef<boolean>(false);

  const { endSession } = usePcSession(sessionUuidRef.current);

  const displayStation = sessionRecord?.workstationCode || assignedPc;

  const studentName = useMemo(() => {
    if (user) {
      const full = `${user.firstName || ''} ${user.lastName || ''}`.trim();
      if (full) return full;
    }
    if (sessionRecord?.studentName) return sessionRecord.studentName;
    return 'Student';
  }, [user, sessionRecord]);

  const studentInitial = studentName.charAt(0).toUpperCase() || 'S';

  const realStudentId = useMemo(() => {
    const u = user as any;
    const fromAuth = u?.institutionalId || u?.studentId || u?.idNumber || u?.username;
    if (fromAuth) return String(fromAuth);
    if (sessionRecord?.studentId) return sessionRecord.studentId;
    return `SES-${sessionUuidRef.current.slice(0, 8).toUpperCase()}`;
  }, [user, sessionRecord]);

  const scannedLocation = useMemo(() => {
    const matchedLab = liveLabs.find((l: any) =>
      labsMatch(
        String(l.name || l.laboratoryName || l.roomName || ''),
        String(sessionRecord?.laboratoryName || labFromQuery || matchedWorkstationMeta?.laboratoryName || '')
      )
    );
    return {
      campus:
        sessionRecord?.campusName ||
        campusFromQuery ||
        matchedLab?.campusName ||
        matchedLab?.campus ||
        matchedWorkstationMeta?.campusName ||
        'JRMSU Main Campus',
      lab:
        sessionRecord?.laboratoryName ||
        matchedWorkstationMeta?.laboratoryName ||
        matchedWorkstationMeta?.labName ||
        matchedLab?.name ||
        labFromQuery ||
        'Computer Laboratory',
      station: displayStation,
    };
  }, [sessionRecord, campusFromQuery, labFromQuery, liveLabs, matchedWorkstationMeta, displayStation]);

  const [activeTab, setActiveTab] = useState<'home' | 'history' | 'notifications' | 'profile'>(() => {
    try {
      const saved = sessionStorage.getItem('labtrack_student_tab');
      if (saved === 'home' || saved === 'history' || saved === 'notifications' || saved === 'profile') {
        return saved;
      }
    } catch {}
    return 'home';
  });

  useEffect(() => {
    try {
      sessionStorage.setItem('labtrack_student_tab', activeTab);
    } catch {}
  }, [activeTab]);

  const prevStudentTabRef = useRef(activeTab);
  useLayoutEffect(() => {
    if (prevStudentTabRef.current === activeTab) return;
    prevStudentTabRef.current = activeTab;
    (window as any).__ltTriggerPortalSkeleton?.(850);
  }, [activeTab]);

  const [showReportModal, setShowReportModal] = useState(false);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showDigitalIdModal, setShowDigitalIdModal] = useState(false);
  const [showTelemetryModal, setShowTelemetryModal] = useState(false);
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [selectedReportDetail, setSelectedReportDetail] = useState<any | null>(null);

  const [selectedCategory, setSelectedCategory] = useState('');
  const [categorySearchQuery, setCategorySearchQuery] = useState('');
  const [isCategoryDropdownOpen, setIsCategoryDropdownOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isPickingFileRef = useRef<boolean>(false);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [isSubmittingReport, setIsSubmittingReport] = useState(false);
  const [reportSuccess, setReportSuccess] = useState(false);
  const [reportError, setReportError] = useState('');

  const [sessionSeconds, setSessionSeconds] = useState<number>(() =>
    Math.max(0, Math.floor((Date.now() - sessionStartMsRef.current) / 1000))
  );
  const [currentDateStr, setCurrentDateStr] = useState('');
  const [currentTimeStr, setCurrentTimeStr] = useState('');
  const [isUserActive, setIsUserActive] = useState(true);

  // --- 59-SECOND PRESENCE SENSOR & COUNTDOWN STATE ---
  const [showInactivityWarning, setShowInactivityWarning] = useState<boolean>(() => {
    try {
      const savedDeadline = Number(sessionStorage.getItem(WARNING_DEADLINE_KEY) || 0);
      return savedDeadline > Date.now();
    } catch { return false; }
  });
  const [isAway, setIsAway] = useState<boolean>(() => {
    try {
      const savedDeadline = Number(sessionStorage.getItem(WARNING_DEADLINE_KEY) || 0);
      return savedDeadline > Date.now();
    } catch { return false; }
  });
  const [inactivityCountdown, setInactivityCountdown] = useState<number>(() => {
    try {
      const savedDeadline = Number(sessionStorage.getItem(WARNING_DEADLINE_KEY) || 0);
      if (savedDeadline > Date.now()) {
        return Math.max(1, Math.min(WARNING_COUNTDOWN_SECONDS, Math.ceil((savedDeadline - Date.now()) / 1000)));
      }
    } catch {}
    return WARNING_COUNTDOWN_SECONDS;
  });

  const isLoggingOutRef = useRef<boolean>(false);
  const isAwayRef = useRef<boolean>(isAway);
  const showWarningRef = useRef<boolean>(showInactivityWarning);
  const warningDeadlineRef = useRef<number | null>(null);
  const hiddenAtRef = useRef<number | null>(null);
  const lastActivityMsRef = useRef<number>(Date.now());
  const graceTimerRef = useRef<number | null>(null);
  const abandonTimerRef = useRef<number | null>(null);
  const yellowDelayTimerRef = useRef<number | null>(null);

  useEffect(() => { isAwayRef.current = isAway; }, [isAway]);
  useEffect(() => { showWarningRef.current = showInactivityWarning; }, [showInactivityWarning]);

  const clearPendingSensorTimers = useCallback(() => {
    if (graceTimerRef.current !== null) {
      window.clearTimeout(graceTimerRef.current);
      graceTimerRef.current = null;
    }
    if (abandonTimerRef.current !== null) {
      window.clearTimeout(abandonTimerRef.current);
      abandonTimerRef.current = null;
    }
    if (yellowDelayTimerRef.current !== null) {
      window.clearTimeout(yellowDelayTimerRef.current);
      yellowDelayTimerRef.current = null;
    }
  }, []);

  const showToastNotice = useCallback((title: string, desc: string) => {
    setLiveBannerToast({ title, desc });
    window.setTimeout(() => {
      setLiveBannerToast((cur) => (cur?.title === title && cur?.desc === desc ? null : cur));
    }, 6500);
  }, []);

  // Strict per-student history filter: student ONLY ever sees their own sessions, never other students'
  const filterOwnHistorySessions = useCallback(
    (items: any[], currentPcCode: string) => {
      const u = user as any;
      const myUserId = String(u?.id || u?.userId || '').toLowerCase().trim();
      const myEmail = String(u?.email || '').toLowerCase().trim();
      const myStudentId = String(realStudentId || '').toLowerCase().trim();
      const myName = String(studentName || '').toLowerCase().trim();
      const myPcNum = parsePcNumber(currentPcCode);
      const mySessionId = String(sessionUuidRef.current || '').toLowerCase().trim();

      return items.filter((s: any) => {
        if (!s) return false;
        const sSessionId = String(s.id || s.sessionId || '').toLowerCase().trim();
        if (mySessionId && sSessionId && sSessionId === mySessionId) return true;

        const sUserId = String(s.userId || s.studentUserId || '').toLowerCase().trim();
        const sEmail = String(s.userEmail || s.email || s.studentEmail || '').toLowerCase().trim();
        const sStudentId = String(s.studentId || s.institutionalId || '').toLowerCase().trim();
        const sName = String(s.studentName || s.userName || '').toLowerCase().trim();

        // If the user is authenticated, match strictly by user identity
        if (myUserId || myEmail) {
          if (myUserId && sUserId && sUserId === myUserId) return true;
          if (myEmail && sEmail && sEmail === myEmail) return true;
          if (myStudentId && sStudentId && sStudentId === myStudentId) return true;
          if (myName && myName !== 'student' && sName && sName === myName) return true;
          // If the record explicitly belongs to someone else, exclude it
          if (sUserId || sEmail || sStudentId) return false;
        }

        // For anonymous kiosk QR sessions, isolate strictly to this student's sessionId / studentId / workstation
        if (sStudentId && myStudentId && sStudentId === myStudentId) return true;
        if (sStudentId && myStudentId && sStudentId !== myStudentId) return false;

        const sPcNum = parsePcNumber(s.workstationCode || s.workstationNumber || s.pcNumber || s.workstationId);
        return myPcNum !== null && sPcNum !== null && sPcNum === myPcNum;
      });
    },
    [user, realStudentId, studentName]
  );

  // ============================================================================
  // LIVE BACKEND SYNC (WORKSTATIONS, MAINTENANCE, LABS, RESERVATIONS, NOTIFS, OWN HISTORY)
  // ============================================================================
  const syncLiveBackendState = useCallback(async (targetPcOverride?: string) => {
    const [wsRes, labsRes, maintRes, reportsRes, resvRes, notifsRes, histRes] = await Promise.all([
      apiClient.get('/api/v1/workstations').catch(() => null),
      apiClient.get('/api/v1/laboratories').catch(() => null),
      apiClient.get('/api/v1/maintenance').catch(() => null),
      apiClient.get('/api/v1/problem-reports').catch(() => null),
      apiClient.get('/api/v1/reservations').catch(() => null),
      apiClient.get('/api/v1/notifications').catch(() => null),
      apiClient.get('/api/v1/pc-usage/history').catch(() => null),
    ]);

    const workstations = unwrapList(wsRes);
    const labs = unwrapList(labsRes);
    const maintTasks = unwrapList(maintRes);
    const reports = unwrapList(reportsRes);
    const reservations = unwrapList(resvRes);
    const backendNotifs = unwrapList(notifsRes);
    const allHistory = unwrapList(histRes);

    setLiveLabs(labs);

    const pcToCheck = targetPcOverride || displayStation;
    const labHint = labFromQuery || sessionRecord?.laboratoryName || '';

    // Filter history strictly to THIS student only
    setHistoryData(filterOwnHistorySessions(allHistory, pcToCheck));

    // Count reports submitted for this workstation / by this student
    const myReports = reports.filter((r: any) => {
      const rPc = parsePcNumber(r.workstationCode || r.workstation || r.pcNumber);
      const myPc = parsePcNumber(pcToCheck);
      const rBy = String(r.reportedById || '').toLowerCase();
      return (myPc !== null && rPc === myPc) || (rBy && rBy === realStudentId.toLowerCase());
    });
    setStudentReportsCount(myReports.length);

    if (pcToCheck && pcToCheck !== 'FULL' && pcToCheck !== 'SYNCING') {
      const targetNum = parsePcNumber(pcToCheck);
      const node = workstations.find((w: any) => {
        const wCode = String(w.workstationCode || w.pcNumber || w.code || w.name || '').trim().toUpperCase();
        const wLab = String(w.laboratoryName || w.labName || w.labRoom || '');
        if (labHint && wLab && !labsMatch(wLab, labHint)) return false;
        if (wCode === pcToCheck.toUpperCase()) return true;
        const wNum = parsePcNumber(wCode);
        return targetNum !== null && wNum !== null && wNum === targetNum;
      });
      if (node) setMatchedWorkstationMeta(node);

      const block = evaluateBackendWorkstationBlock(pcToCheck, labHint, workstations, maintTasks, reports);
      setWorkstationBlock(block);
    }

    // Build real-time notifications from Backend Notifications + Instructor Reservations + Newly Added Labs
    const merged: StudentNotificationItem[] = [];

    backendNotifs.forEach((n: any) => {
      const id = String(n.id || n.notificationId || '');
      if (!id || dismissedNotifIdsRef.current.has(id)) return;
      const createdMs = n.createdAtUtc ? new Date(n.createdAtUtc).getTime() : Date.now();
      merged.push({
        id,
        dbId: id,
        title: n.title || n.subject || 'Notification',
        desc: n.message || n.body || n.content || '',
        time: formatDateTimeShort(n.createdAtUtc || createdMs),
        unread: !(n.isRead || n.readAtUtc),
        timestampMs: Number.isFinite(createdMs) ? createdMs : Date.now(),
      });
    });

    // Real Instructor Reservations from PostgreSQL -> notify students live
    reservations.forEach((r: any) => {
      const rawId = r.id || r.reservationId;
      if (!rawId) return;
      const rId = `resv-${rawId}`;
      if (dismissedNotifIdsRef.current.has(rId)) return;
      const status = String(r.status || '').toUpperCase();
      if (status === 'REJECTED' || status === 'CANCELLED') return;

      const rLab = String(r.laboratoryName || r.labName || r.roomName || 'Computer Laboratory');
      if (labHint && !labsMatch(rLab, labHint)) return;

      const instructorName = String(
        r.instructorName || r.requestedByName || r.facultyName || r.createdByName || 'Instructor'
      );
      const subject = String(r.subject || r.courseTitle || r.purpose || 'Laboratory Class');
      const startTime = r.startTimeUtc || r.startTime || r.reservationDate || r.createdAtUtc;
      const ts = startTime ? new Date(startTime).getTime() : Date.now();

      merged.push({
        id: rId,
        title: `Instructor Reservation • ${rLab}`,
        desc: `${instructorName} reserved ${rLab} for ${subject} (${status || 'SCHEDULED'}).`,
        time: formatDateTimeShort(startTime),
        unread: !seenNotifIdsRef.current.has(rId),
        timestampMs: Number.isFinite(ts) ? ts : Date.now(),
      });
    });

    // Real Newly Added Laboratories from PostgreSQL -> notify students live
    const recentCutoffMs = Date.now() - 24 * 60 * 60 * 1000;
    labs.forEach((l: any) => {
      const rawId = l.id || l.laboratoryId;
      const createdMs = l.createdAtUtc ? new Date(l.createdAtUtc).getTime() : 0;
      if (!rawId || !createdMs || createdMs < recentCutoffMs) return;
      const lId = `lab-${rawId}`;
      if (dismissedNotifIdsRef.current.has(lId)) return;

      const labName = String(l.name || l.laboratoryName || 'New Laboratory');
      const cap = l.capacity || l.workstationCount;
      merged.push({
        id: lId,
        title: `New Laboratory Added: ${labName}`,
        desc: `${labName}${l.campusName || l.building ? ` (${l.campusName || l.building})` : ''} is now available${cap ? ` with ${cap} workstations` : ''}.`,
        time: formatDateTimeShort(createdMs),
        unread: !seenNotifIdsRef.current.has(lId),
        timestampMs: createdMs,
      });
    });

    merged.sort((a, b) => b.timestampMs - a.timestampMs);

    if (initialNotifSyncDoneRef.current) {
      const brandNew = merged.find((item) => !seenNotifIdsRef.current.has(item.id));
      if (brandNew) {
        showToastNotice(brandNew.title, brandNew.desc);
      }
    }

    merged.forEach((item) => seenNotifIdsRef.current.add(item.id));
    initialNotifSyncDoneRef.current = true;

    setNotifications((prev) => {
      const readIds = new Set(prev.filter((p) => !p.unread).map((p) => p.id));
      return merged.map((item) => ({
        ...item,
        unread: readIds.has(item.id) ? false : item.unread,
      }));
    });

    return { workstations, labs, maintTasks, reports, reservations };
  }, [displayStation, labFromQuery, sessionRecord?.laboratoryName, filterOwnHistorySessions, realStudentId, showToastNotice]);

  // ============================================================================
  // AUTOMATIC SILENT TIME-IN RECORDING TO ADMIN & INSTRUCTOR DATABASE
  // ============================================================================
  useEffect(() => {
    if (!hasEntryParams) return;
    let cancelled = false;

    const initializeRealSession = async () => {
      setIsInitializingSession(true);

      const [activeRes, syncData] = await Promise.all([
        apiClient.get('/api/v1/pc-usage/active?pageNumber=1&pageSize=1000').catch(() => null),
        syncLiveBackendState(),
      ]);

      if (cancelled) return;

      const workstations = syncData?.workstations || [];
      const labs = syncData?.labs || [];
      const maintTasks = syncData?.maintTasks || [];
      const reports = syncData?.reports || [];
      const activeSessions = unwrapList(activeRes);

      const labHint = labFromQuery || '';
      let targetPc: string | null = null;

      if (pcFromQuery || pathParam) {
        targetPc = formatPcCode(pcFromQuery || pathParam);
      } else {
        const claimedInTab = sessionStorage.getItem('labtrack_claimed_pc');
        if (claimedInTab && claimedInTab !== 'PC-FULL' && claimedInTab !== 'SYNCING') {
          targetPc = claimedInTab;
        } else {
          const occupiedNums = new Set<number>();
          activeSessions.forEach((s: any) => {
            const sLab = String(s.laboratoryName || s.labName || '');
            if (labHint && sLab && !labsMatch(sLab, labHint)) return;
            const rawCode = s.workstationCode || s.workstationNumber || s.pcNumber || s.workstationId || s.pc;
            const num = parsePcNumber(rawCode);
            if (num !== null) occupiedNums.add(num);
          });

          const matchedLab = labs.find((l: any) => labsMatch(String(l.name || l.laboratoryName || ''), labHint));
          const realCapacity = Number(matchedLab?.capacity || matchedLab?.workstationCount || capacityFromQuery || 61);

          for (let i = 1; i <= realCapacity; i++) {
            const candidate = `PC-${String(i).padStart(3, '0')}`;
            if (
              !occupiedNums.has(i) &&
              !evaluateBackendWorkstationBlock(candidate, labHint, workstations, maintTasks, reports)
            ) {
              targetPc = candidate;
              break;
            }
          }
        }
      }

      if (!targetPc) {
        setAssignedPc('FULL');
        setIsInitializingSession(false);
        return;
      }

      setAssignedPc(targetPc);
      try { sessionStorage.setItem('labtrack_claimed_pc', targetPc); } catch {}

      const blockStatus = evaluateBackendWorkstationBlock(targetPc, labHint, workstations, maintTasks, reports);
      setWorkstationBlock(blockStatus);
      if (blockStatus) {
        setIsInitializingSession(false);
        return;
      }

      const targetNum = parsePcNumber(targetPc);
      const wsMatch = workstations.find((w: any) => {
        const wCode = String(w.workstationCode || w.pcNumber || w.code || '').trim().toUpperCase();
        const wLab = String(w.laboratoryName || w.labName || '');
        if (labHint && wLab && !labsMatch(wLab, labHint)) return false;
        if (wCode === targetPc) return true;
        const wNum = parsePcNumber(wCode);
        return targetNum !== null && wNum !== null && wNum === targetNum;
      });
      if (wsMatch) setMatchedWorkstationMeta(wsMatch);

      const labMatch = labs.find((l: any) =>
        labsMatch(String(l.name || l.laboratoryName || ''), String(wsMatch?.laboratoryName || labHint))
      );

      const resolvedLabId = String(
        wsMatch?.laboratoryId || labMatch?.id || labMatch?.laboratoryId || '00000000-0000-0000-0000-000000000000'
      );
      const resolvedLabName = String(
        wsMatch?.laboratoryName || labMatch?.name || labMatch?.laboratoryName || labHint || 'Computer Laboratory'
      );
      const resolvedCampus = String(
        campusFromQuery || labMatch?.campusName || labMatch?.campus || wsMatch?.campusName || 'JRMSU Main Campus'
      );
      const resolvedWorkstationId = wsMatch?.id || wsMatch?.workstationId || null;

      // Silent automatic Time-In registration in PostgreSQL (visible immediately on Admin & Instructor portals)
      if (!hasRecordedTimeInRef.current) {
        hasRecordedTimeInRef.current = true;
        const nowIso = new Date().toISOString();
        const u = user as any;
        const authFullName = user ? `${user.firstName || ''} ${user.lastName || ''}`.trim() : '';
        const authStudentId = u?.institutionalId || u?.studentId || u?.idNumber || '';

        const startedAtPerf = performance.now();
        try {
          const loginResp = await apiClient.post('/api/v1/pc-usage/scan-login-auto', {
            sessionId: sessionUuidRef.current,
            laboratoryId: resolvedLabId,
            laboratoryName: resolvedLabName,
            campusName: resolvedCampus,
            workstationId: resolvedWorkstationId,
            workstationCode: targetPc,
            workstationNumber: targetPc,
            pcNumber: targetPc,
            studentId: authStudentId || undefined,
            studentName: authFullName || undefined,
            userEmail: user?.email || undefined,
            timeInUtc: nowIso,
          });

          const rtt = Math.max(1, Math.round(performance.now() - startedAtPerf));
          setApiLatencyMs(rtt);

          const payload = loginResp?.data?.data || loginResp?.data || {};
          const backendSessionId = String(payload.sessionId || payload.id || sessionUuidRef.current);
          const backendTimeIn = String(payload.sessionStartUtc || payload.timeInUtc || payload.startedAtUtc || nowIso);

          sessionUuidRef.current = backendSessionId;
          try { sessionStorage.setItem('labtrack_session_uuid', backendSessionId); } catch {}
          sessionStartMsRef.current = new Date(backendTimeIn).getTime() || sessionStartMsRef.current;

          if (!cancelled) {
            setSessionRecord({
              sessionId: backendSessionId,
              workstationId: payload.workstationId || resolvedWorkstationId,
              workstationCode: String(payload.workstationCode || targetPc),
              laboratoryId: payload.laboratoryId || resolvedLabId,
              laboratoryName: String(payload.laboratoryName || resolvedLabName),
              campusName: String(payload.campusName || resolvedCampus),
              timeInUtc: backendTimeIn,
              studentId: String(payload.studentId || authStudentId || `SES-${backendSessionId.slice(0, 8).toUpperCase()}`),
              studentName: String(payload.studentName || authFullName || 'Student'),
            });
            setHeartbeatStats({ sent: 1, ok: 1 });
          }

          broadcastRealtimePing('STUDENT_SESSION_STARTED', {
            sessionId: backendSessionId,
            workstationCode: targetPc,
            laboratoryName: resolvedLabName,
            timeInUtc: backendTimeIn,
          });
        } catch {
          if (!cancelled) {
            setSessionRecord({
              sessionId: sessionUuidRef.current,
              workstationId: resolvedWorkstationId,
              workstationCode: targetPc,
              laboratoryId: resolvedLabId,
              laboratoryName: resolvedLabName,
              campusName: resolvedCampus,
              timeInUtc: nowIso,
              studentId: authStudentId || `SES-${sessionUuidRef.current.slice(0, 8).toUpperCase()}`,
              studentName: authFullName || 'Student',
            });
          }
        }
      }

      if (!cancelled) {
        setIsInitializingSession(false);
      }
    };

    void initializeRealSession();
    return () => {
      cancelled = true;
    };
  }, [hasEntryParams, pcFromQuery, pathParam, labFromQuery, campusFromQuery, capacityFromQuery, user, syncLiveBackendState]);

  // Real-Time Polling + BroadcastChannel Ping Listener (Zero localStorage)
  useEffect(() => {
    if (!hasEntryParams) return;

    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel(REALTIME_CHANNEL_NAME);
        channel.onmessage = (evt) => {
          const msgType = evt?.data?.type;
          if (
            msgType === 'WORKSTATIONS_UPDATED' ||
            msgType === 'MAINTENANCE_UPDATED' ||
            msgType === 'RESERVATIONS_UPDATED' ||
            msgType === 'LABORATORIES_UPDATED' ||
            msgType === 'NOTIFICATION_PUSH'
          ) {
            void syncLiveBackendState();
          }
        };
      }
    } catch {}

    const pollTimer = window.setInterval(() => {
      if (!document.hidden) {
        void syncLiveBackendState();
      }
    }, REALTIME_POLL_MS);

    return () => {
      if (channel) channel.close();
      window.clearInterval(pollTimer);
    };
  }, [hasEntryParams, syncLiveBackendState]);

  const profileStats = useMemo(() => {
    const totalSessions = historyData.length + (sessionRecord ? 1 : 0);
    const completedSessions = historyData.filter((s: any) => {
      const st = String(s.status || '').toUpperCase();
      return st === 'COMPLETED' || st === 'AUTO_TIMEOUT' || st === 'FORCED_LOGOUT';
    }).length;
    const totalMinutes = historyData.reduce((sum: number, s: any) => {
      if (Number(s.durationMinutes) > 0) return sum + Number(s.durationMinutes);
      if (s.sessionStartUtc && s.sessionEndUtc) {
        const diff = (new Date(s.sessionEndUtc).getTime() - new Date(s.sessionStartUtc).getTime()) / 60000;
        return sum + Math.max(0, diff);
      }
      return sum;
    }, 0);
    const totalHours = totalMinutes / 60 + sessionSeconds / 3600;
    const attendancePct = historyData.length > 0 ? Math.round((completedSessions / historyData.length) * 100) : 100;

    return { totalSessions, completedSessions, totalHours, attendancePct };
  }, [historyData, sessionRecord, sessionSeconds]);

  const heartbeatStabilityPct = useMemo(() => {
    if (heartbeatStats.sent === 0) return 100;
    return Number(((heartbeatStats.ok / heartbeatStats.sent) * 100).toFixed(1));
  }, [heartbeatStats]);

  // ============================================================================
  // AUTOMATIC SILENT TIME-OUT RECORDING TO ADMIN & INSTRUCTOR DATABASE
  // ============================================================================
  const handleLogout = useCallback(() => {
    if (isLoggingOutRef.current) return;
    isLoggingOutRef.current = true;
    clearPendingSensorTimers();

    const currentPc = displayStation;
    const currentLab = scannedLocation.lab;
    const timeOutUtc = new Date().toISOString();
    const durationSeconds = Math.max(0, Math.floor((Date.now() - sessionStartMsRef.current) / 1000));
    const currentSessionId = sessionUuidRef.current;

    sessionStorage.removeItem('labtrack_claimed_pc');
    sessionStorage.removeItem('labtrack_session_uuid');
    sessionStorage.removeItem('labtrack_student_tab');
    sessionStorage.removeItem(SESSION_STARTED_AT_KEY);
    sessionStorage.removeItem(WARNING_DEADLINE_KEY);
    sessionStorage.removeItem(HIDDEN_AT_KEY);

    if (currentPc && currentPc !== 'FULL' && currentPc !== 'SYNCING') {
      sendKeepalivePost('/api/v1/pc-usage/heartbeat', {
        sessionId: currentSessionId,
        workstationId: sessionRecord?.workstationId || null,
        workstationCode: currentPc,
        laboratoryId: sessionRecord?.laboratoryId || null,
        laboratoryName: currentLab,
        isActive: false,
        timeOutUtc,
      });

      sendKeepalivePost(`/api/v1/pc-usage/end-session-release/${currentSessionId}`, {
        sessionId: currentSessionId,
        workstationCode: currentPc,
        laboratoryName: currentLab,
        timeOutUtc,
        durationSeconds,
      });

      broadcastRealtimePing('STUDENT_SESSION_ENDED', {
        sessionId: currentSessionId,
        workstationCode: currentPc,
        laboratoryName: currentLab,
        timeOutUtc,
        durationSeconds,
      });
    }

    try { endSession(); } catch {}
    window.location.replace('/student');
  }, [clearPendingSensorTimers, displayStation, scannedLocation.lab, sessionRecord, endSession]);

  const openInactivityModal = useCallback((customDeadlineMs?: number) => {
    if (isLoggingOutRef.current || workstationBlock) return;
    clearPendingSensorTimers();

    const deadline = customDeadlineMs ?? Date.now() + WARNING_COUNTDOWN_SECONDS * 1000;
    const remaining = Math.ceil((deadline - Date.now()) / 1000);

    if (remaining <= 0) {
      handleLogout();
      return;
    }

    warningDeadlineRef.current = deadline;
    try { sessionStorage.setItem(WARNING_DEADLINE_KEY, String(deadline)); } catch {}

    isAwayRef.current = true;
    showWarningRef.current = true;
    setIsAway(true);
    setIsUserActive(false);
    setInactivityCountdown(Math.min(WARNING_COUNTDOWN_SECONDS, remaining));
    setShowInactivityWarning(true);
  }, [clearPendingSensorTimers, handleLogout, workstationBlock]);

  const enterYellowThenModal = useCallback((delayMs: number = YELLOW_TO_MODAL_DELAY_MS) => {
    if (isLoggingOutRef.current || showWarningRef.current || workstationBlock) return;
    clearPendingSensorTimers();

    isAwayRef.current = true;
    setIsAway(true);
    setIsUserActive(false);

    if (delayMs <= 0) {
      openInactivityModal();
      return;
    }

    yellowDelayTimerRef.current = window.setTimeout(() => {
      openInactivityModal();
    }, delayMs);
  }, [clearPendingSensorTimers, openInactivityModal, workstationBlock]);

  const resetUserActivity = useCallback(() => {
    clearPendingSensorTimers();
    warningDeadlineRef.current = null;
    hiddenAtRef.current = null;
    lastActivityMsRef.current = Date.now();

    try {
      sessionStorage.removeItem(WARNING_DEADLINE_KEY);
      sessionStorage.removeItem(HIDDEN_AT_KEY);
    } catch {}

    isAwayRef.current = false;
    showWarningRef.current = false;
    setIsUserActive(true);
    setIsAway(false);
    setShowInactivityWarning(false);
    setInactivityCountdown(WARNING_COUNTDOWN_SECONDS);
  }, [clearPendingSensorTimers]);

  // Restore persisted countdown deadline on mount (tab-scoped sessionStorage)
  useEffect(() => {
    if (!hasEntryParams || assignedPc === 'FULL' || assignedPc === 'SYNCING' || workstationBlock) return;
    try {
      const savedDeadline = Number(sessionStorage.getItem(WARNING_DEADLINE_KEY) || 0);
      if (savedDeadline > 0) {
        if (savedDeadline <= Date.now()) {
          handleLogout();
        } else {
          openInactivityModal(savedDeadline);
        }
      }
    } catch {}
  }, [hasEntryParams, assignedPc, workstationBlock, handleLogout, openInactivityModal]);

  // SENSOR 1: SMART TAB-SWITCH HANDLING
  useEffect(() => {
    if (!hasEntryParams || assignedPc === 'FULL' || assignedPc === 'SYNCING' || workstationBlock) return;

    const handleTabHidden = () => {
      if (isLoggingOutRef.current || isPickingFileRef.current || showWarningRef.current) return;

      if (hiddenAtRef.current === null) {
        const now = Date.now();
        hiddenAtRef.current = now;
        try { sessionStorage.setItem(HIDDEN_AT_KEY, String(now)); } catch {}
      }

      const elapsed = Date.now() - (hiddenAtRef.current || Date.now());

      if (!isAwayRef.current && graceTimerRef.current === null) {
        const remainingGrace = Math.max(0, TAB_SWITCH_GRACE_MS - elapsed);
        graceTimerRef.current = window.setTimeout(() => {
          graceTimerRef.current = null;
          if (!document.hidden || isLoggingOutRef.current) return;
          isAwayRef.current = true;
          setIsAway(true);
          setIsUserActive(false);
        }, remainingGrace);
      }

      if (abandonTimerRef.current === null) {
        const remainingAbandon = Math.max(0, MAX_AWAY_ABANDON_MS - elapsed);
        abandonTimerRef.current = window.setTimeout(() => {
          abandonTimerRef.current = null;
          if (document.hidden && !isLoggingOutRef.current) {
            handleLogout();
          }
        }, remainingAbandon);
      }
    };

    const handleTabVisible = () => {
      if (isLoggingOutRef.current) return;
      clearPendingSensorTimers();
      void syncLiveBackendState();

      if (isPickingFileRef.current) {
        isPickingFileRef.current = false;
        hiddenAtRef.current = null;
        try { sessionStorage.removeItem(HIDDEN_AT_KEY); } catch {}
        return;
      }

      if (showWarningRef.current && warningDeadlineRef.current) {
        const remaining = Math.ceil((warningDeadlineRef.current - Date.now()) / 1000);
        if (remaining <= 0) {
          handleLogout();
        } else {
          setIsAway(true);
          setIsUserActive(false);
          setInactivityCountdown(Math.min(WARNING_COUNTDOWN_SECONDS, remaining));
          setShowInactivityWarning(true);
        }
        return;
      }

      const hiddenStart = hiddenAtRef.current || Number(sessionStorage.getItem(HIDDEN_AT_KEY) || 0);
      hiddenAtRef.current = null;
      try { sessionStorage.removeItem(HIDDEN_AT_KEY); } catch {}

      if (!hiddenStart) return;

      const awayDurationMs = Date.now() - hiddenStart;
      if (awayDurationMs < TAB_SWITCH_GRACE_MS) {
        lastActivityMsRef.current = Date.now();
        isAwayRef.current = false;
        setIsAway(false);
        setIsUserActive(true);
        return;
      }

      if (awayDurationMs >= MAX_AWAY_ABANDON_MS) {
        handleLogout();
        return;
      }

      openInactivityModal();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden' || document.hidden) {
        handleTabHidden();
      } else {
        handleTabVisible();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearPendingSensorTimers();
    };
  }, [hasEntryParams, assignedPc, workstationBlock, clearPendingSensorTimers, handleLogout, openInactivityModal, syncLiveBackendState]);

  // SENSOR 2: BROWSER BACK-BUTTON GUARD
  useEffect(() => {
    if (!hasEntryParams || assignedPc === 'FULL' || assignedPc === 'SYNCING' || workstationBlock) return;

    try {
      window.history.pushState({ labtrackStudentGuard: true }, '', window.location.href);
    } catch {}

    const handlePopState = () => {
      if (isLoggingOutRef.current) return;
      try {
        window.history.pushState({ labtrackStudentGuard: true }, '', window.location.href);
      } catch {}
      openInactivityModal();
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [hasEntryParams, assignedPc, workstationBlock, openInactivityModal]);

  // SENSOR 3: AFK IDLE DETECTION
  useEffect(() => {
    if (!hasEntryParams || assignedPc === 'FULL' || assignedPc === 'SYNCING' || workstationBlock) return;

    let lastThrottle = 0;
    const markActiveSignal = () => {
      const now = Date.now();
      if (now - lastThrottle < 1000) return;
      lastThrottle = now;
      if (!showWarningRef.current && !isAwayRef.current) {
        lastActivityMsRef.current = now;
      }
    };

    const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'touchstart', 'scroll', 'mousemove'];
    events.forEach((evt) => window.addEventListener(evt, markActiveSignal, { passive: true }));

    const idleCheckInterval = window.setInterval(() => {
      if (
        isLoggingOutRef.current ||
        document.hidden ||
        isPickingFileRef.current ||
        showWarningRef.current ||
        isAwayRef.current
      ) {
        return;
      }
      if (Date.now() - lastActivityMsRef.current >= AFK_IDLE_THRESHOLD_MS) {
        enterYellowThenModal(YELLOW_TO_MODAL_DELAY_MS);
      }
    }, 1000);

    return () => {
      events.forEach((evt) => window.removeEventListener(evt, markActiveSignal));
      window.clearInterval(idleCheckInterval);
    };
  }, [hasEntryParams, assignedPc, workstationBlock, enterYellowThenModal]);

  // SENSOR 4: BROWSER / TAB CLOSE (X) AUTOMATIC TIME-OUT RECORDING
  useEffect(() => {
    if (!hasEntryParams || !displayStation || displayStation === 'FULL' || displayStation === 'SYNCING' || workstationBlock) {
      return;
    }

    const handlePageHide = (e: PageTransitionEvent) => {
      if (isLoggingOutRef.current) return;
      const timeOutUtc = new Date().toISOString();
      const durationSeconds = Math.max(0, Math.floor((Date.now() - sessionStartMsRef.current) / 1000));

      sendKeepalivePost('/api/v1/pc-usage/heartbeat', {
        sessionId: sessionUuidRef.current,
        workstationId: sessionRecord?.workstationId || null,
        workstationCode: displayStation,
        laboratoryId: sessionRecord?.laboratoryId || null,
        laboratoryName: scannedLocation.lab,
        isActive: false,
        timeOutUtc,
      });

      if (!e.persisted || showWarningRef.current) {
        sendKeepalivePost(`/api/v1/pc-usage/end-session-release/${sessionUuidRef.current}`, {
          sessionId: sessionUuidRef.current,
          workstationCode: displayStation,
          laboratoryName: scannedLocation.lab,
          timeOutUtc,
          durationSeconds,
        });
      }
    };

    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted && showWarningRef.current && warningDeadlineRef.current) {
        const remaining = Math.ceil((warningDeadlineRef.current - Date.now()) / 1000);
        if (remaining <= 0) handleLogout();
      }
    };

    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [hasEntryParams, displayStation, scannedLocation.lab, sessionRecord, workstationBlock, handleLogout]);

  // 59-SECOND COUNTDOWN TICKER
  useEffect(() => {
    if (!showInactivityWarning || workstationBlock) return;

    if (!warningDeadlineRef.current) {
      warningDeadlineRef.current = Date.now() + WARNING_COUNTDOWN_SECONDS * 1000;
      try { sessionStorage.setItem(WARNING_DEADLINE_KEY, String(warningDeadlineRef.current)); } catch {}
    }

    const syncCountdown = () => {
      if (!warningDeadlineRef.current || isLoggingOutRef.current) return;
      const remaining = Math.ceil((warningDeadlineRef.current - Date.now()) / 1000);
      if (remaining <= 0) {
        setInactivityCountdown(0);
        handleLogout();
      } else {
        setInactivityCountdown(Math.min(WARNING_COUNTDOWN_SECONDS, remaining));
      }
    };

    syncCountdown();
    const countdownTimer = window.setInterval(syncCountdown, 500);
    return () => window.clearInterval(countdownTimer);
  }, [showInactivityWarning, workstationBlock, handleLogout]);

  // REAL-TIME CLOCK & LIVE SESSION DURATION
  useEffect(() => {
    const updateDateTime = () => {
      const now = new Date();
      setCurrentDateStr(now.toLocaleDateString('en-US', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }));
      setCurrentTimeStr(now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }));
      setSessionSeconds(Math.max(0, Math.floor((Date.now() - sessionStartMsRef.current) / 1000)));
    };

    updateDateTime();
    const timer = window.setInterval(updateDateTime, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // REAL 59-SECOND PERIODIC BACKEND HEARTBEAT SYNC
  useEffect(() => {
    if (!hasEntryParams || !displayStation || displayStation === 'FULL' || displayStation === 'SYNCING' || workstationBlock) {
      return;
    }

    const sendHeartbeat = async () => {
      if (isLoggingOutRef.current) return;
      const started = performance.now();
      try {
        await apiClient.post('/api/v1/pc-usage/heartbeat', {
          sessionId: sessionUuidRef.current,
          workstationId: sessionRecord?.workstationId || null,
          workstationCode: displayStation,
          laboratoryId: sessionRecord?.laboratoryId || null,
          laboratoryName: scannedLocation.lab,
          isActive: !isAway && isUserActive,
          lastActiveUtc: new Date().toISOString(),
        });
        const rtt = Math.max(1, Math.round(performance.now() - started));
        setApiLatencyMs(rtt);
        setHeartbeatStats((prev) => ({ sent: prev.sent + 1, ok: prev.ok + 1 }));
      } catch {
        setHeartbeatStats((prev) => ({ ...prev, sent: prev.sent + 1 }));
      }
    };

    void sendHeartbeat();
    const hbi = window.setInterval(() => void sendHeartbeat(), HEARTBEAT_INTERVAL_MS);
    return () => window.clearInterval(hbi);
  }, [hasEntryParams, displayStation, scannedLocation.lab, sessionRecord, isAway, isUserActive, workstationBlock]);

  const formatDuration = (totalSecs: number) => {
    const hrs = Math.floor(totalSecs / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    const secs = totalSecs % 60;
    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const filteredCategories = COMPLETE_PROBLEM_CATEGORIES.filter((cat) =>
    cat.toLowerCase().includes(categorySearchQuery.toLowerCase())
  );

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    isPickingFileRef.current = false;
    const file = e.target.files?.[0];
    if (file) {
      try {
        const optimizedDataUrl = await compressPhotoForUpload(file);
        setPhotoPreview(optimizedDataUrl);
      } catch {
        const reader = new FileReader();
        reader.onloadend = () => setPhotoPreview(reader.result as string);
        reader.readAsDataURL(file);
      }
    }
  };

  const removePhoto = () => {
    setPhotoPreview(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDeleteNotification = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const target = notifications.find((n) => n.id === id);
    const dbGuid = target?.dbId || id;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(dbGuid))) {
      apiClient.delete(`/api/v1/notifications/${dbGuid}`).catch(() => {});
    }
    dismissedNotifIdsRef.current.add(id);
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  };

  const markNotificationAsRead = (id: string) => {
    const target = notifications.find((n) => n.id === id);
    if (target?.dbId && target.unread) {
      apiClient.patch(`/api/v1/notifications/${target.dbId}/read`).catch(() => {
        apiClient.put(`/api/v1/notifications/${target.dbId}/read`).catch(() => {});
      });
    }
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, unread: false } : n)));
  };

  // REAL REPORT SUBMISSION WITH UPLOADED PHOTO PAYLOAD FOR ADMIN PAGE VISIBILITY
  const handleReportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const finalCategory = selectedCategory || categorySearchQuery || 'General Technical Issue';
    if (!description.trim() || isSubmittingReport) return;

    setIsSubmittingReport(true);
    setReportError('');

    const photoData = photoPreview || null;

    try {
      await apiClient.post('/api/v1/problem-reports', {
        campus: scannedLocation.campus,
        title: finalCategory,
        laboratoryId: sessionRecord?.laboratoryId || undefined,
        labName: scannedLocation.lab,
        laboratoryName: scannedLocation.lab,
        workstationId: sessionRecord?.workstationId || null,
        workstationCode: displayStation,
        pcNumber: displayStation,
        assetId: null,
        category: finalCategory,
        description: description.trim(),
        hasPhoto: Boolean(photoData),
        photoUrl: photoData,
        imageUrl: photoData,
        photoDataUrl: photoData,
        photoBase64: photoData,
        attachmentUrl: photoData,
        evidencePhoto: photoData,
        reportedBy: studentName,
        reportedById: realStudentId,
      });

      broadcastRealtimePing('PROBLEM_REPORT_CREATED', {
        workstationCode: displayStation,
        labName: scannedLocation.lab,
        category: finalCategory,
        hasPhoto: Boolean(photoData),
      });

      setReportSuccess(true);
      void syncLiveBackendState();

      window.setTimeout(() => {
        setReportSuccess(false);
        setShowReportModal(false);
        setSelectedCategory('');
        setCategorySearchQuery('');
        setDescription('');
        setPhotoPreview(null);
        setIsSubmittingReport(false);
      }, 1400);
    } catch (err: any) {
      const msg =
        err?.response?.data?.error?.message ||
        err?.response?.data?.message ||
        'Could not submit report to the server. Please try again.';
      setReportError(msg);
      setIsSubmittingReport(false);
    }
  };

  const handleSaveToStorage = () => {
    const receiptContent =
`========================================
        JRMSU LABTRACK RECEIPT
========================================
Station:    ${displayStation}
Student:    ${studentName}
Student ID: ${realStudentId}
Campus:     ${scannedLocation.campus}
Lab:        ${scannedLocation.lab}
Date:       ${currentDateStr}
Time:       ${currentTimeStr}
Duration:   ${formatDuration(sessionSeconds)}
----------------------------------------
Status:     VERIFIED & SECURED SESSION
========================================`;

    const blob = new Blob([receiptContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `LabTrack_Receipt_${displayStation}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  if (!hasEntryParams) {
    return (
      <div className="min-h-[100dvh] flex flex-col items-center justify-center bg-slate-950 text-white p-6 text-center relative">
        <div className="max-w-md space-y-6 animate-in fade-in zoom-in-95 duration-300">
          <div className="w-24 h-24 mx-auto rounded-2xl bg-blue-500/20 flex items-center justify-center border-2 border-blue-500/50 shadow-lg shadow-blue-500/20">
            <QrCode className="w-12 h-12 text-blue-400" />
          </div>
          <h1 className="text-3xl font-black text-white">Scan QR Code to Begin</h1>
          <p className="text-slate-400 text-sm leading-relaxed">
            Scan the QR code displayed on your assigned PC to start a session.
            If you don't have a QR code, please ask the lab technician for assistance.
          </p>
        </div>
      </div>
    );
  }

  // LIVE MAINTENANCE / OFFLINE BLOCK BANNER (REAL POSTGRESQL BACKEND)
  if (workstationBlock) {
    const isOffline = workstationBlock.mode === 'Offline';
    return (
      <div className="min-h-[100dvh] flex flex-col items-center justify-center bg-slate-950 text-white p-6 text-center relative overflow-hidden">
        <div
          className="fixed inset-0 z-0 bg-cover bg-center bg-no-repeat opacity-20 pointer-events-none"
          style={{ backgroundImage: "url('/assets/images/sami.jpg')" }}
        />
        <div className="relative z-10 max-w-md w-full bg-slate-900/90 backdrop-blur-xl border-2 border-amber-500/50 rounded-3xl p-7 shadow-2xl space-y-5 animate-in fade-in zoom-in-95 duration-300">
          <div
            className={`w-20 h-20 mx-auto rounded-2xl flex items-center justify-center border-2 ${
              isOffline
                ? 'bg-rose-500/20 border-rose-500/50 text-rose-400'
                : 'bg-amber-500/20 border-amber-400/50 text-amber-400'
            }`}
          >
            {isOffline ? <ShieldAlert className="w-10 h-10" /> : <Wrench className="w-10 h-10" />}
          </div>

          <div className="space-y-1.5">
            <span
              className={`inline-block px-3 py-1 rounded-full text-[10px] font-mono font-black uppercase tracking-wider border ${
                isOffline
                  ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                  : 'bg-amber-500/20 text-amber-300 border-amber-400/40'
              }`}
            >
              {workstationBlock.station} • {isOffline ? 'OFFLINE / OUT OF ORDER' : 'UNDER MAINTENANCE'}
            </span>
            <h1 className="text-2xl font-black text-white">{workstationBlock.title}</h1>
            <p className="text-xs text-slate-300 leading-relaxed">{workstationBlock.reason}</p>
          </div>

          <div className="bg-slate-950/80 rounded-2xl p-4 border border-slate-800 text-left space-y-2 text-xs font-mono">
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">Workstation:</span>
              <span className="text-white font-black">{workstationBlock.station}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">Laboratory:</span>
              <span className="text-cyan-300 font-bold text-right truncate">{workstationBlock.lab}</span>
            </div>
            {workstationBlock.category && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Category:</span>
                <span className="text-amber-300 font-bold">{workstationBlock.category}</span>
              </div>
            )}
            {workstationBlock.scheduledDate && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Scheduled Date:</span>
                <span className="text-amber-300 font-bold">{formatDateTimeShort(workstationBlock.scheduledDate)}</span>
              </div>
            )}
          </div>

          <p className="text-[11px] text-slate-400">
            Session access for this workstation is locked until the Lab Administrator marks it as Available. Please transfer to another available PC and scan its QR code.
          </p>

          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => void syncLiveBackendState()}
              className="flex-1 py-3 bg-slate-800 hover:bg-slate-700 text-cyan-300 font-bold rounded-xl border border-slate-700 text-xs flex items-center justify-center gap-1.5 cursor-pointer transition"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Recheck Status</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="flex-1 py-3 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-xl text-xs cursor-pointer transition"
            >
              Scan Another PC
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (assignedPc === 'FULL') {
    return (
      <div className="min-h-[100dvh] flex flex-col items-center justify-center bg-slate-950 text-white p-6 text-center">
        <div className="max-w-md space-y-6 animate-in fade-in zoom-in-95 duration-300">
          <div className="w-24 h-24 mx-auto rounded-full bg-rose-500/20 flex items-center justify-center border-2 border-rose-500/50">
            <ShieldAlert className="w-12 h-12 text-rose-500" />
          </div>
          <h1 className="text-3xl font-black text-rose-500">Laboratory is Full</h1>
          <p className="text-slate-400 text-sm leading-relaxed">
            Sorry, all PCs in this laboratory are currently in use.
            Please wait for someone to log out before scanning again.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-[100dvh] bg-slate-950 text-slate-100 flex flex-col w-full relative font-sans select-none overflow-hidden">

      <div
        className="fixed inset-0 z-0 bg-cover bg-center bg-no-repeat brightness-110 contrast-105 saturate-110 transition-transform duration-700 pointer-events-none"
        style={{ backgroundImage: "url('/assets/images/sami.jpg')" }}
      ></div>
      <div className="fixed inset-0 z-0 bg-gradient-to-br from-slate-950/45 via-slate-900/35 to-blue-950/50 pointer-events-none"></div>

      {/* LIVE REAL-TIME RESERVATION / LAB / MAINTENANCE NOTIFICATION TOAST */}
      {liveBannerToast && (
        <div className="fixed top-20 right-4 z-[10010] max-w-sm bg-slate-900/95 border border-cyan-400/60 text-white px-4 py-3 rounded-2xl shadow-2xl flex items-start gap-3 animate-in slide-in-from-top duration-300">
          <Bell className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5 animate-pulse" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-black text-white truncate">{liveBannerToast.title}</p>
            <p className="text-[11px] text-slate-300 line-clamp-2 mt-0.5">{liveBannerToast.desc}</p>
          </div>
          <button
            type="button"
            onClick={() => setLiveBannerToast(null)}
            className="text-slate-400 hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* --- 59-SECOND COUNTDOWN WARNING MODAL --- */}
      {showInactivityWarning && (
        <div className="fixed inset-0 z-[10020] flex items-center justify-center bg-slate-950/80 backdrop-blur-md px-4">
          <div className="bg-blue-950/90 border border-blue-500/50 rounded-3xl p-8 max-w-md w-full shadow-2xl shadow-blue-500/20 text-center animate-in zoom-in-95 duration-300">
            <div className="w-20 h-20 bg-blue-500/20 rounded-full flex items-center justify-center mx-auto mb-6 border border-blue-500/30">
              <AlertTriangle className="w-10 h-10 text-blue-400 animate-pulse" />
            </div>
            <h3 className="text-2xl font-black text-white mb-2">Are you still there?</h3>
            <p className="text-blue-200 text-sm mb-6 leading-relaxed">
              You have been away or inactive for a while. You will be logged out in{' '}
              <strong className="text-white text-xl font-mono">{inactivityCountdown}s</strong>.
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
              <button
                type="button"
                onClick={resetUserActivity}
                className="flex-1 py-3.5 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-xl transition shadow-lg shadow-blue-500/30 active:scale-95 cursor-pointer"
              >
                I'm still here
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="flex-1 py-3.5 bg-blue-900/50 hover:bg-blue-900 text-blue-300 font-bold rounded-xl border border-blue-800 transition active:scale-95 cursor-pointer"
              >
                Leave
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="relative z-10 w-full h-full min-h-0 flex flex-col overflow-hidden">

        <style>{`
          @keyframes ecg-sweep {
            0% { stroke-dashoffset: 600; }
            100% { stroke-dashoffset: 0; }
          }
          @keyframes subtle-float {
            0%, 100% { transform: translateY(0px); }
            50% { transform: translateY(-4px); }
          }
          .animate-ecg-wave {
            stroke-dasharray: 600;
            stroke-dashoffset: 600;
            animation: ecg-sweep 2.2s linear infinite;
          }
          .asean-glass {
            background: rgba(15, 23, 42, 0.75);
            backdrop-filter: blur(16px);
            border-bottom: 1px solid rgba(255, 255, 255, 0.1);
          }
          .asean-glass-card {
            background: rgba(255, 255, 255, 0.04);
            backdrop-filter: blur(14px);
            border: 1px solid rgba(255, 255, 255, 0.08);
          }
          .animate-float { animation: subtle-float 4s ease-in-out infinite; }
          .no-scrollbar::-webkit-scrollbar { display: none !important; }
          .no-scrollbar { -ms-overflow-style: none !important; scrollbar-width: none !important; }

          @media print {
            body * { visibility: hidden !important; }
            #printable-receipt, #printable-receipt * { visibility: visible !important; }
            #printable-receipt {
              position: fixed !important;
              left: 50% !important;
              top: 50% !important;
              transform: translate(-50%, -50%) !important;
              width: 320px !important;
              background: #ffffff !important;
              color: #000000 !important;
              border: 2px dashed #000000 !important;
              border-radius: 12px !important;
              padding: 24px !important;
              box-shadow: none !important;
            }
            #printable-receipt * { color: #000000 !important; }
          }
        `}</style>

        <header className="asean-glass flex-shrink-0 sticky top-0 z-40 px-4 sm:px-8 py-3.5 shadow-2xl">
          <div className="max-w-7xl mx-auto flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-gradient-to-tr from-blue-600 via-indigo-600 to-cyan-500 rounded-2xl text-white shadow-lg shadow-blue-500/30 animate-float">
                <Laptop className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-sm sm:text-base font-black tracking-widest bg-clip-text text-transparent bg-gradient-to-r from-white via-slate-100 to-cyan-400 uppercase leading-none">
                  LABTRACK PORTAL
                </h1>
                <span className="text-[10px] font-semibold text-cyan-400/80 hidden sm:block tracking-wide">
                  JRMSU Campus Telemetry Network
                </span>
              </div>
            </div>

            <nav className="hidden sm:flex items-center gap-1.5 bg-slate-900/80 p-1.5 rounded-2xl border border-slate-800 shadow-inner">
              {[
                { id: 'home', icon: Home, label: 'Home' },
                { id: 'history', icon: Clock, label: 'History' },
                { id: 'notifications', icon: Bell, label: 'Notifications' },
                { id: 'profile', icon: User, label: 'Profile' }
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  style={{ touchAction: 'manipulation' }}
                  onClick={() => setActiveTab(tab.id as any)}
                  className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all duration-300 active:scale-95 cursor-pointer ${
                    activeTab === tab.id
                      ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-lg shadow-blue-500/50'
                      : 'text-slate-400 hover:text-white hover:bg-white/5'
                  }`}
                >
                  <tab.icon className="w-4 h-4" />
                  <span>{tab.label}</span>
                  {tab.id === 'notifications' && notifications.some((n) => n.unread) && (
                    <span className="w-2 h-2 rounded-full bg-cyan-400 animate-ping ml-1"></span>
                  )}
                </button>
              ))}
            </nav>

            <div className="flex items-center gap-2.5">
              <span className="hidden lg:inline-flex items-center gap-1.5 text-xs font-bold text-emerald-300 bg-emerald-950/60 px-3 py-1 rounded-full border border-emerald-500/40">
                {isInitializingSession ? (
                  <Loader2 className="w-3 h-3 animate-spin text-cyan-300" />
                ) : (
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                )}
                Station {displayStation}
              </span>
              <div
                className={`w-3 h-3 rounded-full animate-pulse shadow-lg transition-colors duration-500 ${
                  isAway ? 'bg-amber-400 shadow-amber-500/80' : 'bg-emerald-400 shadow-emerald-500/80'
                }`}
                title="Telemetry Pulse"
              ></div>
            </div>
          </div>
        </header>

        <main
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto w-full flex flex-col justify-between pb-28 sm:pb-10"
          style={{ WebkitOverflowScrolling: 'touch', touchAction: 'pan-y' }}
        >
          <div className="space-y-6">
            {activeTab === 'home' && (
              <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
                <div>
                  <h2 className="text-2xl sm:text-3xl font-black text-white tracking-tight flex items-center gap-2">
                    <span>Welcome, {studentName}!</span>
                    <Sparkles className="w-6 h-6 text-amber-400 animate-pulse" />
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-400 mt-0.5">JRMSU Workstation Kiosk & Real-time Telemetry Dashboard</p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">

                  <div className="asean-glass-card rounded-3xl p-6 space-y-4 hover:border-blue-500/40 transition-all duration-300 flex flex-col justify-between">
                    <div className="space-y-4">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-bold text-cyan-400 uppercase tracking-widest flex items-center gap-1.5">
                          <Zap className="w-4 h-4 text-amber-400" />
                          Current Station Session
                        </p>
                        <span className="px-3 py-1 bg-emerald-500/20 text-emerald-300 text-xs font-extrabold rounded-xl flex items-center gap-1.5 border border-emerald-500/40">
                          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                          {displayStation}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 pt-3 border-t border-white/10 text-xs sm:text-sm">
                        <div className="p-2.5 bg-blue-500/10 rounded-2xl border border-blue-500/20 text-blue-400">
                          <MapPin className="w-5 h-5 shrink-0" />
                        </div>
                        <div className="min-w-0">
                          <span className="font-extrabold text-white block text-sm sm:text-base truncate">{scannedLocation.campus}</span>
                          <span className="text-xs text-slate-400 block truncate">{scannedLocation.lab}</span>
                        </div>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-white/10 grid grid-cols-3 gap-2 text-xs">
                      <div className="bg-slate-900/80 p-2.5 rounded-2xl border border-cyan-500/30 space-y-0.5 shadow-inner">
                        <span className="text-[10px] font-bold text-cyan-400 uppercase flex items-center gap-1">
                          <Clock className="w-3 h-3 text-cyan-400 animate-pulse" /> Live Time
                        </span>
                        <span className="font-mono font-bold text-cyan-300 block text-xs tracking-tight truncate">
                          {currentTimeStr || '--:--:--'}
                        </span>
                      </div>

                      <div className="bg-slate-900/60 p-2.5 rounded-2xl border border-white/5 space-y-0.5">
                        <span className="text-[10px] font-bold text-indigo-400 uppercase flex items-center gap-1">
                          <Calendar className="w-3 h-3 text-indigo-400" /> Today's Date
                        </span>
                        <span className="font-bold text-slate-200 block text-[11px] truncate">
                          {currentDateStr}
                        </span>
                      </div>

                      <div className="bg-slate-900/80 p-2.5 rounded-2xl border border-emerald-500/30 space-y-0.5 shadow-inner">
                        <span className="text-[10px] font-bold text-emerald-400 uppercase flex items-center gap-1">
                          <Activity className="w-3 h-3 text-emerald-400 animate-pulse" /> Duration
                        </span>
                        <span className="font-mono font-black text-emerald-400 text-xs sm:text-sm tracking-wider truncate">
                          {formatDuration(sessionSeconds)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* --- DYNAMIC GREEN / YELLOW REAL TELEMETRY SECTION --- */}
                  <div
                    className={`bg-slate-950 text-white rounded-3xl p-6 border shadow-2xl relative overflow-hidden flex flex-col justify-between space-y-4 transition-colors duration-500 ${
                      isAway ? 'border-amber-500/50' : 'border-emerald-500/30'
                    }`}
                  >
                    <div
                      className={`absolute inset-0 pointer-events-none ${
                        isAway
                          ? 'bg-[linear-gradient(to_right,#78350f15_1px,transparent_1px),linear-gradient(to_bottom,#78350f15_1px,transparent_1px)] bg-[size:16px_16px]'
                          : 'bg-[linear-gradient(to_right,#064e3b15_1px,transparent_1px),linear-gradient(to_bottom,#064e3b15_1px,transparent_1px)] bg-[size:16px_16px]'
                      }`}
                    ></div>

                    <div className="flex items-center justify-between relative z-10">
                      <div className="flex items-center gap-2">
                        <span className={`w-2.5 h-2.5 rounded-full animate-ping ${isAway ? 'bg-amber-400' : 'bg-emerald-400'}`}></span>
                        <span className={`text-[11px] font-mono font-bold uppercase tracking-widest ${isAway ? 'text-amber-400' : 'text-emerald-400'}`}>
                          {isAway ? 'INACTIVITY DETECTED - AWAY' : 'ACTIVE USER SESSION DETECTED'}
                        </span>
                      </div>
                      <div className={`flex items-center gap-1.5 px-3 py-1 rounded-full border font-mono text-xs font-bold ${
                        isAway
                          ? 'bg-amber-950/80 border-amber-500/40 text-amber-300'
                          : 'bg-emerald-950/80 border-emerald-500/30 text-emerald-300'
                      }`}>
                        <Activity className={`w-4 h-4 animate-pulse ${isAway ? 'text-amber-400' : 'text-emerald-400'}`} />
                        <span>{apiLatencyMs > 0 ? `${apiLatencyMs} ms` : 'LIVE'}</span>
                      </div>
                    </div>

                    <div className={`relative z-10 h-16 w-full bg-slate-900/90 rounded-2xl border p-2 flex items-center overflow-hidden transition-colors duration-500 ${
                      isAway ? 'border-amber-500/30' : 'border-slate-800'
                    }`}>
                      <svg className={`w-full h-full ${isAway ? 'text-amber-400' : 'text-emerald-400'}`} viewBox="0 0 600 50" preserveAspectRatio="none">
                        <path
                          d="M 0,25 L 60,25 L 70,25 L 75,8 L 82,42 L 90,2 L 98,34 L 104,20 L 110,25 L 210,25 L 220,25 L 225,8 L 232,42 L 240,2 L 248,34 L 254,20 L 260,25 L 360,25 L 370,25 L 375,8 L 382,42 L 390,2 L 398,34 L 404,20 L 410,25 L 510,25 L 520,25 L 525,8 L 532,42 L 540,2 L 548,34 L 554,20 L 560,25 L 600,25"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className={`animate-ecg-wave ${
                            isAway
                              ? 'drop-shadow-[0_0_10px_rgba(251,191,36,0.9)]'
                              : 'drop-shadow-[0_0_10px_rgba(52,211,153,0.9)]'
                          }`}
                        />
                      </svg>
                    </div>

                    <div className="flex items-center justify-end text-[11px] font-mono relative z-10 pt-1">
                      <span className={`font-bold ${isAway ? 'text-amber-400' : 'text-emerald-400'}`}>
                        {isAway ? 'STATUS: AWAY / INACTIVE' : `STABILITY: ${heartbeatStabilityPct}%`}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="space-y-3 pt-2">
                  <h3 className="text-xs font-extrabold text-slate-400 uppercase tracking-widest">Quick Actions</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <button
                      onClick={() => setShowReportModal(true)}
                      className="asean-glass-card hover:bg-white/10 active:scale-95 text-white font-bold p-5 rounded-3xl flex items-center justify-between transition-all duration-300 shadow-lg group border-rose-500/20 hover:border-rose-500/50 cursor-pointer"
                    >
                      <div className="flex items-center gap-3.5">
                        <div className="p-3 bg-rose-500/20 rounded-2xl text-rose-400 border border-rose-500/30 group-hover:scale-110 transition-transform">
                          <AlertTriangle className="w-5 h-5" />
                        </div>
                        <span className="text-sm tracking-wide">Report a Problem</span>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-500 group-hover:text-white group-hover:translate-x-1 transition-all" />
                    </button>

                    <button
                      onClick={() => setActiveTab('history')}
                      className="asean-glass-card hover:bg-white/10 active:scale-95 text-white font-bold p-5 rounded-3xl flex items-center justify-between transition-all duration-300 shadow-lg group border-blue-500/20 hover:border-blue-500/50 cursor-pointer"
                    >
                      <div className="flex items-center gap-3.5">
                        <div className="p-3 bg-blue-500/20 rounded-2xl text-blue-400 border border-blue-500/30 group-hover:scale-110 transition-transform">
                          <Clock className="w-5 h-5" />
                        </div>
                        <span className="text-sm tracking-wide">Usage History</span>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-500 group-hover:text-white group-hover:translate-x-1 transition-all" />
                    </button>

                    <button
                      onClick={() => setActiveTab('notifications')}
                      className="asean-glass-card hover:bg-white/10 active:scale-95 text-white font-bold p-5 rounded-3xl flex items-center justify-between transition-all duration-300 shadow-lg group border-amber-500/20 hover:border-amber-500/50 cursor-pointer"
                    >
                      <div className="flex items-center gap-3.5">
                        <div className="p-3 bg-amber-500/20 rounded-2xl text-amber-400 border border-amber-500/30 group-hover:scale-110 transition-transform">
                          <ShieldAlert className="w-5 h-5" />
                        </div>
                        <span className="text-sm tracking-wide">Reports & Updates</span>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-500 group-hover:text-white group-hover:translate-x-1 transition-all" />
                    </button>

                    <button
                      onClick={() => setShowRulesModal(true)}
                      className="asean-glass-card hover:bg-white/10 active:scale-95 text-white font-bold p-5 rounded-3xl flex items-center justify-between transition-all duration-300 shadow-lg group border-emerald-500/20 hover:border-emerald-500/50 cursor-pointer"
                    >
                      <div className="flex items-center gap-3.5">
                        <div className="p-3 bg-emerald-500/20 rounded-2xl text-emerald-400 border border-emerald-500/30 group-hover:scale-110 transition-transform">
                          <BookOpen className="w-5 h-5" />
                        </div>
                        <span className="text-sm tracking-wide">Lab Guidelines</span>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-500 group-hover:text-white group-hover:translate-x-1 transition-all" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* HISTORY TAB — EXACT ORIGINAL 2-CARD LAYOUT PRESERVED, STRICTLY OWN SESSIONS ONLY */}
            {activeTab === 'history' && (
              <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
                <div>
                  <h2 className="text-xl sm:text-2xl font-black text-white">My Usage History</h2>
                  <p className="text-xs sm:text-sm text-slate-400">Your recent computer laboratory sessions.</p>
                </div>
                <div className="asean-glass-card rounded-3xl p-6 shadow-xl space-y-4">
                  <h3 className="text-xs font-bold text-cyan-400 uppercase tracking-widest border-b border-white/10 pb-2.5">Recent Session Logs</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 text-xs sm:text-sm">

                    {/* ACTIVE CARD (KALIWA) - KEEP WS */}
                    <div
                      onClick={() => setSelectedReportDetail({
                        title: formatWs(displayStation),
                        status: 'Active Now',
                        detail: scannedLocation.campus + ' - ' + scannedLocation.lab + '. Current live session active for ' + formatDuration(sessionSeconds) + '.'
                      })}
                      className="p-4 bg-slate-800/60 hover:bg-slate-800 rounded-2xl border border-emerald-500/30 cursor-pointer flex justify-between items-center transition"
                    >
                      <div>
                        <span className="font-extrabold text-white block text-sm">{formatWs(displayStation)}</span>
                        <span className="text-xs text-slate-400">{scannedLocation.campus}</span>
                      </div>
                      <span className="px-3 py-1 bg-emerald-500/20 text-emerald-300 text-xs font-extrabold rounded-lg border border-emerald-500/40">Active Now</span>
                    </div>

                    {/* PAST SESSION CARD (KANAN) - STRICTLY THIS STUDENT'S OWN LATEST COMPLETED SESSION */}
                    {(() => {
                      const pastSessions = historyData.filter(
                        (s: any) =>
                          String(s.status || '').toUpperCase() !== 'ACTIVE' &&
                          String(s.id || s.sessionId || '') !== sessionUuidRef.current
                      );
                      const latest = pastSessions[0];
                      if (latest) {
                        const rawPc = latest.workstationCode || latest.workstationNumber || latest.pcNumber || latest.workstationId || displayStation;
                        const pc = formatWs(rawPc);

                        const mins = Number(latest.durationMinutes) || 0;
                        const durStr =
                          mins > 0
                            ? mins >= 60
                              ? (mins / 60).toFixed(1) + ' hrs'
                              : Math.round(mins) + ' min'
                            : latest.sessionStartUtc && latest.sessionEndUtc
                              ? formatDuration(
                                  Math.max(
                                    0,
                                    Math.floor((new Date(latest.sessionEndUtc).getTime() - new Date(latest.sessionStartUtc).getTime()) / 1000)
                                  )
                                )
                              : 'N/A';
                        const dateStr = latest.sessionStartUtc
                          ? new Date(latest.sessionStartUtc).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                          : 'N/A';
                        return (
                          <div
                            onClick={() => setSelectedReportDetail({
                              title: pc,
                              status: 'Completed',
                              detail: (latest.laboratoryName || latest.labName || scannedLocation.lab) + '. Date: ' + dateStr + '. Duration: ' + durStr
                            })}
                            className="p-4 bg-slate-800/40 hover:bg-slate-800 rounded-2xl border border-white/10 cursor-pointer flex justify-between items-center transition"
                          >
                            <div>
                              <span className="font-extrabold text-slate-200 block text-sm">Previous Session</span>
                              <span className="text-xs text-slate-400">{dateStr}</span>
                            </div>
                            <span className="text-cyan-400 font-mono font-bold text-xs">{durStr}</span>
                          </div>
                        );
                      }
                      return (
                        <div className="p-4 bg-slate-800/40 rounded-2xl border border-white/10 flex justify-between items-center">
                          <div>
                            <span className="font-extrabold text-slate-500 block text-sm">No past session</span>
                            <span className="text-xs text-slate-500">Your previous activity will appear here</span>
                          </div>
                          <span className="text-slate-500 font-mono font-bold text-xs">--</span>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'notifications' && (
              <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-xl sm:text-2xl font-black text-white">Notifications</h2>
                    <p className="text-xs sm:text-sm text-slate-400">Updates and alerts regarding your lab usage.</p>
                  </div>
                  {notifications.some((n) => n.unread) && (
                    <span className="px-3 py-1 bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 text-xs font-extrabold rounded-full">
                      {notifications.filter((n) => n.unread).length} New
                    </span>
                  )}
                </div>

                {notifications.length === 0 ? (
                  <div className="asean-glass-card rounded-3xl p-10 text-center space-y-3">
                    <Bell className="w-10 h-10 text-slate-500 mx-auto" />
                    <p className="text-sm font-bold text-slate-400">No notifications available</p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {notifications.map((item) => (
                      <div
                        key={item.id}
                        onClick={() => {
                          markNotificationAsRead(item.id);
                          setSelectedReportDetail({ title: item.title, status: item.time, detail: item.desc });
                        }}
                        className={`p-4 rounded-2xl border shadow-lg cursor-pointer transition-all duration-200 ${
                          item.unread ? 'bg-blue-950/40 border-blue-500/40 hover:border-blue-400' : 'asean-glass-card hover:bg-white/10'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3 mb-2">
                          <span className="font-bold text-xs sm:text-sm text-white flex items-center gap-2 min-w-0">
                            {item.unread && <span className="w-2 h-2 rounded-full bg-cyan-400 animate-pulse shrink-0"></span>}
                            <span className="truncate">{item.title}</span>
                          </span>

                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[10px] sm:text-xs text-slate-400 font-mono">{item.time}</span>
                            <button
                              type="button"
                              onClick={(e) => handleDeleteNotification(item.id, e)}
                              className="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-rose-500/20 rounded-xl transition cursor-pointer"
                              title="Delete Notification"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                        <p className="text-xs sm:text-sm text-slate-300 leading-relaxed pr-2">{item.desc}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'profile' && (
              <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300 pb-4">
                <div>
                  <h2 className="text-xl sm:text-2xl font-black text-white">Student Profile & Credentials</h2>
                  <p className="text-xs sm:text-sm text-slate-400">Official JRMSU Laboratory Account Details</p>
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  <div className="lg:col-span-1 space-y-4">
                    <div className="bg-gradient-to-br from-slate-900 via-slate-800 to-indigo-950 text-white rounded-3xl p-6 shadow-2xl border border-cyan-500/30 relative overflow-hidden space-y-5">
                      <div className="flex items-center gap-4">
                        <div className="w-16 h-16 bg-gradient-to-tr from-blue-600 to-cyan-500 rounded-2xl flex items-center justify-center font-black text-2xl border-2 border-white/20 shadow-xl shrink-0">
                          {studentInitial}
                        </div>
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <h3 className="font-black text-lg tracking-tight truncate">{studentName}</h3>
                            <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
                          </div>
                          <p className="text-xs text-cyan-300 font-mono font-bold tracking-widest truncate">{realStudentId}</p>
                        </div>
                      </div>
                      <div className="border-t border-white/10 pt-3 grid grid-cols-2 gap-2 text-xs">
                        <div>
                          <span className="text-[10px] text-slate-400 block font-semibold">Laboratory</span>
                          <span className="font-bold text-slate-200 truncate block">{scannedLocation.lab}</span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-400 block font-semibold">Scanned Campus</span>
                          <span className="font-bold text-slate-200 truncate block">{scannedLocation.campus}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowDigitalIdModal(true)}
                        className="w-full bg-cyan-500/15 hover:bg-cyan-500/25 active:scale-95 text-cyan-300 font-extrabold py-3 rounded-2xl border border-cyan-500/30 flex items-center justify-center gap-2 text-xs transition cursor-pointer"
                      >
                        <QrCode className="w-4 h-4" />
                        <span>Show Personal Student QR ID</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-center text-xs">
                      <div className="bg-slate-800/60 p-3 rounded-2xl border border-white/10 flex flex-col items-center justify-center min-h-[92px]">
                        <Award className="w-5 h-5 text-blue-400 mb-1.5 shrink-0" />
                        <span className="font-black text-white text-sm sm:text-base block leading-none">
                          {profileStats.attendancePct}%
                        </span>
                        <span className="text-[8px] sm:text-[9px] font-bold text-slate-400 uppercase mt-1 leading-tight">Attendance</span>
                      </div>
                      <div className="bg-slate-800/60 p-3 rounded-2xl border border-white/10 flex flex-col items-center justify-center min-h-[92px]">
                        <Clock className="w-5 h-5 text-emerald-400 mb-1.5 shrink-0" />
                        <span className="font-black text-white text-sm sm:text-base block leading-none">
                          {profileStats.totalHours.toFixed(1)}h
                        </span>
                        <span className="text-[8px] sm:text-[9px] font-bold text-slate-400 uppercase mt-1 leading-tight">Total Hrs</span>
                      </div>
                      <div className="bg-slate-800/60 p-3 rounded-2xl border border-white/10 flex flex-col items-center justify-center min-h-[92px]">
                        <CheckCircle2 className="w-5 h-5 text-cyan-400 mb-1.5 shrink-0" />
                        <span className="font-black text-white text-sm sm:text-base block leading-none">
                          {profileStats.totalSessions}
                        </span>
                        <span className="text-[8px] sm:text-[9px] font-bold text-slate-400 uppercase mt-1 leading-tight">Check-Ins</span>
                      </div>
                    </div>
                  </div>

                  <div className="lg:col-span-2 space-y-4">
                    <div className="asean-glass-card rounded-3xl p-6 shadow-xl space-y-3">
                      <h3 className="text-xs font-extrabold text-cyan-400 uppercase tracking-widest flex items-center gap-1.5 border-b border-white/10 pb-2.5">
                        <Sparkles className="w-4 h-4 text-amber-400" />
                        Laboratory Standing & Badges
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
                        <div className="p-3.5 bg-amber-500/10 border border-amber-500/30 rounded-2xl flex items-center gap-3">
                          <Award className="w-8 h-8 text-amber-400 shrink-0" />
                          <div>
                            <span className="font-extrabold text-white block text-xs">
                              {studentReportsCount > 0
                                ? `${studentReportsCount} Issue Report${studentReportsCount === 1 ? '' : 's'} Logged`
                                : 'Clean Workstation'}
                            </span>
                            <span className="text-[10px] text-slate-400">Live Admin Synced Record</span>
                          </div>
                        </div>
                        <div className="p-3.5 bg-emerald-500/10 border border-emerald-500/30 rounded-2xl flex items-center gap-3">
                          <UserCheck className="w-8 h-8 text-emerald-400 shrink-0" />
                          <div>
                            <span className="font-extrabold text-white block text-xs">Lab Safety Pass</span>
                            <span className="text-[10px] text-slate-400">Active on {displayStation}</span>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="asean-glass-card rounded-3xl p-6 shadow-xl space-y-3 text-xs sm:text-sm">
                      <h3 className="text-xs font-extrabold text-cyan-400 uppercase tracking-widest border-b border-white/10 pb-2.5">Student Documents & Tools</h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        <button
                          type="button"
                          onClick={() => setShowReceiptModal(true)}
                          className="p-3.5 bg-slate-800/60 hover:bg-slate-800 rounded-2xl border border-white/10 flex items-center justify-between transition cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 text-white font-bold">
                            <Download className="w-4 h-4 text-cyan-400" />
                            <span>Download Lab Receipt</span>
                          </div>
                          <ChevronRight className="w-4 h-4 text-slate-500" />
                        </button>

                        <button
                          type="button"
                          onClick={() => setShowTelemetryModal(true)}
                          className="p-3.5 bg-slate-800/60 hover:bg-slate-800 rounded-2xl border border-white/10 flex items-center justify-between transition cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 text-white font-bold">
                            <Monitor className="w-4 h-4 text-emerald-400" />
                            <span>My Workstation Details</span>
                          </div>
                          <ChevronRight className="w-4 h-4 text-slate-500" />
                        </button>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleLogout}
                      className="w-full bg-rose-500/15 hover:bg-rose-500/25 active:scale-95 text-rose-300 font-extrabold py-4 rounded-2xl border border-rose-500/30 flex items-center justify-center gap-2 transition text-xs sm:text-sm shadow-xl cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>Leave Workstation & Logout</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </main>

        <nav
          className="sm:hidden fixed bottom-0 left-0 right-0 asean-glass border-t border-white/10 px-6 py-2.5 flex items-center justify-between text-slate-400 z-[10005] shadow-2xl pointer-events-auto"
          style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom))' }}
        >
          {[
            { id: 'home', icon: Home, label: 'Home' },
            { id: 'history', icon: Clock, label: 'History' },
            { id: 'notifications', icon: Bell, label: 'Notifications' },
            { id: 'profile', icon: User, label: 'Profile' }
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              style={{ touchAction: 'manipulation' }}
              onClick={() => setActiveTab(tab.id as any)}
              className={`relative flex-1 flex flex-col items-center justify-center gap-1 py-1.5 cursor-pointer transition ${
                activeTab === tab.id ? 'text-cyan-400 font-bold' : ''
              }`}
            >
              <tab.icon className="w-5 h-5" />
              {tab.id === 'notifications' && notifications.some((n) => n.unread) && (
                <span className="w-2 h-2 rounded-full bg-cyan-400 absolute top-1 right-1/4 animate-ping"></span>
              )}
              <span className="text-[10px]">{tab.label}</span>
            </button>
          ))}
        </nav>

        {showReportModal && (
          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md z-50 flex items-center justify-center p-4">
            <div className="w-full max-w-lg bg-slate-900 border border-slate-700 rounded-3xl shadow-2xl p-6 text-white space-y-5 animate-in fade-in zoom-in duration-200 max-h-[90vh] overflow-y-auto no-scrollbar">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 bg-rose-500/15 rounded-2xl border border-rose-500/30 text-rose-400">
                    <AlertTriangle className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-extrabold text-base text-white">Report Equipment Issue</h3>
                    <p className="text-[11px] text-slate-400">{displayStation} • {scannedLocation.lab}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowReportModal(false);
                    setReportError('');
                  }}
                  className="p-1.5 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {reportSuccess ? (
                <div className="py-8 text-center space-y-3">
                  <CheckCircle2 className="w-14 h-14 text-emerald-400 mx-auto animate-bounce" />
                  <h4 className="text-lg font-black text-white">Ticket Submitted Successfully!</h4>
                  <p className="text-xs text-slate-300">Lab technicians have been notified to inspect {displayStation}.</p>
                </div>
              ) : (
                <form onSubmit={(e) => void handleReportSubmit(e)} className="space-y-4">
                  {reportError && (
                    <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs font-bold">
                      {reportError}
                    </div>
                  )}

                  <div className="space-y-1.5 relative">
                    <label className="text-xs font-bold text-slate-300 block">
                      Select or Search Issue Category <span className="text-rose-400">*</span>
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        placeholder="Search category (e.g. Broken keyboard, Mouse lag)..."
                        value={selectedCategory || categorySearchQuery}
                        onChange={(e) => {
                          setSelectedCategory('');
                          setCategorySearchQuery(e.target.value);
                          setIsCategoryDropdownOpen(true);
                        }}
                        onFocus={() => setIsCategoryDropdownOpen(true)}
                        className="w-full bg-slate-950 border border-slate-800 rounded-2xl px-4 py-3 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500 pr-10"
                      />
                      <button
                        type="button"
                        onClick={() => setIsCategoryDropdownOpen((prev) => !prev)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <ChevronDown className="w-4 h-4" />
                      </button>
                    </div>

                    {isCategoryDropdownOpen && (
                      <div className="absolute left-0 right-0 top-full mt-1 bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl max-h-44 overflow-y-auto no-scrollbar z-20 divide-y divide-slate-800">
                        {filteredCategories.length > 0 ? (
                          filteredCategories.map((cat, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                setSelectedCategory(cat);
                                setCategorySearchQuery('');
                                setIsCategoryDropdownOpen(false);
                              }}
                              className="w-full text-left px-4 py-2.5 text-xs text-slate-300 hover:bg-cyan-600 hover:text-white transition flex items-center justify-between cursor-pointer"
                            >
                              <span>{cat}</span>
                              {selectedCategory === cat && <Check className="w-3.5 h-3.5 text-white" />}
                            </button>
                          ))
                        ) : (
                          <div className="px-4 py-2.5 text-xs text-slate-400 italic">
                            Press Enter to use custom category: "{categorySearchQuery}"
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex justify-between items-center">
                      <label className="text-xs font-bold text-slate-300 block">
                        Detailed Description <span className="text-rose-400">*</span>
                      </label>
                      <span className="text-[10px] text-slate-500">{description.length}/300</span>
                    </div>
                    <textarea
                      rows={4}
                      required
                      maxLength={300}
                      placeholder="Describe what is wrong with the equipment..."
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-2xl p-3.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500 resize-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-300 block">
                      Hardware Photo Evidence (Optional)
                    </label>
                    <input
                      type="file"
                      ref={fileInputRef}
                      accept="image/*"
                      onChange={(e) => void handlePhotoSelect(e)}
                      className="hidden"
                    />

                    {photoPreview ? (
                      <div className="relative rounded-2xl overflow-hidden border border-cyan-500/40 max-h-40 bg-slate-950 flex items-center justify-center">
                        <img src={photoPreview} alt="Hardware issue preview" className="object-cover w-full h-40" />
                        <button
                          type="button"
                          onClick={removePhoto}
                          className="absolute top-2 right-2 bg-rose-600 text-white p-1.5 rounded-full shadow-lg hover:bg-rose-500 transition cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          isPickingFileRef.current = true;
                          fileInputRef.current?.click();
                        }}
                        className="w-full py-4 border-2 border-dashed border-slate-800 hover:border-cyan-500/50 rounded-2xl flex flex-col items-center justify-center gap-1.5 text-slate-400 hover:text-white bg-slate-950/40 transition text-xs font-bold cursor-pointer"
                      >
                        <span>Tap to upload a photo</span>
                      </button>
                    )}
                  </div>

                  <div className="flex gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowReportModal(false)}
                      className="flex-1 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold py-3 rounded-2xl text-xs transition cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={!description.trim() || isSubmittingReport}
                      className="flex-1 bg-rose-600 hover:bg-rose-500 active:scale-95 text-white font-extrabold py-3 rounded-2xl text-xs transition flex items-center justify-center gap-2 shadow-lg shadow-rose-600/30 disabled:opacity-50 cursor-pointer"
                    >
                      {isSubmittingReport ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Submitting...</span>
                        </>
                      ) : (
                        <>
                          <Send className="w-4 h-4" />
                          <span>Submit Ticket</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}

        {showReceiptModal && (
          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md z-50 flex items-center justify-center p-4">
            <div className="w-full max-w-sm bg-slate-900 border border-slate-700 rounded-3xl shadow-2xl p-6 text-white space-y-4 animate-in fade-in zoom-in duration-200">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <h3 className="font-extrabold text-sm flex items-center gap-2">
                  <FileText className="w-4 h-4 text-cyan-400" />
                  Lab Session Receipt
                </h3>
                <button type="button" onClick={() => setShowReceiptModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div id="printable-receipt" className="bg-slate-800/50 rounded-2xl p-4 border border-slate-700/50 space-y-3 font-mono text-xs">
                <div className="text-center pb-3 border-b border-slate-700 border-dashed">
                  <h4 className="font-black text-lg text-white tracking-widest">JRMSU LABTRACK</h4>
                  <p className="text-[10px] text-slate-400">Official Lab Session Receipt</p>
                </div>

                <div className="space-y-2 pt-1">
                  <div className="flex justify-between"><span className="text-slate-400">Station:</span> <span className="text-white font-bold">{displayStation}</span></div>
                  <div className="flex justify-between"><span className="text-slate-400">Student:</span> <span className="text-white font-bold">{studentName}</span></div>
                  <div className="flex justify-between"><span className="text-slate-400">Campus:</span> <span className="text-cyan-400 font-bold text-right truncate pl-4">{scannedLocation.campus}</span></div>
                  <div className="flex justify-between"><span className="text-slate-400">Lab:</span> <span className="text-cyan-400 font-bold text-right truncate pl-4">{scannedLocation.lab}</span></div>
                  <div className="flex justify-between"><span className="text-slate-400">Date:</span> <span className="text-white">{currentDateStr}</span></div>
                  <div className="flex justify-between"><span className="text-slate-400">Duration:</span> <span className="text-emerald-400 font-bold">{formatDuration(sessionSeconds)}</span></div>
                </div>

                <div className="pt-3 border-t border-slate-700 border-dashed text-center">
                  <p className="text-[10px] text-emerald-400 font-bold">• VERIFIED & SECURED</p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  type="button"
                  onClick={() => setShowReceiptModal(false)}
                  className="flex-1 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold py-2.5 rounded-xl text-xs transition cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={handleSaveToStorage}
                  className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-2.5 rounded-xl text-xs transition flex items-center justify-center gap-1.5 shadow-lg shadow-emerald-600/30 cursor-pointer"
                >
                  <Download className="w-4 h-4" /> Save File
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="flex-1 bg-cyan-600 hover:bg-cyan-500 text-white font-bold py-2.5 rounded-xl text-xs transition flex items-center justify-center gap-1.5 shadow-lg shadow-cyan-600/30 cursor-pointer"
                >
                  <Printer className="w-4 h-4" /> Print
                </button>
              </div>
            </div>
          </div>
        )}

        {showDigitalIdModal && (
          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md z-50 flex items-center justify-center p-4">
            <div className="w-full max-w-xs bg-slate-900 text-white rounded-3xl p-6 shadow-2xl border border-cyan-500/30 text-center space-y-4">
              <div className="flex justify-between items-center border-b border-slate-800 pb-3">
                <span className="text-xs font-bold text-cyan-400 uppercase tracking-wider">JRMSU Digital Pass</span>
                <button type="button" onClick={() => setShowDigitalIdModal(false)} className="text-slate-400 cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="bg-white p-4 rounded-2xl mx-auto w-48 h-48 shadow-2xl flex flex-col items-center justify-center border-2 border-cyan-400">
                <QrCode className="w-36 h-36 text-slate-950" />
                <span className="text-[9px] font-mono font-bold text-slate-800 mt-1 tracking-widest">{realStudentId}</span>
              </div>
              <div>
                <h4 className="font-extrabold text-base">{studentName}</h4>
                <p className="text-xs text-slate-400">Student Account</p>
              </div>
              <button type="button" onClick={() => setShowDigitalIdModal(false)} className="w-full bg-cyan-600 text-white font-bold py-2.5 rounded-2xl text-xs cursor-pointer">
                Close Badge
              </button>
            </div>
          </div>
        )}

        {showTelemetryModal && (
          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md z-50 flex items-center justify-center p-4">
            <div className="w-full max-w-md bg-slate-900 border border-slate-700 rounded-3xl p-6 shadow-2xl space-y-4 text-white">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <h3 className="font-extrabold text-sm flex items-center gap-2">
                  <Monitor className="w-5 h-5 text-emerald-400" />
                  Active Workstation Telemetry
                </h3>
                <button type="button" onClick={() => setShowTelemetryModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="space-y-3 font-mono text-xs">
                <div className="p-3.5 bg-slate-800/60 rounded-2xl border border-white/10 flex justify-between">
                  <span className="text-slate-400">Station ID:</span>
                  <span className="text-white font-bold">{displayStation}</span>
                </div>
                <div className="p-3.5 bg-slate-800/60 rounded-2xl border border-white/10 flex justify-between">
                  <span className="text-slate-400">Laboratory:</span>
                  <span className="text-cyan-400 font-bold">{scannedLocation.lab}</span>
                </div>
                <div className="p-3.5 bg-slate-800/60 rounded-2xl border border-white/10 flex justify-between">
                  <span className="text-slate-400">Live Duration:</span>
                  <span className="text-amber-400 font-bold">{formatDuration(sessionSeconds)}</span>
                </div>
              </div>
              <button type="button" onClick={() => setShowTelemetryModal(false)} className="w-full bg-slate-800 text-white font-bold py-3 rounded-2xl text-xs cursor-pointer">
                Close Details
              </button>
            </div>
          </div>
        )}

        {selectedReportDetail && (
          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md z-50 flex items-center justify-center p-4">
            <div className="w-full max-w-sm bg-slate-900 border border-slate-700 rounded-3xl p-6 shadow-2xl space-y-3 text-white">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <h3 className="font-extrabold text-sm">{selectedReportDetail.title}</h3>
                <button type="button" onClick={() => setSelectedReportDetail(null)} className="text-slate-400 cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">{selectedReportDetail.detail}</p>
              <button type="button" onClick={() => setSelectedReportDetail(null)} className="w-full bg-slate-800 text-white font-bold py-2.5 rounded-2xl text-xs cursor-pointer">
                Close
              </button>
            </div>
          </div>
        )}

        {showRulesModal && (
          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md z-50 flex items-center justify-center p-4">
            <div className="w-full max-w-sm bg-slate-900 border border-slate-700 rounded-3xl p-6 shadow-2xl space-y-4 text-white">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <h3 className="font-extrabold text-sm flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-emerald-400" />
                  JRMSU Lab Guidelines
                </h3>
                <button type="button" onClick={() => setShowRulesModal(false)} className="text-slate-400 cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <ul className="text-xs space-y-2 text-slate-300 list-disc pl-4 leading-relaxed">
                <li>Always scan the workstation QR code upon sitting down.</li>
                <li>Food and drinks are strictly prohibited inside the computer labs.</li>
                <li>Report any hardware or display issues immediately via the portal.</li>
              </ul>
              <button type="button" onClick={() => setShowRulesModal(false)} className="w-full bg-slate-800 text-white font-bold py-2.5 rounded-2xl text-xs cursor-pointer">
                Got It
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default StudentPortalPage;