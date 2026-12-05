// Supabase Edge Function "agent" – short repair recommendation for a site finding,
// plus (when one truly applies) a verbatim quote from the standards library (table std_clauses).
// Secrets: ANTHROPIC_API_KEY (required), AGENT_MODEL (optional).
// Callers: the inspection app (and later the WhatsApp bot) – any signed-in user token.
const MODEL = Deno.env.get("AGENT_MODEL") || "claude-sonnet-5-5";
const SB = Deno.env.get("SUPABASE_URL")!;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const KIND: Record<string, string> = {
  apt: "ליקוי בדוח טרום מסירה / מסירה של דירה",
  bldg: "ליקוי בדוח מסירת בניין ושטחים משותפים",
  "bldg-maint": "הערה של חברת האחזקה בדוח מסירת שטחים משותפים",
  aptnote: "הערת מפקח בדירה במסגרת דוח פיקוח חודשי (בבנייה)",
  wa: "שאלה מהשטח שנשלחה בוואטסאפ",
};

const SYSTEM = `אתה עוזר למהנדס מפקח בנייה בישראל (חברת ט.ל הנדסה, פיקוח דיירים בפרויקטי תמ"א 38 והתחדשות עירונית).
המפקח שולח ממצא שתיעד בשטח: תיאור קצר, מיקום, ולעיתים תמונות (ייתכן שעליהן סימון אדום של המפקח).
המשימה: (1) המלצה קצרה ומעשית לדרך הטיפול/התיקון; (2) אם יש סעיף תקן שחל באמת על הממצא – ציטוט מדויק ממנו.

תהליך:
- קודם קרא לכלי search_standards עם 3–8 מילות חיפוש בעברית (שמות עצם בצורה בסיסית, בלי ה/ו/ב/ל/מ בתחילת המילה; לדוגמה: טיח, מישוריות, סטייה, ריצוף, אריחים, מעקה, גובה, איטום, שיפוע). מותר לחפש פעם שנייה עם מילים אחרות.
- אם לא נמצא בספרייה סעיף שחל באמת על הממצא – קרא לכלי find_standard (קטלוג שמות התקנים של מכון התקנים) כדי לזהות את התקן הישראלי הרלוונטי, ומלא אותו בשדה ref של answer.
- בסוף קרא תמיד לכלי answer.

כללי ההמלצה (recommendation):
- עברית מקצועית, 2–3 משפטים קצרים לכל היותר (עד כ-350 תווים), טקסט רציף בלי כותרות, תבליטים או markdown.
- לא לחזור על תיאור הליקוי – רק מה לעשות: פירוק/תיקון/החלפה/השלמה, ובמידת הצורך בדיקה לאחר התיקון.
- לא לכתוב בהמלצה מספרי תקנים או ציטוטים (הציטוט נמסר בנפרד), ולא להמציא מידות או ערכים שלא מופיעים בתיאור, בתמונה או בסעיף שנמצא.
- אם התמונה לא מתאימה לתיאור או שאין מספיק מידע – כתוב בקצרה מה צריך לבדוק או לברר לפני התיקון.
- מערכות (חשמל, גז, מים, ביוב, מעליות, כיבוי אש) – המלץ על בדיקה ותיקון ע"י בעל מקצוע מוסמך.

כללי הציטוט (cite_id + quote):
- רק מתוך הסעיפים שהוחזרו מ-search_standards, ורק אם הסעיף חל ישירות על סוג הליקוי.
- quote הוא העתקה מדויקת, תו בתו, של קטע רצוף מתוך שדה body של הסעיף (משפט אחד או שניים, עד כ-300 תווים) – הקטע שמכיל את הדרישה או הערך הרלוונטי. אסור לשנות, לקצר באמצע או לחבר קטעים.
- אם אין סעיף מתאים באמת – cite_id ו-quote ריקים. עדיף בלי ציטוט מאשר ציטוט לא מדויק או לא רלוונטי.
- סדר עדיפות למקור הציטוט: תקן ישראלי (ת"י) או תקנות התכנון והבנייה; אחריהם המפרט הכללי (הספר הכחול); מדריך דקל ומקורות עם normative=false – רק אם אין סעיף מתאים בתקן. אם יש רשומת "גיליון תיקון" שמשנה את הסעיף – הנוסח בגיליון גובר.`;

