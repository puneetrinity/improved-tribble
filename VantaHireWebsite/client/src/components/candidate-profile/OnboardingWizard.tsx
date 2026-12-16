// Guided first-run setup (ealana spark), in four screens: start → "Is this you?" (from the
// professional-profile lookup, or their own LinkedIn link) → optional résumé → one review screen
// that publishes (OnboardingReview). The candidate mostly checks what we found instead of typing.
// Pay, deal-breakers, stories about their work and the rest are optional and live in the portal.
// Everything is private until they publish.
import { TetrisOrb } from "@/components/ui/tetris-orb";
import Orb from "@/components/ui/orb";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowLeft, ArrowRight, Briefcase, Check, ClipboardCheck, FileText, Search, UserRound, MapPin, Sparkles, Trash2, UserRoundCheck, UserRoundX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { ProfileApiError, SECTIONS_FOR, sectionValue, type ManualProfile, type Preferences, type SparkSection } from "@/lib/candidate-profile-api";
import { manualProfileSchema } from "@shared/candidate-profile";
import { FileDropzone } from "@/components/ui/file-dropzone";
import { DEFAULT_PREFERENCES } from "./PreferencesForm";
import { EMPTY_PROFILE } from "./ProfessionalDetailsForm";
import { ResumeReadError, ResumeReadStatus, resumeRequestCopy, type ResumeRead } from "./SourceReview";
import { CandidatePhoto, groupByEmployer, duration } from "./ProfileOverview";
import type { ExclusionRule, Op } from "./SparkAssist";
import { OnboardingReview } from "./OnboardingReview";
import { planResumeMerge, type Conflict, type Decisions, type ResumeBasic, type Wording } from "./resume-merge";
import { answeredSections, effectivePreferences, visaCountries, type Chosen, type VisaAnswer } from "./review-rules";
import { STILL_WORKING, useSlowAfter } from "./SparkStates";

export type ImportedProfile = { profile: ManualProfile; source: "professional_profile" | "resume" };
/** Where a résumé proposal came from: the owned résumé version and the extraction run. */
export type ResumeSource = { resumeVersionId: string; extractionVersion: string };
/** What résumé extraction proposes (S2B). Every item has a stable id, its source and the quoted
 * evidence. New roles are always new rows (never merged into a similar employer name); edits to
 * an existing role name its exact row. Conflicts are shown side by side for the candidate to pick. */
export type ResumeItem = { id: string; source: ResumeSource; evidence: string } & (
  | { kind: "employment"; employer: string; title: string; start: string | null; end: string | null; current: boolean; description?: string | undefined }
  | { kind: "responsibility"; rowId: string; employer: string; title: string; text: string }
  | { kind: "education"; institution: string; qualification: string; start: string | null; end: string | null }
  | { kind: "skill"; value: string }
  | { kind: "project"; value: string; description?: string | undefined; start?: string | null; end?: string | null; current?: boolean }
  | { kind: "location"; city: string; countryCode: string; displayCountry: string }
  | { kind: "conflict"; rowId: string; employer: string; title: string; field: "start" | "end"; profileValue: string; resumeValue: string });
/** Shown when suggestions were found but none matched the résumé text. */
export const RESUME_UNMATCHED_COPY = "We found details in your résumé but couldn’t match them reliably to its text, so nothing was added. You can add them in the next steps.";
/** Shown when the résumé reader's output could not be read at all. */
export const RESUME_UNREADABLE_COPY = "We couldn’t read suggestions from your résumé this time, so nothing was added. You can add your details in the next steps.";

/** `unmatched`: suggestions came back but none could be checked against the résumé text. */
const emptyKind = (x: { unmatched?: boolean | undefined; unreadable?: boolean | undefined }) => x.unreadable ? "unreadable" as const : x.unmatched ? "unmatched" as const : "none" as const;

export type ResumeExtraction = { resumeVersionId: string; items: ResumeItem[]; unmatched?: boolean | undefined; unreadable?: boolean | undefined; rereadCommandId?: string | undefined;
  /** A name, headline or LinkedIn link the résumé states, used only where the profile has none. */
  basics?: ResumeBasic[] | undefined };
export type PrefField = "roles" | "where" | "how" | "pay";
/** What onboarding saves, privately and versioned. */
export type SaveEvent =
  | { kind: "profile_draft"; profile: ManualProfile }
  /** Exactly these sections, as they stand on the review screen. */
  | { kind: "preference_sections"; preferences: Preferences; sections: SparkSection[] }
  | { kind: "work_authorisation"; entries: { countryCode: string; status: VisaAnswer }[] };
export type SaveResult = { profileVersion?: string; preferencesVersion?: string };
/** Every save is a command with its own idempotency key. A retry after a timeout re-sends the SAME
 * command and key (the client checks its status first), so it can never create a second edit. */
