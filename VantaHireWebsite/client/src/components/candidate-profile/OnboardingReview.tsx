// The one review screen of onboarding: everything we know, filled in, edited in place, then one
// button that saves and publishes. Recruiters see the first part; what the candidate is looking for
// stays private. Section layout follows ProfileOverview and the approved journey design.
// Controlled: OnboardingWizard holds the answers, so going back never loses anything.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Briefcase, Check, ChevronDown, Eye, FolderGit2, GraduationCap, Linkedin, Lock, MapPin, Pencil, Plus, Search, UserRound, Wrench, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ManualProfile, Preferences } from "@/lib/candidate-profile-api";
import { CountrySelect, TextField, countryName } from "./fields";
import { CandidatePhoto, dateRange, groupByEmployer } from "./ProfileOverview";
import { ProfessionalDetailsForm, type ProfileSection } from "./ProfessionalDetailsForm";
import { TagInput } from "./TagInput";
import type { Conflict, Wording } from "./resume-merge";
import { addPlace, gapsOf, publishLabel, removePlace, setRemote, visaCountries, type Chosen, type Gap, type VisaAnswer } from "./review-rules";

const JOB_TYPES = [["permanent", "Permanent"], ["contract", "Contract"], ["gig_freelance", "Gig / freelance"]] as const;
const GAP_HELP: Record<Gap, string> = { city: "Add your city and country", name: "Add your name", skills: "Add at least one skill", roles: "Add at least one role",
  where: "Choose a place, remote, or both", type: "Choose at least one", visa: "Choose one for each country" };

export type ReviewProps = {
  profile: ManualProfile; onProfile: (p: ManualProfile) => void;
  /** As they'd be saved now: what the candidate chose, and what we filled in. */
  prefs: Preferences; onPrefs: (p: Preferences, field: keyof Chosen) => void;
  visa: Record<string, VisaAnswer>; onVisa: (country: string, a: VisaAnswer) => void;
  /** What the résumé and the profile disagree on: one tap each. */
  conflicts: Conflict[]; onResolve: (c: Conflict, use: "profile" | "resume") => void;
  /** What the résumé says about a job they'd already described: theirs stays unless they swap. */
  wording: Wording[]; onWording: (w: Wording) => void;
  /** Rows that came from the résumé, so the candidate can tell them apart. */
  fromResume: ReadonlySet<string>;
  discovery: "ready" | "not_ready";
  busy: boolean; status: ReactNode; onPublish: () => void; onBack?: (() => void) | undefined;
  /** A note about how they got here, e.g. a link that found nothing but was kept. */
  notice?: string | undefined;
};