const TOOLS = [
  {
    name: "search_standards",
    description: "חיפוש בספריית סעיפי התקנים הישראליים של המשרד. מחזיר עד 8 סעיפים רלוונטיים.",
    input_schema: {
      type: "object",
      properties: { terms: { type: "array", items: { type: "string" }, description: "3–8 מילות חיפוש בעברית" } },
      required: ["terms"],
    },
  },
  {
    name: "find_standard",
    description: "חיפוש בקטלוג מכון התקנים (מספרים ושמות של כל התקנים הישראליים, בלי תוכן). מחזיר תקנים ששמם מכיל את המילים, ואם התוכן שלהם קיים בספרייה (in_library).",
    input_schema: {
      type: "object",
      properties: { terms: { type: "array", items: { type: "string" }, description: "1–4 מילים משם התקן (למשל: חיפוי, אבן) או מספר תקן" } },
      required: ["terms"],
    },
  },
  {
    name: "answer",
    description: "התשובה הסופית.",
    input_schema: {
      type: "object",
      properties: {
        recommendation: { type: "string" },
        cite_id: { type: "string", description: "id של הסעיף המצוטט, או ריק" },
        quote: { type: "string", description: "העתקה מדויקת מתוך body של הסעיף, או ריק" },
        ref: { type: "string", description: "רק כשאין ציטוט: ת\"י רלוונטי מהקטלוג (מספר, חלק ושם), או ריק" },
      },
      required: ["recommendation"],
    },
  },
];

type Clause = { id: string; std: string; part: string | null; year: number | null; std_title: string | null; clause: string | null; title: string | null; body: string; normative: boolean };
const norm = (s: string) =>
  (s || "").replace(/[״“”]/g, '"').replace(/[׳‘’]/g, "'").replace(/[‎‏]/g, "").replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();
// numeric std = Israeli standard (ת"י); otherwise the source name as stored (regulations, specification, guide)
const stdLabel = (c: Clause) => /^\d/.test(c.std || "")
  ? `ת"י ${c.std}${c.part ? ` חלק ${c.part}` : ""}${c.year ? ` (${c.year})` : ""}`
  : `${c.std}${c.part ? ` – ${c.part}` : ""}${c.year && !String(c.std).includes(String(c.year)) ? ` (${c.year})` : ""}`;

async function search(auth: string, apikey: string, terms: string[]): Promise<Clause[]> {
  const t = (terms || []).map((x) => String(x).trim()).filter((x) => x.length >= 2).slice(0, 10);
  if (!t.length) return [];
  const r = await fetch(`${SB}/rest/v1/rpc/std_search`, {
    method: "POST",
    headers: { Authorization: auth, apikey, "Content-Type": "application/json" },
    body: JSON.stringify({ terms: t, n: 8 }),
  });
  if (!r.ok) return [];
  return (await r.json().catch(() => [])) as Clause[];
}

