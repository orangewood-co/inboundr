import { useState, type ComponentType, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link, useSearch } from "@tanstack/react-router"
import { CheckIcon, FileLockIcon, FileTextIcon, UploadIcon } from "lucide-react"
import { toast } from "sonner"

import { AppLayout } from "@/components/app-layout"
import { EmptyState, ErrorState } from "@/components/list-states"
import { NdaNewTemplateForm } from "@/components/ndas/nda-new-template-form"
import { NdaNewUploadForm } from "@/components/ndas/nda-new-upload-form"
import {
  createTemplateFormValues,
  errorMessage,
  templateFormValuesFromNda,
} from "@/components/ndas/nda-new-utils"
import { PageHeader } from "@/components/page-header"
import { SiteHeader } from "@/components/site-header"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useSession } from "@/lib/auth-client"
import { getNda, NDA_STATUS_META } from "@/lib/ndas"
import { useOrganizationMe } from "@/lib/queries"
import { cn } from "@/lib/utils"

type StartMode = "template" | "upload"

export default function NdaNewPage() {
  const { edit } = useSearch({ from: "/ndas/new" })
  return edit ? <EditNdaDetails key={edit} ndaId={edit} /> : <CreateNda />
}

/* ------------------------------------------------------------------ */
/* Create                                                               */
/* ------------------------------------------------------------------ */

const START_OPTIONS: Array<{
  value: StartMode
  title: string
  description: string
  icon: ComponentType<{ className?: string }>
}> = [
  {
    value: "template",
    title: "Use a Template",
    description: "Fill in the parties and terms. The PDF and signature fields are generated for you.",
    icon: FileTextIcon,
  },
  {
    value: "upload",
    title: "Upload a PDF",
    description: "Send an NDA you already have. You'll place the signature fields yourself.",
    icon: UploadIcon,
  },
]

