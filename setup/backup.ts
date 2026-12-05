// Supabase Edge Function "backup" – copies every report PDF the app produces to the company Dropbox:
//   <ROOT>/<project name>/<report label> - גרסה N.pdf   (ROOT defaults to "/גיבוי דוחות", in the connected user's Dropbox home)
// Secrets: DROPBOX_APP_KEY, DROPBOX_APP_SECRET (from the Dropbox app), optional DROPBOX_ROOT.
// The Dropbox refresh token is obtained once through "connect" and kept in table app_secrets (no client access).
// Dropbox returns the user to the app (APP_URL) with ?code&state; the app then calls action "finish" with its session.
const SB = Deno.env.get("SUPABASE_URL")!;
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const KEY = Deno.env.get("DROPBOX_APP_KEY") || "";
const SECRET = Deno.env.get("DROPBOX_APP_SECRET") || "";
const ROOT = (Deno.env.get("DROPBOX_ROOT") || "/גיבוי דוחות").replace(/\/+$/, "");
const APP = Deno.env.get("APP_URL") || "https://asistorlentz.github.io/tl-pikuach/";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });
/* ---- database (service role, server side only) ---- */
const db = (path: string, init: RequestInit = {}) =>
  fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, "Content-Type": "application/json", ...(init.headers || {}) } });
