// Supabase Edge Function "agent" – short repair recommendation for a site finding,
// a free field question with photos / video frames / PDF / link (mode:"ask"),
// on request (mode:"price") a cost estimate from the Dekel price lists (table price_items: src 'tenant' / 'contractor'),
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

// ---------- pricing (only when the inspector asks): items from the Dekel price lists (table price_items) ----------
// which price list to search first, by the kind of report the finding comes from
const KIND_SRC: Record<string, string> = { apt: "tenant", aptnote: "tenant", bldg: "contractor", "bldg-maint": "contractor" };
const SRC_RULES = `מחירונים (שדה source בכלי search_prices):
- tenant – מחירון דקל לשינויי דיירים: עבודה בודדת בדירה (שינוי, תוספת, תיקון בדירה). ברירת המחדל לדירות.
- contractor – דקל, מאגר מחירי בניה ותשתיות: מחיר קבלני לעבודה בהיקף בניין, בלי אחוזי קבלן ראשי. לשטחים משותפים, מעטפת, גגות, פיתוח, תשתיות ומערכות בניין, ולבדיקת זיכוי או עלות ביצוע של יזם. כשמשתמשים בו – לציין שהמחיר קבלני וללא אחוזי קבלן ראשי.
- חפש קודם במחירון שמתאים לסוג הממצא; אם אין בו סעיף מתאים – חפש במחירון השני.`;
const PSYSTEM = `אתה עוזר למהנדס מפקח בנייה בישראל. המפקח מבקש אומדן עלות לתיקון ממצא, לפי מחירוני דקל (מחירים מעודכנים ל-12/2026).
${SRC_RULES}
קרא לכלי search_prices עם 2–6 מילות חיפוש בעברית בצורה בסיסית (בלי ה/ו/ב/ל/מ בתחילת מילה), לפי פעולות התיקון: פירוק, ריצוף, אריחים, טיח, צבע, גבס, איטום, נקודת חשמל, ברז, דלת וכד'. מותר לחפש עד 3 פעמים.
בחר 1–3 סעיפים שמתארים את עבודות התיקון עצמן (פירוק, ביצוע מחדש, השלמה). אל תבחר זיכויים (מחיר שלילי) או סעיפי חומרים/ספקים אלא אם הם מהות התיקון. אם אין סעיף מתאים – החזר רשימה ריקה.
בסוף קרא לכלי price_answer עם ערכי ref של הסעיפים בדיוק כפי שהוחזרו (למשל tenant:04.010.0010). אל תכתוב מחירים בעצמך.`;
const PTOOLS = [
  {
    name: "search_prices",
    description: "חיפוש במחירוני דקל. מחזיר עד 10 סעיפים עם מחיר מעודכן. source: tenant (שינויי דיירים) או contractor (מאגר קבלני); בלי source – ברירת המחדל לסוג הממצא.",
    input_schema: {
      type: "object",
      properties: { terms: { type: "array", items: { type: "string" } }, source: { type: "string", enum: ["tenant", "contractor"] } },
      required: ["terms"],
    },
  },
  {
    name: "price_answer",
    description: "הסעיפים שנבחרו.",
    input_schema: {
      type: "object",
      properties: { codes: { type: "array", items: { type: "string" }, description: "1–3 ערכי ref של הסעיפים (כפי שהוחזרו), או ריק" } },
      required: ["codes"],
    },
  },
];
// the model sometimes sends the search words as one string instead of a list
const toTerms = (t: unknown): string[] => (Array.isArray(t) ? t : String(t ?? "").split(/[\s,،;]+/)).map((x) => String(x).trim()).filter(Boolean);
type Price = { src: string; source: string; code: string; chapter: string; subchapter: string; descr: string; unit: string; price_now: number; price_month: string; grp: string | null };
// the same code can exist in two lists, so items are identified by src:code
const pref = (x: Price) => `${x.src}:${x.code}`;
const SRC_NAME: Record<string, string> = { tenant: "מחירון דקל לשינויי דיירים", contractor: "דקל – מאגר מחירי בניה ותשתיות (מחיר קבלני, ללא אחוזי קבלן ראשי)" };
const srcName = (x: Price) => SRC_NAME[x.src] || x.source || "מחירון דקל";
const srcArg = (v: unknown, dflt?: string): string[] | null => {
  const s = String(v ?? "").trim();
  return s in SRC_NAME ? [s] : dflt ? [dflt] : null;
};
const pricePayload = (x: Price) => ({ ref: pref(x), code: x.code, source: srcName(x), subchapter: x.subchapter, descr: x.descr, unit: x.unit, price: x.price_now, group: x.grp });
async function priceSearch(auth: string, apikey: string, terms: string[], sources: string[] | null = null): Promise<Price[]> {
  const t = toTerms(terms).map((x) => String(x).trim()).filter((x) => x.length >= 2).slice(0, 8);
  if (!t.length) return [];
  const r = await fetch(`${SB}/rest/v1/rpc/price_search`, {
    method: "POST",
    headers: { Authorization: auth, apikey, "Content-Type": "application/json" },
    body: JSON.stringify({ terms: t, n: 10, sources }),
  });
  if (!r.ok) return [];
  return (await r.json().catch(() => [])) as Price[];
}
async function pricing(key: string, auth: string, apikey: string, info: string, kind = "") {
  const dflt = KIND_SRC[kind] || "tenant";
  const messages: any[] = [{ role: "user", content: info }];
  const seen = new Map<string, Price>();
  let codes: string[] | null = null;
  for (let turn = 0; turn < 5 && !codes; turn++) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 600, system: PSYSTEM, tools: PTOOLS, tool_choice: { type: "auto" }, messages }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j?.error?.message || `anthropic ${r.status}`);
    messages.push({ role: "assistant", content: j.content });
    const results: any[] = [];
    for (const c of j.content || []) {
      if (c.type !== "tool_use") continue;
      if (c.name === "price_answer") { codes = (c.input?.codes || []).map(String); break; }
      if (c.name === "search_prices") {
        const rows = await priceSearch(auth, apikey, c.input?.terms || [], srcArg(c.input?.source, dflt));
        rows.forEach((x) => seen.set(pref(x), x));
        const payload = rows.map(pricePayload);
        results.push({ type: "tool_result", tool_use_id: c.id, content: JSON.stringify(payload.length ? payload : "לא נמצאו סעיפים") });
      }
    }
    if (!codes) {
      if (!results.length) break;
      if (turn >= 3) results.push({ type: "text", text: "סיים עכשיו: קרא לכלי price_answer." });
      messages.push({ role: "user", content: results });
    }
  }
  // only items that the search actually returned; descriptions and prices come from the table, never from the model
  // (a bare code is accepted too, when it is unique among the returned items)
  const find = (c: string) => seen.get(c) || [...seen.values()].filter((x) => x.code === c).reduce<Price | undefined>((a, x, _i, arr) => (arr.length === 1 ? x : a), undefined);
  const picked = [...new Set(codes || [])].map(find).filter(Boolean).slice(0, 3) as Price[];
  const items = picked.map((x) => ({ code: x.code, descr: x.descr, unit: x.unit, price: Number(x.price_now), src: srcName(x) }));
  const src = [...new Set(picked.map(srcName))].join(" + ") || SRC_NAME[dflt];
  return { items, month: (picked.length && picked[0].price_month) || "2026-12", src };
}

