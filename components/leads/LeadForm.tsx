"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { AlertTriangle, ArrowLeft, Loader2 } from "lucide-react"
import { useRouter } from "next/navigation"
import { useForm } from "react-hook-form"
import { toast } from "sonner"
import { z } from "zod"

import { useLeads, type CreateLeadInput, type DuplicateLeadMatch } from "@/lib/hooks/useLeads"
import { getCachedUser } from "@/lib/hooks/useUser"
import { useUIStore, type NewLeadPrefill } from "@/lib/stores/uiStore"
import { createClient } from "@/lib/supabase/client"
import { cn } from "@/lib/utils"

const companySizeOptions = ["1-10", "11-50", "51-200", "201-500", "500+"] as const
const serviceLineOptions = [
  { label: "Office Interiors", value: "office_interiors" },
  { label: "MEP", value: "mep" },
  { label: "Facade doors & Windows", value: "facade_glazing" },
  { label: "PEB Construction", value: "peb_construction" },
  { label: "Civil Works", value: "civil_works" },
  { label: "Multiple", value: "multiple" },
  { label: "Unknown", value: "unknown" },
] as const
const sourceOptions = [
  { label: "Website", value: "website" },
  { label: "Manual Sales", value: "manual_sales" },
  { label: "WhatsApp Inbound", value: "whatsapp_inbound" },
  { label: "Referral", value: "referral" },
  { label: "Google Ads", value: "google_ads" },
  { label: "LinkedIn", value: "linkedin" },
  { label: "JustDial", value: "justdial" },
  { label: "Other", value: "other" },
] as const

const emptyToUndefined = (value: unknown) => {
  if (typeof value !== "string") {
    return value
  }

  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

const leadFormSchema = z.object({
  full_name: z.string().trim().min(1, "Full name is required."),
  phone: z.string().optional().or(z.literal("")).refine(
    (val) => !val || val.replace(/\D/g, "").length >= 10,
    { message: "Phone must be at least 10 digits" }
  ),
  phone_alt: z.preprocess(emptyToUndefined, z.string().optional()),
  email: z.string().optional().or(z.literal("")).refine(
    (val) => !val || z.string().email().safeParse(val).success,
    { message: "Enter a valid email address" }
  ),
  designation: z.preprocess(emptyToUndefined, z.string().optional()),
  company_name: z.preprocess(emptyToUndefined, z.string().optional()),
  company_size: z.preprocess(emptyToUndefined, z.enum(companySizeOptions).optional()),
  industry: z.preprocess(emptyToUndefined, z.string().optional()),
  // City and service line are required on manual entry — most leads were
  // missing them, which broke filters and scoring (Data Health, Sep 2026).
  city: z.preprocess(emptyToUndefined, z.string({ error: "City is required." })),
  state: z.string().trim().default("Delhi NCR"),
  service_line: z.preprocess(
    emptyToUndefined,
    z.enum(serviceLineOptions.map((option) => option.value) as [string, ...string[]], {
      error: "Choose a service line (pick Unknown if you really don't know).",
    })
  ),
  estimated_budget: z.preprocess(emptyToUndefined, z.string().optional()),
  project_size_sqft: z.preprocess((value) => {
    if (value === "" || value === null || value === undefined) {
      return undefined
    }
    return Number(value)
  }, z.number().positive("Project size must be a positive number.").optional()),
  expected_timeline: z.preprocess(emptyToUndefined, z.string().optional()),
  source: z.enum(sourceOptions.map((option) => option.value) as [string, ...string[]]),
  referral_name: z.preprocess(emptyToUndefined, z.string().optional()),
  whatsapp_opted_in: z.boolean(),
  email_opted_in: z.boolean(),
  initial_notes: z.preprocess(emptyToUndefined, z.string().optional()),
}).refine(
  (data) =>
    (data.phone && data.phone.trim().length > 0) ||
    (data.email && data.email.trim().length > 0),
  {
    message: "Please enter at least a phone number or email address",
    path: ["phone"],
  }
)

// Every network step of a submit gets a deadline. Supabase calls can stall
// (auth-token lock after the tab sat in the background, flaky office Wi-Fi)
// and without this the Create Lead button spins — or sits dead — forever.
const STEP_TIMEOUT_MS = 20_000

function withTimeout<T>(promise: PromiseLike<T>, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          new Error(
            `${what} is taking too long. Check your connection and press Create Lead again — your details are still here.`
          )
        ),
      STEP_TIMEOUT_MS
    )
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

