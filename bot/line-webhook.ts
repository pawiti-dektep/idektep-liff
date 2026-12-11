import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const SECRET = Deno.env.get("LINE_CHANNEL_SECRET") ?? "";
const TOKEN = Deno.env.get("LINE_CHANNEL_ACCESS_TOKEN") ?? "";
let ADMIN = Deno.env.get("ADMIN_LINE_USER_ID") ?? "";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const PURPLE = "#7B3F98";
const GOLD = "#C8B27A";
const LIGHT = "#EFE8F3";
// Private identifiers live in app_config (not in source): admin_line_user_id, form_leave, form_ot, form_time_ft
let FORM_LEAVE = "", FORM_OT = "", FORM_TIME_FT = "";
let cfgLoaded = 0;
async function loadPrivateCfg() {
  if (Date.now() - cfgLoaded < 300_000) return;
  const { data } = await sb.from("app_config").select("key, value").in("key", ["admin_line_user_id", "form_leave", "form_ot", "form_time_ft"]);
  const m: Record<string, string> = Object.fromEntries((data ?? []).map((r: any) => [r.key, r.value]));
  if (!Deno.env.get("ADMIN_LINE_USER_ID")) ADMIN = m.admin_line_user_id ?? "";
  FORM_LEAVE = m.form_leave ?? ""; FORM_OT = m.form_ot ?? ""; FORM_TIME_FT = m.form_time_ft ?? "";
  cfgLoaded = Date.now();
}
const enc = new TextEncoder();

// ---------- utils ----------
function safeEq(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function verify(body: string, sig: string | null) {
  if (!SECRET || !sig) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  let s = "";
  for (const b of mac) s += String.fromCharCode(b);
  return safeEq(btoa(s), sig);
}
async function line(path: string, payload: unknown) {
  const r = await fetch(`https://api.line.me/v2/bot/message/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(payload),
  });
  if (!r.ok) console.error("LINE", path, r.status, await r.text());
}
const reply = (token: string, messages: unknown[]) => line("reply", { replyToken: token, messages });
const push = (to: string, messages: unknown[]) => (to ? line("push", { to, messages }) : Promise.resolve());
const text = (t: string) => ({ type: "text", text: t });
const audit = (line_user_id: string | null, emp_id: string | null, action: string, detail: unknown = {}) =>
  sb.from("link_audit").insert({ line_user_id, emp_id, action, detail });

function bkk(d: Date | number = Date.now()) { return new Date((typeof d === "number" ? d : d.getTime()) + 7 * 3600_000); }
const bkkNow = () => bkk();
function ymd(d: Date) { return d.toISOString().slice(0, 10); }
function hhmm(iso: string | number) { const d = bkk(typeof iso === "number" ? iso : new Date(iso).getTime()); return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`; }
const TH_MONTH = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
function thDate(s: string) { const [, m, d] = s.split("-").map(Number); return `${d} ${TH_MONTH[m - 1]}`; }
function thRange(a: string, b?: string | null) { return !b || a === b ? thDate(a) : `${thDate(a)} – ${thDate(b)}`; }
function shortType(t: string) { const m = t.match(/\((.+)\)/); return m ? m[1] : t; }
// Nicknames repeat across sites (e.g. two "นิว"), so names shown in LINE carry the site.
function nickSite(nick?: string | null, sites?: string | null, fallback = "-") {
  const n = nick || fallback;
  const st = String(sites ?? "").split(/[,\s]+/).filter(Boolean).join("/");
  return st ? `${n} (${st})` : n;
}
function num(n: number) { return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, ""); }
function bkkDayStartUtc() { const t = bkkNow(); return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()) - 7 * 3600_000).toISOString(); }

async function lastSync() {
  const { data } = await sb.from("sync_log").select("synced_at").order("synced_at", { ascending: false }).limit(1).maybeSingle();
  if (!data) return "";
  const d = bkk(new Date(data.synced_at));
  return `ข้อมูลจาก Smartsheet · อัปเดต ${d.getUTCDate()} ${TH_MONTH[d.getUTCMonth()]} ${hhmm(data.synced_at)}`;
}

// ---------- flex builders ----------
type Row = { left: string; right?: string; color?: string; bold?: boolean; uri?: string };
function rowBox(r: Row) {
  return {
    type: "box", layout: "horizontal",
    ...(r.uri ? { action: { type: "uri", label: "เปิด", uri: r.uri } } : {}),
    contents: [
      { type: "text", text: r.left, size: "sm", color: r.uri ? PURPLE : (r.right === undefined || r.right === "") && r.color ? r.color : "#333333", flex: 3, wrap: true, weight: r.bold ? "bold" : "regular", ...(r.uri ? { decoration: "underline" } : {}) },
      ...(r.right !== undefined && r.right !== "" ? [{ type: "text", text: r.right, size: "sm", color: r.color ?? "#111111", align: "end", flex: 2, weight: "bold", wrap: true }] : []),
    ],
  };
}
function card(title: string, sub: string, rows: Row[], footer?: string, buttons: any[] = []) {
  return {
    type: "bubble",
    header: { type: "box", layout: "vertical", backgroundColor: PURPLE, paddingAll: "16px", contents: [
      { type: "text", text: title, color: "#FFFFFF", weight: "bold", size: "lg", wrap: true },
      ...(sub ? [{ type: "text", text: sub, color: GOLD, size: "xs", wrap: true, margin: "xs" }] : []),
    ] },
    body: { type: "box", layout: "vertical", spacing: "md", contents: rows.length ? rows.map(rowBox) : [{ type: "text", text: "—", size: "sm", color: "#888888" }] },
    ...(footer || buttons.length ? { footer: { type: "box", layout: "vertical", spacing: "sm", contents: [
      ...buttons,
      ...(footer ? [{ type: "text", text: footer, size: "xxs", color: "#999999", wrap: true, align: "center" }] : []),
    ] } } : {}),
  };
}
const flex = (alt: string, contents: unknown) => ({ type: "flex", altText: alt, contents });
const carousel = (bubbles: unknown[]) => ({ type: "carousel", contents: bubbles });
const btnMsg = (label: string, t: string, primary = false) => ({ type: "button", style: primary ? "primary" : "secondary", color: primary ? PURPLE : LIGHT, height: "sm", action: { type: "message", label, text: t } });
const btnUri = (label: string, uri: string) => ({ type: "button", style: "primary", color: PURPLE, height: "sm", action: { type: "uri", label, uri } });
// Looks like a button but does nothing: used when today's check-in/out is already used up.
const btnDone = (label: string) => ({ type: "box", layout: "vertical", flex: 1, height: "40px", justifyContent: "center", cornerRadius: "md", backgroundColor: "#EEEEEE",
  contents: [{ type: "text", text: label, size: "sm", color: "#9E9E9E", align: "center", weight: "bold" }] });
const pair = (...b: unknown[]) => ({ type: "box", layout: "horizontal", spacing: "sm", contents: b });
const label = (t: string, first = false) => ({ type: "text", text: t, size: "xs", color: "#888888", weight: "bold", ...(first ? {} : { margin: "md" }) });

// ---------- data ----------
async function staffInfo(emp: string) {
  const { data } = await sb.from("staff").select("emp_id, full_name_th, nick_name, dept, position, staff_type, sites").eq("emp_id", emp).maybeSingle();
  return data;
}
async function ownLink(uid: string) {
  const { data } = await sb.from("line_links").select("status, emp_id").eq("line_user_id", uid).maybeSingle();
  return data?.status === "active" && data.emp_id ? data.emp_id as string : null;
}
async function viewAs(uid: string) {
  if (uid !== ADMIN) return null;
  const { data } = await sb.from("admin_view_as").select("emp_id").eq("line_user_id", uid).maybeSingle();
  return (data?.emp_id as string) ?? null;
}
async function activeLink(uid: string) { return (await viewAs(uid)) ?? (await ownLink(uid)); }

// ---------- menu ----------
const TOOL_CATS = [
  { short: "เบิกจ่าย & ขออนุมัติ", cat: "ขออนุมัติและเบิกจ่าย" },
  { short: "ระหว่างสอน", cat: "ระหว่างสอน" },
  { short: "เอกสาร & สิทธิ์", cat: "ขอเอกสารและสิทธิ์" },
  { short: "Academy & แข่งขัน", cat: "Academy และการแข่งขัน" },
  { short: "ไซต์ & นักเรียน", cat: "ข้อมูลไซต์และนักเรียน" },
  { short: "ดูแลเทรนเนอร์", cat: "ดูแลเทรนเนอร์" },
  { short: "แบรนด์ & สื่อ", cat: "แบรนด์และสื่อ" },
];

async function sendMenu(token: string, emp: string, uid: string, prefix: unknown[] = []) {
  return onMyAccount(token, emp, uid, prefix);
}
function onAdminMenu(token: string) {
  return reply(token, [flex("เมนูแอดมิน", {
    type: "bubble",
    header: { type: "box", layout: "vertical", backgroundColor: PURPLE, paddingAll: "16px", contents: [
      { type: "text", text: "แอดมิน", color: "#FFFFFF", size: "lg", weight: "bold" },
      { type: "text", text: "เฉพาะผู้ดูแล", color: GOLD, size: "xs" },
    ] },
    body: { type: "box", layout: "vertical", spacing: "sm", contents: [
      pair(btnMsg("รออนุมัติ", "รออนุมัติ", true), btnMsg("ติดตั้งเมนูใหม่", "ติดตั้งเมนู")),
      pair(btnMsg("ดูเมนูคนทั่วไป", "ดูเมนูคนทั่วไป"), btnMsg("ดูเมนูพนักงาน", "ดูเมนูพนักงาน")),
      pair(btnMsg("กลับเมนูของฉัน", "เมนูของฉัน")),
      { type: "text", text: "ดูแทนพนักงาน: พิมพ์ ดูแทน EN670001\nกลับ: พิมพ์ เลิกดูแทน\n\nโพสต์ประกาศ: พิมพ์\nโพสต์ประกาศ\n<หัวข้อ>\n<เนื้อหา>", size: "xs", color: "#666666", wrap: true, margin: "md" },
    ] },
  })]);
}

async function onTeam(token: string, uid: string) {
  const va = await viewAs(uid);
  if (va) return sendMenu(token, va, uid);
  const { data: link } = await sb.from("line_links").select("status, emp_id").eq("line_user_id", uid).maybeSingle();
  if (link?.status === "active" && link.emp_id) return sendMenu(token, link.emp_id, uid);
  if (link?.status === "pending") return reply(token, [text("คำขอยืนยันตัวตนของคุณอยู่ระหว่างรออนุมัติ จะแจ้งกลับทางแชทนี้เมื่ออนุมัติแล้ว")]);
  return reply(token, [flex("ยืนยันตัวตนทีมงาน", card("ยืนยันตัวตนทีมงาน", "สำหรับพนักงาน iDektep เท่านั้น", [
    { left: "พิมพ์ข้อความในรูปแบบ:" },
    { left: "ยืนยัน <รหัสพนักงาน> <เบอร์โทร 4 ตัวท้าย>", bold: true },
    { left: "ตัวอย่าง: ยืนยัน EN670001 1234" },
  ], "ข้อมูลใช้เพื่อยืนยันตัวตนเท่านั้น"))]);
}

// ---------- my data ----------
async function onMyLeave(token: string, emp: string) {
  const year = bkkNow().getUTCFullYear();
  const [{ data: quota }, { data: recs }] = await Promise.all([
    sb.from("leave_quota").select("leave_type, quota"),
    sb.from("leave_records").select("leave_type, st_date, ed_date, days, status").eq("emp_id", emp)
      .gte("st_date", `${year}-01-01`).lte("st_date", `${year}-12-31`).order("st_date", { ascending: false }),
  ]);
  const used: Record<string, number> = {};
  let pending = 0;
  for (const r of recs ?? []) {
    if (r.status === "Declined") continue;
    used[r.leave_type] = (used[r.leave_type] ?? 0) + Number(r.days ?? 0);
    if (r.status === "Submitted") pending++;
  }
  const rows: Row[] = [];
  for (const q of (quota ?? []).filter((q: any) => q.quota != null).sort((a: any, b: any) => a.quota - b.quota)) {
    if (q.leave_type.startsWith("Ordination") && !used[q.leave_type]) continue;
    const u = used[q.leave_type] ?? 0;
    const remain = Number(q.quota) - u;
    rows.push({ left: shortType(q.leave_type), right: `เหลือ ${num(remain)}/${num(Number(q.quota))} วัน`, color: remain <= 0 ? "#C0392B" : remain <= Number(q.quota) * 0.2 ? "#B7791F" : "#2E7D32" });
  }
  for (const [t, u] of Object.entries(used)) {
    if ((quota ?? []).some((q: any) => q.leave_type === t && q.quota != null)) continue;
    rows.push({ left: shortType(t), right: `ใช้ไป ${num(u)} วัน`, color: "#555555" });
  }
  const recent = (recs ?? []).slice(0, 3);
  if (recent.length) {
    rows.push({ left: "ล่าสุด", bold: true });
    for (const r of recent) rows.push({ left: `${thRange(r.st_date, r.ed_date)} · ${shortType(r.leave_type)}`, ...statusCell(r.status) });
  }
  const sub = `ปี ${year + 543}${pending ? ` · รออนุมัติ ${pending} ใบ` : ""} · นับรวมใบที่รออนุมัติ`;
  return reply(token, [flex("วันลาคงเหลือ", card("วันลาคงเหลือ", sub, rows, await lastSync()))]);
}
function statusCell(st: string) {
  if (st === "Approved") return { right: "อนุมัติ", color: "#2E7D32" };
  if (st === "Declined") return { right: "ไม่อนุมัติ", color: "#C0392B" };
  if (st === "Review") return { right: "กำลังตรวจ", color: "#B7791F" };
  return { right: "รออนุมัติ", color: "#B7791F" };
}

async function onMyOT(token: string, emp: string) {
  const now = bkkNow();
  const y = now.getUTCFullYear(), m = now.getUTCMonth();
  const thisStart = ymd(new Date(Date.UTC(y, m, 1)));
  const lastStart = ymd(new Date(Date.UTC(y, m - 1, 1)));
  const { data: recs } = await sb.from("ot_records").select("ot_date, hours, status").eq("emp_id", emp).gte("ot_date", lastStart).order("ot_date", { ascending: false });
  const sum = (from: string, to: string | null, st: string) => (recs ?? []).filter((r: any) => r.ot_date >= from && (!to || r.ot_date < to) && r.status === st).reduce((a: number, r: any) => a + Number(r.hours), 0);
  const rows: Row[] = [
    { left: `${TH_MONTH[m]} (เดือนนี้) อนุมัติแล้ว`, right: `${num(sum(thisStart, null, "Approved"))} ชม.`, color: "#2E7D32" },
    { left: "รออนุมัติ", right: `${num(sum(thisStart, null, "Submitted") + sum(lastStart, thisStart, "Submitted"))} ชม.`, color: "#B7791F" },
    { left: `${TH_MONTH[(m + 11) % 12]} (เดือนก่อน) อนุมัติแล้ว`, right: `${num(sum(lastStart, thisStart, "Approved"))} ชม.`, color: "#555555" },
  ];
  const recent = (recs ?? []).slice(0, 5);
  if (recent.length) {
    rows.push({ left: "ล่าสุด", bold: true });
    for (const r of recent) rows.push({ left: `${thDate(r.ot_date)} · ${num(Number(r.hours))} ชม.`, ...statusCell(r.status) });
  }
  return reply(token, [flex("OT ของฉัน", card("OT ของฉัน", "นับเฉพาะชั่วโมงที่หัวหน้าอนุมัติแล้ว", rows, await lastSync()))]);
}

