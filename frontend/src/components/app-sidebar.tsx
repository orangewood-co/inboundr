import * as React from "react"

import { NavMain } from "@/components/nav-main"
import { NavUser } from "@/components/nav-user"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuItem,
} from "@/components/ui/sidebar"
import { useQuery } from "@tanstack/react-query"

import { useSession } from "@/lib/auth-client"
import { resolveUploadedImageUrl } from "@/lib/uploaded-image"
import { adminMeQueryOptions } from "@/lib/queries/admin"
import { ProBadge } from "@/components/pro-badge"
import { useEntitlements, type EmployeeAccessModule, type FeatureKey } from "@/lib/entitlements"
import { useOrganizationBranding } from "@/lib/organization-branding"
import { BotMessageSquareIcon, BriefcaseBusinessIcon, CircleDollarSignIcon, ClipboardListIcon, FileCheckIcon, FileSignatureIcon, FileTextIcon, FolderKanbanIcon, HandshakeIcon, HardDriveIcon, HeadsetIcon, IdCardIcon, InboxIcon, LinkIcon, MonitorCogIcon, PackageIcon, ReceiptTextIcon, Settings2Icon, ShieldCheckIcon, UsersIcon, WorkflowIcon, WrenchIcon } from "lucide-react"

type SidebarNavItem = {
  title: string
  url: string
  icon: React.ReactNode
  feature?: FeatureKey
  module?: EmployeeAccessModule
}

type SidebarCategory = {
  category: string
  items: SidebarNavItem[]
}

