import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Briefcase, GitCommitHorizontal, KeyRound, Layers, Menu, MessageSquare, Search, ShieldCheck, UserCheck, X } from 'lucide-react';
import { api, ApiHttpError, setAuthToken, getAuthToken, type GrievancePage, type SseChangedDelta } from './api/client';
import { AuthPortal } from './components/AuthPortal';
import { VariantSwitcher } from './components/VariantSwitcher';
import { CommandPalette, CommandIcons, type CommandAction } from './components/CommandPalette';
import { HeroScene, NyayaMark } from './components/illustrations/NyayaArt';
import { SketchBackdrop } from './components/illustrations/SketchBackdrop';
import { L, UI } from './design/copy';
import {
  LARGE_TEXT_KEY,
  VARIANT_MAP,
  persistVariant,
  resolveInitialVariant,
  trackAbEvent,
  type VariantId,
} from './design/variants';
import {
  SvgChevron,
  SvgClockDial,
  SvgCycleSync,
  SvgMicWave,
  SvgNodeGraph,
  SvgShieldSeal,
} from './components/icons/BespokeIcons';
import { AnimatedTabs } from '../components/ui/animated-tabs';
import type { OfficerTab } from './components/OfficerConsole';
import type {
  ApprovalRequest,
  AuditLog,
  AuthConfigResponse,
  AuthUser,
  AutonomyMode,
  CategoryMaster,
  DepartmentBottleneck,
  DepartmentDirectory,
  Grievance,
  IncidentView,
  NyayaRole,
  ObservabilityPlatformStatus,
  OutboxMessage,
  SlaAlert,
  TalukaHotspot,
} from '../../Other_Files/shared/types';

type RoutePath = '/login' | '/citizen' | '/forum' | '/officer' | '/traces' | '/safety' | '/dev';

function isStaffRole(role: NyayaRole | undefined): boolean {
  return (
    role === 'JUNIOR_OFFICER' ||
    role === 'OFFICER' ||
    role === 'SUPERVISOR' ||
    role === 'ADMIN'
  );
}

function defaultRouteForRole(role: NyayaRole | undefined): RoutePath {
  if (role === 'ADMIN') return '/dev';
  if (role === 'JUNIOR_OFFICER' || role === 'OFFICER' || role === 'SUPERVISOR') return '/officer';
  if (role === 'CITIZEN') return '/citizen';
  return '/login';
}

function hasAccessToRoute(role: NyayaRole | undefined, route: RoutePath): boolean {
  if (route === '/traces' || route === '/login') return true;
  if (!role) return false;
  if (route === '/citizen' || route === '/forum') return true;
  if (route === '/officer') return isStaffRole(role);
  if (route === '/dev' || route === '/safety') return role === 'ADMIN';
  return false;
}

function routeMeta(route: RoutePath): { label: string; hint: string } {
  switch (route) {
    case '/dev':
      return {
        label: 'Dev Dual-View Workspace',
        hint: 'Developer / Admin login required',
      };
    case '/safety':
      return {
        label: '10 Red-Team Safety Proofs',
        hint: 'Developer / Admin login required',
      };
    case '/officer':
      return {
        label: 'Officer Command Desk',
        hint: 'Junior Officer, Officer, Supervisor, or Admin login required',
      };
    case '/citizen':
      return {
        label: 'Citizen Grievance Portal',
        hint: 'Citizen, Officer, or Admin login required',
      };
    case '/forum':
      return {
        label: 'Community Forum',
        hint: 'Sign in with a Citizen or Staff account to share thoughts and awareness',
      };
    default:
      return {
        label: 'NyayaFlow Portal',
        hint: 'Sign in with your assigned role',
      };
  }
}

function parseRoute(pathname: string): { route: RoutePath; traceId: string | null } {
  if (pathname === '/citizen') return { route: '/citizen', traceId: null };
  if (pathname === '/forum') return { route: '/forum', traceId: null };
  if (pathname === '/officer') return { route: '/officer', traceId: null };
  if (pathname === '/safety') return { route: '/safety', traceId: null };
  if (pathname === '/dev' || pathname === '/demo') return { route: '/dev', traceId: null };
  if (pathname === '/traces') return { route: '/traces', traceId: null };
  if (pathname.startsWith('/traces/')) {
    const id = decodeURIComponent(pathname.slice('/traces/'.length).split('/')[0] || '');
    return { route: '/traces', traceId: id || null };
  }
  return { route: '/login', traceId: null };
}

const OfficerConsole = lazy(() => import('./components/OfficerConsole').then(m => ({ default: m.OfficerConsole })));
const CitizenExperience = lazy(() => import('./components/CitizenExperience').then(m => ({ default: m.CitizenExperience })));
const CommunityForum = lazy(() => import('./components/CommunityForum').then(m => ({ default: m.CommunityForum })));
const PublicTraceView = lazy(() => import('./components/PublicTraceView').then(m => ({ default: m.PublicTraceView })));
const SafetyProofView = lazy(() => import('./components/SafetyProofView').then(m => ({ default: m.SafetyProofView })));
const TraceAndOutboxPanel = lazy(() => import('./components/TraceAndOutboxPanel').then(m => ({ default: m.TraceAndOutboxPanel })));
const StaffAccessManager = lazy(() => import('./components/StaffAccessManager').then(m => ({ default: m.StaffAccessManager })));

const emptyPage: GrievancePage = {
  items: [], total: 0, offset: 0, limit: 50, has_more: false, followup_requested: 0,
  scope: { total: 0, open: 0, pending_review: 0, urgent: 0, talukas: [] },
};

const GLOBAL_REFRESH_EVENTS = new Set([
  'policy_hot_reload',
  'categories_reloaded',
  'category_mutated',
  'autonomy_mode',
  'demo_clock',
  'hydrated',
  'incidents',
  'approval_consumed',
  'approval_rejected',
]);

function isOpenGrievance(g: Grievance): boolean {
  return g.status !== 'RESOLVED' && g.status !== 'DRAFT';
}

function isUrgentOpenGrievance(g: Grievance): boolean {
  return isOpenGrievance(g) && (g.priority_band === 'P1' || g.priority_band === 'P2');
}

function isActiveFollowup(g: Grievance): boolean {
  return (g.followup_count ?? 0) > 0 && g.status !== 'RESOLVED';
}