async function onMyRequests(token: string, emp: string) {
  const since = ymd(new Date(bkkNow().getTime() - 30 * 86400_000));
  const [{ data: lv }, { data: ot }] = await Promise.all([
    sb.from("leave_records").select("leave_type, st_date, ed_date, status, synced_at").eq("emp_id", emp).or(`status.in.(Submitted,Review),st_date.gte.${since}`).order("st_date", { ascending: false }).limit(10),
    sb.from("ot_records").select("ot_date, hours, status").eq("emp_id", emp).or(`status.in.(Submitted,Review),ot_date.gte.${since}`).order("ot_date", { ascending: false }).limit(10),
  ]);
  const pend = (lv ?? []).filter((r: any) => r.status === "Submitted" || r.status === "Review").length + (ot ?? []).filter((r: any) => r.status === "Submitted" || r.status === "Review").length;
  const rows: Row[] = [{ left: "ใบลา", bold: true }];
  if (!(lv ?? []).length) rows.push({ left: "ไม่มีในช่วง 30 วัน", color: "#888888" });
  for (const r of lv ?? []) rows.push({ left: `${thRange(r.st_date, r.ed_date)} · ${shortType(r.leave_type)}`, ...statusCell(r.status) });
  rows.push({ left: "OT", bold: true });
  if (!(ot ?? []).length) rows.push({ left: "ไม่มีในช่วง 30 วัน", color: "#888888" });
  for (const r of (ot ?? []).slice(0, 6)) rows.push({ left: `${thDate(r.ot_date)} · ${num(Number(r.hours))} ชม.`, ...statusCell(r.status) });
  return reply(token, [flex("คำขอของฉัน", card("คำขอของฉัน", pend ? `รออนุมัติ ${pend} รายการ · ย้อนหลัง 30 วัน` : "ไม่มีคำขอค้าง · ย้อนหลัง 30 วัน", rows, await lastSync()))]);
}

// ---------- team ----------
function leaveKind(t: string) {
  if (t.startsWith("Work from Home")) return "WFH";
  if (t.startsWith("Switch")) return "สลับวันหยุด";
  return "ลา";
}
async function onWhoIsOff(token: string) {
  const days = Array.from({ length: 7 }, (_, i) => new Date(bkkNow().getTime() + i * 86400_000));
  const first = ymd(days[0]), last = ymd(days[6]);
  const { data } = await sb.from("leave_records").select("emp_id, nick_name, dept, leave_type, st_date, ed_date, status")
    .neq("status", "Declined").lte("st_date", last).gte("ed_date", first).order("dept");
  const ids = [...new Set((data ?? []).map((r: any) => r.emp_id))];
  const { data: st } = ids.length ? await sb.from("staff").select("emp_id, sites").in("emp_id", ids) : { data: [] as any[] };
  const site: Record<string, string> = Object.fromEntries((st ?? []).map((x: any) => [x.emp_id, x.sites ?? ""]));
  const WD = ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."];
  const rows: Row[] = [];
  days.forEach((d, i) => {
    const s = ymd(d);
    const list = (data ?? []).filter((r: any) => r.st_date <= s && r.ed_date >= s);
    if (!list.length && i > 0) return;
    rows.push({ left: `${i === 0 ? "วันนี้" : i === 1 ? "พรุ่งนี้" : WD[d.getUTCDay()]} ${thDate(s)}`, bold: true });
    if (!list.length) rows.push({ left: "ไม่มีคนลา", color: "#888888" });
    for (const r of list) rows.push({ left: [nickSite(r.nick_name, site[r.emp_id]), r.dept].filter(Boolean).join(" · "), right: leaveKind(r.leave_type) + (r.status === "Submitted" ? " (รอ)" : ""), color: "#555555" });
  });
  if (rows.length <= 2) rows.push({ left: "วันอื่นในสัปดาห์นี้ไม่มีคนลา", color: "#888888" });
  return reply(token, [flex("ตารางลาทีม", card("ตารางลาทีม", `${thDate(first)} – ${thDate(last)} · ไม่แสดงประเภทและเหตุผลการลา`, rows, await lastSync()))]);
}

async function onCalendar(token: string, emp: string) {
  const today = ymd(bkkNow());
  const until = ymd(new Date(bkkNow().getTime() + 60 * 86400_000));
  const s = await staffInfo(emp);
  const mySites = (s?.sites ?? "").split(/[,\s]+/).filter(Boolean);
  const [{ data }, sync] = await Promise.all([
    sb.from("calendar_events").select("title, type, site, start_date, end_date, status")
      .neq("status", "Cancelled").lte("start_date", until).gte("end_date", today).order("start_date").limit(80),
    lastSync(),
  ]);
  const icon: Record<string, string> = { Holiday: "🏖", Deadline: "⏰", Competition: "🏆", "Class Close": "🎓", Recruitment: "📣", Training: "📚", Camp: "⛺", "Open House": "🏫", Meeting: "👥", "Class Round": "📘" };
  const row = (e: any): Row => ({ left: `${icon[e.type] ?? "•"} ${e.title}${e.site && e.site !== "Multi-site" ? ` (${e.site})` : ""}`, right: thRange(e.start_date, e.end_date), color: "#555555" });
  const all = data ?? [];
  const hol = all.filter((e: any) => e.type === "Holiday");
  const events = all.filter((e: any) => e.type !== "Holiday");
  const mine = events.filter((e: any) => e.site && mySites.includes(e.site));
  const empty = (t: string): Row[] => [{ left: t, color: "#888888" }];
  const c1 = card("🏖 วันหยุด", "60 วันข้างหน้า", hol.length ? hol.slice(0, 12).map(row) : empty("ไม่มีวันหยุดในช่วงนี้"), sync, [pair(btnMsg("📢 ประกาศ", "ประกาศ"))]);
  const c2 = card("🏫 สาขาของฉัน", `${mySites.join(", ") || "ยังไม่ระบุสาขา"} · 60 วันข้างหน้า`, mine.length ? mine.slice(0, 12).map(row) : empty("ไม่มีกิจกรรมของสาขาคุณในช่วงนี้"), sync);
  const c3 = card("📅 ทั้งหมด", "ทุกสาขา · 60 วันข้างหน้า", events.length ? events.slice(0, 14).map(row) : empty("ยังไม่มีกิจกรรม"), sync);
  return reply(token, [flex("ปฏิทิน", carousel([c1, c2, c3]))]);
}

// ---------- rich menus (per user) ----------
async function lineApi(path: string, init: RequestInit = {}, data = false) {
  const r = await fetch(`https://${data ? "api-data" : "api"}.line.me${path}`, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, ...(init.headers ?? {}) } });
  const body = await r.text();
  if (!r.ok) throw new Error(`${path} ${r.status} ${body}`);
  return body ? JSON.parse(body) : {};
}
async function cfg(key: string) { const { data } = await sb.from("app_config").select("value").eq("key", key).maybeSingle(); return data?.value ?? null; }
async function setCfg(key: string, value: string) { await sb.from("app_config").upsert({ key, value, updated_at: new Date().toISOString() }); }
function area(x: number, y: number, w: number, h: number, t: string) { return { bounds: { x, y, width: w, height: h }, action: { type: "message", text: t } }; }
async function makeMenu(name: string, areas: unknown[], img: string) {
  const { richMenuId } = await lineApi("/v2/bot/richmenu", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ size: { width: 2500, height: 1686 }, selected: true, name, chatBarText: "เมนู", areas }) });
  // img: a file in the line-assets bucket, or a full https URL (e.g. a pinned GitHub raw file).
  const pic = await fetch(img.startsWith("https://") ? img : `${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/line-assets/${img}`);
  if (!pic.ok) throw new Error(`image ${img} ${pic.status}`);
  await lineApi(`/v2/bot/richmenu/${richMenuId}/content`, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: await pic.arrayBuffer() }, true);
  return richMenuId as string;
}
const MENU_IMG_BASE = "https://raw.githubusercontent.com/pawiti-dektep/idektep-liff/main/menu";
async function linkStaffMenu(uid: string) { return linkMenuFor(uid); }
async function onInstallMenus(token: string | null): Promise<string> {
  const done = async (msg: string) => { if (token) await reply(token, [text(msg)]); return msg; };
  try {
    for (const k of ["richmenu_guest", "richmenu_staff", "richmenu_exec", "richmenu_admin"]) {
      const old = await cfg(k);
      if (old) { try { await lineApi(`/v2/bot/richmenu/${old}`, { method: "DELETE" }); } catch (_) { /* already gone */ } }
    }
    const W = 1250, H = 843;
    const guest = await makeMenu("Guest v5 (4)", [
      area(0, 0, W, H, "ผู้สมัครงาน"), area(W, 0, W, H, "ทีมงาน"),
      area(0, H, W, H, "คู่ค้า"), area(W, H, W, H, "ติดต่อเรา"),
    ], "richmenu_guest.jpg");
    const c = [0, 833, 1666], cw = [833, 833, 834];
    const staff = await makeMenu("Staff v3 (6)", [
      area(c[0], 0, cw[0], H, "บัญชีของฉัน"), area(c[1], 0, cw[1], H, "ปฏิทิน"), area(c[2], 0, cw[2], H, "ทะเบียนทีม"),
      area(c[0], H, cw[0], H, "ทะเบียนโปรเจ็ค"), area(c[1], H, cw[1], H, "ทะเบียนหลักสูตร"), area(c[2], H, cw[2], H, "ประกาศ"),
    ], "richmenu_staff_v3.jpg");
    const execTiles = (last: string) => [
      area(c[0], 0, cw[0], H, "ภาพรวมวันนี้"), area(c[1], 0, cw[1], H, "เช็คอินวันนี้"), area(c[2], 0, cw[2], H, "สรุปลา/OT"),
      area(c[0], H, cw[0], H, "รออนุมัติ"), area(c[1], H, cw[1], H, "บัญชีของฉัน"), area(c[2], H, cw[2], H, last),
    ];
    const exec = await makeMenu("Exec v1 (6)", execTiles("รายงานรายคน"), `${MENU_IMG_BASE}/richmenu_exec_v1.jpg`);
    const admin = await makeMenu("Admin v1 (6)", execTiles("แอดมิน"), `${MENU_IMG_BASE}/richmenu_admin_v1.jpg`);
    await setCfg("richmenu_guest", guest);
    await setCfg("richmenu_staff", staff);
    await setCfg("richmenu_exec", exec);
    await setCfg("richmenu_admin", admin);
    await lineApi(`/v2/bot/user/all/richmenu/${guest}`, { method: "POST" });
    const { data: links } = await sb.from("line_links").select("line_user_id, emp_id").eq("status", "active");
    const groups: Record<string, string[]> = { [staff]: [], [exec]: [], [admin]: [] };
    for (const l of links ?? []) groups[l.line_user_id === ADMIN ? admin : (await isExecEmp(l.emp_id)) ? exec : staff].push(l.line_user_id);
    for (const [rm, userIds] of Object.entries(groups)) if (userIds.length) await lineApi("/v2/bot/richmenu/bulk/link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ richMenuId: rm, userIds }) });
    return done((`✅ ติดตั้งเมนูแล้ว\n• คนทั่วไป: ค่าเริ่มต้น\n• พนักงาน: ${groups[staff].length} คน\n• ผู้บริหาร: ${groups[exec].length} คน\n• แอดมิน: ${groups[admin].length} คน\nปิดแล้วเปิดแชทใหม่เพื่อให้เมนูเปลี่ยน`));
  } catch (e) {
    console.error("install menus", e);
    return done(`❌ ติดตั้งเมนูไม่สำเร็จ: ${String(e).slice(0, 300)}`);
  }
}
async function onPreviewMenu(token: string, uid: string, which: "guest" | "staff") {
  const id = await cfg(which === "guest" ? "richmenu_guest" : "richmenu_staff");
  if (!id) return reply(token, [text("ยังไม่ได้ติดตั้งเมนู พิมพ์ \"ติดตั้งเมนู\" ก่อน")]);
  await lineApi(`/v2/bot/user/${uid}/richmenu/${id}`, { method: "POST" });
  return reply(token, [text(which === "guest"
    ? "👁 กำลังดูเมนูแบบคนทั่วไป (ผู้สมัคร/คู่ค้าเห็นแบบนี้)\nปิดแล้วเปิดแชทใหม่ถ้าเมนูยังไม่เปลี่ยน\nพิมพ์ \"ดูเมนูพนักงาน\" เพื่อกลับ"
    : "👁 กำลังดูเมนูพนักงาน\nพิมพ์ \"เมนูของฉัน\" เพื่อกลับเป็นเมนูผู้บริหาร/แอดมิน")]);
}

async function onMyAccount(token: string, emp: string, uid: string, prefix: unknown[] = []) {
  const s = await staffInfo(emp);
  const now = bkkNow();
  const mStart = ymd(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)));
  const mStartUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 7 * 3600_000).toISOString();
  const since = ymd(new Date(now.getTime() - 30 * 86400_000));
  const workStart = (await cfg("work_start")) ?? "09:00";
  const [{ data: lv }, { data: ci }, { data: rl }, { data: ro }, sync] = await Promise.all([
    sb.from("leave_records").select("leave_type, days, status, st_date").eq("emp_id", emp).neq("status", "Declined").gte("st_date", mStart),
    sb.from("checkins").select("kind, at, mode").eq("emp_id", emp).gte("at", mStartUtc).order("at"),
    sb.from("leave_records").select("leave_type, st_date, ed_date, status").eq("emp_id", emp).or(`status.in.(Submitted,Review),st_date.gte.${since}`).order("st_date", { ascending: false }).limit(3),
    sb.from("ot_records").select("ot_date, hours, status").eq("emp_id", emp).or(`status.in.(Submitted,Review),ot_date.gte.${since}`).order("ot_date", { ascending: false }).limit(3),
    lastSync(),
  ]);
  let leaveDays = 0, unpaid = 0, wfh = 0;
  for (const r of lv ?? []) {
    const k = leaveKind(r.leave_type);
    if (k === "WFH") wfh += Number(r.days ?? 0);
    else if (k === "ลา") { leaveDays += Number(r.days ?? 0); if (r.leave_type.startsWith("Leave Without Pay")) unpaid += Number(r.days ?? 0); }
  }
  const firstInByDay: Record<string, string> = {};
  for (const c of ci ?? []) { if (c.kind !== "in") continue; const d = ymd(bkk(new Date(c.at))); firstInByDay[d] ??= c.at; }
  const late = Object.values(firstInByDay).filter((at) => hhmm(at) > workStart).length;
  const wfhDays = new Set((ci ?? []).filter((c: any) => c.kind === "in" && c.mode === "wfh").map((c: any) => ymd(bkk(new Date(c.at))))).size;
  const today = ymd(now);
  const todayIns = (ci ?? []).filter((c: any) => ymd(bkk(new Date(c.at))) === today);
  const tin = todayIns.find((c: any) => c.kind === "in"), tout = [...todayIns].reverse().find((c: any) => c.kind === "out");
  const month = `${TH_MONTH[now.getUTCMonth()]} ${now.getUTCFullYear() + 543}`;
  const name = s?.nick_name || s?.full_name_th || emp;

  const info = card(`ข้อมูล · ${name}`, s?.full_name_th ?? "", [
    { left: "รหัส", right: s?.emp_id ?? emp, color: "#555555" },
    { left: "แผนก", right: s?.dept ?? "-", color: "#555555" },
    { left: "ตำแหน่ง", right: s?.position ?? "-", color: "#555555" },
    { left: "ไซต์", right: s?.sites ?? "-", color: "#555555" },
    { left: `เดือนนี้ (${month})`, bold: true },
    { left: "ลา", right: `${num(leaveDays)} วัน`, color: "#555555" },
    ...(unpaid ? [{ left: "ลาไม่รับค่าจ้าง", right: `${num(unpaid)} วัน`, color: "#C0392B" }] : []),
    { left: "WFH", right: `${num(wfh)} วัน`, color: "#555555" },
  ], sync);

  const pend = [...(rl ?? []), ...(ro ?? [])].filter((r: any) => r.status === "Submitted" || r.status === "Review").length;
  const reqRows: Row[] = [{ left: "ใบลา", bold: true }];
  if (!(rl ?? []).length) reqRows.push({ left: "ไม่มีใน 30 วัน", color: "#888888" });
  for (const r of rl ?? []) reqRows.push({ left: `${thRange(r.st_date, r.ed_date)} · ${shortType(r.leave_type)}`, ...statusCell(r.status) });
  reqRows.push({ left: "OT", bold: true });
  if (!(ro ?? []).length) reqRows.push({ left: "ไม่มีใน 30 วัน", color: "#888888" });
  for (const r of ro ?? []) reqRows.push({ left: `${thDate(r.ot_date)} · ${num(Number(r.hours))} ชม.`, ...statusCell(r.status) });
  const req = card("คำขอ", pend ? `รออนุมัติ ${pend} รายการ` : "ไม่มีคำขอค้าง", reqRows, sync, [
    pair(btnMsg("วันลาคงเหลือ", "วันลาคงเหลือ"), btnMsg("OT ของฉัน", "OT ของฉัน")),
    pair(btnUri("ยื่นลา", FORM_LEAVE), btnUri("ยื่น OT", FORM_OT)),
    pair(btnUri("ลงเวลา (Timesheet)", FORM_TIME_FT)),
    pair(btnMsg("ดูคำขอทั้งหมด", "คำขอของฉัน"), btnMsg("ฟอร์มอื่นๆ", "ฟอร์ม & เครื่องมือ")),
  ]);

  const chk = card("เช็คอิน", `วันนี้ ${thDate(today)}`, [
    { left: "เข้างาน", right: tin ? `${hhmm(tin.at)}${tin.mode === "wfh" ? " · 🏠 WFH" : ""}` : "ยังไม่เช็คอิน", color: tin ? "#2E7D32" : "#888888" },
    { left: "เลิกงาน", right: tout ? hhmm(tout.at) : "–", color: tout ? "#2E7D32" : "#888888" },
    { left: `เดือนนี้ (${month})`, bold: true },
    { left: "เช็คอิน", right: `${Object.keys(firstInByDay).length} วัน${wfhDays ? ` (WFH ${wfhDays})` : ""}`, color: "#2E7D32" },
    { left: `มาสาย (หลัง ${workStart})`, right: `${late} วัน`, color: late ? "#B7791F" : "#2E7D32" },
  ], "🔒 ตำแหน่งเห็นเฉพาะผู้ดูแลระบบ", [
    pair(
      tin ? btnDone(`✓ เช็คอินแล้ว ${hhmm(tin.at)}`) : btnMsg("📍 เช็คอิน", "เช็คอิน", true),
      tout ? btnDone(`✓ เช็คเอาท์แล้ว ${hhmm(tout.at)}`) : tin ? btnMsg("🏁 เช็คเอาท์", "เช็คเอาท์", true) : btnDone("🏁 เช็คเอาท์"),
    ),

  ]);
  const va = await viewAs(uid);
  if (va) (info as any).footer = { type: "box", layout: "vertical", contents: [{ type: "text", text: `👁 ดูแทน ${name} · พิมพ์ "เลิกดูแทน" เพื่อกลับ`, size: "xxs", color: "#999999", wrap: true, align: "center" }] };
  const exempt = await isCheckinExempt(emp);
  return reply(token, [...prefix, flex("บัญชีของฉัน", carousel(exempt ? [info, req] : [info, req, chk]))]);
}

