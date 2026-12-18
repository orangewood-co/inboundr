import { createFileRoute, Outlet } from "@tanstack/react-router"

import { requireFeatureAndModuleAccess } from "@/lib/auth-guards"

export const Route = createFileRoute("/ndas")({
  beforeLoad: () => requireFeatureAndModuleAccess("ndas", "ndas"),
  component: () => <Outlet />,
})