const data: { navMain: SidebarCategory[] } = {
  navMain: [
    {
      category: "Sales",
      items: [
        {
          title: "RFQ",
          url: "/rfq",
          icon: <FileTextIcon />,
          feature: "rfq",
          module: "rfq",
        },
        {
          title: "Inbox",
          url: "/emails",
          icon: <InboxIcon />,
          feature: "rfq",
          module: "rfq",
        },
        {
          title: "Quotes",
          url: "/orders",
          icon: <FileCheckIcon />,
          feature: "rfq",
          module: "rfq",
        },
        {
          title: "CRM",
          url: "/crm",
          icon: <HandshakeIcon />,
          feature: "crm",
          module: "crm",
        },
        {
          title: "Customers",
          url: "/customers",
          icon: <UsersIcon />,
          feature: "customers",
          module: "customers",
        },
      ],
    },
    {
      category: "Finance",
      items: [
        {
          title: "Invoices",
          url: "/invoices",
          icon: <ReceiptTextIcon />,
          feature: "invoices",
          module: "invoices",
        },
        {
          title: "Receivables",
          url: "/receivables",
          icon: <CircleDollarSignIcon />,
          feature: "invoices",
          module: "invoices",
        },
      ],
    },
    {
      category: "Operations",
      items: [
        {
          title: "Products",
          url: "/products",
          icon: <PackageIcon />,
          feature: "products",
          module: "products",
        },
        {
          title: "Projects",
          url: "/projects",
          icon: <FolderKanbanIcon />,
          feature: "projects",
          module: "projects",
        },
        {
          title: "Service",
          url: "/service",
          icon: <WrenchIcon />,
          feature: "service_management",
          module: "service_management",
        },
        {
          title: "Assets",
          url: "/assets",
          icon: <MonitorCogIcon />,
          feature: "assets",
          module: "assets",
        },
        {
          title: "Support",
          url: "/support",
          icon: <HeadsetIcon />,
          feature: "support",
          module: "support",
        },
      ],
    },
    {
      category: "People",
      items: [
        {
          title: "Employees",
          url: "/employees",
          icon: <IdCardIcon />,
          feature: "employees",
          module: "employees",
        },
        {
          title: "Recruitment",
          url: "/recruitment",
          icon: <BriefcaseBusinessIcon />,
          feature: "recruitment",
          module: "recruitment",
        },
      ],
    },
    {
      category: "Workspace",
      items: [
        {
          title: "Drive",
          url: "/drive",
          icon: <HardDriveIcon />,
          feature: "drive",
          module: "drive",
        },
        {
          title: "Forms",
          url: "/forms",
          icon: <ClipboardListIcon />,
          feature: "forms",
          module: "forms",
        },
        {
          title: "Links",
          url: "/links",
          icon: <LinkIcon />,
          feature: "links",
          module: "links",
        },
        {
          title: "NDAs",
          url: "/ndas",
          icon: <FileSignatureIcon />,
          feature: "ndas",
          module: "ndas",
        },
        {
          title: "Workflows",
          url: "/workflows",
          icon: <WorkflowIcon />,
          feature: "workflows",
          module: "rfq",
        },
      ],
    },
    {
      category: "AI",
      items: [
        {
          title: "Chat",
          url: "/chat",
          icon: <BotMessageSquareIcon />,
          feature: "chat",
          module: "chat",
        },
      ],
    },
    {
      category: "Admin",
      items: [
        {
          title: "Settings",
          url: "/settings",
          icon: <Settings2Icon />,
        },
      ],
    },
  ],
}

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const { data: session } = useSession()
  const { data: adminMe } = useQuery(adminMeQueryOptions)
  const isSuperAdmin = adminMe?.isSuperAdmin ?? false
  const { hasFeature, hasModuleAccess } = useEntitlements()
  const { branding, loading } = useOrganizationBranding()
  const [avatarUrl, setAvatarUrl] = React.useState("")
  const sessionImage = session?.user.image ?? ""
  const user = {
    name: session?.user.name ?? "Inboundr User",
    email: session?.user.email ?? "Signed in",
    avatar: avatarUrl,
  }

  React.useEffect(() => {
    let cancelled = false

    if (!sessionImage) {
      setAvatarUrl("")
      return
    }

    void resolveUploadedImageUrl(sessionImage)
      .then((url) => {
        if (!cancelled) setAvatarUrl(url)
      })
      .catch(() => {
        if (!cancelled) setAvatarUrl("")
      })

    return () => {
      cancelled = true
    }
  }, [sessionImage])
  const organizationName = branding?.name?.trim() || "Inboundr"
  // Treat a missing flag (stale cached branding) as enabled.
  const showOrgLogo = branding?.showLogoInSidebar !== false
  const logoUrl = showOrgLogo ? branding?.logoDisplayUrl?.trim() : ""
  const navCategories = React.useMemo(() => {
    const categories: SidebarCategory[] = data.navMain
      .map((category) => ({
        ...category,
        items: category.items.filter((item) => {
          if (item.feature && !hasFeature(item.feature)) return false
          if (item.module && !hasModuleAccess(item.module)) return false
          return true
        }),
      }))
      .filter((category) => category.items.length > 0)

    if (isSuperAdmin) {
      const adminCategory = categories.find((category) => category.category === "Admin")
      const superAdminItem: SidebarNavItem = {
        title: "Super Admin",
        url: "/admin",
        icon: <ShieldCheckIcon />,
      }
      if (adminCategory) {
        adminCategory.items.push(superAdminItem)
      } else {
        categories.push({ category: "Admin", items: [superAdminItem] })
      }
    }

    return categories
  }, [hasFeature, hasModuleAccess, isSuperAdmin])

  return (
    <Sidebar
      className="h-[calc(100svh)]!"
      {...props}
    >
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <a href="/" className="relative flex h-10 items-center justify-between pt-2 pr-2 pl-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:pr-0 group-data-[collapsible=icon]:pl-0">
              {logoUrl ? (
                <>
                  <img
                    src={logoUrl}
                    alt={`${organizationName} logo`}
                    className="max-h-8 max-w-34 object-contain opacity-100 transition-[opacity,transform] duration-200 ease-linear group-data-[collapsible=icon]:scale-95 group-data-[collapsible=icon]:opacity-0"
                  />
                  <div className="absolute flex size-8 scale-90 items-center justify-center overflow-hidden rounded-lg bg-sidebar-primary/10 opacity-0 transition-[opacity,transform] duration-200 ease-linear group-data-[collapsible=icon]:scale-100 group-data-[collapsible=icon]:opacity-100">
                    <img
                      src={logoUrl}
                      alt={`${organizationName} mark`}
                      className="max-h-6 max-w-6 object-contain"
                    />
                  </div>
                </>
              ) : loading ? (
                <div className="h-6 w-24 animate-pulse rounded bg-sidebar-accent" />
              ) : (
                <>
                  <img
                    src="/logo-black.png"
                    alt="Inboundr"
                    className="max-w-30 object-contain opacity-100 transition-[opacity,transform] duration-200 ease-linear group-data-[collapsible=icon]:scale-95 group-data-[collapsible=icon]:opacity-0 dark:hidden"
                  />
                  <img
                    src="/logo.png"
                    alt="Inboundr"
                    className="hidden max-w-30 object-contain opacity-100 transition-[opacity,transform] duration-200 ease-linear group-data-[collapsible=icon]:scale-95 group-data-[collapsible=icon]:opacity-0 dark:block"
                  />
                  <img
                    src="/mark-black.png"
                    alt="Inboundr"
                    className="absolute size-7 scale-90 object-contain opacity-0 transition-[opacity,transform] duration-200 ease-linear group-data-[collapsible=icon]:scale-100 group-data-[collapsible=icon]:opacity-100 dark:hidden"
                  />
                  <img
                    src="/mark.png"
                    alt="Inboundr"
                    className="absolute hidden size-7 scale-90 object-contain opacity-0 transition-[opacity,transform] duration-200 ease-linear group-data-[collapsible=icon]:scale-100 group-data-[collapsible=icon]:opacity-100 dark:block"
                  />
                </>
              )}
              {branding?.isPro && (
                <ProBadge className="opacity-100 transition-[opacity,transform] duration-200 ease-linear group-data-[collapsible=icon]:hidden" />
              )}
            </a>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <NavMain categories={navCategories} />
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={user} />
      </SidebarFooter>
    </Sidebar>
  )
}