function onToolsMenu(token: string) {
  return reply(token, [flex("ฟอร์ม & เครื่องมือ", {
    type: "bubble",
    header: { type: "box", layout: "vertical", backgroundColor: PURPLE, paddingAll: "16px", contents: [
      { type: "text", text: "ฟอร์ม & เครื่องมือ", color: "#FFFFFF", size: "lg", weight: "bold" },
      { type: "text", text: "เลือกหมวด", color: GOLD, size: "xs" },
    ] },
    body: { type: "box", layout: "vertical", spacing: "sm", contents: TOOL_CATS.map((c) => pair(btnMsg(c.short, `เครื่องมือ ${c.short}`))) },
  })]);
}

async function regLink(tab: "team" | "proj") { const id = await cfg("liff_checkin_id"); return id ? `https://liff.line.me/${id}/reg.html?tab=${tab}` : null; }
async function onDirectoryPick(token: string) {
  const full = await regLink("team");
  return reply(token, [flex("ทะเบียนทีม", card("ทะเบียนทีม", "เลือกวิธีดู", [{ left: "ดูรายชื่อทีมงานแยกตามแผนก หรือตามสาขา" }], undefined,
    [...(full ? [pair(btnUri("📖 เปิดทะเบียนเต็มจอ (ค้นหาได้)", full))] : []),
     pair(btnMsg("ตามแผนก", "ทะเบียนทีม แผนก", true), btnMsg("ตามสาขา", "ทะเบียนทีม สาขา")), pair(btnMsg("ตารางลาทีม 7 วัน", "ตารางลาทีม"))]))]);
}
async function onDirectory(token: string, by: "dept" | "site") {
  const { data } = await sb.from("staff").select("nick_name, full_name_th, dept, position, sites").eq("active", true).order("nick_name");
  const groups: Record<string, any[]> = {};
  for (const s of data ?? []) {
    const keys = by === "dept" ? [s.dept || "อื่นๆ"] : ((s.sites ?? "").split(/[,\s]+/).filter(Boolean).length ? (s.sites as string).split(/[,\s]+/).filter(Boolean) : ["ไม่ระบุสาขา"]);
    for (const k of keys) (groups[k] ??= []).push(s);
  }
  const bubbles = Object.entries(groups).sort((a, b) => b[1].length - a[1].length).slice(0, 12).map(([k, list]) =>
    card(k, `${list.length} คน`, list.slice(0, 25).map((s: any) => ({ left: `${s.nick_name || "-"} · ${s.position || ""}`, right: by === "dept" ? (s.sites || "") : (s.dept || ""), color: "#555555" })),
      undefined, [pair(btnMsg(by === "dept" ? "ดูตามสาขา" : "ดูตามแผนก", by === "dept" ? "ทะเบียนทีม สาขา" : "ทะเบียนทีม แผนก"))]));
  return reply(token, [flex("ทะเบียนทีม", carousel(bubbles))]);
}

// ---------- projects ----------
const PROJ_CATS = ["Innovation", "Course", "Competition", "System", "Tools", "BD", "Academic", "Standard", "People Dev", "Workflow", "HR", "Management"];
const PROJ_ST: Record<string, { t: string; c: string }> = {
  "In Progress": { t: "กำลังทำ", c: "#2E7D32" }, "To Do": { t: "ยังไม่เริ่ม", c: "#555555" }, "On Hold": { t: "พักไว้", c: "#B7791F" },
  "Done": { t: "เสร็จแล้ว", c: "#1565C0" }, "Idea": { t: "ไอเดีย", c: "#888888" },
};
const PROJ_ORDER = ["In Progress", "On Hold", "To Do", "Idea", "Done"];
async function loadProjects(uid: string) {
  const all = uid === ADMIN && !(await viewAs(uid));
  let q = sb.from("projects").select("name, category, status, owner, members, due_date, sites, descr, visible");
  if (!all) q = q.eq("visible", true);
  const { data } = await q;
  return { list: (data ?? []) as any[], all };
}
function projSort(a: any, b: any) {
  const s = PROJ_ORDER.indexOf(a.status) - PROJ_ORDER.indexOf(b.status);
  if (s) return s;
  if (a.due_date !== b.due_date) return !a.due_date ? 1 : !b.due_date ? -1 : a.due_date < b.due_date ? -1 : 1;
  return a.name.localeCompare(b.name);
}
function projRow(p: any, showCat = false): Row {
  const st = PROJ_ST[p.status] ?? { t: p.status ?? "-", c: "#555555" };
  return { left: `${p.visible ? "" : "🔒 "}${p.name}${showCat ? ` · ${p.category}` : ""}`, right: `${st.t}${p.due_date ? `\nถึง ${thDate(p.due_date)}` : ""}`, color: st.c };
}
async function onProjects(token: string, emp: string, uid: string) {
  const [{ list, all }, sync] = await Promise.all([loadProjects(uid), lastSync()]);
  const mine = list.filter((p) => p.owner === emp || (p.members ?? "").split(",").includes(emp)).sort(projSort);
  const doing = list.filter((p) => p.status === "In Progress").sort(projSort);
  const empty = (t: string): Row[] => [{ left: t, color: "#888888" }];
  const sub = all ? "แอดมินเห็นทั้งหมด · 🔒 = ซ่อนจากทีม" : "";
  const c1 = card("👤 โปรเจ็คของฉัน", sub || "ที่คุณเป็นผู้รับผิดชอบหรือสมาชิก", mine.length ? mine.slice(0, 15).map((p) => projRow(p, true)) : empty("ยังไม่มีโปรเจ็คที่ระบุชื่อคุณ"), sync);
  const c2 = card("🚀 กำลังทำ", `${doing.length} โปรเจ็ค`, doing.length ? doing.slice(0, 15).map((p) => projRow(p, true)) : empty("ยังไม่มีโปรเจ็คที่กำลังทำ"), sync);
  const counts = PROJ_CATS.map((c) => [c, list.filter((p) => p.category === c).length] as const).filter(([, n]) => n);
  const full = await regLink("proj");
  const btns: unknown[] = full ? [pair(btnUri("📖 เปิดเต็มจอ (ค้นหา/กรองได้)", full))] : [];
  for (let i = 0; i < counts.length; i += 2) btns.push(pair(...counts.slice(i, i + 2).map(([c, n]) => btnMsg(`${c} (${n})`, `โปรเจ็ค ${c}`))));
  const c3 = { ...card("🗂 ตามหมวด", `ทั้งหมด ${list.length} โปรเจ็ค · แตะหมวดเพื่อดู`, [], undefined, btns), body: { type: "box", layout: "vertical", spacing: "sm", contents: btns.length ? btns : [{ type: "text", text: "ยังไม่มีโปรเจ็ค", size: "sm", color: "#888888" }] } };
  delete (c3 as any).footer;
  return reply(token, [flex("ทะเบียนโปรเจ็ค", carousel([c1, c2, c3]))]);
}
async function onProjectCat(token: string, uid: string, cat: string) {
  const c = PROJ_CATS.find((x) => x.toLowerCase() === cat.toLowerCase());
  if (!c) return reply(token, [text(`ไม่พบหมวด ${cat}`)]);
  const [{ list }, sync] = await Promise.all([loadProjects(uid), lastSync()]);
  const rows = list.filter((p) => p.category === c).sort(projSort);
  const ids = [...new Set(rows.map((p) => p.owner).filter(Boolean))];
  const { data: st } = ids.length ? await sb.from("staff").select("emp_id, nick_name, sites").in("emp_id", ids) : { data: [] as any[] };
  const nick: Record<string, string> = Object.fromEntries((st ?? []).map((x: any) => [x.emp_id, nickSite(x.nick_name, x.sites, x.emp_id)]));
  const out: Row[] = [];
  for (const p of rows.slice(0, 20)) {
    out.push(projRow(p));
    const meta = [p.owner ? `👤 ${nick[p.owner] ?? p.owner}` : "", p.sites ? `📍 ${p.sites}` : "", p.descr ?? ""].filter(Boolean).join(" · ");
    if (meta) out.push({ left: meta, color: "#777777" });
  }
  return reply(token, [flex(`โปรเจ็ค ${c}`, card(`🗂 ${c}`, `${rows.length} โปรเจ็ค`, out.length ? out : [{ left: "ไม่มีโปรเจ็คในหมวดนี้", color: "#888888" }], sync,
    [pair(btnMsg("กลับทะเบียนโปรเจ็ค", "ทะเบียนโปรเจ็ค"))]))]);
}

// ---------- announcements ----------
async function onAnnouncements(token: string, uid: string) {
  const { data } = await sb.from("announcements").select("id, title, body, posted_at").eq("active", true).order("posted_at", { ascending: false }).limit(5);
  const isAdmin = uid === ADMIN;
  if (!(data ?? []).length) return reply(token, [text("ยังไม่มีประกาศ")]);
  const liffId = await cfg("liff_checkin_id");
  const preview = (b: string) => { const t = String(b).replace(/\n{2,}/g, "\n").split("\n").slice(0, 3).join("\n"); return t.length > 140 ? t.slice(0, 140) + "…" : t; };
  const bubbles = (data ?? []).map((a: any) => {
    const d = bkk(new Date(a.posted_at));
    const more = liffId ? `https://liff.line.me/${liffId}/ann.html?id=${a.id}` : null;
    return {
      type: "bubble",
      header: { type: "box", layout: "vertical", backgroundColor: PURPLE, paddingAll: "16px", contents: [
        { type: "text", text: a.title, color: "#FFFFFF", weight: "bold", size: "md", wrap: true },
        { type: "text", text: `${d.getUTCDate()} ${TH_MONTH[d.getUTCMonth()]} ${d.getUTCFullYear() + 543}`, color: GOLD, size: "xs", margin: "xs" },
      ] },
      body: { type: "box", layout: "vertical", contents: [{ type: "text", text: more ? preview(a.body) : String(a.body).slice(0, 1800), size: "sm", color: "#333333", wrap: true }] },
      footer: { type: "box", layout: "vertical", spacing: "sm", contents: [
        ...(more ? [{ type: "button", style: "primary", color: PURPLE, height: "sm", action: { type: "uri", label: "อ่านต่อ", uri: more } }] : []),
        ...(isAdmin ? [{ type: "text", text: `#${a.id} · ลบ: พิมพ์ "ลบประกาศ ${a.id}"`, size: "xxs", color: "#999999", align: "center" }] : []),
      ] },
    };
  });
  return reply(token, [flex("ประกาศ", carousel(bubbles))]);
}
async function onPostAnnouncement(token: string, raw: string) {
  const lines = raw.split("\n").map((l) => l.trimEnd());
  while (lines.length && !lines[0].trim()) lines.shift();
  if (!lines.length) return reply(token, [text("พิมพ์แบบนี้:\nโพสต์ประกาศ\n<หัวข้อ>\n<เนื้อหา>")]);
  const title = lines.shift()!.trim().slice(0, 80);
  const body = lines.join("\n").trim() || title;
  const { data } = await sb.from("announcements").insert({ title, body, posted_by: "admin" }).select("id").single();
  return reply(token, [text(`✅ โพสต์ประกาศ #${data?.id} แล้ว\n"${title}"\nทีมเปิดดูได้จาก "ประกาศ" (ไม่ส่งแจ้งเตือน)`)]);
}

