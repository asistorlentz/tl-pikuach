// Supabase Edge Function "agent" – short repair recommendation for a site finding.
// Secrets: ANTHROPIC_API_KEY (required), AGENT_MODEL (optional).
const MODEL = Deno.env.get("AGENT_MODEL") || "claude-sonnet-5-5";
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
};

const SYSTEM = `אתה עוזר למהנדס מפקח בנייה בישראל (חברת ט.ל הנדסה, פיקוח דיירים בפרויקטי תמ"א 38 והתחדשות עירונית).
המפקח שולח ממצא שתיעד בשטח: תיאור קצר, מיקום, ולעיתים תמונות (ייתכן שעליהן סימון אדום של המפקח).
המשימה: לכתוב המלצה קצרה ומעשית לדרך הטיפול/התיקון הנכונה של הממצא, כפי שמהנדס מנוסה היה כותב בדוח.
כללים:
- עברית מקצועית, 2–3 משפטים קצרים לכל היותר (עד כ-350 תווים). טקסט רציף, בלי כותרות, בלי תבליטים, בלי markdown.
- לא לחזור על תיאור הליקוי – רק מה לעשות: פירוק/תיקון/החלפה/השלמה, ובמידת הצורך בדיקה שיש לבצע לאחר התיקון.
- אין לציין מספרי תקנים, סעיפים או ציטוטים, ואין להמציא מידות, ערכים או נתונים שלא מופיעים בתיאור או בתמונה.
- אם התמונה לא מתאימה לתיאור או שאין מספיק מידע – כתוב בקצרה מה צריך לבדוק או לברר לפני התיקון.
- אם מדובר במערכת (חשמל, גז, מים, ביוב, מעליות, כיבוי אש) – המלץ על בדיקה ותיקון ע"י בעל מקצוע מוסמך.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  // only signed-in inspectors
  const auth = req.headers.get("Authorization") || "";
  const u = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {
    headers: { Authorization: auth, apikey: req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY") || "" },
  });
  if (!u.ok) return json({ error: "unauthorized" }, 401);
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return json({ error: "missing ANTHROPIC_API_KEY" }, 503);

  let b: { kind?: string; loc?: string; spot?: string; text?: string; images?: string[] };
  try { b = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const images = (b.images || []).filter((x) => typeof x === "string" && x.length < 6_000_000).slice(0, 3);
  const info = [
    `סוג: ${KIND[b.kind || ""] || "ממצא בדוח פיקוח"}`,
    b.loc ? `מיקום: ${b.loc}` : "",
    b.spot ? `מיקום מדויק: ${b.spot}` : "",
    `תיאור המפקח: ${(b.text || "").trim() || "(לא נכתב תיאור – התבסס על התמונה)"}`,
    images.length ? `מצורפות ${images.length} תמונות.` : "אין תמונות.",
  ].filter(Boolean).join("\n");

  const content = [
    ...images.map((d) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: d } })),
    { type: "text", text: info + "\n\nכתוב את ההמלצה לטיפול בלבד." },
  ];
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 400, system: SYSTEM, messages: [{ role: "user", content }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return json({ error: (j as any)?.error?.message || `anthropic ${r.status}` }, 502);
  const text = ((j as any).content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n").trim();
  return json({ text, model: MODEL });
});
