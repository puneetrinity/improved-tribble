/** Onboarding in four screens: start, is this you (or paste your link), résumé, one review screen that publishes. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { OnboardingWizard, type SaveCommand } from "./OnboardingWizard";
import { EMPTY_PROFILE } from "./ProfessionalDetailsForm";
import { ProfileApiError } from "@/lib/candidate-profile-api";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => undefined; // absent in jsdom; the country list calls it
let root: Root | null = null, host: HTMLDivElement | null = null;
afterEach(() => { vi.useRealTimers(); if (root) act(() => root!.unmount()); root = null; host?.remove(); host = null; vi.unstubAllGlobals(); });
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); }); };
const text = () => (host!.textContent ?? "").replace(/\s+/g, " ");
const button = (name: string | RegExp) => [...host!.querySelectorAll("button")].find(b => typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent ?? ""));
const click = async (name: string | RegExp) => { const b = button(name); expect(b, `button ${name}`).toBeTruthy(); await act(async () => b!.click()); await flush(); };
const set = async (el: Element | null, value: string) => { expect(el).toBeTruthy(); await act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value); el!.dispatchEvent(new Event("input", { bubbles: true })); }); };
const field = (label: string) => { const l = [...host!.querySelectorAll("label")].find(x => x.textContent === label); return l ? document.getElementById(l.htmlFor) : null; };
const enter = async (el: Element | null) => { await act(async () => { el!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); }); };

const LINK = "https://www.linkedin.com/in/test-person";
const PERSON = { ...EMPTY_PROFILE, displayName: "Test Person", headline: "Backend engineer", linkedinUrl: "https://linkedin.com/in/test-person",
  currentLocation: { city: "Pune", countryCode: "IN", displayCountry: "India" }, skills: ["Python"],
  employment: [{ id: "11111111-1111-4111-8111-111111111111", employer: "Razorpay", title: "Engineer", description: "", start: { value: "2022", precision: "year" }, end: null, current: true }] } as any;
const FOUND = { profile: PERSON, source: "professional_profile" as const };
const SAVED = (profile: any) => ({ profile, preferences: null, answered: [], authorisation: [] });

async function mount(props: Partial<React.ComponentProps<typeof OnboardingWizard>> = {}) {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const saves: SaveCommand[] = [], confirms: any[] = []; let v = 0;
  const onSave = props.onSave ?? (async (c: SaveCommand) => { saves.push(c); v++; return c.kind === "profile_draft" ? { profileVersion: `p${v}` } : { preferencesVersion: `q${v}` }; });
  const onConfirm = props.onConfirm ?? (async (c: any) => { confirms.push(c); });
  const base = { firstName: "Test", imported: FOUND, consentVersion: "2", discovery: "ready" as const, ...props, onSave, onConfirm };
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => root!.render(<OnboardingWizard {...base} />)); await flush();
  return { saves, confirms, rerender: async (p: Partial<typeof base>) => { await act(async () => root!.render(<OnboardingWizard {...base} {...p} />)); await flush(); } };
}
const sections = (saves: SaveCommand[]) => saves.flatMap(c => c.kind === "preference_sections" ? c.sections : []);
const resume = (items: any[] = [], more: any = {}) => ({ readResume: async () => ({ resumeVersionId: "r1", items, ...more }), acceptResume: vi.fn(async (_id: string, _d: any) => PERSON) });
const pickFile = async () => { const input = host!.querySelector('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [new File(["x"], "cv.pdf", { type: "application/pdf" })], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); }); await flush(); };

describe("when the email lookup finds them", () => {
  it("goes start → is this you → review → published, with nothing to type", async () => {
    const t = await mount();
    await click("Let's start");
    expect(text()).toContain("Is this you?");
    expect(text()).not.toContain("something's wrong");
    await click("Yes, this is me");
    expect(text()).toContain("Review and publish");
    expect(host!.querySelector(`a[href="${PERSON.linkedinUrl}"]`)).toBeTruthy();
    expect(button(/remove.*linkedin/i)).toBeUndefined();
    await click("Save and publish");
    expect(sections(t.saves).sort()).toEqual(["arrangement", "availability", "compensation", "employment_types", "location", "relocation", "roles"]);
    expect(t.confirms).toHaveLength(1);
    const prefs = t.saves.find(c => c.kind === "preference_sections") as any;
    expect(prefs.preferences).toMatchObject({ desiredRoles: ["Engineer"], employmentTypes: ["permanent"], compensation: { mode: "open_to_discussion" } });
  });
  it("says what was assumed, so nothing is saved for them unseen", async () => {
    await mount({ saved: SAVED(PERSON) });
    expect(text()).toContain("pay, start date and moving city as open to discuss");
    expect(text()).toContain("Only you see this");
  });
  it("'Not me' drops the whole match, link included, and asks for their link", async () => {
    const rejectLookup = vi.fn(async () => true), lookupByLinkedin = vi.fn(async () => "none" as const);
    const t = await mount({ rejectLookup, lookupByLinkedin });
    await click("Let's start"); await click("Not me");
    expect(rejectLookup).toHaveBeenCalledOnce();
    expect(text()).toContain("Paste your LinkedIn link and we'll fill this in for you");
    await click("I don't have LinkedIn");
    expect(text()).not.toContain("Razorpay");
    expect(text()).toContain("Review and publish");
    expect(JSON.stringify(t.saves)).not.toContain("test-person");
  });
});

describe("when the email lookup finds nothing", () => {
  it("looks up the pasted link once, and keeps the link even when that finds nothing", async () => {
    const lookupByLinkedin = vi.fn(async () => "none" as const);
    const t = await mount({ imported: "none", linkedinAllowed: true, lookupByLinkedin });
    await click("Let's start");
    await set(document.getElementById("linkedin-url"), "linkedin.com/in/test-person"); await click("Find me");
    expect(lookupByLinkedin).toHaveBeenCalledExactlyOnceWith(LINK);
    expect(text()).toContain("We've kept your LinkedIn link");
    expect(text()).toContain("Review and publish");
    await fillMinimum(); await click("Save and publish");
    expect(t.saves.filter(c => c.kind === "profile_draft").at(-1)).toMatchObject({ profile: { linkedinUrl: LINK, displayName: "New Person", skills: ["Sales"] } });
    expect(t.confirms).toHaveLength(1);
  });
  it("without a lookup left, still asks for the link and keeps it, but buys nothing", async () => {
    const lookupByLinkedin = vi.fn();
    await mount({ imported: "none", linkedinAllowed: false, lookupByLinkedin });
    await click("Let's start");
    await set(document.getElementById("linkedin-url"), LINK); await click("Continue");
    expect(lookupByLinkedin).not.toHaveBeenCalled();
    expect(host!.querySelector(`a[href="${LINK}"]`)).toBeTruthy();
  });
  it("someone without LinkedIn can still publish", async () => {
    const t = await mount({ imported: "none", lookupByLinkedin: vi.fn() });
    await click("Let's start"); await click("I don't have LinkedIn");
    await fillMinimum(); await click("Save and publish");
    expect(t.confirms).toHaveLength(1);
    expect(t.saves.filter(c => c.kind === "profile_draft").at(-1)).toMatchObject({ profile: { linkedinUrl: null } });
  });
  it("a link that isn't a profile link is refused in place", async () => {
    const lookupByLinkedin = vi.fn();
    await mount({ imported: "none", lookupByLinkedin });
    await click("Let's start"); await set(document.getElementById("linkedin-url"), "linkedin.com/company/x"); await click("Find me");
    expect(host!.querySelector('[role="alert"]')!.textContent).toContain("linkedin.com/in/your-name");
    expect(lookupByLinkedin).not.toHaveBeenCalled();
  });
  it("a link lookup that couldn't be reached can be tried again, or left without losing the link", async () => {
    const lookupByLinkedin = vi.fn(async () => { throw new ProfileApiError(503, null); });
    await mount({ imported: "none", lookupByLinkedin });
    await click("Let's start"); await set(document.getElementById("linkedin-url"), LINK); await click("Find me");
    expect(text()).toContain("We couldn't check that link");
    await click("Try again"); expect(lookupByLinkedin).toHaveBeenCalledTimes(2);
    await click("Continue without it");
    expect(host!.querySelector(`a[href="${LINK}"]`)).toBeTruthy();
  });
});

/** The empty fallback: name, city and country, a skill and a role. */
async function fillMinimum() {
  await set(field("Current city"), "Pune");
  await act(async () => (field("Current country") as HTMLButtonElement).click()); await flush();
  const search = document.querySelector('[cmdk-input], input[placeholder*="ountry"]'); await set(search, "India");
  await act(async () => ([...document.querySelectorAll("[cmdk-item]")].find(x => x.textContent === "India") as HTMLElement).click()); await flush();
  await set(field("Name"), "New Person");
  await set(field("Skills"), "Sales"); await enter(field("Skills"));
  await set(field("Roles you want"), "Sales manager"); await enter(field("Roles you want")); await flush();
}

