import { ApolloClient, HttpLink, InMemoryCache } from "@apollo/client";
import { ApolloProvider } from "@apollo/client/react";
import { adminPublicationGates, adminWorkbenchRoutes, capabilityTagColor, FacultyReviewRoute, ReviewReplayWorkbenchProvider, ReviewReplayWorkbenchUI, ScenarioBankWorkbenchProvider, ScenarioBankWorkbenchUI, ScenarioDetailWorkbenchProvider, ScenarioDetailWorkbenchUI, SeedBlueprintWorkbenchProvider, SeedBlueprintWorkbenchUI, WorkbenchOverview } from "@openclinxr/ui-route-admin";
import { adminWorkbenchCapabilityTags, openClinXrAdminTheme } from "@openclinxr/ui-shared";
import "@xyflow/react/dist/style.css";
import { CaseAuthoringWorkbench } from "@openclinxr/ui-route-admin/case-authoring-workbench";
import type { FacultyCompileLockClient } from "@openclinxr/ui-route-admin/faculty-compile-lock-types";
import { type AdminControlPlaneClient, buildAdminGraphqlEndpoint, createAdminControlPlaneClient } from "@openclinxr/ui-route-shared";
import { compileEncounterWorld } from "@openclinxr/ui-route-shared/compile-encounter-world";
import { ConfigProvider, Layout, Space, Tag, Typography } from "antd";
import { lazy, Suspense, useMemo } from "react";
import { BrowserRouter, Link, MemoryRouter, Route, Routes } from "react-router";
const { Content, Sider } = Layout;

const RecipeGraphRoute = lazy(() =>
  import("@openclinxr/ui-route-admin/recipe-graph").then((module) => ({ default: module.RecipeGraphRoute })),
);

const RecipeScenarioPickerRoute = lazy(() =>
  import("@openclinxr/ui-route-admin/recipe-graph").then((module) => ({ default: module.RecipeScenarioPickerRoute })),
);

type AdminAppProps = {
  router?: "browser" | "memory";
  initialPath?: string;
  controlPlaneClient?: AdminControlPlaneClient & FacultyCompileLockClient;
};

const adminApolloClient = new ApolloClient({
  cache: new InMemoryCache(),
  link: new HttpLink({ uri: buildAdminGraphqlEndpoint("") }),
});

export function AdminApp({ router = "memory", initialPath = "/", controlPlaneClient }: AdminAppProps): React.ReactElement {
  const client = useMemo(() => controlPlaneClient ?? createAdminControlPlaneClient({ apolloClient: adminApolloClient }), [controlPlaneClient]);
  const factoryRunTableBaseUrl = import.meta.env["VITE_OPENCLINXR_API_BASE_URL"] ?? "";

  return (
    <ConfigProvider theme={openClinXrAdminTheme}>
      <ApolloProvider client={adminApolloClient}>
        <AdminRouter router={router} initialPath={initialPath}>
          <Layout className="admin-shell">
            <Sider className="admin-sider" width={232}>
              <Typography.Title level={1}>OpenClinXR Admin</Typography.Title>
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
              <section className="admin-heading" aria-labelledby="admin-overview-title">
                <Typography.Text className="eyebrow">Single-user pilot control plane</Typography.Text>
                <Typography.Title id="admin-overview-title" level={2}>
                  Scenario governance workbench
                </Typography.Title>
                <Typography.Paragraph>
                  <Typography.Text strong>Clinical, psychometric, legal, and simulation QA gates</Typography.Text>
                  {" stay visible before a scenario can feed a learner-facing XR station."}
                </Typography.Paragraph>
                <Space wrap>
                  {adminWorkbenchCapabilityTags.map((tag) => (
                    <Tag key={tag} color={capabilityTagColor(tag)}>
                      {tag}
                    </Tag>
                  ))}
                </Space>
              </section>

              <Routes>
                <Route path="/" element={<WorkbenchOverview routes={adminWorkbenchRoutes} gates={adminPublicationGates} />} />
                <Route path="/authoring" element={<CaseAuthoringWorkbench apiClient={client} />} />
                <Route path="/scenarios" element={
                  <ScenarioBankWorkbenchProvider controlPlaneClient={client}>
                    <ScenarioBankWorkbenchUI />
                  </ScenarioBankWorkbenchProvider>
                } />
                <Route path="/scenarios/:scenarioId" element={
                  <ScenarioDetailWorkbenchProvider controlPlaneClient={client}>
                    <ScenarioDetailWorkbenchUI />
                  </ScenarioDetailWorkbenchProvider>
                } />
                <Route path="/reviews" element={
                  <ReviewReplayWorkbenchProvider controlPlaneClient={client}>
                    <ReviewReplayWorkbenchUI />
                  </ReviewReplayWorkbenchProvider>
                } />
                <Route path="/faculty-review" element={<FacultyReviewRoute />} />
                <Route path="/recipe" element={
                  <Suspense fallback={<div>Loading recipe graph…</div>}>
                    <RecipeScenarioPickerRoute />
                  </Suspense>
                } />
                <Route path="/recipe/:scenarioId" element={
                  <Suspense fallback={<div>Loading recipe graph…</div>}>
                    <RecipeGraphRoute />
                  </Suspense>
                } />
                {/* SeedBlueprintWorkbench owns its own factory-run fetch, world-compile wiring,
                    SeedWorldviewQueue, and snapshot UI. The composition root passes only the
                    client surface and env-derived config. */}
                <Route path="/exam-forms" element={
                  <SeedBlueprintWorkbenchProvider controlPlaneClient={client} compileEncounterWorld={compileEncounterWorld} factoryRunTableBaseUrl={factoryRunTableBaseUrl}>
                    <SeedBlueprintWorkbenchUI />
                  </SeedBlueprintWorkbenchProvider>
                } />
              </Routes>
            </Content>
          </Layout>
        </AdminRouter>
      </ApolloProvider>
    </ConfigProvider>
  );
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
