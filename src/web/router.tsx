import { lazy, Suspense, useLayoutEffect, useRef } from "react";
import { get, type Me } from "./api";
import { createRootRoute, createRoute, createRouter, Outlet, redirect, useRouter, useRouterState, type ErrorComponentProps } from "@tanstack/react-router";
import { Spinner, Toasts } from "./ui";
import { authSearch, settingsSearch, workspaceSearch } from "./route-search";

const Home = lazy(() => import("./pages/Home"));
const Login = lazy(() => import("./pages/Auth").then(m => ({ default: m.Login })));
const Signup = lazy(() => import("./pages/Auth").then(m => ({ default: m.Signup })));
const Setup = lazy(() => import("./pages/Auth").then(m => ({ default: m.Setup })));
const Forgot = lazy(() => import("./pages/Auth").then(m => ({ default: m.Forgot })));
const Reset = lazy(() => import("./pages/Auth").then(m => ({ default: m.Reset })));
const Verify = lazy(() => import("./pages/Auth").then(m => ({ default: m.Verify })));
const Invite = lazy(() => import("./pages/Auth").then(m => ({ default: m.Invite })));
const Settings = lazy(() => import("./pages/Settings"));
const Notifications = lazy(() => import("./pages/Notifications"));
const PublicForm = lazy(() => import("./pages/PublicForm"));
const SharedView = lazy(() => import("./pages/SharedView"));
const BasePage = lazy(() => import("./base/BasePage"));

function Pending() {
  return <div className="center-page"><Spinner size={24} /></div>;
}

function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  return <div className="center-page"><div className="card" role="alert" style={{ padding: 24 }}>
    <h2>Something went wrong</h2><p>{error instanceof Error ? error.message : String(error)}</p>
    <button className="btn" onClick={() => { void router.invalidate(); reset(); }}>Try again</button>
  </div></div>;
}

// Don't key/remount Outlet: workspace clients, editors and scroll positions
// must survive child-route changes. High-frequency table/view changes share
// one screen key and deliberately don't animate.
function screenKey(pathname: string) {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] === "base") {
    const section = parts[2] === "dash" ? "dash" : parts[2] === "automations" ? "automations" : "data";
    return `base/${parts[1]}/${section}`;
  }
  return pathname;
}

function ScreenOutlet() {
  const screen = useRouterState({ select: state => screenKey(state.matches[state.matches.length - 1]?.pathname ?? "/") });
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef(screen);
  useLayoutEffect(() => {
    if (previous.current === screen) return;
    previous.current = screen;
    const element = ref.current;
    if (!element?.animate) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // A near-opaque entrance, not a fade to blank. No exit wait, screenshots,
    // duplicated screens, transforms, or per-frame React updates.
    const animation = element.animate([{ opacity: reduce ? 0.98 : 0.94 }, { opacity: 1 }], {
      duration: 160, easing: "cubic-bezier(0.23, 1, 0.32, 1)",
    });
    return () => animation.cancel();
  }, [screen]);
  return <div ref={ref} className="screen-shell"><Suspense fallback={<Pending />}><Outlet /></Suspense></div>;
}

