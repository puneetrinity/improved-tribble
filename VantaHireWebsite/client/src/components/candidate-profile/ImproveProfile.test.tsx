/** After onboarding: optional cards, one question at a time, and connecting an assistant. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ImproveCards, OneQuestion, QuickQuestion, improveItems, type ImproveKey } from "./ImproveProfile";
import { ConnectAssistant } from "./ConnectAssistant";
import { PortalPrompt } from "@/components/candidate-portal/CandidatePortal";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => undefined;
let root: Root | null = null, host: HTMLDivElement | null = null;
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { if (root) act(() => root!.unmount()); root = null; host?.remove(); host = null; vi.unstubAllGlobals(); });
const flush = async (n = 15) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); }); };
const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const button = (name: string) => [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === name);
const click = async (name: string) => { const b = button(name); expect(b, name).toBeTruthy(); await act(async () => b!.click()); await flush(); };
const type = async (el: Element | null, value: string) => { expect(el).toBeTruthy(); const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value); el!.dispatchEvent(new Event("input", { bubbles: true })); }); };
const render = async (node: React.ReactNode) => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root!.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>)); await flush(); };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const ROLE = { id: "11111111-1111-4111-8111-111111111111", employer: "Razorpay", title: "Engineer", description: "", start: { value: "2022", precision: "year" }, end: null, current: true };
const DOC = { displayName: "Test Person", headline: "", linkedinUrl: "https://linkedin.com/in/test", currentLocation: { city: "Pune", countryCode: "IN", displayCountry: "India" }, skills: ["Python"], employment: [ROLE], education: [], projects: [] };
const a = (value: unknown) => ({ answered: true, value });
const SECTIONS = { roles: a({ desiredRoles: ["Engineer"], preferredSeniority: [] }), location: a({ mode: "anywhere" }), arrangement: a({ workArrangements: ["remote"], remoteRegions: { mode: "worldwide" } }),
  relocation: a({ mode: "discuss", destinations: [] }), employment_types: a(["permanent"]), availability: a({ mode: "unknown" }), compensation: a({ mode: "open_to_discussion" }) };
const spark = (over: any = {}) => ({ draftVersion: 3, profileVersion: 1, preferenceVersion: 1, draft: DOC, confirmedProfile: DOC, draftHash: "a".repeat(64), effectiveConsentRevision: 1, missingFields: [],
  preferenceDraft: { preferenceDraftRevision: 7, preferenceDraftHash: "b".repeat(64), sections: SECTIONS, promotedPreferenceVersion: 1, promotedDraftRevision: 7, exclusions: [] },
  capabilities: { canEdit: true, canConfirm: true, confirmBlockedReason: null, canEnrich: false, canRequestResume: false, canDiscover: true, discoveryBlockedReason: null }, pendingCommands: [], hasMorePendingCommands: false, ...over }) as any;

/** A published profile on a server that unpublishes it on any saved change, until it's confirmed again. */
function server(initial = spark()) {
  const s = structuredClone(initial), actions: string[] = [], bodies: any[] = [], results = new Map<string, any>();
  const post = vi.fn(async (_u: any, init?: RequestInit) => {
    const b = JSON.parse(String(init!.body)); bodies.push(b);
    const known = [...results.entries()].find(([, r]) => r.key === b.idempotencyKey); if (known) return json(202, { commandId: known[0] });
    actions.push(b.payload.section ?? b.action); const id = `c${results.size + 1}`;
    if (b.action === "save_draft") { s.draftVersion++; s.draft = b.payload.profile; s.draftHash = "c".repeat(64); }
    if (b.action === "save_preference_section") { s.preferenceDraft.preferenceDraftRevision++; s.preferenceDraft.sections[b.payload.section] = { answered: true, value: b.payload.value }; }
    if (b.action === "promote_preferences") { s.preferenceVersion++; s.preferenceDraft.promotedPreferenceVersion = s.preferenceVersion; s.preferenceDraft.promotedDraftRevision = s.preferenceDraft.preferenceDraftRevision; }
    if (b.action === "confirm") { s.profileVersion++; s.confirmedProfile = s.draft; }
    results.set(id, { key: b.idempotencyKey, schemaVersion: b.schemaVersion, commandId: id, status: "applied", reason: null, draftVersion: s.draftVersion, profileVersion: s.profileVersion, preferenceVersion: s.preferenceVersion, preferenceDraftRevision: s.preferenceDraft.preferenceDraftRevision });
    return json(202, { commandId: id });
  });
  const get = vi.fn(async (u: any) => { const id = String(u).split("/commands/")[1]; return json(200, id ? results.get(id) : s); });
  return { s, actions, bodies, deps: { postFetcher: post as unknown as typeof fetch, fetcher: get as unknown as typeof fetch, wait: async () => undefined } };
}
async function ask(key: ImproveKey, srv = server()) {
  const done = vi.fn();
  function Host() { const [k, setK] = useState<ImproveKey | null>(key); return <QuickQuestion ask={k} spark={srv.s} onClose={() => setK(null)} onSaved={done} deps={srv.deps} />; }
  await render(<Host />); return { srv, done };
}

