const crypto = require("crypto");
const URL_ = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const sign = s => crypto.createHmac("sha256", KEY).update(s).digest("hex");
const norm = s => String(s || "").trim().replace(/\s+/g, " ");

async function sb(path, opt = {}) {
  const r = await fetch(URL_ + "/rest/v1/app_state" + path, { ...opt, headers: {
    apikey: KEY, ...(KEY.startsWith("eyJ") ? { Authorization: "Bearer " + KEY } : {}),
    "Content-Type": "application/json", Prefer: "return=representation" } });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}
const load = async () => (await sb("?id=eq.1"))[0];
const write = async (row, data, version) => (await sb(`?id=eq.1&rev=eq.${row.rev}`, {
  method: "PATCH", body: JSON.stringify({ data, version, rev: row.rev + 1 }) })).length;

// إرسال الباسورد المؤقت على الواتساب (Meta WhatsApp Cloud API)
const WA_TOKEN = process.env.WHATSAPP_TOKEN, WA_PHONE = process.env.WHATSAPP_PHONE_ID;
const WA_TEMPLATE = process.env.WHATSAPP_TEMPLATE, WA_LANG = process.env.WHATSAPP_LANG || "ar";
async function sendWA(to, code) {
  const text = [{ type: "text", text: code }];
  try {
    const r = await fetch(`https://graph.facebook.com/v26.0/${WA_PHONE}/messages`, {
      method: "POST", headers: { Authorization: "Bearer " + WA_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to, type: "template", template: {
        name: WA_TEMPLATE, language: { code: WA_LANG }, components: [
          { type: "body", parameters: text },
          { type: "button", sub_type: "url", index: "0", parameters: text }] } }) });
    if (!r.ok) console.error(await r.text());
    return r.ok;
  } catch (e) { console.error(e); return false; }
}

const coachToken = d => "c." + sign("c" + d.coach);
const playerToken = p => `p.${p.id}.` + sign("p" + p.id + (p.hash || p.pass));
function who(d, token = "") {
  if (token === coachToken(d)) return "coach";
  const p = d.players.find(x => x.id === token.split(".")[1]);
  return p && !p.blocked && playerToken(p) === token ? p : null;
}
// ولي الأمر يشوف ابنه كامل، ومن الباقيين بيانات الترتيب بس
function view(d, me) {
  if (me === "coach") return d;
  return { logo: d.logo, coaches: [], requests: [], players: d.players.map(p => {
    if (p.id === me.id) { const { pri, pass, hash, ...own } = p; return { ...own, pass: "", pri: "" }; }
    const { id, name, age, dob, cat, points, att, races, recs, blocked, photo } = p;
    return { id, name, age, dob, cat, points, att, races, recs, blocked, photo, log: [], paid: {}, ratings: {}, evals: {} };
  }) };
}