describe("the résumé step", () => {
  const skill = (value: string) => ({ id: value, kind: "skill", value, evidence: value, source: { resumeVersionId: "r1", extractionVersion: "1" } });
  it("is optional after a match, and the main way in without one", async () => {
    await mount({ ...resume() });
    await click("Let's start"); await click("Yes, this is me");
    expect(text()).toContain("Add your résumé"); expect(text()).toContain("Optional");
    await click("Skip for now"); expect(text()).toContain("Review and publish");
    act(() => root!.unmount()); host!.remove();
    await mount({ imported: "none", ...resume() });
    await click("Let's start"); await click("I don't have LinkedIn");
    expect(text()).toContain("Upload your résumé and we'll fill in your profile");
    await click("I'll type it myself"); expect(text()).toContain("Review and publish");
  });
  it("goes straight to the review screen, marked, with no separate list to work through", async () => {
    const accepted = { ...PERSON, skills: ["Python", "Go"], employment: [...PERSON.employment, { ...PERSON.employment[0], id: "22222222-2222-4222-8222-222222222222", employer: "Freshworks", current: false }] };
    const r = resume([skill("Go")]); r.acceptResume.mockResolvedValue(accepted);
    await mount({ ...r });
    await click("Let's start"); await click("Yes, this is me"); await pickFile(); await click("Continue");
    expect(r.acceptResume).toHaveBeenCalledExactlyOnceWith("r1", { Go: "keep" }, {});
    expect(text()).toContain("Review and publish"); expect(text()).toContain("Freshworks");
    expect(host!.textContent!.match(/From your résumé/g)).toHaveLength(1);
    await click("Back"); await click("Continue");
    expect(r.acceptResume).toHaveBeenCalledOnce();
  });
  it("a date the two disagree on is one tap on the review screen", async () => {
    const r = resume([{ id: "e", kind: "employment", employer: "Razorpay", title: "Engineer", start: "2020", end: null, current: true, evidence: "q", source: {} }]);
    const t = await mount({ ...r });
    await click("Let's start"); await click("Yes, this is me"); await pickFile(); await click("Continue");
    expect(text()).toContain("Engineer at Razorpay: dates");
    await click("Choose the right dates to publish"); expect(t.confirms).toHaveLength(0);
    await click(/Your résumé\s*2020/);
    expect(text()).not.toContain("Engineer at Razorpay: dates");
    await click("Save and publish");
    expect((t.saves.filter(c => c.kind === "profile_draft").at(-1) as any).profile.employment[0].start).toEqual({ value: "2020", precision: "year" });
  });
});

