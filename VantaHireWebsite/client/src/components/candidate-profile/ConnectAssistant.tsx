// "Connect your assistant": search ealana jobs from an AI assistant. One screen for all of them;
// each is shown only when the server lists it, which happens after a real account has been tested.
// Steps: Claude as approved before; ChatGPT and Gemini from their own help pages (read 16 Dec 2026).
import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { fetchWithCsrf } from "@/lib/csrf";
import type { SparkProfileRead } from "@/lib/candidate-profile-api";
import { changesWaiting } from "./ImproveProfile";
import { StillWorking } from "./SparkStates";

type Access = { eligible: boolean; resource?: string; clientId?: string; assistants?: string[] };
type Connection = { grant_id: string; client_name?: string; expires_at: string };
type Guide = { name: string; who?: string; steps: (address: ReactNode, clientId: ReactNode | null) => ReactNode[] };
const GUIDES: Record<string, Guide> = {
  claude: { name: "Claude", steps: (address, clientId) => [
    <>In Claude, open <strong>Settings</strong>, then <strong>Connectors</strong>, and choose <strong>Add custom connector</strong>.</>,
    <>Name it <strong>ealana</strong> and paste this address:{address}</>,
    <>Under Authentication, keep <strong>Sign in now</strong>.</>,
    ...(clientId ? [<>Under OAuth client, choose <strong>Use your own OAuth client</strong> and enter this client ID. Leave the secret and request headers empty.{clientId}</>] : []),
    <>Save, then press <strong>Connect</strong>. Claude opens an ealana page: check your account and choose <strong>Allow read-only jobs access</strong>.</>] },
  chatgpt: { name: "ChatGPT", who: "ChatGPT offers this on some plans. If you don't see Add custom MCP server, your plan or workspace doesn't allow it yet.", steps: address => [
    <>In ChatGPT on the web, open <strong>Plugins</strong>, press <strong>Add</strong> and choose <strong>Add custom MCP server</strong>.</>,
    <>Name it <strong>ealana</strong> and, under Connection, paste this address:{address}</>,
    <>Leave Authentication on <strong>OAuth</strong>. Read ChatGPT's warning, tick the box, then choose <strong>Create as a plugin</strong>.</>,
    <>Press <strong>Continue to ealana</strong>. On the ealana page, check your account and choose <strong>Allow read-only jobs access</strong>.</>] },
  gemini: { name: "Gemini", who: "Google offers this on some accounts. If you don't see Custom under Connectors, it isn't available for your account yet.", steps: address => [
    <>On gemini.google.com, open <strong>Customise</strong>, then <strong>Connectors</strong>, and press <strong>Custom</strong>.</>,
    <>Paste this address and press <strong>Next</strong>:{address}</>,
    <>Read Google's notice, tick the box, then press <strong>Connect</strong>.</>,
    <>Google shows <strong>Link your Google Account</strong>: continue. If an ealana page opens, check your account and choose <strong>Allow read-only jobs access</strong>.</>] },
};

