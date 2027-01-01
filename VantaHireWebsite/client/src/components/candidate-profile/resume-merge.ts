// What a résumé adds to the profile, decided for the candidate so there is no separate résumé
// review screen: new facts are kept, ones the profile already has are left out (the server only
// drops exact copies), and only a real disagreement is a question. Pure: changes nothing itself.
import type { ManualProfile } from "@/lib/candidate-profile-api";
import type { ResumeItem } from "./OnboardingWizard";
import { dateRange } from "./ProfileOverview";

export type Decisions = Record<string, "keep" | "remove">;
/** A name, headline or LinkedIn link the résumé states; used only where the profile has none. */
export type ResumeBasic = { id: string; kind: "displayName" | "headline" | "linkedinUrl"; value: string };
/** `need`: what the publish button says until it's answered. */
export type Conflict = { id: string; label: string; need: string; profileValue: string; resumeValue: string; apply: (p: ManualProfile) => ManualProfile };
/** The résumé's text for a job whose own words were kept; `undo` once they've swapped. */
export type Wording = { rowId: string; text: string; undo?: boolean };
export type MergePlan = { decisions: Decisions; conflicts: Conflict[]; wording: Wording[];
  /** Adds what the résumé says about something already on the profile, only where nothing is written. */
  fill: (p: ManualProfile) => ManualProfile };

const words = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, " ").trim();
const COMPANY_SUFFIX = /\b(pvt|private|ltd|limited|inc|llc|llp|corp|corporation|gmbh|plc)\b/g;
const employerKey = (s: string) => words(words(s).replace(COMPANY_SUFFIX, " ")) || words(s);
const titleKey = (s: string) => words(s).replace(/\bsr\b/g, "senior").replace(/\bjr\b/g, "junior");

type Span = { start: string | null; end: string | null; current: boolean };
/** Unknown dates overlap: without them we can't say it's a different stint. */
function overlaps(a: Span, b: Span): boolean {
  const from = (s: Span) => s.start ?? "0000", to = (s: Span) => s.current || !s.end ? "9999-99" : `${s.end}-99`.slice(0, s.end.length === 4 ? 7 : s.end.length);
  if (!a.start || !b.start) return true;
  return from(a) <= to(b) && from(b) <= to(a);
}
/** 2022 and 2022-04 agree; 2021 and 2022-04 don't. */
const sameDate = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);
const exact = (a: string | null, b: string | null) => !a || !b ? a ?? b : b.length > a.length ? b : a;
const dateOf = (v: string) => ({ value: v, precision: (v.length === 4 ? "year" : v.length === 7 ? "month" : "day") as "year" | "month" | "day" });
const spanOf = (r: Pick<ManualProfile["employment"][number], "start" | "end" | "current">): Span => ({ start: r.start?.value ?? null, end: r.end?.value ?? null, current: r.current });
/** Only what differs, so a date that stays keeps its own precision. */
const withSpan = <R extends Pick<ManualProfile["employment"][number], "start" | "end" | "current">>(r: R, s: Span): R => ({ ...r, current: s.current,
  start: s.start === (r.start?.value ?? null) ? r.start : s.start ? dateOf(s.start) : null, end: s.end === (r.end?.value ?? null) ? r.end : s.end ? dateOf(s.end) : null });
const rangeText = (s: Span) => dateRange(withSpan({ start: null, end: null, current: false }, s) as never);
/** The server's rule for a row's dates. */
const sensible = (s: Span) => !(s.current && s.end) && (!s.start || !s.end || `${s.end}-99-99`.slice(0, 10) >= `${s.start}-01-01`.slice(0, 10));

/** Two sets of dates for the same thing. `filled`: the profile's, plus what only the résumé knows.
 * `resume`: the résumé's, plus what only the profile knows; set when the two disagree. "Still there"
 * and an end date are one fact, so a choice never mixes them. Null: they can't be the same stint. */
function mergeSpans(mine: Span, theirs: Span): { filled: Span; resume: Span | null } | null {
  const knows = (s: Span) => s.current || !!s.end;
  const startsApart = !!mine.start && !!theirs.start && !sameDate(mine.start, theirs.start);
  // An end date still to come (a degree in progress, say) doesn't contradict "Present".
  const open = (s: Span, other: Span) => s.current && !!other.end && other.end > new Date().toISOString().slice(0, other.end.length);
  const endsApart = knows(mine) && knows(theirs) && !(mine.current && theirs.current) && !open(mine, theirs) && !open(theirs, mine)
    && (mine.current !== theirs.current || !sameDate(mine.end!, theirs.end!));
  const ending = (a: Span, b: Span) => !knows(a) ? { end: b.end, current: b.current } : a.current ? { end: null, current: true } : { end: endsApart || !b.end ? a.end : exact(a.end, b.end), current: false };
  const join = (a: Span, b: Span): Span => ({ start: startsApart ? a.start : exact(a.start, b.start), ...ending(a, b) });
  const filled = join(mine, theirs), resume = startsApart || endsApart ? join(theirs, mine) : null;
  return sensible(filled) && (!resume || sensible(resume)) ? { filled, resume } : null;
}