// ---------- tools ----------
async function onToolCat(token: string, emp: string, short: string) {
  const c = TOOL_CATS.find((x) => x.short === short);
  if (!c) return;
  const s = await staffInfo(emp);
  const { data } = await sb.from("tools").select("name, descr, url, depts, units").eq("cat", c.cat).eq("active", true).order("sort");
  const sites = (s?.sites ?? "").split(/[,\s]+/).filter(Boolean);
  const list = (data ?? []).filter((t: any) =>
    (!t.depts || t.depts.includes(s?.dept)) && (!t.units || t.units.some((u: string) => sites.includes(u) || u === "HQ")));
  const rows: Row[] = list.map((t: any) => ({ left: `${t.name} ›`, uri: t.url }));
  return reply(token, [flex(c.short, card(c.short, "แตะชื่อเพื่อเปิด", rows.length ? rows : [{ left: "ไม่มีเครื่องมือในหมวดนี้สำหรับคุณ", color: "#888888" }], "ลิงก์บางอันต้องล็อกอิน Smartsheet / Google / Microsoft"))]);
}

// ---------- check-in ----------
const CONSENT_TEXT = "รับทราบการเก็บตำแหน่ง";
function locationPrompt(kind: "in" | "out") {
  return {
    type: "text",
    text: `${kind === "in" ? "📍 เช็คอิน" : "🏁 เช็คเอาท์"}\nกดปุ่ม "ส่งตำแหน่ง" ด้านล่าง แล้วกดแชร์ตำแหน่งปัจจุบัน\n(ใช้ได้ในแอป LINE บนมือถือ)\n\n🔒 เก็บตำแหน่งเฉพาะครั้งนี้ · ผู้ดูแลระบบเท่านั้นที่เห็น`,
    quickReply: { items: [{ type: "action", action: { type: "location", label: "📍 ส่งตำแหน่ง" } }] },
  };
}
function consentCard() {
  return flex("แจ้งการเก็บข้อมูลตำแหน่ง", card("🔒 แจ้งการเก็บข้อมูลตำแหน่ง", "อ่านครั้งเดียวก่อนเช็คอินครั้งแรก", [
    { left: "• เก็บตำแหน่งเฉพาะตอนที่คุณกดเช็คอิน/เช็คเอาท์และกดส่งตำแหน่งเอง ไม่มีการติดตามตลอดเวลา" },
    { left: "• สิ่งที่เก็บ: เวลา พิกัด และชื่อสถานที่ที่ส่งมา" },
    { left: "• ใช้เพื่อดูการเข้างานและการทำงานนอกสถานที่" },
    { left: "• ผู้ที่ดูได้: ผู้ดูแลระบบเท่านั้น เพื่อนร่วมทีมไม่เห็น" },
    { left: "• สงสัยหรือขอดู/ลบข้อมูลของตัวเอง ทักในแชทนี้ได้" },
  ], undefined, [btnMsg("✅ รับทราบ", CONSENT_TEXT, true)]));
}
async function onCheckStart(token: string, uid: string, kind: "in" | "out") {
  const emp = await ownLink(uid);
  if (!emp) return reply(token, [text("เช็คอินได้เฉพาะทีมงานที่ยืนยันตัวตนแล้ว กด \"ทีมงาน\" เพื่อเริ่มยืนยันตัวตน")]);
  if (await isCheckinExempt(emp)) return reply(token, [text("บัญชีนี้ไม่ต้องเช็คอิน–เช็คเอาท์ครับ")]);
  const { data: today } = await sb.from("checkins").select("kind, at").eq("emp_id", emp).gte("at", bkkDayStartUtc()).order("at");
  const tIn = (today ?? []).find((c: any) => c.kind === "in"), tOut = [...(today ?? [])].reverse().find((c: any) => c.kind === "out");
  const blocked = checkBlock(kind, tIn ? hhmm(tIn.at) : null, tOut ? hhmm(tOut.at) : null);
  if (blocked) {
    const next = kind === "in" && tIn && !tOut ? [btnMsg("🏁 เช็คเอาท์", "เช็คเอาท์", true)] : kind === "out" && !tIn ? [btnMsg("📍 เช็คอิน", "เช็คอิน", true)] : [];
    return reply(token, [flex("ใช้สิทธิ์วันนี้แล้ว", card(kind === "in" ? "📍 เช็คอิน" : "🏁 เช็คเอาท์", `วันนี้ ${thDate(ymd(bkkNow()))}`, [{ left: blocked }], undefined, next))]);
  }
  await sb.from("checkin_pending").upsert({ line_user_id: uid, kind, at: new Date().toISOString() });
  const liffId = await cfg("liff_checkin_id");
  if (liffId) {
    return reply(token, [{
      ...flex(kind === "in" ? "เช็คอิน" : "เช็คเอาท์", card(kind === "in" ? "📍 เช็คอิน" : "🏁 เช็คเอาท์", "กดปุ่มเพื่อเปิดหน้าเช็คอิน (จับ GPS อัตโนมัติ)",
        [{ left: "เลือก เข้าที่ทำงาน หรือ 🏠 WFH แล้วอนุญาตตำแหน่งเมื่อระบบถาม" }], "🔒 ตำแหน่งเห็นเฉพาะผู้ดูแลระบบ",
        [btnUri(kind === "in" ? "📍 เปิดหน้าเช็คอิน" : "🏁 เปิดหน้าเช็คเอาท์", `https://liff.line.me/${liffId}`)])),
    }]);
  }
  const { data: c } = await sb.from("checkin_consent").select("at").eq("line_user_id", uid).maybeSingle();
  if (!c) return reply(token, [consentCard()]);
  return reply(token, [locationPrompt(kind)]);
}
async function onConsent(token: string, uid: string) {
  const emp = await ownLink(uid);
  if (!emp) return reply(token, [text("เช็คอินได้เฉพาะทีมงานที่ยืนยันตัวตนแล้ว")]);
  await sb.from("checkin_consent").upsert({ line_user_id: uid, emp_id: emp, at: new Date().toISOString(), notice_version: "v1" });
  await audit(uid, emp, "checkin_consent", { version: "v1" });
  const { data: p } = await sb.from("checkin_pending").select("kind").eq("line_user_id", uid).maybeSingle();
  return reply(token, [locationPrompt((p?.kind as "in" | "out") ?? "in")]);
}

async function onLocation(token: string, uid: string, ev: any) {
  const liffId = await cfg("liff_checkin_id");
  if (liffId) {
    return reply(token, [flex("เช็คอินผ่านหน้าเช็คอินเท่านั้น", card("📍 เช็คอินผ่านหน้าเช็คอินเท่านั้น", "ไม่รับการส่งตำแหน่งในแชทแล้ว",
      [{ left: "ตำแหน่งที่ส่งมาไม่ถูกบันทึก กรุณากดปุ่มด้านล่างเพื่อเปิดหน้าเช็คอิน" }], undefined,
      [btnUri("📍 เปิดหน้าเช็คอิน", `https://liff.line.me/${liffId}`)]))]);
  }
  const emp = await ownLink(uid);
  if (!emp) return reply(token, [text("เช็คอินได้เฉพาะทีมงานที่ยืนยันตัวตนแล้ว")]);
  const { data: c } = await sb.from("checkin_consent").select("at").eq("line_user_id", uid).maybeSingle();
  if (!c) return reply(token, [text("ยังไม่ได้บันทึกตำแหน่งนี้ กรุณากด \"รับทราบ\" ก่อนแล้วส่งตำแหน่งอีกครั้ง"), consentCard()]);
  const { data: p } = await sb.from("checkin_pending").select("kind, at").eq("line_user_id", uid).maybeSingle();
  let kind: "in" | "out";
  if (p && Date.now() - new Date(p.at).getTime() < 15 * 60_000) kind = p.kind;
  else {
    const { data: last } = await sb.from("checkins").select("kind").eq("emp_id", emp).gte("at", bkkDayStartUtc()).order("at", { ascending: false }).limit(1).maybeSingle();
    kind = last?.kind === "in" ? "out" : "in";
  }
  const { data: todayRecs } = await sb.from("checkins").select("kind, at").eq("emp_id", emp).gte("at", bkkDayStartUtc()).order("at");
  const fi = (todayRecs ?? []).find((c: any) => c.kind === "in"), fo = (todayRecs ?? []).find((c: any) => c.kind === "out");
  const block = checkBlock(kind, fi ? hhmm(fi.at) : null, fo ? hhmm(fo.at) : null);
  if (block) { await sb.from("checkin_pending").delete().eq("line_user_id", uid); return reply(token, [text(`⚠️ ${block}`)]); }
  const m = ev.message;
  const at = new Date(ev.timestamp ?? Date.now()).toISOString();
  await sb.from("checkins").insert({ emp_id: emp, line_user_id: uid, kind, at, lat: m.latitude, lng: m.longitude, address: m.address ?? null, title: m.title ?? null });
  await sb.from("checkin_pending").delete().eq("line_user_id", uid);
  const { data: today } = await sb.from("checkins").select("kind, at").eq("emp_id", emp).gte("at", bkkDayStartUtc()).order("at");
  const firstIn = (today ?? []).find((c: any) => c.kind === "in");
  const rows: Row[] = [
    { left: "เวลา", right: hhmm(at) },
    { left: "ตำแหน่ง", right: (m.title || m.address || `${m.latitude.toFixed(5)}, ${m.longitude.toFixed(5)}`).slice(0, 80), color: "#555555" },
  ];
  if (kind === "out" && firstIn) {
    const mins = Math.round((new Date(at).getTime() - new Date(firstIn.at).getTime()) / 60000);
    rows.push({ left: "เช็คอินเมื่อ", right: hhmm(firstIn.at), color: "#555555" });
    rows.push({ left: "รวมเวลา", right: `${Math.floor(mins / 60)} ชม. ${mins % 60} นาที`, color: "#2E7D32" });
  }
  return reply(token, [flex(kind === "in" ? "เช็คอินแล้ว" : "เช็คเอาท์แล้ว", card(kind === "in" ? "✅ เช็คอินแล้ว" : "✅ เช็คเอาท์แล้ว", thDate(ymd(bkkNow())), rows, "อย่าลืมลงเวลาใน Timesheet ตามปกติ", kind === "in" ? [btnMsg("🏁 เช็คเอาท์ตอนเลิกงาน", "เช็คเอาท์")] : []))]);
}

// Summary card sent back to the chat after checking in/out on the LIFF page.
const CHECK_DONE_TEXT = { in: "✅ เช็คอินแล้ว", out: "🏁 เช็คเอาท์แล้ว" } as const;
async function checkSummary(emp: string) {
  const [{ data: today }, workStart, liffId, st] = await Promise.all([
    sb.from("checkins").select("kind, at, mode, title").eq("emp_id", emp).gte("at", bkkDayStartUtc()).order("at"),
    cfg("work_start"), cfg("liff_checkin_id"), staffInfo(emp),
  ]);
  const tin = (today ?? []).find((c: any) => c.kind === "in"), tout = [...(today ?? [])].reverse().find((c: any) => c.kind === "out");
  if (!tin) return null;
  const ws = workStart ?? "09:30";
  const late = hhmm(tin.at) > ws;
  const rows: Row[] = [
    { left: "รูปแบบ", right: tin.mode === "wfh" ? "🏠 WFH" : "🏢 เข้าที่ทำงาน" },
    { left: "เข้างาน", right: `${hhmm(tin.at)}${late ? " · สาย" : ""}`, color: late ? "#B7791F" : "#2E7D32" },
    { left: "เลิกงาน", right: tout ? hhmm(tout.at) : "ยังไม่เช็คเอาท์", color: tout ? "#2E7D32" : "#888888" },
  ];
  let over = 0;
  if (tout) {
    const m = Math.round((Date.parse(tout.at) - Date.parse(tin.at)) / 60000);
    const dur = (x: number) => `${Math.floor(x / 60)} ชม. ${x % 60} นาที`;
    rows.push({ left: "รวมเวลาวันนี้", right: dur(m), bold: true });
    // Standard day length incl. lunch, from app_config work_hours (default 9 = 09:30–18:30).
    const std = Math.round(Number((await cfg("work_hours")) ?? 9) * 60);
    over = m - std;
    if (over > 0) rows.push({ left: "เกินเวลาปกติ", right: dur(over), color: "#C0392B", bold: true });
    else if (over < 0) rows.push({ left: "น้อยกว่าเวลาปกติ", right: dur(-over), color: "#B7791F" });
  }
  if (tin.mode === "wfh") {
    const d = ymd(bkkNow());
    const { data: wq } = await sb.from("leave_records").select("status").eq("emp_id", emp).like("leave_type", "Work from Home%").neq("status", "Declined").lte("st_date", d).gte("ed_date", d).limit(1);
    if (!(wq ?? []).length) rows.push({ left: "⚠️ ยังไม่พบคำขอ WFH ของวันนี้ อย่าลืมยื่นในฟอร์มลา", color: "#B7791F" });
  }
  const done = !!tout;
  return flex(done ? "สรุปวันนี้" : "เช็คอินแล้ว", card(done ? "🏁 เช็คเอาท์แล้ว" : "✅ เช็คอินแล้ว", `${st?.nick_name ? `${st.nick_name} · ` : ""}วันนี้ ${thDate(ymd(bkkNow()))}`, rows,
    over > 0 ? "ทำงานเกินเวลา กรอกคำขอ OT แล้วลง Timesheet ได้เลย" : done ? "อย่าลืมลง Timesheet ของวันนี้" : "อย่าลืมลงเวลาใน Timesheet ตามปกติ",
    !done && liffId ? [pair(btnUri("🏁 เช็คเอาท์ตอนเลิกงาน", `https://liff.line.me/${liffId}`))]
      : [...(over > 0 && FORM_OT ? [pair(btnUri("⏱ กรอกคำขอ OT", FORM_OT))] : []), ...(FORM_TIME_FT ? [pair(btnUri("📝 ลงเวลางาน (Timesheet)", FORM_TIME_FT))] : [])]));
}
async function onCheckDoneText(token: string, uid: string) {
  const emp = await ownLink(uid);
  if (!emp) return reply(token, [text("เช็คอินได้เฉพาะทีมงานที่ยืนยันตัวตนแล้ว")]);
  const m = await checkSummary(emp);
  return reply(token, [m ?? text("วันนี้ยังไม่ได้เช็คอิน พิมพ์ \"เช็คอิน\" เพื่อเริ่ม")]);
}

async function onCheckinsToday(token: string) {
  const { data } = await sb.from("checkins").select("emp_id, kind, at, lat, lng, title, address, mode").gte("at", bkkDayStartUtc()).order("at");
  const ids = [...new Set((data ?? []).map((c: any) => c.emp_id))];
  const { data: st } = ids.length ? await sb.from("staff").select("emp_id, nick_name, sites").in("emp_id", ids) : { data: [] as any[] };
  const info: Record<string, any> = Object.fromEntries((st ?? []).map((s: any) => [s.emp_id, s]));
  const per: Record<string, { in?: any; out?: any }> = {};
  for (const c of data ?? []) {
    const p = (per[c.emp_id] ??= {});
    if (c.kind === "in" && !p.in) p.in = c;
    if (c.kind === "out") p.out = c;
  }
  const rows: Row[] = [];
  for (const [emp, p] of Object.entries(per)) {
    const s = info[emp];
    rows.push({ left: `${p.in?.mode === "wfh" ? "🏠 " : ""}${nickSite(s?.nick_name, s?.sites, emp)}${p.in?.mode === "wfh" ? " · WFH" : ""}`, right: `${p.in ? hhmm(p.in.at) : "–"} → ${p.out ? hhmm(p.out.at) : "–"}`, bold: true });
    const loc = p.in ?? p.out;
    if (loc) rows.push({ left: `📍 ${(loc.title || loc.address || "ดูแผนที่").slice(0, 60)} ›`, uri: `https://www.google.com/maps?q=${loc.lat},${loc.lng}` });
  }
  const { count } = await sb.from("staff").select("emp_id", { count: "exact", head: true }).eq("active", true);
  return reply(token, [flex("เช็คอินวันนี้", card("เช็คอินวันนี้", `${thDate(ymd(bkkNow()))} · ${Object.keys(per).length}/${count ?? "-"} คน`, rows.length ? rows : [{ left: "ยังไม่มีใครเช็คอิน", color: "#888888" }], "แตะตำแหน่งเพื่อเปิด Google Maps"))]);
}

