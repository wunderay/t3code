import { createFileRoute } from "@tanstack/react-router";

import { CloudSessionsPage } from "../components/cloudSessions/CloudSessionsPage";

export const Route = createFileRoute("/_chat/cloud-sessions")({
  component: CloudSessionsPage,
});