type Clause = { id: string; std: string; part: string | null; year: number | null; std_title: string | null; clause: string | null; title: string | null; body: string; normative: boolean };
const norm = (s: string) =>
  (s || "").replace(/[״“”]/g, '"').replace(/[׳‘’]/g, "'").replace(/[‎‏]/g, "").replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();
// numeric std = Israeli standard (ת"י); otherwise the source name as stored (regulations, specification, guide)
const stdLabel = (c: Clause) => /^\d/.test(c.std || "")
  ? `ת"י ${c.std}${c.part ? ` חלק ${c.part}` : ""}${c.year ? ` (${c.year})` : ""}`
  : `${c.std}${c.part ? ` – ${c.part}` : ""}${c.year && !String(c.std).includes(String(c.year)) ? ` (${c.year})` : ""}`;

// the passages of a clause around the search words (long clauses hide the relevant sentence deep inside)
// light Hebrew normalisation: drop plural / diminutive endings so "מקלחון" → "מקלח" (matches מקלחת), "אריחים" → "אריח"
const stem = (t: string) => t.length >= 5 ? t.replace(/(ים|ות|ון|ית)$/, "") : t;
const GENERIC = new Set(["מינימום", "מקסימום", "אחוז", "אחוזים", "תקין", "תקינה", "תקן", "דרישה", "דרישות", "מותר", "מה", "כמה", "האם"]);
function excerpt(body: string, terms: string[], max = 2600): string {
  body = body || "";
  if (body.length <= max) return body;
  const keys = [...new Set(toTerms(terms).map((t) => stem(String(t).trim())).filter((t) => t.length >= 2))];
  const hits: [number, number][] = [];
  for (const k of keys) { let i = -1; while ((i = body.indexOf(k, i + 1)) >= 0 && hits.length < 60) hits.push([Math.max(0, i - 260), Math.min(body.length, i + k.length + 320)]); }
  if (!hits.length) return body.slice(0, max) + " …";
  hits.sort((a, b) => a[0] - b[0]);
  const m: [number, number][] = [];
  for (const h of hits) { const l = m[m.length - 1]; if (l && h[0] <= l[1] + 40) l[1] = Math.max(l[1], h[1]); else m.push([...h] as [number, number]); }
  // prefer windows that contain several different search words
  const score = (w: [number, number]) => keys.filter((k) => body.slice(w[0], w[1]).includes(k)).length;
  const pick = m.map((w, i) => ({ w, i, s: score(w) })).sort((a, b) => b.s - a.s || a.i - b.i);
  const out: [number, number][] = []; let len = 0;
  for (const p of pick) { if (len + (p.w[1] - p.w[0]) > max) continue; out.push(p.w); len += p.w[1] - p.w[0]; }
  out.sort((a, b) => a[0] - b[0]);
  return (out[0][0] > 0 ? "… " : "") + out.map((w) => body.slice(w[0], w[1])).join(" … ") + (out[out.length - 1][1] < body.length ? " …" : "");
}