function CreateNda() {
  const [mode, setMode] = useState<StartMode | null>(null)
  // Forms stay mounted once opened so switching back and forth keeps what was typed.
  const [opened, setOpened] = useState<Set<StartMode>>(() => new Set())
  const organization = useOrganizationMe()
  const session = useSession()
  const sessionUser = session.data?.user
  const prefillReady = !organization.isPending && !session.isPending

  function choose(next: StartMode) {
    setMode(next)
    setOpened((current) => (current.has(next) ? current : new Set(current).add(next)))
  }

  return (
    <AppLayout>
      <SiteHeader breadcrumbs={[{ label: "NDAs", href: "/ndas" }, { label: "New NDA" }]} />
      <main className="flex-1 overflow-auto">
        <div className="mx-auto max-w-7xl p-6 lg:p-8">
          <PageHeader title="New NDA" description="Start from a template or upload a PDF you already have." />

          <div role="radiogroup" aria-label="How do you want to start?" className="mt-6 grid max-w-3xl gap-3 sm:grid-cols-2">
            {START_OPTIONS.map((option) => {
              const selected = mode === option.value
              const Icon = option.icon
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => choose(option.value)}
                  className={cn(
                    "relative flex items-start gap-3 rounded-xl border bg-card p-4 text-left transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                    selected ? "border-primary bg-primary/5" : "hover:bg-muted/50",
                    mode && !selected && "opacity-70 hover:opacity-100"
                  )}
                >
                  <span
                    className={cn(
                      "flex size-9 shrink-0 items-center justify-center rounded-lg border",
                      selected ? "border-primary/30 bg-primary/10 text-primary" : "bg-muted/50 text-muted-foreground"
                    )}
                  >
                    <Icon className="size-4" />
                  </span>
                  <span className="grid gap-1 pr-5">
                    <span className="text-sm font-semibold">{option.title}</span>
                    <span className="text-xs text-muted-foreground">{option.description}</span>
                  </span>
                  {selected ? (
                    <span className="absolute top-3 right-3 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
                      <CheckIcon className="size-3" />
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>

          {opened.has("template") ? (
            <div hidden={mode !== "template"} className="mt-6">
              {prefillReady ? (
                <NdaNewTemplateForm
                  mode="create"
                  initialValues={createTemplateFormValues(organization.data?.organization, sessionUser)}
                />
              ) : (
                <FormSkeleton />
              )}
            </div>
          ) : null}

          {opened.has("upload") ? (
            <div hidden={mode !== "upload"} className="mt-6 max-w-3xl">
              <NdaNewUploadForm
                currentUser={sessionUser?.email ? { name: sessionUser.name ?? "", email: sessionUser.email } : null}
              />
            </div>
          ) : null}
        </div>
      </main>
    </AppLayout>
  )
}

/* ------------------------------------------------------------------ */
/* Edit a template-based draft                                          */
/* ------------------------------------------------------------------ */

function EditNdaDetails({ ndaId }: { ndaId: string }) {
  const ndaQuery = useQuery({
    queryKey: ["ndas", "edit-details", ndaId],
    queryFn: () => getNda(ndaId),
    // The form copies the NDA once, so always start from a fresh read and keep no cache around.
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  })
  const nda = ndaQuery.data
  // Bumped to rebuild the form from a reloaded copy after a save conflict.
  const [formKey, setFormKey] = useState(0)
  const { refetch } = ndaQuery

  async function handleConflict() {
    const { data, isError } = await refetch()
    setFormKey((key) => key + 1)
    if (isError || !data) {
      toast.error("Your changes weren't saved", {
        description:
          "This NDA was changed or sent in another tab or by someone else, and the latest version couldn't be loaded.",
      })
    } else if (data.status !== "draft") {
      toast.error("This NDA has already been sent", {
        description: "It was sent from another tab or by someone else, so your changes to its details weren't saved.",
      })
    } else {
      toast.error("This draft was changed elsewhere", {
        description:
          "It was edited in another tab or by someone else, so your changes weren't saved. The form now shows the latest details.",
      })
    }
  }

  const breadcrumbs = [
    { label: "NDAs", href: "/ndas" },
    ...(nda ? [{ label: nda.title, href: `/ndas/${nda._id}` }] : []),
    { label: "Edit Details" },
  ]

  let content: ReactNode
  if (ndaQuery.isPending) {
    content = <FormSkeleton />
  } else if (ndaQuery.isError || !nda) {
    const message = errorMessage(ndaQuery.error, "Couldn't load this NDA")
    content =
      message === "NDA not found" ? (
        <EmptyState
          icon={FileLockIcon}
          title="NDA Not Found"
          description="It may have been deleted, or it belongs to another organization."
          action={<BackToNdas />}
          className="rounded-xl border"
        />
      ) : (
        <div className="rounded-xl border">
          <ErrorState message={message} onRetry={() => void ndaQuery.refetch()} />
        </div>
      )
  } else if (nda.status !== "draft" || nda.source !== "template" || !nda.templateData) {
    content = (
      <EmptyState
        icon={FileLockIcon}
        title="These Details Can't Be Edited"
        description={
          nda.status !== "draft"
            ? `Only drafts can be edited, and this NDA is ${NDA_STATUS_META[nda.status].label.toLowerCase()}. Duplicate it to start a new draft with the same details.`
            : "This NDA was created from an uploaded PDF. Change its signers and fields in the document editor instead."
        }
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button size="sm" asChild>
              <Link to="/ndas/$id" params={{ id: nda._id }}>
                Open NDA
              </Link>
            </Button>
            <BackToNdas />
          </div>
        }
        className="rounded-xl border"
      />
    )
  } else {
    content = (
      <NdaNewTemplateForm
        key={formKey}
        mode="edit"
        ndaId={nda._id}
        revision={nda.revision}
        initialValues={templateFormValuesFromNda(nda)}
        onConflict={() => void handleConflict()}
      />
    )
  }

  return (
    <AppLayout>
      <SiteHeader breadcrumbs={breadcrumbs} />
      <main className="flex-1 overflow-auto">
        <div className="mx-auto max-w-7xl p-6 lg:p-8">
          <PageHeader
            title="Edit NDA Details"
            description={nda ? `${nda.reference} · ${nda.title}` : "Update the parties, terms and delivery options."}
          />
          <div className="mt-6">{content}</div>
        </div>
      </main>
    </AppLayout>
  )
}

function BackToNdas() {
  return (
    <Button size="sm" variant="outline" asChild>
      <Link to="/ndas">Back to NDAs</Link>
    </Button>
  )
}

function FormSkeleton() {
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(360px,0.85fr)]">
      <div className="grid content-start gap-5">
        <Skeleton className="h-40 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
      <Skeleton className="h-[60svh] rounded-xl" />
    </div>
  )
}
