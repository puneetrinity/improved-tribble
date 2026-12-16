// Optional questions after onboarding: cards on My profile, and at most one question per visit on
// the pages where it helps. Both open the same small sheet with just that question.
// Any saved change hides a published profile until it's confirmed again, so an answer is saved AND
// confirmed in one go, but only when the server shows everything else is already confirmed. Otherwise
// it is only saved, and they confirm on My profile after seeing everything.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Ban, CalendarDays, ChevronRight, Linkedin, MessageSquareText, Plane, TrendingUp, Wallet, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { createSparkSession, describeReason, newKey, preferencesFromSections, ProfileApiError, type ManualProfile, type SparkProfileRead, type SparkRunDeps } from "@/lib/candidate-profile-api";
import { DealbreakersEditor, dealbreakersFrom } from "./DealbreakersPanel";
import { normaliseLinkedin } from "./OnboardingWizard";
import { PreferencesForm } from "./PreferencesForm";
import { groupByEmployer } from "./ProfileOverview";
import { ReauthDialog, StillWorking } from "./SparkStates";

export type ImproveKey = "linkedin" | "pay" | "start" | "move" | "level" | "dealbreakers" | "impact";
type Item = { key: ImproveKey; label: string; question: string; why: string; icon: LucideIcon };
const ITEMS: Record<ImproveKey, Omit<Item, "key">> = {
  linkedin: { label: "Your LinkedIn link", question: "What's your LinkedIn link?", why: "Needed to connect an assistant. Recruiters see it too.", icon: Linkedin },
  pay: { label: "The pay you want", question: "What pay are you looking for?", why: "Helps us skip jobs that pay too little. Only you see it.", icon: Wallet },
  start: { label: "When you can start", question: "When can you start?", why: "Helps with jobs that need someone soon. Only you see it.", icon: CalendarDays },
  move: { label: "Where you'd move", question: "Would you move for the right job?", why: "Opens up jobs in other cities. Only you see it.", icon: Plane },
  level: { label: "Your level", question: "What level are you looking for?", why: "Helps us skip jobs that are too junior or too senior. Only you see it.", icon: TrendingUp },
  dealbreakers: { label: "Deal-breakers", question: "Anything that would rule a job out?", why: "We can leave out jobs that need travel or office days. Only you see it.", icon: Ban },
  impact: { label: "What you did in your latest job", question: "What did you do in your latest job?", why: "A sentence or two on what you built or changed. Recruiters see this.", icon: MessageSquareText },
};
const latestRole = (p: ManualProfile) => groupByEmployer(p.employment as never)[0]?.roles[0];
const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x);
/** Something we can see still needs confirming. False isn't proof that all is confirmed. */
export const changesWaiting = (s: SparkProfileRead) => s.profileVersion < 1 || stable(s.draft) !== stable(s.confirmedProfile)
  || s.preferenceDraft?.promotedDraftRevision !== s.preferenceDraft?.preferenceDraftRevision || s.capabilities.discoveryBlockedReason === "confirmation_required";
/** The server only gets this far once these exact versions were confirmed. Preferences are promoted
 * before they're confirmed, so promotion alone proves nothing; any other answer isn't proof either. */
const AFTER_CONFIRMED = ["publication_pending", "publication_held"];
export const allConfirmed = (s: SparkProfileRead) => !changesWaiting(s)
  && (s.capabilities.canDiscover === true || AFTER_CONFIRMED.includes(s.capabilities.discoveryBlockedReason ?? ""));