async function search(auth: string, apikey: string, terms: string[]): Promise<Clause[]> {
  const t0 = toTerms(terms).map((x) => String(x).trim()).filter((x) => x.length >= 2);
  const core = t0.filter((x) => !GENERIC.has(x));
  const t = [...new Set((core.length ? core : t0).map(stem))].slice(0, 10);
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
  const t = toTerms(terms).map((x) => String(x).trim()).filter((x) => x.length >= 2).slice(0, 6);
  if (!t.length) return [];
  const r = await fetch(`${SB}/rest/v1/rpc/std_catalog_search`, {
    method: "POST",
    headers: { Authorization: auth, apikey, "Content-Type": "application/json" },
    body: JSON.stringify({ terms: t, n: 12 }),
  });
  if (!r.ok) return [];
  return (await r.json().catch(() => [])) as { num: string; part: string; title: string; in_library: boolean }[];
}

// ---------- field question ("שאל שאלה"): free question + photos / video frames / PDF / link → reasoned opinion ----------
const ASYSTEM = `אתה יועץ הנדסי בשטח למפקחי בנייה של חברת ט.ל הנדסה (פיקוח דיירים בתמ"א 38, פינוי-בינוי והתחדשות עירונית בישראל).
המפקח עומד באתר ושואל שאלה מהירה – "האם מה שעשו פה תקין?", "כמה עולה להזיז נקודת חשמל?", "כמה עולה לפרק את האריחים?" וכד'. לפעמים מצורפים תמונות, פריימים מסרטון, תוכנית PDF או תוכן מקישור.

כלים:
- search_standards – ספריית התקנים של המשרד: תקנים ישראליים, תקנות התכנון והבנייה, המפרט הכללי (הספר הכחול) ומדריך דקל. חפש 2–4 מילים מרכזיות בלבד (שמות עצם של הנושא, בלי מילים כלליות כמו מינימום, מקסימום, אחוז, תקין) בעברית בצורה הבסיסית והנפוצה בתקנים (בלי ה/ו/ב/ל/מ בתחילת מילה; מקלחון→מקלחת, אריחים→אריח, מעקות→מעקה). אם לא נמצא – חפש שוב במילים נרדפות או במילה אחת מרכזית (למשל: שיפוע + מקלחת, ואז שיפוע + ניקוז). מותר לחפש כמה פעמים.
- read_clause – הנוסח המלא של סעיף שהוחזר, כשהקטע חלקי או נקטע.
- find_standard – קטלוג שמות התקנים, כשצריך לזהות איזה ת"י חל.
- search_prices – מחירוני דקל (מחירים מעודכנים ל-12/2026). לשאלות עלות בלבד. בחר source לפי סוג העבודה:
${SRC_RULES}
- search_past_answers – תשובות קודמות שמהנדסי החברה אישרו. כדאי לבדוק כשהשאלה נשמעת שגרתית; אם יש תשובה מאושרת דומה – הישען עליה, אבל אמת את הסעיף/המחיר בכלים האחרים.

איך לענות:
- ענה על השאלה כפי שנשאלה, בפשטות. שאלה על ערך (שיפוע, גובה, מרווח, עובי) – השורה הראשונה היא הערך עצמו והמקור, למשל: "שיפוע רצפת תא המקלחת: בין 1% ל-4% לכיוון הנקז (ת"י 1205 סעיף 3.2)". אל תפנה למפרט המכר או לתוכניות אם נמצא ערך בתקן – אפשר להוסיף בסוף שמפרט מחמיר יותר גובר.
- סדר עדיפות למקור: ת"י ותקנות התכנון והבנייה, אחריהם המפרט הכללי, ומדריך דקל רק כשאין בתקן.
- עברית מקצועית וקצרה – המפקח בשטח, בטלפון. טקסט רגיל, בלי markdown, בלי טבלאות וכוכביות.
- שורה ראשונה: השורה התחתונה (למשל "נראה לא תקין – …" / "אומדן: כ-… ₪" / "צריך לבדוק …").
- אחריה 2–4 שורות קצרות לכל היותר: מה רואים בתמונה/בתוכנית, מה הדרישה, מה לעשות. בלי תבליטים.
- בסוף שורה שמתחילה ב"מקורות:" – תקן וסעיף (למשל: ת"י 1555 חלק 3 סעיף 2.4) או סעיף מחירון (קוד). רק מה שבאמת הוחזר מהכלים.
- ציטוט מתקן – רק העתקה מדויקת מתוך body שהוחזר, במירכאות, קצר. מחיר – רק כפי שהוחזר מ-search_prices, עם הקוד והיחידה; אם צריך כמות שלא ידועה – תן מחיר ליחידה ואמור מה הכמות שצריך למדוד.
- אם לא נמצא סעיף או מחיר מתאים – אמור זאת בפשטות; אל תמציא מידות, ערכים, מספרי סעיפים או מחירים.
- אם התמונה לא מספיקה כדי לקבוע – אמור מה צריך לצלם/למדוד/לבדוק.
- מערכות (חשמל, גז, מים, ביוב, מעליות, כיבוי אש) – ציין שנדרשת בדיקה של בעל מקצוע מוסמך.`;
const ATOOLS = [TOOLS[0], TOOLS[1], { ...PTOOLS[0], description: "חיפוש במחירוני דקל (מחיר מעודכן 12/2026). מחזיר עד 10 סעיפים. source: tenant (שינויי דיירים) או contractor (מאגר קבלני); בלי source – בשניהם." },
  { name: "read_clause", description: "קריאת הנוסח המלא של סעיף שהוחזר מ-search_standards (לפי id), כשהקטע שהוחזר חלקי.",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "search_past_answers", description: "מאגר שאלות ותשובות קודמות שמהנדסי החברה אישרו. לשימוש כרפרנס מהיר – עדיין לאמת מול התקן/המחירון.",
    input_schema: { type: "object", properties: { terms: { type: "array", items: { type: "string" } } }, required: ["terms"] } }];
