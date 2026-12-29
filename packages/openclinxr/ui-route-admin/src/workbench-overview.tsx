import { adminWorkbenchCapabilityTags } from "@openclinxr/ui-shared";
import { Card, Space, Steps, Tag, Typography } from "antd";
import { Link } from "react-router";
import { capabilityTagColor } from "@ui-route-admin-lib/review-promotion";

/** One workbench card: the route's path, label and one-line description. */
export interface WorkbenchOverviewRoute {
  path: string;
  label: string;
  description: string;
}

/**
 * The admin "/" overview: the pilot heading and technology badges live here
 * only (not on every workbench page), then one card per workbench route,
 * then the publication gates in review order.
 */
export function WorkbenchOverview({ routes, gates }: { routes: readonly WorkbenchOverviewRoute[]; gates: readonly string[] }): React.ReactElement {
  return (
    <>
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
      <div className="admin-grid">
        {routes.map((route) => (
          <Card key={route.path} title={route.label}>
            <Typography.Paragraph>{route.description}</Typography.Paragraph>
            <Link to={route.path}>Open {route.label}</Link>
          </Card>
        ))}
        <Card title="Publication gates">
          <Steps
            orientation="vertical"
            size="small"
            items={gates.map((title, index) => ({
              title,
              status: index === 0 ? "process" : "wait",
            }))}
          />
        </Card>
      </div>
    </>
  );
}