export type SaveCommand = SaveEvent & { idempotencyKey: string };
/** Final confirmation: records exactly which saved versions the candidate reviewed and agreed to. */
export type ConfirmCommand = { idempotencyKey: string; profileVersion: string; preferencesVersion: string; consentVersion: string };
type Props = {
  firstName: string;
  /** Result of the background profile lookup; null while running, "none" if nothing usable was found. */
  imported: ImportedProfile | null | "none";
  onSave: (command: SaveCommand) => Promise<SaveResult>;
  /** Sends the confirmation command for the reviewed versions; resolves when it's recorded. */
  onConfirm: (command: ConfirmCommand) => Promise<void>;
  /** The consent text version the candidate agreed to at sign-up. */
  consentVersion: string;
  /** Whether recruiter search is actually live; copy never promises it early. */
  discovery: "ready" | "not_ready";
  /** Second and last paid lookup, by LinkedIn link: only when the first found nothing or the wrong person. */
  lookupByLinkedin?: ((url: string) => Promise<ImportedProfile | "none" | "unconfirmed">) | undefined;
  /** The first lookup ended without a settled answer ("unconfirmed") or couldn't be reached
   * ("failed", with a retry of the same request). Never shown as "not found". */
  lookupIssue?: { kind: "unconfirmed" | "failed"; retry?: (() => void) | undefined } | null | undefined;
  /** Whether the server allows the LinkedIn lookup. Without it the link is still asked for and kept. */
  linkedinAllowed?: boolean | undefined;
  /** Résumé reading; the step shows only when both are given. Accepting applies the choices to the
   * server's private draft and returns it. */
  readResume?: ((file: File, rows: { id: string; employer: string; title: string }[]) => Promise<ResumeExtraction>) | undefined;
  acceptResume?: ((resumeVersionId: string, decisions: Decisions, edits: Record<string, string>) => Promise<ManualProfile>) | undefined;
  /** The candidate pressed Try again on a failed reading. */
  retryResume?: ((commandId: string) => Promise<ResumeExtraction>) | undefined;
  /** Returning: a résumé that was read but not yet used (null when there's none). */
  pendingResume?: (() => Promise<ResumeExtraction | null>) | undefined;
  /** "Yes, this is me" accepts the lookup's suggestions on the server and returns its draft. */
  acceptLookup?: (() => Promise<ManualProfile>) | undefined;
  /** "Not me" is recorded on the server, which is what allows the LinkedIn lookup. */
  rejectLookup?: (() => Promise<boolean | void>) | undefined;
  /** A returning candidate's saved draft. With a profile already in it, they go straight to the review. */
  saved?: { profile: ManualProfile; preferences: Preferences | null; answered: PrefField[]; authorisation: { countryCode: string; status: VisaAnswer }[] } | undefined;
  /** The session's acknowledged versions, read after a server step outside the save queue
   * (accepting or rejecting suggestions) so a confirm right after it matches what's saved. */
  serverVersions?: (() => { profile: string; preferences: string }) | undefined;
  /** The server's current draft versions, so the first confirm matches what's saved. */
  initialVersions?: { profile: string; preferences: string } | undefined;
  /** Called once when the candidate presses "Let's start". The paid lookup starts here, never on
   * page load, so nobody is looked up before they begin. */
  onStart?: (() => void) | undefined;
};