async function getSecret(k: string): Promise<string> {
  const r = await db(`app_secrets?k=eq.${encodeURIComponent(k)}&select=v`); const a = await r.json();
  return (Array.isArray(a) && a[0]?.v) || "";
}
async function setSecret(k: string, v: string) {
  const r = await db("app_secrets?on_conflict=k", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ k, v }) });
  if (!r.ok) throw new Error("app_secrets " + r.status + " " + await r.text());
}
async function getDoc(coll: string, id: string) {
  const r = await db(`docs?coll=eq.${encodeURIComponent(coll)}&id=eq.${encodeURIComponent(id)}&select=data`); const a = await r.json();
  return Array.isArray(a) && a[0] ? a[0].data : null;
}
async function putDocData(coll: string, id: string, data: unknown) {
  const r = await db(`docs?coll=eq.${encodeURIComponent(coll)}&id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ data, updated_at: new Date().toISOString() }) });
  if (!r.ok) throw new Error("docs " + r.status);
}
async function caller(req: Request) {
  const t = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!t) return null;
  const r = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: SRK, Authorization: `Bearer ${t}` } });
  return r.ok ? await r.json() : null;
}

/* ---- Dropbox ---- */
// Dropbox-API-Arg must be ASCII: escape every non-ASCII character
const arg = (o: unknown) => JSON.stringify(o).replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
const clean = (s: string) => String(s || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "") || "ללא שם";
async function accessToken() {
  const rt = await getSecret("dbx_refresh");
  if (!rt) throw Object.assign(new Error("Dropbox not connected"), { code: "not_connected" });
  const r = await fetch("https://api.dropboxapi.com/oauth2/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: rt, client_id: KEY, client_secret: SECRET }),
  });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw Object.assign(new Error("Dropbox token: " + JSON.stringify(j)), { code: "token" });
  return j.access_token as string;
}
async function listNames(tok: string, folder: string): Promise<string[]> {
  const names: string[] = [];
  let r = await fetch("https://api.dropboxapi.com/2/files/list_folder", { method: "POST", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: JSON.stringify({ path: folder, limit: 2000 }) });
  if (r.status === 409) return names; // folder does not exist yet
  let j = await r.json();
  for (;;) {
    for (const e of j.entries || []) names.push(e.name);
    if (!j.has_more) break;
    r = await fetch("https://api.dropboxapi.com/2/files/list_folder/continue", { method: "POST", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: JSON.stringify({ cursor: j.cursor }) });
    j = await r.json();
  }
  return names;
}
async function upload(tok: string, path: string, bytes: Uint8Array) {
  return await fetch("https://content.dropboxapi.com/2/files/upload", {
    method: "POST",
    headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/octet-stream", "Dropbox-API-Arg": arg({ path, mode: "add", autorename: false, mute: true, strict_conflict: true }) },
    body: bytes,
  });
}

async function backup(pid: string, rid: string) {
  const coll = `projects/${pid}/reports`;
  const rep = await getDoc(coll, rid);
  if (!rep) return { error: "report not found", status: 404 };
  if (rep.dbx?.path) return { ok: true, already: true, ...rep.dbx };
  if (!/^https:\/\//.test(rep.src || "")) return { error: "pdf not uploaded yet", status: 409 };
  const pl = await getDoc("plist", pid);
  const proj = clean(pl?.address || "פרויקט " + pid);
  const label = clean(rep.label || "דוח");
  const folder = `${ROOT}/${proj}`;
  const pdf = await fetch(rep.src);
  if (!pdf.ok) return { error: "pdf download " + pdf.status, status: 502 };
  const bytes = new Uint8Array(await pdf.arrayBuffer());
  const tok = await accessToken();
  const re = new RegExp("^" + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " - גרסה (\\d+)\\.pdf$", "i");
  let v = 1 + Math.max(0, ...(await listNames(tok, folder)).map((n) => +(re.exec(n)?.[1] || 0)));
  for (let tries = 0; tries < 20; tries++, v++) {
    const path = `${folder}/${label} - גרסה ${v}.pdf`;
    const r = await upload(tok, path, bytes);
    if (r.ok) {
      const m = await r.json();
      const dbx = { path: m.path_display || path, v, at: new Date().toISOString() };
      const fresh = (await getDoc(coll, rid)) || rep;
      await putDocData(coll, rid, { ...fresh, dbx });
      return { ok: true, ...dbx };
    }
    const t = await r.text();
    if (r.status === 409 && /conflict/.test(t)) continue; // that version number exists – take the next one
    return { error: "dropbox upload " + r.status + " " + t.slice(0, 300), status: 502 };
  }
  return { error: "too many versions", status: 500 };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  try {
    const user = await caller(req);
    if (!user?.id) return json({ error: "sign in required" }, 401);
    const b = await req.json().catch(() => ({}));
    if (!KEY || !SECRET) return json({ error: "Dropbox app keys missing (DROPBOX_APP_KEY / DROPBOX_APP_SECRET)", code: "no_keys" }, 500);
    if (b.action === "connect") {
      const nonce = crypto.randomUUID();
      await setSecret("dbx_state", nonce + "|" + Date.now());
      const auth = new URL("https://www.dropbox.com/oauth2/authorize");
      auth.search = new URLSearchParams({ client_id: KEY, response_type: "code", token_access_type: "offline", redirect_uri: APP, state: nonce }).toString();
      return json({ url: auth.toString() });
    }
    if (b.action === "finish") {
      const saved = await getSecret("dbx_state");
      const [nonce, ts] = saved.split("|");
      if (!b.code || !nonce || nonce !== b.state || Date.now() - +ts > 30 * 60e3) return json({ error: "הקישור פג תוקף – התחל את החיבור מחדש" }, 400);
      const r = await fetch("https://api.dropboxapi.com/oauth2/token", {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code: String(b.code), grant_type: "authorization_code", client_id: KEY, client_secret: SECRET, redirect_uri: APP }),
      });
      const j = await r.json();
      if (!r.ok || !j.refresh_token) return json({ error: "דרופבוקס לא אישר: " + (j.error_description || j.error || r.status) }, 400);
      await setSecret("dbx_refresh", j.refresh_token);
      await setSecret("dbx_state", "");
      return json({ connected: true, root: ROOT });
    }
    if (b.action === "status") return json({ connected: !!(await getSecret("dbx_refresh")), root: ROOT });
    if (b.action === "backup") {
      if (!b.pid || !b.rid) return json({ error: "pid and rid required" }, 400);
      const r = await backup(String(b.pid), String(b.rid));
      return json(r, (r as { status?: number }).status || 200);
    }
    if (b.action === "backupAll") {
      // every archived report of every project that is not in Dropbox yet, oldest first (so version numbers follow the order they were produced)
      const r = await db(`docs?coll=like.projects/*/reports&select=coll,id,data&order=updated_at.asc&limit=500`);
      const rows = ((await r.json()) as { coll: string; id: string; data: Record<string, unknown> }[])
        .filter((x) => !x.data?.deleted && !(x.data?.dbx as { path?: string })?.path && /^https:\/\//.test(String(x.data?.src || "")))
        .sort((a, b) => Number(a.data.ts || 0) - Number(b.data.ts || 0));
      const done: unknown[] = [], failed: unknown[] = [];
      const t0 = Date.now();
      for (const x of rows) {
        if (Date.now() - t0 > 110e3) break; // stay inside the function time limit; the rest goes on the next call
        const pid = x.coll.split("/")[1];
        const res = await backup(pid, x.id) as Record<string, unknown>;
        (res.ok ? done : failed).push({ pid, rid: x.id, ...res });
      }
      return json({ total: rows.length, done, failed });
    }
    return json({ error: "unknown action" }, 400);
  } catch (e) {
    const err = e as Error & { code?: string };
    return json({ error: err.message, code: err.code || "" }, err.code === "not_connected" ? 412 : 500);
  }
});