describe("which cards are offered", () => {
  it("everything onboarding filled in for them or left out", () => {
    expect(improveItems(spark()).map(i => i.key)).toEqual(["pay", "start", "move", "level", "dealbreakers", "impact"]);
  });
  it("not what they've answered, and never before publishing or while a save is pending", () => {
    const p = spark({ draft: { ...DOC, linkedinUrl: null, employment: [{ ...ROLE, description: "Built payouts" }] }, preferenceDraft: { ...spark().preferenceDraft, exclusions: [{ id: "x", kind: "no_travel" }],
      sections: { ...SECTIONS, compensation: a({ mode: "target" }), availability: a({ mode: "immediate" }), relocation: a({ mode: "no", destinations: [] }), roles: a({ desiredRoles: ["X"], preferredSeniority: ["Senior"] }) } } });
    expect(improveItems(p).map(i => i.key)).toEqual(["linkedin"]);
    expect(improveItems(spark({ profileVersion: 0 }))).toEqual([]);
    expect(improveItems(spark({ pendingCommands: [{}] }))).toEqual([]);
  });
  it("says they're optional, what each is for, and doesn't promise matching that isn't on", async () => {
    const onAsk = vi.fn(); await render(<ImproveCards spark={spark()} matching="not_ready" onAsk={onAsk} />);
    expect(text()).toContain("All optional"); expect(text()).toContain("when job matching is switched on");
    await act(async () => [...document.querySelectorAll("button")].find(b => b.textContent!.includes("The pay you want"))!.click());
    expect(onAsk).toHaveBeenCalledWith("pay");
  });
});