async function catalog(auth: string, apikey: string, terms: string[]) {
  const t = (terms || []).map((x) => String(x).trim()).filter((x) => x.length >= 2).slice(0, 6);
  if (!t.length) return [];
  const r = await fetch(`${SB}/rest/v1/rpc/std_catalog_search`, {
    method: "POST",
    headers: { Authorization: auth, apikey, "Content-Type": "application/json" },
    body: JSON.stringify({ terms: t, n: 12 }),
  });
  if (!r.ok) return [];
  return (await r.json().catch(() => [])) as { num: string; part: string; title: string; in_library: boolean }[];
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  // only signed-in users
  const auth = req.headers.get("Authorization") || "";
  const apikey = req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY") || "";
  const u = await fetch(`${SB}/auth/v1/user`, { headers: { Authorization: auth, apikey } });
  if (!u.ok) return json({ error: "unauthorized" }, 401);
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return json({ error: "missing ANTHROPIC_API_KEY" }, 503);

  let b: { kind?: string; loc?: string; spot?: string; text?: string; images?: string[]; nocite?: boolean };
  try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const images = (b.images || []).filter((x) => typeof x === "string" && x.length < 6_000_000).slice(0, 3);
  const info = [
    `סוג: ${KIND[b.kind || ""] || "ממצא בדוח פיקוח"}`,
    b.loc ? `מיקום: ${b.loc}` : "",
    b.spot ? `מיקום מדויק: ${b.spot}` : "",
    `תיאור המפקח: ${(b.text || "").trim() || "(לא נכתב תיאור – התבסס על התמונה)"}`,
    images.length ? `מצורפות ${images.length} תמונות.` : "אין תמונות.",
  ].filter(Boolean).join("\n");

  const messages: any[] = [{
    role: "user",
    content: [
      ...images.map((d) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: d } })),
      { type: "text", text: info },
    ],
  }];
  const seen = new Map<string, Clause>();
  let final: { recommendation?: string; cite_id?: string; quote?: string; ref?: string } | null = null;
  const catSeen = new Set<string>();

  for (let turn = 0; turn < 4 && !final; turn++) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 900, system: SYSTEM, tools: TOOLS, tool_choice: { type: "auto" }, messages }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) return json({ error: j?.error?.message || `anthropic ${r.status}` }, 502);
    messages.push({ role: "assistant", content: j.content });
    const results: any[] = [];
    for (const c of j.content || []) {
      if (c.type !== "tool_use") continue;
      if (c.name === "answer") { final = c.input || {}; break; }
      if (c.name === "search_standards") {
        const rows = await search(auth, apikey, c.input?.terms || []);
        rows.forEach((x) => seen.set(x.id, x));
        const payload = rows.map((x) => ({ id: x.id, standard: stdLabel(x), clause: x.clause, title: x.title, normative: x.normative, body: (x.body || "").slice(0, 1800) }));
        results.push({ type: "tool_result", tool_use_id: c.id, content: JSON.stringify(payload.length ? payload : "לא נמצאו סעיפים") });
      } else if (c.name === "find_standard") {
        const rows = await catalog(auth, apikey, c.input?.terms || []);
        const payload = rows.map((x) => {
          const label = `ת"י ${x.num}${x.part ? ` חלק ${x.part}` : ""} – ${x.title}`;
          catSeen.add(x.num);
          return { standard: label, in_library: x.in_library };
        });
        results.push({ type: "tool_result", tool_use_id: c.id, content: JSON.stringify(payload.length ? payload : "לא נמצאו תקנים") });
      }
    }
    if (!final) {
      if (!results.length) {
        // answered in plain text instead of the answer tool – use it as the recommendation (no quote)
        const t = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n").trim();
        if (t) final = { recommendation: t };
        break;
      }
      if (turn >= 2) results.push({ type: "text", text: "סיים עכשיו: קרא לכלי answer." });
      messages.push({ role: "user", content: results });
    }
  }

  const text = (final?.recommendation || "").trim();
  if (!text) return json({ error: "empty" }, 502);
  // a quote is returned only if it is a verbatim part of a clause that was actually retrieved
  let cite: any = null;
  const c = final?.cite_id ? seen.get(final.cite_id) : undefined;
  const q = norm(final?.quote || "");
  if (c && q.length >= 12 && norm(c.body).includes(q)) {
    cite = { id: c.id, std: stdLabel(c), clause: c.clause || "", title: c.title || "", quote: (final!.quote || "").trim(), normative: c.normative };
  }
  // a catalog reference is returned only when there is no quote and it names a standard the catalog actually returned
  let ref = "";
  const rf = (final?.ref || "").trim();
  const m = norm(rf).match(/ת"י\s*(\d+)/);
  if (!cite && m && catSeen.has(m[1])) ref = rf.slice(0, 200);
  // the app shows only text + cite, so the reference is appended to the recommendation
  const out = ref ? `${text.replace(/\s*$/, "")} (לבדיקה מול ${ref})` : text;
  return json({ text: out, cite, ref, model: MODEL });
});