const FIELD_LABELS: Record<string, string> = {
  full_name: "Full name",
  phone: "Phone or email",
  email: "Email",
  city: "City",
  service_line: "Service line",
  project_size_sqft: "Project size",
}

type LeadFormValues = z.infer<typeof leadFormSchema>
type LeadFormInput = z.input<typeof leadFormSchema>

const sectionClasses = "rounded-xl border border-[#2A2A3C] bg-[#111118] p-4 md:p-6"
const labelClasses =
  "mb-2 block text-[12px] uppercase tracking-[0.05em] text-[#9090A8]"
const inputClasses =
  "w-full rounded-lg border border-[#3A3A52] bg-[#1F1F2E] px-4 py-3 text-base text-[#F0F0FA] outline-none transition focus:border-[#3B82F6] focus:ring-2 focus:ring-[#3B82F6]/20 md:px-3 md:text-sm"
const selectClasses = inputClasses
const textareaClasses =
  "w-full rounded-lg border border-[#3A3A52] bg-[#1F1F2E] px-4 py-3 text-base text-[#F0F0FA] outline-none transition focus:border-[#3B82F6] focus:ring-2 focus:ring-[#3B82F6]/20 md:px-3 md:text-sm"

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-4 text-[12px] uppercase tracking-[0.12em] text-[#9090A8]">{children}</p>
  )
}

function FieldError({ message }: { message?: string }) {
  return message ? <p className="mt-2 text-xs text-[#F87171]">{message}</p> : null
}

interface LeadFormProps {
  /**
   * If provided, the form calls this instead of navigating to the new
   * lead's detail page. Used when the form is rendered inside a modal.
   */
  onSuccess?: (leadId: string) => void
  /** Starting values, e.g. the number and note for a call Runo logged. */
  initialValues?: NewLeadPrefill | null
}