export function OnboardingReview(p: ReviewProps) {
  const { profile, prefs, visa, busy } = p;
  const root = useRef<HTMLDivElement>(null);
  const gaps = gapsOf(profile, prefs, visa);
  const [tried, setTried] = useState(false);
  const [editing, setEditing] = useState<ProfileSection | null>(null);
  const [openEdit, setOpenEdit] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const help = (g: Gap) => tried && gaps.includes(g) ? GAP_HELP[g] : undefined;
  const need = (name: string) => root.current?.querySelector<HTMLElement>(`[data-need="${name}"]`);

  // An answered question disappears, and the keyboard's place with it: move on to the next question,
  // or back to publish if that's what brought them here, or to the part right after the questions.
  const answered = useRef(false);
  useEffect(() => {
    if (!answered.current) return;
    answered.current = false;
    (need("conflict")?.querySelector("button") ?? need(tried ? "publish" : "seen"))?.focus();
  }, [p.conflicts]); // eslint-disable-line react-hooks/exhaustive-deps

  function publish() {
    if (editing && unsaved) { setOpenEdit(true); need("editing")?.scrollIntoView?.({ block: "nearest" }); return; }
    setTried(true);
    if (p.conflicts.length) { need("conflict")?.querySelector("button")?.focus(); return; }
    const first = gaps[0];
    if (!first) return p.onPublish();
    const controls = [...(need(first)?.querySelectorAll<HTMLElement>("input, button[role=combobox], button[aria-pressed]") ?? [])];
    (controls.find(c => c instanceof HTMLInputElement && !c.value) ?? controls.find(c => c.getAttribute("role") === "combobox") ?? controls[0])?.focus();
  }
  const edit = (s: ProfileSection | null) => { setEditing(s); setUnsaved(false); setOpenEdit(false); };
  /** One part of the profile in its own editor; the rest is left as it is on this screen. */
  const editor = (section: "employment" | "education" | "projects") => (
    <div data-need="editing" className="space-y-3">
      {openEdit && <p role="alert" className="text-sm text-destructive">Save or cancel your open changes first.</p>}
      <ProfessionalDetailsForm initial={profile} section={section} disabled={busy} onDirtyChange={setUnsaved} onCancel={() => edit(null)}
        onSave={next => { p.onProfile({ ...profile, [section]: next[section] }); edit(null); }} />
    </div>
  );
  const tag = (id: string) => p.fromResume.has(id) && <span className="ml-2 whitespace-nowrap rounded-full bg-spark-soft px-2 py-0.5 text-xs font-medium text-spark-ink">From your résumé</span>;
  const empty = { employment: !profile.employment.length, education: !profile.education.length, projects: !profile.projects.length };
  const places = prefs.locations.mode === "specific" ? prefs.locations.places : [];
  const inPerson = prefs.workArrangements.some(a => a !== "remote");
  const home = profile.currentLocation?.countryCode ?? null;

  return (
    <div ref={root} className="space-y-6">
      {p.notice && <p role="status" className="rounded-xl border border-border bg-card p-4 text-sm text-foreground">{p.notice}</p>}
      <fieldset disabled={busy} aria-busy={busy} className="m-0 min-w-0 space-y-6 border-0 p-0">
        {p.conflicts.map(c => (
          <section key={c.id} data-need="conflict" aria-label={c.label} className="space-y-3 rounded-xl border border-amber-300 bg-amber-50/60 p-4">
            <p className="text-sm font-medium text-foreground">{c.label}. Which is right?</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {([["profile", "LinkedIn profile", c.profileValue], ["resume", "Your résumé", c.resumeValue]] as const).map(([use, from, value]) => (
                <button key={use} type="button" onClick={() => { answered.current = true; p.onResolve(c, use); }}
                  className="min-h-11 cursor-pointer rounded-lg border border-border bg-background p-3 text-left text-sm transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="block text-xs text-muted-foreground">{from}</span> <span className="font-medium text-foreground">{value}</span>
                </button>
              ))}
            </div>
          </section>
        ))}

        <p data-need="seen" tabIndex={-1} className="flex items-center gap-2 text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><Eye className="h-4 w-4 text-muted-foreground" aria-hidden />What recruiters see</p>
        <About profile={profile} onProfile={p.onProfile} busy={busy} error={help} needsCity={gaps.includes("city")} needsName={gaps.includes("name")} />

        {(!empty.employment || editing === "employment") && (
          <Block title="Work experience" icon={Briefcase} onEdit={editing === "employment" ? undefined : () => edit("employment")}>
            {editing === "employment" ? editor("employment") : (
              <ul className="space-y-4">
                {groupByEmployer(profile.employment as never).flatMap(g => g.roles).map(r => (
                  <li key={r.id}>
                    <p className="font-medium text-foreground">{r.title}{tag(r.id)}</p>
                    <p className="text-sm text-muted-foreground">{r.employer}{dateRange(r) ? ` · ${dateRange(r)}` : " · no dates"}</p>
                    {r.description && <p className="mt-1 line-clamp-3 max-w-prose whitespace-pre-line text-sm text-foreground/80">{r.description}</p>}
                    {p.wording.filter(w => w.rowId === r.id).map(w => (
                      <Button key={w.rowId} type="button" variant="link" className="h-auto min-h-11 cursor-pointer px-0" onClick={() => p.onWording(w)}>{w.undo ? "Go back to my own wording" : "Use my résumé's wording"}</Button>
                    ))}
                  </li>
                ))}
              </ul>
            )}
          </Block>
        )}
        <Block title="Skills" icon={Wrench} needed={gaps.includes("skills")} need="skills">
          <TagInput label="Skills" values={profile.skills} max={200} disabled={busy} placeholder="Type a skill and press Enter" error={help("skills")}
            hint="Recruiters search by skill. Remove anything out of date." onChange={skills => p.onProfile({ ...profile, skills })} />
        </Block>
        {(!empty.education || editing === "education") && (
          <Block title="Education" icon={GraduationCap} onEdit={editing === "education" ? undefined : () => edit("education")}>
            {editing === "education" ? editor("education") : (
              <ul className="space-y-3">{profile.education.map(e => (
                <li key={e.id}><p className="font-medium text-foreground">{e.institution}{tag(e.id)}</p>
                  <p className="text-sm text-muted-foreground">{[e.qualification, dateRange(e as never)].filter(Boolean).join(" · ")}</p></li>
              ))}</ul>
            )}
          </Block>
        )}
        {(!empty.projects || editing === "projects") && (
          <Block title="Projects" icon={FolderGit2} onEdit={editing === "projects" ? undefined : () => edit("projects")}>
            {editing === "projects" ? editor("projects") : (
              <ul className="space-y-3">{profile.projects.map(x => (
                <li key={x.id}><p className="font-medium text-foreground">{x.name}{tag(x.id)}</p>
                  {x.description && <p className="mt-1 line-clamp-3 max-w-prose text-sm text-foreground/80">{x.description}</p>}</li>
              ))}</ul>
            )}
          </Block>
        )}
        {!editing && Object.values(empty).some(Boolean) && (
          <details className="group rounded-xl border border-dashed border-border bg-card">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-5 py-3 text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
              Add more (optional)<ChevronDown className="h-4 w-4 text-muted-foreground transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
            </summary>
            <div className="flex flex-wrap gap-2 px-5 pb-5">
              {([["employment", "Work experience"], ["education", "Education"], ["projects", "A project"]] as const).filter(([s]) => empty[s]).map(([s, label]) => (
                <Button key={s} type="button" variant="outline" className="min-h-11 cursor-pointer gap-1.5" onClick={() => edit(s)}><Plus className="h-4 w-4" aria-hidden />{label}</Button>
              ))}
            </div>
          </details>
        )}

        <p className="flex items-center gap-2 pt-2 text-sm font-medium text-foreground"><Lock className="h-4 w-4 text-muted-foreground" aria-hidden />Only you see this</p>
        <Block title="What you're looking for" icon={Search}>
          <div className="space-y-6">
            <div data-need="roles"><TagInput label="Roles you want" values={prefs.desiredRoles} max={10} maxLength={200} disabled={busy} placeholder="Type a role and press Enter" error={help("roles")}
              onChange={desiredRoles => p.onPrefs({ ...prefs, desiredRoles }, "roles")} /></div>
            <Choices label="Where you'd work" need="where" error={help("where")}>
              {places.map((x, i) => (
                <button key={`${x.city}-${x.countryCode}`} type="button" aria-label={`Remove ${x.city}, ${countryName(x.countryCode)}`} onClick={() => p.onPrefs(removePlace(prefs, i), "where")} className={CHIP_ON}>
                  <MapPin className="h-3.5 w-3.5" aria-hidden />{x.city}, {countryName(x.countryCode)}<X className="h-3.5 w-3.5" aria-hidden />
                </button>
              ))}
              {!places.length && inPerson && <span className={cn(CHIP_ON, "cursor-default")}>Anywhere</span>}
              <Chip selected={prefs.workArrangements.includes("remote")} onClick={() => p.onPrefs(setRemote(prefs, !prefs.workArrangements.includes("remote"), home), "where")}>Remote</Chip>
              <AddPlace disabled={busy || places.length >= 20} onAdd={x => p.onPrefs(addPlace(prefs, x), "where")} />
            </Choices>
            {visaCountries(profile, prefs).map((cc, i) => (
              <Choices key={cc} label={`Can you work in ${countryName(cc)}?`} need={i === 0 || !visa[cc] ? "visa" : undefined} error={tried && !visa[cc] ? GAP_HELP.visa : undefined}>
                {([["allowed", "I can work there"], ["needs_visa", "I'd need a visa"], ["not_sure", "Not sure"]] as const).map(([v, l]) =>
                  <Chip key={v} selected={visa[cc] === v} onClick={() => p.onVisa(cc, v)}>{l}</Chip>)}
              </Choices>
            ))}
            <Choices label="Type of work" need="type" error={help("type")}>
              {JOB_TYPES.map(([v, l]) => {
                const on = prefs.employmentTypes.includes(v as never);
                return <Chip key={v} selected={on} onClick={() => p.onPrefs({ ...prefs, employmentTypes: (on ? prefs.employmentTypes.filter(t => t !== v) : [...prefs.employmentTypes, v]) as Preferences["employmentTypes"] }, "type")}>{l}</Chip>;
              })}
            </Choices>
            <p className="max-w-prose text-sm text-muted-foreground">We'll save pay, start date and moving city as open to discuss. You can set them later from your profile to get better matches.</p>
          </div>
        </Block>
      </fieldset>

      <div className="space-y-3 border-t border-border pt-6">
        <div className="flex flex-wrap items-center gap-3">
          <Button data-need="publish" type="button" size="lg" className="min-h-12 w-full cursor-pointer sm:w-auto" disabled={busy} onClick={publish}>{p.conflicts[0]?.need ?? publishLabel(gaps)}</Button>
          {p.onBack && <Button type="button" variant="ghost" className="min-h-11 cursor-pointer gap-1.5" disabled={busy} onClick={p.onBack}><ArrowLeft className="h-4 w-4" aria-hidden />Back</Button>}
          {p.status}
        </div>
        <p className="max-w-prose text-sm text-muted-foreground">
          {p.discovery === "ready" ? "Once you publish, recruiters on ealana can find you." : "This saves your profile. Recruiters will be able to find it once recruiter search is switched on."} You can change it or take it down any time.
        </p>
      </div>
    </div>
  );
}

