// What the review screen fills in, what it needs before publishing, and how its simple choices
// (places plus remote) map to the preference sections the server stores. Pure.
import type { ManualProfile, Preferences, SparkSection } from "@/lib/candidate-profile-api";
import { groupByEmployer } from "./ProfileOverview";

/** The server publishes only once all of these are answered. The ones the screen doesn't ask about
 * are saved with their neutral answer, and the screen says so. */
export const answeredSections: SparkSection[] = ["roles", "location", "arrangement", "relocation", "employment_types", "availability", "compensation"];
/** What the candidate has chosen themselves; everything else follows the profile. */
export type Chosen = { roles?: boolean; where?: boolean; type?: boolean };
export type Place = { city: string; countryCode: string };
export type VisaAnswer = "allowed" | "needs_visa" | "not_sure";

export const currentTitle = (p: ManualProfile): string | null => groupByEmployer(p.employment as never)[0]?.roles[0]?.title ?? null;
const placesOf = (p: Preferences): Place[] => p.locations.mode === "specific" ? p.locations.places : [];
const withPlaces = (p: Preferences, places: Place[], remote: boolean): Preferences => ({ ...p,
  locations: places.length ? { mode: "specific", places } : { mode: "anywhere" },
  workArrangements: [...(remote ? ["remote" as const] : []), ...(places.length ? ["hybrid" as const, "onsite" as const] : [])] });

export function effectivePreferences(profile: ManualProfile, saved: Preferences, chosen: Chosen): Preferences {
  let p = saved;
  if (!chosen.roles) { const t = currentTitle(profile); p = { ...p, desiredRoles: t ? [t] : [] }; }
  if (!chosen.type) p = { ...p, employmentTypes: ["permanent"] };
  if (!chosen.where) {
    const at = profile.currentLocation;
    p = { ...withPlaces(p, at ? [{ city: at.city, countryCode: at.countryCode }] : [], true),
      remoteRegions: at ? { mode: "countries", countries: [at.countryCode] } : { mode: "worldwide" } };
  }
  return p;
}
export function setRemote(p: Preferences, on: boolean, home: string | null): Preferences {
  const rest = p.workArrangements.filter(a => a !== "remote");
  return { ...p, workArrangements: on ? ["remote", ...rest] : rest,
    remoteRegions: on ? p.remoteRegions ?? (home ? { mode: "countries", countries: [home] } : { mode: "worldwide" }) : null };
}
export function addPlace(p: Preferences, place: Place): Preferences {
  const places = placesOf(p), city = place.city.trim();
  if (!city || places.length >= 20 || places.some(x => x.countryCode === place.countryCode && x.city.trim().toLowerCase() === city.toLowerCase())) return p;
  const next = { ...p, locations: { mode: "specific" as const, places: [...places, { ...place, city }] } };
  // Places mean working in person there; keep a narrower choice (only hybrid, say) if they made one.
  return p.workArrangements.some(a => a !== "remote") ? next : { ...next, workArrangements: [...p.workArrangements, "hybrid", "onsite"] };
}
export function removePlace(p: Preferences, index: number): Preferences {
  const places = placesOf(p).filter((_, i) => i !== index);
  return places.length ? { ...p, locations: { mode: "specific", places } } : withPlaces(p, [], p.workArrangements.includes("remote"));
}
/** Countries they'd work in that aren't home: the only ones we ask about the right to work. */
export function visaCountries(profile: ManualProfile, p: Preferences): string[] {
  const home = profile.currentLocation?.countryCode;
  const to = [...placesOf(p), ...(p.relocation.mode === "no" ? [] : p.relocation.destinations)].map(x => x.countryCode);
  return home ? [...new Set(to)].filter(c => c !== home) : [];
}

export type Gap = "city" | "name" | "skills" | "roles" | "where" | "type" | "visa";
const LABEL: Record<Gap, string> = { city: "Add your city to publish", name: "Add your name to publish", skills: "Add a skill to publish", roles: "Add a role to publish",
  where: "Choose where you'd work to publish", type: "Choose a type of work to publish", visa: "Answer the visa question to publish" };
export const publishLabel = (gaps: Gap[]) => gaps[0] ? LABEL[gaps[0]] : "Save and publish";
/** Everything still missing, in the order it appears on the screen. */
export function gapsOf(profile: ManualProfile, p: Preferences, visa: Record<string, VisaAnswer>): Gap[] {
  const at = profile.currentLocation;
  return ([
    ["city", !at?.city.trim() || !at.countryCode], ["name", !profile.displayName.trim()], ["skills", !profile.skills.length], ["roles", !p.desiredRoles.length],
    ["where", !p.workArrangements.length], ["type", !p.employmentTypes.length], ["visa", visaCountries(profile, p).some(c => !visa[c])],
  ] as [Gap, boolean][]).filter(([, missing]) => missing).map(([g]) => g);
}
