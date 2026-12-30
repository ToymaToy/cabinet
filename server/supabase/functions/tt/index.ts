// ToymaToy: Telegram bot + API for the Mini App cabinet.
// Routes: POST /tt/tg (Telegram webhook), POST /tt/api (Mini App), POST /tt/cron (daily 08:00), POST /tt/setup (one-time).
import { createClient } from "npm:@supabase/supabase-js@2";

const TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const APP_URL = Deno.env.get("APP_URL") ?? "https://toymatoy.github.io/cabinet/";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function hmac(key: ArrayBuffer | Uint8Array, msg: string) {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(msg));
}
const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const hookSecret = async () => (await sha("tt-hook:" + TOKEN)).slice(0, 48);

export const normPhone = (p: string) => {
  let d = String(p || "").replace(/\D/g, "");
  if (d.length === 9) d = "998" + d;
  return d;
};

// ---------- Telegram ----------
async function tg(method: string, body: Record<string, unknown>) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}
const openBtn = (text = "Открыть кабинет") => ({ inline_keyboard: [[{ text, web_app: { url: APP_URL } }]] });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
const firstName = (n: string) => String(n || "").trim().split(/\s+/)[0] || "";
const dstr = (d: string | null) => {
  if (!d) return "";
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
};
const todayTashkent = () => new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);

async function tgIdsForPhones(phones: string[]) {
  const ph = [...new Set(phones.map(normPhone).filter(Boolean))];
  if (!ph.length) return [] as { tg_id: number; phone: string }[];
  const { data } = await db.from("tg_users").select("tg_id,phone").in("phone", ph);
  return data ?? [];
}

// who is this phone?
async function rolesFor(phone: string) {
  const p = normPhone(phone);
  const [{ data: team }, { data: vendors }, { data: weddings }] = await Promise.all([
    db.from("team").select("id,data").eq("phone", p),
    db.from("vendors").select("id,data").eq("phone", p),
    db.from("weddings").select("id,data,date").or(`phone_groom.eq.${p},phone_bride.eq.${p}`),
  ]);
  return { phone: p, team: team?.[0] ?? null, vendor: vendors?.[0] ?? null, couple: (weddings ?? []).filter((w) => !w.data?.cancelled && !w.data?.deleted) };
}

async function handleUpdate(u: any) {
  const m = u.message;
  if (!m) return;
  const chat = m.chat.id;
  if (m.contact) {
    if (m.contact.user_id !== m.from.id) {
      await tg("sendMessage", { chat_id: chat, text: "Поделитесь, пожалуйста, своим номером, кнопкой ниже." });
      return;
    }
    const phone = normPhone(m.contact.phone_number);
    await db.from("tg_users").upsert({ tg_id: m.from.id, phone, first_name: m.from.first_name ?? "" });
    const r = await rolesFor(phone);
    const rm = { remove_keyboard: true };
    if (r.team) {
      await tg("sendMessage", { chat_id: chat, text: `${esc(firstName(r.team.data.name))}, вы в команде ToymaToy. Кабинет готов.`, reply_markup: rm });
      await tg("sendMessage", { chat_id: chat, text: "Свадьбы, задачи и база подрядчиков:", reply_markup: openBtn() });
    } else if (r.couple.length) {
      const w = r.couple[0];
      await tg("sendMessage", { chat_id: chat, text: "Спасибо!", reply_markup: rm });
      await tg("sendMessage", {
        chat_id: chat, parse_mode: "HTML",
        text: `${esc(w.data.names)}, здравствуйте! Это ToymaToy ☺️\n\nЗдесь собрано всё по вашей свадьбе: подрядчики и суммы, тайминг дня, ваши задачи со сроками и контакты команды.\n\nМы обновляем всё сами, так что здесь всегда актуальная информация.\n\nНажмите «Открыть кабинет», чтобы посмотреть.`,
        reply_markup: openBtn(),
      });
    } else if (r.vendor) {
      await tg("sendMessage", { chat_id: chat, text: "Спасибо!", reply_markup: rm });
      await tg("sendMessage", { chat_id: chat, text: `${esc(firstName(r.vendor.data.name))}, здравствуйте! Это ToymaToy ☺️\n\nЗдесь ваши свадьбы с нами: дата, площадка, тайминг и файл с деталями.`, reply_markup: openBtn() });
    } else {
      const owner = await ownerContact();
      await tg("sendMessage", { chat_id: chat, text: `Вас пока нет в базе. Напишите нам${owner ? ": " + owner : ""}`, reply_markup: rm });
    }
    await tg("setChatMenuButton", { chat_id: chat, menu_button: { type: "web_app", text: "Кабинет", web_app: { url: APP_URL } } });
    return;
  }
  // any other message, including /start
  const { data: known } = await db.from("tg_users").select("phone").eq("tg_id", m.from.id).maybeSingle();
  if (known) {
    await tg("sendMessage", { chat_id: chat, text: "Ваш кабинет ToymaToy:", reply_markup: openBtn() });
  } else {
    await tg("sendMessage", {
      chat_id: chat,
      text: "Здравствуйте! Это ToymaToy ☺️\n\nЧтобы открыть ваш кабинет, поделитесь номером телефона кнопкой ниже.",
      reply_markup: { keyboard: [[{ text: "Поделиться номером", request_contact: true }]], resize_keyboard: true, one_time_keyboard: true },
    });
  }
}

