import { DashboardLayout } from '@/components/dashboard/DashboardLayout';

/**
 * The dashboard without signing in, for browser tests that begin there. `/dev`'s layout sends
 * everyone to the sign-in page in a normal production build. The projects come from `/api/projects`,
 * which asks for an account as always.
 */
export default function DevDashboardPage() {
  return <DashboardLayout />;
}