/** Name, headline, city and link. Opens ready to fill in when something we need is missing. */
function About({ profile, onProfile, busy, error, needsCity, needsName }: { profile: ManualProfile; onProfile: (p: ManualProfile) => void; busy: boolean;
  error: (g: Gap) => string | undefined; needsCity: boolean; needsName: boolean }) {
  const missing = needsCity || needsName;
  const [open, setOpen] = useState(missing);
  const [cityFirst] = useState(needsCity);
  const at = profile.currentLocation;
  const [city, setCity] = useState(at?.city ?? ""), [country, setCountry] = useState(at?.countryCode ?? "");
  // The place can change from outside (a résumé choice); follow it, but not while it's half typed here.
  const placed = at ? `${at.city}|${at.countryCode}` : null;
  useEffect(() => { if (at && (at.city !== city || at.countryCode !== country)) { setCity(at.city); setCountry(at.countryCode); } }, [placed]); // eslint-disable-line react-hooks/exhaustive-deps
  /** City and country are kept together or not at all. */
  const place = (c: string, cc: string) => { setCity(c); setCountry(cc); onProfile({ ...profile, currentLocation: c.trim() && cc ? { city: c, countryCode: cc, displayCountry: countryName(cc) } : null }); };
  const where = (
    <div key="where" data-need="city" className="grid gap-4 md:grid-cols-2">
      <TextField label="Current city" value={city} max={200} disabled={busy} error={!city.trim() ? error("city") : undefined} onChange={c => place(c, country)} />
      <CountrySelect label="Current country" value={country} disabled={busy} error={city.trim() && !country ? error("city") : undefined} onChange={cc => place(city, cc)} />
    </div>
  );
  const who = (
    <div key="who" className="grid gap-4 md:grid-cols-2">
      <div data-need="name"><TextField label="Name" value={profile.displayName} max={200} disabled={busy} error={error("name")} onChange={displayName => onProfile({ ...profile, displayName })} /></div>
      <TextField label="Headline (optional)" value={profile.headline} max={300} disabled={busy} placeholder="e.g. Backend engineer, payments" onChange={headline => onProfile({ ...profile, headline })} />
    </div>
  );
  return (
    <Block title="About you" icon={UserRound} needed={missing} onEdit={open ? undefined : () => setOpen(true)}>
      {open ? (
        <div className="space-y-4">
          {cityFirst ? [where, who] : [who, where]}
          <Link url={profile.linkedinUrl} />
          {!missing && <Button type="button" variant="outline" className="min-h-11 cursor-pointer" onClick={() => setOpen(false)}>Done</Button>}
        </div>
      ) : (
        <div className="flex items-start gap-4">
          <CandidatePhoto url={profile.photoUrl} name={profile.displayName} />
          <div className="min-w-0 space-y-1">
            <p className="break-words text-xl font-semibold text-foreground">{profile.displayName}</p>
            {profile.headline && <p className="text-base text-foreground/80">{profile.headline}</p>}
            {at && <p className="flex items-center gap-1.5 text-sm text-muted-foreground"><MapPin className="h-4 w-4" aria-hidden />{at.city}, {at.displayCountry}</p>}
            <Link url={profile.linkedinUrl} />
          </div>
        </div>
      )}
    </Block>
  );
}
function Link({ url }: { url: string | null }) {
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1.5 break-all rounded-sm text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Linkedin className="h-4 w-4 shrink-0" aria-hidden />{url.replace(/^https:\/\/(www\.)?/, "")}
    </a>
  );
}

