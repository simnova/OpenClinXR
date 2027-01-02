import { ApolloClient, ApolloLink, HttpLink, InMemoryCache } from "@apollo/client";
import { ApolloProvider } from "@apollo/client/react";
import { adminPublicationGates, adminWorkbenchRoutes, FacultyReviewRoute, ReviewReplayWorkbenchProvider, ReviewReplayWorkbenchUI, ScenarioBankWorkbenchProvider, ScenarioBankWorkbenchUI, ScenarioDetailWorkbenchProvider, ScenarioDetailWorkbenchUI, SeedBlueprintWorkbenchProvider, SeedBlueprintWorkbenchUI, WorkbenchOverview } from "@openclinxr/ui-route-admin";
import { openClinXrAdminTheme } from "@openclinxr/ui-shared";
import "@xyflow/react/dist/style.css";
import { CaseAuthoringWorkbench } from "@openclinxr/ui-route-admin/case-authoring-workbench";
import type { FacultyCompileLockClient } from "@openclinxr/ui-route-admin/faculty-compile-lock-types";
import { NewCaseFlow } from "@openclinxr/ui-route-admin/new-case-flow";
import { type AdminControlPlaneClient, buildAdminGraphqlEndpoint, createAdminControlPlaneClient } from "@openclinxr/ui-route-shared";
import { compileEncounterWorld } from "@openclinxr/ui-route-shared/compile-encounter-world";
import { ConfigProvider, Layout, Typography } from "antd";
import { lazy, Suspense, useMemo } from "react";
import { ExamCodesPanel } from "@openclinxr/ui-route-admin/exam-codes-panel";
import { createEntraSignIn, MicrosoftSignInControl, MicrosoftSignInGate } from "@openclinxr/ui-route-admin/entra-sign-in";
import { BrowserRouter, Link, MemoryRouter, Route, Routes, useLocation } from "react-router";
const { Content, Sider } = Layout;

const RecipeGraphRoute = lazy(() => import("@openclinxr/ui-recipe-view").then((m) => ({ default: m.RecipeGraphRoute })));

const RecipeScenarioPickerRoute = lazy(() => import("@openclinxr/ui-recipe-view").then((m) => ({ default: m.RecipeScenarioPickerRoute })));
const RecipeChecklistRoute = lazy(() => import("@openclinxr/ui-recipe-view").then((m) => ({ default: m.RecipeChecklistRoute })));

type AdminAppProps = {
  router?: "browser" | "memory";
  initialPath?: string;
  controlPlaneClient?: AdminControlPlaneClient & FacultyCompileLockClient;
  entraSignIn?: ReturnType<typeof createEntraSignIn>;
};

