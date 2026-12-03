import '@/components/SkeletonLoader3D';
import React from "react";
import { Routes, Route, Navigate, useNavigate, useParams } from 'react-router-dom';
import PortalShell from '@/layouts/PortalShell';
import { StudentPortalPage } from "./pages/student/student-portal-page";
import { LoginPage } from "./pages/auth/login-page";
import { RegisterPage } from "./pages/auth/register-page";
import { ForgotPasswordPage } from "./pages/auth/forgot-password-page";
import GlobalAiChatbot from '@/components/GlobalAiChatbot';
import { LandingLayout } from '@/layouts/LandingLayout';
import { HomePage } from "./pages/landing/HomePage";
import { LaboratoriesPage } from "./pages/landing/LaboratoriesPage";
import { FeaturesPage } from "./pages/landing/FeaturesPage";
import { AboutPage } from "./pages/landing/AboutPage";

const VALID_AUTH_ROLES = ["admin", "instructor"];

const ROLE_VARIANTS: Record<string, string[]> = {
  admin: ['admin', 'administrator', 'admin_technician', 'technician', 'super_admin', 'lab_admin'],
  instructor: ['instructor', 'teacher'],
  student: ['student', 'learner'],
};

const getRoleSessionKey = (role: string) =>
  `labtrack_portal_session_${String(role || '').toLowerCase().trim()}`;

const clearPrivilegedSession = (portalRole?: "admin" | "instructor") => {
  try {
    sessionStorage.removeItem("labtrack_token");
    sessionStorage.removeItem("labtrack_user");
    sessionStorage.removeItem("labtrack_pin_verified");
    localStorage.removeItem("labtrack_token");
    localStorage.removeItem("labtrack_user");

    if (portalRole) {
      localStorage.removeItem(getRoleSessionKey(portalRole));
    } else {
      localStorage.removeItem(getRoleSessionKey("admin"));
      localStorage.removeItem(getRoleSessionKey("instructor"));
    }
  } catch {}
};

const parseJwtPayload = (token: string): Record<string, any> | null => {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const json = atob(padded);
    return JSON.parse(json);
  } catch {
    return null;
  }
};

const extractJwtRoles = (payload: Record<string, any>): string[] => {
  const raw =
    payload.role ??
    payload.roles ??
    payload["http://schemas.microsoft.com/ws/2008/06/identity/claims/role"];
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((r) => String(r).toLowerCase().trim());
  return [String(raw).toLowerCase().trim()];
};

const isSessionValidForRole = (
  allowedRole: string,
  token: string | null,
  userStr: string | null,
  pinVerified: string | null
): boolean => {
  try {
    if (!token || !userStr || pinVerified !== "true") return false;

    const payload = parseJwtPayload(token);
    if (!payload) return false;

    const expectedRole = String(allowedRole || '').toLowerCase().trim();
    const allowedList = ROLE_VARIANTS[expectedRole] || [expectedRole];

    const user = JSON.parse(userStr);
    const userRole = String(user?.role || '').toLowerCase().trim();
    if (!userRole || !allowedList.includes(userRole)) {
      return false;
    }

    const jwtRoles = extractJwtRoles(payload);
    if (jwtRoles.length > 0 && !jwtRoles.some((r) => allowedList.includes(r))) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
};

const hasValidPortalSession = (allowedRole: string): boolean => {
  try {
    const roleKey = getRoleSessionKey(allowedRole);

    const tabToken = sessionStorage.getItem("labtrack_token");
    const tabUserStr = sessionStorage.getItem("labtrack_user");
    const tabPinVerified = sessionStorage.getItem("labtrack_pin_verified");

    if (isSessionValidForRole(allowedRole, tabToken, tabUserStr, tabPinVerified)) {
      try {
        localStorage.setItem(
          roleKey,
          JSON.stringify({ token: tabToken, userStr: tabUserStr, pinVerified: "true" })
        );
      } catch {}
      return true;
    }

    const savedRaw = localStorage.getItem(roleKey);
    if (savedRaw) {
      const saved = JSON.parse(savedRaw);
      if (isSessionValidForRole(allowedRole, saved?.token, saved?.userStr, saved?.pinVerified)) {
        sessionStorage.setItem("labtrack_token", saved.token);
        sessionStorage.setItem("labtrack_user", saved.userStr);
        sessionStorage.setItem("labtrack_pin_verified", "true");
        return true;
      }
    }

    return false;
  } catch {
    return false;
  }
};

const AuthRoleGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { role } = useParams<{ role: string }>();
  if (!role || !VALID_AUTH_ROLES.includes(role.toLowerCase())) {
    return <Navigate to="/404" replace />;
  }
  return <>{children}</>;
};

const LoginRouteGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { role } = useParams<{ role: string }>();
  const normalizedRole = (role || "").toLowerCase();
  if (!normalizedRole || !VALID_AUTH_ROLES.includes(normalizedRole)) {
    return <Navigate to="/404" replace />;
  }
  if (hasValidPortalSession(normalizedRole)) {
    return <Navigate to={`/${normalizedRole}`} replace />;
  }
  return <>{children}</>;
};

const NotFoundPage: React.FC = () => (
  <div className="min-h-screen flex flex-col items-center justify-center bg-slate-950 text-white p-6 text-center">
    <div className="text-8xl font-black text-slate-800 leading-none mb-4">404</div>
    <h1 className="text-2xl font-black text-white mb-4">Page Not Found</h1>
    <p className="text-sm text-slate-400 mb-6 max-w-md">
      The page you are trying to reach does not exist or has been moved.
    </p>
    <div className="space-y-2 max-w-md">
      <p className="text-sm text-slate-400">
        Please verify the URL or scan the QR code posted on your workstation monitor.
      </p>
      <p className="text-xs text-slate-500">
        If the issue continues, contact your laboratory administrator for assistance.
      </p>
    </div>
  </div>
);

const ProtectedRoute = ({ allowedRole, children }: { allowedRole: string; children: React.ReactNode }) => {
  if (!hasValidPortalSession(allowedRole)) {
    return <Navigate to={`/login/${allowedRole}`} replace />;
  }
  return <>{children}</>;
};

export default function App() {
  const navigate = useNavigate();

  const handleLogout = (portalRole: "admin" | "instructor") => {
    clearPrivilegedSession(portalRole);
    window.dispatchEvent(new Event("labtrack-auth-updated"));
    navigate(`/login/${portalRole}`, { replace: true });
  };

  return (
    <>
      <GlobalAiChatbot />
      <Routes>
        {/* LANDING PAGES */}
        <Route element={<LandingLayout />}>
          <Route path="/" element={<HomePage />} />
          <Route path="/laboratories" element={<LaboratoriesPage />} />
          <Route path="/features" element={<FeaturesPage />} />
          <Route path="/about" element={<AboutPage />} />
        </Route>

        {/* AUTH ROUTES */}
        <Route path="/login/:role" element={<LoginRouteGuard><LoginPage /></LoginRouteGuard>} />
        <Route path="/register/:role" element={<AuthRoleGuard><RegisterPage /></AuthRoleGuard>} />
        <Route path="/forgot-password/:role" element={<AuthRoleGuard><ForgotPasswordPage /></AuthRoleGuard>} />

        {/* SECURED PORTAL ROUTES — PERSISTENT UNTIL MANUAL LOGOUT */}
        <Route
          path="/admin/*"
          element={
            <ProtectedRoute allowedRole="admin">
              <PortalShell userRole="ADMIN_TECHNICIAN" onLogout={() => handleLogout("admin")} />
            </ProtectedRoute>
          }
        />
        <Route
          path="/instructor/*"
          element={
            <ProtectedRoute allowedRole="instructor">
              <PortalShell userRole="INSTRUCTOR" onLogout={() => handleLogout("instructor")} />
            </ProtectedRoute>
          }
        />

        {/* STUDENT ROUTES (UNTOUCHED) */}
        <Route path="/student" element={<StudentPortalPage />} />
        <Route path="/student/:workstationId" element={<StudentPortalPage />} />

        {/* NOT FOUND & FALLBACK */}
        <Route path="/404" element={<NotFoundPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}