/** linkedin.com/in/<handle>, with or without https:// and www. Returns the normalised URL or null. */
export function normaliseLinkedin(raw: string): string | null {
  const m = raw.trim().match(/^(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([A-Za-z0-9\-_%]{3,100})\/?(?:[?#].*)?$/i);
  return m ? `https://www.linkedin.com/in/${m[1]}` : null;
}
/** Apply confirmed AI operations to preferences (search changes and deal-breakers). */
export function applyPrefOps(p: Preferences, ops: Op[]): Preferences {
  let q = p;
  for (const o of ops) {
    if (o.op === "add_place") q = { ...q, locations: { mode: "specific", places: [...(q.locations.mode === "specific" ? q.locations.places : []).filter(x => x.city !== o.city), { city: o.city, countryCode: o.countryCode }] } };
    if (o.op === "relocation") q = { ...q, relocation: { mode: o.mode, destinations: o.city && o.countryCode ? [...q.relocation.destinations.filter(d => d.city !== o.city), { city: o.city, countryCode: o.countryCode }] : q.relocation.destinations } };
    if (o.op === "add_role" && !q.desiredRoles.includes(o.role)) q = { ...q, desiredRoles: [...q.desiredRoles, o.role].slice(0, 10) };
    if (o.op === "seniority") q = { ...q, preferredSeniority: o.values };
    if (o.op === "arrangements") q = { ...q, workArrangements: o.values, remoteRegions: o.values.includes("remote") ? (q.remoteRegions ?? { mode: "worldwide" }) : null };
    if (o.op === "pay_minimum" && q.compensation.mode === "target") q = { ...q, compensation: { ...q.compensation, hardMinimum: Number(o.amount).toFixed(2) } };
  }
  return q;
}
const RESUME_KIND: Record<ResumeItem["kind"], string> = { employment: "New role", responsibility: "What you did", education: "Education", skill: "Skill", project: "Project", location: "Current location", conflict: "Date" };
function resumeLabel(it: ResumeItem): string {
  switch (it.kind) {
    case "employment": return `${it.title} at ${it.employer} · ${it.start ? `${it.start} – ${it.current ? "Present" : it.end ?? ""}` : NO_DATES}`;
    case "responsibility": return `${it.title} at ${it.employer}: ${it.text}`;
    case "education": return `${it.qualification}, ${it.institution} · ${it.start ? `${it.start} – ${it.end ?? ""}` : NO_DATES}`;
    case "location": return `${it.city}, ${it.displayCountry}`;
    case "conflict": return "";
    default: return it.value;
  }
}
/** Only free text is edited inline; structured items are kept or removed, then edited on the profile. */
function editable(it: ResumeItem): string | null { return it.kind === "skill" || it.kind === "project" ? it.value : it.kind === "responsibility" ? it.text : null; }

type Choice = Record<string, "keep" | "remove" | "profile" | "resume">;
/** The résumé suggestions to keep, edit or remove. Shared by the wizard and My profile. */
/** Shown on a résumé job/education row whose dates we could not confirm; the candidate adds them. */
export const NO_DATES = "dates not confirmed, add them in your profile";

export function ResumeReviewList({ items, choice, setChoice, edits, setEdits }: { items: ResumeItem[];
  choice: Choice; setChoice: React.Dispatch<React.SetStateAction<Choice>>;
  edits: Record<string, string>; setEdits: React.Dispatch<React.SetStateAction<Record<string, string>>> }) {
  return (
    <ul className="space-y-3">
      {items.map(it => it.kind === "conflict" ? (
        <li key={it.id} className="space-y-3 rounded-xl border border-amber-300 bg-amber-50/60 p-4">
          <p className="text-sm font-medium text-foreground">{it.title} at {it.employer}: {it.field === "start" ? "start" : "end"} date doesn't match</p>
          <p className="text-xs text-muted-foreground">From your résumé: <q className="italic">{it.evidence}</q></p>
          <div className="grid gap-2 sm:grid-cols-2">
            {(["profile", "resume"] as const).map(src => (
              <button key={src} type="button" aria-pressed={choice[it.id] === src} onClick={() => setChoice(c => ({ ...c, [it.id]: src }))}
                className={cn("min-h-11 cursor-pointer rounded-lg border p-3 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  choice[it.id] === src ? "border-primary bg-background ring-1 ring-primary" : "border-border bg-background hover:bg-muted")}>
                <span className="block text-xs text-muted-foreground">{src === "profile" ? "Professional profile" : "Your résumé"}</span>
                <span className="font-medium text-foreground">{src === "profile" ? it.profileValue : it.resumeValue}</span>
              </button>
            ))}
          </div>
        </li>
      ) : (
        <li key={it.id} className={cn("flex flex-wrap items-start gap-3 rounded-xl border border-border bg-card p-4", choice[it.id] === "remove" && "opacity-60")}>
          <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 flex-1 basis-48">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">{RESUME_KIND[it.kind]}</p>
            {edits[it.id] !== undefined
              ? <Input aria-label={`Edit ${RESUME_KIND[it.kind].toLowerCase()}`} value={edits[it.id]} onChange={e => setEdits(m => ({ ...m, [it.id]: e.target.value }))} className="mt-1 min-h-11" />
              : <p className={cn("break-words text-sm text-foreground", choice[it.id] === "remove" && "line-through")}>{resumeLabel(it)}</p>}
            <p className="mt-1 text-xs text-muted-foreground">From your résumé: <q className="italic">{it.evidence}</q></p>
          </div>
          {choice[it.id] === "remove"
            ? <Button type="button" variant="ghost" className="ml-auto min-h-11 cursor-pointer" onClick={() => setChoice(c => ({ ...c, [it.id]: "keep" }))}>Keep it</Button>
            : <div className="ml-auto flex gap-1">
                {edits[it.id] === undefined && editable(it) !== null && <Button type="button" variant="ghost" className="min-h-11 cursor-pointer" onClick={() => setEdits(m => ({ ...m, [it.id]: editable(it)! }))}>Edit</Button>}
                <Button type="button" variant="ghost" className="min-h-11 cursor-pointer gap-1" onClick={() => setChoice(c => ({ ...c, [it.id]: "remove" }))}><Trash2 className="h-4 w-4" aria-hidden />Remove</Button>
              </div>}
        </li>
      ))}
    </ul>
  );
}
const sortedRows = (p: ManualProfile) => [...p.employment].sort((a, b) => (b.current ? "9999" : b.start?.value ?? "").localeCompare(a.current ? "9999" : a.start?.value ?? ""))
  .map(r => ({ id: r.id, employer: r.employer, title: r.title }));

/** Anything in the draft that came from the candidate or an accepted lookup. Their own link counts:
 * coming back after pasting it must not start the paid lookups again. */
export function hasProfileContent(p: ManualProfile): boolean {
  return !!(p.displayName || p.headline || p.linkedinUrl || p.currentLocation || p.skills?.length || p.employment?.length || p.education?.length);
}
type StepKey = "welcome" | "match" | "resume" | "review";
/** Quiet saving while they read the review screen waits for a pause in their changes. */
export const AUTOSAVE_AFTER_MS = 1500;
const KEPT_LINK = "We've kept your LinkedIn link, but couldn't find more from it.";

export function OnboardingWizard({ firstName, imported: firstLookup, onSave, onConfirm, consentVersion, discovery, lookupByLinkedin, lookupIssue, linkedinAllowed, readResume, acceptResume, retryResume, pendingResume, acceptLookup, rejectLookup, saved, serverVersions, initialVersions, onStart }: Props) {
  const resumeOn = !!readResume && !!acceptResume;
  const resuming = !!saved && hasProfileContent(saved.profile);
  const [key, setKey] = useState<StepKey>(resuming ? "review" : "welcome");
  const [notice, setNotice] = useState<string | null>(null);

  // ── Who they are: the email lookup, then at most one more by their own link ──
  const [match, setMatch] = useState<"pending" | "yes" | "no">(resuming ? "yes" : "pending");
  const [byLink, setByLink] = useState<{ phase: "idle" | "looking" | "failed" | "done"; result: ImportedProfile | "none" | null }>({ phase: "idle", result: null });
  const imported = byLink.phase === "looking" ? null : byLink.result ?? firstLookup;
  const found = imported && imported !== "none" && match !== "no" ? imported.profile : null;
  const [linkedinOk, setLinkedinOk] = useState(linkedinAllowed ?? true);
  useEffect(() => { if (linkedinAllowed !== undefined) setLinkedinOk(linkedinAllowed); }, [linkedinAllowed]);
  const canLookup = !!lookupByLinkedin && linkedinOk && !lookupIssue && byLink.phase !== "done";
  const [link, setLink] = useState(saved?.profile.linkedinUrl ?? "");
  const [linkError, setLinkError] = useState<string | null>(null);
  const looking = imported === null && match !== "no";
  const slowLookup = useSlowAfter(key === "match" && looking);

  // ── Their answers ──
  const [profile, setProfile] = useState<ManualProfile>(saved?.profile ?? EMPTY_PROFILE);
  const [ownPrefs, setOwnPrefs] = useState<Preferences>(saved?.preferences ?? DEFAULT_PREFERENCES);
  const [chosen, setChosen] = useState<Chosen>({ roles: !!saved?.answered.includes("roles"), where: !!saved?.answered.includes("where") && !!saved?.answered.includes("how"), type: !!saved?.answered.includes("how") });
  const prefs = useMemo(() => effectivePreferences(profile, ownPrefs, chosen), [profile, ownPrefs, chosen]);
  const [visa, setVisa] = useState<Record<string, VisaAnswer>>(Object.fromEntries((saved?.authorisation ?? []).map(a => [a.countryCode, a.status])));
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [wording, setWording] = useState<Wording[]>([]);
  const [fromResume, setFromResume] = useState<ReadonlySet<string>>(new Set());

  // ── Saving ──
  // One queue, sent in order; a failed command is sent again as it was (same key) before anything new.
  const [status, setStatus] = useState<SaveState>("idle");
  const busy = status === "saving";
  const working = useRef(false); // a step the candidate is waiting for; quiet saves stay out of its way
  const versions = useRef(initialVersions ?? { profile: "p0", preferences: "q0" });
  const queue = useRef<SaveCommand[]>([]);
  const sending = useRef<Promise<void> | null>(null);
  const confirmation = useRef<ConfirmCommand | null>(null);
  const again = useRef<() => void>(() => undefined);
  // What the server is known to hold, so only real changes are sent.
  const [firstSaved] = useState(() => ({ profile: JSON.stringify(saved?.profile ?? EMPTY_PROFILE), visa: JSON.stringify(saved?.authorisation ?? []),
    sections: new Map<SparkSection, string>(saved?.preferences ? saved.answered.flatMap(f => SECTIONS_FOR[f]).map(s => [s, JSON.stringify(sectionValue(s, saved.preferences!))]) : []) }));
  const held = useRef(firstSaved);
  const now = useRef({ profile, prefs, visa });
  now.current = { profile, prefs, visa };

  const flush = useCallback((): Promise<void> => {
    sending.current ??= (async () => {
      while (queue.current.length) {
        const c = queue.current[0]!, r = await onSaveRef.current(c);
        versions.current = { profile: r.profileVersion ?? versions.current.profile, preferences: r.preferencesVersion ?? versions.current.preferences };
        if (c.kind === "profile_draft") held.current.profile = JSON.stringify(c.profile);
        if (c.kind === "work_authorisation") held.current.visa = JSON.stringify(c.entries);
        if (c.kind === "preference_sections") for (const s of c.sections) held.current.sections.set(s, JSON.stringify(sectionValue(s, c.preferences)));
        queue.current = queue.current.slice(1);
      }
    })().finally(() => { sending.current = null; });
    return sending.current;
  }, []);
  const onSaveRef = useRef(onSave); onSaveRef.current = onSave;
  /** Send what changed. Throws when a save fails; nothing on screen is lost. */
  const save = useCallback(async (scope: "profile" | "all", quiet = false) => {
    await flush();
    if (quiet && working.current) return;
    const { profile: p, prefs: q, visa: v } = now.current, events: SaveEvent[] = [];
    if (JSON.stringify(p) !== held.current.profile && manualProfileSchema.safeParse(p).success) events.push({ kind: "profile_draft", profile: p });
    if (scope === "all") {
      const ready: Partial<Record<SparkSection, boolean>> = { roles: !!q.desiredRoles.length, arrangement: !!q.workArrangements.length, employment_types: !!q.employmentTypes.length };
      const sections = answeredSections.filter(s => ready[s] !== false && JSON.stringify(sectionValue(s, q)) !== held.current.sections.get(s));
      if (sections.length) events.push({ kind: "preference_sections", preferences: q, sections });
      const countries = visaCountries(p, q), entries = countries.filter(c => v[c]).map(c => ({ countryCode: c, status: v[c]! }));
      if (entries.length === countries.length && JSON.stringify(entries) !== held.current.visa) events.push({ kind: "work_authorisation", entries });
    }
    if (!events.length) return;
    confirmation.current = null; // the versions they're agreeing to are about to change
    queue.current = [...queue.current, ...events.map(e => ({ ...e, idempotencyKey: crypto.randomUUID() }))];
    await flush();
  }, [flush]);
  useEffect(() => {
    if (key === "welcome" || busy) return;
    const t = setTimeout(() => { if (!working.current) void save(key === "review" && now.current.profile.currentLocation ? "all" : "profile", true).catch(() => undefined); }, AUTOSAVE_AFTER_MS);
    return () => clearTimeout(t);
  }, [profile, prefs, visa, key, busy, save]);

  /** Something the candidate is waiting for: what they've entered is saved first, then the work. */
  async function step(work: () => Promise<void>, retry: () => void, scope: "profile" | "all" = "profile") {
    if (working.current) return;
    working.current = true; again.current = retry; setStatus("saving");
    try { await save(scope); await work(); setStatus("idle"); }
    catch (e) { setStatus(e instanceof ProfileApiError && ["stale_edit", "confirmation_conflict"].includes(e.code ?? "") ? "conflict" : e instanceof ProfileApiError && e.code === "incomplete_profile" ? "incomplete" : "failed"); }
    finally { working.current = false; }
  }
  /** The server applied something itself: its draft and versions are the new starting point. */
  function serverDraft(p: ManualProfile) { held.current.profile = JSON.stringify(p); if (serverVersions) versions.current = serverVersions(); confirmation.current = null; }

  const afterMatch = () => setKey(resumeOn ? "resume" : "review");
  function acceptFound() {
    void step(async () => { let p = found!; if (acceptLookup) { p = await acceptLookup(); serverDraft(p); } setProfile(p); setMatch("yes"); afterMatch(); }, acceptFound);
  }
  function notMe() {
    void step(async () => {
      if (rejectLookup) { const ok = await rejectLookup(); if (typeof ok === "boolean") setLinkedinOk(ok); if (serverVersions) versions.current = serverVersions(); }
      setProfile(p => ({ ...p, linkedinUrl: null })); setLink(""); setMatch("no");
    }, notMe);
  }
  async function submitLink() {
    const url = normaliseLinkedin(link);
    if (!url) { setLinkError("Enter your LinkedIn profile link, for example linkedin.com/in/your-name"); return; }
    // Kept whatever the lookup says: it's how recruiters and assistants know it's them.
    setProfile(p => ({ ...p, linkedinUrl: url }));
    if (!canLookup) return afterMatch();
    setByLink({ phase: "looking", result: null }); setMatch("pending");
    let r: ImportedProfile | "none" | "unconfirmed";
    // Try again asks about the same request (same link, same key), never a new purchase.
    try { r = await lookupByLinkedin!(url); } catch { setByLink({ phase: "failed", result: "none" }); return; }
    setByLink({ phase: "done", result: r === "unconfirmed" ? "none" : r });
    if (r === "none" || r === "unconfirmed") { setNotice(KEPT_LINK); if (atMatch.current) afterMatch(); }
  }
  const atMatch = useRef(false); atMatch.current = key === "match";

  // ── Résumé ──
  const [file, setFile] = useState<File | null>(null);
  const [reading, setReading] = useState<"idle" | "reading" | ResumeExtraction | { failure: ResumeRead }>("idle");
  const read = typeof reading === "object" && "items" in reading ? reading : null;
  const generation = useRef(0);
  const used = useRef<string | null>(null);
  useEffect(() => () => { generation.current++; }, []);
  async function load(work: () => Promise<ResumeExtraction>) {
    const g = ++generation.current; setReading("reading");
    try { const x = await work(); if (g === generation.current) setReading(x); }
    // An unexpected error is a failed read (with its retry card), never "nothing new".
    catch (e) { if (g === generation.current) setReading({ failure: e instanceof ResumeReadError ? e.read : { kind: "error", message: resumeRequestCopy(e) } }); }
  }
  function chooseFile(f: File | null) { generation.current++; setFile(f); setReading("idle"); if (f) void load(() => readResume!(f, sortedRows(profile))); }
  useEffect(() => {
    if (!resumeOn || !pendingResume) return;
    let live = true; const g = generation.current;
    pendingResume().then(x => { if (live && g === generation.current && x) { setReading(x); setKey("resume"); } }, () => undefined);
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** Put what the résumé adds on the profile; the candidate checks it all on the review screen. */
  function applyResume() {
    if (!read || used.current === read.resumeVersionId) { setKey("review"); return; }
    void step(async () => {
      const before = now.current.profile, plan = planResumeMerge(before, read.items, read.basics);
      const p = await acceptResume!(read.resumeVersionId, plan.decisions, {});
      serverDraft(p); used.current = read.resumeVersionId;
      const had = new Set([...before.employment, ...before.education, ...before.projects].map(r => r.id));
      setFromResume(s => new Set([...s, ...[...p.employment, ...p.education, ...p.projects].map(r => r.id).filter(id => !had.has(id))]));
      setProfile(plan.fill(p)); setConflicts(plan.conflicts); setWording(plan.wording); setNotice(null); setKey("review");
    }, applyResume);
  }

  function publish() {
    void step(async () => {
      // Built once from the versions the server acknowledged; a retry re-sends exactly this.
      confirmation.current ??= { idempotencyKey: crypto.randomUUID(), profileVersion: versions.current.profile, preferencesVersion: versions.current.preferences, consentVersion };
      await onConfirm(confirmation.current);
    }, publish, "all");
  }
  // Leaving with changes the quiet save hasn't sent yet: let the browser ask.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (queue.current.length || conflicts.length || (key === "review" && JSON.stringify(now.current.profile) !== held.current.profile)) e.preventDefault(); };
    window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
  }, [key, conflicts.length]);
  // Each new screen starts at its heading, for the eye and for screen readers.
  const heading = useRef<HTMLHeadingElement>(null), shown = useRef(key);
  useEffect(() => { if (shown.current !== key) { shown.current = key; heading.current?.focus(); } }, [key]);

  const sections = resumeOn ? SECTIONS : SECTIONS.filter(s => s.label !== "Résumé");
  const active = key === "review" ? sections.length - 1 : key === "resume" ? 1 : 0;
  const note = <SaveNote state={status} publishing={key === "review"} onRetry={() => again.current()} />;
  const back = key === "review" && resumeOn ? () => setKey("resume") : (key === "review" || key === "resume") && match !== "yes" ? () => setKey("match") : undefined;
  return (
    <div className="mx-auto w-full max-w-3xl">
      <StepBar sections={sections} active={active} locked={busy} backTo={i => key === "review" && resumeOn && i === 1 ? () => setKey("resume") : undefined} />
      <div className="mt-8">
        {key === "welcome" && (
          <Question headingRef={heading} title={`Hi ${firstName}, let's set up your profile`} why="It takes about a minute. We'll fill in what we can and you check it.">
            <ol className="space-y-3 text-sm text-foreground">
              {([["We look for your work profile using your email", Sparkles], ["Add a résumé if you'd like to", FileText], ["Check everything on one page and publish. Recruiters see nothing until you do", Check]] as const).map(([t, Icon]) => (
                <li key={t} className="flex items-start gap-3"><span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-spark-soft text-spark-ink"><Icon className="h-4 w-4" aria-hidden /></span><span className="pt-1.5">{t}</span></li>
              ))}
            </ol>
            <Button type="button" size="lg" className="min-h-12 w-full cursor-pointer gap-1.5 sm:w-auto" onClick={() => { onStart?.(); setKey("match"); }}>Let's start</Button>
          </Question>
        )}

        {key === "match" && (looking ? (
          <Question headingRef={heading} title="Finding you" why={byLink.phase === "looking" ? "Checking your LinkedIn link." : "Looking for your work profile. This usually takes a few seconds."}>
            <LookupProgress slow={slowLookup} />
            {slowLookup && <Button type="button" variant="outline" className="min-h-11 cursor-pointer" onClick={afterMatch}>Add my details myself</Button>}
          </Question>
        ) : found ? (
          <Question headingRef={heading} title="Is this you?" why="You can fix any detail on the next page. Nothing is shared until you publish.">
            <div className="rounded-xl border border-border bg-card p-5"><MatchCard p={found} /></div>
            <div className="grid gap-2 sm:grid-cols-2">
              <Button type="button" className="min-h-11 cursor-pointer gap-2" disabled={busy} onClick={acceptFound}><UserRoundCheck className="h-4 w-4" aria-hidden />Yes, this is me</Button>
              <Button type="button" variant="outline" className="min-h-11 cursor-pointer gap-2" disabled={busy} onClick={notMe}><UserRoundX className="h-4 w-4" aria-hidden />Not me</Button>
            </div>
            {note}
          </Question>
        ) : byLink.phase === "failed" ? (
          <Question headingRef={heading} title="We couldn't check that link" why="You can try again, or carry on. We've kept your link.">
            <div className="flex flex-wrap gap-2">
              <Button type="button" className="min-h-11 cursor-pointer" onClick={() => void submitLink()}>Try again</Button>
              <Button type="button" variant="outline" className="min-h-11 cursor-pointer" onClick={afterMatch}>Continue without it</Button>
            </div>
          </Question>
        ) : (
          <Question headingRef={heading} title={lookupIssue ? "We couldn't check for your profile" : match === "no" ? "Let's find the right profile" : "We couldn't find you by email"}
            why={canLookup ? "Paste your LinkedIn link and we'll fill this in for you." : "Paste your LinkedIn link and we'll add it to your profile."}>
            {lookupIssue?.kind === "failed" && lookupIssue.retry && <Button type="button" variant="outline" className="min-h-11 cursor-pointer" onClick={lookupIssue.retry}>Try again</Button>}
            <form className="space-y-3" onSubmit={e => { e.preventDefault(); void submitLink(); }} noValidate>
              <Label htmlFor="linkedin-url">LinkedIn profile link</Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input id="linkedin-url" type="url" inputMode="url" autoComplete="url" className="min-h-11 text-base" placeholder="linkedin.com/in/your-name"
                  value={link} aria-invalid={!!linkError} aria-describedby={linkError ? "linkedin-error" : "linkedin-hint"} onChange={e => { setLink(e.target.value); setLinkError(null); }} />
                <Button type="submit" className="min-h-11 shrink-0 cursor-pointer gap-1.5">{canLookup && <Search className="h-4 w-4" aria-hidden />}{canLookup ? "Find me" : "Continue"}</Button>
              </div>
              {linkError ? <p id="linkedin-error" role="alert" className="text-sm text-destructive">{linkError}</p>
                : <p id="linkedin-hint" className="text-sm text-muted-foreground">On LinkedIn, open your profile and copy the address from your browser.</p>}
            </form>
            <Button type="button" variant="link" className="h-auto min-h-11 cursor-pointer px-0 text-foreground" onClick={() => { setProfile(p => ({ ...p, linkedinUrl: null })); setLink(""); afterMatch(); }}>I don't have LinkedIn</Button>
          </Question>
        ))}

        {key === "resume" && (
          <Question headingRef={heading} optional={match === "yes"} title={match === "yes" ? "Add your résumé" : "Upload your résumé and we'll fill in your profile"}
            why={match === "yes" ? "It often has projects and details your LinkedIn profile misses. You'll check everything on the next page." : "It's the quickest way to finish. You'll check everything on the next page."}>
            {notice && <p role="status" className="rounded-xl border border-border bg-card p-4 text-sm text-foreground">{notice}</p>}
            {typeof reading === "object" && "failure" in reading ? (
              <ResumeReadStatus read={reading.failure} fileName={file?.name} continueLabel="Continue without it"
                onRetry={id => { if (retryResume) void load(() => retryResume(id)); }} onContinue={() => { chooseFile(null); setKey("review"); }} />
            ) : <>
              {(file || !read) && <FileDropzone label="Résumé" accept=".pdf,.doc,.docx" maxSizeMB={5} value={file} onChange={chooseFile} />}
              {reading === "reading" && <ReadingResume />}
              {read && (read.items.length + (read.basics?.length ?? 0) === 0 ? (
                <div className="space-y-3"><p role="status" className="rounded-xl border border-border bg-card p-4 text-sm text-foreground">{{ unreadable: RESUME_UNREADABLE_COPY, unmatched: RESUME_UNMATCHED_COPY, none: "We couldn't find anything new in your résumé. You can continue." }[emptyKind(read)]}</p>
                  {read.rereadCommandId && retryResume && <Button type="button" variant="outline" className="min-h-11 cursor-pointer" onClick={() => void load(() => retryResume(read.rereadCommandId!))}>Read file again</Button>}</div>
              ) : <p role="status" className="flex items-center gap-2 rounded-xl border border-border bg-card p-4 text-sm text-foreground"><Check className="h-4 w-4 text-primary" aria-hidden />We've read your résumé. Continue to check what it adds.</p>)}
              <div className="flex flex-wrap items-center gap-3">
                {(file || read) && <Button type="button" className="min-h-11 cursor-pointer gap-1.5" disabled={!read || busy} onClick={applyResume}>Continue<ArrowRight className="h-4 w-4" aria-hidden /></Button>}
                {!read && <Button type="button" variant="outline" className="min-h-11 cursor-pointer" disabled={busy} onClick={() => setKey("review")}>{match === "yes" ? "Skip for now" : "I'll type it myself"}</Button>}
                {back && <Button type="button" variant="ghost" className="min-h-11 cursor-pointer gap-1.5" disabled={busy} onClick={back}><ArrowLeft className="h-4 w-4" aria-hidden />Back</Button>}
                {note}
              </div>
            </>}
          </Question>
        )}

        {key === "review" && (
          <Question headingRef={heading} title="Review and publish" why="Check what we have and change anything you like.">
            <OnboardingReview profile={profile} onProfile={setProfile} prefs={prefs} visa={visa} conflicts={conflicts} wording={wording} fromResume={fromResume} discovery={discovery}
              onPrefs={(p, f) => { setOwnPrefs(p); setChosen(c => ({ ...c, [f]: true })); }} onVisa={(c, a) => setVisa(v => ({ ...v, [c]: a }))}
              onResolve={(c, use) => { if (use === "resume") setProfile(c.apply); setConflicts(cs => cs.filter(x => x.id !== c.id)); }}
              onWording={w => {
                const was = profile.employment.find(r => r.id === w.rowId)?.description ?? "";
                setProfile(p => ({ ...p, employment: p.employment.map(r => r.id === w.rowId ? { ...r, description: w.text } : r) }));
                setWording(ws => ws.map(x => x.rowId === w.rowId ? { rowId: w.rowId, text: was, undo: !w.undo } : x));
              }}
              busy={busy} status={note} onPublish={publish} onBack={back} notice={notice ?? undefined} />
          </Question>
        )}
      </div>
    </div>
  );
}

/** What we do with jobs that don't say: they stay visible, marked (never silently hidden). */
export function unknownNote(ex: ExclusionRule[]): string | null {
  const parts = [ex.some(e => e.kind === "no_travel") && "whether travel is needed", ex.some(e => e.kind === "remote_only") && "how the work is done"].filter(Boolean);
  return parts.length ? `Jobs that don't say ${parts.join(" or ")} stay in your list, marked so you can check.` : null;
}

// Adapted from 21st.dev "Animated Progress Stepper" (shadcnspace stepper-03): icon circles on a
// spring-filled line with a travelling dot, a pulsing ring on the current section, and the icon
// turning into a tick when done. Changes: framer-motion (already in Flow) instead of `motion`;
// the tick uses the primary foreground colour (the original's teal fails contrast on primary);
// only finished sections are clickable, never jump ahead; the pulse stops under reduced motion.
const SECTIONS = [{ label: "Find you", icon: UserRound }, { label: "Résumé", icon: FileText }, { label: "Review", icon: ClipboardCheck }];
function StepBar({ sections, active, backTo, locked }: { sections: typeof SECTIONS; active: number; backTo: (section: number) => (() => void) | undefined; locked: boolean }) {
  const reduce = useReducedMotion();
  const progress = active / (sections.length - 1);
  const edge = 100 / (sections.length * 2); // line runs from the first circle's centre to the last
  return (
    <nav aria-label="Setup progress" className="relative">
      <div aria-hidden className="absolute top-[21px] h-0.5 bg-border" style={{ left: `${edge}%`, right: `${edge}%` }} />
      <motion.div aria-hidden className="absolute top-[21px] h-0.5 origin-left bg-spark" style={{ left: `${edge}%`, right: `${edge}%` }}
        initial={false} animate={{ scaleX: progress }} transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 120, damping: 20 }} />
      <motion.span aria-hidden className="absolute h-2 w-2 rounded-full bg-spark" style={{ top: 22, x: "-50%", y: "-50%" }}
        initial={false} animate={{ left: `${edge + progress * (100 - 2 * edge)}%` }} transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 160, damping: 24 }} />
      <ol className="relative flex items-start justify-between">
        {sections.map(({ label: s, icon: Icon }, i) => {
          const done = i < active, current = i === active, back = done && !locked ? backTo(i) : undefined;
          return (
            <li key={s} className="flex flex-1 flex-col items-center gap-2">
              <button type="button" disabled={!back} onClick={back} aria-current={current ? "step" : undefined}
                aria-label={`${s}${back ? ", done. Go back to this section" : done ? ", done" : current ? ", current section" : ", not started"}`}
                className="relative z-10 flex h-11 w-11 cursor-pointer items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-default">
                {/* 44px tap target; the circle itself stays 40px. */}
                <span className={cn("absolute inset-0.5 rounded-full transition-colors duration-300", done || current ? "bg-spark" : "bg-muted")} />
                {current && !reduce && (
                  <motion.span className="absolute inset-0.5 rounded-full ring-2 ring-spark/50" initial={{ scale: 1, opacity: 1 }}
                    animate={{ scale: [1, 1.4, 1], opacity: [1, 0.2, 1] }} transition={{ duration: 2.2, repeat: Infinity, ease: "easeInOut" }} />
                )}
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span key={done ? "done" : "icon"} className="relative flex"
                    initial={reduce ? false : { scale: 0, rotate: done ? -90 : 0, opacity: 0 }} animate={{ scale: 1, rotate: 0, opacity: 1 }}
                    exit={reduce ? { opacity: 0 } : { scale: 0, opacity: 0 }} transition={{ type: "spring", stiffness: 400, damping: 22 }}>
                    {done ? <Check className="h-5 w-5 text-white" strokeWidth={3} aria-hidden />
                      : <Icon className={cn("h-5 w-5", current ? "text-white" : "text-muted-foreground")} aria-hidden />}
                  </motion.span>
                </AnimatePresence>
              </button>
              <span className={cn("text-sm font-medium", done || current ? "text-foreground" : "text-muted-foreground")}>{s}</span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}


type SaveState = "idle" | "saving" | "failed" | "conflict" | "incomplete";
/** Quiet save status beside the buttons. A failure keeps them on the screen with a clear next step. */
function SaveNote({ state, publishing, onRetry }: { state: SaveState; publishing: boolean; onRetry: () => void }) {
  const slow = useSlowAfter(state === "saving");
  if (state === "idle") return null;
  if (state === "saving") return (
    <p role="status" className="flex items-center gap-1.5 text-sm text-muted-foreground">
      <span aria-hidden className="inline-flex shrink-0"><Orb variant="pulse" size={14} color="#F25C2E" /></span>{slow ? STILL_WORKING : publishing ? "Publishing…" : "Saving…"}
    </p>
  );
  const [line, action, go] = state === "conflict" ? ["Your profile changed in another tab. Reload to see the latest.", "Reload", () => window.location.reload()] as const
    : state === "incomplete" ? ["Something we need is still missing. Reload to see what.", "Reload", () => window.location.reload()] as const
    : ["Couldn't save. Nothing on this page is lost.", "Try again", onRetry] as const;
  return (
    <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">{line}
      <Button type="button" variant="outline" size="sm" className="min-h-11 cursor-pointer" onClick={go}>{action}</Button>
    </p>
  );
}
function ReadingResume() {
  const slow = useSlowAfter(true);
  return <p role="status" className="flex items-center gap-3 rounded-xl border border-border bg-card p-4 text-sm text-foreground"><TetrisOrb label="Reading your résumé" decorative />{slow ? STILL_WORKING : "Reading your résumé…"}</p>;
}


function Question({ title, why, optional, headingRef, children }: { title: string; why: string; optional?: boolean; headingRef?: React.Ref<HTMLHeadingElement>; children: ReactNode }) {
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h2 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold text-foreground focus:outline-none">{title}{optional && <span className="ml-2 align-middle text-sm font-normal text-muted-foreground">Optional</span>}</h2>
        <p className="max-w-prose text-base text-muted-foreground">{why}</p>
      </div>
      {children}
    </div>
  );
}


function LookupProgress({ slow }: { slow: boolean }) {
  return <p role="status" className="flex items-center gap-3 rounded-xl border border-border bg-card p-5 text-sm text-foreground"><TetrisOrb label="Finding your profile" decorative />{slow ? "Still looking…" : "Finding your profile…"}</p>;
}

function MatchCard({ p }: { p: ManualProfile }) {
  const groups = groupByEmployer(p.employment as any);
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        {p.photoUrl && <CandidatePhoto url={p.photoUrl} name={p.displayName} className="h-12 w-12 text-base" />}
        <div className="min-w-0">
          <p className="text-lg font-semibold text-foreground">{p.displayName}</p>
          <p className="text-sm text-foreground/80">{p.headline}</p>
          {p.currentLocation && <p className="mt-1 flex items-center gap-1 text-sm text-muted-foreground"><MapPin className="h-3.5 w-3.5" aria-hidden />{p.currentLocation.city}, {p.currentLocation.displayCountry}</p>}
        </div>
      </div>
      <ul className="space-y-2 border-t border-border pt-4">
        {groups.slice(0, 3).map(g => (
          <li key={g.employer} className="flex items-start gap-3 text-sm">
            <Briefcase className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <span><span className="font-medium text-foreground">{g.roles[0]!.title}</span><span className="text-muted-foreground"> at {g.employer}{g.total !== null ? ` · ${duration(g.total)}` : ""}</span></span>
          </li>
        ))}
      </ul>
      {p.skills.length > 0 && <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground">{p.skills.length} skills</span>, including {p.skills.slice(0, 3).join(", ")}</p>}
    </div>
  );
}