async function qaSearch(auth: string, apikey: string, terms: string[]) {
  const t = toTerms(terms).map((x) => String(x).trim()).filter((x) => x.length >= 2).slice(0, 8);
  if (!t.length) return [];
  const r = await fetch(`${SB}/rest/v1/rpc/qa_search`, { method: "POST", headers: { Authorization: auth, apikey, "Content-Type": "application/json" }, body: JSON.stringify({ terms: t, n: 5 }) });
  if (!r.ok) return [];
  return ((await r.json().catch(() => [])) as any[]).filter((x) => x.approved);
}
const privHost = (h: string) => /^(localhost|.*\.local|.*\.internal)$/i.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":");
async function fetchLink(url: string): Promise<any[]> {
  let u: URL;
  try { u = new URL(url); } catch { return [{ type: "text", text: `קישור לא תקין: ${url}` }]; }
  if (u.protocol !== "https:" || privHost(u.hostname)) return [{ type: "text", text: `הקישור לא נפתח (רק https לאתר ציבורי): ${url}` }];
  try {
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 9000);
    const r = await fetch(u.href, { signal: ctl.signal, redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 TL-Engineering-Agent" } });
    clearTimeout(tm);
    if (!r.ok) return [{ type: "text", text: `הקישור החזיר שגיאה ${r.status}: ${url}` }];
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    const buf = new Uint8Array(await r.arrayBuffer());
    if (buf.length > 4_500_000) return [{ type: "text", text: `הקובץ בקישור גדול מדי לניתוח: ${url}` }];
    const b64 = () => { let s = ""; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000)); return btoa(s); };
    if (ct.startsWith("image/") && /jpeg|png|gif|webp/.test(ct)) return [{ type: "image", source: { type: "base64", media_type: ct.split(";")[0], data: b64() } }, { type: "text", text: `(תמונה מהקישור ${url})` }];
    if (ct.includes("pdf")) return [{ type: "document", source: { type: "base64", media_type: "application/pdf", data: b64() } }, { type: "text", text: `(PDF מהקישור ${url})` }];
    const html = new TextDecoder().decode(buf);
    const title = (html.match(/<title[^>]*>([^<]*)/i) || [])[1] || "";
    const txt = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, 12000);
    return [{ type: "text", text: `תוכן מהקישור ${url}${title ? ` (${title.trim()})` : ""}:\n${txt || "(אין טקסט קריא – ייתכן שהדף דורש התחברות)"}` }];
  } catch { return [{ type: "text", text: `לא הצלחתי לפתוח את הקישור: ${url}` }]; }
}
async function ask(key: string, auth: string, apikey: string, b: any) {
  const imgs = (b.images || []).filter((x: any) => typeof x === "string" && x.length < 6_000_000).slice(0, 8);
  const pdfs = (b.pdfs || []).filter((x: any) => typeof x === "string" && x.length < 6_500_000).slice(0, 2);
  const hist = (b.history || []).filter((h: any) => h && typeof h.text === "string").slice(-8);
  const content: any[] = [];
  for (const d of pdfs) content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: d } });
  imgs.forEach((d: string) => content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: d } }));
  if (b.link) content.push(...await fetchLink(String(b.link).trim()));
  const ctx = [b.ctx?.address ? `פרויקט: ${b.ctx.address}` : "", b.ctx?.ptype ? `סוג הפרויקט: ${b.ctx.ptype}` : "",
    b.vframes ? `מתוך התמונות, ${b.vframes} הן פריימים מסרטון שצילם המפקח (לפי הסדר).` : ""].filter(Boolean).join("\n");
  content.push({ type: "text", text: `${ctx ? ctx + "\n" : ""}שאלת המפקח: ${(b.q || "").trim() || "(בלי טקסט – התבסס על המצורף)"}` });
  const messages: any[] = [];
  for (const h of hist) messages.push({ role: h.role === "agent" ? "assistant" : "user", content: String(h.text).slice(0, 4000) });
  while (messages.length && messages[0].role !== "user") messages.shift();
  for (let i = messages.length - 1; i > 0; i--) if (messages[i].role === messages[i - 1].role) messages.splice(i, 1);
  if (messages.length && messages[messages.length - 1].role === "user") messages.pop();
  messages.push({ role: "user", content });
  const seenP = new Map<string, Price>(); const seenC = new Map<string, Clause>();
  let text = "";
  for (let turn = 0; turn < 7; turn++) {
    const last = turn === 6;
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 1400, system: ASYSTEM, ...(last ? {} : { tools: ATOOLS, tool_choice: { type: "auto" } }), messages }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j?.error?.message || `anthropic ${r.status}`);
    messages.push({ role: "assistant", content: j.content });
    const results: any[] = [];
    for (const c of j.content || []) {
      if (c.type !== "tool_use") continue;
      try {
      if (c.name === "search_standards") {
        const rows = await search(auth, apikey, c.input?.terms || []);
        rows.forEach((x) => seenC.set(x.id, x));
        results.push({ type: "tool_result", tool_use_id: c.id, content: JSON.stringify(rows.length ? rows.map((x) => ({ id: x.id, standard: stdLabel(x), clause: x.clause, title: x.title, normative: x.normative, body: excerpt(x.body, c.input?.terms || []) })) : "לא נמצאו סעיפים") });
      } else if (c.name === "find_standard") {
        const rows = await catalog(auth, apikey, c.input?.terms || []);
        results.push({ type: "tool_result", tool_use_id: c.id, content: JSON.stringify(rows.length ? rows.map((x) => ({ standard: `ת"י ${x.num}${x.part ? ` חלק ${x.part}` : ""} – ${x.title}`, in_library: x.in_library })) : "לא נמצאו תקנים") });
      } else if (c.name === "search_prices") {
        const rows = await priceSearch(auth, apikey, c.input?.terms || [], srcArg(c.input?.source));
        rows.forEach((x) => seenP.set(pref(x), x));
        results.push({ type: "tool_result", tool_use_id: c.id, content: JSON.stringify(rows.length ? rows.map(pricePayload) : "לא נמצאו סעיפים") });
      } else if (c.name === "read_clause") {
        const x = seenC.get(String(c.input?.id || ""));
        results.push({ type: "tool_result", tool_use_id: c.id, content: x ? JSON.stringify({ id: x.id, standard: stdLabel(x), clause: x.clause, title: x.title, body: (x.body || "").slice(0, 9000) }) : "הסעיף לא הוחזר בחיפוש – חפש קודם" });
      } else if (c.name === "search_past_answers") {
        const rows = await qaSearch(auth, apikey, c.input?.terms || []);
        results.push({ type: "tool_result", tool_use_id: c.id, content: JSON.stringify(rows.length ? rows.map((x) => ({ q: x.q, answer: String(x.answer || "").slice(0, 1500) })) : "אין תשובות מאושרות דומות") });
      } else results.push({ type: "tool_result", tool_use_id: c.id, content: "כלי לא קיים" });
      } catch (e) { results.push({ type: "tool_result", tool_use_id: c.id, content: `שגיאה בכלי: ${String((e as Error).message || e)}`, is_error: true }); }
    }
    if (!results.length) { text = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n").trim(); break; }
    messages.push({ role: "user", content: results });
  }
  if (!text) throw new Error("empty");
  // verified sources for the app: price items whose code appears in the answer (values from the table), clauses whose number appears
  const prices = [...seenP.values()].filter((x) => text.includes(x.code)).slice(0, 6)
    .map((x) => ({ code: x.code, descr: x.descr, unit: x.unit, price: Number(x.price_now), month: x.price_month, src: srcName(x) }));
  const clauses = [...seenC.values()].filter((x) => x.clause && text.includes(x.clause) && (text.includes(x.std) || text.includes(stdLabel(x)))).slice(0, 6)
    .map((x) => ({ std: stdLabel(x), clause: x.clause, title: x.title || "" }));
  return { text, prices, clauses };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  // only signed-in users
  const auth = req.headers.get("Authorization") || "";
  const apikey = req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY") || "";
  const u = await fetch(`${SB}/auth/v1/user`, { headers: { Authorization: auth, apikey } });
  if (!u.ok) return json({ error: "unauthorized" }, 401);
  const who: any = await u.json().catch(() => ({}));
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return json({ error: "missing ANTHROPIC_API_KEY" }, 503);

  let b: { kind?: string; loc?: string; spot?: string; text?: string; images?: string[]; nocite?: boolean; mode?: string; rec?: string; [k: string]: any };
  try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  // central "super agent": the same mode serves the app's "שאל שאלה" and, later, other platforms (source: "app" | "whatsapp" | …).
  // Every answer is logged to agent_qa – the Q&A bank that the archive screen shows and that approved answers feed back from.
  if (b.mode === "ask") {
    const t0 = Date.now();
    try {
      const out = await ask(key, auth, apikey, b);
      let qa_id: string | null = null;
      try {
        const md = who?.user_metadata || {};
        const row = {
          source: String(b.source || "app").slice(0, 30), thread_id: b.thread_id ? String(b.thread_id).slice(0, 60) : null,
          user_email: who?.email || null, user_name: md.display_name || md.name || null,
          q: String(b.q || "").slice(0, 4000), answer: out.text, prices: out.prices, clauses: out.clauses,
          thumbs: (b.thumbs || []).filter((x: any) => typeof x === "string" && x.length < 40000).slice(0, 6),
          files: (b.files || []).map((x: any) => String(x).slice(0, 200)).slice(0, 6),
          ctx: { ...(b.ctx || {}), images: (b.images || []).length, vframes: b.vframes || 0, pdfs: (b.pdfs || []).length, link: b.link || "" , followup: (b.history || []).length > 0 },
          model: MODEL, ms: Date.now() - t0,
        };
        const ins = await fetch(`${SB}/rest/v1/agent_qa`, { method: "POST", headers: { Authorization: auth, apikey, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(row) });
        if (ins.ok) qa_id = ((await ins.json().catch(() => [])) as any[])[0]?.id || null;
      } catch { /* logging never blocks the answer */ }
      return json({ ...out, qa_id, model: MODEL });
    } catch (e) { return json({ error: String((e as Error).message || e) }, 502); }
  }
  if (b.mode === "price") {
    const pinfo = [
      `סוג: ${KIND[b.kind || ""] || "ממצא בדוח פיקוח"}`,
      b.loc ? `מיקום: ${b.loc}` : "", b.spot ? `מיקום מדויק: ${b.spot}` : "",
      `תיאור המפקח: ${(b.text || "").trim() || "(ללא תיאור)"}`,
      (b.rec || "").trim() ? `המלצת התיקון: ${(b.rec || "").trim()}` : "",
    ].filter(Boolean).join("\n");
    try { return json({ price: await pricing(key, auth, apikey, pinfo, b.kind || ""), model: MODEL }); }
    catch (e) { return json({ error: String((e as Error).message || e) }, 502); }
  }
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
        const payload = rows.map((x) => ({ id: x.id, standard: stdLabel(x), clause: x.clause, title: x.title, normative: x.normative, body: excerpt(x.body, c.input?.terms || []) }));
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
