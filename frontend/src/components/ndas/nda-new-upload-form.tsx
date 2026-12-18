import { type DragEvent, type FormEvent, useRef, useState } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import {
  AlertCircleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  FileTextIcon,
  PlusIcon,
  Trash2Icon,
  UploadIcon,
  UserPlusIcon,
  UsersIcon,
} from "lucide-react"
import { toast } from "sonner"

import { NdaSignerDot } from "@/components/ndas/nda-badges"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { createNda, NDA_MAX_PDF_BYTES, NDA_MAX_SIGNERS, ndaErrorStatus, uploadNdaPdf } from "@/lib/ndas"
import { cn } from "@/lib/utils"

import {
  NdaNewCustomerPicker,
  NdaNewDeliveryFields,
  NdaNewInput,
  NdaNewLinkedCustomer,
  NdaNewSection,
  NdaUnsavedChangesDialog,
} from "./nda-new-fields"
import {
  defaultDelivery,
  errorMessage,
  expiryDateToIso,
  fileTitle,
  firstErrorId,
  focusField,
  formatBytes,
  isBlankSigner,
  newSignerDraft,
  normalizeEmail,
  toSignerInputs,
  useNdaLeaveGuard,
  validateDelivery,
  validateSigners,
  type NdaCustomerOption,
  type NdaDeliveryValues,
  type NdaUploadSignerDraft,
} from "./nda-new-utils"

const MAX_MB = NDA_MAX_PDF_BYTES / 1024 / 1024

/**
 * A create request the server turned down because of the uploaded file: it
 * is missing (an earlier attempt that may have gone through already used it
 * up), unreadable or over a limit. Either way the PDF has to be chosen again.
 */
function isUploadRejection(error: unknown): boolean {
  const status = ndaErrorStatus(error)
  return (
    status !== null &&
    status >= 400 &&
    status < 500 &&
    error instanceof Error &&
    /\b(pdf|upload(ed)?|file)\b/i.test(error.message)
  )
}

type UploadState =
  | { status: "idle" }
  | { status: "uploading" }
  | { status: "done"; ref: { key: string; originalName: string } }
  | { status: "error"; error: string }