module.exports = async (req, res) => {
  const send = (o, code = 200) => res.status(code).json(o);
  try {
    if (!URL_ || !KEY) return send({ error: "env" }, 500);
    const b = req.body || {};
    let waFailed = false;
    for (let i = 0; i < 4; i++) {
      const row = await load(), d = row.data, v = row.version;
      const ok = me => send({ data: view(d, me), version: v, token: me === "coach" ? coachToken(d) : playerToken(me), user: me === "coach" ? "coach" : me.id });
      if (b.a === "coach") return b.pw === d.coach ? ok("coach") : send({ msg: "bad" });
      if (b.a === "parent" || b.a === "join") {
        const name = norm(b.name).toLowerCase(), nick = norm(b.nick), pw = String(b.pw || ""), locked = "s:" + sha(pw);
        const p = d.players.find(x => x.user ? x.user.toLowerCase() === name : norm(x.name).toLowerCase() === name);
        const r = [...d.requests].reverse().find(x => x.user === name);
        if (p && p.blocked) return send({ msg: "blocked" });
        if (b.a === "parent") {
          if (p && (p.hash ? sha(p.id + pw) === p.hash : p.pass === locked)) return ok(p);
          const t = p && d.temps && d.temps[p.id];
          if (t && t.exp > Date.now()) {
            // الباسورد المؤقت صح: يبقى هو الباسورد لحد ما ولي الأمر يغيره
            if (sha(p.id + pw) === t.hash) { p.hash = t.hash; p.pass = ""; delete d.temps[p.id]; }
            else if (++t.tries >= 5) delete d.temps[p.id];
            if (!(await write(row, d, v + 1))) continue;
            if (p.hash === t.hash) return send({ data: view(d, p), version: v + 1, token: playerToken(p), user: p.id });
          }
          return send({ msg: r && r.pass === locked && r.status !== "approved" ? (r.status === "pending" ? "pend" : "rej") : "bad" });
        }
        const now = new Date().getFullYear(), born = +b.age, age = born >= now - 80 && born <= now - 2 ? now - born : 0, wa = String(b.wa || "");
        if (!/^.{3,20}$/.test(name) || !nick || nick.length > 30 || !age || !pw || !/^\d{10,15}$/.test(wa)) return send({ msg: "four" });
        if ((p && (p.pass || p.hash)) /* يوزر محجوز */ || (r && r.status === "pending") || d.requests.length > 500) return send({ msg: "dup" });
        d.requests.push({ id: Date.now() + "", user: name, name: nick, age, dob: born + "-01-01", pass: locked, wa, date: new Date().toISOString().slice(0, 10), status: "pending" });
        if (await write(row, d, v)) return send({ msg: "sent" });
        continue;
      }
      if (b.a === "forgot") {
        const name = norm(b.name).toLowerCase();
        const p = d.players.find(x => x.user ? x.user.toLowerCase() === name : norm(x.name).toLowerCase() === name);
        if (!p) return send({ msg: "nouser" });
        if (p.blocked) return send({ msg: "blocked" });
        const wa = String(b.wa || "");
        if (!/^\d{10,15}$/.test(wa)) return send({ error: "wa" }, 400);
        d.resets = d.resets || [];
        d.resets = d.resets.filter(x => x.pid !== p.id);
        // الإرسال التلقائي للرقم المتسجل بس، عشان محدش ياخد حساب غيره
        if (!waFailed && WA_TOKEN && WA_PHONE && WA_TEMPLATE && p.wa === wa) {
          d.temps = d.temps || {};
          const old = d.temps[p.id];
          if (old && Date.now() - old.at < 120000) return send({ msg: "auto" });
          const code = String(crypto.randomInt(100000, 1000000));
          d.temps[p.id] = { hash: sha(p.id + code), at: Date.now(), exp: Date.now() + 30 * 60000, tries: 0 };
          if (!(await write(row, d, v))) continue;
          if (await sendWA(wa, code)) return send({ msg: "auto" });
          waFailed = true; // الإرسال فشل: الطلب يروح للمدرب زي الأول
          continue;
        }
        if (waFailed && d.temps) delete d.temps[p.id];
        d.resets.push({ pid: p.id, wa, date: new Date().toISOString().slice(0, 10) });
        if (await write(row, d, v)) return send({ msg: "sent" });
        continue;
      }
      const me = who(d, b.token);
      if (!me) return send({ logo: d.logo, out: true });
      if (b.a === "pull") return ok(me);
      if (b.a === "photo" && me !== "coach") {
        if (!/^data:image\/jpeg;base64,/.test(b.photo) || b.photo.length > 100000) return send({ error: "photo" }, 400);
        me.photo = b.photo;
        if (await write(row, d, v + 1)) return send({ data: view(d, me), version: v + 1 });
        continue;
      }
      if (b.a === "resetpw" && me === "coach") {
        const p = d.players.find(x => x.id === b.pid);
        let temp;
        if (p && b.yes) { temp = String(crypto.randomInt(100000, 1000000)); p.hash = sha(p.id + temp); p.pass = ""; }
        d.resets = (d.resets || []).filter(x => x.pid !== b.pid);
        if (d.temps) delete d.temps[b.pid];
        if (await write(row, d, v + 1)) return send({ data: d, version: v + 1, token: coachToken(d), temp });
        continue;
      }
      if (b.a === "mypw" && me !== "coach") {
        const pw = String(b.pw || "");
        if (pw.length < 4) return send({ error: "pw" }, 400);
        me.hash = sha(me.id + pw); me.pass = "";
        if (d.temps) delete d.temps[me.id];
        if (await write(row, d, v + 1)) return send({ data: view(d, me), version: v + 1, token: playerToken(me) });
        continue;
      }
      if (b.a === "save" && me === "coach") {
        if (b.version !== v) return send({ data: d, version: v, token: coachToken(d), conflict: true });
        const next = b.data;
        if (!next || !Array.isArray(next.players) || !Array.isArray(next.requests) || !next.coach) return send({ error: "data" }, 400);
        const users = next.players.map(p => String(p.user || "").toLowerCase()).filter(Boolean);
        if (new Set(users).size !== users.length) return send({ error: "dup" }, 400);
        // طلبات وصلت بعد آخر تحديث عند المدرب ما تضيعش
        if (next.players.length || next.requests.length)
          next.requests.push(...d.requests.filter(x => x.status === "pending" && !next.requests.some(y => y.id === x.id)
            && !next.players.some(p => p.user === x.user)));
        next.resets = d.resets || [];
        next.temps = d.temps || {};
        if (await write(row, next, v + 1)) return send({ data: next, version: v + 1, token: coachToken(next) });
        continue;
      }
      return send({ error: "action" }, 400);
    }
    send({ error: "busy" }, 409);
  } catch (e) { console.error(e); send({ error: "server" }, 500); }
};