it("after an answer, the keyboard goes to what's next instead of the top of the page", async () => {
  const own = { ...PERSON, employment: [PERSON.employment[0], { ...PERSON.employment[0], id: "33333333-3333-4333-8333-333333333333", employer: "Freshworks" }] };
  const item = (id: string, employer: string) => ({ id, kind: "employment", employer, title: "Engineer", start: "2010", end: null, current: true, evidence: "q", source: {} });
  const open = async () => { const r = resume([item("a", "Razorpay"), item("b", "Freshworks")]); r.acceptResume.mockResolvedValue(own);
    await mount({ imported: { ...FOUND, profile: own }, ...r }); await click("Let's start"); await click("Yes, this is me"); await pickFile(); await click("Continue"); };
  const focused = () => document.activeElement?.textContent ?? "";
  // Answered on the way down the page: on to the next question, then to the part right after them.
  await open(); await click(/Your résumé\s*2010/);
  expect(document.activeElement?.closest("section")?.getAttribute("aria-label")).toBe("Engineer at Freshworks: dates");
  await click(/LinkedIn profile/); expect(focused()).toBe("What recruiters see");
});
it("after answering because they pressed publish, the keyboard goes back to publish", async () => {
  const r = resume([{ id: "a", kind: "employment", employer: "Razorpay", title: "Engineer", start: "2010", end: null, current: true, evidence: "q", source: {} }]); r.acceptResume.mockResolvedValue(PERSON);
  await mount({ ...r }); await click("Let's start"); await click("Yes, this is me"); await pickFile(); await click("Continue");
  await click("Choose the right dates to publish"); await click(/Your résumé\s*2010/);
  expect(document.activeElement).toBe(button("Save and publish"));
});
it("their own words stay, and the résumé's are one tap away on the same job", async () => {
  const own = { ...PERSON, employment: [{ ...PERSON.employment[0], description: "My words" }] };
  const r = resume([{ id: "e", kind: "employment", employer: "Razorpay", title: "Engineer", start: "2022", end: null, current: true, description: "Built payouts", evidence: "q", source: {} }]); r.acceptResume.mockResolvedValue(own);
  await mount({ imported: { ...FOUND, profile: own }, ...r });
  await click("Let's start"); await click("Yes, this is me"); await pickFile(); await click("Continue");
  expect(text()).toContain("My words"); await click("Use my résumé's wording");
  expect(text()).toContain("Built payouts"); expect(text()).not.toContain("My words"); expect(button("Save and publish")).toBeTruthy();
  await click("Go back to my own wording"); expect(text()).toContain("My words"); expect(text()).not.toContain("Built payouts");
});

