import { Route, Routes } from 'react-router-dom';
import { RequireAuth, RequireGuest } from './auth/guards';
import { AppLayout } from './components/AppLayout';
import { AcceptInvitationPage } from './pages/AcceptInvitationPage';
import { BillingPage } from './pages/BillingPage';
import { ActivityPage } from './pages/ActivityPage';
import { WorkspaceLive } from './live/WorkspaceLive';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { LoginPage } from './pages/LoginPage';
import { SettingsPage } from './pages/SettingsPage';
import { ProjectBoardPage } from './pages/ProjectBoardPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { SignupPage } from './pages/SignupPage';
import { VerifyEmailPage } from './pages/VerifyEmailPage';
import { WorkspacePage } from './pages/WorkspacePage';
import { WorkspacesPage } from './pages/WorkspacesPage';

/** All screens. The router and the login state are provided around it (main.tsx, and in tests). */
export function App() {
  return (
    <Routes>
      {/* Only for people who are NOT logged in */}
      <Route element={<RequireGuest />}>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
      </Route>

      {/* Reachable by anyone: they arrive from an email link, logged in or not */}
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />

      {/* Only for logged-in people */}
      <Route element={<RequireAuth />}>
        <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
        <Route element={<AppLayout />}>
          <Route path="/" element={<WorkspacesPage />} />
          {/* Inside a workspace: one live connection, and out you go if you are removed */}
          <Route path="/w/:slug" element={<WorkspaceLive />}>
            <Route index element={<WorkspacePage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="activity" element={<ActivityPage />} />
            <Route path="billing" element={<BillingPage />} />
            <Route path="projects/:projectId/*" element={<ProjectBoardPage />} />
          </Route>
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