// ---------- admin: view as ----------
async function onViewAs(token: string, uid: string, empRaw: string | null) {
  if (!empRaw) {
    await sb.from("admin_view_as").delete().eq("line_user_id", uid);
    return reply(token, [text("เลิกดูแทนแล้ว กลับเป็นมุมมองของคุณเอง")]);
  }
  const emp = empRaw.toUpperCase();
  const s = await staffInfo(emp);
  if (!s) return reply(token, [text(`ไม่พบรหัส ${emp} ในรายชื่อทีมงาน`)]);
  await sb.from("admin_view_as").upsert({ line_user_id: uid, emp_id: emp, started_at: new Date().toISOString() });
  await audit(uid, emp, "admin_view_as");
  return sendMenu(token, emp, uid, [text(`👁 กำลังดูแทน ${s.nick_name ?? ""} (${emp})\nกดเมนูได้ตามปกติ · พิมพ์ "เลิกดูแทน" เพื่อกลับ\n(เช็คอินยังบันทึกเป็นของคุณเอง)`)]);
}

// ---------- coming soon ----------
const SOON: Record<string, { title: string; lines: string[] }> = {
  "คู่ค้า": { title: "คู่ค้า", lines: ["สำหรับไลเซนซี มหาวิทยาลัย และสปอนเซอร์ที่มีสัญญากับ iDektep", "ติดต่อ AE · แจ้งปัญหา · สั่ง/ติดตามชุดคิท · เอกสารคู่ค้า"] },
  "ทะเบียนหลักสูตร": { title: "ทะเบียนหลักสูตร", lines: ["หลักสูตร L1–L3 Advance Academy Camp และรุ่นที่เปิดอยู่"] },
  "ข้อมูลโครงการ": { title: "ข้อมูลโครงการ", lines: ["รายละเอียดโครงการและหลักสูตรของ iDektep"] },
  "ติดต่อเรา": { title: "ติดต่อเรา", lines: ["ช่องทางติดต่อทีมงานและแจ้งปัญหา"] },
  "ผู้สมัครงาน": { title: "ผู้สมัครงาน", lines: ["ตำแหน่งที่เปิดรับ · สมัครงาน · ติดตามสถานะการสมัคร"] },
};
function onSoon(token: string, key: string) {
  const s = SOON[key];
  return reply(token, [flex(s.title, card(s.title, "🚧 เร็วๆ นี้ · ยังไม่เปิดใช้งาน", s.lines.map((l) => ({ left: l })), "iDEKTEP Internal"))]);
}

// ---------- verification ----------
async function onVerify(token: string, uid: string, empRaw: string, last4: string) {
  const emp = empRaw.toUpperCase();
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await sb.from("link_audit").select("id", { count: "exact", head: true })
    .eq("line_user_id", uid).in("action", ["verify_fail", "verify_not_found"]).gte("at", since);
  if ((count ?? 0) >= 5) return reply(token, [text("❌ ยืนยันตัวตนไม่สำเร็จ\nลองผิดครบ 5 ครั้งแล้ว กรุณาลองใหม่ใน 1 ชั่วโมง หรือติดต่อผู้ดูแล")]);

  const { data: existing } = await sb.from("line_links").select("status, emp_id").eq("line_user_id", uid).maybeSingle();
  if (existing?.status === "active") return reply(token, [text("บัญชี LINE นี้ยืนยันตัวตนแล้ว กด \"ทีมงาน\" เพื่อเปิดเมนู")]);

  const { data: rows, error } = await sb.rpc("check_staff", { p_emp_id: emp, p_last4: last4 });
  if (error) { console.error(error); return reply(token, [text("ระบบขัดข้อง กรุณาลองใหม่ภายหลัง")]); }
  const r = rows?.[0];
  if (!r || !r.ok) {
    await audit(uid, r ? emp : null, r ? "verify_fail" : "verify_not_found", { emp });
    const left = 5 - ((count ?? 0) + 1);
    if (left <= 0) await push(ADMIN, [text(`⚠️ มีคนยืนยันตัวตนผิด 5 ครั้งใน 1 ชม. (ล่าสุดใช้รหัส ${emp}) · ระบบล็อกไว้ 1 ชม.`)]);
    return reply(token, [text(`❌ ยืนยันตัวตนไม่สำเร็จ\nรหัสพนักงานหรือเบอร์โทร 4 ตัวท้ายไม่ถูกต้อง\n${left > 0 ? `ลองใหม่ได้อีก ${left} ครั้ง` : "ลองครบ 5 ครั้งแล้ว กรุณาลองใหม่ใน 1 ชั่วโมง"}\n\nรูปแบบ: ยืนยัน EN670001 1234\nถ้าข้อมูลถูกแต่ยังไม่ผ่าน ติดต่อผู้ดูแลได้ในแชทนี้`)]);
  }
  const { data: taken } = await sb.from("line_links").select("line_user_id").eq("emp_id", emp).eq("status", "active").neq("line_user_id", uid).limit(1).maybeSingle();
  const s = await staffInfo(emp);
  const who = `${s?.full_name_th ?? ""} (${nickSite(s?.nick_name, s?.sites)}) ${emp}`;
  const now = new Date().toISOString();

  if (!r.is_hod && !taken) {
    await sb.from("line_links").upsert({ line_user_id: uid, emp_id: emp, status: "active", match_result: "match", requested_at: now, decided_at: now, decided_by: "auto" });
    await audit(uid, emp, "auto_linked");
    await linkStaffMenu(uid);
    await sendMenu(token, emp, uid, [text(`✅ ยืนยันตัวตนสำเร็จ ยินดีต้อนรับ ${s?.nick_name || s?.full_name_th || ""}`)]);
    if (uid !== ADMIN) await push(ADMIN, [text(`✅ เชื่อม LINE อัตโนมัติ: ${who}`)]);
    return;
  }
  const reason = r.is_hod ? "HOD" : "รหัสนี้ผูกกับ LINE อื่นแล้ว";
  await audit(uid, emp, "pending", { reason });
  await sb.from("line_links").upsert({ line_user_id: uid, emp_id: emp, status: "pending", match_result: reason, requested_at: now, decided_at: null, decided_by: null });
  await reply(token, [text(r.is_hod
    ? "✅ ข้อมูลถูกต้อง\nบัญชีหัวหน้าทีมต้องให้ผู้ดูแลอนุมัติก่อน จะแจ้งกลับทางแชทนี้"
    : "⏳ ข้อมูลถูกต้อง แต่รหัสพนักงานนี้เชื่อมกับ LINE อื่นอยู่แล้ว\nส่งคำขอให้ผู้ดูแลตรวจสอบแล้ว จะแจ้งกลับทางแชทนี้")]);
  if (!(existing?.status === "pending" && existing.emp_id === emp)) {
    await push(ADMIN, [text(`⏳ คำขอเชื่อม LINE: ${who}\nเหตุผล: ${reason}\nตอบ "อนุมัติ ${emp}" หรือ "ปฏิเสธ ${emp}"`)]);
  }
}

async function onAdminDecide(token: string, uid: string, approve: boolean, empRaw: string) {
  const emp = empRaw.toUpperCase();
  const { data: link } = await sb.from("line_links").select("line_user_id").eq("emp_id", emp).eq("status", "pending").order("requested_at", { ascending: false }).limit(1).maybeSingle();
  if (!link) return reply(token, [text(`ไม่พบคำขอที่รออยู่ของ ${emp}`)]);
  const now = new Date().toISOString();
  if (approve) await sb.from("line_links").update({ status: "revoked", decided_at: now, decided_by: uid, note: "replaced" }).eq("emp_id", emp).eq("status", "active");
  await sb.from("line_links").update({ status: approve ? "active" : "rejected", decided_at: now, decided_by: uid }).eq("line_user_id", link.line_user_id);
  await audit(link.line_user_id, emp, approve ? "admin_approved" : "admin_rejected", { by: uid });
  if (approve) await linkStaffMenu(link.line_user_id);
  await reply(token, [text(`${approve ? "อนุมัติ" : "ปฏิเสธ"} ${emp} แล้ว`)]);
  if (link.line_user_id !== uid) await push(link.line_user_id, [text(approve ? "คำขอของคุณได้รับการอนุมัติแล้ว กด \"ทีมงาน\" เพื่อเปิดเมนู" : "คำขอยืนยันตัวตนไม่ได้รับการอนุมัติ กรุณาติดต่อผู้ดูแล")]);
}