describe("the review screen", () => {
  const noCity = { ...PERSON, currentLocation: null };
  it("a missing city is first, says it's needed, and is what the button asks for", async () => {
    const t = await mount({ saved: SAVED(noCity) });
    expect(host!.querySelector("input")).toBe(field("Current city"));
    expect(text()).toContain("Needed");
    await click("Add your city to publish");
    expect(document.activeElement).toBe(field("Current city"));
    expect(text()).toContain("Add your city");
    expect(t.confirms).toHaveLength(0);
  });
  it("asks about a visa only for another country, inside the same screen", async () => {
    const t = await mount({ saved: SAVED(PERSON) });
    expect(text()).not.toContain("Can you work in");
    await click("Add a place"); await set(field("City"), "Dubai");
    await act(async () => (field("Country") as HTMLButtonElement).click()); await flush();
    await set(document.querySelector('[cmdk-input], input[placeholder*="ountry"]'), "United Arab");
    await act(async () => ([...document.querySelectorAll("[cmdk-item]")].find(x => /United Arab/.test(x.textContent!)) as HTMLElement).click()); await flush();
    await click("Add");
    expect(text()).toContain("Can you work in United Arab Emirates?");
    await click("Answer the visa question to publish"); expect(t.confirms).toHaveLength(0);
    await click("I'd need a visa"); await click("Save and publish");
    expect(t.saves.find(c => c.kind === "work_authorisation")).toMatchObject({ entries: [{ countryCode: "AE", status: "needs_visa" }] });
    expect(t.confirms).toHaveLength(1);
  });
  it("won't publish over an edit that's still open", async () => {
    const t = await mount({ saved: SAVED(PERSON) });
    await act(async () => host!.querySelector<HTMLButtonElement>('[aria-label="Edit work experience"]')!.click()); await flush();
    const title = [...host!.querySelectorAll("input")].find(i => i.value === "Engineer")!; await set(title, "Lead Engineer");
    await click("Save and publish");
    expect(t.confirms).toHaveLength(0);
    expect(text()).toContain("Save or cancel your open changes first");
    await click("Save"); await click("Save and publish");
    expect((t.saves.filter(c => c.kind === "profile_draft").at(-1) as any).profile.employment[0].title).toBe("Lead Engineer");
    expect(t.confirms).toHaveLength(1);
  });
  it("a failed save keeps everything on screen; trying again sends the same request", async () => {
    const keys: string[] = []; let n = 0;
    const t = await mount({ saved: SAVED(PERSON), onSave: async c => { keys.push(c.idempotencyKey); if (++n === 1) throw new TypeError("network"); return { preferencesVersion: "q" }; } });
    await click("Save and publish");
    expect(text()).toContain("Couldn't save"); expect(text()).toContain("Razorpay"); expect(t.confirms).toHaveLength(0);
    await click("Try again");
    expect(keys[1]).toBe(keys[0]); expect(t.confirms).toHaveLength(1);
  });
  it("an uncertain publish is retried as the same confirmation", async () => {
    const sent: any[] = [];
    await mount({ saved: SAVED(PERSON), onConfirm: async c => { sent.push(c); if (sent.length === 1) throw new TypeError("lost"); } });
    await click("Save and publish"); await click("Try again");
    expect(sent).toHaveLength(2); expect(sent[1]).toEqual(sent[0]);
  });
  it("a profile changed in another tab asks for a reload, not another try", async () => {
    await mount({ saved: SAVED(PERSON), onSave: async () => { throw new ProfileApiError(409, "stale_edit"); } });
    await click("Save and publish");
    expect(text()).toContain("changed in another tab"); expect(button("Try again")).toBeUndefined(); expect(button("Reload")).toBeTruthy();
  });
  it("only promises recruiter search when it's on", async () => {
    await mount({ saved: SAVED(PERSON), discovery: "ready" }); expect(text()).toContain("recruiters on ealana can find you");
    act(() => root!.unmount()); host!.remove();
    await mount({ saved: SAVED(PERSON), discovery: "not_ready" }); expect(text()).not.toContain("recruiters on ealana can find you");
  });
  it("saves quietly while they read, so publishing sends only the rest", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const t = await mount({ saved: SAVED(PERSON) });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); }); await flush();
    const before = t.saves.length; expect(before).toBeGreaterThan(0); expect(text()).not.toContain("Saving");
    await click("Save and publish");
    expect(t.saves).toHaveLength(before); expect(t.confirms).toHaveLength(1);
  });
});

describe("slow lookup", () => {
  it("offers a way on while it's still looking", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount({ imported: null });
    await click("Let's start"); expect(text()).toContain("Finding you");
    await act(async () => { await vi.advanceTimersByTimeAsync(8100); }); await flush();
    await click("Add my details myself"); expect(text()).toContain("Review and publish");
  });
});