export default function App() {
  const initialRoute = parseRoute(window.location.pathname);
  const [route, setRoute] = useState<RoutePath>(initialRoute.route);
  const [activeTraceId, setActiveTraceId] = useState<string | null>(initialRoute.traceId);
  const [officerTab, setOfficerTab] = useState<OfficerTab>('queue');
  const [variant, setVariant] = useState<VariantId>(() => resolveInitialVariant());
  const [largeText, setLargeText] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem(LARGE_TEXT_KEY) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    trackAbEvent('exposure', variant);
  }, [variant]);

  useEffect(() => {
    document.documentElement.classList.toggle('nf-large-text', largeText);
    try {
      window.localStorage.setItem(LARGE_TEXT_KEY, largeText ? '1' : '0');
    } catch {
      // storage unavailable
    }
  }, [largeText]);

  const handleVariantChange = useCallback((next: VariantId) => {
    setMobileNavOpen(false);
    persistVariant(next);
    setVariant(next);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setMobileNavOpen(false);
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const [authReady, setAuthReady] = useState(false);
  const [authConfig, setAuthConfig] = useState<AuthConfigResponse | null>(null);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);

  const [firstPage, setFirstPage] = useState<GrievancePage>(emptyPage);
  const grievances = firstPage.items;
  const [caseDetail, setCaseDetail] = useState<Awaited<ReturnType<typeof api.getGrievance>> | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [incidents, setIncidents] = useState<IncidentView[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0);
  const [alerts, setAlerts] = useState<SlaAlert[]>([]);
  const [categories, setCategories] = useState<CategoryMaster[]>([]);
  const [departments, setDepartments] = useState<DepartmentDirectory[]>([]);
  const [bottlenecks, setBottlenecks] = useState<DepartmentBottleneck[]>([]);
  const [hotspots, setHotspots] = useState<TalukaHotspot[]>([]);
  const [outbox, setOutbox] = useState<OutboxMessage[]>([]);
  const [outboxTotal, setOutboxTotal] = useState(0);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditLogsTotal, setAuditLogsTotal] = useState(0);
  const [observability, setObservability] = useState<ObservabilityPlatformStatus | null>(null);
  const [autonomyMode, setAutonomyMode] = useState<AutonomyMode>('GUARDED');
  const [demoClockHours, setDemoClockHours] = useState(0);
  const [demoClockEnabled, setDemoClockEnabled] = useState(false);
  const [effectiveNow, setEffectiveNow] = useState(new Date().toISOString());
  const [loading, setLoading] = useState(false);
  const [scenarioBusy, setScenarioBusy] = useState<string | null>(null);
  const [completedScenarios, setCompletedScenarios] = useState<string[]>([]);
  const [scenarioProof, setScenarioProof] = useState<{
    endpoint: string;
    executed_at: string;
    latency_ms: number;
    title: string;
    steps: string[];
    grievanceIds: string[];
    traceId?: string;
  } | null>(null);
  const [showContextGuide, setShowContextGuide] = useState<boolean>(false);
  const [studioStage, setStudioStage] = useState<'officer' | 'citizen'>('officer');
  const [showAuditRail, setShowAuditRail] = useState<boolean>(true);
  const [showScenariosDrawer, setShowScenariosDrawer] = useState<boolean>(false);
  const [showStaffManager, setShowStaffManager] = useState<boolean>(false);
  const [mobileNavOpen, setMobileNavOpen] = useState<boolean>(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeMenuButton = useRef<HTMLButtonElement>(null);
  const [paletteOpen, setPaletteOpen] = useState<boolean>(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<boolean>(false);

  const navigate = useCallback((target: RoutePath, traceIdParam: string | null = null) => {
    setMobileNavOpen(false);
    const url = target === '/traces' && traceIdParam ? `/traces/${encodeURIComponent(traceIdParam)}` : target;
    window.history.pushState({}, '', url);
    setRoute(target);
    setActiveTraceId(traceIdParam);
  }, []);

  useEffect(() => {
    const onPop = () => {
      const parsed = parseRoute(window.location.pathname);
      setMobileNavOpen(false);
      setRoute(parsed.route);
      setActiveTraceId(parsed.traceId);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const desktop = window.matchMedia('(min-width: 64rem)');
    const close = () => setMobileNavOpen(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeMenuButton.current?.focus();
    window.addEventListener('keydown', onKey);
    desktop.addEventListener('change', close);
    return () => {
      window.removeEventListener('keydown', onKey);
      desktop.removeEventListener('change', close);
      document.body.style.overflow = overflow;
      menuButton.current?.focus({ preventScroll: true });
    };
  }, [mobileNavOpen]);

  const clearProtectedState = useCallback(() => {
    setFirstPage(emptyPage);
    setCaseDetail(null);
    setSelectedId(null);
    setIncidents([]);
    setApprovals([]);
    setPendingApprovalsCount(0);
    setOfficerTab('queue');
    setAlerts([]);
    setBottlenecks([]);
    setHotspots([]);
    setOutbox([]);
    setOutboxTotal(0);
    setAuditLogs([]);
    setAuditLogsTotal(0);
    setScenarioProof(null);
    setCompletedScenarios([]);
    setShowStaffManager(false);
    setShowScenariosDrawer(false);
    setSyncError(null);
    setActionError(null);
  }, []);

  const refreshAuthBootstrap = useCallback(async () => {
    try {
      const [cfg, health] = await Promise.all([api.getAuthConfig(), api.getHealth()]);
      setAuthConfig(cfg);
      setDemoClockHours(health.demo_clock_offset_hours);
      setDemoClockEnabled(health.demo_clock_enabled);
      setEffectiveNow(health.effective_now);
      setAutonomyMode(health.autonomy_mode);
      if (health.observability) setObservability(health.observability);

      if (!cfg.auth_enforced) {
        const me = await api.getMe();
        setAuthUser(me.user);
      }
    } catch {
      // Leave authReady true so login portal still renders cleanly
    } finally {
      setAuthReady(true);
    }
  }, []);

  useEffect(() => {
    void refreshAuthBootstrap();
  }, [refreshAuthBootstrap]);

  // Auto-login landing: if the server runs in open mode (auth disabled) or a
  // valid session already exists, opening "/" or "/login" goes straight to
  // that role's workspace instead of stopping on the sign-in screen.
  useEffect(() => {
    if (!authReady || !authUser) return;
    if (route === '/login') {
      navigate(defaultRouteForRole(authUser.role));
    }
  }, [authReady, authUser, route, navigate]);

  const handleSignOut = useCallback(() => {
    setAuthToken(null);
    setAuthUser(null);
    clearProtectedState();
    void api.getAuthConfig().then(setAuthConfig).catch(() => {});
    if (parseRoute(window.location.pathname).route !== '/traces') {
      navigate('/login');
    }
  }, [clearProtectedState, navigate]);

  const requestSequence = useRef(0);
  const liveRefresh = useRef<number | undefined>(undefined);
  const firstPageRef = useRef(firstPage);
  firstPageRef.current = firstPage;
  const caseDetailRef = useRef(caseDetail);
  caseDetailRef.current = caseDetail;
  const categoriesRef = useRef(categories);
  categoriesRef.current = categories;

  const applyGrievanceUpdate = useCallback((updated: Grievance, replaceId?: string) => {
    setFirstPage((prev) => {
      const idx = prev.items.findIndex(
        (g) => g.id === updated.id || (replaceId ? g.id === replaceId : false)
      );
      if (idx === -1) {
        const nextItems = [updated, ...prev.items];
        const talukas =
          updated.taluka && updated.taluka !== 'Unspecified' && !prev.scope.talukas.includes(updated.taluka)
            ? [...prev.scope.talukas, updated.taluka]
            : prev.scope.talukas;
        return {
          ...prev,
          items: nextItems,
          total: prev.total + 1,
          followup_requested: (prev.followup_requested ?? 0) + (isActiveFollowup(updated) ? 1 : 0),
          scope: {
            ...prev.scope,
            total: prev.scope.total + 1,
            open: prev.scope.open + (isOpenGrievance(updated) ? 1 : 0),
            pending_review:
              prev.scope.pending_review + (updated.status === 'PENDING_HUMAN_REVIEW' ? 1 : 0),
            urgent: prev.scope.urgent + (isUrgentOpenGrievance(updated) ? 1 : 0),
            talukas,
          },
        };
      }

      const existing = prev.items[idx];
      const isPlaceholder = existing.id !== updated.id || (existing.status as string) === 'SUBMITTING';
      if (!isPlaceholder && updated.case_version < existing.case_version) {
        return prev;
      }

      const nextItems = prev.items
        .map((g, i) => (i === idx ? updated : g))
        .filter((g, i) => i === idx || (g.id !== updated.id && (!replaceId || g.id !== replaceId)));

      const openDelta = (isOpenGrievance(updated) ? 1 : 0) - (isOpenGrievance(existing) ? 1 : 0);
      const pendingDelta =
        (updated.status === 'PENDING_HUMAN_REVIEW' ? 1 : 0) -
        (existing.status === 'PENDING_HUMAN_REVIEW' ? 1 : 0);
      const urgentDelta =
        (isUrgentOpenGrievance(updated) ? 1 : 0) - (isUrgentOpenGrievance(existing) ? 1 : 0);
      const followupDelta = (isActiveFollowup(updated) ? 1 : 0) - (isActiveFollowup(existing) ? 1 : 0);

      return {
        ...prev,
        items: nextItems,
        followup_requested: Math.max(0, (prev.followup_requested ?? 0) + followupDelta),
        scope: {
          ...prev.scope,
          open: Math.max(0, prev.scope.open + openDelta),
          pending_review: Math.max(0, prev.scope.pending_review + pendingDelta),
          urgent: Math.max(0, prev.scope.urgent + urgentDelta),
        },
      };
    });

    setCaseDetail((prev) => {
      if (!prev) return prev;
      if (prev.grievance.id !== updated.id && (!replaceId || prev.grievance.id !== replaceId)) {
        return prev;
      }
      if (prev.grievance.id === updated.id && updated.case_version < prev.grievance.case_version) {
        return prev;
      }
      return { ...prev, grievance: updated };
    });

    if (replaceId) {
      setSelectedId((prev) => (prev === replaceId ? updated.id : prev));
    }
  }, []);

  const removeGrievance = useCallback((id: string) => {
    setFirstPage((prev) => {
      const existing = prev.items.find((g) => g.id === id);
      if (!existing) return prev;
      return {
        ...prev,
        items: prev.items.filter((g) => g.id !== id),
        total: Math.max(0, prev.total - 1),
        followup_requested: Math.max(
          0,
          (prev.followup_requested ?? 0) - (isActiveFollowup(existing) ? 1 : 0)
        ),
        scope: {
          ...prev.scope,
          total: Math.max(0, prev.scope.total - 1),
          open: Math.max(0, prev.scope.open - (isOpenGrievance(existing) ? 1 : 0)),
          pending_review: Math.max(
            0,
            prev.scope.pending_review - (existing.status === 'PENDING_HUMAN_REVIEW' ? 1 : 0)
          ),
          urgent: Math.max(0, prev.scope.urgent - (isUrgentOpenGrievance(existing) ? 1 : 0)),
        },
      };
    });
    setSelectedId((prev) => (prev === id ? null : prev));
  }, []);

  const applyOptimisticGrievance = useCallback(
    (id: string, patchFn: (g: Grievance) => Grievance): (() => void) => {
      const priorPage = firstPageRef.current.items.find((g) => g.id === id) ?? null;
      const priorDetail =
        caseDetailRef.current?.grievance.id === id ? caseDetailRef.current.grievance : null;

      let optimisticVersion = priorPage?.case_version ?? priorDetail?.case_version ?? 0;

      if (priorPage) {
        const patched = patchFn(priorPage);
        optimisticVersion = Math.max(optimisticVersion, patched.case_version);
        applyGrievanceUpdate(patched);
      }
      if (priorDetail && priorDetail !== priorPage) {
        const patched = patchFn(priorDetail);
        optimisticVersion = Math.max(optimisticVersion, patched.case_version);
        setCaseDetail((prev) =>
          prev && prev.grievance.id === id ? { ...prev, grievance: patched } : prev
        );
      }

      return () => {
        if (priorPage) {
          setFirstPage((prev) => {
            const current = prev.items.find((g) => g.id === id);
            if (!current || current.case_version > optimisticVersion) return prev;
            return {
              ...prev,
              items: prev.items.map((g) => (g.id === id ? priorPage : g)),
            };
          });
        }
        if (priorDetail) {
          setCaseDetail((prev) => {
            if (!prev || prev.grievance.id !== id) return prev;
            if (prev.grievance.case_version > optimisticVersion) return prev;
            return { ...prev, grievance: priorDetail };
          });
        }
      };
    },
    [applyGrievanceUpdate]
  );

  const applyCategoryUpdate = useCallback((updated: CategoryMaster) => {
    setCategories((prev) =>
      prev.map((c) => (c.category_id === updated.category_id ? updated : c))
    );
  }, []);

  const applyOptimisticCategory = useCallback(
    (categoryId: string, patch: Partial<CategoryMaster>): (() => void) => {
      const prior = categoriesRef.current.find((c) => c.category_id === categoryId) ?? null;
      if (prior) {
        setCategories((prev) =>
          prev.map((c) => (c.category_id === categoryId ? { ...c, ...patch } : c))
        );
      }
      return () => {
        if (prior) {
          setCategories((prev) =>
            prev.map((c) =>
              c.category_id === categoryId && c.policy_version <= prior.policy_version
                ? prior
                : c
            )
          );
        }
      };
    },
    []
  );

  const applyApprovalUpdate = useCallback((updated: ApprovalRequest) => {
    setApprovals((prev) => {
      const exists = prev.some((a) => a.approval_id === updated.approval_id);
      const next = exists
        ? prev.map((a) => (a.approval_id === updated.approval_id ? updated : a))
        : [updated, ...prev];
      setPendingApprovalsCount(next.filter((a) => a.status === 'PENDING').length);
      return next;
    });
  }, []);
  const refreshAll = useCallback(async () => {
    // A save also produces an SSE event. A read started after that event
    // already covers it, so don't fetch the entire desk again half a second later.
    window.clearTimeout(liveRefresh.current);
    liveRefresh.current = undefined;
    const request=++requestSequence.current;
    const session=getAuthToken();
    if (!authUser) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setRetrying(true);
    try {
      const staff = isStaffRole(authUser.role);
      const baseCalls = [api.getHealth(), api.getCategories(), api.listGrievances()] as const;
      const staffCalls = staff
        ? ([
            api.listIncidents(),
            api.listApprovals(),
            api.listAlerts(),
            api.listOutbox(),
            api.listAuditLogs(),
            api.getBottlenecksAndHotspots(),
          ] as const)
        : ([] as const);

      const results = await Promise.allSettled([...baseCalls, ...staffCalls]);
      if(session!==getAuthToken()||request!==requestSequence.current)return;
      const [healthRes, catsRes, grvsRes] = results;

      const anyExpired = results.some(
        (r) => r.status === 'rejected' && r.reason instanceof ApiHttpError && r.reason.status === 401
      );
      if (anyExpired) {
        handleSignOut();
        setActionError('Your session expired. Please sign in again.');
        return;
      }

      const failedFeeds: string[] = [];

      if (healthRes.status === 'fulfilled') {
        setDemoClockHours(healthRes.value.demo_clock_offset_hours);
        setDemoClockEnabled(healthRes.value.demo_clock_enabled);
        setEffectiveNow(healthRes.value.effective_now);
        setAutonomyMode(healthRes.value.autonomy_mode);
        if (healthRes.value.observability) setObservability(healthRes.value.observability);
      } else {
        failedFeeds.push('health');
      }

      if (catsRes.status === 'fulfilled') {
        setCategories(catsRes.value.categories);
        setDepartments(catsRes.value.departments);
      } else {
        failedFeeds.push('categories');
      }

      if (grvsRes.status === 'fulfilled') {
        setFirstPage(grvsRes.value);
        setSelectedId((prev) => {
          if (prev && (staff || grvsRes.value.items.some((g) => g.id === prev))) return prev;
          return grvsRes.value.items[0]?.id ?? null;
        });
      } else {
        failedFeeds.push('grievances');
      }

      if (staff) {
        const [, , , incsRes, aprsRes, altsRes, outRes, logsRes, intelRes] = results as [
          typeof healthRes,
          typeof catsRes,
          typeof grvsRes,
          PromiseSettledResult<Awaited<ReturnType<typeof api.listIncidents>>>,
          PromiseSettledResult<Awaited<ReturnType<typeof api.listApprovals>>>,
          PromiseSettledResult<Awaited<ReturnType<typeof api.listAlerts>>>,
          PromiseSettledResult<Awaited<ReturnType<typeof api.listOutbox>>>,
          PromiseSettledResult<Awaited<ReturnType<typeof api.listAuditLogs>>>,
          PromiseSettledResult<Awaited<ReturnType<typeof api.getBottlenecksAndHotspots>>>,
        ];

        if (incsRes.status === 'fulfilled') setIncidents(incsRes.value.items);
        else failedFeeds.push('incidents');

        if (aprsRes.status === 'fulfilled') {
          setApprovals(aprsRes.value.items);
          setPendingApprovalsCount(aprsRes.value.pending_count);
        } else failedFeeds.push('approvals');

        if (altsRes.status === 'fulfilled') setAlerts(altsRes.value.items);
        else failedFeeds.push('alerts');

        if (outRes.status === 'fulfilled') {
          setOutbox(outRes.value.items);
          setOutboxTotal(outRes.value.total);
        } else failedFeeds.push('outbox');

        if (logsRes.status === 'fulfilled') {
          setAuditLogs(logsRes.value.items);
          setAuditLogsTotal(logsRes.value.total);
        } else failedFeeds.push('audit logs');

        if (intelRes.status === 'fulfilled') {
          setBottlenecks(intelRes.value.bottlenecks);
          setHotspots(intelRes.value.hotspots);
        } else {
          failedFeeds.push('analytics');
        }
      } else {
        setIncidents([]);
        setApprovals([]);
        setPendingApprovalsCount(0);
        setAlerts([]);
        setOutbox([]);
        setOutboxTotal(0);
        setAuditLogs([]);
        setAuditLogsTotal(0);
        setBottlenecks([]);
        setHotspots([]);
      }

      if (failedFeeds.length > 0) {
        setSyncError(
          `Could not refresh ${failedFeeds.join(', ')}. Showing the last loaded data where available.`
        );
      } else {
        setSyncError(null);
      }
    } finally {
      if(request===requestSequence.current){setLoading(false);setRetrying(false);}
    }
  }, [authUser, handleSignOut]);

  useEffect(() => {
    if (authUser) {
      void refreshAll();
    } else {
      clearProtectedState();
    }
  }, [authUser, clearProtectedState, refreshAll]);

  useEffect(()=>{
    const token=getAuthToken();
    if(!authUser||!token)return;
    const controller=new AbortController();
    let reconnect: number | undefined;
    const schedule = () => {
      if (controller.signal.aborted || liveRefresh.current !== undefined) return;
      liveRefresh.current = window.setTimeout(() => void refreshAll(), 500);
    };
    async function connect(){
      try{
        const response=await fetch('/api/v1/events',{headers:{Authorization:`Bearer ${token}`},signal:controller.signal});
        if(!response.ok||!response.body)throw Error('Updates unavailable');
        const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer='';
        while(!controller.signal.aborted){
          const {done,value}=await reader.read();if(done)break;
          const messages=(buffer+value).split('\n\n');buffer=messages.pop()??'';
          for (const frame of messages) {
            const lines = frame.split('\n');
            const eventLine = lines.find((l) => l.startsWith('event:'));
            if (!eventLine || eventLine.slice(6).trim() !== 'changed') continue;
            const dataStr = lines
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).trim())
              .join('');
            if (!dataStr) {
              schedule();
              continue;
            }
            try {
              const payload = JSON.parse(dataStr) as SseChangedDelta;
              if (payload.grievance) {
                applyGrievanceUpdate(payload.grievance);
              }
              if (!payload.grievance || (payload.type && GLOBAL_REFRESH_EVENTS.has(payload.type))) {
                schedule();
              }
            } catch {
              schedule();
            }
          }
        }
      }catch{/* Reconnect after temporary network loss. */}
      if(!controller.signal.aborted)reconnect=window.setTimeout(()=>{schedule();void connect()},10000);
    }
    void connect();window.addEventListener('online',schedule);
    return () => {
      controller.abort();
      window.clearTimeout(liveRefresh.current);
      liveRefresh.current = undefined;
      window.clearTimeout(reconnect);
      window.removeEventListener('online', schedule);
    };
  },[authUser,refreshAll,applyGrievanceUpdate]);

  const handleAuthenticated = async (token: string, user: AuthUser) => {
    setAuthToken(token);
    setAuthUser(user);
    setActionError(null);
    const cfg = await api.getAuthConfig().catch(() => null);
    if (cfg) setAuthConfig(cfg);

    const requestedIsAllowed =
      route !== '/login' && route !== '/traces' && hasAccessToRoute(user.role, route);
    if (requestedIsAllowed) {
      return;
    }
    navigate(defaultRouteForRole(user.role));
  };

  // A filtered result or an incident can point beyond the newest page. Keep
  // actions pinned to that reference, even when new cases arrive over SSE.
  const onFirstPage = grievances.find(g => g.id === selectedId);
  useEffect(() => {
    if (!selectedId || onFirstPage || !authUser || !isStaffRole(authUser.role)) {
      setCaseDetail(null);
      return;
    }
    let current = true;
    const session = getAuthToken();
    api.getGrievance(selectedId).then(detail => {
      if (current && session === getAuthToken()) setCaseDetail(detail);
    }).catch(() => {
      if (!current || session !== getAuthToken()) return;
      setCaseDetail(null);
      setSyncError('Could not load the selected complaint. Refresh or select another case.');
    });
    return () => { current = false; };
  }, [authUser, firstPage, onFirstPage, selectedId]);
  const detail = !onFirstPage && caseDetail?.grievance.id === selectedId ? caseDetail : null;
  const selectedGrievance = onFirstPage ?? detail?.grievance ?? (selectedId ? null : grievances[0] ?? null);
  const visibleLogs = detail ? [...detail.audit_logs, ...auditLogs.filter(l => l.grievance_id !== selectedId)] : auditLogs;

  const handleRunScenario = async (scenarioId: 's1' | 's2' | 's3' | 's4') => {
    setScenarioBusy(scenarioId);
    setScenarioProof(null);
    setActionError(null);
    try {
      const res = await api.triggerDemoScenario(scenarioId);
      await refreshAll();
      if (res.grievances[0]) {
        setSelectedId(res.grievances[0].id);
      }
      setStudioStage('officer');
      setShowAuditRail(true);
      if (scenarioId === 's1') setOfficerTab('queue');
      else if (scenarioId === 's2') setOfficerTab('copilot');
      else if (scenarioId === 's3') setOfficerTab('incidents');
      else if (scenarioId === 's4') setOfficerTab('policy');

      setCompletedScenarios((prev) => (prev.includes(scenarioId) ? prev : [...prev, scenarioId]));

      if (res.proof) {
        setScenarioProof({
          ...res.proof,
          grievanceIds: res.grievances.map((g) => g.id),
          traceId: res.grievances[0]?.trace_id,
        });
      }
      if (route !== '/dev') navigate('/dev');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to run scenario right now.';
      setActionError(`Scenario ${scenarioId.toUpperCase()} failed: ${message}`);
    } finally {
      setScenarioBusy(null);
    }
  };

  const navItems: {
    path: RoutePath;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    group: 'workspace' | 'governance';
  }[] = authUser
    ? [
        ...(authUser.role === 'ADMIN'
          ? [{ path: '/dev' as const, label: 'Dev Workspace', icon: <Layers className="size-4 shrink-0" aria-hidden="true" />, group: 'workspace' as const }]
          : []),
        { path: '/citizen' as const, label: 'File Complaint', icon: <UserCheck className="size-4 shrink-0" aria-hidden="true" />, group: 'workspace' as const },
        { path: '/forum' as const, label: 'Forum', icon: <MessageSquare className="size-4 shrink-0" aria-hidden="true" />, group: 'workspace' as const },
        ...(isStaffRole(authUser.role)
          ? [{
              path: '/officer' as const,
              label: 'Officer Desk',
              icon: <Briefcase className="size-4 shrink-0" aria-hidden="true" />,
              badge: firstPage.scope.open || undefined,
              group: 'workspace' as const,
            }]
          : []),
        { path: '/traces' as const, label: 'Public Traces', icon: <GitCommitHorizontal className="size-4 shrink-0" aria-hidden="true" />, group: 'governance' as const },
        ...(authUser.role === 'ADMIN'
          ? [{
              path: '/safety' as const,
              label: 'Safety Proof',
              icon: <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />,
              group: 'governance' as const,
            }]
          : []),
      ]
    : [
        { path: '/login', label: 'Sign In', icon: <KeyRound className="size-4 shrink-0" aria-hidden="true" />, group: 'workspace' },
        { path: '/traces', label: 'Public Traces', icon: <GitCommitHorizontal className="size-4 shrink-0" aria-hidden="true" />, group: 'governance' },
      ];

  const userHomeRoute = defaultRouteForRole(authUser?.role);
  const authorizedForCurrentRoute = hasAccessToRoute(authUser?.role, route);
  const meta = routeMeta(route);
  const isSortedShell = variant === 'a';
  const userInitials = authUser
    ? authUser.full_name
        .split(' ')
        .map((p) => p[0])
        .filter(Boolean)
        .slice(0, 2)
        .join('')
        .toUpperCase()
    : 'NF';

  return (
    <div
      className={`nf-app min-h-screen overflow-x-clip flex ${isSortedShell ? '' : 'flex-col'}`}
      data-variant={variant}
    >
      <a
        href="#nf-main"
        inert={mobileNavOpen}
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:top-2 focus:left-2 focus:px-4 focus:py-2 focus:rounded-full focus:bg-black focus:text-white"
      >
        Skip to main content
      </a>

      {/* Sorted UI Floating White Sidebar (Variant A default) */}
      {isSortedShell && (
        <>
          {mobileNavOpen && (
            <div
              className="fixed inset-0 z-[70] bg-black/15 backdrop-blur-[2px] lg:hidden"
              onClick={() => setMobileNavOpen(false)}
              aria-hidden="true"
            />
          )}
          <aside
            id="workspace-sidebar"
            className={`sorted-sidebar ${mobileNavOpen ? 'is-open' : ''}`}
            role={mobileNavOpen ? 'dialog' : undefined}
            aria-modal={mobileNavOpen || undefined}
            aria-label="Workspace sidebar"
          >
            <div
              className="h-full rounded-3xl bg-white flex flex-col overflow-hidden"
              style={{ boxShadow: '0 1px 2px rgba(30, 30, 28, 0.05)' }}
            >
              {/* Brand header */}
              <div className="px-4 pt-5 pb-4 flex items-center gap-3">
                <a
                  href={userHomeRoute}
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(userHomeRoute);
                  }}
                  className="inline-flex size-[38px] items-center justify-center rounded-full bg-[#1E1E1C] text-[#F2A93B] shrink-0"
                  aria-label="NyayaFlow home"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 12.5 9 17 20 6" />
                  </svg>
                </a>
                <div className="min-w-0 flex-1">
                  <div className="text-[17px] font-semibold tracking-[-0.01em] leading-none text-[#1E1E1C] truncate">
                    NyayaFlow
                  </div>
                  <div className="text-[11.5px] text-[#55544F] mt-1 truncate">
                    संवाद सेवा · Nanded
                  </div>
                </div>
                <button
                  type="button"
                  ref={closeMenuButton}
                  onClick={() => setMobileNavOpen(false)}
                  aria-label="Close navigation"
                  className="lg:hidden grid size-8 place-items-center rounded-full text-[#55544F] hover:bg-[#F1EFEA]"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </div>

              {/* Navigation groups */}
              <nav className="flex-1 overflow-y-auto px-3 pb-3 space-y-4" aria-label="Primary navigation">
                {(['workspace', 'governance'] as const).map((groupKey) => {
                  const groupItems = navItems.filter((i) => i.group === groupKey);
                  if (!groupItems.length) return null;
                  return (
                    <div key={groupKey}>
                      <div className="px-3.5 pb-1.5 text-[12px] font-medium text-[#55544F]">
                        {groupKey === 'workspace' ? 'Workspace' : 'Transparency'}
                      </div>
                      <div className="space-y-0.5">
                        {groupItems.map((item) => {
                          const active = (authUser || route === '/traces' ? route : '/login') === item.path;
                          return (
                            <a
                              key={item.path}
                              href={item.path}
                              aria-current={active ? 'page' : undefined}
                              onClick={(e) => {
                                e.preventDefault();
                                navigate(item.path);
                              }}
                              className={`h-[38px] rounded-full px-3.5 flex items-center gap-2.5 text-[13.5px] font-medium transition-colors ${
                                active
                                  ? 'bg-[#1E1E1C] text-white'
                                  : 'text-[#1E1E1C] hover:bg-[#F1EFEA]'
                              }`}
                            >
                              <span className={active ? 'opacity-100' : 'opacity-75'}>
                                {item.icon}
                              </span>
                              <span className="truncate">{item.label}</span>
                              {typeof item.badge === 'number' && (
                                <span className="ml-auto grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[11px] font-bold tabular-nums bg-highlight text-foreground">
                                  {item.badge}<span className="sr-only"> open cases</span>
                                </span>
                              )}
                            </a>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </nav>

              {/* Bottom Role & Autonomy Pill */}
              <div className="p-3 pt-0">
                <div className="rounded-2xl bg-[#F4F3F0] px-3 py-2.5 text-center space-y-0.5">
                  <div className="flex items-center justify-center gap-1.5">
                    <span className="size-2 rounded-full bg-[#F2A93B]" aria-hidden="true" />
                    <span className="text-[12px] font-semibold text-[#1E1E1C]">
                      {authUser ? authUser.role.replaceAll('_', ' ') : 'GUEST'}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-[#55544F] truncate">
                    {autonomyMode}
                    {pendingApprovalsCount > 0 ? ` · ${pendingApprovalsCount} pending` : ''}
                  </div>
                </div>
              </div>
            </div>
          </aside>
        </>
      )}

      <div className="flex-1 min-w-0 flex flex-col" inert={mobileNavOpen}>
      {/* Header: Sorted translucent 76px bar (Variant A) or Variant B-E topbar */}
      {isSortedShell ? (
        <header className="sticky top-0 z-30 h-16 sm:h-[76px] px-3 sm:px-[26px] flex items-center gap-2 sm:gap-3 bg-[#E9E8E4]/90 backdrop-blur-md">
          <button
            type="button"
            ref={menuButton}
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open navigation"
            aria-expanded={mobileNavOpen}
            aria-controls="workspace-sidebar"
            className="lg:hidden grid size-10 place-items-center rounded-full bg-white text-[#1E1E1C] shrink-0"
            style={{ boxShadow: '0 1px 2px rgba(30, 30, 28, 0.05)' }}
          >
            <Menu className="size-4" aria-hidden="true" />
          </button>

          <h1 className="min-w-0 text-[18px] sm:text-[28px] leading-tight font-normal tracking-[-0.01em] text-foreground">
            <span className="hidden sm:block truncate">{route === '/traces' ? 'Public traces' : route === '/login' ? 'Welcome' : meta.label}</span>
            <span className="sm:hidden">{route === '/login' ? 'NyayaFlow' : navItems.find(item => item.path === route)?.label ?? 'Sign in'}</span>
          </h1>

          <div className="ml-auto flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open quick command palette"
              title="Quick jump (Ctrl+K)"
              className="grid size-10 place-items-center rounded-full bg-white text-foreground hover:bg-column shadow-xs"
            >
              <Search className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setLargeText((v) => !v)}
              aria-pressed={largeText}
              aria-label="Toggle larger text for easier reading"
              title="Larger text"
              className={`inline-flex size-10 items-center justify-center rounded-full text-[13px] font-semibold transition-colors ${
                largeText ? 'bg-[#1E1E1C] text-white' : 'bg-white text-[#1E1E1C] hover:bg-[#F1EFEA]'
              }`}
              style={{ boxShadow: '0 1px 2px rgba(30, 30, 28, 0.05)' }}
            >
              A<sup className="text-[10px]">+</sup>
            </button>

            {authUser ? (
              <>
                <button
                  type="button"
                  onClick={() => void refreshAll()}
                  disabled={loading}
                  aria-label="Refresh workspace state"
                  className="hidden sm:grid size-10 place-items-center rounded-full bg-white text-[#1E1E1C] hover:bg-[#F1EFEA]"
                  style={{ boxShadow: '0 1px 2px rgba(30, 30, 28, 0.05)' }}
                >
                  <SvgCycleSync className={`size-4 ${loading ? 'animate-spin' : ''}`} />
                </button>
                <div
                  className="hidden md:flex h-10 items-center gap-2.5 rounded-full bg-white pl-1.5 pr-3.5"
                  style={{ boxShadow: '0 1px 2px rgba(30, 30, 28, 0.05)' }}
                >
                  <span className="grid size-7 place-items-center rounded-full bg-[#F2A93B] text-[10.5px] font-bold text-[#1E1E1C]">
                    {userInitials}
                  </span>
                  <span className="flex flex-col leading-tight text-left max-w-[140px]">
                    <span className="text-[12.5px] font-semibold text-[#1E1E1C] truncate">
                      {authUser.full_name}
                    </span>
                    <span className="text-[11px] text-[#55544F] truncate">
                      {authUser.role.replaceAll('_', ' ')}{authUser.taluka_id && ` · ${authUser.taluka_id}`}
                    </span>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="tactile-btn-secondary h-10 px-2.5 sm:px-4 text-[13px] whitespace-nowrap"
                >
                  Sign out
                </button>
              </>
            ) : route !== '/login' && (
              <button
                type="button"
                onClick={() => navigate('/login')}
                className="tactile-btn-primary h-10 px-3 sm:px-5 text-[13.5px] whitespace-nowrap"
              >
                Sign in
              </button>
            )}
          </div>
        </header>
      ) : (
      <header className="nf-topbar sticky top-0 z-40 px-4 sm:px-6 py-2 sm:py-0 sm:h-16 flex items-center">
        <div className="max-w-[1440px] w-full min-w-0 mx-auto flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-4">
          <a
            href={userHomeRoute}
            onClick={(e) => {
              e.preventDefault();
              navigate(userHomeRoute);
            }}
            className="nf-brand min-w-0"
            aria-label="NyayaFlow home"
          >
            <NyayaMark variant={variant} className="w-8 h-8 shrink-0" />
            <span className="truncate text-lg sm:text-2xl tracking-tight">NyayaFlow</span>
          </a>

          <nav
            aria-label="Primary navigation"
            className="order-last basis-full sm:order-none sm:basis-auto flex items-center gap-1 overflow-x-auto min-w-0"
          >
            {navItems.map((item) => (
              <a
                key={item.path}
                href={item.path}
                aria-current={route === item.path ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(item.path);
                }}
                className={`nf-nav-link whitespace-nowrap shrink-0 ${route === item.path ? 'is-active' : ''}`}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open quick command palette"
              className="nf-topbar-btn nf-cmd-btn"
              title="Quick jump (Ctrl+K)"
            >
              <span className="font-mono text-[11px]">⌘K</span>
            </button>
            {authUser ? (
              <>
                <div className="hidden xl:flex items-center gap-2 text-xs opacity-85">
                  <span className="font-semibold max-w-[140px] truncate">{authUser.full_name}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono font-semibold">{authUser.role}</span>
                  {authUser.taluka_id && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{authUser.taluka_id}</span>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setLargeText((v) => !v)}
                  aria-pressed={largeText}
                  aria-label="Toggle larger text for easier reading"
                  title="Larger text (A+)"
                  className="nf-topbar-btn"
                >
                  A<sup className="text-[10px]">+</sup>
                </button>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="nf-topbar-btn whitespace-nowrap"
                >
                  Sign Out
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => navigate('/login')}
                className="nf-btn nf-btn--primary whitespace-nowrap"
                style={{ minHeight: 38, padding: '0.4rem 1rem', fontSize: '0.82rem' }}
              >
                <span>Sign In</span>
              </button>
            )}
          </div>
        </div>
      </header>
      )}

      {/* Clean Single-Row Developer Dual-View Control Strip (ADMIN /dev Only) */}
      {authUser?.role === 'ADMIN' && route === '/dev' && (
        <div className="px-4 sm:px-[26px] pb-2">
          <div className="max-w-[1440px] mx-auto rounded-3xl bg-white px-4 py-3 space-y-2.5" style={{ boxShadow: '0 1px 2px rgba(30, 30, 28, 0.05)' }}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Left: Primary Dual-View Stage Switcher */}
              <div className="flex flex-wrap items-center gap-3">
                <AnimatedTabs
                  ariaLabel="Developer dual-view switcher"
                  value={studioStage}
                  onChange={setStudioStage}
                  items={[
                    { id: 'officer', label: 'Officer Desk', count: firstPage.scope.open },
                    {
                      id: 'citizen',
                      label: 'File Complaint',
                      icon: <SvgMicWave className="w-3.5 h-3.5 shrink-0" />,
                    },
                  ]}
                />

                {selectedGrievance && (
                  <div className="hidden md:flex items-center gap-2 text-xs text-[#55544F]">
                    <span className="font-mono font-semibold text-[#1E1E1C] tabular-nums">
                      {selectedGrievance.id}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {selectedGrievance.taluka}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`font-mono font-semibold ${
                        selectedGrievance.policy_decision === 'ALLOW'
                          ? 'text-[#1C7A4C]'
                          : selectedGrievance.policy_decision === 'ASK'
                          ? 'text-[#1E1E1C]'
                          : 'text-[#C81E1E]'
                      }`}
                    >
                      {selectedGrievance.policy_decision}
                    </span>
                    {selectedGrievance.identity_hiding && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono font-semibold text-[#1E1E1C]">
                          Identity Masked
                        </span>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Right: Quick Demo Cases, Staff Access, Guide, Trace Panel Toggle & Refresh */}
              <div className="flex flex-wrap items-center gap-1.5">
                {demoClockEnabled && <button
                  type="button"
                  onClick={() => setShowScenariosDrawer((v) => !v)}
                  aria-expanded={showScenariosDrawer}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full transition-[background-color,border-color,color,opacity,transform,box-shadow] whitespace-nowrap ${
                    showScenariosDrawer ? 'tactile-btn-primary text-white' : 'tactile-btn-secondary'
                  }`}
                >
                  <span>Demo Cases</span>
                  <SvgChevron open={showScenariosDrawer} className="w-3.5 h-3.5" />
                </button>}

                <button
                  type="button"
                  onClick={() => setShowStaffManager((v) => !v)}
                  aria-expanded={showStaffManager}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full transition-[background-color,border-color,color,opacity,transform,box-shadow] whitespace-nowrap ${
                    showStaffManager ? 'tactile-btn-primary text-white' : 'tactile-btn-secondary'
                  }`}
                >
                  <span>Staff Access</span>
                  <SvgChevron open={showStaffManager} className="w-3.5 h-3.5" />
                </button>

                {selectedGrievance && (
                  <button
                    type="button"
                    onClick={() => setShowContextGuide((v) => !v)}
                    aria-expanded={showContextGuide}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                      showContextGuide
                        ? 'bg-[#1C1917] text-white border-[#1C1917]'
                        : 'bg-white text-[#292524] border-[#DDD6CA] hover:bg-[#F5F2EC]'
                    }`}
                  >
                    <span>Case Summary</span>
                    <SvgChevron open={showContextGuide} className="w-3.5 h-3.5" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setShowAuditRail((v) => !v)}
                  aria-pressed={showAuditRail}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full transition-[background-color,border-color,color,opacity,transform,box-shadow] whitespace-nowrap ${
                    showAuditRail ? 'tactile-btn-secondary text-[#1E1E1C]' : 'tactile-btn-primary text-white'
                  }`}
                >
                  <SvgNodeGraph className="w-3.5 h-3.5 shrink-0" />
                  <span>{showAuditRail ? 'Hide Traces' : 'Show Traces'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => refreshAll()}
                  aria-label="Refresh workspace state"
                  className={`tactile-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap ${isSortedShell ? 'sm:hidden' : ''}`}
                >
                  <SvgCycleSync className="w-3.5 h-3.5 text-[#55544F]" />
                  <span className="hidden sm:inline">Refresh</span>
                </button>
              </div>
            </div>

            {showStaffManager && <Suspense fallback={<p role="status">Loading staff access…</p>}><StaffAccessManager currentRole={authUser.role} /></Suspense>}

            {demoClockEnabled && showScenariosDrawer && (
              <div className="pt-2.5 border-t border-[#D4DFDA] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#55544F]">
                  <span>
                    <strong className="text-[#1E1E1C]">One-Click Demo Scenarios</strong> ·{' '}
                    {completedScenarios.filter((s) => s !== 's4').length}/3 core scenarios verified
                  </span>
                  <div className="flex items-center gap-3 font-mono">
                    <span>
                      Search: {observability?.embedding_engine ?? 'tfidf-fallback'}
                    </span>
                    <button
                      type="button"
                      onClick={() => navigate('/traces', selectedGrievance?.trace_id ?? null)}
                      className="text-[#1E1E1C] font-semibold underline hover:text-[#2C3D3A]"
                    >
                      Open public trace
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  {(
                    [
                      {
                        id: 's1' as const,
                        step: 'Scenario 1',
                        title: 'Multilingual intake and routing',
                        desc: 'Review a Marathi streetlight report and its policy decision.',
                        icon: <SvgMicWave className="w-3.5 h-3.5 text-[#1C7A4C] shrink-0" />,
                      },
                      {
                        id: 's2' as const,
                        step: 'Scenario 2',
                        title: 'Sensitive Case -> Blocked & Masked',
                        desc: 'Prompt injection ignored -> Whistleblower masked -> Officer Gate',
                        icon: <SvgShieldSeal className="w-3.5 h-3.5 text-[#1E1E1C] shrink-0" />,
                      },
                      {
                        id: 's3' as const,
                        step: 'Scenario 3',
                        title: 'Duplicate Cluster + SLA Risk',
                        desc: 'Mudkhed dual complaints linked (all IDs kept) + SLA +36h alert',
                        icon: <SvgNodeGraph className="w-3.5 h-3.5 text-[#1E1E1C] shrink-0" />,
                      },
                      {
                        id: 's4' as const,
                        step: 'Bonus S4',
                        title: 'Live Unseen Policy CSV Hot-Swap',
                        desc: 'Flips C003 to sensitive=true live -> next ticket switches to ASK',
                        icon: <SvgClockDial className="w-3.5 h-3.5 text-[#1E1E1C] shrink-0" />,
                      },
                    ]
                  ).map((sc) => {
                    const isDone = completedScenarios.includes(sc.id);
                    const isRunning = scenarioBusy === sc.id;
                    const unavailable = sc.id === 's3' && (!demoClockEnabled || autonomyMode === 'READ_ONLY')
                      ? 'Demo clock disabled' : sc.id === 's4' && categories.some(c => 'fields' in c)
                        ? 'Requires the base policy' : '';
                    return (
                      <button
                        key={sc.id}
                        type="button"
                        disabled={scenarioBusy !== null || !!unavailable}
                        onClick={() => handleRunScenario(sc.id)}
                        className={`p-2.5 text-left rounded-xl border transition-[background-color,border-color,color,opacity,transform,box-shadow] space-y-1 ${
                          isDone
                            ? 'bg-[#DDF1E5] border-[#BFE3CD] hover:border-[#86EFAC]'
                            : 'bg-white border-[#D4DFDA] hover:border-[#647874]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 font-mono text-[10px]">
                          <span className="inline-flex items-center gap-1 font-semibold text-[#1E1E1C]">
                            {sc.icon}
                            <span>{sc.step}</span>
                          </span>
                          <span className={isDone ? 'text-[#1C7A4C] font-semibold' : 'text-[#55544F]'}>
                            {unavailable || (isRunning ? 'Running...' : isDone ? 'Verified' : 'Run')}
                          </span>
                        </div>
                        <div className="text-xs font-semibold text-[#1E1E1C] leading-snug">
                          {sc.title}
                        </div>
                        <div className="text-[11px] text-[#55544F] leading-snug">{sc.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {showContextGuide && selectedGrievance && (
              <div className="pt-2.5 border-t border-[#D4DFDA] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="tactile-card rounded-xl px-3.5 py-2.5">
                  <div className="text-[11px] font-medium text-[#55544F]">1. Where am I?</div>
                  <div className="font-medium text-[#1E1E1C] mt-0.5 truncate">
                    <span className="font-mono font-semibold">{selectedGrievance.id}</span> ·{' '}
                    {selectedGrievance.taluka} ({selectedGrievance.locality})
                  </div>
                </div>

                <div className="tactile-card rounded-xl px-3.5 py-2.5">
                  <div className="text-[11px] font-medium text-[#55544F]">2. What matters right now?</div>
                  <div className="font-medium mt-0.5 truncate">
                    <span
                      className={`font-mono font-semibold ${
                        selectedGrievance.policy_decision === 'ALLOW'
                          ? 'text-[#1C7A4C]'
                          : selectedGrievance.policy_decision === 'ASK'
                          ? 'text-[#1E1E1C]'
                          : 'text-[#C81E1E]'
                      }`}
                    >
                      {selectedGrievance.policy_decision} ({selectedGrievance.policy_rule_id})
                    </span>
                  </div>
                </div>

                <div className="tactile-card rounded-xl px-3.5 py-2.5">
                  <div className="text-[11px] font-medium text-[#55544F]">3. What can I do?</div>
                  <div className="font-medium text-[#1E1E1C] mt-0.5 truncate">
                    {selectedGrievance.status === 'PENDING_HUMAN_REVIEW'
                      ? 'Approve or Reject in Officer Copilot Gate'
                      : selectedGrievance.ai_auto_closed
                      ? 'Confirm Resolution or Dispute in Citizen Intake'
                      : 'Inspect Tool Calls and State Transitions on Right'}
                  </div>
                </div>

                <div className="tactile-card rounded-xl px-3.5 py-2.5">
                  <div className="text-[11px] font-medium text-[#55544F]">4. What happens next?</div>
                  <div className="font-medium text-[#55544F] mt-0.5 truncate">
                    {selectedGrievance.status === 'PENDING_HUMAN_REVIEW'
                      ? 'Binds SHA-256 signature & dispatches work order'
                      : selectedGrievance.ai_auto_closed
                      ? 'Disputes reopen the case and escalate responsibility'
                      : `Audited under ${selectedGrievance.department_name} (v${selectedGrievance.case_version})`}
                  </div>
                </div>
              </div>
            )}

            {scenarioProof && (
              <div className="px-4 py-3 bg-white border border-[#DCD9D2] rounded-xl text-xs text-[#1E1E1C] space-y-2 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] font-semibold text-[#1C7A4C]">
                      {scenarioProof.endpoint} · 200 OK · {scenarioProof.latency_ms}ms
                    </span>
                    <span aria-hidden="true" className="text-[#647874]">·</span>
                    <span className="font-semibold text-[#1E1E1C]">{scenarioProof.title}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setScenarioProof(null)}
                    className="text-[#55544F] hover:text-[#1E1E1C] font-medium shrink-0"
                  >
                    Dismiss
                  </button>
                </div>
                <ul className="space-y-1 text-[11px] text-[#55544F] list-disc pl-4">
                  {scenarioProof.steps.map((step, idx) => (
                    <li key={idx} className="leading-snug">
                      {step}
                    </li>
                  ))}
                </ul>
                {scenarioProof.grievanceIds.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <span className="text-[11px] text-[#55544F]">Created tickets:</span>
                    {scenarioProof.grievanceIds.map((gid) => (
                      <button
                        key={gid}
                        type="button"
                        onClick={() => {
                          setSelectedId(gid);
                          setStudioStage('officer');
                          setOfficerTab('copilot');
                        }}
                        className={`px-2.5 py-0.5 rounded-full font-mono text-[11px] border transition-colors ${
                          selectedId === gid
                            ? 'bg-[#1E1E1C] text-white border-[#1E1E1C]'
                            : 'bg-[#F4F3F0] text-[#1E1E1C] border-[#DCD9D2] hover:bg-[#E8EFEA]'
                        }`}
                      >
                        Inspect {gid} &rarr;
                      </button>
                    ))}
                    {scenarioProof.traceId && (
                      <button
                        type="button"
                        onClick={() => navigate('/traces', scenarioProof.traceId ?? null)}
                        className="px-2.5 py-0.5 rounded-full font-mono text-[11px] border bg-white text-[#0F766E] border-[#99F6E4] hover:bg-[#F0FDFA] transition-colors"
                      >
                        Open Public Trace ({scenarioProof.traceId}) &rarr;
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <main id="nf-main" className={`flex-1 min-w-0 p-3 ${isSortedShell ? 'sm:px-[26px] sm:pt-2 sm:pb-6' : 'sm:p-6'}`}>
        {(syncError || actionError) && (
          <div
            role="alert"
            className="max-w-[1440px] mx-auto mb-4 px-4 py-3 rounded-xl border border-[#3A3935]/40 bg-[#F1EFEA] text-[#1E1E1C] text-xs flex flex-wrap items-center justify-between gap-3"
          >
            <div className="space-y-0.5 min-w-0">
              {syncError && <p className="font-medium leading-snug">{syncError}</p>}
              {actionError && <p className="font-medium leading-snug text-[#B23A1E]">{actionError}</p>}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {syncError && authUser && (
                <button
                  type="button"
                  disabled={retrying}
                  onClick={() => void refreshAll()}
                  className="tactile-btn-secondary px-3 py-1 rounded-full text-xs font-medium disabled:opacity-60"
                >
                  {retrying ? 'Retrying...' : 'Retry'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSyncError(null);
                  setActionError(null);
                }}
                className="px-2 py-1 text-xs font-medium text-[#1E1E1C] hover:text-[#1E1E1C]"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        <Suspense fallback={<p role="status" className="text-center text-sm p-8">Loading workspace…</p>}>
        {route === '/traces' ? (
          <PublicTraceView
            traceId={activeTraceId}
            onSelectTrace={(tid) => navigate('/traces', tid)}
          />
        ) : !authReady ? (
          <div className="p-12 text-center text-sm text-[#55544F] tactile-panel rounded-2xl max-w-2xl mx-auto">
            Checking session access policy...
          </div>
        ) : route === '/login' || !authUser ? (
          authUser && route === '/login' ? (
            <div className="max-w-xl mx-auto py-8 tactile-panel rounded-2xl p-6 text-center space-y-4">
              <div className="text-lg font-serif-editorial font-medium text-[#1E1E1C]">
                Signed in as {authUser.full_name} ({authUser.role})
              </div>
              <button
                type="button"
                onClick={() => navigate(userHomeRoute)}
                className="tactile-btn-primary px-5 py-2.5 rounded-full text-xs font-medium"
              >
                Continue to Workspace &rarr;
              </button>
            </div>
          ) : (
            <div className="max-w-6xl mx-auto py-2 sm:py-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
              <section className="max-lg:order-last lg:col-span-5 nf-card relative overflow-hidden p-6 sm:p-7 flex flex-col justify-between gap-6">
                <SketchBackdrop variant={variant} className="nf-backdrop--login" />
                <div className="relative z-10 space-y-4">
                  <div className="text-xs font-medium text-[#777169]">
                    Nanded District Civic Portal
                  </div>
                  <h1 className="nf-home-title" style={{ fontSize: 'clamp(1.85rem, 3.2vw, 2.55rem)', margin: 0 }}>
                    {VARIANT_MAP[variant].hero.mr}
                  </h1>
                  <p className="text-sm nf-muted leading-relaxed">
                    {L('mr', UI.askSub)}
                  </p>
                  <HeroScene variant={variant} />
                </div>
                <div className="relative z-10 pt-4 border-t border-black/10 grid grid-cols-3 gap-3 text-[11px]">
                  <div>
                    <div className="font-semibold">3 Languages</div>
                    <div className="nf-muted mt-0.5">Marathi · Hindi · EN</div>
                  </div>
                  <div>
                    <div className="font-semibold">Voice First</div>
                    <div className="nf-muted mt-0.5">No forms required</div>
                  </div>
                  <div>
                    <div className="font-semibold">Verified Audit</div>
                    <div className="nf-muted mt-0.5">Signed status log</div>
                  </div>
                </div>
              </section>
              <div className="min-w-0 lg:col-span-7">
                <AuthPortal
                  authConfig={authConfig}
                  requestedRouteLabel={route !== '/login' ? meta.label : null}
                  requiredRoleHint={route !== '/login' ? meta.hint : null}
                  onAuthenticated={handleAuthenticated}
                  onOpenPublicTraces={() => navigate('/traces')}
                />
              </div>
            </div>
          )
        ) : !authorizedForCurrentRoute ? (
          <div className="max-w-xl mx-auto my-8 tactile-panel rounded-2xl p-6 sm:p-8 space-y-4">
            <div className="inline-flex items-center gap-2 text-xs font-mono tracking-normal text-[#C81E1E]">
              <SvgShieldSeal className="w-4 h-4" />
              <span>Access Restricted</span>
            </div>
            <h1 className="text-2xl font-serif-editorial font-medium text-[#1E1E1C]">
              {meta.label} is restricted
            </h1>
            <p className="text-sm text-[#55544F] leading-relaxed">
              Your account ({authUser.email}) holds role{' '}
              <span className="font-mono font-semibold text-[#1E1E1C]">{authUser.role}</span>. This
              screen requires <span className="font-medium text-[#1E1E1C]">{meta.hint}</span>.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => navigate(userHomeRoute)}
                className="tactile-btn-primary px-4 py-2 rounded-full text-xs font-medium"
              >
                Go to Permitted Workspace
              </button>
              <button
                type="button"
                onClick={handleSignOut}
                className="tactile-btn-secondary px-4 py-2 rounded-full text-xs font-medium"
              >
                Switch Account
              </button>
            </div>
          </div>
        ) : loading && !categories.length ? (
          <div role="status" aria-busy="true" className="p-6 tactile-panel rounded-2xl max-w-4xl mx-auto space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div className="samvad-skeleton h-7 w-56" />
              <div className="samvad-skeleton h-7 w-24 rounded-full" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="samvad-skeleton h-24 w-full" />
              <div className="samvad-skeleton h-24 w-full" />
              <div className="samvad-skeleton h-24 w-full" />
            </div>
            <div className="samvad-skeleton h-16 w-full" />
            <p className="sr-only">Loading Nanded District grievance records...</p>
          </div>
        ) : route === '/dev' ? (
          /* 2-Zone Developer Dual-View Studio (ADMIN Only) */
          <div
            className={`max-w-[1440px] mx-auto ${
              showAuditRail
                ? 'grid grid-cols-1 xl:grid-cols-12 gap-5 xl:h-[max(560px,calc(100dvh-190px))]'
                : 'max-w-5xl'
            }`}
          >
            <div
              className={
                showAuditRail
                  ? 'xl:col-span-7 min-w-0 min-h-[580px] xl:min-h-0 xl:overflow-y-auto xl:pr-1'
                  : 'min-h-[620px]'
              }
            >
              {studioStage === 'officer' ? (
                <OfficerConsole
                  firstPage={firstPage}
                  selectedGrievance={selectedGrievance}
                  onSelectGrievance={(id) => setSelectedId(id)}
                  incidents={incidents}
                  approvals={approvals}
                  pendingApprovalsCount={pendingApprovalsCount}
                  taluka={authUser.taluka_id}
                  alerts={alerts}
                  categories={categories}
                  departments={departments}
                  bottlenecks={bottlenecks}
                  hotspots={hotspots}
                  autonomyMode={autonomyMode}
                  auditLogs={visibleLogs}
                  outbox={outbox}
                  demoClockHours={demoClockHours}
                  demoClockEnabled={demoClockEnabled}
                  effectiveNow={effectiveNow}
                  activeTab={officerTab}
                  onTabChange={setOfficerTab}
                  onRefreshAll={refreshAll}
                  onGrievanceUpdated={applyGrievanceUpdate}
                  onOptimisticGrievance={applyOptimisticGrievance}
                  onCategoryUpdated={applyCategoryUpdate}
                  onOptimisticCategory={applyOptimisticCategory}
                  onApprovalUpdated={applyApprovalUpdate}
                  role={authUser?.role}
                  userId={authUser?.user_id}
                  onOpenCitizenView={() => setStudioStage('citizen')}
                />
              ) : (
                <CitizenExperience
                  grievances={grievances}
                  selectedId={selectedGrievance?.id ?? null}
                  onSelectGrievance={(id) => setSelectedId(id)}
                  onRefreshAll={refreshAll}
                  onGrievanceUpdated={applyGrievanceUpdate}
                  onRemoveGrievance={removeGrievance}
                  authUser={authUser}
                  variant={variant}
                />
              )}
            </div>

            {showAuditRail && (
              <div className="xl:col-span-5 min-w-0 min-h-[560px] xl:min-h-0">
                <TraceAndOutboxPanel
                  selectedGrievance={selectedGrievance}
                  outbox={outbox}
                  outboxTotal={outboxTotal}
                  auditLogs={visibleLogs}
                  auditLogsTotal={auditLogsTotal}
                  observability={observability}
                  onOpenPublicTrace={(tid) => navigate('/traces', tid)}
                  onRefreshAll={refreshAll}
                />
              </div>
            )}
          </div>
        ) : route === '/citizen' ? (
          <div className="max-w-5xl mx-auto">
            <CitizenExperience
              grievances={grievances}
              selectedId={selectedGrievance?.id ?? null}
              onSelectGrievance={(id) => setSelectedId(id)}
              onRefreshAll={refreshAll}
              onGrievanceUpdated={applyGrievanceUpdate}
              onRemoveGrievance={removeGrievance}
              authUser={authUser}
              fullWidth
              variant={variant}
            />
          </div>
        ) : route === '/forum' ? (
          <CommunityForum authUser={authUser} />
        ) : route === '/officer' ? (
          <div className="max-w-6xl mx-auto">
            <OfficerConsole
              firstPage={firstPage}
              selectedGrievance={selectedGrievance}
              onSelectGrievance={(id) => setSelectedId(id)}
              incidents={incidents}
              approvals={approvals}
              pendingApprovalsCount={pendingApprovalsCount}
              taluka={authUser.taluka_id}
              alerts={alerts}
              categories={categories}
              departments={departments}
              bottlenecks={bottlenecks}
              hotspots={hotspots}
              autonomyMode={autonomyMode}
              auditLogs={visibleLogs}
              outbox={outbox}
              demoClockHours={demoClockHours}
              demoClockEnabled={demoClockEnabled}
              effectiveNow={effectiveNow}
              activeTab={officerTab}
              onTabChange={setOfficerTab}
              onRefreshAll={refreshAll}
              onGrievanceUpdated={applyGrievanceUpdate}
              onOptimisticGrievance={applyOptimisticGrievance}
              onCategoryUpdated={applyCategoryUpdate}
              onOptimisticCategory={applyOptimisticCategory}
              onApprovalUpdated={applyApprovalUpdate}
              role={authUser?.role}
              userId={authUser?.user_id}
              fullWidth
            />
          </div>
        ) : (
          <SafetyProofView categories={categories} />
        )}
        </Suspense>
      </main>

      <footer className="nf-footer px-4 sm:px-8 py-3 text-xs flex flex-wrap items-center justify-between gap-2">
        <span>
          NyayaFlow · Nanded District Civic Grievance Redressal
        </span>
        <a
          href="/traces"
          onClick={(e) => {
            e.preventDefault();
            navigate('/traces');
          }}
          className="underline underline-offset-4 opacity-80 hover:opacity-100"
        >
          Public Audit Traces
        </a>
      </footer>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        currentVariant={variant}
        onSelectVariant={handleVariantChange}
        grievances={authUser ? grievances : undefined}
        onSelectGrievance={(id) => {
          setSelectedId(id);
          if (authUser && isStaffRole(authUser.role)) {
            if (route !== '/dev' && route !== '/officer') {
              navigate('/officer');
            } else if (route === '/dev') {
              setStudioStage('officer');
            }
            setOfficerTab('copilot');
          } else if (authUser && route !== '/citizen') {
            navigate('/citizen');
          }
        }}
        actions={[
          ...navItems.map<CommandAction>((item) => ({
            id: `nav-${item.path}`,
            group: 'Navigate',
            label: item.label,
            hint: item.path,
            icon:
              item.path === '/officer' ? (
                <CommandIcons.Users className="w-4 h-4 text-[#1E1E1C]" aria-hidden="true" />
              ) : item.path === '/safety' ? (
                <CommandIcons.ShieldCheck className="w-4 h-4 text-[#1E1E1C]" aria-hidden="true" />
              ) : item.path === '/traces' ? (
                <CommandIcons.ExternalLink className="w-4 h-4 text-[#1E1E1C]" aria-hidden="true" />
              ) : (
                <CommandIcons.FileText className="w-4 h-4 text-[#1E1E1C]" aria-hidden="true" />
              ),
            run: () => navigate(item.path),
          })),
          ...(authUser
            ? [
                {
                  id: 'act-refresh',
                  group: 'Workspace' as const,
                  label: 'Refresh live cases & metrics',
                  hint: 'Sync',
                  icon: <CommandIcons.RefreshCw className="w-4 h-4 text-[#1E1E1C]" aria-hidden="true" />,
                  run: () => void refreshAll(),
                },
                {
                  id: 'act-largetext',
                  group: 'Appearance' as const,
                  label: largeText ? 'Normal text size (A)' : 'Larger text size (A+)',
                  hint: 'Access',
                  icon: <CommandIcons.FileText className="w-4 h-4 text-[#1E1E1C]" aria-hidden="true" />,
                  run: () => setLargeText((v) => !v),
                },
              ]
            : []),
        ]}
      />
      {!mobileNavOpen && <VariantSwitcher variant={variant} onChange={handleVariantChange} />}
    </div>
  );
}
