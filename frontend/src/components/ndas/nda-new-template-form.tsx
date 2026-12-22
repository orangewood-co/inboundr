import { type FormEvent, useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import { CheckIcon, InfoIcon, Settings2Icon, UsersIcon } from "lucide-react"
import { toast } from "sonner"

import { ErrorState } from "@/components/list-states"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import {
  createNda,
  NDA_KIND_LABELS,
  ndaErrorStatus,
  previewNdaTemplate,
  updateNda,
  type NdaParty,
  type NdaTemplate,
} from "@/lib/ndas"
import { cn } from "@/lib/utils"

import {
  NdaNewCustomerPicker,
  NdaNewDateField,
  NdaNewDeliveryFields,
  NdaNewField,
  NdaNewInput,
  NdaNewLinkedCustomer,
  NdaNewSection,
  NdaNewTextarea,
  NdaUnsavedChangesDialog,
} from "./nda-new-fields"
import { NdaNewPreview } from "./nda-new-preview"
import {
  defaultTemplateTitle,
  errorMessage,
  expiryDateToIso,
  firstErrorId,
  focusField,
  TEMPLATE_FIELD_ORDER,
  toPreviewTemplateData,
  toTemplateData,
  useNdaLeaveGuard,
  validateTemplateForm,
  type NdaCustomerOption,
  type NdaDeliveryValues,
  type NdaTemplateFormValues,
} from "./nda-new-utils"
import { ndaTemplatesQueryOptions } from "./nda-template-query"

const PREVIEW_DEBOUNCE_MS = 600

type Props =
  | { mode: "create"; initialValues: NdaTemplateFormValues }
  | {
      mode: "edit"
      ndaId: string
      /** The draft revision the form was filled from; saving sends it so edits made elsewhere aren't overwritten. */
      revision: number
      initialValues: NdaTemplateFormValues
      /** The draft changed elsewhere or was sent (409); the page reloads it and remounts the form. */
      onConflict: () => void
    }

export function NdaNewTemplateForm(props: Props) {
  const { mode, initialValues } = props
  const ndaId = props.mode === "edit" ? props.ndaId : null
  const navigate = useNavigate()
  const templatesQuery = useQuery(ndaTemplatesQueryOptions)
  const templates = useMemo(() => templatesQuery.data?.templates ?? [], [templatesQuery.data])

  const [values, setValues] = useState<NdaTemplateFormValues>(initialValues)
  const [baseline] = useState(() => JSON.stringify(initialValues))
  // Kept from mount like the values: a background refetch must not move the base of these edits.
  const [baseRevision] = useState(() => (props.mode === "edit" ? props.revision : undefined))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false)
  const leaveGuard = useNdaLeaveGuard(JSON.stringify(values) !== baseline)

  // A new NDA defaults to the first template; an edited one must keep (or replace) its own.
  const selectedTemplate: NdaTemplate | undefined = values.templateId
    ? templates.find((template) => template.id === values.templateId)
    : mode === "create"
      ? templates[0]
      : undefined
  const originalTemplateMissing =
    mode === "edit" && templatesQuery.isSuccess && Boolean(values.templateId) && !selectedTemplate

  function update(patch: Partial<NdaTemplateFormValues>, clear: string[] = []) {
    setValues((current) => ({ ...current, ...patch }))
    if (clear.length) clearErrors(clear)
  }

  function updateParty(key: "partyA" | "partyB", patch: Partial<NdaParty>) {
    setValues((current) => ({ ...current, [key]: { ...current[key], ...patch } }))
    const cleared = Object.keys(patch).map((field) => `${key}-${field}`)
    // The duplicate-email message lives on party B but depends on both emails.
    if ("signatoryEmail" in patch) cleared.push("partyB-signatoryEmail")
    clearErrors(cleared)
  }

  function updateDelivery(patch: Partial<NdaDeliveryValues>) {
    setValues((current) => ({ ...current, delivery: { ...current.delivery, ...patch } }))
    if ("expiresOn" in patch) clearErrors(["delivery-expiry"])
  }

  function clearErrors(ids: string[]) {
    setErrors((current) => {
      if (!ids.some((id) => current[id])) return current
      const next = { ...current }
      for (const id of ids) delete next[id]
      return next
    })
  }

  function selectCustomer(customer: NdaCustomerOption) {
    setValues((current) => ({
      ...current,
      customerId: customer._id,
      customerLabel: customer.company || customer.name,
      partyB: {
        ...current.partyB,
        name: customer.company || customer.name,
        address: customer.address ?? current.partyB.address,
        signatoryName: customer.name || current.partyB.signatoryName,
        signatoryEmail: customer.email || current.partyB.signatoryEmail,
      },
    }))
    clearErrors(["partyB-name", "partyB-address", "partyB-signatoryName", "partyB-signatoryEmail"])
  }

  /* ---------------------------- live preview ---------------------------- */

  const previewTemplateId = selectedTemplate?.id ?? ""
  // Only agreement details affect the document, so delivery edits never trigger a refresh.
  const previewKey = previewTemplateId
    ? JSON.stringify({ templateId: previewTemplateId, templateData: toPreviewTemplateData(values) })
    : ""
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewRefreshing, setPreviewRefreshing] = useState(false)
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const previewRequestId = useRef(0)

  useEffect(() => {
    if (!previewKey) return
    const requestId = ++previewRequestId.current
    const timer = window.setTimeout(
      () => {
        setPreviewRefreshing(true)
        previewNdaTemplate(JSON.parse(previewKey))
          .then((blob) => {
            if (requestId !== previewRequestId.current) return
            setPreviewUrl(URL.createObjectURL(blob))
            setPreviewError(null)
          })
          .catch((err: unknown) => {
            if (requestId !== previewRequestId.current) return
            setPreviewError(errorMessage(err, "Couldn't generate the preview"))
          })
          .finally(() => {
            if (requestId === previewRequestId.current) setPreviewRefreshing(false)
          })
      },
      requestId === 1 ? 0 : PREVIEW_DEBOUNCE_MS
    )
    return () => window.clearTimeout(timer)
  }, [previewKey, previewAttempt])

  useEffect(() => {
    if (!previewUrl) return
    return () => URL.revokeObjectURL(previewUrl)
  }, [previewUrl])

  /* ------------------------------- submit ------------------------------- */

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return

    const nextErrors = validateTemplateForm(values, Boolean(selectedTemplate))
    setErrors(nextErrors)
    const firstInvalid = firstErrorId(nextErrors, TEMPLATE_FIELD_ORDER)
    if (firstInvalid || !selectedTemplate) {
      if (firstInvalid) focusField(firstInvalid)
      return
    }

    const templateData = toTemplateData(values)
    const shared = {
      message: values.delivery.message.trim(),
      expiresAt: expiryDateToIso(values.delivery.expiresOn),
      reminderIntervalDays: values.delivery.reminderIntervalDays,
      signingOrderEnabled: values.delivery.signingOrderEnabled,
      customerId: values.customerId,
    }

    setSubmitting(true)
    try {
      if (props.mode === "edit") {
        await updateNda(props.ndaId, {
          ...shared,
          templateId: selectedTemplate.id,
          templateData,
          title: values.title.trim() || defaultTemplateTitle(selectedTemplate.kind, templateData.partyB.name),
          revision: baseRevision,
        })
        toast.success("NDA details saved")
        leaveGuard.allowLeave()
        void navigate({ to: "/ndas/$id", params: { id: props.ndaId } })
      } else {
        const nda = await createNda({
          source: "template",
          ...shared,
          templateId: selectedTemplate.id,
          templateData,
          title: values.title.trim() || undefined,
        })
        toast.success("Draft created. Review the fields, then send it.")
        leaveGuard.allowLeave()
        void navigate({ to: "/ndas/$id", params: { id: nda._id } })
      }
    } catch (err) {
      const status = ndaErrorStatus(err)
      if (props.mode === "edit" && status === 409) {
        setSubmitting(false)
        props.onConflict()
        return
      }
      if (props.mode === "edit" && status === 404) {
        toast.error("This draft no longer exists", {
          description: "It was deleted in another tab or by someone else, so your changes couldn't be saved.",
        })
        leaveGuard.allowLeave()
        void navigate({ to: "/ndas" })
        return
      }
      toast.error(errorMessage(err, ndaId ? "Couldn't save the NDA" : "Couldn't create the NDA"))
      setSubmitting(false)
    }
  }

  const isOneWay = selectedTemplate?.kind === "one_way"
  const titlePlaceholder = defaultTemplateTitle(selectedTemplate?.kind, values.partyB.name)

  return (
    <form onSubmit={handleSubmit} noValidate className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(360px,0.85fr)]">
      <div className="grid min-w-0 content-start gap-5">
        {mode === "edit" ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm">
            <InfoIcon className="mt-0.5 size-4 shrink-0 text-warning" />
            <p className="text-foreground">
              Saving regenerates the document from the template. Signers and signature fields are set up again
              automatically, so any field placement you changed will be reset.
            </p>
          </div>
        ) : null}

        <NdaNewSection
          title="Template"
          description="The wording your NDA starts from."
          actions={
            <Button variant="ghost" size="sm" asChild>
              <Link to="/ndas/templates">
                <Settings2Icon />
                Manage Templates
              </Link>
            </Button>
          }
        >
          {templatesQuery.isPending ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Skeleton className="h-24 rounded-lg" />
              <Skeleton className="h-24 rounded-lg" />
            </div>
          ) : templatesQuery.isError ? (
            <ErrorState
              message={errorMessage(templatesQuery.error, "Couldn't load templates")}
              onRetry={() => void templatesQuery.refetch()}
              className="p-4"
            />
          ) : (
            <div className="grid gap-2">
              {originalTemplateMissing ? (
                <p className="text-xs text-warning">
                  The template this draft was created from is no longer available. Choose another one.
                </p>
              ) : null}
              <div
                id="nda-template"
                role="radiogroup"
                aria-label="Template"
                aria-invalid={errors["nda-template"] ? true : undefined}
                aria-describedby={errors["nda-template"] ? "nda-template-error" : undefined}
                className="grid gap-3 sm:grid-cols-2"
              >
                {templates.map((template) => {
                  const selected = template.id === selectedTemplate?.id
                  return (
                    <button
                      key={template.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => update({ templateId: template.id }, ["nda-template"])}
                      className={cn(
                        "relative flex flex-col items-start gap-1.5 rounded-lg border p-3 text-left transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                        selected ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                      )}
                    >
                      <span className="flex w-full items-center gap-2 pr-6">
                        <span className="truncate text-sm font-medium">{template.name}</span>
                        {template.builtin ? (
                          <Badge variant="secondary" className="shrink-0">
                            Built-in
                          </Badge>
                        ) : null}
                      </span>
                      {template.description ? (
                        <span className="line-clamp-2 text-xs text-muted-foreground">{template.description}</span>
                      ) : null}
                      <span className="text-[11px] font-medium text-muted-foreground">
                        {NDA_KIND_LABELS[template.kind]}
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
              {errors["nda-template"] ? (
                <p id="nda-template-error" className="text-xs text-destructive">
                  {errors["nda-template"]}
                </p>
              ) : null}
            </div>
          )}
        </NdaNewSection>

        <NdaNewSection title="Your Company" description="The party sending this NDA.">
          <PartyFields prefix="partyA" party={values.partyA} errors={errors} onChange={(patch) => updateParty("partyA", patch)} />
        </NdaNewSection>

        <NdaNewSection
          title="Counterparty"
          description="The other company or person signing."
          actions={
            <Button type="button" variant="outline" size="sm" onClick={() => setCustomerPickerOpen(true)}>
              <UsersIcon />
              Pick from Customers
            </Button>
          }
        >
          {values.customerId ? (
            <NdaNewLinkedCustomer
              label={values.customerLabel}
              onUnlink={() => update({ customerId: null, customerLabel: "" })}
            />
          ) : null}
          <PartyFields prefix="partyB" party={values.partyB} errors={errors} onChange={(patch) => updateParty("partyB", patch)} />
        </NdaNewSection>

        <NdaNewSection title="Agreement Terms">
          <div className="grid gap-4 sm:grid-cols-2">
            <NdaNewDateField
              id="terms-effectiveDate"
              label="Effective date"
              value={values.effectiveDate}
              onValueChange={(effectiveDate) => update({ effectiveDate }, ["terms-effectiveDate"])}
              error={errors["terms-effectiveDate"]}
            />
            {isOneWay ? (
              <NdaNewField
                id="terms-disclosingParty"
                label="Disclosing party"
                hint="The party sharing confidential information."
              >
                <Select
                  value={values.disclosingParty}
                  onValueChange={(next) => update({ disclosingParty: next === "partyB" ? "partyB" : "partyA" })}
                >
                  <SelectTrigger id="terms-disclosingParty" className="w-full" aria-describedby="terms-disclosingParty-hint">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="partyA">Your Company</SelectItem>
                    <SelectItem value="partyB">Counterparty</SelectItem>
                  </SelectContent>
                </Select>
              </NdaNewField>
            ) : null}
          </div>
          <NdaNewTextarea
            id="terms-purpose"
            label="Purpose of disclosure"
            value={values.purpose}
            onValueChange={(purpose) => update({ purpose }, ["terms-purpose"])}
            error={errors["terms-purpose"]}
            placeholder="e.g. evaluating a potential supply partnership"
            maxLength={1000}
            rows={2}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <NdaNewInput
              id="terms-termYears"
              label="Agreement term (years)"
              type="number"
              inputMode="numeric"
              min={1}
              max={20}
              step={1}
              value={values.termYears}
              onValueChange={(termYears) => update({ termYears }, ["terms-termYears"])}
              error={errors["terms-termYears"]}
            />
            <NdaNewInput
              id="terms-confidentialityYears"
              label="Confidentiality period (years)"
              type="number"
              inputMode="numeric"
              min={1}
              max={20}
              step={1}
              value={values.confidentialityYears}
              onValueChange={(confidentialityYears) => update({ confidentialityYears }, ["terms-confidentialityYears"])}
              error={errors["terms-confidentialityYears"]}
              hint="How long obligations last after the agreement ends."
            />
            <NdaNewInput
              id="terms-governingLaw"
              label="Governing law"
              value={values.governingLaw}
              onValueChange={(governingLaw) => update({ governingLaw })}
              placeholder="India"
              maxLength={120}
            />
            <NdaNewInput
              id="terms-jurisdiction"
              label="Jurisdiction"
              value={values.jurisdiction}
              onValueChange={(jurisdiction) => update({ jurisdiction }, ["terms-jurisdiction"])}
              error={errors["terms-jurisdiction"]}
              placeholder="e.g. Bengaluru"
              maxLength={120}
              hint="City or region whose courts hear disputes."
            />
          </div>
        </NdaNewSection>

        <NdaNewSection title="Delivery" description="How the NDA reaches the signers once you send it.">
          <NdaNewInput
            id="delivery-title"
            label="Title"
            optional
            value={values.title}
            onValueChange={(title) => update({ title })}
            placeholder={titlePlaceholder}
            maxLength={200}
            hint="Shown in emails and your NDA list."
          />
          <NdaNewDeliveryFields
            idPrefix="delivery"
            value={values.delivery}
            onChange={updateDelivery}
            errors={errors}
            signingOrderHint="Your company's signatory signs first. The counterparty is emailed once they have signed."
          />
        </NdaNewSection>

        <p className="text-xs text-muted-foreground">
          Templates are a starting point, not legal advice. Have the wording reviewed if the agreement matters to your
          business.
        </p>

        <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-5">
          <Button type="button" variant="outline" asChild>
            {ndaId ? (
              <Link to="/ndas/$id" params={{ id: ndaId }}>
                Cancel
              </Link>
            ) : (
              <Link to="/ndas">Cancel</Link>
            )}
          </Button>
          <Button type="submit" disabled={submitting || templatesQuery.isPending}>
            {submitting ? <Spinner data-icon="inline-start" /> : null}
            {mode === "edit" ? "Save Changes" : "Create Draft"}
          </Button>
        </div>
      </div>

      <div className="min-w-0 xl:sticky xl:top-6 xl:self-start">
        <NdaNewPreview
          url={previewUrl}
          refreshing={previewRefreshing}
          error={previewError}
          idleMessage={
            templatesQuery.isError
              ? "The preview appears once templates load."
              : templatesQuery.isSuccess && !previewTemplateId
                ? "Choose a template to see a preview."
                : undefined
          }
          onRetry={() => {
            setPreviewError(null)
            setPreviewAttempt((attempt) => attempt + 1)
          }}
          className="h-[75svh] xl:h-[calc(100svh-var(--header-height)-4.5rem)]"
        />
      </div>

      <NdaNewCustomerPicker open={customerPickerOpen} onOpenChange={setCustomerPickerOpen} onSelect={selectCustomer} />

      <NdaUnsavedChangesDialog
        open={leaveGuard.blocked}
        description={
          mode === "edit"
            ? "Your changes to this NDA's details haven't been saved and will be lost."
            : "The details you entered for this NDA haven't been saved and will be lost."
        }
        onStay={leaveGuard.stay}
        onLeave={leaveGuard.leave}
      />
    </form>
  )
}

function PartyFields({
  prefix,
  party,
  errors,
  onChange,
}: {
  prefix: "partyA" | "partyB"
  party: NdaParty
  errors: Record<string, string>
  onChange: (patch: Partial<NdaParty>) => void
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <NdaNewInput
        id={`${prefix}-name`}
        label="Legal name"
        value={party.name}
        onValueChange={(name) => onChange({ name })}
        error={errors[`${prefix}-name`]}
        placeholder={prefix === "partyA" ? "Your registered company name" : "e.g. Acme Industries Pvt. Ltd."}
        autoComplete="organization"
        maxLength={200}
        className="sm:col-span-2"
      />
      <NdaNewTextarea
        id={`${prefix}-address`}
        label="Address"
        optional
        value={party.address}
        onValueChange={(address) => onChange({ address })}
        placeholder="Registered office address"
        maxLength={500}
        rows={2}
        className="sm:col-span-2"
      />
      <NdaNewInput
        id={`${prefix}-signatoryName`}
        label="Signatory name"
        value={party.signatoryName}
        onValueChange={(signatoryName) => onChange({ signatoryName })}
        error={errors[`${prefix}-signatoryName`]}
        autoComplete="off"
        maxLength={160}
      />
      <NdaNewInput
        id={`${prefix}-signatoryTitle`}
        label="Signatory title"
        optional
        value={party.signatoryTitle}
        onValueChange={(signatoryTitle) => onChange({ signatoryTitle })}
        placeholder="e.g. Director"
        maxLength={160}
      />
      <NdaNewInput
        id={`${prefix}-signatoryEmail`}
        label="Signatory email"
        type="email"
        value={party.signatoryEmail}
        onValueChange={(signatoryEmail) => onChange({ signatoryEmail })}
        error={errors[`${prefix}-signatoryEmail`]}
        autoComplete="off"
        maxLength={320}
        hint="The signing link is sent here."
        className="sm:col-span-2"
      />
    </div>
  )
}