export function NdaNewUploadForm({
  currentUser,
}: {
  currentUser: { name: string; email: string } | null
}) {
  const navigate = useNavigate()
  const inputRef = useRef<HTMLInputElement>(null)
  const uploadId = useRef(0)
  const uploadPromise = useRef<Promise<{ key: string; originalName: string }> | null>(null)

  const [file, setFile] = useState<File | null>(null)
  const [upload, setUpload] = useState<UploadState>({ status: "idle" })
  const [fileError, setFileError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)

  const [title, setTitle] = useState("")
  const [titleEdited, setTitleEdited] = useState(false)
  const [counterpartyName, setCounterpartyName] = useState("")
  const [customer, setCustomer] = useState<NdaCustomerOption | null>(null)
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false)
  const [signers, setSigners] = useState<NdaUploadSignerDraft[]>(() => [newSignerDraft()])
  const [delivery, setDelivery] = useState<NdaDeliveryValues>(defaultDelivery)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)

  const dirty =
    file !== null ||
    title.trim() !== "" ||
    counterpartyName.trim() !== "" ||
    customer !== null ||
    signers.some((signer) => !isBlankSigner(signer)) ||
    JSON.stringify(delivery) !== JSON.stringify(defaultDelivery())
  const leaveGuard = useNdaLeaveGuard(dirty)

  function clearErrors(ids: string[]) {
    setErrors((current) => {
      if (!ids.some((id) => current[id])) return current
      const next = { ...current }
      for (const id of ids) delete next[id]
      return next
    })
  }

  /* -------------------------------- file -------------------------------- */

  function startUpload(pdf: File) {
    const id = ++uploadId.current
    setUpload({ status: "uploading" })
    const promise = uploadNdaPdf(pdf)
    uploadPromise.current = promise
    promise
      .then((ref) => {
        if (id === uploadId.current) setUpload({ status: "done", ref })
      })
      .catch((err: unknown) => {
        if (id === uploadId.current) {
          setUpload({ status: "error", error: errorMessage(err, `Failed to upload ${pdf.name}`) })
        }
      })
  }

  function acceptFile(candidate: File | undefined) {
    if (!candidate) return
    const looksLikePdf = candidate.type === "application/pdf" || /\.pdf$/i.test(candidate.name)
    if (!looksLikePdf) {
      setFileError("Choose a PDF file.")
      return
    }
    if (candidate.size > NDA_MAX_PDF_BYTES) {
      setFileError(`This PDF is ${formatBytes(candidate.size)}. The limit is ${MAX_MB}MB.`)
      return
    }
    // Some systems report an empty MIME type for PDFs; the upload API requires it.
    const pdf =
      candidate.type === "application/pdf"
        ? candidate
        : new File([candidate], candidate.name, { type: "application/pdf", lastModified: candidate.lastModified })

    setFile(pdf)
    setFileError(null)
    clearErrors(["upload-file"])
    if (!titleEdited) setTitle(fileTitle(pdf.name))
    startUpload(pdf)
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes("Files")) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
    setDragOver(true)
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setDragOver(false)
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragOver(false)
    if (submitting) return
    acceptFile(event.dataTransfer.files[0])
  }

  /* ------------------------------- signers ------------------------------ */

  function updateSigner(key: string, patch: Partial<NdaUploadSignerDraft>) {
    setSigners((current) => current.map((signer) => (signer.key === key ? { ...signer, ...patch } : signer)))
    const cleared = Object.keys(patch).map((field) => `signer-${key}-${field}`)
    // Fixing one duplicate email can resolve the message on another row.
    if ("email" in patch) cleared.push(...signers.map((signer) => `signer-${signer.key}-email`))
    clearErrors(cleared)
  }

  function removeSigner(key: string) {
    setSigners((current) => current.filter((signer) => signer.key !== key))
    clearErrors(signers.flatMap((signer) => [`signer-${signer.key}-name`, `signer-${signer.key}-email`]))
  }

  function moveSigner(index: number, direction: -1 | 1) {
    setSigners((current) => {
      const target = index + direction
      if (target < 0 || target >= current.length) return current
      const next = [...current]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  /** Fills a trailing empty row if there is one, otherwise appends. */
  function addSigner(patch: Partial<Omit<NdaUploadSignerDraft, "key">>) {
    const email = patch.email ? normalizeEmail(patch.email) : ""
    if (email && signers.some((signer) => normalizeEmail(signer.email) === email)) {
      toast.info(`${patch.name || email} is already a signer`)
      return
    }
    const last = signers[signers.length - 1]
    if (last && isBlankSigner(last) && (patch.name || patch.email)) {
      updateSigner(last.key, patch)
      return
    }
    if (signers.length >= NDA_MAX_SIGNERS) {
      toast.error(`An NDA can have at most ${NDA_MAX_SIGNERS} signers`)
      return
    }
    setSigners((current) => [...current, newSignerDraft(patch)])
    clearErrors(["upload-signers"])
  }

  function selectCustomer(picked: NdaCustomerOption) {
    setCustomer(picked)
    setCounterpartyName(picked.company || picked.name)
    clearErrors(["upload-counterparty"])
  }

  const customerIsSigner = Boolean(
    customer?.email && signers.some((signer) => normalizeEmail(signer.email) === normalizeEmail(customer.email))
  )
  const meIsSigner = Boolean(
    currentUser?.email && signers.some((signer) => normalizeEmail(signer.email) === normalizeEmail(currentUser.email))
  )
  const atSignerLimit = signers.length >= NDA_MAX_SIGNERS
  const lastSigner = signers[signers.length - 1]
  // A prefilled signer can still go into a trailing empty row when the list is full.
  const canAddFilledSigner = !atSignerLimit || Boolean(lastSigner && isBlankSigner(lastSigner))

  /* ------------------------------- submit ------------------------------- */

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return

    // Untouched extra rows are ignored rather than reported, unless nothing else was filled in.
    const filledSigners = signers.filter((signer) => !isBlankSigner(signer))
    const signersToSend = filledSigners.length > 0 ? filledSigners : signers

    const nextErrors: Record<string, string> = {}
    if (!file) nextErrors["upload-file"] = "Choose the PDF you want signed"
    else if (upload.status === "error") nextErrors["upload-file"] = upload.error
    Object.assign(nextErrors, validateSigners(signersToSend), validateDelivery(delivery, "upload"))
    setErrors(nextErrors)

    const order = [
      "upload-file",
      "upload-signers",
      ...signersToSend.flatMap((signer) => [`signer-${signer.key}-name`, `signer-${signer.key}-email`]),
      "upload-expiry",
    ]
    const firstInvalid = firstErrorId(nextErrors, order)
    if (firstInvalid) {
      focusField(firstInvalid === "upload-signers" ? "upload-add-signer" : firstInvalid)
      return
    }

    setSubmitting(true)
    try {
      const fileRef = upload.status === "done" ? upload.ref : await uploadPromise.current
      if (!fileRef) throw new Error("Choose the PDF you want signed")
      const nda = await createNda({
        source: "upload",
        file: fileRef,
        title: title.trim() || undefined,
        counterpartyName: counterpartyName.trim(),
        customerId: customer?._id ?? null,
        signers: toSignerInputs(signersToSend),
        message: delivery.message.trim(),
        expiresAt: expiryDateToIso(delivery.expiresOn),
        reminderIntervalDays: delivery.reminderIntervalDays,
        signingOrderEnabled: delivery.signingOrderEnabled,
      })
      toast.success("Draft created. Place the signature fields next.")
      leaveGuard.allowLeave()
      void navigate({ to: "/ndas/$id", params: { id: nda._id } })
    } catch (err) {
      const message = errorMessage(err, "Couldn't create the NDA")
      if (isUploadRejection(err)) {
        // Forget this upload so the next attempt can't send it again.
        uploadId.current += 1
        uploadPromise.current = null
        setFile(null)
        setUpload({ status: "idle" })
        setErrors((current) => ({ ...current, "upload-file": message }))
        // After the file picker replaces the file row.
        requestAnimationFrame(() => focusField("upload-file"))
        toast.error("Choose the PDF again", { description: message })
      } else {
        toast.error(message)
      }
      setSubmitting(false)
    }
  }

  const fileFieldError = errors["upload-file"] ?? fileError

  return (
    <form onSubmit={handleSubmit} noValidate className="grid gap-5">
      <NdaNewSection title="Document" description={`One PDF, up to ${MAX_MB}MB.`}>
        <div
          id="upload-file"
          onDragOver={handleDragOver}
          onDragEnter={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          aria-describedby={fileFieldError ? "upload-file-error" : undefined}
          className={cn(
            "rounded-lg border-2 border-dashed transition-colors",
            dragOver ? "border-primary bg-primary/5" : fileFieldError ? "border-destructive/50" : "border-border"
          )}
        >
          {!file ? (
            <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
              <div className="flex size-10 items-center justify-center rounded-full bg-muted">
                <UploadIcon className="size-5 text-muted-foreground" />
              </div>
              <p className="text-sm font-medium">{dragOver ? "Drop to Upload" : "Drag and Drop Your NDA"}</p>
              <p className="text-xs text-muted-foreground">PDF only, up to {MAX_MB}MB.</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2"
                onClick={() => inputRef.current?.click()}
              >
                Choose File
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3 p-4">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-muted/50">
                <FileTextIcon className="size-5 text-muted-foreground" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{file.name}</p>
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
                  <span>{formatBytes(file.size)}</span>
                  <span aria-hidden>·</span>
                  {upload.status === "uploading" ? (
                    <span className="inline-flex items-center gap-1">
                      <Spinner className="size-3" />
                      Uploading…
                    </span>
                  ) : upload.status === "done" ? (
                    <span className="inline-flex items-center gap-1 text-success">
                      <CheckCircle2Icon className="size-3" />
                      Uploaded
                    </span>
                  ) : upload.status === "error" ? (
                    <span className="inline-flex items-center gap-1 text-destructive">
                      <AlertCircleIcon className="size-3" />
                      Upload failed
                    </span>
                  ) : null}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {upload.status === "error" ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => startUpload(file)} disabled={submitting}>
                    Retry
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => inputRef.current?.click()}
                  disabled={submitting}
                >
                  Replace
                </Button>
              </div>
            </div>
          )}
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(event) => {
            acceptFile(event.target.files?.[0])
            event.target.value = ""
          }}
        />
        {fileFieldError ? (
          <p id="upload-file-error" className="-mt-2 text-xs text-destructive">
            {fileFieldError}
          </p>
        ) : null}

        <NdaNewInput
          id="upload-title"
          label="Title"
          value={title}
          onValueChange={(next) => {
            setTitle(next)
            setTitleEdited(true)
          }}
          placeholder={file ? fileTitle(file.name) : "Defaults to the file name"}
          maxLength={200}
          hint="Shown in emails and your NDA list."
        />
      </NdaNewSection>

      <NdaNewSection
        title="Counterparty"
        description="Who the agreement is with. Used for search and reporting."
        actions={
          <Button type="button" variant="outline" size="sm" onClick={() => setCustomerPickerOpen(true)}>
            <UsersIcon />
            Pick from Customers
          </Button>
        }
      >
        {customer ? (
          <NdaNewLinkedCustomer label={customer.company || customer.name} onUnlink={() => setCustomer(null)}>
            {customer.email && !customerIsSigner ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => addSigner({ name: customer.name, email: customer.email })}
                disabled={!canAddFilledSigner}
              >
                <UserPlusIcon />
                Add as Signer
              </Button>
            ) : null}
          </NdaNewLinkedCustomer>
        ) : null}
        <NdaNewInput
          id="upload-counterparty"
          label="Counterparty name"
          optional
          value={counterpartyName}
          onValueChange={setCounterpartyName}
          placeholder="e.g. Acme Industries Pvt. Ltd."
          maxLength={200}
        />
      </NdaNewSection>

      <NdaNewSection
        title="Signers"
        description={`Everyone who needs to sign, up to ${NDA_MAX_SIGNERS}. Each gets their own signing link.`}
        actions={
          <>
            {currentUser ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => addSigner({ name: currentUser.name, email: currentUser.email })}
                disabled={meIsSigner || !canAddFilledSigner}
              >
                <UserPlusIcon />
                Add Myself
              </Button>
            ) : null}
            <Button
              id="upload-add-signer"
              type="button"
              variant="outline"
              size="sm"
              onClick={() => addSigner({})}
              disabled={atSignerLimit}
            >
              <PlusIcon />
              Add Signer
            </Button>
          </>
        }
      >
        {errors["upload-signers"] ? (
          <p className="text-xs text-destructive">{errors["upload-signers"]}</p>
        ) : null}
        {signers.length === 0 ? (
          <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            No signers yet. Add the people who need to sign this NDA.
          </p>
        ) : (
          <ol className="grid gap-3">
            {signers.map((signer, index) => (
              <li key={signer.key} className="rounded-lg border p-3">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    <NdaSignerDot index={index} />
                    Signer {index + 1}
                  </span>
                  <div className="flex items-center gap-0.5">
                    {delivery.signingOrderEnabled && signers.length > 1 ? (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => moveSigner(index, -1)}
                          disabled={index === 0}
                          aria-label={`Move signer ${index + 1} up`}
                        >
                          <ArrowUpIcon />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => moveSigner(index, 1)}
                          disabled={index === signers.length - 1}
                          aria-label={`Move signer ${index + 1} down`}
                        >
                          <ArrowDownIcon />
                        </Button>
                      </>
                    ) : null}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="text-muted-foreground hover:text-destructive"
                      onClick={() => removeSigner(signer.key)}
                      aria-label={`Remove signer ${index + 1}`}
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <NdaNewInput
                    id={`signer-${signer.key}-name`}
                    label="Full name"
                    value={signer.name}
                    onValueChange={(name) => updateSigner(signer.key, { name })}
                    error={errors[`signer-${signer.key}-name`]}
                    autoComplete="off"
                    maxLength={160}
                  />
                  <NdaNewInput
                    id={`signer-${signer.key}-email`}
                    label="Email"
                    type="email"
                    value={signer.email}
                    onValueChange={(email) => updateSigner(signer.key, { email })}
                    error={errors[`signer-${signer.key}-email`]}
                    autoComplete="off"
                    maxLength={320}
                  />
                  <NdaNewInput
                    id={`signer-${signer.key}-role`}
                    label="Role"
                    optional
                    value={signer.role}
                    onValueChange={(role) => updateSigner(signer.key, { role })}
                    placeholder="e.g. Disclosing Party"
                    maxLength={80}
                  />
                </div>
              </li>
            ))}
          </ol>
        )}
      </NdaNewSection>

      <NdaNewSection title="Delivery" description="How the NDA reaches the signers once you send it.">
        <NdaNewDeliveryFields
          idPrefix="upload"
          value={delivery}
          onChange={(patch) => {
            setDelivery((current) => ({ ...current, ...patch }))
            if ("expiresOn" in patch) clearErrors(["upload-expiry"])
          }}
          errors={errors}
          signingOrderHint="Signers are emailed one at a time, in list order. Use the arrows to reorder them."
        />
      </NdaNewSection>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-5">
        <p className="text-xs text-muted-foreground">
          Next, you'll place signature fields on the document for each signer, then send it.
        </p>
        <div className="ml-auto flex items-center gap-3">
          <Button type="button" variant="outline" asChild>
            <Link to="/ndas">Cancel</Link>
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? <Spinner data-icon="inline-start" /> : null}
            {submitting && upload.status === "uploading" ? "Finishing Upload…" : "Continue to Place Fields"}
          </Button>
        </div>
      </div>

      <NdaNewCustomerPicker open={customerPickerOpen} onOpenChange={setCustomerPickerOpen} onSelect={selectCustomer} />

      <NdaUnsavedChangesDialog
        open={leaveGuard.blocked}
        description="The document and details you entered for this NDA haven't been saved and will be lost."
        onStay={leaveGuard.stay}
        onLeave={leaveGuard.leave}
      />
    </form>
  )
}