export function planResumeMerge(profile: ManualProfile, items: ResumeItem[], basics: ResumeBasic[] = []): MergePlan {
  const decisions: Decisions = {}, conflicts: Conflict[] = [], wording: Wording[] = [];
  // What each matched row gains, by row id. A row is matched once: a second stint stays its own row.
  const gains = new Map<string, <R extends ManualProfile["employment"][number]>(r: R) => R>(), degrees = new Map<string, string>();
  type Kind = "employment" | "education" | "projects";
  /** The row that is the same thing as this résumé entry, with what the résumé adds to it noted. */
  function match<K extends Kind>(id: string, kind: K, same: (r: ManualProfile[K][number]) => boolean, theirs: Span, text: string | undefined, label: (r: ManualProfile[K][number]) => string) {
    const rows = (profile[kind] as ManualProfile[K][number][]).filter(r => !gains.has(r.id) && same(r) && overlaps(spanOf(r), theirs));
    for (const twin of rows.sort((a, b) => Number(!!b.start) - Number(!!a.start))) {
      const dates = mergeSpans(spanOf(twin), theirs);
      if (!dates) continue;
      decisions[id] = "remove";
      const said = text?.trim() ?? "", own = twin.description.trim();
      gains.set(twin.id, r => ({ ...withSpan(r, dates.filled), description: r.description.trim() ? r.description : said || r.description }));
      if (said && own && words(said) !== words(own) && kind === "employment") wording.push({ rowId: twin.id, text: said });
      const { resume, filled } = dates;
      if (resume) conflicts.push({ id: `${id}:dates`, label: `${label(twin)}: dates`, need: "Choose the right dates to publish", profileValue: rangeText(filled), resumeValue: rangeText(resume),
        apply: p => ({ ...p, [kind]: (p[kind] as ManualProfile["employment"]).map(r => r.id === twin.id ? withSpan(r, resume) : r) }) });
      return twin;
    }
    return undefined;
  }
  for (const it of items) {
    if (it.kind === "conflict") continue;
    decisions[it.id] = "keep";
    if (it.kind === "employment") match(it.id, "employment", r => employerKey(r.employer) === employerKey(it.employer) && titleKey(r.title) === titleKey(it.title), it, it.description, r => `${r.title} at ${r.employer}`);
    if (it.kind === "education") {
      const twin = match(it.id, "education", e => words(e.institution) === words(it.institution) && (!e.qualification || !it.qualification || words(e.qualification) === words(it.qualification)),
        { start: it.start, end: it.end, current: false }, undefined, e => [e.qualification, e.institution].filter(Boolean).join(", "));
      if (twin && !twin.qualification && it.qualification) degrees.set(twin.id, it.qualification);
    }
    if (it.kind === "project") match(it.id, "projects", p => words(p.name) === words(it.value), { start: it.start ?? null, end: it.end ?? null, current: !!it.current }, it.description, p => p.name);
    if (it.kind === "location" && profile.currentLocation) {
      const now = profile.currentLocation, next = { city: it.city, countryCode: it.countryCode, displayCountry: it.displayCountry };
      decisions[it.id] = "remove";
      if (words(now.city) !== words(it.city) || now.countryCode !== it.countryCode) conflicts.push({ id: it.id, label: "Your current city", need: "Choose your current city to publish",
        profileValue: `${now.city}, ${now.displayCountry}`, resumeValue: `${it.city}, ${it.displayCountry}`, apply: p => ({ ...p, currentLocation: next }) });
    }
  }
  for (const b of basics) if (!profile[b.kind]?.trim()) decisions[b.id] = "keep";
  const gain = <R extends { id: string }>(r: R): R => (gains.get(r.id)?.(r as never) as R | undefined) ?? r;
  return { decisions, conflicts, wording, fill: p => !gains.size ? p : { ...p, employment: p.employment.map(gain), projects: p.projects.map(gain),
    education: p.education.map(e => { const r = gain(e); return degrees.has(r.id) && !r.qualification ? { ...r, qualification: degrees.get(r.id)! } : r; }) } };
}
