/** The rules behind the one review screen: what a résumé adds, what we fill in for the candidate, and what stops publishing. */
import { describe, expect, it } from "vitest";
import { planResumeMerge } from "./resume-merge";
import { answeredSections, effectivePreferences, gapsOf, publishLabel, setRemote, addPlace, removePlace } from "./review-rules";
import { acceptPayload, proposalItems } from "./SourceReview";
import { sectionValue } from "@/lib/candidate-profile-api";
import { preferenceSectionSchema } from "@shared/candidate-spark-v3";
import { manualProfileSchema } from "@shared/candidate-profile";
import { EMPTY_PROFILE } from "./ProfessionalDetailsForm";
import { DEFAULT_PREFERENCES } from "./PreferencesForm";

const row = (over: Record<string, unknown> = {}) => ({ id: "11111111-1111-4111-8111-111111111111", employer: "Razorpay", title: "Senior Software Engineer", description: "",
  start: { value: "2022-04", precision: "month" }, end: null, current: true, ...over });
const PUNE = { city: "Pune", countryCode: "IN", displayCountry: "India" };
const profile = (over: Record<string, unknown> = {}) => ({ ...EMPTY_PROFILE, displayName: "Test Person", currentLocation: PUNE, skills: ["Python"], employment: [row()], ...over }) as any;
const source = { resumeVersionId: "p", extractionVersion: "1" };
const job = (over: Record<string, unknown> = {}) => ({ id: "r1", source, evidence: "q", kind: "employment", employer: "Razorpay", title: "Senior Software Engineer", start: "2022-04", end: null, current: true, ...over }) as any;