/** What's still worth asking: left out of onboarding, or filled in for them with a neutral answer. */
export function improveItems(s: SparkProfileRead | undefined): Item[] {
  const p = s?.draft, q = preferencesFromSections(s?.preferenceDraft?.sections);
  if (!s || !p || !q || s.profileVersion < 1 || !s.capabilities.canEdit || s.pendingCommands.length || s.hasMorePendingCommands) return [];
  const d = dealbreakersFrom(s), role = latestRole(p);
  const open: Record<ImproveKey, boolean> = { linkedin: !p.linkedinUrl, pay: q.compensation.mode === "open_to_discussion", start: q.availability.mode === "unknown",
    move: q.relocation.mode === "discuss" && !q.relocation.destinations.length, level: !q.preferredSeniority.length, dealbreakers: !d.exclusions.length && !d.notes.length, impact: !!role && !role.description.trim() };
  return (Object.keys(ITEMS) as ImproveKey[]).filter(k => open[k]).map(key => ({ key, ...ITEMS[key] }));
}

export function ImproveCards({ spark, matching, onAsk }: { spark: SparkProfileRead | undefined; matching: "ready" | "not_ready"; onAsk: (k: ImproveKey) => void }) {
  const items = improveItems(spark);
  if (!items.length) return null;
  return (
    <section aria-labelledby="improve-title" className="space-y-4 rounded-xl border border-border bg-card p-5">
      <div className="space-y-1"><h2 id="improve-title" className="text-lg font-semibold text-foreground">Get better job matches</h2>
        <p className="text-sm text-muted-foreground">All optional. {matching === "ready" ? "Each answer makes your matches closer." : "We'll use your answers when job matching is switched on."}</p></div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {items.map(({ key, label, why, icon: Icon }) => (
          <li key={key}><button type="button" onClick={() => onAsk(key)}
            className="flex h-full min-h-11 w-full cursor-pointer items-start gap-3 rounded-lg border border-border bg-background p-3 text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-spark-soft text-spark-ink"><Icon className="h-4 w-4" /></span>
            <span className="min-w-0 flex-1"><span className="block text-sm font-medium text-foreground">{label}</span><span className="mt-0.5 block text-sm text-muted-foreground">{why}</span></span>
            <ChevronRight className="mt-2 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          </button></li>
        ))}
      </ul>
    </section>
  );
}

/** Which questions fit which page, most useful first. */
const FITS: Record<"find" | "jobs", ImproveKey[]> = { find: ["pay", "move", "dealbreakers", "level"], jobs: ["start", "impact"] };
const VISIT = "spark.askedThisVisit";
export const NOT_NOW_DAYS = 30;
const notNow = (userId: number, k: ImproveKey) => `spark.notNow.${userId}.${k}`;
const read = (s: () => Storage, k: string) => { try { return s().getItem(k); } catch { return null; } };
const write = (s: () => Storage, k: string, v: string) => { try { s().setItem(k, v); } catch { /* fine: it may ask again */ } };

/** One question where it helps: at most one per visit, never blocking, and "Not now" means a month. */
export function OneQuestion({ place, matching, spark, userId, onAsk }: { place: "find" | "jobs"; matching: "ready" | "not_ready"; spark: SparkProfileRead | undefined; userId: number; onAsk: (k: ImproveKey) => void }) {
  const items = improveItems(spark);
  const [picked, setPicked] = useState<ImproveKey | null>(null);
  const ready = items.length > 0;
  useEffect(() => {
    if (!ready || picked) return;
    const visit = `${userId}:`, asked = read(() => sessionStorage, VISIT);
    const free = FITS[place].find(k => items.some(i => i.key === k) && Date.now() - Number(read(() => localStorage, notNow(userId, k)) ?? 0) > NOT_NOW_DAYS * 86_400_000);
    if (asked?.startsWith(visit) || !free) return;
    write(() => sessionStorage, VISIT, visit + free); setPicked(free);
  }, [ready, place, userId]); // eslint-disable-line react-hooks/exhaustive-deps
  const item = items.find(i => i.key === picked);
  if (!item) return null;
  return (
    <div role="note" className="mb-6 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4">
      <item.icon className="h-5 w-5 shrink-0 text-spark" aria-hidden />
      <p className="min-w-0 flex-1 basis-56 text-sm text-foreground"><span className="font-semibold">{item.question}</span> <span className="text-muted-foreground">{item.why}{matching !== "ready" && item.key !== "impact" && " We'll use it when job matching is switched on."}</span></p>
      <div className="flex gap-2">
        <Button type="button" className="min-h-11 cursor-pointer" onClick={() => onAsk(item.key)}>Answer</Button>
        <Button type="button" variant="ghost" className="min-h-11 cursor-pointer" onClick={() => { write(() => localStorage, notNow(userId, item.key), String(Date.now())); setPicked(null); }}>Not now</Button>
      </div>
    </div>
  );
}