export function AdminApp({ router = "memory", initialPath = "/", controlPlaneClient, entraSignIn: entraSignInProp }: AdminAppProps): React.ReactElement {
  const entraSignIn = useMemo(() => {
    if (entraSignInProp) return entraSignInProp;
    const tenantId = import.meta.env["VITE_OPENCLINXR_ENTRA_TENANT_ID"]?.trim();
    const spaClientId = import.meta.env["VITE_OPENCLINXR_ENTRA_SPA_CLIENT_ID"]?.trim();
    const apiClientId = import.meta.env["VITE_OPENCLINXR_ENTRA_API_CLIENT_ID"]?.trim();
    return tenantId && spaClientId && apiClientId ? createEntraSignIn({ tenantId, spaClientId, apiClientId }) : undefined;
  }, [entraSignInProp]);
  const apolloClient = useMemo(() => {
    const httpLink = new HttpLink({ uri: buildAdminGraphqlEndpoint("") });
    if (!entraSignIn) return new ApolloClient({ cache: new InMemoryCache(), link: httpLink });
    const authLink = new ApolloLink((operation, forward) => {
      const token = entraSignIn.getAccessToken();
      if (token) operation.setContext(({ headers = {} }) => ({ headers: { ...headers, authorization: `Bearer ${token}` } }));
      return forward(operation);
    });
    return new ApolloClient({ cache: new InMemoryCache(), link: authLink.concat(httpLink) });
  }, [entraSignIn]);
  const client = useMemo(
    () => controlPlaneClient ?? createAdminControlPlaneClient({ apolloClient, ...(entraSignIn ? { getAccessToken: entraSignIn.getAccessToken } : {}) }),
    [controlPlaneClient, apolloClient, entraSignIn],
  );
  const factoryRunTableBaseUrl = import.meta.env["VITE_OPENCLINXR_API_BASE_URL"] ?? "";
  // U10 room address for "Try this case in the room": dev defaults to the ui-xr dev port (5173), production without the setting passes "".
  const xrBaseUrl = (import.meta.env["VITE_OPENCLINXR_XR_BASE_URL"] ?? "").trim() || (import.meta.env.DEV ? "http://localhost:5173" : "");

  return (
    <ConfigProvider theme={openClinXrAdminTheme}>
      <ApolloProvider client={apolloClient}>
        <AdminRouter router={router} initialPath={initialPath}>
          <Layout className="admin-shell">
            <Sider className="admin-sider" width={232}>
              <Typography.Title level={1}>OpenClinXR Admin</Typography.Title>
              {entraSignIn ? <MicrosoftSignInControl signIn={entraSignIn} /> : null}
              <nav aria-label="Admin workbench">
                <ul className="admin-nav">
                  {adminWorkbenchRoutes.map((route) => (
                    <li key={route.path}>
                      <Link to={route.path}>{route.label}</Link>
                    </li>
                  ))}
                </ul>
              </nav>
            </Sider>
            <Content className="admin-content">
              <MicrosoftSignInGate signIn={entraSignIn}><Routes>
                <Route path="/" element={<WorkbenchOverview routes={adminWorkbenchRoutes} gates={adminPublicationGates} />} />
                <Route path="/authoring/new" element={<NewCaseFlow apiClient={client} xrBaseUrl={xrBaseUrl} />} />
                <Route path="/authoring" element={<AdvancedAuthoringRoute apiClient={client} />} />
                <Route path="/scenarios" element={
                  <ScenarioBankWorkbenchProvider controlPlaneClient={client}>
                    <ScenarioBankWorkbenchUI />
                  </ScenarioBankWorkbenchProvider>
                } />
                <Route path="/scenarios/:scenarioId" element={
                  <ScenarioDetailWorkbenchProvider controlPlaneClient={client}>
                    <ScenarioDetailWorkbenchUI xrBaseUrl={xrBaseUrl} />
                  </ScenarioDetailWorkbenchProvider>
                } />
                <Route path="/reviews" element={
                  <ReviewReplayWorkbenchProvider controlPlaneClient={client}>
                    <ReviewReplayWorkbenchUI />
                  </ReviewReplayWorkbenchProvider>
                } />
                <Route path="/exam-codes" element={<ExamCodesPanel baseUrl={factoryRunTableBaseUrl} {...(entraSignIn ? { getAccessToken: entraSignIn.getAccessToken } : {})} />} />
                <Route path="/faculty-review" element={<FacultyReviewRoute client={client} />} />
                <Route path="/recipe" element={
                  <Suspense fallback={<div>Loading recipe graph…</div>}>
                    <RecipeScenarioPickerRoute />
                  </Suspense>
                } />
                <Route path="/recipe/:scenarioId/check" element={
                  <Suspense fallback={<div>Loading recipe…</div>}><RecipeChecklistRoute /></Suspense>
                } />
                <Route path="/recipe/:scenarioId" element={
                  <Suspense fallback={<div>Loading recipe graph…</div>}>
                    <RecipeGraphRoute />
                  </Suspense>
                } />
                {/* SeedBlueprintWorkbench owns its fetch, wiring and UI; the shell passes client + env config. */}
                <Route path="/exam-forms" element={
                  <SeedBlueprintWorkbenchProvider controlPlaneClient={client} compileEncounterWorld={entraSignIn ? (input) => compileEncounterWorld(input, { getAccessToken: entraSignIn.getAccessToken }) : compileEncounterWorld} factoryRunTableBaseUrl={factoryRunTableBaseUrl}>
                    <SeedBlueprintWorkbenchUI />
                  </SeedBlueprintWorkbenchProvider>
                } />
              </Routes></MicrosoftSignInGate>
            </Content>
          </Layout>
        </AdminRouter>
      </ApolloProvider>
    </ConfigProvider>
  );
}

/** Advanced editor at /authoring; opens the case handed over from the guided flow, when any. */
function AdvancedAuthoringRoute({ apiClient }: { apiClient: AdminControlPlaneClient & FacultyCompileLockClient }): React.ReactElement {
  const state = useLocation().state as { scenario?: React.ComponentProps<typeof CaseAuthoringWorkbench>["initialScenario"]; section?: unknown } | null;
  const section = (["actors", "dialogue", "equipment", "environment", "rubric"] as const).find((candidate) => candidate === state?.section);
  return <CaseAuthoringWorkbench key={state?.scenario?.scenarioId ?? "advanced-editor"} apiClient={apiClient} {...(state?.scenario ? { initialScenario: state.scenario } : {})} {...(section ? { initialSection: section } : {})} />;
}

function AdminRouter({
  router,
  initialPath,
  children,
}: {
  router: "browser" | "memory";
  initialPath: string;
  children: React.ReactNode;
}): React.ReactElement {
  if (router === "browser") {
    return <BrowserRouter>{children}</BrowserRouter>;
  }

  return <MemoryRouter initialEntries={[initialPath]}>{children}</MemoryRouter>;
}