describe("answering one question", () => {
  it("shows only that question, and keeps a published profile published", async () => {
    const { srv, done } = await ask("start");
    expect(text()).toContain("When can you start?"); expect(text()).not.toContain("Salary expectations"); expect(text()).not.toContain("Roles you want");
    await act(async () => ([...document.querySelectorAll('[role="radio"]')].find(r => document.querySelector(`label[for="${r.id}"]`)?.textContent === "Immediately") as HTMLElement).click());
    await click("Save");
    expect(srv.actions).toEqual(["availability", "promote_preferences", "confirm"]);
    expect(srv.s.confirmedProfile).toEqual(srv.s.draft); expect(done).toHaveBeenCalledOnce();
    expect(text()).not.toContain("When can you start?");
  });
  it("never publishes other unconfirmed changes along with the answer", async () => {
    const srv = server(spark({ draft: { ...DOC, headline: "Half-finished" } })); await ask("level", srv);
    const input = document.querySelector("form input"); await type(input, "Senior"); await act(async () => { input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await click("Save");
    expect(srv.actions).toEqual(["roles"]);
    expect(srv.bodies[0].payload.value).toEqual({ desiredRoles: ["Engineer"], preferredSeniority: ["Senior"] });
    expect(text()).toContain("press Confirm changes");
  });
  it("R1: preferences prepared but never confirmed are not published along with a different answer", async () => {
    // An earlier edit was promoted, then its confirmation was lost: documents match, promotion matches, nothing is confirmed.
    const srv = server(spark({ preferenceVersion: 2, preferenceDraft: { ...spark().preferenceDraft, preferenceDraftRevision: 8, promotedDraftRevision: 8, promotedPreferenceVersion: 2 },
      capabilities: { ...spark().capabilities, canDiscover: false, discoveryBlockedReason: "confirmation_required" } }));
    await ask("impact", srv); await type(document.querySelector("textarea"), "Rebuilt payouts"); await click("Save");
    expect(srv.actions).toEqual(["save_draft"]); expect(text()).toContain("press Confirm changes");
  });
  it.each(["feature_unavailable", "consent_required", "restricted", "publication_unavailable", "something_new", undefined])("R1: without proof that everything is confirmed (%s), an answer is only saved", async reason => {
    const srv = server(spark({ capabilities: { ...spark().capabilities, canDiscover: false, discoveryBlockedReason: reason } }));
    await ask("impact", srv); await type(document.querySelector("textarea"), "Rebuilt payouts"); await click("Save");
    expect(srv.actions).toEqual(["save_draft"]);
  });
  it.each(["publication_pending", "publication_held"])("publishes the answer when the server is already past confirmation (%s)", async reason => {
    const srv = server(spark({ capabilities: { ...spark().capabilities, canDiscover: false, discoveryBlockedReason: reason } }));
    await ask("impact", srv); await type(document.querySelector("textarea"), "Rebuilt payouts"); await click("Save");
    expect(srv.actions).toContain("confirm");
  });
  it("a lost confirm says recruiters can't see them, and trying again finishes it without saving twice", async () => {
    const srv = server(), real = srv.deps.postFetcher; let lost = 0;
    srv.deps.postFetcher = (async (u: any, i: any) => { if (JSON.parse(i.body).action === "confirm" && lost++ < 3) throw new TypeError("lost"); return real(u, i); }) as typeof fetch;
    await ask("impact", srv);
    await type(document.querySelector("textarea"), "Rebuilt payouts"); await click("Save");
    expect(text()).toContain("Recruiters can't see your profile until this finishes");
    await click("Try again");
    expect(srv.actions.filter(x => x === "save_draft")).toHaveLength(1); expect(srv.s.confirmedProfile.employment[0].description).toBe("Rebuilt payouts");
  });
  it("asks for the password before saving anything, so nobody is left unpublished by cancelling", async () => {
    const srv = server(spark({ capabilities: { ...spark().capabilities, canConfirm: false, confirmBlockedReason: "recent_auth_required" } })); await ask("impact", srv);
    await type(document.querySelector("textarea"), "Rebuilt payouts"); await click("Save");
    expect(text()).toContain("Confirm it's you"); expect(srv.actions).toEqual([]);
    await act(async () => [...document.querySelectorAll("button")].filter(b => b.textContent === "Cancel").at(-1)!.click()); await flush();
    expect(srv.actions).toEqual([]);
  });
  it("keeps a change made elsewhere while the question was open", async () => {
    const srv = server(), one = srv.s; let show: (s: any) => void = () => undefined;
    function Host() { const [s, set] = useState<any>(one); show = set; return <QuickQuestion ask="impact" spark={s} onClose={() => undefined} onSaved={() => undefined} deps={srv.deps} />; }
    await render(<Host />); await type(document.querySelector("textarea"), "Rebuilt payouts");
    const doc = { ...DOC, skills: ["Python", "Go"] }; Object.assign(srv.s, { draft: doc, confirmedProfile: doc, draftVersion: 4 });
    await act(async () => show({ ...srv.s })); await click("Save");
    expect(srv.s.confirmedProfile.skills).toEqual(["Python", "Go"]); expect(srv.s.confirmedProfile.employment[0].description).toBe("Rebuilt payouts");
  });
  it("a LinkedIn link is checked in place, then saved and published", async () => {
    const bare = { ...DOC, linkedinUrl: null }, srv = server(spark({ draft: bare, confirmedProfile: bare })); await ask("linkedin", srv);
    await type(document.getElementById("quick-linkedin"), "nope"); await click("Save"); expect(text()).toContain("linkedin.com/in/your-name"); expect(srv.actions).toEqual([]);
    await type(document.getElementById("quick-linkedin"), "linkedin.com/in/test"); await click("Save");
    expect(srv.s.confirmedProfile.linkedinUrl).toBe("https://www.linkedin.com/in/test");
  });
});

describe("one question at a time", () => {
  it("asks one that fits the page, once per visit, and 'Not now' leaves it alone", async () => {
    const onAsk = vi.fn(); await render(<OneQuestion matching="not_ready" place="find" spark={spark()} userId={1} onAsk={onAsk} />);
    expect(text()).toContain("What pay are you looking for?"); expect(text()).toContain("when job matching is switched on"); await click("Answer"); expect(onAsk).toHaveBeenCalledWith("pay");
    await click("Not now"); expect(text()).toBe("");
    act(() => root!.unmount()); host!.remove(); await render(<OneQuestion matching="not_ready" place="jobs" spark={spark()} userId={1} onAsk={onAsk} />); expect(text()).toBe("");
    act(() => root!.unmount()); host!.remove(); sessionStorage.clear(); await render(<OneQuestion matching="not_ready" place="find" spark={spark()} userId={1} onAsk={onAsk} />);
    expect(text()).not.toContain("What pay"); expect(text()).toContain("Would you move");
  });
  it("gives way to the résumé reminder, so there's never two asks on a page", async () => {
    await render(<PortalPrompt reminder={<p>reminder</p>} question={<p>question</p>} />); expect(text()).toBe("reminder");
  });
});

describe("connecting an assistant", () => {
  const ready = { eligible: true, resource: "https://jobs.example/mcp", clientId: "claude-web" };
  const api = (access: unknown, status = 200, list: unknown = []) => vi.stubGlobal("fetch", vi.fn(async (u: any) => String(u).includes("csrf") ? json(200, { token: "t" }) : String(u).endsWith("/jobs-access") ? json(status, access) : json(200, list)));
  it("offers only assistants the server says are ready; until then that's Claude", async () => {
    api(ready); await render(<ConnectAssistant userId={1} spark={spark()} onReview={vi.fn()} />);
    expect(text()).toContain("Connect your assistant"); expect(text()).toContain("https://jobs.example/mcp"); expect(text()).toContain("claude-web");
    expect(text()).not.toContain("ChatGPT"); expect(text()).not.toContain("Gemini");
  });
  it("shows each one's own steps and who can use it, without Claude's client id", async () => {
    api({ ...ready, assistants: ["claude", "chatgpt", "gemini", "other"] }); await render(<ConnectAssistant userId={1} spark={spark()} onReview={vi.fn()} />);
    await click("ChatGPT"); expect(text()).toContain("Add custom MCP server"); expect(text()).toContain("Continue to ealana");
    expect(text()).not.toContain("Business, Enterprise or Edu"); expect(text()).toContain("your plan or workspace"); expect(text()).not.toContain("claude-web");
    await click("Gemini"); expect(text()).toContain("Customise"); expect(text()).toContain("Connectors"); expect(text()).toContain("Link your Google Account");
    expect(text()).not.toContain("in the US"); expect(text()).not.toContain("Connected Apps");
  });
  it("someone published without LinkedIn connects like anyone else, with no LinkedIn prompt", async () => {
    const bare = { ...DOC, linkedinUrl: null }; api(ready);
    await render(<ConnectAssistant userId={1} spark={spark({ draft: bare, confirmedProfile: bare })} onReview={vi.fn()} />);
    expect(text()).toContain("https://jobs.example/mcp"); expect(text()).not.toContain("LinkedIn");
  });
  it("not ready without a LinkedIn link never blames the link", async () => {
    const bare = { ...DOC, linkedinUrl: null }; api({ eligible: false });
    await render(<ConnectAssistant userId={1} spark={spark({ draft: bare, confirmedProfile: bare })} onReview={vi.fn()} />);
    expect(text()).not.toContain("LinkedIn"); expect(text()).toContain("isn't ready to connect yet");
  });
  it("coming back to the tab after connecting in another one shows the new connection", async () => {
    let list: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: any) => String(u).includes("csrf") ? json(200, { token: "t" }) : String(u).endsWith("/jobs-access") ? json(200, ready) : json(200, { connections: list })));
    await render(<ConnectAssistant userId={1} spark={spark()} onReview={vi.fn()} />);
    expect(text()).toContain("None yet");
    list = [{ grant_id: "g1", client_name: "ChatGPT", expires_at: "2027-02-01T00:00:00Z" }];
    await act(async () => { window.dispatchEvent(new Event("focus")); }); await act(async () => { await new Promise(r => setTimeout(r, 0)); }); await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    expect(text()).toContain("ChatGPT"); expect(text()).not.toContain("None yet");
  });
  it("says what else is in the way: an unfinished profile, or changes to confirm", async () => {
    api({ eligible: false }); await render(<ConnectAssistant userId={1} spark={spark({ profileVersion: 0, confirmedProfile: null })} onReview={vi.fn()} />);
    expect(document.querySelector('a[href="/candidate-setup"]')).toBeTruthy(); act(() => root!.unmount()); host!.remove();
    const onReview = vi.fn(); await render(<ConnectAssistant userId={1} spark={spark({ draft: { ...DOC, linkedinUrl: "https://linkedin.com/in/new" } })} onReview={onReview} />);
    await click("Review my changes"); expect(onReview).toHaveBeenCalledOnce();
  });
  it("doesn't invent waiting changes when it simply can't tell", async () => {
    api({ eligible: false }); await render(<ConnectAssistant userId={1} spark={spark({ capabilities: { ...spark().capabilities, canDiscover: false, discoveryBlockedReason: "feature_unavailable" } })} onReview={vi.fn()} />);
    expect(button("Review my changes")).toBeUndefined(); expect(text()).toContain("isn't ready to connect yet");
  });
  it("shows nothing while the connection is switched off", async () => {
    api({}, 404); await render(<ConnectAssistant userId={1} spark={spark()} onReview={vi.fn()} />); expect(text()).toBe("");
  });
});