export function LeadForm({ onSuccess, initialValues }: LeadFormProps = {}) {
  const router = useRouter()
  const isStandalone = !onSuccess
  const { createLead, checkDuplicate, getStageBySlug } = useLeads()
  const { setLeadDrawerId } = useUIStore()
  const [formError, setFormError] = useState<string | null>(null)
  const [duplicateLead, setDuplicateLead] = useState<DuplicateLeadMatch | null>(null)
  const [pendingLeadData, setPendingLeadData] = useState<CreateLeadInput | null>(null)
  // "checking" = session / stage / duplicate look-ups, "saving" = the insert.
  // The button is disabled and shows progress for both.
  const [submitPhase, setSubmitPhase] = useState<"idle" | "checking" | "saving">("idle")
  const isSubmittingLead = submitPhase !== "idle"
  // Synchronous guard: state updates are async, so a fast double-click could
  // otherwise start two submits and create the lead twice.
  const submitLock = useRef(false)
  // The duplicate warning and errors render at the top of the form, but the
  // button is at the bottom — scroll them into view or the click looks dead.
  const alertRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (duplicateLead || formError) {
      alertRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
    }
  }, [duplicateLead, formError])

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<LeadFormInput, unknown, LeadFormValues>({
    resolver: zodResolver(leadFormSchema),
    defaultValues: {
      full_name: "",
      phone: "",
      phone_alt: "",
      email: "",
      designation: "",
      company_name: "",
      company_size: undefined,
      industry: "",
      city: "",
      state: "Delhi NCR",
      service_line: undefined,
      estimated_budget: "",
      project_size_sqft: undefined,
      expected_timeline: "",
      source: "manual_sales",
      referral_name: "",
      // Opt-ins default to ON for manual entry — reps only uncheck them when a
      // lead explicitly opts out, saving a click on every new lead.
      whatsapp_opted_in: true,
      email_opted_in: true,
      initial_notes: "",
      ...initialValues,
    },
  })

  const selectedSource = watch("source")
  const isReferral = selectedSource === "referral"

  const duplicateSummary = useMemo(() => {
    if (!duplicateLead) {
      return null
    }

    const company = duplicateLead.company_name ? ` at ${duplicateLead.company_name}` : ""
    const field = duplicateLead.duplicateField === "email" ? "email" : "phone"
    if (duplicateLead.universe) {
      return `This ${field} is already in the Contact Universe: ${duplicateLead.full_name}${company}. Continue creates the lead and links it to that contact.`
    }
    const stage = duplicateLead.stage?.name ? ` in stage ${duplicateLead.stage.name}` : ""
    return `A lead with this ${field} already exists: ${duplicateLead.full_name}${company}${stage}. Open it instead, or continue creating a new lead anyway?`
  }, [duplicateLead])

  const persistLead = async (data: CreateLeadInput) => {
    setFormError(null)
    setSubmitPhase("saving")

    try {
      const lead = await withTimeout(createLead(data), "Saving the lead")
      // Known contact in the universe → link it, so it shows "In pipeline"
      // there and is never pulled in a second time.
      // The lead already exists at this point, so a slow or failed link must
      // never hold the button or report the create as failed.
      if (duplicateLead?.universe) {
        try {
          const { error: linkError } = await withTimeout(
            createClient()
              .from("universe_contacts")
              .update({ converted_lead_id: lead.id, converted_at: new Date().toISOString(), converted_by: data.created_by })
              .eq("id", duplicateLead.id),
            "Linking the universe contact"
          )
          if (linkError) console.error("Universe link failed:", linkError)
        } catch (linkError) {
          console.error("Universe link failed:", linkError)
        }
      }
      // Fire-and-forget initial scoring (don't block navigation on it)
      fetch("/api/leads/score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lead_id: lead.id }),
      }).catch(() => {
        // scoring failure shouldn't block lead creation UX
      })
      // Fire-and-forget AI categorisation — non-blocking
      // Wrapped in try-catch so it never breaks lead creation
      try {
        fetch("/api/ai/categorise-lead", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lead_id: lead.id }),
        }).catch(() => {
          // Silently ignore — categorisation failure must never
          // affect lead creation
        })
      } catch {
        // Silently ignore
      }
      // Lead-assignment notification is handled by the Supabase DB trigger
      // on the leads table — do not insert it here or it will duplicate.
      toast.success("Lead created successfully")

      if (onSuccess) {
        // Modal path — let the caller decide what to do (close + invalidate).
        onSuccess(lead.id)
      } else {
        // Standalone page path — navigate to the new lead's detail page.
        router.push(`/leads/${lead.id}`)
        router.refresh()
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unable to create lead right now."
      setFormError(message)
      toast.error("Lead not created", { description: message })
    } finally {
      setSubmitPhase("idle")
    }
  }

  // Used by the duplicate banner's Continue button.
  const confirmCreateAnyway = async () => {
    if (!pendingLeadData || submitLock.current) return
    submitLock.current = true
    try {
      await persistLead(pendingLeadData)
    } finally {
      submitLock.current = false
    }
  }

  const onSubmit = async (values: LeadFormValues) => {
    if (submitLock.current) return
    submitLock.current = true
    setFormError(null)
    setDuplicateLead(null)
    setPendingLeadData(null)
    setSubmitPhase("checking")

    try {
      // Resolve user from the shared cache (no auth-token lock races)
      const user = await withTimeout(getCachedUser(), "Checking your login")
      if (!user) {
        setFormError("Your session has expired. Please sign in again.")
        return
      }

      const stage = await withTimeout(getStageBySlug("new_lead"), "Loading the pipeline")
      if (!stage) {
        setFormError("The default New Lead stage could not be found.")
        return
      }

      const leadPayload: CreateLeadInput = {
        ...values,
        referral_name: values.source === "referral" ? values.referral_name : undefined,
        stage_id: stage.id,
        created_by: user.id,
        assigned_to: user.id,
      }

      const duplicate = await withTimeout(
        checkDuplicate(values.phone, values.email),
        "Checking for duplicates"
      )
      if (duplicate) {
        setDuplicateLead(duplicate)
        setPendingLeadData(leadPayload)
        toast.warning("Possible duplicate — see the message at the top of the form.")
        return
      }

      await persistLead(leadPayload)
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unable to validate this lead right now."
      setFormError(message)
      toast.error("Lead not created", { description: message })
    } finally {
      setSubmitPhase((phase) => (phase === "checking" ? "idle" : phase))
      submitLock.current = false
    }
  }

  // Validation failed. React Hook Form focuses the first bad field, but on a
  // long form that can be off-screen — name the fields so nothing looks stuck.
  const onInvalid = (fieldErrors: Record<string, unknown>) => {
    const names = Object.keys(fieldErrors).map((key) => FIELD_LABELS[key] ?? key)
    toast.error(names.length ? `Please fix: ${names.join(", ")}` : "Please fix the highlighted fields.")
  }

  return (
    <div className={cn("mx-auto max-w-5xl", isStandalone ? "pb-28 md:pb-0" : "")}>
      {isStandalone ? (
        <div className="sticky top-0 z-10 flex items-center gap-3 border-b border-[#2A2A3C] bg-[#0A0A0F] px-4 py-3 md:static md:mb-8 md:block md:border-b-0 md:bg-transparent md:px-6 md:py-8 lg:px-8">
          <button
            type="button"
            onClick={() => router.back()}
            className="rounded-lg bg-[#1A1A24] p-2 text-[#9090A8] md:hidden"
            aria-label="Go back"
          >
            <ArrowLeft className="size-4" />
          </button>
          <div>
            <h1 className="text-base font-bold text-[#F0F0FA] md:font-heading md:text-4xl md:font-semibold md:tracking-tight">
              Add New Lead
            </h1>
            <p className="mt-2 hidden text-sm text-[#9090A8] md:block">
              Add a lead manually to start tracking it in the pipeline.
            </p>
          </div>
        </div>
      ) : null}

      <form
        onSubmit={handleSubmit(onSubmit, onInvalid)}
        className={cn("space-y-4 px-4 py-4 md:space-y-6 md:px-6 lg:px-8", onSuccess && "px-0 py-0")}
      >
        <div ref={alertRef} className="scroll-mt-4" />
        {duplicateSummary ? (
          <div className="rounded-xl border border-[#7C4A15] bg-[#2A1B0D] p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-[#F59E0B]" />
              <div className="flex-1">
                <p className="text-sm text-[#F0F0FA]">{duplicateSummary}</p>
                <div className="mt-4 flex flex-col gap-3 sm:flex-row">
                  <button
                    type="button"
                    onClick={() => {
                      setDuplicateLead(null)
                      setPendingLeadData(null)
                    }}
                    className="inline-flex h-10 items-center justify-center rounded-lg border border-[#3A3A52] bg-[#1F1F2E] px-4 text-sm text-[#F0F0FA] transition hover:bg-[#1A1A24]"
                  >
                    Cancel
                  </button>
                  {duplicateLead && !duplicateLead.universe ? (
                    <button
                      type="button"
                      onClick={() => {
                        setLeadDrawerId(duplicateLead.id)
                        onSuccess?.(duplicateLead.id)
                      }}
                      className="inline-flex h-10 items-center justify-center rounded-lg border border-[#3B82F6]/50 bg-[#1E3A5F] px-4 text-sm text-[#93C5FD] transition hover:bg-[#1E3A5F]/80"
                    >
                      Open existing lead
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={confirmCreateAnyway}
                    disabled={!pendingLeadData || isSubmittingLead}
                    className="inline-flex h-10 items-center justify-center rounded-lg bg-[#3B82F6] px-4 text-sm font-medium text-white transition hover:bg-[#2563EB] disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    {isSubmittingLead ? (
                      <>
                        <Loader2 className="mr-2 size-4 animate-spin" />
                        Creating...
                      </>
                    ) : (
                      "Continue"
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {formError ? (
          <div className="rounded-xl border border-[#7F1D1D] bg-[#2A1215] px-4 py-3 text-sm text-[#F87171]">
            {formError}
          </div>
        ) : null}

        <section className={sectionClasses}>
          <SectionHeading>Section 1 — Contact Info</SectionHeading>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className={labelClasses}>Full Name</label>
              <input {...register("full_name")} className={inputClasses} />
              <FieldError message={errors.full_name?.message} />
            </div>
            <div>
              <label className={labelClasses}>Phone or Email required</label>
              <input
                {...register("phone")}
                className={inputClasses}
                placeholder="9876543210 (optional if email provided)"
              />
              <p className="mt-2 text-xs text-[#9090A8]">
                At least one of phone or email is required
              </p>
              <FieldError message={errors.phone?.message} />
            </div>
            <div>
              <label className={labelClasses}>Alternate Phone</label>
              <input {...register("phone_alt")} className={inputClasses} />
              <FieldError message={errors.phone_alt?.message} />
            </div>
            <div>
              <label className={labelClasses}>Email</label>
              <input type="email" {...register("email")} className={inputClasses} />
              <FieldError message={errors.email?.message} />
            </div>
            <div className="md:col-span-2">
              <label className={labelClasses}>Designation</label>
              <input {...register("designation")} className={inputClasses} />
              <FieldError message={errors.designation?.message} />
            </div>
          </div>
        </section>

        <section className={sectionClasses}>
          <SectionHeading>Section 2 — Company Info</SectionHeading>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className={labelClasses}>Company Name</label>
              <input {...register("company_name")} className={inputClasses} />
              <FieldError message={errors.company_name?.message} />
            </div>
            <div>
              <label className={labelClasses}>Company Size</label>
              <select {...register("company_size")} className={selectClasses} defaultValue="">
                <option value="">Select company size</option>
                {companySizeOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
              <FieldError message={errors.company_size?.message} />
            </div>
            <div className="md:col-span-2">
              <label className={labelClasses}>Industry</label>
              <input {...register("industry")} className={inputClasses} />
              <FieldError message={errors.industry?.message} />
            </div>
          </div>
        </section>

        <section className={sectionClasses}>
          <SectionHeading>Section 3 — Location</SectionHeading>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className={labelClasses}>City *</label>
              <input {...register("city")} className={inputClasses} />
              <FieldError message={errors.city?.message} />
            </div>
            <div>
              <label className={labelClasses}>State</label>
              <input {...register("state")} className={inputClasses} />
              <FieldError message={errors.state?.message} />
            </div>
          </div>
        </section>

        <section className={sectionClasses}>
          <SectionHeading>Section 4 — Service Interest</SectionHeading>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className={labelClasses}>Service Line *</label>
              <select {...register("service_line")} className={selectClasses} defaultValue="">
                <option value="">Select service line</option>
                {serviceLineOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <FieldError message={errors.service_line?.message} />
            </div>
            <div>
              <label className={labelClasses}>Estimated Budget</label>
              <input
                {...register("estimated_budget")}
                className={inputClasses}
                placeholder="e.g. ₹50L–₹1Cr"
              />
              <FieldError message={errors.estimated_budget?.message} />
            </div>
            <div>
              <label className={labelClasses}>Project Size (sqft)</label>
              <input
                type="number"
                {...register("project_size_sqft")}
                className={inputClasses}
              />
              <FieldError message={errors.project_size_sqft?.message} />
            </div>
            <div>
              <label className={labelClasses}>Expected Timeline</label>
              <input
                {...register("expected_timeline")}
                className={inputClasses}
                placeholder="e.g. Q3 2025"
              />
              <FieldError message={errors.expected_timeline?.message} />
            </div>
          </div>
        </section>

        <section className={sectionClasses}>
          <SectionHeading>Section 5 — Source & Notes</SectionHeading>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className={labelClasses}>Source</label>
              <select {...register("source")} className={selectClasses}>
                {sourceOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <FieldError message={errors.source?.message} />
            </div>

            {isReferral ? (
              <div>
                <label className={labelClasses}>Referral Name</label>
                <input {...register("referral_name")} className={inputClasses} />
                <FieldError message={errors.referral_name?.message} />
              </div>
            ) : (
              <div />
            )}

            <div className="space-y-2 md:col-span-2">
              <p className="text-[11px] text-[#9090A8]">
                Consent is on by default — uncheck if the lead has opted out.
              </p>
              <label className="flex items-center gap-3 rounded-lg border border-[#3A3A52] bg-[#1F1F2E] px-3 py-3 text-sm text-[#F0F0FA]">
                <input
                  type="checkbox"
                  {...register("whatsapp_opted_in")}
                  className="size-4 rounded border-[#3A3A52] bg-[#1F1F2E] accent-[#3B82F6]"
                />
                <span>Lead has consented to WhatsApp messages</span>
              </label>
              <label className="flex items-center gap-3 rounded-lg border border-[#3A3A52] bg-[#1F1F2E] px-3 py-3 text-sm text-[#F0F0FA]">
                <input
                  type="checkbox"
                  {...register("email_opted_in")}
                  className="size-4 rounded border-[#3A3A52] bg-[#1F1F2E] accent-[#3B82F6]"
                />
                <span>Lead has consented to email messages</span>
              </label>
            </div>

            <div className="md:col-span-2">
              <label className={labelClasses}>Initial Notes</label>
              <textarea
                {...register("initial_notes")}
                rows={4}
                className={textareaClasses}
              />
              <FieldError message={errors.initial_notes?.message} />
            </div>
          </div>
        </section>

        <div
          className={cn(
            "flex justify-stretch sm:justify-end",
            isStandalone &&
              "fixed bottom-0 left-0 right-0 z-20 border-t border-[#2A2A3C] bg-[#0A0A0F] p-4 md:relative md:border-0 md:bg-transparent md:p-0"
          )}
        >
          <button
            type="submit"
            disabled={isSubmittingLead}
            className="inline-flex w-full items-center justify-center rounded-xl bg-[#3B82F6] px-5 py-3.5 text-base font-semibold text-white transition hover:bg-[#2563EB] disabled:cursor-not-allowed disabled:opacity-70 md:w-auto md:rounded-lg md:py-2.5 md:text-sm"
          >
            {isSubmittingLead ? (
              <>
                <Loader2 className="mr-2 size-4 animate-spin" />
                {submitPhase === "checking" ? "Checking duplicates..." : "Creating lead..."}
              </>
            ) : (
              "Create Lead"
            )}
          </button>
        </div>
      </form>
    </div>
  )
}