async function ownerContact() {
  const { data } = await db.from("team").select("phone,data");
  const o = (data ?? []).find((t) => t.data?.role === "owner") ?? data?.[0];
  return o ? "+" + o.phone : "";
}

// ---------- Mini App auth ----------
async function verifyInit(initData: string) {
  if (!initData || !TOKEN) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get("hash");
  if (!hash) return null;
  p.delete("hash");
  const dcs = [...p.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = await hmac(enc.encode("WebAppData"), TOKEN);
  const calc = hex(await hmac(new Uint8Array(secret), dcs));
  if (calc !== hash) return null;
  const authDate = Number(p.get("auth_date") || 0);
  if (Date.now() / 1000 - authDate > 7 * 86400) return null;
  try { return JSON.parse(p.get("user") || "null"); } catch { return null; }
}

const PUBLIC_V = (v: any) => ({ id: v.id, cat: v.cat, name: v.name, photo: v.photo || "", ig: v.ig || "", about: v.about || "" });
const teamPublic = (t: any) => ({ name: t.name, last: t.last || "", phone: t.phone || "", photo: t.photo || "", role: t.role, tg: t.tg || "" });

async function stateFor(r: Awaited<ReturnType<typeof rolesFor>>, as = "") {
  if (r.team && !(as === "couple" && r.couple.length) && !(as === "vendor" && r.vendor)) {
    const [{ data: team }, { data: vendors }, { data: weddings }, { data: tgu }] = await Promise.all([
      db.from("team").select("data"), db.from("vendors").select("data,phone"), db.from("weddings").select("data"), db.from("tg_users").select("phone"),
    ]);
    const joined = new Set((tgu ?? []).map((x) => x.phone));
    return {
      role: "team", me: r.team.data,
      team: (team ?? []).map((x) => x.data),
      items: (vendors ?? []).map((x) => ({ ...x.data, joined: !!x.phone && joined.has(x.phone) })),
      weddings: (weddings ?? []).map((x) => x.data),
    };
  }
  const { data: team } = await db.from("team").select("data");
  const teamAll = (team ?? []).map((x) => x.data);
  if (r.couple.length && as !== "vendor") {
    const w = r.couple[0].data;
    const vids = [...new Set((w.lines || []).map((l: any) => l.vid).filter(Boolean))];
    const { data: vs } = vids.length ? await db.from("vendors").select("data").in("id", vids) : { data: [] as any[] };
    const side = normPhone(w.phoneB || "") === r.phone ? "b" : "g";
    const { data: allV } = await db.from("vendors").select("data");
    const base = (allV ?? []).map((x: any) => x.data).filter((v: any) => v && v.name && !v.deleted && !String(v.name).includes("(тест)")).map((v: any) => ({ id: v.id, cat: v.cat, name: v.name, photo: v.photo || "", ig: v.ig || "", about: v.about || "", price: v.price || 0, unit: v.unit || "", gallery: v.gallery || [], halls: (v.halls || []).map((h: any) => ({ name: h.name, price: h.price || 0, cap: h.cap || 0 })) }));
    return { role: "couple", side, base, wedding: w, items: (vs ?? []).map((x: any) => PUBLIC_V(x.data)), team: teamAll.filter((t) => (w.managers || []).includes(t.name)).map(teamPublic) };
  }
  if (r.vendor) {
    const vid = r.vendor.id;
    const { data: ws } = await db.from("weddings").select("data");
    const mine = (ws ?? []).map((x) => x.data).filter((w) => !w.cancelled && !w.deleted && (w.lines || []).some((l: any) => l.vid === vid && l.status === "ok"));
    const weddings = mine.map((w) => {
      const venue = (w.lines || []).find((l: any) => l.cat === "Площадки" && l.status === "ok");
      const own = (w.lines || []).find((l: any) => l.vid === vid && l.status === "ok") || {};
      const vl = (w.lines || []).find((l: any) => l.cat === "Площадки" && l.mode === "person" && !l.extraOf);
      return {
        arrive: own.arrive || "", arriveNote: own.arriveNote || "", guests: vl?.qty || 0,
        vtasks: (w.tasks || []).filter((t: any) => t.who === "v:" + vid).map((t: any) => ({ id: t.id, title: t.title, due: t.due || "", done: !!t.done })),
        vmeet: (w.meetings || []).filter((m: any) => m.with === vid).map((m: any) => ({ id: m.id, title: m.title, date: m.date, time: m.time || "", place: m.place || "" })),
        id: w.id, names: w.names, date: w.date, timing: w.timing || [], vfile: w.vfile || "", vfileUrl: w.vfileUrl || "", managers: w.managers || [],
        lines: venue ? [{ cat: "Площадки", status: "ok", name: venue.name, vid: venue.vid }] .concat([{ vid, status: "ok", cat: r.vendor!.data.cat, name: r.vendor!.data.name }]) : [{ vid, status: "ok", cat: r.vendor!.data.cat, name: r.vendor!.data.name }],
        arr: w.arr && w.arr[vid] ? { [vid]: w.arr[vid] } : {},
      };
    });
    const pre = (ws ?? []).map((x) => x.data).filter((w) => !w.cancelled && !w.deleted && !(w.lines || []).some((l: any) => l.vid === vid && l.status === "ok") && (w.lines || []).some((l: any) => l.vid === vid) && (!w.date || w.date >= todayTashkent())).map((w) => {
      const v = (w.lines || []).find((l: any) => l.cat === "Площадки" && !l.extraOf);
      return { id: w.id, names: w.names, date: w.date || "", venue: v?.name || "", vmeet: (w.meetings || []).filter((m: any) => m.with === vid).map((m: any) => ({ id: m.id, title: m.title, date: m.date, time: m.time || "", place: m.place || "" })) };
    });
    return { role: "vendor", pre, me: { ...PUBLIC_V(r.vendor.data), phone: r.vendor.data.phone || "", sex: r.vendor.data.sex || "m", joined: true }, weddings, team: teamAll.map(teamPublic) };
  }
  return { role: "none", owner: await ownerContact() };
}

// ---------- writes (team) ----------
async function notifyConfirmed(prev: any, next: any) {
  const was = new Set((prev?.lines || []).filter((l: any) => l.status === "ok").map((l: any) => l.vid));
  const fresh = (next.lines || []).filter((l: any) => l.status === "ok" && l.vid && l.cat !== "Площадки" && !was.has(l.vid));
  if (!fresh.length || next.cancelled || next.deleted) return;
  const { data: vs } = await db.from("vendors").select("id,phone").in("id", fresh.map((l: any) => l.vid));
  const ids = await tgIdsForPhones((vs ?? []).map((v) => v.phone));
  for (const u of ids) {
    await tg("sendMessage", { chat_id: u.tg_id, text: `Дата подтверждена: ${next.names}, ${dstr(next.date)}. Детали в кабинете.`, reply_markup: openBtn() });
  }
}


const plural = (n: number, a: string, b: string, c: string) => { const x = n % 10, y = n % 100; return x === 1 && y !== 11 ? a : x >= 2 && x <= 4 && (y < 10 || y >= 20) ? b : c; };
async function sendTo(phones: string[], text: string) {
  for (const u of await tgIdsForPhones(phones)) await tg("sendMessage", { chat_id: u.tg_id, text, reply_markup: openBtn() });
}
// новые встречи, утверждённые подрядчики, файл для подрядчиков
async function notifyChanges(prev: any, next: any) {
  if (next.cancelled || next.deleted) return;
  const couple = [next.phoneG, next.phoneB].filter(Boolean);
  const lines = next.lines || [];
  const vName = (vid: string) => (lines.find((l: any) => l.vid === vid) || {}).name || "подрядчиком";
  const today = todayTashkent();
  // встречи
  const oldM = new Set((prev?.meetings || []).map((m: any) => m.id));
  const newM = (next.meetings || []).filter((m: any) => !oldM.has(m.id) && m.date && m.date >= today);
  if (newM.length) {
    const vids = [...new Set(newM.map((m: any) => m.with).filter((x: any) => x && x !== "pair"))] as string[];
    const { data: vs } = vids.length ? await db.from("vendors").select("id,phone").in("id", vids) : { data: [] as any[] };
    for (const m of newM) {
      const when = [dstr(m.date), m.time].filter(Boolean).join(", ");
      const where = m.place ? `\nГде: ${m.place}` : "";
      const withV = m.with && m.with !== "pair";
      await sendTo(couple, `Новая встреча: ${m.title}\n${when}${where}${withV ? `\nВместе с: ${vName(m.with)}` : ""}`);
      if (withV) {
        const v = (vs ?? []).find((x: any) => x.id === m.with);
        if (v?.phone) await sendTo([v.phone], `Новая встреча по свадьбе ${next.names}: ${m.title}\n${when}${where}`);
      }
    }
  }
  // утверждённые подрядчики для пары
  const was = new Set((prev?.lines || []).filter((l: any) => l.status === "ok").map((l: any) => l.vid || l.id));
  const fresh = lines.filter((l: any) => l.status === "ok" && !l.extraOf && !was.has(l.vid || l.id));
  if (fresh.length) {
    const list = fresh.map((l: any) => `${l.name}${l.cat ? " (" + l.cat + ")" : ""}`).join("\n");
    await sendTo(couple, fresh.length > 1 ? `Подтвердили подрядчиков:\n${list}` : `Подтвердили подрядчика: ${list}`);
  }
  // файл для подрядчиков
  if (next.vfileUrl && next.vfileUrl !== prev?.vfileUrl) {
    const vids = lines.filter((l: any) => l.status === "ok" && l.vid && l.cat !== "Площадки").map((l: any) => l.vid);
    if (vids.length) {
      const { data: vs } = await db.from("vendors").select("phone").in("id", vids);
      await sendTo((vs ?? []).map((v: any) => v.phone), `Файл с деталями свадьбы ${next.names} уже в кабинете.`);
    }
  }
}

async function put(kind: string, item: any) {
  if (!item?.id) throw new Error("no id");
  if (kind === "team") {
    const phone = normPhone(item.phone);
    if (!phone) throw new Error("Укажите телефон");
    const { error } = await db.from("team").upsert({ id: item.id, phone, data: item, updated_at: new Date().toISOString() });
    if (error) throw error;
  } else if (kind === "vendor") {
    const { joined: _j, ...data } = item;
    const { error } = await db.from("vendors").upsert({ id: item.id, phone: normPhone(item.phone), data, updated_at: new Date().toISOString() });
    if (error) throw error;
  } else if (kind === "wedding") {
    const { data: prev } = await db.from("weddings").select("data").eq("id", item.id).maybeSingle();
    if (prev?.data?.seats) item.seats = prev.data.seats;
    const { error } = await db.from("weddings").upsert({
      id: item.id, date: item.date || null, phone_groom: normPhone(item.phoneG), phone_bride: normPhone(item.phoneB), data: item, updated_at: new Date().toISOString(),
    });
    if (error) throw error;
    await notifyConfirmed(prev?.data, item);
    await notifyChanges(prev?.data, item).catch(() => {});
  } else throw new Error("bad kind");
}
async function del(kind: string, id: string) {
  const t = kind === "team" ? "team" : kind === "vendor" ? "vendors" : kind === "wedding" ? "weddings" : "";
  if (!t) throw new Error("bad kind");
  const { error } = await db.from(t).delete().eq("id", id);
  if (error) throw error;
}

async function upload(name: string, b64: string, type: string) {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  if (bytes.length > 15 * 1024 * 1024) throw new Error("Файл больше 15 МБ");
  const ext = (name.match(/\.[a-z0-9]{1,6}$/i)?.[0] || "").toLowerCase();
  const path = `${crypto.randomUUID()}${ext}`;
  const { error } = await db.storage.from("media").upload(path, bytes, { contentType: type || "application/octet-stream" });
  if (error) throw error;
  return db.storage.from("media").getPublicUrl(path).data.publicUrl;
}

// ---------- API ----------
async function api(body: any) {
  const user = await verifyInit(body.initData);
  if (!user) return json({ error: "auth" }, 401);
  const { data: tu } = await db.from("tg_users").select("phone").eq("tg_id", user.id).maybeSingle();
  if (!tu) return json({ role: "nophone" });
  const r = await rolesFor(tu.phone);
  const op = body.op;
  if (op === "state") return json(await stateFor(r, r.team ? String(body.as || "") : ""));
  if (op === "upload") {
    if (!r.team && !r.couple.length && !r.vendor) return json({ error: "forbidden" }, 403);
    return json({ url: await upload(body.name, body.b64, body.type) });
  }
  if (r.team) {
    if (op === "put") { await put(body.kind, body.item); return json({ ok: true }); }
    if (op === "del") { await del(body.kind, body.id); return json({ ok: true }); }
    if (op === "backup") {
      if (r.team.data?.role !== "owner") return json({ error: "forbidden" }, 403);
      const { data: b } = await db.from("backups").select("day,data").order("day", { ascending: false }).limit(1).maybeSingle();
      if (!b) return json({ error: "Копии пока нет" }, 404);
      const path = `backups/toymatoy-${b.day}.json`;
      const { error: ue } = await db.storage.from("files").upload(path, new Blob([JSON.stringify(b.data, null, 1)], { type: "application/json" }), { upsert: true, contentType: "application/json" });
      if (ue) throw ue;
      const { data: su, error: se } = await db.storage.from("files").createSignedUrl(path, 600, { download: true });
      if (se) throw se;
      return json({ url: su.signedUrl, day: b.day });
    }
  }
  if (r.couple.length && op === "task") {
    const row = r.couple.find((w) => w.id === body.wid) ?? r.couple[0];
    const w = row.data;
    const t = (w.tasks || []).find((x: any) => x.id === body.tid && x.who === "pair");
    if (!t) return json({ error: "no task" }, 404);
    t.done = body.done !== false;
    if (body.file) { t.file = body.file; t.fileUrl = body.fileUrl || ""; }
    await db.from("weddings").update({ data: w, updated_at: new Date().toISOString() }).eq("id", row.id);
    if (t.done) {
      const text = `${w.names}: ${body.file ? "загрузили файл" : "выполнили задачу"} «${t.title}»${body.file ? `\n${body.file}${t.fileUrl ? "\n" + t.fileUrl : ""}` : ""}`;
      const { data: team } = await db.from("team").select("phone,data");
      const targets = (team ?? []).filter((x) => x.data?.role === "owner" || (w.managers || []).includes(x.data?.name)).map((x) => x.phone);
      for (const u of await tgIdsForPhones(targets)) await tg("sendMessage", { chat_id: u.tg_id, text });
    }
    return json({ ok: true });
  }
  if (r.couple.length && op === "seat") {
    const row = r.couple.find((w) => w.id === body.wid) ?? r.couple[0];
    const w = row.data;
    const el = (w.plan?.els || []).find((e: any) => e.id === body.tid && (e.t === "round" || e.t === "long"));
    if (!el) return json({ error: "no table" }, 404);
    const names = (Array.isArray(body.names) ? body.names : []).slice(0, el.seats || 24).map((x: any) => String(x || "").slice(0, 60));
    w.seats = w.seats || {};
    w.seats[el.id] = names;
    await db.from("weddings").update({ data: w, updated_at: new Date().toISOString() }).eq("id", row.id);
    return json({ ok: true });
  }
  if (r.vendor && op === "vphoto") {
    const url = String(body.url || "");
    if (url && !url.startsWith(Deno.env.get("SUPABASE_URL") + "/storage/")) return json({ error: "bad url" }, 400);
    const data = { ...r.vendor.data, photo: url };
    await db.from("vendors").update({ data, updated_at: new Date().toISOString() }).eq("id", r.vendor.id);
    return json({ ok: true });
  }
  if (r.vendor && op === "vtask") {
    const { data: row } = await db.from("weddings").select("data").eq("id", body.wid).maybeSingle();
    const w = row?.data;
    const t = w && (w.tasks || []).find((x: any) => x.id === body.tid && x.who === "v:" + r.vendor!.id);
    if (!t) return json({ error: "no task" }, 404);
    t.done = true;
    await db.from("weddings").update({ data: w, updated_at: new Date().toISOString() }).eq("id", body.wid);
    const text = `${r.vendor.data.name} (${w.names}): выполнил задачу «${t.title}»`;
    const { data: team } = await db.from("team").select("phone,data");
    const targets = (team ?? []).filter((x) => x.data?.role === "owner" || (w.managers || []).includes(x.data?.name)).map((x) => x.phone);
    for (const u of await tgIdsForPhones(targets)) await tg("sendMessage", { chat_id: u.tg_id, text });
    return json({ ok: true });
  }
  if (r.vendor && op === "arrive") {
    const { data: row } = await db.from("weddings").select("data").eq("id", body.wid).maybeSingle();
    const w = row?.data;
    if (!w || !(w.lines || []).some((l: any) => l.vid === r.vendor!.id && l.status === "ok")) return json({ error: "forbidden" }, 403);
    const n = new Date(Date.now() + 5 * 3600e3);
    const t = n.toISOString().slice(11, 16);
    w.arr = w.arr || {};
    w.arr[r.vendor.id] = body.st === "here" ? { st: "here", t } : { st: "late", m: Number(body.m) || 10, t };
    await db.from("weddings").update({ data: w, updated_at: new Date().toISOString() }).eq("id", body.wid);
    const vname = r.vendor.data.name;
    const text = body.st === "here" ? `${vname} на месте (${w.names})` : `${vname} опаздывает на ${Number(body.m) || 10} мин (${w.names})`;
    const { data: team } = await db.from("team").select("phone,data");
    const targets = (team ?? []).filter((x) => x.data?.role === "owner" || (w.managers || []).includes(x.data?.name)).map((x) => x.phone);
    for (const u of await tgIdsForPhones(targets)) await tg("sendMessage", { chat_id: u.tg_id, text });
    return json({ ok: true });
  }
  return json({ error: "forbidden" }, 403);
}

// ---------- daily 08:00 ----------
async function cron() {
  const today = todayTashkent();
  const { data: ws } = await db.from("weddings").select("data").eq("date", today);
  let sent = 0;
  for (const row of ws ?? []) {
    const w = row.data;
    if (w.cancelled || w.deleted) continue;
    const venue = (w.lines || []).find((l: any) => l.cat === "Площадки" && l.status === "ok");
    const vids = (w.lines || []).filter((l: any) => l.status === "ok" && l.vid && l.cat !== "Площадки").map((l: any) => l.vid);
    if (!vids.length) continue;
    const { data: vs } = await db.from("vendors").select("id,phone,data").in("id", vids);
    for (const v of vs ?? []) {
      const key = `morning:${w.id}:${v.id}:${today}`;
      const { data: done } = await db.from("sent_log").select("key").eq("key", key).maybeSingle();
      if (done) continue;
      const ids = await tgIdsForPhones([v.phone]);
      if (!ids.length) continue;
      const text = `${v.data.sex === "f" ? "Дорогая" : "Дорогой"} ${firstName(v.data.name)}, доброе утро ☺️\n\nСегодня свадьба: ${w.names}${venue ? ", " + venue.name : ""}. Ждём вас в оговорённое время и в хорошем настроении.\n\nТайминг и файл с деталями в кабинете.\n\nС уважением, команда ToymaToy`;
      for (const u of ids) await tg("sendMessage", { chat_id: u.tg_id, text, reply_markup: openBtn() });
      await db.from("sent_log").insert({ key });
      sent++;
    }
  }
  // годовщина
  const md = today.slice(5), yr = +today.slice(0, 4);
  const { data: all } = await db.from("weddings").select("data,date");
  for (const row of (all ?? []).filter((x: any) => String(x.date || "").slice(5) === md)) {
    const w = row.data; if (!w || w.cancelled || w.deleted || !w.date) continue;
    const n = yr - +String(w.date).slice(0, 4); if (n < 1) continue;
    const key = `anniv:${w.id}:${yr}`;
    const { data: done } = await db.from("sent_log").select("key").eq("key", key).maybeSingle();
    if (done) continue;
    await sendTo([w.phoneG, w.phoneB].filter(Boolean), `${w.names}, с годовщиной свадьбы! 🤍\n\nУже ${n} ${plural(n, "год", "года", "лет")} вместе. Пусть дальше будет только теплее.\n\nКоманда ToymaToy`);
    await db.from("sent_log").insert({ key });
    sent++;
  }
  return { today, sent };
}

async function cronKeyOk(k: string | null) {
  if (!k) return false;
  const { data } = await db.from("sent_log").select("key").eq("key", "cronkey:" + k).maybeSingle();
  return !!data;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const path = new URL(req.url).pathname.replace(/^.*\/tt/, "");
  try {
    if (path === "/tg") {
      if (req.headers.get("x-telegram-bot-api-secret-token") !== (await hookSecret())) return new Response("no", { status: 403 });
      await handleUpdate(await req.json());
      return new Response("ok");
    }
    if (path === "/api") return await api(await req.json());
    if (path === "/cron" || path === "/setup") {
      if (!(await cronKeyOk(req.headers.get("x-cron-key")))) return new Response("no", { status: 403 });
      if (!TOKEN) return json({ error: "TELEGRAM_BOT_TOKEN is not set" }, 500);
      if (path === "/cron") return json(await cron());
      const base = new URL(req.url);
      const hookUrl = `https://${base.host}/functions/v1/tt/tg`;
      const a = await tg("setWebhook", { url: hookUrl, secret_token: await hookSecret(), allowed_updates: ["message"], drop_pending_updates: true });
      const b = await tg("setChatMenuButton", { menu_button: { type: "web_app", text: "Кабинет", web_app: { url: APP_URL } } });
      const c = await tg("getMe", {});
      return json({ webhook: a, menu: b, bot: c?.result?.username });
    }
    return new Response("ToymaToy", { status: 200 });
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});