describe("what a résumé adds", () => {
  it("doesn't add a job the profile already has, however it's abbreviated", () => {
    expect(planResumeMerge(profile(), [job({ employer: "razorpay pvt. ltd.", title: "Sr. Software Engineer" })]).decisions).toEqual({ r1: "remove" });
  });
  it("adds a different job at the same employer, and the same title at a different one", () => {
    const plan = planResumeMerge(profile(), [job({ title: "Software Engineer", start: "2019", end: "2022", current: false }), job({ id: "r2", employer: "Freshworks" })]);
    expect(plan.decisions).toEqual({ r1: "keep", r2: "keep" });
    expect(plan.conflicts).toEqual([]);
  });
  it("keeps a second stint in the same job when the dates don't overlap", () => {
    expect(planResumeMerge(profile(), [job({ start: "2015", end: "2017", current: false })]).decisions).toEqual({ r1: "keep" });
  });
  it("asks which dates are right when the same job has two, and changes nothing until they choose", () => {
    const p = profile(), plan = planResumeMerge(p, [job({ start: "2021-01" })]);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0]).toMatchObject({ label: "Senior Software Engineer at Razorpay: dates", profileValue: "Apr 2022 – Present", resumeValue: "Jan 2021 – Present" });
    expect(plan.conflicts[0]!.apply(p).employment[0]!.start).toEqual({ value: "2021-01", precision: "month" });
    expect(plan.fill(p)).toEqual(p);
  });
  const when = (p: any, n = 0) => { const { start, end, current } = p.employment[n]; return [start?.value ?? null, end?.value ?? null, current]; };
  const valid = (p: any) => expect(manualProfileSchema.safeParse(p).success).toBe(true);
  it("fills in dates the profile doesn't have, without asking", () => {
    const p = profile({ employment: [row({ start: null, current: false })] }), plan = planResumeMerge(p, [job({ start: "2020", end: "2022", current: false })]);
    expect(plan.conflicts).toEqual([]); expect(plan.decisions).toEqual({ r1: "remove" });
    expect(when(plan.fill(p))).toEqual(["2020", "2022", false]); valid(plan.fill(p));
  });
  it("still there on one, left on the other: always asked, both ways round, and each answer is a valid job", () => {
    const here = profile({ employment: [row({ start: { value: "2020", precision: "year" } })] }), left = planResumeMerge(here, [job({ start: "2020", end: "2022", current: false })]);
    expect(left.conflicts[0]).toMatchObject({ profileValue: "2020 – Present", resumeValue: "2020 – 2022" });
    expect(when(left.conflicts[0]!.apply(here))).toEqual(["2020", "2022", false]); valid(left.conflicts[0]!.apply(here));
    const gone = profile({ employment: [row({ start: { value: "2020", precision: "year" }, end: { value: "2022", precision: "year" }, current: false })] }), back = planResumeMerge(gone, [job({ start: "2020" })]);
    expect(when(back.conflicts[0]!.apply(gone))).toEqual(["2020", null, true]); valid(back.conflicts[0]!.apply(gone));
  });
  it("a missing start is filled even while the end is being asked about", () => {
    const p = profile({ employment: [row({ start: null })] }), plan = planResumeMerge(p, [job({ start: "2020", end: "2022", current: false })]);
    expect(when(plan.fill(p))).toEqual(["2020", null, true]); expect(plan.conflicts).toHaveLength(1);
    expect(when(plan.conflicts[0]!.apply(plan.fill(p)))).toEqual(["2020", "2022", false]);
  });
  it("a degree still going isn't contradicted by its expected end date", () => {
    const p = profile({ education: [{ id: "22222222-2222-4222-8222-222222222222", institution: "IIT Delhi", qualification: "B.Tech", description: "", start: null, end: null, current: true }] });
    const plan = planResumeMerge(p, [{ id: "x", source, evidence: "q", kind: "education", institution: "IIT Delhi", qualification: "B.Tech", start: "2025", end: "2099" } as any]);
    expect(plan.conflicts).toEqual([]); expect(plan.fill(p).education[0]).toMatchObject({ start: { value: "2025" }, end: null, current: true }); valid(plan.fill(p));
  });
  it("takes the more exact of two dates that agree", () => {
    const p = profile({ employment: [row({ start: { value: "2022", precision: "year" } })] });
    expect(when(planResumeMerge(p, [job({ start: "2022-04" })]).fill(p))).toEqual(["2022-04", null, true]);
  });
  it("keeps both jobs when putting their dates together would make no sense", () => {
    const p = profile({ employment: [row({ start: null, end: { value: "2015", precision: "year" }, current: false })] });
    const plan = planResumeMerge(p, [job({ start: "2020", end: null, current: true })]);
    expect(plan.decisions).toEqual({ r1: "keep" }); expect(plan.fill(p)).toEqual(p);
  });
  it("two stints on the résumé never collapse into one job", () => {
    const p = profile({ employment: [row({ start: null, current: false })] });
    const plan = planResumeMerge(p, [job({ start: "2015", end: "2017", current: false }), job({ id: "r2", start: "2020", end: "2022", current: false })]);
    expect(plan.decisions).toEqual({ r1: "remove", r2: "keep" }); expect(when(plan.fill(p))).toEqual(["2015", "2017", false]);
  });
  it("a year and a month in that year are the same date", () => {
    expect(planResumeMerge(profile(), [job({ start: "2022" })]).conflicts).toEqual([]);
  });
  it("fills in what they did when LinkedIn left it empty, and never replaces their own words", () => {
    const fill = planResumeMerge(profile(), [job({ description: "Built payouts" })]);
    expect(fill.fill(profile()).employment[0]!.description).toBe("Built payouts");
    const own = profile({ employment: [row({ description: "My words" })] }), other = planResumeMerge(own, [job({ description: "Built payouts" })]);
    expect(other.fill(own).employment[0]!.description).toBe("My words");
    expect(other.wording).toEqual([{ rowId: own.employment[0].id, text: "Built payouts" }]);
    expect(planResumeMerge(own, [job({ description: "my  words" })]).wording).toEqual([]);
  });
  it("two cities are a choice; one city is used as it is", () => {
    const loc = { id: "l1", source, evidence: "q", kind: "location", city: "Mumbai", countryCode: "IN", displayCountry: "India" } as any;
    const two = planResumeMerge(profile(), [loc]);
    expect(two.decisions).toEqual({ l1: "remove" });
    expect(two.conflicts[0]).toMatchObject({ label: "Your current city", profileValue: "Pune, India", resumeValue: "Mumbai, India" });
    const one = planResumeMerge(profile({ currentLocation: null }), [loc]);
    expect(one.decisions).toEqual({ l1: "keep" });
    expect(one.conflicts).toEqual([]);
  });
  it("uses the résumé's name, headline and LinkedIn link only where the profile has none", () => {
    const basics = [{ id: "b1", kind: "displayName", value: "R Name" }, { id: "b2", kind: "headline", value: "Engineer" }, { id: "b3", kind: "linkedinUrl", value: "https://linkedin.com/in/x" }] as any;
    expect(planResumeMerge(profile(), [], basics).decisions).toEqual({ b2: "keep", b3: "keep" });
  });
  it("doesn't add the same degree twice", () => {
    const p = profile({ education: [{ id: "e", institution: "IIT Madras", qualification: "B.Tech", description: "", start: null, end: null, current: false }] });
    const edu = { id: "x1", source, evidence: "q", kind: "education", institution: "IIT  Madras", qualification: "B.Tech", start: "2015", end: "2019" } as any;
    const plan = planResumeMerge(p, [edu, { ...edu, id: "x2", qualification: "M.Tech" }]);
    expect(plan.decisions).toEqual({ x1: "remove", x2: "keep" });
    expect(plan.fill(p).education[0]).toMatchObject({ start: { value: "2015" }, end: { value: "2019" } });
    const bare = profile({ education: [{ ...p.education[0], qualification: "" }] });
    expect(planResumeMerge(bare, [edu]).fill(bare).education[0]!.qualification).toBe("B.Tech");
  });
  it("a project the profile already names gains the résumé's description", () => {
    const p = profile({ projects: [{ id: "p", name: "Ledger", description: "", start: null, end: null, current: false }] });
    const plan = planResumeMerge(p, [{ id: "x", source, evidence: "q", kind: "project", value: "ledger", description: "Double entry" } as any]);
    expect(plan.decisions).toEqual({ x: "remove" }); expect(plan.fill(p).projects[0]!.description).toBe("Double entry");
  });
});