type Versions = { profileVersion: string; preferencesVersion: string };
type Save = (session: ReturnType<typeof createSparkSession>, key: string) => Promise<Versions>;
type Problem = { message: string; again: boolean };

/** The sheet with one question. Closing it while a save is unfinished isn't possible by accident. */
export function QuickQuestion({ ask, spark, onClose, onSaved, deps }: { ask: ImproveKey | null; spark: SparkProfileRead | undefined; onClose: () => void; onSaved: () => unknown; deps?: SparkRunDeps | undefined }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [savedOnly, setSavedOnly] = useState(false);
  const [reauth, setReauth] = useState(false);
  // The one save in progress. Trying again carries on from where it stopped, with the same requests.
  const pending = useRef<(() => Promise<void>) | null>(null);
  const saved = useRef<Versions | null>(null);
  const published = useRef(false);
  useEffect(() => { if (ask) { pending.current = null; saved.current = null; setProblem(null); setSavedOnly(false); } }, [ask]);
  async function send() {
    if (busy || !pending.current) return;
    setBusy(true); setProblem(null);
    try {
      await pending.current(); pending.current = null; await onSaved();
      if (published.current) onClose(); else setSavedOnly(true);
    } catch (e) {
      const code = e instanceof ProfileApiError ? e.code : null;
      if (code === "recent_auth_required") { setReauth(true); return; }
      const lost = code === null || code === "uncertain" || code === "pending_too_long" || describeReason(code).retryable;
      setProblem({ again: lost, message: saved.current && published.current ? "Your answer is saved. Recruiters can't see your profile until this finishes." : lost ? "Couldn't save your answer." : describeReason(code).message });
    } finally { setBusy(false); }
  }
  function start(save: Save) {
    if (busy || !spark) return;
    const session = createSparkSession(spark, deps), key = newKey(), publish = allConfirmed(spark);
    published.current = publish; saved.current = null;
    pending.current = async () => { saved.current ??= await save(session, key); if (publish) await session.confirm(saved.current); };
    // Ask for the password first: stopping there must leave the published profile as it was.
    if (publish && spark.capabilities.confirmBlockedReason === "recent_auth_required") setReauth(true); else void send();
  }
  const profileSave = (p: ManualProfile): Save => (s, key) => s.save(key, { kind: "profile_draft", profile: p });
  const item = ask ? ITEMS[ask] : null;
  return (
    <>
      <Sheet open={!!ask && !!spark} onOpenChange={open => { if (!open && !busy && !reauth) { if (saved.current) void onSaved(); onClose(); } }}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl">
          {ask && item && spark?.draft && <>
            <SheetHeader className="mb-6 text-left"><SheetTitle>{item.question}</SheetTitle><SheetDescription>{item.why}</SheetDescription></SheetHeader>
            {savedOnly ? (
              <div role="status" className="space-y-4"><p className="text-sm text-foreground">Your answer is saved but not published yet. Check your details on My profile and press Confirm changes there. Recruiters can't see your profile until you do.</p>
                <Button type="button" className="min-h-11 cursor-pointer" onClick={onClose}>Done</Button></div>
            ) : <Editor ask={ask} spark={spark} busy={busy || !!saved.current} onCancel={onClose} onProfile={p => start(profileSave(p))}
              onSections={(preferences, sections) => sections.length ? start((s, key) => s.save(key, { kind: "preference_sections", preferences, sections })) : onClose()}
              onDealbreakers={next => start((s, key) => s.saveDealbreakers(key, { exclusions: next.exclusions as never, notes: next.notes }))} />}
            <div aria-live="polite" className="mt-4 space-y-2 empty:hidden">
              {busy && <p role="status" className="text-sm text-muted-foreground">Saving…</p>}<StillWorking active={busy} />
              {problem && <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">{problem.message}{problem.again && <Button type="button" variant="outline" className="min-h-11 cursor-pointer" onClick={() => void send()}>Try again</Button>}</p>}
            </div>
          </>}
        </SheetContent>
      </Sheet>
      <ReauthDialog open={reauth} onCancel={() => { setReauth(false); if (saved.current) setProblem({ again: true, message: "Your answer is saved. Recruiters can't see your profile until this finishes." }); else pending.current = null; }}
        onConfirmed={() => { setReauth(false); void send(); }} onSignedOut={() => { setReauth(false); setProblem({ again: false, message: describeReason("authentication_changed").message }); }} />
    </>
  );
}

const ONLY = { pay: "compensation", start: "availability", move: "relocation", level: "seniority" } as const;
function Editor({ ask, spark, busy, onCancel, onProfile, onSections, onDealbreakers }: { ask: ImproveKey; spark: SparkProfileRead; busy: boolean; onCancel: () => void; onProfile: (p: ManualProfile) => void;
  onSections: NonNullable<React.ComponentProps<typeof PreferencesForm>["spark"]>["onSaveSections"]; onDealbreakers: React.ComponentProps<typeof DealbreakersEditor>["onSave"] }) {
  // The question stays the one that was opened, but the answer goes onto the newest saved profile,
  // so a change made elsewhere meanwhile is kept.
  const draft = spark.draft!, [role] = useState(() => latestRole(spark.draft!));
  const [value, setValue] = useState(""), [error, setError] = useState<string | null>(null);
  if (ask === "dealbreakers") return <DealbreakersEditor initial={dealbreakersFrom(spark)} busy={busy} onCancel={onCancel} onSave={onDealbreakers} />;
  if (ask !== "linkedin" && ask !== "impact") return <PreferencesForm initial={preferencesFromSections(spark.preferenceDraft?.sections)} only={ONLY[ask]} busy={busy} onSave={() => undefined} spark={{ unanswered: [], onSaveSections: onSections }} />;
  const form = (submit: () => void, control: ReactNode) => (
    <form noValidate className="space-y-4" onSubmit={e => { e.preventDefault(); submit(); }}>{control}
      <div className="flex gap-2"><Button type="submit" className="min-h-11 cursor-pointer" disabled={busy || !value.trim()}>Save</Button><Button type="button" variant="ghost" className="min-h-11 cursor-pointer" disabled={busy} onClick={onCancel}>Cancel</Button></div></form>
  );
  if (ask === "linkedin") return form(() => { const url = normaliseLinkedin(value); if (url) onProfile({ ...draft, linkedinUrl: url }); else setError("Enter your LinkedIn profile link, for example linkedin.com/in/your-name"); },
    <div className="space-y-2"><Label htmlFor="quick-linkedin">LinkedIn profile link</Label>
      <Input id="quick-linkedin" type="url" inputMode="url" autoComplete="url" className="min-h-11 text-base" placeholder="linkedin.com/in/your-name" disabled={busy} value={value} aria-invalid={!!error} aria-describedby={error ? "quick-linkedin-error" : undefined} onChange={e => { setValue(e.target.value); setError(null); }} />
      {error && <p id="quick-linkedin-error" role="alert" className="text-sm text-destructive">{error}</p>}</div>);
  return form(() => onProfile({ ...draft, employment: draft.employment.map(r => r.id === role!.id ? { ...r, description: value.trim() } : r) }),
    <div className="space-y-2"><Label htmlFor="quick-impact">{role!.title} at {role!.employer}</Label>
      <Textarea id="quick-impact" rows={5} maxLength={10000} className="text-base" disabled={busy} value={value} placeholder="e.g. Led a team of 3 that rebuilt payouts; cut failed settlements by 40%" onChange={e => setValue(e.target.value)} /></div>);
}