const rootRoute = createRootRoute({
  component: () => <><ScreenOutlet /><Toasts /></>,
  notFoundComponent: () => <Home />,
});
const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", validateSearch: settingsSearch, component: HomeRoute });
function HomeRoute() { return <Home workspaceId={homeRoute.useSearch().ws} />; }
const notificationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "notifications",
  component: NotificationsRoute,
  beforeLoad: async () => {
    const me = await get<Me>("/api/auth/me");
    if (!me.user) throw redirect({ to: "/login", search: { next: "/notifications" } });
    return { userId: me.user.id };
  },
});
function NotificationsRoute() {
  const { userId } = notificationsRoute.useRouteContext();
  return <Notifications userId={userId} />;
}
const workspaceSettingsRoute = createRoute({
  getParentRoute: () => rootRoute, path: "workspace/$workspaceId/settings/$tab",
  component: function WorkspaceSettingsRoute() {
    const { workspaceId, tab } = workspaceSettingsRoute.useParams();
    return <Home workspaceId={workspaceId} settingsTab={tab} />;
  },
});
const setupRoute = createRoute({ getParentRoute: () => rootRoute, path: "setup", component: Setup });
export const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: "login", validateSearch: authSearch, component: Login });
const signupRoute = createRoute({ getParentRoute: () => rootRoute, path: "signup", validateSearch: authSearch, component: Signup });
const forgotRoute = createRoute({ getParentRoute: () => rootRoute, path: "forgot", validateSearch: authSearch, component: Forgot });
const resetRoute = createRoute({ getParentRoute: () => rootRoute, path: "reset", validateSearch: authSearch, component: Reset });
const verifyRoute = createRoute({ getParentRoute: () => rootRoute, path: "verify", validateSearch: authSearch, component: Verify });
const inviteRoute = createRoute({ getParentRoute: () => rootRoute, path: "invite/$inviteId", component: () => <Invite inviteId={inviteRoute.useParams().inviteId} /> });
export const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: "settings", validateSearch: settingsSearch, component: Outlet });
const settingsIndex = createRoute({ getParentRoute: () => settingsRoute, path: "/", component: () => <Settings tab="account" /> });
const settingsTab = createRoute({ getParentRoute: () => settingsRoute, path: "$tab", component: () => <Settings tab={settingsTab.useParams().tab} /> });
const formRoute = createRoute({ getParentRoute: () => rootRoute, path: "form/$shareId", component: () => <PublicForm shareId={formRoute.useParams().shareId} /> });
const shareRoute = createRoute({ getParentRoute: () => rootRoute, path: "share/$shareId", component: () => <SharedView shareId={shareRoute.useParams().shareId} /> });

// This parent owns the workspace. Child transitions update selections without
// remounting BasePage; changing baseId deliberately disposes the old client.
export const workspaceRoute = createRoute({
  getParentRoute: () => rootRoute, path: "base/$baseId", validateSearch: workspaceSearch,
  component: WorkspaceLayout,
});
function WorkspaceLayout() {
  const { baseId } = workspaceRoute.useParams();
  const matches = useRouterState({ select: state => state.matches });
  const table = matches.find(m => m.routeId === tableRoute.id || m.routeId === viewRoute.id)?.params;
  const dashboard = matches.find(m => m.routeId === dashboardRoute.id)?.params;
  const automation = matches.find(m => m.routeId === automationRoute.id)?.params;
  const automations = matches.some(m => m.routeId === automationsRoute.id || m.routeId === automationRoute.id);
  return <BasePage key={baseId} baseId={baseId} tableId={table && "tableId" in table ? table.tableId : undefined}
    viewId={table && "viewId" in table ? table.viewId : undefined}
    dashboardId={dashboard && "dashId" in dashboard ? dashboard.dashId : undefined}
    automations={automations} automationId={automation && "autoId" in automation ? automation.autoId : undefined} />;
}
const workspaceIndex = createRoute({ getParentRoute: () => workspaceRoute, path: "/" });
const tableRoute = createRoute({ getParentRoute: () => workspaceRoute, path: "$tableId" });
const viewRoute = createRoute({ getParentRoute: () => workspaceRoute, path: "$tableId/$viewId" });
const dashboardRoute = createRoute({ getParentRoute: () => workspaceRoute, path: "dash/$dashId" });
const automationsRoute = createRoute({ getParentRoute: () => workspaceRoute, path: "automations" });
const automationRoute = createRoute({ getParentRoute: () => workspaceRoute, path: "automations/$autoId" });

export const routeTree = rootRoute.addChildren([
  homeRoute, notificationsRoute, workspaceSettingsRoute, setupRoute, loginRoute, signupRoute, forgotRoute, resetRoute, verifyRoute, inviteRoute,
  settingsRoute.addChildren([settingsIndex, settingsTab]), formRoute, shareRoute,
  workspaceRoute.addChildren([workspaceIndex, tableRoute, viewRoute, dashboardRoute, automationsRoute, automationRoute]),
]);
export const router = createRouter({ routeTree, notFoundMode: "root", defaultPendingComponent: Pending, defaultErrorComponent: RouteError });
declare module "@tanstack/react-router" {
  interface Register { router: typeof router }
}