describe("the résumé's accept command", () => {
  const f = (factId: string, kind: string, value: unknown) => ({ factId, kind, targetRowId: null, value, evidence: [{ quote: "q" }] });
  const p = { schemaVersion: 1, proposalId: "p", sourceId: "s", sourceVersion: 1, proposalHash: "h", reviewNotes: [], expiresAt: "",
    facts: [f("n", "displayName", "R Name"), f("s", "skill", "Go"), f("e", "employment", { employer: "A", title: "B", description: "Did C", start: null, end: null, current: false })] } as any;
  it("takes a name only when it was asked for, so other screens never accept one unseen", () => {
    expect(acceptPayload(p, {}, {}, null).selectedFactIds).toEqual(["s", "e"]);
    expect(acceptPayload(p, { n: "keep" }, {}, null).selectedFactIds).toEqual(["n", "s", "e"]);
  });
  it("carries what the résumé says they did", () => {
    expect(proposalItems(p).find(i => i.id === "e")).toMatchObject({ description: "Did C" });
  });
});

describe("what we fill in for them", () => {
  const untouched = {};
  it("their current title, their city plus remote, permanent work", () => {
    const p = effectivePreferences(profile(), DEFAULT_PREFERENCES, untouched);
    expect(p).toMatchObject({ desiredRoles: ["Senior Software Engineer"], workArrangements: ["remote", "hybrid", "onsite"], employmentTypes: ["permanent"],
      locations: { mode: "specific", places: [{ city: "Pune", countryCode: "IN" }] }, remoteRegions: { mode: "countries", countries: ["IN"] } });
  });
  it("never overrides what they chose", () => {
    const mine = { ...DEFAULT_PREFERENCES, desiredRoles: ["CTO"], employmentTypes: ["contract"] } as any;
    const p = effectivePreferences(profile(), mine, { roles: true, type: true });
    expect(p.desiredRoles).toEqual(["CTO"]); expect(p.employmentTypes).toEqual(["contract"]);
    expect(p.workArrangements).toContain("remote");
  });
  it("every section the server needs is one it accepts", () => {
    const p = effectivePreferences(profile(), DEFAULT_PREFERENCES, untouched);
    for (const section of answeredSections) expect(preferenceSectionSchema.safeParse({ section, answered: true, value: sectionValue(section, p) }).success, section).toBe(true);
    expect(answeredSections).toHaveLength(7);
  });
  it("remote and places can each be turned off, but not into something that can't be saved", () => {
    const p = effectivePreferences(profile(), DEFAULT_PREFERENCES, untouched);
    const onlyCity = setRemote(p, false, "IN");
    expect(onlyCity).toMatchObject({ workArrangements: ["hybrid", "onsite"], remoteRegions: null });
    const onlyRemote = removePlace(p, 0);
    expect(onlyRemote).toMatchObject({ workArrangements: ["remote"], locations: { mode: "anywhere" } });
    expect(addPlace(onlyRemote, { city: "Dubai", countryCode: "AE" })).toMatchObject({ workArrangements: ["remote", "hybrid", "onsite"], locations: { mode: "specific", places: [{ city: "Dubai", countryCode: "AE" }] } });
    expect(addPlace(p, { city: "pune", countryCode: "IN" })).toBe(p);
  });
});

describe("what stops publishing", () => {
  const prefs = (p: any, over = {}) => ({ ...effectivePreferences(p, DEFAULT_PREFERENCES, {}), ...over }) as any;
  it("nothing, when the lookup found everything", () => {
    expect(gapsOf(profile(), prefs(profile()), {})).toEqual([]);
    expect(publishLabel([])).toBe("Save and publish");
  });
  it("a missing city comes first and is what the button says", () => {
    const p = profile({ currentLocation: null, displayName: "", skills: [], employment: [] });
    const gaps = gapsOf(p, prefs(p), {});
    expect(gaps).toEqual(["city", "name", "skills", "roles"]);
    expect(publishLabel(gaps)).toBe("Add your city to publish");
  });
  it("the visa question only for a country that isn't home, and only until it's answered", () => {
    const abroad = addPlace(prefs(profile()), { city: "Dubai", countryCode: "AE" });
    expect(gapsOf(profile(), abroad, {})).toEqual(["visa"]);
    expect(gapsOf(profile(), abroad, { AE: "not_sure" })).toEqual([]);
  });
  it("a missing LinkedIn link never does", () => {
    expect(gapsOf(profile({ linkedinUrl: null }), prefs(profile()), {})).toEqual([]);
  });
});