export function ConnectAssistant({ userId, spark, onReview }: { userId: number; spark: SparkProfileRead | undefined;
  /** Changes are waiting to be confirmed on My profile. */
  onReview: () => void }) {
  const [message, setMessage] = useState("");
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const [picked, setPicked] = useState("claude");
  const access = useQuery<Access | null>({ queryKey: ["jobs-mcp-access", userId], retry: false, staleTime: 0,
    queryFn: async () => { const r = await fetch("/api/candidate/jobs-access", { cache: "no-store" }); if (r.status === 404) return null; if (!r.ok) throw Error("unavailable"); return r.json(); } });
  const connections = useQuery<Connection[]>({ queryKey: ["jobs-mcp-connections", userId], retry: false, staleTime: 0, enabled: !access.isPending && access.data !== null,
    queryFn: async () => { const r = await fetchWithCsrf("/api/candidate/jobs-connect/connections", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, { retryOn403: false });
      if (!r.ok) throw Error("unavailable"); const b = await r.json(); if (!Array.isArray(b.connections)) throw Error("invalid"); return b.connections; } });
  // A newly published profile (a link just added, say) can change the answer.
  const version = spark?.profileVersion;
  useEffect(() => { if (version && access.data?.eligible === false) void access.refetch(); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  // Connecting happens in another tab or app. Coming back here re-reads the list.
  const listed = access.data !== undefined && access.data !== null;
  useEffect(() => {
    if (!listed) return;
    const again = () => { if (document.visibilityState === "visible") void connections.refetch(); };
    window.addEventListener("focus", again); document.addEventListener("visibilitychange", again);
    return () => { window.removeEventListener("focus", again); document.removeEventListener("visibilitychange", again); };
  }, [listed]); // eslint-disable-line react-hooks/exhaustive-deps
  async function disconnect(id: string) {
    if (disconnecting) return; setDisconnecting(id); setMessage("Disconnecting…");
    try {
      const r = await fetchWithCsrf("/api/candidate/jobs-connect/disconnect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ grant_id: id }) }, { retryOn403: false });
      if (!r.ok) throw Error(); setMessage("Disconnected. Existing assistant conversation history is not deleted."); await connections.refetch();
    } catch { setMessage("Disconnect could not be confirmed. Please retry."); } finally { setDisconnecting(null); }
  }
  if (access.isPending || access.data === null) return null;
  const shown = Object.keys(GUIDES).filter(k => (access.data?.assistants ?? ["claude"]).includes(k));
  const which = shown.includes(picked) ? picked : shown[0], guide = which ? GUIDES[which] : undefined;
  const a = access.data;
  return (
    <section className="mb-6 space-y-4 rounded-xl border border-border bg-card p-4 text-sm text-foreground md:p-6" aria-labelledby="assistant-title">
      <div className="space-y-1"><h2 id="assistant-title" className="text-lg font-semibold">Connect your assistant</h2>
        <p className="text-muted-foreground">Search ealana jobs by asking your AI assistant. It's free, and it can't see your spark profile.</p></div>
      {access.isError || !a ? <Retry text="We couldn't check your connection just now." onClick={() => void access.refetch()} />
        : a.eligible && a.resource && guide ? <>
          {shown.length > 1 && <div role="group" aria-label="Your assistant" className="flex flex-wrap gap-2">{shown.map(k => (
            <button key={k} type="button" aria-pressed={k === which} onClick={() => setPicked(k)}
              className={cn("min-h-11 cursor-pointer rounded-full border px-4 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", k === which ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background hover:bg-muted")}>{GUIDES[k]!.name}</button>
          ))}</div>}
          {guide.who && <p className="rounded-lg bg-muted p-3">{guide.who}</p>}
          <ol className="list-decimal space-y-3 pl-5 marker:font-semibold marker:text-spark-ink">
            {guide.steps(<CopyLine value={a.resource} label="address" />, which === "claude" && a.clientId ? <CopyLine value={a.clientId} label="client ID" /> : null).map((s, i) => <li key={`${which}-${i}`}>{s}</li>)}
            <li>Back in {guide.name}, ask something like "find backend engineer jobs in Bengaluru on ealana".</li>
          </ol>
          <p className="text-muted-foreground">You can disconnect below at any time.</p></>
        : !spark || spark.profileVersion < 1 ? <p><a className="underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href="/candidate-setup">Finish your profile</a> to connect.</p>
        : changesWaiting(spark) || spark.pendingCommands.length ? <Next text="You have profile changes waiting. Confirm them on My profile to connect." action="Review my changes" onClick={onReview} />
        : <Retry text="Your profile isn't ready to connect yet. This can take a moment after you publish." onClick={() => void access.refetch()} />}
      <div className="space-y-3 border-t border-border pt-4"><h3 className="font-semibold">Connected assistants</h3>
        {connections.isError ? <Retry text="Could not load connections." onClick={() => void connections.refetch()} />
          : connections.isPending ? <><p aria-live="polite">Loading connections…</p><StillWorking active /></>
          : connections.data.length ? connections.data.map(c => <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3" key={c.grant_id}><span>{c.client_name || "Assistant connection"}</span>
            <Button type="button" variant="outline" className="min-h-11 cursor-pointer" disabled={disconnecting !== null} onClick={() => void disconnect(c.grant_id)}>{disconnecting === c.grant_id ? "Disconnecting…" : "Disconnect"}</Button></div>)
          : <p className="text-muted-foreground">None yet.</p>}
        <p role="status" aria-live="polite" className="empty:hidden">{message}</p></div>
    </section>
  );
}
function Retry({ text, onClick }: { text: string; onClick: () => void }) { return <p className="flex flex-wrap items-center gap-2">{text}<Button type="button" variant="outline" className="min-h-11 cursor-pointer" onClick={onClick}>Retry</Button></p>; }
function Next({ text, action, onClick }: { text: string; action: string; onClick: () => void }) { return <div className="space-y-3"><p>{text}</p><Button type="button" className="min-h-11 cursor-pointer" onClick={onClick}>{action}</Button></div>; }
/** The value stays selectable, so it still works where copying isn't allowed. */
function CopyLine({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 2500); return () => clearTimeout(t); }, [copied]);
  return (
    <span className="mt-2 flex items-center gap-2 rounded-md bg-muted p-2 pl-3"><code className="min-w-0 flex-1 break-all">{value}</code>
      <Button type="button" variant="outline" size="sm" aria-label={copied ? `${label} copied` : `Copy ${label}`} className="min-h-11 shrink-0 cursor-pointer gap-1.5 bg-background" onClick={() => { void navigator.clipboard?.writeText(value).then(() => setCopied(true), () => undefined); }}>
        {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}{copied ? "Copied" : "Copy"}</Button></span>
  );
}