// ---------- executive (read-only reports) ----------
// Roles: admin = ADMIN (everything); exec = emp ids in app_config exec_emp_ids (reports only, no actions).
// Accounts that never check in (e.g. the director). app_config checkin_exempt_emp_ids, comma-separated.
async function isCheckinExempt(emp: string | null) {
  if (!emp) return false;
  const list = String((await cfg("checkin_exempt_emp_ids")) ?? "").split(/[,\s]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
  return list.includes(emp.toUpperCase());
}
async function isExecEmp(emp: string | null) {
  if (!emp) return false;
  const list = String((await cfg("exec_emp_ids")) ?? "").split(/[,\s]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
  return list.includes(emp.toUpperCase());
}
async function roleOf(uid: string): Promise<"admin" | "exec" | "staff" | null> {
  if (uid === ADMIN) return "admin";
  const emp = await ownLink(uid);
  if (!emp) return null;
  return (await isExecEmp(emp)) ? "exec" : "staff";
}
const monthStart = () => `${ymd(bkkNow()).slice(0, 7)}-01`;
const monthStartUtc = () => new Date(`${monthStart()}T00:00:00+07:00`).toISOString();
const hrs = (h: number) => `${Math.round(h * 10) / 10} ชม.`;
const nameOf = (s: any, emp: string) => nickSite(s?.nick_name, s?.sites, emp);

async function teamBase() {
  const [{ data: st }, { data: links }, ws] = await Promise.all([
    sb.from("staff").select("emp_id, nick_name, dept, sites, staff_type").eq("active", true),
    sb.from("line_links").select("emp_id").eq("status", "active"),
    cfg("work_start"),
  ]);
  const info: Record<string, any> = Object.fromEntries((st ?? []).map((s: any) => [s.emp_id, s]));
  const exempt = new Set(String((await cfg("checkin_exempt_emp_ids")) ?? "").split(/[,\s]+/).map((x) => x.trim().toUpperCase()).filter(Boolean));
  const linked = new Set((links ?? []).map((l: any) => l.emp_id).filter((e: string) => info[e] && !exempt.has(e)));
  return { info, linked, exempt, workStart: ws ?? "09:30" };
}

async function onExecToday(token: string, role: string) {
  const d = ymd(bkkNow());
  const [{ info, linked, exempt, workStart }, { data: ck }, { data: lv }] = await Promise.all([
    teamBase(),
    sb.from("checkins").select("emp_id, kind, at, mode").gte("at", bkkDayStartUtc()).order("at"),
    sb.from("leave_records").select("emp_id, nick_name, leave_type, status").neq("status", "Declined").lte("st_date", d).gte("ed_date", d),
  ]);
  const first: Record<string, any> = {}, out: Record<string, any> = {};
  for (const c of ck ?? []) { if (c.kind === "in" && !first[c.emp_id]) first[c.emp_id] = c; if (c.kind === "out") out[c.emp_id] = c; }
  const ins = Object.keys(first);
  const late = ins.filter((e) => hhmm(first[e].at) > workStart);
  const wfh = ins.filter((e) => first[e].mode === "wfh");
  const leaveRows = (lv ?? []).filter((l: any) => !/work from home/i.test(l.leave_type ?? ""));
  const onLeave = new Set(leaveRows.map((l: any) => l.emp_id));
  const missing = [...linked].filter((e) => !first[e] && !onLeave.has(e));
  const names = (ids: string[]) => ids.map((e) => nameOf(info[e], e)).join(", ") || "-";
  const rows: Row[] = [
    { left: "เช็คอินแล้ว", right: `${ins.length} / ${linked.size} คน`, bold: true, color: "#2E7D32" },
    { left: "🏢 เข้าที่ทำงาน", right: `${ins.length - wfh.length}` },
    { left: "🏠 WFH", right: `${wfh.length}` },
    { left: `⏰ มาสาย (หลัง ${workStart})`, right: `${late.length}`, color: late.length ? "#B7791F" : undefined },
    { left: "🏁 เช็คเอาท์แล้ว", right: `${Object.keys(out).length}` },
    { left: "🌴 ลาวันนี้", right: `${onLeave.size}` },
  ];
  if (late.length) rows.push({ left: `มาสาย: ${late.map((e) => `${nameOf(info[e], e)} ${hhmm(first[e].at)}`).join(", ")}`, color: "#B7791F" });
  if (leaveRows.length) rows.push({ left: `ลา: ${leaveRows.map((l: any) => `${info[l.emp_id] ? nameOf(info[l.emp_id], l.emp_id) : (l.nick_name ?? l.emp_id)} (${String(l.leave_type ?? "").replace(/\s*\(.*\)/, "")}${l.status !== "Approved" ? " · รออนุมัติ" : ""})`).join(", ")}`, color: "#555555" });
  rows.push({ left: `ยังไม่เช็คอิน (${missing.length}): ${names(missing)}`, color: missing.length ? "#C0392B" : "#888888" });
  const unl = Object.keys(info).filter((e) => !linked.has(e) && !exempt.has(e)).length;
  return reply(token, [flex("ภาพรวมวันนี้", card("📊 ภาพรวมวันนี้", `${thDate(d)} · ${role === "admin" ? "ผู้บริหาร (แอดมิน)" : "ผู้บริหาร"}`, rows,
    `นับเฉพาะพนักงานที่เชื่อม LINE แล้ว ${linked.size} คน${unl > 0 ? ` (ยังไม่เชื่อม ${unl} คน)` : ""}`,
    [pair(btnMsg("🌴 ลาวันนี้", "ลาวันนี้", true), btnMsg("⏰ ยังไม่เช็คอิน", "ยังไม่เช็คอิน", true)), pair(btnMsg("📍 รายชื่อเช็คอิน", "เช็คอินวันนี้"), btnMsg("รายงานอื่นๆ", "รายงาน"))]))]);
}

async function onExecMonth(token: string) {
  const ms = monthStart(), d = ymd(bkkNow());
  const [{ info, workStart }, { data: ot }, { data: lv }, { data: ck }] = await Promise.all([
    teamBase(),
    sb.from("ot_records").select("emp_id, hours, status").gte("ot_date", ms).lte("ot_date", d),
    sb.from("leave_records").select("emp_id, nick_name, leave_type, days, status").gte("st_date", ms).lte("st_date", d),
    sb.from("checkins").select("emp_id, at").eq("kind", "in").gte("at", monthStartUtc()).order("at"),
  ]);
  const otA: Record<string, number> = {}, otP: Record<string, number> = {};
  for (const o of ot ?? []) {
    if (o.status === "Approved") otA[o.emp_id] = (otA[o.emp_id] ?? 0) + Number(o.hours ?? 0);
    else if (o.status !== "Declined") otP[o.emp_id] = (otP[o.emp_id] ?? 0) + Number(o.hours ?? 0);
  }
  const lvD: Record<string, number> = {};
  let lvPending = 0;
  for (const l of lv ?? []) {
    if (l.status === "Declined" || /work from home/i.test(l.leave_type ?? "")) continue;
    lvD[l.emp_id] = (lvD[l.emp_id] ?? 0) + Number(l.days ?? 0);
    if (l.status !== "Approved") lvPending++;
  }
  const firstDay: Record<string, string> = {};
  for (const c of ck ?? []) { const k = `${c.emp_id}|${ymd(bkk(new Date(c.at)))}`; if (!firstDay[k]) firstDay[k] = c.at; }
  const lateN: Record<string, number> = {};
  for (const [k, at] of Object.entries(firstDay)) if (hhmm(at) > workStart) { const e = k.split("|")[0]; lateN[e] = (lateN[e] ?? 0) + 1; }
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  const top = (o: Record<string, number>, fmt: (v: number) => string, n = 8) =>
    Object.entries(o).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, n).map(([e, v]) => ({ left: `  ${nameOf(info[e], e)}`, right: fmt(v), color: "#555555" } as Row));
  const rows: Row[] = [
    { left: "⏱ OT อนุมัติแล้ว", right: hrs(sum(otA)), bold: true },
    ...top(otA, hrs),
    { left: "⏳ OT รออนุมัติ", right: hrs(sum(otP)), bold: true, color: sum(otP) ? "#B7791F" : undefined },
    ...top(otP, hrs, 5),
    { left: "🌴 วันลา (ไม่รวม WFH)", right: `${sum(lvD)} วัน${lvPending ? ` · รอ ${lvPending} รายการ` : ""}`, bold: true },
    ...top(lvD, (v) => `${v} วัน`),
    { left: `⏰ มาสาย (หลัง ${workStart})`, right: `${sum(lateN)} ครั้ง`, bold: true, color: sum(lateN) ? "#B7791F" : undefined },
    ...top(lateN, (v) => `${v} ครั้ง`, 5),
  ];
  return reply(token, [flex("สรุปลา/OT เดือนนี้", card("📈 สรุปลา / OT / มาสาย", `${thDate(ms)} – ${thDate(d)}`, rows,
    "OT และวันลาจาก Smartsheet (sync รายชั่วโมง) · มาสายจากการเช็คอินใน LINE",
    [pair(btnMsg("สรุปการลา", "สรุปการลา", true), btnMsg("OT รายคน", "OT รายคน", true)), pair(btnMsg("รายงานรายคน", "รายงานรายคน"), btnMsg("รออนุมัติ", "รออนุมัติ"))]))]);
}

async function onExecPending(token: string, role: string, prefix: unknown[] = []) {
  const isAdmin = role === "admin";
  const [{ info }, { data: lv }, { data: ot }, { data: links }, { data: q }] = await Promise.all([
    teamBase(),
    sb.from("leave_records").select("row_id, emp_id, nick_name, leave_type, st_date, ed_date, days").eq("status", "Submitted").order("st_date"),
    sb.from("ot_records").select("row_id, emp_id, ot_date, hours, status").in("status", ["Submitted", "Review"]).order("ot_date"),
    isAdmin ? sb.from("line_links").select("emp_id, match_result, requested_at").eq("status", "pending") : Promise.resolve({ data: [] as any[] }),
    sb.from("approval_queue").select("kind, row_id, decision").eq("status", "pending"),
  ]);
  const queued: Record<string, string> = Object.fromEntries((q ?? []).map((x: any) => [`${x.kind}:${x.row_id}`, x.decision]));
  const sm = (t: string, cmd: string, primary: boolean) => ({ ...btnMsg(t, cmd, primary), height: "sm", flex: 1 });
  // One block per request: who / when, then either the queued decision or approve/reject buttons (admin only).
  const item = (kind: "leave" | "ot", rowId: number, title: string, when: string) => {
    const qd = queued[`${kind}:${rowId}`];
    const tag = kind === "leave" ? "ลา" : "OT";
    return { type: "box", layout: "vertical", spacing: "xs", paddingBottom: "8px", contents: [
      { type: "box", layout: "horizontal", contents: [
        { type: "text", text: title, size: "sm", weight: "bold", flex: 3, wrap: true },
        { type: "text", text: when, size: "xs", color: "#666666", flex: 2, align: "end", wrap: true },
      ] },
      ...(qd
        ? [{ type: "text", text: `${qd === "Approved" ? "✓ อนุมัติแล้ว" : "✕ ปฏิเสธแล้ว"} · รอส่งเข้า Smartsheet`, size: "xs", color: qd === "Approved" ? "#2E7D32" : "#C0392B" }]
        : isAdmin ? [pair(sm("อนุมัติ", `อนุมัติ${tag} ${rowId}`, true), sm("ปฏิเสธ", `ปฏิเสธ${tag} ${rowId}`, false))] : []),
    ] };
  };
  const listBubble = (title: string, count: number, items: unknown[], foot: string) => ({
    type: "bubble",
    header: { type: "box", layout: "vertical", backgroundColor: PURPLE, paddingAll: "16px", contents: [
      { type: "text", text: title, color: "#FFFFFF", weight: "bold", size: "lg" },
      { type: "text", text: `${count} รายการ${count > items.length ? ` · แสดง ${items.length} รายการแรก` : ""}`, color: GOLD, size: "xs" },
    ] },
    body: { type: "box", layout: "vertical", spacing: "sm", contents: items.length ? items : [{ type: "text", text: "ไม่มีรายการค้าง", size: "sm", color: "#888888" }] },
    footer: { type: "box", layout: "vertical", contents: [{ type: "text", text: foot, size: "xxs", color: "#999999", wrap: true, align: "center" }] },
  });
  const foot = isAdmin ? "กดแล้วจะอัปเดตใน Smartsheet รอบ sync ถัดไป (ภายใน ~1 ชม. ช่วง 07–21 น.)" : "ดูได้อย่างเดียว · ผู้อนุมัติจัดการในระบบ";
  const N = 8;
  const bubbles: unknown[] = [
    listBubble("🌴 ลารออนุมัติ", (lv ?? []).length, (lv ?? []).slice(0, N).map((l: any) => item("leave", l.row_id,
      `${info[l.emp_id] ? nameOf(info[l.emp_id], l.emp_id) : (l.nick_name ?? l.emp_id)} · ${String(l.leave_type ?? "").replace(/\s*\(.*\)/, "")}`,
      `${thDate(l.st_date)}${l.ed_date && l.ed_date !== l.st_date ? `–${thDate(l.ed_date)}` : ""} (${l.days} วัน)`)), foot),
    listBubble("⏱ OT รออนุมัติ", (ot ?? []).length, (ot ?? []).slice(0, N).map((o: any) => item("ot", o.row_id,
      `${nameOf(info[o.emp_id], o.emp_id)}${o.status === "Review" ? " · รอตรวจ" : ""}`, `${thDate(o.ot_date)} · ${hrs(Number(o.hours ?? 0))}`)), foot),
  ];
  if ((ot ?? []).length > N) {
    const more = (ot ?? []).slice(N, N * 2);
    bubbles.push(listBubble("⏱ OT รออนุมัติ (ต่อ)", (ot ?? []).length - N, more.map((o: any) => item("ot", o.row_id,
      `${nameOf(info[o.emp_id], o.emp_id)}${o.status === "Review" ? " · รอตรวจ" : ""}`, `${thDate(o.ot_date)} · ${hrs(Number(o.hours ?? 0))}`)), foot));
  }
  if (isAdmin) {
    const lk = links ?? [];
    bubbles.push(card("🔗 คำขอเชื่อม LINE", `${lk.length} รายการ`, lk.length ? lk.map((l: any) => ({ left: `${nameOf(info[l.emp_id], l.emp_id)} (${l.emp_id})`, right: l.match_result ?? "" })) : [{ left: "ไม่มีคำขอค้าง", color: "#888888" }],
      undefined, lk.slice(0, 4).map((l: any) => pair(btnMsg(`อนุมัติ ${nameOf(info[l.emp_id], l.emp_id)}`.slice(0, 40), `อนุมัติ ${l.emp_id}`, true), btnMsg("ปฏิเสธ", `ปฏิเสธ ${l.emp_id}`)))));
  }
  return reply(token, [...prefix, flex("รายการรออนุมัติ", carousel(bubbles))]);
}

// Admin decision on a leave/OT request: queued, then written to Smartsheet by the hourly sync task.
async function onQueueDecision(token: string, uid: string, approve: boolean, kind: "leave" | "ot", rowId: number) {
  const tbl = kind === "leave" ? "leave_records" : "ot_records";
  const { data: r } = await sb.from(tbl).select("row_id, emp_id, status").eq("row_id", rowId).maybeSingle();
  if (!r) return reply(token, [text("ไม่พบรายการนี้ อาจถูกลบหรือ sync ใหม่แล้ว")]);
  if (r.status === "Approved" || r.status === "Declined") return reply(token, [text(`รายการนี้ถูก${r.status === "Approved" ? "อนุมัติ" : "ปฏิเสธ"}ใน Smartsheet ไปแล้ว`)]);
  const decision = approve ? "Approved" : "Declined";
  await sb.from("approval_queue").delete().eq("kind", kind).eq("row_id", rowId).eq("status", "pending");
  const { error } = await sb.from("approval_queue").insert({ kind, row_id: rowId, emp_id: r.emp_id, decision, decided_by: uid });
  if (error) return reply(token, [text(`บันทึกไม่สำเร็จ: ${error.message}`)]);
  return onExecPending(token, "admin", [text(`${approve ? "✓ อนุมัติ" : "✕ ปฏิเสธ"}${kind === "leave" ? "ลา" : " OT"} แล้ว · จะอัปเดตใน Smartsheet รอบ sync ถัดไป`)]);
}

async function onExecPeoplePick(token: string) {
  const { info, linked } = await teamBase();
  const list = Object.values(info).sort((a: any, b: any) => String(a.nick_name).localeCompare(String(b.nick_name), "th"));
  const btns: unknown[] = [];
  for (let i = 0; i < list.length; i += 3) btns.push(pair(...list.slice(i, i + 3).map((s: any) => btnMsg(`${linked.has(s.emp_id) ? "" : "· "}${nickSite(s.nick_name, s.sites, s.emp_id)}`.slice(0, 40), `รายงาน ${s.emp_id}`))));
  return reply(token, [flex("รายงานรายคน", card("👤 รายงานรายคน", "เลือกพนักงาน", [{ left: "แตะชื่อเพื่อดูเข้า–ออกงาน 30 วัน, มาสาย, ลา และ OT เดือนนี้", color: "#555555" }], "· = ยังไม่เชื่อม LINE (ไม่มีข้อมูลเช็คอิน)", btns.slice(0, 12)))]);
}

async function onExecPerson(token: string, empRaw: string) {
  const emp = empRaw.toUpperCase();
  const s = await staffInfo(emp);
  if (!s) return reply(token, [text(`ไม่พบรหัส ${emp}`)]);
  const ms = monthStart(), d = ymd(bkkNow());
  const since = new Date(Date.now() - 30 * 86400_000).toISOString();
  const [{ data: ck }, { data: ot }, { data: lv }, ws] = await Promise.all([
    sb.from("checkins").select("kind, at, mode").eq("emp_id", emp).gte("at", since).order("at"),
    sb.from("ot_records").select("ot_date, hours, status").eq("emp_id", emp).gte("ot_date", ms).lte("ot_date", d).order("ot_date"),
    sb.from("leave_records").select("leave_type, st_date, ed_date, days, status").eq("emp_id", emp).gte("ed_date", ms).order("st_date"),
    cfg("work_start"),
  ]);
  const workStart = ws ?? "09:30";
  const days: Record<string, { in?: any; out?: any }> = {};
  for (const c of ck ?? []) { const k = ymd(bkk(new Date(c.at))); const p = (days[k] ??= {}); if (c.kind === "in" && !p.in) p.in = c; if (c.kind === "out") p.out = c; }
  const keys = Object.keys(days).sort().reverse();
  let lateN = 0, totMin = 0, nOut = 0;
  const ckRows: Row[] = [];
  for (const k of keys) {
    const p = days[k];
    const late = p.in && hhmm(p.in.at) > workStart; if (late) lateN++;
    let dur = "";
    if (p.in && p.out) { const m = Math.round((Date.parse(p.out.at) - Date.parse(p.in.at)) / 60000); totMin += m; nOut++; dur = ` · ${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`; }
    if (ckRows.length < 12) ckRows.push({ left: `${thDate(k)}${p.in?.mode === "wfh" ? " 🏠" : ""}`, right: `${p.in ? hhmm(p.in.at) : "–"} → ${p.out ? hhmm(p.out.at) : "–"}${dur}`, color: late ? "#B7791F" : "#333333" });
  }
  const otA = (ot ?? []).filter((o: any) => o.status === "Approved").reduce((a: number, o: any) => a + Number(o.hours ?? 0), 0);
  const otP = (ot ?? []).filter((o: any) => o.status !== "Approved" && o.status !== "Declined").reduce((a: number, o: any) => a + Number(o.hours ?? 0), 0);
  const lvRows: Row[] = (lv ?? []).filter((l: any) => l.status !== "Declined").map((l: any) => ({ left: `${String(l.leave_type ?? "").replace(/\s*\(.*\)/, "")}${l.status !== "Approved" ? " · รอ" : ""}`, right: `${thDate(l.st_date)}${l.ed_date !== l.st_date ? `–${thDate(l.ed_date)}` : ""} (${l.days})`, color: "#555555" }));
  const sumRows: Row[] = [
    { left: "เช็คอิน 30 วันล่าสุด", right: `${keys.length} วัน`, bold: true },
    { left: `มาสาย (หลัง ${workStart})`, right: `${lateN} ครั้ง`, color: lateN ? "#B7791F" : undefined },
    { left: "เฉลี่ยต่อวัน", right: nOut ? `${Math.floor(totMin / nOut / 60)} ชม. ${Math.round(totMin / nOut) % 60} นาที` : "-" },
    { left: "OT เดือนนี้ (อนุมัติ)", right: hrs(otA), bold: true },
    ...(otP ? [{ left: "OT รออนุมัติ", right: hrs(otP), color: "#B7791F" } as Row] : []),
    { left: "ลาเดือนนี้", right: lvRows.length ? "" : "ไม่มี", bold: true },
    ...lvRows,
  ];
  const sub = `${nickSite(s.nick_name, s.sites, "")} · ${s.position ?? s.dept ?? ""}`.trim();
  return reply(token, [flex(`รายงาน ${nickSite(s.nick_name, s.sites, emp)}`, carousel([
    card(`👤 ${s.full_name_th ?? s.nick_name ?? emp}`, sub, sumRows, emp),
    card("📍 เข้า–ออกงาน", "30 วันล่าสุด · สีส้ม = สาย", ckRows.length ? ckRows : [{ left: "ไม่มีข้อมูลเช็คอิน", color: "#888888" }]),
  ]))]);
}

// ---------- executive: leave / no-check-in / OT detail reports ----------
const LEAVE_CATS: { key: string; label: string; re: RegExp; counts: boolean }[] = [
  { key: "annual", label: "พักร้อน", re: /annual|พักร้อน/i, counts: true },
  { key: "personal", label: "ลากิจ", re: /personal|กิจ/i, counts: true },
  { key: "sick", label: "ลาป่วย", re: /sick|ป่วย/i, counts: true },
  { key: "unpaid", label: "ไม่รับค่าจ้าง", re: /without pay|ไม่รับค่าจ้าง/i, counts: true },
  { key: "switch", label: "สลับวันหยุด", re: /switch|สลับ/i, counts: false },
  { key: "wfh", label: "WFH", re: /work from home|ทำงานที่บ้าน/i, counts: false },
];
const leaveCat = (t: string) => LEAVE_CATS.find((c) => c.re.test(t ?? "")) ?? { key: "other", label: "อื่นๆ", re: /./, counts: true };
const shortLeave = (t: string) => String(t ?? "").replace(/\s*\(.*\)/, "");
const TH_MONTH_FULL = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const ymLabel = (ym: string) => `${TH_MONTH_FULL[Number(ym.slice(5, 7)) - 1]} ${Number(ym.slice(0, 4)) + 543}`;
const prevYm = (ym: string) => { const [y, m] = ym.split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };
const ymEnd = (ym: string) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

async function onExecLeaveToday(token: string) {
  const d = ymd(bkkNow());
  const [{ info }, { data: lv }] = await Promise.all([
    teamBase(),
    sb.from("leave_records").select("emp_id, nick_name, dept, leave_type, st_date, ed_date, days, status").neq("status", "Declined").lte("st_date", d).gte("ed_date", d).order("leave_type"),
  ]);
  const rows: Row[] = [];
  const groups: Record<string, any[]> = {};
  for (const l of lv ?? []) (groups[leaveCat(l.leave_type).label] ??= []).push(l);
  for (const [cat, list] of Object.entries(groups)) {
    rows.push({ left: cat, right: `${list.length} คน`, bold: true });
    for (const l of list) rows.push({
      left: `  ${info[l.emp_id] ? nameOf(info[l.emp_id], l.emp_id) : (l.nick_name ?? l.emp_id)}${info[l.emp_id]?.dept ? ` · ${info[l.emp_id].dept}` : ""}`,
      right: `${l.st_date === l.ed_date ? "วันนี้" : `${thDate(l.st_date)}–${thDate(l.ed_date)}`}${l.status !== "Approved" ? " · รอ" : ""}`, color: l.status !== "Approved" ? "#B7791F" : "#555555",
    });
  }
  const n = new Set((lv ?? []).filter((l: any) => leaveCat(l.leave_type).key !== "wfh").map((l: any) => l.emp_id)).size;
  return reply(token, [flex("ลาวันนี้", card("🌴 ลาวันนี้", `${thDate(d)} · ${n} คน (ไม่รวม WFH)`, rows.length ? rows : [{ left: "วันนี้ไม่มีใครลา", color: "#888888" }],
    "รวมใบลาที่รออนุมัติ (สีส้ม) · ไม่รวมที่ถูกปฏิเสธ", [pair(btnMsg("ยังไม่เช็คอิน", "ยังไม่เช็คอิน", true), btnMsg("สรุปการลาเดือนนี้", "สรุปการลา"))]))]);
}

async function onExecNoCheckin(token: string) {
  const d = ymd(bkkNow());
  const [{ info, linked, exempt }, { data: ck }, { data: lv }] = await Promise.all([
    teamBase(),
    sb.from("checkins").select("emp_id").eq("kind", "in").gte("at", bkkDayStartUtc()),
    sb.from("leave_records").select("emp_id, leave_type").neq("status", "Declined").lte("st_date", d).gte("ed_date", d),
  ]);
  const inSet = new Set((ck ?? []).map((c: any) => c.emp_id));
  const offSet = new Set((lv ?? []).filter((l: any) => leaveCat(l.leave_type).key !== "wfh").map((l: any) => l.emp_id));
  const missing = [...linked].filter((e) => !inSet.has(e) && !offSet.has(e));
  const notLinked = Object.keys(info).filter((e) => !linked.has(e) && !exempt.has(e));
  const byDept = (ids: string[]) => {
    const g: Record<string, string[]> = {};
    for (const e of ids) (g[info[e]?.dept || "อื่นๆ"] ??= []).push(nameOf(info[e], e));
    return Object.entries(g).map(([dept, ns]) => ({ left: `  ${dept}`, right: ns.join(", "), color: "#555555" } as Row));
  };
  const rows: Row[] = [
    { left: "ยังไม่เช็คอิน", right: `${missing.length} คน`, bold: true, color: missing.length ? "#C0392B" : "#2E7D32" },
    ...byDept(missing),
    { left: "ไม่นับ (ลาวันนี้)", right: `${[...linked].filter((e) => offSet.has(e) && !inSet.has(e)).length} คน`, color: "#888888" },
    { left: "ยังไม่เชื่อม LINE (เช็คอินไม่ได้)", right: `${notLinked.length} คน`, bold: true, color: "#888888" },
    ...byDept(notLinked),
  ];
  return reply(token, [flex("ยังไม่เช็คอิน", card("⏰ ยังไม่เช็คอินวันนี้", `${thDate(d)} · ณ ${hhmm(new Date().toISOString())} น.`, rows,
    "ไม่รวมคนที่ลาวันนี้ และบัญชีที่ไม่ต้องเช็คอิน", [pair(btnMsg("📍 รายชื่อเช็คอิน", "เช็คอินวันนี้", true), btnMsg("ลาวันนี้", "ลาวันนี้"))]))]);
}

async function onExecLeaveSummary(token: string, period: "month" | "year") {
  const today = ymd(bkkNow());
  const from = period === "month" ? monthStart() : `${today.slice(0, 4)}-01-01`;
  const [{ info }, { data: lv }] = await Promise.all([
    teamBase(),
    sb.from("leave_records").select("emp_id, nick_name, leave_type, days, status").neq("status", "Declined").gte("st_date", from).lte("st_date", `${today.slice(0, 4)}-12-31`),
  ]);
  const tot: Record<string, number> = {}, people: Record<string, Set<string>> = {};
  const per: Record<string, Record<string, number>> = {};
  let pending = 0;
  for (const l of lv ?? []) {
    const c = leaveCat(l.leave_type);
    if (c.key === "wfh") continue;
    const dys = Number(l.days ?? 0);
    tot[c.key] = (tot[c.key] ?? 0) + dys;
    (people[c.key] ??= new Set()).add(l.emp_id);
    const p = (per[l.emp_id] ??= {});
    p[c.key] = (p[c.key] ?? 0) + dys;
    if (l.status !== "Approved") pending++;
  }
  const allLeavers = new Set(Object.entries(per).filter(([, p]) => LEAVE_CATS.some((c) => c.counts && p[c.key])).map(([e]) => e));
  const sumCounted = (p: Record<string, number>) => LEAVE_CATS.filter((c) => c.counts).reduce((a, c) => a + (p[c.key] ?? 0), 0) + (p.other ?? 0);
  const summary: Row[] = [
    { left: "คนที่ลา", right: `${allLeavers.size} คน`, bold: true },
    { left: "ลาทั้งหมด", right: `${num(sumCounted(tot))} วัน`, bold: true },
    ...LEAVE_CATS.filter((c) => c.key !== "wfh").map((c) => ({ left: `  ${c.label}${c.counts ? "" : " (ไม่นับเป็นวันลา)"}`, right: `${num(tot[c.key] ?? 0)} วัน · ${people[c.key]?.size ?? 0} คน`, color: "#555555" } as Row)),
    ...(pending ? [{ left: `รวมรายการรออนุมัติ ${pending} รายการ`, color: "#B7791F" } as Row] : []),
  ];
  const ranked = Object.entries(per).filter(([e]) => allLeavers.has(e)).sort((a, b) => sumCounted(b[1]) - sumCounted(a[1]));
  const personRows: Row[] = ranked.slice(0, 20).map(([e, p]) => ({
    left: `${nameOf(info[e], e)}  ${[["annual", "พร"], ["personal", "กิจ"], ["sick", "ป่วย"], ["unpaid", "ไม่รับ"]].filter(([k]) => p[k]).map(([k, s]) => `${s} ${num(p[k])}`).join(" · ")}`,
    right: `${num(sumCounted(p))} วัน`,
  }));
  const label = period === "month" ? ymLabel(today.slice(0, 7)) : `ปี ${Number(today.slice(0, 4)) + 543}`;
  return reply(token, [flex(`สรุปการลา ${label}`, carousel([
    card(`🌴 สรุปการลา · ${label}`, `${thDate(from)} – ${thDate(today)}`, summary, "นับจากวันเริ่มลา · ไม่รวมใบที่ถูกปฏิเสธ",
      [pair(btnMsg(period === "month" ? "ดูทั้งปี" : "ดูเดือนนี้", period === "month" ? "สรุปการลา ปี" : "สรุปการลา", true), btnMsg("OT รายคน", "OT รายคน"))]),
    card("👤 รายคน (มากไปน้อย)", label, personRows.length ? personRows : [{ left: "ไม่มีการลา", color: "#888888" }], "พร = พักร้อน · กิจ = ลากิจ · ป่วย = ลาป่วย · ไม่รับ = ไม่รับค่าจ้าง"),
  ]))]);
}

async function onExecOTByPerson(token: string, ymArg?: string) {
  const cur = ymd(bkkNow()).slice(0, 7);
  const ym = ymArg && /^\d{4}-\d{2}$/.test(ymArg) ? ymArg : cur;
  const [{ info }, { data: ot }] = await Promise.all([
    teamBase(),
    sb.from("ot_records").select("emp_id, hours, status").gte("ot_date", `${ym}-01`).lte("ot_date", ymEnd(ym)),
  ]);
  const a: Record<string, number> = {}, p: Record<string, number> = {}, n: Record<string, number> = {};
  for (const o of ot ?? []) {
    if (o.status === "Declined") continue;
    const h = Number(o.hours ?? 0);
    if (o.status === "Approved") a[o.emp_id] = (a[o.emp_id] ?? 0) + h; else p[o.emp_id] = (p[o.emp_id] ?? 0) + h;
    n[o.emp_id] = (n[o.emp_id] ?? 0) + 1;
  }
  const ids = [...new Set([...Object.keys(a), ...Object.keys(p)])].sort((x, y) => ((a[y] ?? 0) + (p[y] ?? 0)) - ((a[x] ?? 0) + (p[x] ?? 0)));
  const sum = (o: Record<string, number>) => Object.values(o).reduce((s, v) => s + v, 0);
  const rows: Row[] = [
    { left: "รวมทั้งทีม (อนุมัติแล้ว)", right: hrs(sum(a)), bold: true },
    ...(sum(p) ? [{ left: "รออนุมัติ", right: hrs(sum(p)), color: "#B7791F" } as Row] : []),
    { left: `${ids.length} คนที่มี OT`, bold: true },
    ...ids.slice(0, 25).map((e) => ({ left: `${nameOf(info[e], e)} · ${n[e]} ครั้ง`, right: `${hrs(a[e] ?? 0)}${p[e] ? ` (+รอ ${hrs(p[e])})` : ""}`, color: p[e] && !a[e] ? "#B7791F" : "#111111" } as Row)),
  ];
  const prev = prevYm(ym);
  const btns = [pair(btnMsg(`◀ ${ymLabel(prev)}`, `OT รายคน ${prev}`), ...(ym < cur ? [btnMsg("เดือนนี้", "OT รายคน")] : []))];
  return reply(token, [flex(`OT รายคน ${ymLabel(ym)}`, card(`⏱ OT รายคน · ${ymLabel(ym)}`, "เรียงจากมากไปน้อย", rows, "นับตามวันที่ทำ OT · ไม่รวมที่ถูกปฏิเสธ", btns))]);
}

function onExecReportsHub(token: string) {
  return reply(token, [flex("รายงานผู้บริหาร", card("📈 รายงาน", "เลือกรายงาน", [{ left: "วันนี้", bold: true }], undefined, [
    pair(btnMsg("🌴 ลาวันนี้", "ลาวันนี้", true), btnMsg("⏰ ยังไม่เช็คอิน", "ยังไม่เช็คอิน", true)),
    { type: "text", text: "การลา", size: "xs", color: "#888888", weight: "bold", margin: "md" },
    pair(btnMsg("สรุปการลาเดือนนี้", "สรุปการลา"), btnMsg("สรุปการลาทั้งปี", "สรุปการลา ปี")),
    { type: "text", text: "OT", size: "xs", color: "#888888", weight: "bold", margin: "md" },
    pair(btnMsg("OT รายคนเดือนนี้", "OT รายคน"), btnMsg("OT เดือนก่อน", `OT รายคน ${prevYm(ymd(bkkNow()).slice(0, 7))}`)),
    { type: "text", text: "อื่นๆ", size: "xs", color: "#888888", weight: "bold", margin: "md" },
    pair(btnMsg("ภาพรวมลา/OT/สาย", "ภาพรวมเดือนนี้"), btnMsg("รายงานรายคน", "รายงานรายคน")),
  ]))]);
}

async function linkMenuFor(uid: string, emp?: string | null) {
  const key = uid === ADMIN ? "richmenu_admin" : (await isExecEmp(emp ?? (await ownLink(uid)))) ? "richmenu_exec" : "richmenu_staff";
  const id = (await cfg(key)) ?? (await cfg("richmenu_staff"));
  if (!id) return;
  try { await lineApi(`/v2/bot/user/${uid}/richmenu/${id}`, { method: "POST" }); } catch (e) { console.error("link menu", e); }
}

// ---------- router ----------
const STAFF_CMDS: Record<string, (token: string, emp: string) => Promise<unknown>> = {
  "ยอดลา": onMyLeave,
  "วันลาคงเหลือ": onMyLeave,
  "ot ของฉัน": onMyOT,
  "คำขอของฉัน": onMyRequests,
  "วันนี้ใครลา": (t) => onWhoIsOff(t),
  "ใครลา": (t) => onWhoIsOff(t),
  "ตารางลาทีม": (t) => onWhoIsOff(t),
  "ปฏิทินทีม": (t, e) => onCalendar(t, e),
  "ปฏิทินทั้งหมด": (t, e) => onCalendar(t, e),
  "ปฏิทิน": (t, e) => onCalendar(t, e),
  "ฟอร์ม & เครื่องมือ": (t) => onToolsMenu(t),
  "ทำเนียบทีม": (t) => onDirectoryPick(t),
  "ทะเบียนทีม": (t) => onDirectoryPick(t),
  "ทะเบียนทีม แผนก": (t) => onDirectory(t, "dept"),
  "ทะเบียนทีม สาขา": (t) => onDirectory(t, "site"),
};

async function handle(ev: any) {
  if (ev.type !== "message") return;
  const uid: string = ev.source?.userId;
  const token: string = ev.replyToken;
  if (!uid || !token) return;
  if (ev.message?.type === "location") return onLocation(token, uid, ev);
  if (ev.message?.type !== "text") return;
  const rawText = String(ev.message.text);
  const t = rawText.trim().replace(/\s+/g, " ");
  const tl = t.toLowerCase();

  if (t === "ทีมงาน") return onTeam(token, uid);
  if (tl === "myid") return reply(token, [text(uid)]);
  if (SOON[t]) return onSoon(token, t);
  if (t === CHECK_DONE_TEXT.in || t === CHECK_DONE_TEXT.out) return onCheckDoneText(token, uid);
  if (t === "เช็คอิน" || t === "เช็คเอาท์") return onCheckStart(token, uid, t === "เช็คอิน" ? "in" : "out");
  if (t === CONSENT_TEXT) return onConsent(token, uid);
  const EXEC_CMDS = ["ภาพรวมวันนี้", "สรุปลา/OT", "ภาพรวมเดือนนี้", "รออนุมัติ", "รายงานรายคน", "เช็คอินวันนี้", "เมนูของฉัน", "ลาวันนี้", "ยังไม่เช็คอิน", "สรุปการลา", "สรุปการลา ปี", "OT รายคน", "รายงาน"];
  const rp = t.match(/^รายงาน\s+([A-Za-z]{2,3}\d{4,6})$/);
  const otm = t.match(/^OT รายคน\s+(\d{4}-\d{2})$/i);
  if (EXEC_CMDS.includes(t) || rp || otm) {
    const role = await roleOf(uid);
    if (role !== "admin" && role !== "exec") return onUnknown(token, uid);
    if (rp) return onExecPerson(token, rp[1]);
    if (otm) return onExecOTByPerson(token, otm[1]);
    if (t === "ภาพรวมวันนี้") return onExecToday(token, role);
    if (t === "สรุปลา/OT" || t === "รายงาน") return onExecReportsHub(token);
    if (t === "ภาพรวมเดือนนี้") return onExecMonth(token);
    if (t === "ลาวันนี้") return onExecLeaveToday(token);
    if (t === "ยังไม่เช็คอิน") return onExecNoCheckin(token);
    if (t === "สรุปการลา") return onExecLeaveSummary(token, "month");
    if (t === "สรุปการลา ปี") return onExecLeaveSummary(token, "year");
    if (t === "OT รายคน") return onExecOTByPerson(token);
    if (t === "รออนุมัติ") return onExecPending(token, role);
    if (t === "รายงานรายคน") return onExecPeoplePick(token);
    if (t === "เช็คอินวันนี้") return onCheckinsToday(token);
    if (t === "เมนูของฉัน") { await linkMenuFor(uid); return reply(token, [text("กลับเป็นเมนูของคุณแล้ว ปิดแล้วเปิดแชทใหม่ถ้าเมนูยังไม่เปลี่ยน")]); }
  }
  if (uid === ADMIN) {
    const v = t.match(/^ดูแทน\s+([A-Za-z0-9]+)$/);
    if (v) return onViewAs(token, uid, v[1]);
    if (t === "เลิกดูแทน") return onViewAs(token, uid, null);
    if (t === "แอดมิน") return onAdminMenu(token);
    if (rawText.trim().startsWith("โพสต์ประกาศ")) return onPostAnnouncement(token, rawText.trim().slice("โพสต์ประกาศ".length));
    const del = t.match(/^ลบประกาศ\s*#?(\d+)$/);
    if (del) { await sb.from("announcements").update({ active: false }).eq("id", Number(del[1])); return reply(token, [text(`ลบประกาศ #${del[1]} แล้ว`)]); }
    if (t === "ติดตั้งเมนู") return onInstallMenus(token);
    if (t === "ดูเมนูคนทั่วไป") return onPreviewMenu(token, uid, "guest");
    if (t === "ดูเมนูพนักงาน") return onPreviewMenu(token, uid, "staff");
  }

  if (t === "ประกาศ") {
    if (!(await activeLink(uid))) return reply(token, [text("เมนูนี้สำหรับทีมงานที่ยืนยันตัวตนแล้ว กด \"ทีมงาน\" เพื่อเริ่มยืนยันตัวตน")]);
    return onAnnouncements(token, uid);
  }
  if (t === "บัญชีของฉัน") {
    const emp = await activeLink(uid);
    if (!emp) return reply(token, [text("เมนูนี้สำหรับทีมงานที่ยืนยันตัวตนแล้ว กด \"ทีมงาน\" เพื่อเริ่มยืนยันตัวตน")]);
    return onMyAccount(token, emp, uid);
  }
  if (t === "ทะเบียนโปรเจ็ค" || t === "ทะเบียนโปรเจค" || /^โปรเจ็?ค (.+)$/.test(t)) {
    const emp = await activeLink(uid);
    if (!emp) return reply(token, [text("เมนูนี้สำหรับทีมงานที่ยืนยันตัวตนแล้ว กด \"ทีมงาน\" เพื่อเริ่มยืนยันตัวตน")]);
    const pm = t.match(/^โปรเจ็?ค (.+)$/);
    return pm ? onProjectCat(token, uid, pm[1]) : onProjects(token, emp, uid);
  }
  const toolM = t.match(/^เครื่องมือ (.+)$/);
  const cmd = STAFF_CMDS[tl];
  if (cmd || toolM) {
    const emp = await activeLink(uid);
    if (!emp) return reply(token, [text("เมนูนี้สำหรับทีมงานที่ยืนยันตัวตนแล้ว กด \"ทีมงาน\" เพื่อเริ่มยืนยันตัวตน")]);
    return toolM ? onToolCat(token, emp, toolM[1]) : cmd(token, emp);
  }

  let m = t.match(/^(?:ยืนยัน\s*)?([A-Za-z]{2,3}\d{4,6})\s*[,/\-]?\s*(\d{4})$/);
  if (m) return onVerify(token, uid, m[1], m[2]);
  if (t.startsWith("ยืนยัน")) return reply(token, [text("❌ ยืนยันตัวตนไม่สำเร็จ\nรูปแบบไม่ถูกต้อง\n\nพิมพ์: ยืนยัน <รหัสพนักงาน> <เบอร์ 4 ตัวท้าย>\nตัวอย่าง: ยืนยัน EN670001 1234")]);
  const qd = t.match(/^(อนุมัติ|ปฏิเสธ)(ลา|OT)\s*(\d+)$/i);
  if (qd && uid === ADMIN) return onQueueDecision(token, uid, qd[1] === "อนุมัติ", qd[2] === "ลา" ? "leave" : "ot", Number(qd[3]));
  m = t.match(/^(อนุมัติ|ปฏิเสธ)\s+([A-Za-z0-9]+)$/);
  if (m && uid === ADMIN) return onAdminDecide(token, uid, m[1] === "อนุมัติ", m[2]);
  return onUnknown(token, uid);
}

async function onUnknown(token: string, uid: string) {
  const staff = !!(await activeLink(uid));
  const role = staff ? await roleOf(uid) : null;
  const opts = staff ? [...(role === "admin" || role === "exec" ? ["ภาพรวมวันนี้", "สรุปลา/OT", "รออนุมัติ"] : []), "บัญชีของฉัน", "ปฏิทิน", "ประกาศ", "ทะเบียนทีม", "ทะเบียนโปรเจ็ค", ...(role === "admin" ? ["แอดมิน"] : [])] : ["ผู้สมัครงาน", "ทีมงาน", "คู่ค้า", "ติดต่อเรา"];
  return reply(token, [{
    type: "text",
    text: "🤔 ระบบไม่เข้าใจข้อความนี้\nกรุณาพิมพ์ใหม่ หรือเลือกจากเมนูด้านล่าง",
    quickReply: { items: opts.map((o) => ({ type: "action", action: { type: "message", label: o, text: o } })) },
  }]);
}

// ---------- LIFF API ----------
function checkBlock(kind: "in" | "out", inAt: string | null, outAt: string | null) {
  if (kind === "in" && inAt) return `วันนี้เช็คอินไปแล้วเมื่อ ${inAt} · เช็คอินได้วันละ 1 ครั้ง${outAt ? "" : "\nถ้าเลิกงานให้กดเช็คเอาท์"}`;
  if (kind === "out" && !inAt) return "ยังไม่ได้เช็คอินวันนี้ กรุณาเช็คอินก่อน";
  if (kind === "out" && outAt) return `วันนี้เช็คเอาท์ไปแล้วเมื่อ ${outAt} · เช็คเอาท์ได้วันละ 1 ครั้ง`;
  return null;
}
const LIFF_ORIGIN = "https://pawiti-dektep.github.io";
const CORS = { "Access-Control-Allow-Origin": LIFF_ORIGIN, "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Vary": "Origin" };
const jres = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });
async function liffUser(idToken: string) {
  const client = await cfg("line_login_channel_id");
  if (!idToken || !client) return null;
  const r = await fetch("https://api.line.me/oauth2/v2.1/verify", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ id_token: idToken, client_id: client }) });
  if (!r.ok) return null;
  const j = await r.json();
  return (j.sub as string) || null;
}
async function liffStatus(uid: string, emp: string) {
  const s = await staffInfo(emp);
  const d = ymd(bkkNow());
  const [{ data: today }, { data: c }, { data: wq }] = await Promise.all([
    sb.from("checkins").select("kind, at, mode").eq("emp_id", emp).gte("at", bkkDayStartUtc()).order("at"),
    sb.from("checkin_consent").select("at").eq("line_user_id", uid).maybeSingle(),
    sb.from("leave_records").select("status").eq("emp_id", emp).like("leave_type", "Work from Home%").neq("status", "Declined").lte("st_date", d).gte("ed_date", d).limit(1),
  ]);
  const tin = (today ?? []).find((c: any) => c.kind === "in"), tout = [...(today ?? [])].reverse().find((c: any) => c.kind === "out");
  const lastRec = (today ?? []).at(-1);
  return { ok: true, emp, nick: s?.nick_name, name: s?.full_name_th, dept: s?.dept, sites: s?.sites, consent: !!c, in: tin ? hhmm(tin.at) : null, out: tout ? hhmm(tout.at) : null, inAt: tin?.at ?? null, mode: tin?.mode ?? null, wfhReq: (wq ?? []).length > 0, last: lastRec?.kind ?? null, lastAt: lastRec ? hhmm(lastRec.at) : null };
}
async function liffApi(req: Request, action: string) {
  if (action === "config") return jres({ liffId: await cfg("liff_checkin_id") });
  if (req.method !== "POST") return jres({ ok: false, error: "method" }, 405);
  let b: any = {};
  try { b = await req.json(); } catch { return jres({ ok: false, error: "bad json" }, 400); }
  const uid = await liffUser(b.idToken);
  if (!uid) return jres({ ok: false, error: "ยืนยันตัวตนกับ LINE ไม่สำเร็จ กรุณาปิดแล้วเปิดใหม่" }, 401);
  const emp = await ownLink(uid);
  if (!emp) return jres({ ok: false, reason: "not_linked" });
  if (action === "me") {
    if (await isCheckinExempt(emp)) return jres({ ok: false, error: "บัญชีนี้ไม่ต้องเช็คอิน–เช็คเอาท์" });
    return jres(await liffStatus(uid, emp));
  }
  if (action === "summary") {
    // Fallback only: used when the LIFF page could not post into the chat itself (push uses message quota).
    const m = await checkSummary(emp);
    if (m) await lineApi("/v2/bot/message/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: uid, messages: [m] }) });
    return jres({ ok: true });
  }
  if (action === "team") {
    const { data } = await sb.from("staff").select("nick_name, full_name_th, dept, position, sites").eq("active", true).order("nick_name");
    return jres({ ok: true, items: data ?? [] });
  }
  if (action === "proj") {
    const { list, all } = await loadProjects(uid);
    const ids = [...new Set(list.flatMap((p) => [p.owner, ...String(p.members ?? "").split(",")]).map((x) => String(x ?? "").trim()).filter(Boolean))];
    const { data: st } = ids.length ? await sb.from("staff").select("emp_id, nick_name, sites").in("emp_id", ids) : { data: [] as any[] };
    const nick: Record<string, string> = Object.fromEntries((st ?? []).map((x: any) => [x.emp_id, nickSite(x.nick_name, x.sites, x.emp_id)]));
    const items = list.sort(projSort).map((p) => {
      const mem = String(p.members ?? "").split(",").map((x) => x.trim()).filter(Boolean);
      return { name: p.name, category: p.category, status: p.status, due: p.due_date, sites: p.sites, descr: p.descr, hidden: !p.visible,
        owner: p.owner ? (nick[p.owner] ?? "") : "", members: mem.map((m) => nick[m] ?? "").filter(Boolean),
        mine: p.owner === emp || mem.includes(emp) };
    });
    return jres({ ok: true, all, items });
  }
  if (action === "ann") {
    const { data } = await sb.from("announcements").select("id, title, body, posted_at").eq("active", true).order("posted_at", { ascending: false }).limit(30);
    return jres({ ok: true, admin: uid === ADMIN, items: data ?? [] });
  }
  if (action === "consent") {
    await sb.from("checkin_consent").upsert({ line_user_id: uid, emp_id: emp, at: new Date().toISOString(), notice_version: "v1" });
    await audit(uid, emp, "checkin_consent", { version: "v1", via: "liff" });
    return jres({ ok: true });
  }
  if (action === "check") {
    if (await isCheckinExempt(emp)) return jres({ ok: false, error: "บัญชีนี้ไม่ต้องเช็คอิน–เช็คเอาท์" });
    const { data: c } = await sb.from("checkin_consent").select("at").eq("line_user_id", uid).maybeSingle();
    if (!c) return jres({ ok: false, error: "กรุณากดรับทราบการเก็บตำแหน่งก่อน" });
    const kind = b.kind === "out" ? "out" : "in";
    const lat = Number(b.lat), lng = Number(b.lng), acc = Math.round(Number(b.acc) || 0);
    if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return jres({ ok: false, error: "ตำแหน่งไม่ถูกต้อง" });
    const before = await liffStatus(uid, emp);
    const block = checkBlock(kind, before.in, before.out);
    if (block) return jres({ ...before, ok: false, error: block });
    const at = new Date().toISOString();
    const mode = kind === "out" ? (before.mode ?? "site") : (b.mode === "wfh" ? "wfh" : "site");
    await sb.from("checkins").insert({ emp_id: emp, line_user_id: uid, kind, at, lat, lng, title: `${mode === "wfh" ? "WFH · " : ""}GPS ±${acc} ม.`, accuracy_m: acc, source: "liff", mode });
    const st = await liffStatus(uid, emp);
    let hours = "";
    if (kind === "out" && st.inAt) { const m = Math.round((Date.parse(at) - Date.parse(st.inAt)) / 60000); hours = `${Math.floor(m / 60)} ชม. ${m % 60} นาที`; }
    return jres({ ...st, time: hhmm(at), acc, hours });
  }
  return jres({ ok: false, error: "unknown" }, 404);
}

Deno.serve(async (req) => {
  await loadPrivateCfg();
  const liffAction = new URL(req.url).searchParams.get("liff");
  if (liffAction !== null) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    try { return await liffApi(req, liffAction); } catch (e) { console.error("liff", e); return jres({ ok: false, error: "ระบบขัดข้อง" }, 500); }
  }
  if (req.method !== "POST") return new Response("ok");
  const task = req.headers.get("x-admin-task");
  if (task) {
    const want = await cfg("admin_task_token");
    if (!want || want.length < 32 || !safeEq(want, task)) return new Response("forbidden", { status: 403 });
    await sb.from("app_config").delete().eq("key", "admin_task_token");
    return new Response(await onInstallMenus(null));
  }
  const body = await req.text();
  if (!(await verify(body, req.headers.get("x-line-signature")))) return new Response("bad signature", { status: 401 });
  let payload: any = {};
  try { payload = JSON.parse(body); } catch { return new Response("bad json", { status: 400 }); }
  for (const ev of payload.events ?? []) {
    try { await handle(ev); } catch (e) { console.error("event error", e); }
  }
  return new Response("ok");
});