function AddPlace({ onAdd, disabled }: { onAdd: (x: { city: string; countryCode: string }) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [city, setCity] = useState(""), [country, setCountry] = useState("");
  const close = () => { setOpen(false); setCity(""); setCountry(""); };
  if (!open) return <button type="button" disabled={disabled} onClick={() => setOpen(true)} className={cn(CHIP, "border-dashed border-border bg-background text-foreground hover:bg-muted")}><Plus className="h-3.5 w-3.5" aria-hidden />Add a place</button>;
  return (
    <div className="w-full space-y-4 rounded-lg border border-border bg-background p-4">
      <div className="grid gap-4 md:grid-cols-2">
        <TextField label="City" value={city} max={200} onChange={setCity} />
        <CountrySelect label="Country" value={country} onChange={setCountry} />
      </div>
      <div className="flex gap-2">
        <Button type="button" className="min-h-11 cursor-pointer" disabled={!city.trim() || !country} onClick={() => { onAdd({ city: city.trim(), countryCode: country }); close(); }}>Add</Button>
        <Button type="button" variant="ghost" className="min-h-11 cursor-pointer" onClick={close}>Cancel</Button>
      </div>
    </div>
  );
}

function Block({ title, icon: Icon, needed, need, onEdit, children }: { title: string; icon: LucideIcon; needed?: boolean; need?: string; onEdit?: (() => void) | undefined; children: ReactNode }) {
  return (
    <section aria-label={title} data-need={need} className={cn("rounded-xl border bg-card p-5", needed ? "border-spark/60" : "border-border")}>
      <div className="mb-4 flex min-h-11 items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-base font-semibold text-foreground"><Icon className="h-4 w-4 text-muted-foreground" aria-hidden />{title}
          {needed && <span className="rounded-full bg-spark-soft px-2 py-0.5 text-xs font-medium text-spark-ink">Needed</span>}</h3>
        {onEdit && <Button type="button" variant="ghost" size="sm" aria-label={`Edit ${title.toLowerCase()}`} className="min-h-11 cursor-pointer gap-1.5 text-muted-foreground hover:text-foreground" onClick={onEdit}><Pencil className="h-4 w-4" aria-hidden />Edit</Button>}
      </div>
      {children}
    </section>
  );
}
function Choices({ label, need, error, children }: { label: string; need?: string | undefined; error?: string | undefined; children: ReactNode }) {
  return (
    <fieldset data-need={need} className="m-0 min-w-0 space-y-2 border-0 p-0">
      <legend className="text-sm font-medium text-foreground">{label}</legend>
      <div className="flex flex-wrap gap-2">{children}</div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </fieldset>
  );
}
const CHIP = "inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border px-4 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50";
const CHIP_ON = cn(CHIP, "border-primary bg-primary text-primary-foreground");
function Chip({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={selected} onClick={onClick} className={selected ? CHIP_ON : cn(CHIP, "border-border bg-background text-foreground hover:bg-muted")}>
      {selected && <Check className="h-3.5 w-3.5" aria-hidden />}{children}
    </button>
  );
}
