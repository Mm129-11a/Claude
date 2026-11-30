const DEF = {
  GUILD_ID: "1559396650009628755",
  CLIENT_ID: "1576690336263053542",
  DT_ROLE_ID: "1559396650169147460",
  TEAM_ROLE_IDS: "1561560492839936050,1570925203205263381,1570935847472074762,1572276791626834053,1573124197734154341,1574618239944753163,1575661056817111100,1575667474001567799",
  START_BUDGET: "15000000",
  OWNER_ID: "1559596259377938492",
  ADMIN_ROLE_ID: "1559595903759814749",
  STAFF_ROLE_IDS: "1559596259377938492,1559598759862730844,1559595903759814749,1559396650198376509,1559596901249323028", // roles del staff (calificaciones)
  TRANSFERS_CHANNEL_ID: "1559396653755011153",
  BAJAS_CHANNEL_ID: "1559396653755011154",
  TABLE_CHANNEL_ID: "1559396653755011158",
  RESULTS_CHANNEL_ID: "1559396653755011159",
  TEAM_CATEGORY_ID: "1559396651762982944",
  FICHAR_ROLE_ID: "1559396650169147460",
  MAX_SQUAD: "16",
  PORT: "3000"
};
// El ID de la app sale del propio token del bot: si cambias de bot, no hay que tocar nada más
try {
  const id = Buffer.from(String(process.env.DISCORD_TOKEN || "").trim().replace(/^Bot\s+/i, "").split(".")[0], "base64").toString();
  if (!process.env.CLIENT_ID && /^\d{17,20}$/.test(id)) process.env.CLIENT_ID = id;
} catch {}
Object.keys(DEF).forEach(k => { if (!process.env[k]) process.env[k] = DEF[k]; });
const dom = (process.env.RAILWAY_PUBLIC_DOMAIN || process.env.REPLIT_DOMAINS || process.env.REPLIT_DEV_DOMAIN || "").split(",")[0];
if (!process.env.BASE_URL && process.env.RENDER_EXTERNAL_URL) process.env.BASE_URL = process.env.RENDER_EXTERNAL_URL;
if (!process.env.BASE_URL) process.env.BASE_URL = dom ? "https://" + dom : "http://localhost:3000";
if (!process.env.SESSION_SECRET) process.env.SESSION_SECRET = require("crypto").randomBytes(24).toString("hex");
// Solo hacen falta 2 secretos: DISCORD_TOKEN y CLIENT_SECRET

const crypto = require("crypto");
const express = require("express");
const session = require("express-session");
const Database = require("better-sqlite3");
const { Client, GatewayIntentBits, EmbedBuilder, ChannelType, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");

const E = process.env;
// Un token o secreto solo lleva letras, números, "-", "_" y "."; se quita lo demás (espacios, saltos de línea,
// comillas, "Bot " delante), que se cuela al copiarlo desde el celular
let botError = ""; // por qué no se pudo conectar el bot (para avisarlo en la web)
const limpiar = v => String(v || "").replace(/^\s*Bot\s+/i, "").replace(/[^A-Za-z0-9._-]/g, "");
if (E.DISCORD_TOKEN) E.DISCORD_TOKEN = limpiar(E.DISCORD_TOKEN);
if (E.CLIENT_SECRET) E.CLIENT_SECRET = limpiar(E.CLIENT_SECRET);
// En el editor de Replit (botón Run) el bot NO se conecta a Discord ni guarda datos: solo la web publicada atiende
// los comandos. Así nunca hay dos bots contestando con datos distintos. (Para probar en el editor: secreto BOT_EN_EDITOR=1)
const EN_EDITOR = !!(E.REPL_ID || E.REPLIT_DEV_DOMAIN) && !E.REPLIT_DEPLOYMENT && E.BOT_EN_EDITOR !== "1";
const TEAMS = (E.TEAM_ROLE_IDS || "").split(",").map(s => s.trim()).filter(Boolean);
const db = new Database("liga.db");
db.exec(`
CREATE TABLE IF NOT EXISTS teams(id TEXT PRIMARY KEY, budget INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS offers(
  id INTEGER PRIMARY KEY AUTOINCREMENT, player_id TEXT, from_team TEXT, to_team TEXT,
  amt INTEGER, ctr INTEGER, status TEXT, final INTEGER, created INTEGER DEFAULT (strftime('%s','now')));
CREATE TABLE IF NOT EXISTS notices(
  id INTEGER PRIMARY KEY AUTOINCREMENT, team_id TEXT, text TEXT, bad INTEGER DEFAULT 0, seen INTEGER DEFAULT 0);
`);

const bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });
let guild;
bot.once("ready", async () => {
  guild = await bot.guilds.fetch(E.GUILD_ID);
  await guild.roles.fetch();
  await guild.members.fetch();
  db.prepare("SELECT id FROM teams").all().forEach(r => { if (!TEAMS.includes(r.id)) TEAMS.push(r.id); }); // equipos añadidos con /agregar-equipo
  pruneTeams(); // quita equipos eliminados y los que ya no tienen rol en Discord (salían como números en la web)
  // Solo crea equipos que no existen; NUNCA toca el presupuesto de los equipos que ya están
  TEAMS.forEach(id => db.prepare("INSERT OR IGNORE INTO teams(id,budget) VALUES(?,?)").run(id, +E.START_BUDGET || 5000000));
  console.log("Bot conectado a", guild.name);
  registerCommands();
});

// ---------- utilidades ----------
const fail = m => Object.assign(new Error(m), { user: true });
const tname = id => guild.roles.cache.get(id)?.name || id;
const teamOf = m => TEAMS.find(t => m.roles.cache.has(t));
const isDT = m => m.roles.cache.has(E.DT_ROLE_ID);
const canSign = m => m.roles.cache.has(E.FICHAR_ROLE_ID) || m.roles.cache.has(E.DT_ROLE_ID); // quién puede usar /fichar y /baja
const budget = t => db.prepare("SELECT budget FROM teams WHERE id=?").get(t).budget;
const reserved = t => db.prepare(
  "SELECT COALESCE(SUM(CASE WHEN status='ctr' THEN ctr ELSE amt END),0) r FROM offers WHERE from_team=? AND status IN ('pend','ctr')").get(t).r;
const avail = t => budget(t) - reserved(t);
const notice = (t, text, bad = 0) => db.prepare("INSERT INTO notices(team_id,text,bad) VALUES(?,?,?)").run(t, text, bad);
const pv = m => m ? { id: m.id, name: m.displayName, avatar: m.displayAvatarURL({ size: 64 }) } : { id: "0", name: "(ya no está en el servidor)", avatar: "" };
const money = n => n.toLocaleString("es-ES") + " €";
const h = f => (req, res, next) => f(req, res, next).catch(e => {
  if (!e.user) console.error(e);
  res.status(e.user ? 400 : 500).json({ e: e.user ? e.message : "Error del servidor" });
});
// Miembro con roles al día, pedido directamente a Discord (evita roles viejos de la memoria)
const fm = id => guild.members.fetch({ user: String(id), force: true });
// En comandos y autocompletado Discord ya manda los roles actuales de quien lo usa
const who = async i => (i.member && i.member.roles && i.member.roles.cache) ? i.member : fm(i.user.id);
// Plantilla: jugadores (sin bots ni DT) con el rol del equipo
const MAX = +E.MAX_SQUAD || 16;
const squad = t => guild.members.cache.filter(m => !m.user.bot && m.roles.cache.has(t) && !isDT(m)).size;
const sq = t => `${squad(t)}/${MAX}`;

// ---------- Seguridad ----------
db.exec(`CREATE TABLE IF NOT EXISTS security_log(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, ip TEXT, user_id TEXT, kind TEXT, detail TEXT);`);
const clip = (v, n = 160) => String(v == null ? "" : v).replace(/[\r\n\t]+/g, " ").slice(0, n);
const strikes = new Map(), blocked = new Map(), limiterMaps = [];
function logSec(req, kind, detail, weight = 1) {
  const ip = clip(req.ip, 64), now = Date.now();
  const add = (k, d, u) => {
    try {
      db.prepare("INSERT INTO security_log(ts,ip,user_id,kind,detail) VALUES(?,?,?,?,?)").run(now, ip, u, clip(k, 50), clip(d));
      db.prepare("DELETE FROM security_log WHERE id <= (SELECT MAX(id) FROM security_log) - 500").run();
    } catch (e) { console.error("log:", e.message); }
  };
  add(kind, detail, req.session && req.session.uid ? clip(req.session.uid, 32) : "");
  const s = (strikes.get(ip) || []).filter(t => now - t < 600000);
  for (let i = 0; i < weight; i++) s.push(now);
  strikes.set(ip, s);
  if (s.length >= 8 && !blocked.has(ip)) { blocked.set(ip, now + 3600000); add("IP bloqueada 1 hora", "demasiados intentos sospechosos", ""); }
}
const limiter = (max, ms, kind) => {
  const m = new Map(); limiterMaps.push(m);
  return (req, res, next) => {
    const now = Date.now(), a = (m.get(req.ip) || []).filter(t => now - t < ms);
    a.push(now); m.set(req.ip, a);
    if (a.length > max) {
      if (a.length === max + 1) logSec(req, kind, req.method + " " + req.path);
      return res.status(429).json({ e: "Demasiadas solicitudes. Espera un momento." });
    }
    next();
  };
};
setInterval(() => limiterMaps.forEach(m => m.clear()), 300000).unref();

// ---------- servidor web ----------
const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json({ limit: "10kb" }));
if (EN_EDITOR) app.use("/api", (req, res) => res.status(503).json({ e: "Vista del editor: la liga y el bot solo funcionan en la web publicada." }));
// Mientras el bot se conecta (unos segundos al encender), la web avisa en vez de fallar
const starting = (req, res, next) => guild ? next() : res.status(503).json({ e: !E.DISCORD_TOKEN
  ? "Falta configurar el token del bot (DISCORD_TOKEN) en Render."
  : botError ? "El bot no pudo conectarse a Discord: el token no es válido. Un administrador debe poner el token correcto en Render."
  : "La liga se está encendiendo, en unos segundos se carga sola." });
app.use("/api", starting);
app.use("/auth/callback", starting);
// Cada cambio hecho desde la web se guarda al momento en la base de datos externa
app.use((req, res, next) => { if (req.method !== "GET") res.on("finish", saveSoon); next(); });
app.use(session({
  name: "ldt.sid", secret: E.SESSION_SECRET || "cambia-esto", resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: (E.BASE_URL || "").startsWith("https"), maxAge: 7 * 864e5 }
}));
// Bloqueo temporal + cabeceras de seguridad (las personas con sesión iniciada no se bloquean por IP)
app.use((req, res, next) => {
  const until = blocked.get(req.ip);
  if (until) {
    if (until <= Date.now()) blocked.delete(req.ip);
    else if (!(req.session && req.session.uid)) return res.status(429).type("text").send("Acceso bloqueado temporalmente.");
  }
  res.set({
    "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https://cdn.discordapp.com https://media.discordapp.net; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()", "Cross-Origin-Opener-Policy": "same-origin",
    "Strict-Transport-Security": "max-age=15552000; includeSubDomains", "Cache-Control": "no-store"
  });
  next();
});
app.use(limiter(240, 60000, "Exceso de solicitudes"));
app.use("/auth", limiter(20, 60000, "Exceso en inicio de sesión"));
const writeLimit = limiter(40, 60000, "Exceso de cambios");
app.use("/api", (req, res, next) => req.method === "GET" ? next() : writeLimit(req, res, next));
// Protección CSRF: los cambios solo se aceptan desde esta misma web
app.use((req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  const o = req.get("origin"), sfs = req.get("sec-fetch-site");
  let bad = sfs === "cross-site";
  if (o) { try { bad = bad || new URL(o).hostname !== req.hostname; } catch { bad = true; } }
  if (bad) { logSec(req, "Petición desde otro sitio (CSRF)", (o || sfs) + " > " + req.method + " " + req.path, 3); return res.status(403).json({ e: "Origen no permitido." }); }
  next();
});
// Rastreadores y ataques típicos (rutas sensibles, traversal, XSS/SQL en la URL)
const SCAN = /^\/(\.|wp-|wordpress|phpmyadmin|phpinfo|administrator|cgi-bin|vendor\/|server-status|actuator|backup|database|liga\.db|package|node_modules|index\.js|etc\/passwd)/i;
const ATTACK = /(\.\.\/|%2e%2e|<script|%3cscript|union\s+select|\bor\s+1=1)/i;
app.use((req, res, next) => {
  if (SCAN.test(req.path)) { logSec(req, "Rastreo de rutas sensibles", req.method + " " + req.path, 2); return res.status(404).end(); }
  if (ATTACK.test(req.originalUrl)) { logSec(req, "Patrón de ataque en la URL", req.method + " " + req.originalUrl, 3); return res.status(400).end(); }
  next();
});
app.get("/ping", (req, res) => res.send("ok"));
const PAGE = "<!DOCTYPE html>\n<html lang=\"es\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n<title>Elite Football League</title>\n<style>\n:root{--bg:#F2F5F1;--s:#fff;--s2:#E7ECE5;--ink:#14201A;--mut:#5C6B62;--line:#D3DCD2;--g:#1E9E57;--on-g:#fff;--red:#D6453D;--amb:#C98512;box-sizing:border-box;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}\n@media (prefers-color-scheme:dark){:root:not([data-theme=\"light\"]){--bg:#0F1612;--s:#17211B;--s2:#1F2C24;--ink:#EAF1EC;--mut:#93A59A;--line:#2B3A31;--g:#34C77B;--on-g:#07130C;--red:#F0655D;--amb:#E8A93A}}\n:root[data-theme=\"dark\"]{--bg:#0F1612;--s:#17211B;--s2:#1F2C24;--ink:#EAF1EC;--mut:#93A59A;--line:#2B3A31;--g:#34C77B;--on-g:#07130C;--red:#F0655D;--amb:#E8A93A}\n*,*::before,*::after{box-sizing:border-box}\nbody{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,\"Segoe UI\",sans-serif}\nbutton,input{font:inherit;color:var(--ink)}button{cursor:pointer}\n:focus-visible{outline:3px solid var(--g);outline-offset:2px}\nheader{position:sticky;top:0;background:var(--s);border-bottom:1px solid var(--line);z-index:5}\n.top{max-width:980px;margin:auto;padding:12px 16px;display:flex;gap:12px;align-items:center}\n.logo{font-weight:800;font-size:22px;margin-right:auto}.logo i{display:inline-block;width:12px;height:12px;border-radius:50%;background:var(--g);margin-right:8px}\n.top a{color:var(--mut);font-size:14px}\n.tabs{max-width:980px;margin:auto;display:flex;gap:4px;padding:0 12px;overflow-x:auto}\n.tab{background:none;border:0;border-bottom:3px solid transparent;padding:10px 14px;font-weight:600;color:var(--mut)}\n.tab[aria-selected=\"true\"]{color:var(--ink);border-color:var(--g)}\nmain{max-width:980px;margin:auto;padding:20px 16px 60px}\n.hero{display:flex;gap:16px;align-items:center;background:var(--s);border:1px solid var(--line);border-radius:12px;padding:18px;margin-bottom:18px;flex-wrap:wrap}\n.hero h1{margin:0;font-size:28px;line-height:1.1}.money{margin-left:auto;text-align:right}\n.money b{display:block;font-size:28px;color:var(--g)}.money small,.mut,.grow small{color:var(--mut)}\nh2{font-size:20px;margin:22px 0 10px}\n.list{display:grid;gap:8px}\n.row{display:flex;align-items:center;gap:12px;background:var(--s);border:1px solid var(--line);border-radius:10px;padding:10px 14px;flex-wrap:wrap}\n.av{width:38px;height:38px;border-radius:50%;background:var(--s2);flex:none;object-fit:cover}\n.grow{flex:1;min-width:140px}\n.tag{font-size:13px;border-radius:99px;padding:2px 10px;background:var(--s2);font-weight:600}\n.tag.ok{background:var(--g);color:var(--on-g)}.tag.no{background:var(--red);color:#fff}.tag.wait{background:var(--amb);color:#14201A}\n.btn{border:1px solid var(--line);background:var(--s2);border-radius:8px;padding:8px 14px;font-weight:600}\n.btn.p{background:var(--g);border-color:var(--g);color:var(--on-g)}.btn.d{border-color:var(--red);color:var(--red);background:none}\n.acts,.neg{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.neg{width:100%}\ninput{background:var(--s2);border:1px solid var(--line);border-radius:8px;padding:9px 12px;width:100%}.mini{width:140px}\n.note{background:var(--s);border-left:4px solid var(--g);border-radius:6px;padding:10px 14px;margin-bottom:8px}.note.bad{border-color:var(--red)}\n.empty{color:var(--mut);padding:24px;text-align:center;border:1px dashed var(--line);border-radius:10px}\n.gate{max-width:420px;margin:15vh auto;padding:0 20px;text-align:center}.gate h1{font-size:34px;margin:0 0 8px}\n.toast{position:fixed;left:50%;bottom:calc(20px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:11px 18px;border-radius:10px;max-width:92vw}\ntable{width:100%;border-collapse:collapse;background:var(--s);border:1px solid var(--line);border-radius:10px;overflow:hidden}\nth,td{padding:9px 10px;text-align:center;border-bottom:1px solid var(--line);white-space:nowrap}th{color:var(--mut);font-size:13px}\ntd:nth-child(2),th:nth-child(2){text-align:left;width:100%}td:last-child{color:var(--g)}\nselect{background:var(--s2);border:1px solid var(--line);border-radius:8px;padding:9px 10px;color:var(--ink);font:inherit}\n#loader{position:fixed;inset:0;z-index:100;background:#111111;color:#ffffff;display:flex;align-items:flex-end;padding:calc(24px + env(safe-area-inset-top,0px)) 24px calc(36px + env(safe-area-inset-bottom,0px));transition:opacity .45s ease}\n#loader.out{opacity:0;pointer-events:none}\n#loader .ld{width:100%}\n#loader h1{font-family:\"Jost\",\"Futura\",\"Century Gothic\",ui-sans-serif,system-ui,sans-serif;font-weight:500;font-size:clamp(30px,9vw,64px);line-height:1;letter-spacing:0;margin:0 0 16px;color:#ffffff;text-transform:uppercase}\n#loader p{font:400 16px/1.5 \"Inter\",\"Helvetica Neue\",Arial,sans-serif;color:#ffffff;margin:0 0 24px}\n#loader .bar{height:2px;background:#707072;overflow:hidden;max-width:420px}\n#loader .bar i{display:block;height:100%;width:35%;background:#ffffff;animation:ldmove 1.2s ease-in-out infinite}\n@keyframes ldmove{from{transform:translateX(-100%)}to{transform:translateX(300%)}}\n#loader .play{display:block;width:100%;max-width:520px;margin:0 0 28px}\n#loader .lg{transform-origin:0 -24px;animation:ldlg .6s ease-in-out infinite alternate}\n#loader .arm{transform-origin:0 -46px;animation:ldarm .6s ease-in-out infinite alternate}\n#loader .r{animation-direction:alternate-reverse}\n#loader .bob{animation:ldbob .3s ease-in-out infinite alternate}\n#loader .bx{animation:ldbx 4.8s linear infinite}\n#loader .by{animation:ldby 1.2s ease-in-out infinite}\n@keyframes ldlg{from{transform:rotate(32deg)}to{transform:rotate(-32deg)}}\n@keyframes ldarm{from{transform:rotate(40deg)}to{transform:rotate(-40deg)}}\n@keyframes ldbob{from{transform:translateY(0)}to{transform:translateY(-4px)}}\n@keyframes ldbx{0%,100%{transform:translateX(118px)}25%,75%{transform:translateX(300px)}50%{transform:translateX(482px)}}\n@keyframes ldby{0%,100%{transform:translateY(0)}50%{transform:translateY(-42px)}}\n@media (prefers-reduced-motion:reduce){#loader{transition:none}#loader .bar i,#loader .lg,#loader .arm,#loader .bob,#loader .bx,#loader .by{animation:none}#loader .bar i{width:100%}#loader .bx{transform:translateX(300px)}}\n#loader .pa,#loader .pb,#loader .bx2,#loader .kl{transform-origin:0 0}\n#loader .pa{transform:translateX(160px);animation:ldpa 8s linear infinite}\n#loader .pb{transform:translateX(340px);animation:ldpb 8s linear infinite}\n#loader .bx2{transform:translateX(298px);animation:ldbx2 8s linear infinite}\n#loader .by2{animation:ldby2 8s linear infinite}\n#loader .kl{transform-origin:0 -24px;opacity:0;animation:ldkl 8s linear infinite}\n#loader .sc{animation:ldsc 8s linear infinite}\n@keyframes ldpa{0%{transform:translateX(80px) rotate(0)}38%{transform:translateX(240px) rotate(0)}44%{transform:translateX(250px) rotate(-6deg)}50%,62%{transform:translateX(236px) rotate(-70deg)}78%{transform:translateX(200px) rotate(0)}100%{transform:translateX(160px) rotate(0)}}\n@keyframes ldpb{0%{transform:translateX(560px)}38%{transform:translateX(318px)}52%{transform:translateX(312px)}78%{transform:translateX(330px)}100%{transform:translateX(340px)}}\n@keyframes ldbx2{0%{transform:translateX(112px)}38%{transform:translateX(268px)}44%,48%{transform:translateX(298px)}72%,100%{transform:translateX(24px)}}\n@keyframes ldby2{0%,40%{transform:translateY(0)}44%{transform:translateY(-14px)}48%{transform:translateY(0)}60%{transform:translateY(-70px)}72%{transform:translateY(0)}76%{transform:translateY(-10px)}80%,100%{transform:translateY(0)}}\n@keyframes ldkl{0%,43.9%{opacity:0;transform:rotate(0)}44%{opacity:1;transform:rotate(0)}47%,51%{opacity:1;transform:rotate(80deg)}53%,100%{opacity:0;transform:rotate(0)}}\n@keyframes ldsc{0%{opacity:0}4%{opacity:1}92%{opacity:1}100%{opacity:0}}\n@media (prefers-reduced-motion:reduce){#loader .pa,#loader .pb,#loader .bx2,#loader .by2,#loader .kl,#loader .sc{animation:none}}\n</style>\n<link href=\"https://fonts.googleapis.com/css2?family=Inter:wght@400;500&family=Jost:wght@500&display=swap\" rel=\"stylesheet\">\n</head>\n<body>\n<div id=\"loader\" role=\"status\" aria-live=\"polite\"><div class=\"ld\"><svg class=\"play\" viewBox=\"0 0 600 170\" aria-hidden=\"true\"><path d=\"M6 150V112H38V150M594 150V112H562V150\" fill=\"none\" stroke=\"#707072\" stroke-width=\"2\"/><line x1=\"0\" y1=\"151\" x2=\"600\" y2=\"151\" stroke=\"#707072\" stroke-width=\"2\"/><g class=\"sc\"><g transform=\"translate(0,150)\"><g class=\"pa\"><g class=\"bob\"><circle cx=\"0\" cy=\"-60\" r=\"8\" fill=\"#fff\"/><line x1=\"0\" y1=\"-50\" x2=\"0\" y2=\"-24\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"9\"/><g class=\"arm\"><line x1=\"0\" y1=\"-46\" x2=\"0\" y2=\"-28\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"4\"/></g><g class=\"arm r\"><line x1=\"0\" y1=\"-46\" x2=\"0\" y2=\"-28\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"4\"/></g><g class=\"lg\"><line x1=\"0\" y1=\"-24\" x2=\"0\" y2=\"0\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"6\"/></g><g class=\"lg r\"><line x1=\"0\" y1=\"-24\" x2=\"0\" y2=\"0\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"6\"/></g></g></g><g class=\"pb\"><g class=\"bob\"><circle cx=\"0\" cy=\"-60\" r=\"7\" fill=\"#111\" stroke=\"#fff\" stroke-width=\"3\"/><line x1=\"0\" y1=\"-50\" x2=\"0\" y2=\"-24\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"9\"/><g class=\"arm\"><line x1=\"0\" y1=\"-46\" x2=\"0\" y2=\"-28\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"4\"/></g><g class=\"arm r\"><line x1=\"0\" y1=\"-46\" x2=\"0\" y2=\"-28\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"4\"/></g><g class=\"lg\"><line x1=\"0\" y1=\"-24\" x2=\"0\" y2=\"0\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"6\"/></g><g class=\"lg r\"><line x1=\"0\" y1=\"-24\" x2=\"0\" y2=\"0\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"6\"/></g><g class=\"kl\"><line x1=\"0\" y1=\"-24\" x2=\"0\" y2=\"0\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"6\"/></g></g></g><g class=\"bx2\"><circle class=\"by2\" cx=\"0\" cy=\"-6\" r=\"6\" fill=\"#111\" stroke=\"#fff\" stroke-width=\"2.5\"/></g></g></g></svg><h1>Elite Football League</h1><p>Cargando la liga…</p><div class=\"bar\"><i></i></div></div></div>\n<div id=\"app\"></div>\n<div class=\"toast\" id=\"toast\" hidden></div>\n<script>\nvar t0=Date.now();function hideLoader(){if(hideLoader.d)return;hideLoader.d=1;var l=document.getElementById(\"loader\");if(!l)return;setTimeout(function(){l.classList.add(\"out\");setTimeout(function(){l.remove()},500)},Math.max(0,2500-(Date.now()-t0)))}\nvar me,tab=\"table\",sub=\"in\",negId=null,app=document.getElementById(\"app\");\nfunction esc(s){return String(s).replace(/[&<>\"']/g,function(c){return{\"&\":\"&amp;\",\"<\":\"&lt;\",\">\":\"&gt;\",'\"':\"&quot;\",\"'\":\"&#39;\"}[c]})}\nfunction eur(n){return n.toLocaleString(\"es-ES\")+\" €\"}\nfunction say(m){var t=document.getElementById(\"toast\");t.textContent=m;t.hidden=false;clearTimeout(say.h);say.h=setTimeout(function(){t.hidden=true},3200)}\nasync function api(p,b){var r=await fetch(p,b?{method:\"POST\",headers:{\"Content-Type\":\"application/json\"},body:JSON.stringify(b)}:{});var j=await r.json().catch(function(){return{}});if(!r.ok)throw Object.assign(new Error(j.e||\"Error\"),{status:r.status});return j}\nfunction gate(t,x){app.innerHTML='<div class=\"gate\"><h1>Elite Football League</h1><p class=\"mut\">'+t+'</p>'+x+'</div>'}\nfunction av(p){return '<img class=\"av\" alt=\"\" src=\"'+esc(p.avatar)+'\">'}\nfunction tag(s){return{pend:'<span class=\"tag wait\">Esperando respuesta</span>',ctr:'<span class=\"tag wait\">Contraoferta</span>',ok:'<span class=\"tag ok\">Aceptada</span>',no:'<span class=\"tag no\">Rechazada</span>',can:'<span class=\"tag no\">Cancelada</span>'}[s]}\nfunction offer(o,inbox){\n var b='<div class=\"row\">'+av(o.player)+'<div class=\"grow\"><b>'+esc(o.player.name)+'</b><br><small>'+(inbox?'Oferta de '+esc(o.from):'Para '+esc(o.to))+'</small></div><div><b>'+eur(o.status===\"ok\"?o.final:o.status===\"ctr\"?o.ctr:o.amt)+'</b>'+(o.status===\"ctr\"?'<br><small class=\"mut\">oferta: '+eur(o.amt)+'</small>':'')+'</div>'+tag(o.status);\n if(o.status===\"pend\"&&inbox)b+=negId==o.id?'<div class=\"neg\"><input type=\"number\" class=\"mini\" min=\"1\" id=\"c\" placeholder=\"Contraoferta €\"><button class=\"btn p\" data-ctr=\"'+o.id+'\">Enviar</button><button class=\"btn\" data-negx=\"1\">Cancelar</button></div>':'<div class=\"acts\"><button class=\"btn p\" data-act=\"accept\" data-id=\"'+o.id+'\">Aceptar</button><button class=\"btn\" data-neg=\"'+o.id+'\">Negociar</button><button class=\"btn d\" data-act=\"reject\" data-id=\"'+o.id+'\">Negar</button></div>';\n if(o.status===\"ctr\"&&!inbox)b+='<div class=\"acts\"><button class=\"btn p\" data-act=\"buyer-accept\" data-id=\"'+o.id+'\">Aceptar contraoferta</button><button class=\"btn d\" data-act=\"buyer-reject\" data-id=\"'+o.id+'\">No aceptar</button></div>';\n if(o.status===\"pend\"&&!inbox)b+='<div class=\"acts\"><button class=\"btn d\" data-act=\"cancel\" data-id=\"'+o.id+'\">Retirar</button></div>';\n return b+'</div>'}\nfunction market(list){return list.length?list.map(function(p){return '<div class=\"row\">'+av(p)+'<div class=\"grow\">'+esc(p.name)+'<br><small>'+esc(p.team)+'</small></div><input type=\"number\" class=\"mini\" min=\"1\" placeholder=\"Oferta €\" id=\"a'+esc(p.id)+'\" aria-label=\"Cantidad para '+esc(p.name)+'\"><button class=\"btn p\" data-offer=\"'+esc(p.id)+'\">Ofertar</button></div>'}).join(\"\"):'<div class=\"empty\">Ningún usuario coincide con tu búsqueda.</div>'}\nvar S;\nfunction sect(sc){return '<h2>Seguridad: intentos de ataque ('+sc.rows.length+')</h2><p class=\"mut\">IPs bloqueadas ahora: '+sc.blocked+'. Una IP con varios intentos se bloquea 1 hora.</p><div class=\"list\">'+(sc.rows.length?sc.rows.map(function(r){return '<div class=\"row\"><div class=\"grow\"><b>'+esc(r.kind)+'</b><br><small>'+esc(new Date(r.ts).toLocaleString(\"es-ES\",{dateStyle:\"short\",timeStyle:\"medium\"}))+' \\u00b7 IP '+esc(r.ip)+(r.user?' \\u00b7 Discord '+esc(r.user.name||r.user.id):'')+'</small><br><small>'+esc(r.detail)+'</small></div></div>'}).join(\"\"):'<div class=\"empty\">Sin intentos registrados.</div>')+'</div><div class=\"acts\" style=\"margin-top:12px\"><button class=\"btn d\" data-clr=\"1\">Borrar registro</button></div>'}\nfunction fd(k){var d=new Date(k);return isNaN(d)?esc(k):d.toLocaleString(\"es-ES\",{dateStyle:\"medium\",timeStyle:\"short\"})}\nfunction mlist(L,adm){return L.length?L.map(function(m){var done=m.hg!==null;\n var r='<div class=\"row\"><div class=\"grow\"><b>'+esc(m.home)+' vs '+esc(m.away)+'</b><br><small>'+fd(m.kick)+'</small></div>'+(done?'<b style=\"font-size:20px\">'+m.hg+' – '+m.ag+'</b>':'<span class=\"tag wait\">Pendiente</span>');\n if(adm)r+='<div class=\"neg\"><input type=\"number\" class=\"mini\" min=\"0\" id=\"h'+m.id+'\" placeholder=\"Local\" value=\"'+(done?m.hg:\"\")+'\" aria-label=\"Goles local\"><input type=\"number\" class=\"mini\" min=\"0\" id=\"g'+m.id+'\" placeholder=\"Visita\" value=\"'+(done?m.ag:\"\")+'\" aria-label=\"Goles visitante\"><button class=\"btn p\" data-res=\"'+m.id+'\">Guardar resultado</button><button class=\"btn d\" data-del=\"'+m.id+'\">Borrar</button></div>';\n return r+'</div>'}).join(\"\"):'<div class=\"empty\">Todavía no hay partidos.</div>'}\nfunction mrows(L){return L.length?L.map(function(p){return '<div class=\"row\">'+av(p)+'<div class=\"grow\">'+esc(p.name)+'</div><button class=\"btn '+(p.rm?'d':'p')+'\" data-'+(p.rm?'rm':'add')+'=\"'+esc(p.id)+'\">'+(p.rm?'Quitar admin':'Dar admin')+'</button></div>'}).join(\"\"):'<div class=\"empty\">Sin resultados.</div>'}\nasync function show(){\n try{S=await api(\"/api/session\")}catch(e){S={logged:false}}\n var tabs=[[\"match\",\"Partidos\"],[\"table\",\"Tabla\"]];\n if(S.team)tabs.push([\"team\",\"Mi equipo\"]);if(S.dt)tabs.push([\"mkt\",\"Mercado\"],[\"off\",\"Ofertas\"]);\n if(S.admin)tabs.push([\"adm\",\"Admin\"]);\n if(S.owner)tabs.push([\"own\",\"Administradores\"]);\n if(!tabs.some(function(x){return x[0]===tab}))tab=\"match\";\n var h='<header><div class=\"top\"><span class=\"logo\"><i></i>Elite Football League</span><a class=\"btn p\" style=\"text-decoration:none;color:var(--on-g)\" href=\"https://discord.gg/69tfnqmcF\" target=\"_blank\" rel=\"noopener noreferrer\">Unirse al Discord</a>'+(S.logged&&S.user?'<span class=\"mut\">'+esc(S.user.name)+'</span><span class=\"mut\" style=\"font-size:12px\">v4 · ID '+esc(S.user.id)+'</span><a href=\"/auth/logout\">Salir</a>':'<a class=\"btn p\" style=\"text-decoration:none;color:var(--on-g)\" href=\"/auth/login\">Entrar con Discord</a>')+'</div><div class=\"tabs\">'+tabs.map(function(x){return '<button class=\"tab\" role=\"tab\" aria-selected=\"'+(tab===x[0])+'\" data-tab=\"'+x[0]+'\">'+x[1]+'</button>'}).join(\"\")+'</div></header><main>';\n if(S.team&&[\"team\",\"mkt\",\"off\"].indexOf(tab)>-1){var t=S.team;h+='<div class=\"hero\"><div><h1>'+esc(t.name)+'</h1><span class=\"mut\">'+(S.dt?\"Director técnico\":\"Jugador\")+'</span></div><div class=\"money\"><b>'+eur(t.available)+'</b><small>disponible · presupuesto '+eur(t.budget)+'</small></div></div>'}\n if(tab===\"match\"){var ms=await api(\"/api/matches\");h+='<h2>Próximos partidos</h2><div class=\"list\">'+mlist(ms.filter(function(m){return m.hg===null}),false)+'</div><h2>Resultados</h2><div class=\"list\">'+mlist(ms.filter(function(m){return m.hg!==null}).reverse(),false)+'</div>'}\n if(tab===\"table\"){var tb=await api(\"/api/table\");h+='<h2>Tabla de posiciones</h2><div style=\"overflow-x:auto\"><table><thead><tr><th>#</th><th>Equipo</th><th>PJ</th><th>G</th><th>E</th><th>P</th><th>GF</th><th>GC</th><th>DG</th><th>Pts</th></tr></thead><tbody>'+tb.map(function(r,i){return '<tr><td>'+(i+1)+'</td><td>'+esc(r.team)+'</td><td>'+r.pj+'</td><td>'+r.g+'</td><td>'+r.e+'</td><td>'+r.p+'</td><td>'+r.gf+'</td><td>'+r.gc+'</td><td>'+r.dg+'</td><td><b>'+r.pts+'</b></td></tr>'}).join(\"\")+'</tbody></table></div><p class=\"mut\">Victoria 3 pts, empate 1, derrota 0.</p>'}\n if(tab===\"adm\"){var tm=await api(\"/api/teams\"),am=await api(\"/api/matches\"),op=tm.map(function(x){return '<option value=\"'+esc(x.id)+'\">'+esc(x.name)+'</option>'}).join(\"\");\n  h+='<h2>Programar partido</h2><div class=\"row\"><div class=\"neg\"><select id=\"mh\" aria-label=\"Local\">'+op+'</select><b>vs</b><select id=\"ma\" aria-label=\"Visitante\">'+op+'</select><input type=\"datetime-local\" id=\"mk\" style=\"width:auto\" aria-label=\"Fecha y hora\"><button class=\"btn p\" data-mk=\"1\">Programar</button></div></div><h2>Partidos y resultados</h2><div class=\"list\">'+mlist(am,true)+'</div>'}\n if(tab===\"own\"){var ad=await api(\"/api/admins\"),sc=await api(\"/api/security\");ad.forEach(function(a){a.rm=1});h+='<h2>Presupuesto de los equipos</h2><div class=\"row\"><input type=\"number\" class=\"mini\" min=\"0\" id=\"bud\" value=\"15000000\" aria-label=\"Presupuesto\"><button class=\"btn p\" data-bud=\"1\">Poner a todos los equipos</button></div><h2>Reiniciar liga</h2><div class=\"row\"><div class=\"grow\">Borra partidos, ofertas y avisos, y pone a todos los equipos con el presupuesto inicial.</div><button class=\"btn d\" data-reset=\"1\">Reiniciar liga</button></div><h2>Administradores actuales</h2><div class=\"list\">'+mrows(ad)+'</div><h2>Añadir administrador</h2><input type=\"text\" id=\"oq\" placeholder=\"Buscar usuario (mín. 2 letras)…\" aria-label=\"Buscar usuario\"><div class=\"list\" id=\"ores\" style=\"margin-top:10px\"></div>'+sect(sc)}\n if(tab===\"team\"){var ps=await api(\"/api/team\");h+='<h2>Plantilla ('+ps.length+')</h2><div class=\"list\">'+ps.map(function(p){return '<div class=\"row\">'+av(p)+'<div class=\"grow\">'+esc(p.name)+(p.dt?' <span class=\"tag\">DT</span>':'')+'</div></div>'}).join(\"\")+'</div>'}\n if(tab===\"mkt\"){h+='<h2>Mercado de fichajes</h2><input type=\"text\" id=\"q\" placeholder=\"Buscar usuario del servidor…\" aria-label=\"Buscar usuario\"><h2>Resultados</h2><div class=\"list\" id=\"res\">'+market(await api(\"/api/market\"))+'</div>'}\n if(tab===\"off\"){var d=await api(\"/api/offers\");\n  if(d.notices.length)h+='<h2>Avisos</h2>'+d.notices.map(function(n){return '<div class=\"note'+(n.bad?' bad':'')+'\">'+esc(n.text)+'</div>'}).join(\"\");\n  var L=sub===\"in\"?d.incoming:d.outgoing;\n  h+='<div class=\"acts\" style=\"margin-top:18px\"><button class=\"btn'+(sub===\"in\"?' p':'')+'\" data-sub=\"in\">Recibidas</button><button class=\"btn'+(sub===\"out\"?' p':'')+'\" data-sub=\"out\">Enviadas</button></div><div class=\"list\" style=\"margin-top:12px\">'+(L.length?L.map(function(o){return offer(o,sub===\"in\")}).join(\"\"):'<div class=\"empty\">No hay ofertas todavía.</div>')+'</div>'}\n app.innerHTML=h+'</main>'}\nasync function del(p){var r=await fetch(p,{method:\"DELETE\"});var j=await r.json().catch(function(){return{}});if(!r.ok)throw new Error(j.e||\"Error\")}\ndocument.addEventListener(\"click\",async function(e){var b=e.target.closest(\"button\");if(!b)return;var d=b.dataset;\n try{\n  if(d.tab)tab=d.tab;else if(d.sub)sub=d.sub;else if(d.neg)negId=d.neg;else if(d.negx)negId=null;\n  else if(d.offer){await api(\"/api/offers\",{playerId:d.offer,amount:+document.getElementById(\"a\"+d.offer).value});say(\"Oferta enviada.\");tab=\"off\";sub=\"out\"}\n  else if(d.ctr){await api(\"/api/offers/\"+d.ctr+\"/counter\",{amount:+document.getElementById(\"c\").value});negId=null;say(\"Contraoferta enviada.\")}\n  else if(d.act){await api(\"/api/offers/\"+d.id+\"/\"+d.act,{});say(\"Listo.\")}\n  else if(d.mk){var v=function(i){return document.getElementById(i).value};await api(\"/api/matches\",{home:v(\"mh\"),away:v(\"ma\"),kick:v(\"mk\")});say(\"Partido programado.\")}\n  else if(d.res){await api(\"/api/matches/\"+d.res+\"/result\",{hg:document.getElementById(\"h\"+d.res).value,ag:document.getElementById(\"g\"+d.res).value});say(\"Resultado guardado. Tabla actualizada.\")}\n  else if(d.del){if(!confirm(\"¿Borrar este partido?\"))return;await del(\"/api/matches/\"+d.del)}\n  else if(d.bud){var am=+document.getElementById(\"bud\").value;if(!(am>=0))return say(\"Escribe una cantidad válida.\");if(!confirm(\"¿Poner \"+eur(am)+\" a TODOS los equipos?\"))return;await api(\"/api/budget\",{amount:am});say(\"Presupuesto actualizado.\")}\n  else if(d.clr){if(!confirm(\"¿Borrar el registro de seguridad?\"))return;await del(\"/api/security\")}\n  else if(d.reset){var w=prompt(\"Esto borra partidos, ofertas y avisos y reinicia el presupuesto de todos los equipos. Escribe REINICIAR para confirmar.\");if(w!==\"REINICIAR\")return;await api(\"/api/reset\",{confirm:w});say(\"Liga reiniciada.\")}\n  else if(d.add){await api(\"/api/admins\",{userId:d.add});say(\"Administrador añadido.\")}\n  else if(d.rm){await del(\"/api/admins/\"+d.rm);say(\"Administrador quitado.\")}\n  else return;\n  await show()}catch(err){say(err.message)}});\nvar qt;document.addEventListener(\"input\",function(e){if(e.target.id===\"oq\"){clearTimeout(qt);qt=setTimeout(async function(){document.getElementById(\"ores\").innerHTML=mrows(await api(\"/api/members?q=\"+encodeURIComponent(e.target.value)))},250);return}if(e.target.id!==\"q\")return;clearTimeout(qt);qt=setTimeout(async function(){document.getElementById(\"res\").innerHTML=market(await api(\"/api/market?q=\"+encodeURIComponent(e.target.value)))},250)});\nsetInterval(function(){if(tab===\"off\"&&!negId&&!document.activeElement.matches(\"input\"))show()},15000);\nasync function start(){try{await show()}catch(e){gate(esc(e.message||'No se pudo cargar la liga.'),'<p><button class=\"btn p\" onclick=\"location.reload()\">Reintentar</button></p>');if(e.status===503)setTimeout(start,8000)}}\nstart().finally(hideLoader);setTimeout(hideLoader,8000);\n</script>\n</body>\n</html>\n";

// Extra de la web: en la pestaña Admin, presupuesto y plantilla (X/16) de cada equipo, con botones para agregar o quitar presupuesto
const EXTRA = String.raw`(function(){
var base = show;
show = async function(){
  await base();
  if (tab === "adm") { try { await teamsBox(); } catch (e) { say(e.message); } }
};
async function teamsBox(){
  var L = await api("/api/admin/teams"), m = document.querySelector("main");
  if (!m) return;
  var h = '<h2>Presupuesto y plantillas de los equipos</h2><div class="list">' + (L.length ? L.map(function(t){
    return '<div class="row"><div class="grow"><b>' + esc(t.name) + '</b><br><small>Presupuesto ' + eur(t.budget) + ' · disponible ' + eur(t.available) + '</small></div>'
      + '<span class="tag' + (t.players >= t.max ? ' no' : '') + '">\u{1F465} ' + t.players + '/' + t.max + '</span>'
      + '<div class="neg"><input type="number" class="mini" min="1" id="tb' + esc(t.id) + '" placeholder="Cantidad €" aria-label="Cantidad para ' + esc(t.name) + '">'
      + '<button class="btn p" data-tbop="add" data-tb="' + esc(t.id) + '">Agregar</button>'
      + '<button class="btn d" data-tbop="sub" data-tb="' + esc(t.id) + '">Quitar</button></div></div>';
  }).join("") : '<div class="empty">No hay equipos.</div>') + '</div>';
  m.insertAdjacentHTML("afterbegin", h);
}
document.addEventListener("click", async function(e){
  var b = e.target.closest("button[data-tb]"); if (!b) return;
  var id = b.dataset.tb, op = b.dataset.tbop, el = document.getElementById("tb" + id), a = Math.floor(+(el && el.value));
  if (!(a >= 1)) return say("Escribe una cantidad válida.");
  try {
    b.disabled = true;
    var r = await api("/api/admin/teams/" + encodeURIComponent(id) + "/budget", { amount: a, op: op });
    say((op === "sub" ? "Presupuesto quitado. " : "Presupuesto agregado. ") + "Ahora: " + eur(r.budget));
    await show();
  } catch (err) { say(err.message); b.disabled = false; }
});
})();
`;
// Página y script comprimidos una sola vez al arrancar (gzip) y guardados por el navegador: cargan mucho más rápido
const VER = crypto.createHash("sha1").update(PAGE + EXTRA).digest("hex").slice(0, 12);
const HOME = PAGE.replace("</body>", `<script src="/extra.js?v=${VER}"></script>\n</body>`);
const HOME_GZ = require("zlib").gzipSync(HOME, { level: 9 }), EXTRA_GZ = require("zlib").gzipSync(EXTRA, { level: 9 });
function sendStatic(req, res, type, body, gz, cache) {
  const tag = `"${VER}"`;
  res.setHeader("Content-Type", type); res.setHeader("Vary", "Accept-Encoding");
  res.setHeader("ETag", tag); res.setHeader("Cache-Control", cache);
  if (req.headers["if-none-match"] === tag) { res.statusCode = 304; return res.end(); }
  const zip = /\bgzip\b/.test(req.headers["accept-encoding"] || "");
  const out = zip ? gz : Buffer.from(body);
  if (zip) res.setHeader("Content-Encoding", "gzip");
  res.setHeader("Content-Length", out.length);
  res.end(out);
}
app.get("/", (req, res) => sendStatic(req, res, "text/html; charset=utf-8", HOME, HOME_GZ, "no-cache"));
app.get("/extra.js", (req, res) => sendStatic(req, res, "application/javascript; charset=utf-8", EXTRA, EXTRA_GZ, "public, max-age=604800"));

// Inicio de sesión con Discord (OAuth2)
app.get("/auth/login", (req, res) => {
  req.session.st = crypto.randomBytes(16).toString("hex");
  res.redirect("https://discord.com/api/oauth2/authorize?" + new URLSearchParams({
    client_id: E.CLIENT_ID, redirect_uri: E.BASE_URL + "/auth/callback",
    response_type: "code", scope: "identify", state: req.session.st }));
});
app.get("/auth/callback", h(async (req, res) => {
  if (!req.query.code || req.query.state !== req.session.st) { logSec(req, "Inicio de sesión inválido", "state o code incorrecto", 2); throw fail("Sesión inválida, vuelve a intentarlo."); }
  const t = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: E.CLIENT_ID, client_secret: E.CLIENT_SECRET,
      grant_type: "authorization_code", code: req.query.code, redirect_uri: E.BASE_URL + "/auth/callback" })
  }).then(r => r.json());
  const u = await fetch("https://discord.com/api/users/@me", { headers: { Authorization: "Bearer " + t.access_token } }).then(r => r.json());
  req.session.regenerate(err => {
    if (err) return res.status(500).send("Error de sesión.");
    req.session.uid = u.id;
    req.session.save(() => res.redirect("/"));
  });
}));
app.get("/auth/logout", (req, res) => req.session.destroy(() => res.redirect("/")));

// Seguridad: TODA la API exige ser DT con rol de equipo, comprobado en vivo contra Discord
async function dt(req, res, next) {
  if (!req.session.uid) { logSec(req, "Sin sesión en zona protegida", req.method + " " + req.originalUrl); return res.status(401).json({ e: "login" }); }
  try {
    const m = await fm(req.session.uid);
    const t = teamOf(m);
    if (!isDT(m) || !t) { logSec(req, "Acceso a zona de DTs sin rol", req.method + " " + req.originalUrl, 2); return res.status(403).json({ e: "Solo los directores técnicos con rol de equipo pueden entrar." }); }
    req.m = m; req.team = t; next();
  } catch { res.status(403).json({ e: "No estás en el servidor de Discord." }); }
}

async function member(req, res, next) {
  if (!req.session.uid) { logSec(req, "Sin sesión en zona de equipos", req.method + " " + req.originalUrl); return res.status(401).json({ e: "login" }); }
  try {
    const m = await fm(req.session.uid), t = teamOf(m);
    if (!t) { logSec(req, "Acceso a zona de equipos sin rol", req.method + " " + req.originalUrl, 2); return res.status(403).json({ e: "Necesitas el rol de un equipo." }); }
    req.m = m; req.team = t; next();
  } catch { res.status(403).json({ e: "No estás en el servidor de Discord." }); }
}

const summary = t => ({ id: t, name: tname(t), budget: budget(t), available: avail(t) });

app.get("/api/me", dt, (req, res) => res.json({ user: pv(req.m), team: summary(req.team) }));

app.get("/api/team", member, (req, res) => res.json(
  [...guild.members.cache.filter(m => !m.user.bot && m.roles.cache.has(req.team)).values()]
    .map(m => ({ ...pv(m), dt: isDT(m) }))));

app.get("/api/market", dt, (req, res) => {
  const q = String(req.query.q || "").toLowerCase();
  res.json([...guild.members.cache.filter(m => !m.user.bot && !isDT(m) && teamOf(m) && teamOf(m) !== req.team
      && m.displayName.toLowerCase().includes(q)).values()].slice(0, 20)
    .map(m => ({ ...pv(m), team: tname(teamOf(m)) })));
});

const row = o => ({ id: o.id, status: o.status, amt: o.amt, ctr: o.ctr, final: o.final,
  player: pv(guild.members.cache.get(o.player_id)), from: tname(o.from_team), to: tname(o.to_team) });

app.get("/api/offers", dt, (req, res) => {
  const q = c => db.prepare(`SELECT * FROM offers WHERE ${c}=? ORDER BY id DESC LIMIT 50`).all(req.team).map(row);
  const notices = db.prepare("SELECT id,text,bad FROM notices WHERE team_id=? AND seen=0 ORDER BY id DESC LIMIT 20").all(req.team);
  db.prepare("UPDATE notices SET seen=1 WHERE team_id=?").run(req.team);
  res.json({ incoming: q("to_team"), outgoing: q("from_team"), notices });
});

// Crear oferta
app.post("/api/offers", dt, h(async (req, res) => {
  const amt = Math.floor(+req.body.amount);
  const p = await fm(String(req.body.playerId)).catch(() => null);
  if (!p || !(amt >= 1)) throw fail("Datos de oferta inválidos.");
  const pt = teamOf(p);
  if (!pt || pt === req.team || isDT(p)) throw fail("Ese jugador no se puede fichar.");
  if (amt > avail(req.team)) throw fail("No tienes presupuesto disponible: " + money(avail(req.team)));
  db.prepare("INSERT INTO offers(player_id,from_team,to_team,amt,status) VALUES(?,?,?,?,'pend')").run(p.id, req.team, pt, amt);
  notice(pt, `Nueva oferta de ${tname(req.team)} por ${p.displayName}: ${money(amt)}.`);
  dmDTs(pt, `📩 Nueva oferta de **${tname(req.team)}** por **${p.displayName}**: ${money(amt)}. Respóndela en la web.`);
  res.json({ ok: true });
}));

const find = (req, col, st) => {
  const o = db.prepare(`SELECT * FROM offers WHERE id=? AND ${col}=? AND status=?`).get(req.params.id, req.team, st);
  if (!o) throw fail("La oferta ya no está disponible.");
  return o;
};
const name = o => guild.members.cache.get(o.player_id)?.displayName || "el jugador";

// Cerrar fichaje: mueve el rol en Discord y el dinero
async function finalize(o, price) {
  const p = await fm(o.player_id);
  if (!p.roles.cache.has(o.to_team)) {
    db.prepare("UPDATE offers SET status='can' WHERE id=?").run(o.id);
    throw fail("El jugador ya no pertenece a ese equipo.");
  }
  const own = o.status === "ctr" ? o.ctr : o.amt;
  if (price > budget(o.from_team) - (reserved(o.from_team) - own)) throw fail("El comprador no tiene presupuesto suficiente.");
  await p.roles.remove(o.to_team);
  await p.roles.add(o.from_team);
  const others = db.prepare("SELECT * FROM offers WHERE player_id=? AND id!=? AND status IN ('pend','ctr')").all(o.player_id, o.id);
  db.transaction(() => {
    db.prepare("UPDATE teams SET budget=budget-? WHERE id=?").run(price, o.from_team);
    db.prepare("UPDATE teams SET budget=budget+? WHERE id=?").run(price, o.to_team);
    db.prepare("UPDATE offers SET status='ok', final=? WHERE id=?").run(price, o.id);
    others.forEach(x => {
      db.prepare("UPDATE offers SET status='can' WHERE id=?").run(x.id);
      notice(x.from_team, `Tu oferta por ${p.displayName} se canceló: fichó por ${tname(o.from_team)}.`, 1);
    });
    notice(o.from_team, `¡Fichaje cerrado! ${p.displayName} llega a ${tname(o.from_team)} por ${money(price)}. Rol asignado en Discord. Plantilla: ${sq(o.from_team)}.`);
    notice(o.to_team, `${p.displayName} se va a ${tname(o.from_team)} por ${money(price)}. Rol retirado en Discord. Plantilla: ${sq(o.to_team)}.`);
  })();
  saveSoon();
  announce({ embeds: [transferEmbed(p, o.from_team, o.to_team, price)], allowedMentions: { parse: [] } }, transferText(p, o.from_team, o.to_team, price), "transfer");
}

const set = (id, s) => db.prepare("UPDATE offers SET status=? WHERE id=?").run(s, id);
// Vendedor
app.post("/api/offers/:id/accept", dt, h(async (req, res) => { await finalize(find(req, "to_team", "pend"), find(req, "to_team", "pend").amt); res.json({ ok: true }); }));
app.post("/api/offers/:id/reject", dt, h(async (req, res) => {
  const o = find(req, "to_team", "pend"); set(o.id, "no");
  notice(o.from_team, `${tname(o.to_team)} rechazó tu oferta por ${name(o)}.`, 1); res.json({ ok: true }); }));
app.post("/api/offers/:id/counter", dt, h(async (req, res) => {
  const o = find(req, "to_team", "pend"), c = Math.floor(+req.body.amount);
  if (!(c >= 1)) throw fail("Escribe una contraoferta válida.");
  db.prepare("UPDATE offers SET ctr=?, status='ctr' WHERE id=?").run(c, o.id);
  notice(o.from_team, `${tname(o.to_team)} pide ${money(c)} por ${name(o)}. Responde en Ofertas.`);
  dmDTs(o.from_team, `🔁 **${tname(o.to_team)}** pide ${money(c)} por **${name(o)}**. Responde en la web, en Ofertas.`);
  res.json({ ok: true }); }));
// Comprador
app.post("/api/offers/:id/buyer-accept", dt, h(async (req, res) => { const o = find(req, "from_team", "ctr"); await finalize(o, o.ctr); res.json({ ok: true }); }));
app.post("/api/offers/:id/buyer-reject", dt, h(async (req, res) => {
  const o = find(req, "from_team", "ctr"); set(o.id, "can");
  notice(o.to_team, `${tname(o.from_team)} no aceptó la contraoferta por ${name(o)}.`, 1); res.json({ ok: true }); }));
app.post("/api/offers/:id/cancel", dt, h(async (req, res) => {
  const o = find(req, "from_team", "pend"); set(o.id, "can");
  notice(o.to_team, `${tname(o.from_team)} retiró su oferta por ${name(o)}.`, 1); res.json({ ok: true }); }));

// ---------- Partidos, tabla y administradores ----------
db.exec(`CREATE TABLE IF NOT EXISTS matches(id INTEGER PRIMARY KEY AUTOINCREMENT, home TEXT, away TEXT, kick TEXT, hg INTEGER, ag INTEGER, rem INTEGER DEFAULT 0, dia INTEGER DEFAULT 0);`);
try { db.exec("ALTER TABLE matches ADD COLUMN dia INTEGER DEFAULT 0"); } catch (e) { /* ya existe */ }
try { db.exec("ALTER TABLE matches ADD COLUMN rem INTEGER DEFAULT 0"); } catch (e) { /* ya existe */ }
const isOwner = id => (!!E.OWNER_ID && id === E.OWNER_ID) || (!!guild && id === guild.ownerId);
const isAdminM = m => isOwner(m.id) || (!!E.ADMIN_ROLE_ID && m.roles.cache.has(E.ADMIN_ROLE_ID));
const guard = ok => async (req, res, next) => {
  if (!req.session.uid) { logSec(req, "Sin sesión en zona de administración", req.method + " " + req.originalUrl); return res.status(401).json({ e: "login" }); }
  try {
    const m = await fm(req.session.uid);
    if (!ok(m)) { logSec(req, "Intento de acceso sin permiso", req.method + " " + req.originalUrl, 2); return res.status(403).json({ e: "Sin permiso." }); }
    req.m = m; next();
  }
  catch { res.status(403).json({ e: "Sin permiso." }); }
};
const admin = guard(isAdminM), owner = guard(m => isOwner(m.id));

// Sesión: qué puede ver cada persona (la web solo muestra pestañas según esto; la API lo vuelve a comprobar)
app.get("/api/session", h(async (req, res) => {
  if (!req.session.uid) return res.json({ logged: false });
  let m; try { m = await fm(req.session.uid); } catch { return res.json({ logged: true, user: null }); }
  const t = teamOf(m), dtOk = isDT(m) && !!t;
  res.json({ logged: true, user: pv(m), dt: dtOk, team: t ? summary(t) : null, admin: isAdminM(m), owner: isOwner(m.id) });
}));

// Público
app.get("/api/teams", (req, res) => res.json(TEAMS.map(id => ({ id, name: tname(id) }))));
app.get("/api/matches", (req, res) => res.json(db.prepare("SELECT * FROM matches ORDER BY kick").all()
  .map(x => ({ id: x.id, home: tname(x.home), away: tname(x.away), kick: x.kick, hg: x.hg, ag: x.ag }))));
app.get("/api/table", (req, res) => {
  const st = {}; TEAMS.forEach(t => st[t] = { team: tname(t), pj: 0, g: 0, e: 0, p: 0, gf: 0, gc: 0, pts: 0 });
  db.prepare("SELECT * FROM matches WHERE hg IS NOT NULL AND ag IS NOT NULL").all().forEach(m => {
    const a = st[m.home], b = st[m.away]; if (!a || !b) return;
    a.pj++; b.pj++; a.gf += m.hg; a.gc += m.ag; b.gf += m.ag; b.gc += m.hg;
    if (m.hg > m.ag) { a.g++; b.p++; a.pts += 3; }
    else if (m.hg < m.ag) { b.g++; a.p++; b.pts += 3; }
    else { a.e++; b.e++; a.pts++; b.pts++; }
  });
  res.json(Object.values(st).map(r => ({ ...r, dg: r.gf - r.gc }))
    .sort((x, y) => y.pts - x.pts || y.dg - x.dg || y.gf - x.gf || x.team.localeCompare(y.team)));
});

// Administradores: presupuesto y plantilla de cada equipo
app.get("/api/admin/teams", admin, (req, res) => res.json(
  TEAMS.filter(t => db.prepare("SELECT 1 FROM teams WHERE id=?").get(t))
    .map(t => ({ ...summary(t), players: squad(t), max: MAX }))));
app.post("/api/admin/teams/:id/budget", admin, h(async (req, res) => {
  const t = req.params.id;
  if (!TEAMS.includes(t) || !db.prepare("SELECT 1 FROM teams WHERE id=?").get(t)) throw fail("Equipo no encontrado.");
  const a = Math.floor(+req.body.amount);
  if (!(a >= 1 && a <= 1e12)) throw fail("Escribe una cantidad válida.");
  const sign = req.body.op === "sub" ? -1 : 1, nb = budget(t) + sign * a;
  if (nb < 0) throw fail("El presupuesto no puede quedar en negativo. Ahora tiene " + money(budget(t)) + ".");
  db.prepare("UPDATE teams SET budget=? WHERE id=?").run(nb, t);
  notice(t, sign > 0
    ? `💰 La administración añadió ${money(a)} a tu presupuesto. Nuevo presupuesto: ${money(nb)}.`
    : `📉 La administración quitó ${money(a)} de tu presupuesto. Nuevo presupuesto: ${money(nb)}.`, sign < 0 ? 1 : 0);
  res.json({ ok: true, budget: nb });
}));

// Administradores de partidos
app.post("/api/matches", admin, h(async (req, res) => {
  const { home, away, kick } = req.body;
  if (!TEAMS.includes(home) || !TEAMS.includes(away) || home === away) throw fail("Elige dos equipos distintos.");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(kick || "")) throw fail("Elige fecha y hora.");
  const r = db.prepare("INSERT INTO matches(home,away,kick) VALUES(?,?,?)").run(home, away, kick);
  if (String(kick).slice(0, 10) === todayTZ()) db.prepare("UPDATE matches SET dia=1 WHERE id=?").run(r.lastInsertRowid);
  matchScheduled({ home, away, kick });
  res.json({ ok: true });
}));
app.post("/api/matches/:id/result", admin, h(async (req, res) => {
  if (req.body.hg === "" || req.body.ag === "" || req.body.hg == null || req.body.ag == null) throw fail("Escribe los dos goles.");
  const hg = Math.floor(+req.body.hg), ag = Math.floor(+req.body.ag);
  if (!(hg >= 0 && hg <= 99 && ag >= 0 && ag <= 99)) throw fail("Resultado inválido.");
  if (!db.prepare("UPDATE matches SET hg=?, ag=? WHERE id=?").run(hg, ag, req.params.id).changes) throw fail("Partido no encontrado.");
  const mm = db.prepare("SELECT * FROM matches WHERE id=?").get(req.params.id);
  announceResult(mm);
  res.json({ ok: true });
}));
app.delete("/api/matches/:id", admin, h(async (req, res) => { db.prepare("DELETE FROM matches WHERE id=?").run(req.params.id); res.json({ ok: true }); }));

// Solo el dueño: gestionar quién es administrador (se da/quita el rol de Discord)
const needRole = () => { if (!E.ADMIN_ROLE_ID) throw fail("Falta ADMIN_ROLE_ID en el .env."); };
app.get("/api/admins", owner, (req, res) => res.json(
  [...guild.members.cache.filter(m => !m.user.bot && E.ADMIN_ROLE_ID && m.roles.cache.has(E.ADMIN_ROLE_ID)).values()].map(pv)));
app.get("/api/members", owner, (req, res) => {
  const q = String(req.query.q || "").toLowerCase(); if (q.length < 2) return res.json([]);
  res.json([...guild.members.cache.filter(m => !m.user.bot && m.displayName.toLowerCase().includes(q)).values()].slice(0, 15).map(pv));
});
app.post("/api/admins", owner, h(async (req, res) => {
  needRole(); const m = await guild.members.fetch(String(req.body.userId));
  await m.roles.add(E.ADMIN_ROLE_ID); res.json({ ok: true });
}));
app.delete("/api/admins/:id", owner, h(async (req, res) => {
  needRole(); const m = await guild.members.fetch(req.params.id);
  await m.roles.remove(E.ADMIN_ROLE_ID); res.json({ ok: true });
}));

app.post("/api/budget", owner, h(async (req, res) => {
  const a = Math.floor(+req.body.amount);
  if (!(a >= 0 && a <= 1e12)) throw fail("Cantidad inválida.");
  db.prepare("UPDATE teams SET budget=?").run(a);
  res.json({ ok: true });
}));

app.get("/api/security", owner, (req, res) => res.json({
  rows: db.prepare("SELECT * FROM security_log ORDER BY id DESC LIMIT 100").all().map(r => ({
    id: r.id, ts: r.ts, ip: r.ip, kind: r.kind, detail: r.detail,
    user: r.user_id ? { id: r.user_id, name: (guild.members.cache.get(r.user_id) || {}).displayName || "" } : null })),
  blocked: [...blocked.values()].filter(u => u > Date.now()).length
}));
app.delete("/api/security", owner, h(async (req, res) => { db.prepare("DELETE FROM security_log").run(); res.json({ ok: true }); }));

// Reiniciar la liga: borra partidos, ofertas y avisos, y devuelve el presupuesto inicial a todos los equipos
app.post("/api/reset", owner, h(async (req, res) => {
  if (req.body.confirm !== "REINICIAR") throw fail("Escribe REINICIAR para confirmar.");
  const b = +E.START_BUDGET || 15000000;
  db.transaction(() => {
    db.prepare("DELETE FROM offers").run();
    db.prepare("DELETE FROM notices").run();
    db.prepare("DELETE FROM matches").run();
    db.prepare("UPDATE teams SET budget=?").run(b);
    db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('offers','notices','matches')").run();
  })();
  res.json({ ok: true });
}));

app.use((err, req, res, next) => {
  if (err && (err.type === "entity.parse.failed" || err.status === 400 || err.status === 413)) {
    logSec(req, "Solicitud malformada", req.method + " " + req.path);
    return res.status(400).json({ e: "Solicitud inválida." });
  }
  console.error(err);
  res.status(500).json({ e: "Error del servidor" });
});

// ---------- Bot: comandos, anuncios, mensajes privados y recordatorios ----------
const TZ = E.TIMEZONE || "America/Mexico_City";
// Paleta de colores para los equipos nuevos: [nombre con emoji, color hexadecimal]
const COLORS = [
  ["🔴 Rojo", "E74C3C"], ["🟥 Carmesí", "C0392B"], ["🟠 Naranja", "E67E22"], ["🧡 Naranja oscuro", "D35400"],
  ["🟡 Amarillo", "F1C40F"], ["🟨 Dorado", "D4AF37"], ["🟢 Verde", "2ECC71"], ["🟩 Verde oscuro", "1E8449"],
  ["🍏 Lima", "A3E635"], ["🌿 Turquesa", "1ABC9C"], ["🩵 Celeste", "00BFFF"], ["🔵 Azul", "3498DB"],
  ["🟦 Azul rey", "1F4FD8"], ["💙 Azul marino", "1B2A6B"], ["🟣 Morado", "9B59B6"], ["💜 Violeta", "6C3BD1"],
  ["💗 Fucsia", "E91E8C"], ["🩷 Rosa", "FF69B4"], ["🍑 Coral", "FF7F50"], ["🟤 Café", "8B5A2B"],
  ["⚫ Negro", "1C1C1C"], ["⚪ Blanco", "F2F3F5"], ["🩶 Gris", "95A5A6"], ["🥈 Plata", "C0C0C0"]
];
function kickMs(k) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(k || ""); if (!m) return NaN;
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const f = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(new Date(asUtc)).map(x => [x.type, x.value]));
  const seen = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return asUtc - (seen - asUtc);
}
async function announce(payload, fb, which) {
  const id = which === "transfer" ? E.TRANSFERS_CHANNEL_ID
    : which === "bajas" ? (E.BAJAS_CHANNEL_ID || E.TRANSFERS_CHANNEL_ID)
    : which === "table" ? E.TABLE_CHANNEL_ID
    : which === "results" ? (E.RESULTS_CHANNEL_ID || E.ANNOUNCE_CHANNEL_ID)
    : (E.ANNOUNCE_CHANNEL_ID || E.RESULTS_CHANNEL_ID);
  if (!id) { if (guild) console.error("anuncio: falta el canal para", which || "avisos de partidos"); return; }
  if (!guild) return;
  let ch; try { ch = await guild.channels.fetch(id); } catch (e) { return console.error("anuncio:", e.message); }
  if (!ch || !ch.isTextBased()) return;
  try { await ch.send(payload); }
  catch (e) { console.error("anuncio:", e.message); if (fb) ch.send({ content: fb, allowedMentions: { parse: [] } }).catch(() => {}); }
}
function dmDTs(teamId, text, noLink) {
  if (!guild) return;
  guild.members.cache.filter(m => !m.user.bot && isDT(m) && m.roles.cache.has(teamId))
    .forEach(m => m.send(noLink ? text : text + "\n" + E.BASE_URL).catch(() => {}));
}
function computeTable() {
  const st = {}; TEAMS.forEach(t => st[t] = { team: tname(t), pj: 0, g: 0, e: 0, p: 0, gf: 0, gc: 0, pts: 0 });
  db.prepare("SELECT * FROM matches WHERE hg IS NOT NULL AND ag IS NOT NULL").all().forEach(m => {
    const a = st[m.home], b = st[m.away]; if (!a || !b) return;
    a.pj++; b.pj++; a.gf += m.hg; a.gc += m.ag; b.gf += m.ag; b.gc += m.hg;
    if (m.hg > m.ag) { a.g++; b.p++; a.pts += 3; } else if (m.hg < m.ag) { b.g++; a.p++; b.pts += 3; } else { a.e++; b.e++; a.pts++; b.pts++; }
  });
  return Object.values(st).map(r => ({ ...r, dg: r.gf - r.gc }))
    .sort((x, y) => y.pts - x.pts || y.dg - x.dg || y.gf - x.gf || x.team.localeCompare(y.team));
}
const ts = k => Math.floor(kickMs(k) / 1000);
function todayTZ() { return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date()); }
function hourTZ() { return +new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(new Date()); }
function teamColor(t, d) { return (guild.roles.cache.get(t) || {}).color || d || 0x1E9E57; }
function pings(m) { return `<@&${m.home}> <@&${m.away}>`; }
function cleanText(t) {
  return String(t || "")
    .replace(/@(everyone|here)/gi, "@​$1")
    .replace(/<@!?\d+>/g, "")
    .replace(/<#\d+>/g, "")
    .replace(/<@&(\d+)>/g, (m, id) => TEAMS.includes(id) ? m : "")
    .replace(/\s+/g, " ").trim().slice(0, 200);
}
function transferEmbed(p, toTeam, fromTeam, price, by) {
  const f = [
    { name: "👤 Jugador", value: `<@${p.id}>`, inline: true },
    { name: "🏟️ Nuevo equipo", value: `<@&${toTeam}>`, inline: true },
    { name: "📤 Viene de", value: fromTeam ? `<@&${fromTeam}>` : "Agente libre", inline: true },
    { name: "👥 Plantilla", value: `**${sq(toTeam)}**`, inline: true }];
  if (price) f.push({ name: "💰 Total de la transferencia", value: `**${money(price)}**` });
  if (by) f.push({ name: "🧑‍💼 Registrado por", value: `<@${by}>`, inline: true });
  return new EmbedBuilder().setColor(teamColor(toTeam))
    .setTitle(price ? "🔁 ¡TRASPASO CONFIRMADO!" : "✍️ ¡FICHAJE OFICIAL!")
    .setDescription(`## ${p.displayName}\nya es nuevo jugador de **${tname(toTeam)}**`)
    .setThumbnail(p.displayAvatarURL({ size: 256 }))
    .addFields(f)
    .setFooter({ text: "Elite Football League · Mercado de fichajes" }).setTimestamp();
}
function transferText(p, toTeam, fromTeam, price) {
  return `🔁 **${price ? "Traspaso confirmado" : "Fichaje oficial"}**: **${p.displayName}** pasa de **${fromTeam ? tname(fromTeam) : "agente libre"}** a **${tname(toTeam)}**${price ? " por **" + money(price) + "**" : ""}. 👥 Plantilla: **${sq(toTeam)}**`;
}
function formalDM(mine, rival, m, cuando) {
  dmDTs(mine, `Estimado director técnico de **${tname(mine)}**:\n\n${cuando}, su equipo disputará un partido contra **${tname(rival)}** el <t:${ts(m.kick)}:F> (<t:${ts(m.kick)}:R>).\n\nLe solicitamos amablemente presentarse con su plantilla a la hora indicada.\n\nAtentamente,\nLa organización de Elite Football League`, true);
}
function matchScheduled(m) {
  const emb = new EmbedBuilder().setColor(0x1E9E57).setTitle("📅 ¡NUEVO PARTIDO PROGRAMADO!")
    .setDescription(`## ${tname(m.home)}  🆚  ${tname(m.away)}`)
    .addFields(
      { name: "🗓️ Fecha y hora", value: `<t:${ts(m.kick)}:F>` },
      { name: "⏳ Falta", value: `<t:${ts(m.kick)}:R>`, inline: true },
      { name: "🏠 Local", value: tname(m.home), inline: true },
      { name: "🚌 Visitante", value: tname(m.away), inline: true })
    .setFooter({ text: "Elite Football League · Calendario" }).setTimestamp();
  announce({ content: `📣 ${pings(m)}`, embeds: [emb], allowedMentions: { roles: [m.home, m.away] } },
    `📅 **Nuevo partido**: ${tname(m.home)} vs ${tname(m.away)} — <t:${ts(m.kick)}:F>`);
  formalDM(m.home, m.away, m, "Por medio del presente le informamos que");
  formalDM(m.away, m.home, m, "Por medio del presente le informamos que");
}
function matchDay(m) {
  const emb = new EmbedBuilder().setColor(0xE8A93A).setTitle("🔥 ¡HOY ES DÍA DE PARTIDO!")
    .setDescription(`## ${tname(m.home)}  🆚  ${tname(m.away)}`)
    .addFields({ name: "⏰ Hora", value: `<t:${ts(m.kick)}:t>`, inline: true }, { name: "⏳ Empieza", value: `<t:${ts(m.kick)}:R>`, inline: true })
    .setFooter({ text: "Elite Football League · Día de partido" }).setTimestamp();
  announce({ content: `🔔 ${pings(m)} ¡Hoy se juega!`, embeds: [emb], allowedMentions: { roles: [m.home, m.away] } },
    `🔥 **Hoy es día de partido**: ${tname(m.home)} vs ${tname(m.away)} — <t:${ts(m.kick)}:t>`);
  formalDM(m.home, m.away, m, "Le recordamos cordialmente que hoy");
  formalDM(m.away, m.home, m, "Le recordamos cordialmente que hoy");
}
function matchSoon(m) {
  const emb = new EmbedBuilder().setColor(0xD6453D).setTitle("⏰ ¡EMPIEZA EN MENOS DE 1 HORA!")
    .setDescription(`## ${tname(m.home)}  🆚  ${tname(m.away)}`)
    .addFields({ name: "⏳ Comienza", value: `<t:${ts(m.kick)}:R>`, inline: true }, { name: "⏰ Hora", value: `<t:${ts(m.kick)}:t>`, inline: true })
    .setFooter({ text: "Elite Football League · Recordatorio" }).setTimestamp();
  announce({ content: `⏰ ${pings(m)}`, embeds: [emb], allowedMentions: { roles: [m.home, m.away] } },
    `⏰ **Recordatorio**: ${tname(m.home)} vs ${tname(m.away)} empieza <t:${ts(m.kick)}:R>.`);
}
async function announceResult(m) {
  const w = m.hg > m.ag ? m.home : m.hg < m.ag ? m.away : null;
  const emb = new EmbedBuilder().setColor(w ? teamColor(w, 0xF1C40F) : 0xF1C40F)
    .setTitle("⚽ ¡RESULTADO FINAL!")
    .setDescription(`## ${tname(m.home)}  ${m.hg} – ${m.ag}  ${tname(m.away)}`)
    .addFields({ name: "🏆 Resultado", value: w ? `Gana **${tname(w)}**` : "Empate 🤝", inline: true })
    .setFooter({ text: "Elite Football League · Resultados" }).setTimestamp();
  await announce({ embeds: [emb], allowedMentions: { parse: [] } }, `⚽ **Resultado**: ${tname(m.home)} **${m.hg} – ${m.ag}** ${tname(m.away)}`, "results");
  await announceTable();
}
function tableText() {
  const pad = (v, n) => String(v).slice(0, n).padEnd(n), num = (v, n) => String(v).padStart(n);
  const lines = computeTable().map((r, i) => String(i + 1).padEnd(3) + pad(r.team, 15) + num(r.pj, 3) + num(r.g, 3) + num(r.e, 3) + num(r.p, 3) + num(r.dg, 4) + num(r.pts, 4));
  return "```\n#  " + pad("Equipo", 15) + " PJ  G  E  P  DG Pts\n" + lines.join("\n") + "\n```";
}
function tableEmbed() {
  return new EmbedBuilder().setColor(0xF1C40F).setTitle("🏆 TABLA DE POSICIONES")
    .setDescription(tableText())
    .setFooter({ text: "Elite Football League · Tabla actualizada" }).setTimestamp();
}
async function announceTable() {
  await announce({ embeds: [tableEmbed()], allowedMentions: { parse: [] } }, "🏆 **Tabla actualizada**\n" + tableText(), "table");
}
// ---------- ⭐ Calificaciones del staff ----------
// Las calificaciones se guardan en SQLite y también en la copia externa (Postgres), como los demás datos
db.exec(`
CREATE TABLE IF NOT EXISTS staff_ratings(id INTEGER PRIMARY KEY AUTOINCREMENT, staff_id TEXT, rater_id TEXT, stars INTEGER, comment TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS staff_settings(k TEXT PRIMARY KEY, v TEXT);
`);
const SR_GOLD = 0xF1C40F, SR_WAIT = 864e5; // 24 horas entre calificaciones al mismo staff
const SR_FOOT = { text: "Elite Football League · Calificaciones del staff" };
// Staff = quien tenga alguno de los roles de STAFF_ROLE_IDS (también acepta IDs de usuario, como el del dueño)
const STAFF_IDS = (E.STAFF_ROLE_IDS || "").split(",").map(s => s.trim()).filter(Boolean);
const isStaffM = m => !!m && !m.user.bot && STAFF_IDS.some(x => m.id === x || m.roles.cache.has(x));
const staffList = () => [...guild.members.cache.filter(isStaffM).values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
const srStars = v => { const f = Math.max(0, Math.min(5, Math.round(v))); return "★".repeat(f) + "☆".repeat(5 - f); };
const srColor = v => v >= 4 ? 0x1E9E57 : v >= 3 ? 0xF1C40F : 0xD6453D;
const srRank = (avg, n) => !n ? "🆕 Nuevo" : avg >= 4.8 ? "💎 Leyenda" : avg >= 4.5 ? "🏆 Élite" : avg >= 4 ? "⭐ Destacado" : avg >= 3 ? "👍 Correcto" : "⚠️ En mejora";
const srVerdict = ["", "Mala experiencia", "Puede mejorar", "Atención correcta", "Muy buena atención", "¡Atención excelente!"];
const srPlural = n => `${n} reseña${n === 1 ? "" : "s"}`;
const srQuote = (t, n = 200) => "> " + (t.length > n ? t.slice(0, n - 1) + "…" : t);
function srStats(id) {
  const r = db.prepare(`SELECT COUNT(*) n, COALESCE(AVG(stars),0) avg, SUM(stars=5) s5, SUM(stars=4) s4, SUM(stars=3) s3,
    SUM(stars=2) s2, SUM(stars=1) s1, SUM(created > ?) month FROM staff_ratings WHERE staff_id=?`).get(Date.now() - 30 * SR_WAIT, id);
  return { n: r.n, avg: r.avg, month: r.month || 0, by: { 5: r.s5 || 0, 4: r.s4 || 0, 3: r.s3 || 0, 2: r.s2 || 0, 1: r.s1 || 0 } };
}
const srLine = s => s.n ? `${srStars(s.avg)} **${s.avg.toFixed(1)}** / 5 · ${srPlural(s.n)}` : "Sin calificaciones todavía";
function srBars(s) {
  return [5, 4, 3, 2, 1].map(k => {
    const c = s.by[k], p = s.n ? c / s.n : 0, f = Math.round(p * 10);
    return `\`${k}★ ${"█".repeat(f)}${"░".repeat(10 - f)} ${String(Math.round(p * 100)).padStart(3)}%\` · ${c}`;
  }).join("\n");
}
// Devuelve un aviso si esa persona ya calificó a ese staff en las últimas 24 horas
function srWait(staffId, raterId) {
  const r = db.prepare("SELECT created FROM staff_ratings WHERE staff_id=? AND rater_id=? ORDER BY created DESC LIMIT 1").get(staffId, raterId);
  if (!r || Date.now() - r.created >= SR_WAIT) return null;
  return `⏳ Ya calificaste a <@${staffId}> hace poco. Podrás volver a calificarlo <t:${Math.floor((r.created + SR_WAIT) / 1000)}:R>.`;
}
// Ranking: promedio ajustado por número de reseñas (1 sola reseña de 5⭐ no gana a 30 reseñas de 4.9⭐)
function srRanking() {
  return db.prepare("SELECT staff_id, COUNT(*) n, AVG(stars) avg, SUM(stars) sum FROM staff_ratings GROUP BY staff_id").all()
    .map(r => ({ ...r, score: (r.sum + 3 * 3.5) / (r.n + 3) }))
    .sort((a, b) => b.score - a.score || b.n - a.n);
}
const srStyles = [0, ButtonStyle.Danger, ButtonStyle.Secondary, ButtonStyle.Secondary, ButtonStyle.Primary, ButtonStyle.Success];
const srStarRow = staffId => new ActionRowBuilder().addComponents([1, 2, 3, 4, 5].map(n =>
  new ButtonBuilder().setCustomId(`sr_star:${staffId}:${n}`).setLabel(String(n)).setEmoji("⭐").setStyle(srStyles[n])));
const srDoneRow = n => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId("sr_done").setLabel(`Calificación enviada · ${n}/5`).setEmoji("✅").setStyle(ButtonStyle.Success).setDisabled(true));
function srPicker(me, note) {
  const list = staffList().filter(m => m.id !== me);
  const emb = new EmbedBuilder().setColor(SR_GOLD).setTitle("🔎 ¿A quién quieres calificar?").setFooter(SR_FOOT)
    .setDescription([note,
      list.length ? "Elige al miembro del staff en el menú de abajo 👇" : "Ahora mismo no hay otros miembros del staff para calificar.",
      list.length > 25 ? "_Se muestran 25. Para calificar a otra persona usa `/calificar-staff`._" : null
    ].filter(Boolean).join("\n\n"));
  if (!list.length) return { embeds: [emb], components: [] };
  const menu = new StringSelectMenuBuilder().setCustomId("sr_pick").setPlaceholder("🛡️ Elige a un miembro del staff…")
    .addOptions(list.slice(0, 25).map(m => {
      const s = srStats(m.id);
      return { label: m.displayName.slice(0, 100), value: m.id, emoji: { name: srRank(s.avg, s.n).split(" ")[0] },
        description: (s.n ? `${srStars(s.avg)} ${s.avg.toFixed(1)} · ${srPlural(s.n)}` : "Sin calificaciones todavía").slice(0, 100) };
    }));
  return { embeds: [emb], components: [new ActionRowBuilder().addComponents(menu)] };
}
function srPrompt(m) {
  const s = srStats(m.id);
  const emb = new EmbedBuilder().setColor(SR_GOLD).setTitle(`⭐ Califica a ${m.displayName}`)
    .setThumbnail(m.displayAvatarURL({ size: 256 }))
    .setDescription(`¿Cómo fue tu experiencia con <@${m.id}>?\nToca una estrella para calificar 👇\n\n**1** Mala · **2** Regular · **3** Bien · **4** Muy buena · **5** Excelente`)
    .addFields({ name: "📊 Promedio actual", value: srLine(s), inline: true }, { name: "🏅 Rango", value: srRank(s.avg, s.n), inline: true })
    .setFooter(SR_FOOT);
  return { embeds: [emb], components: [srStarRow(m.id)] };
}
function srProfile(m, user) {
  const s = srStats(user.id), pos = srRanking().findIndex(r => r.staff_id === user.id) + 1;
  const emb = new EmbedBuilder().setColor(s.n ? srColor(s.avg) : SR_GOLD)
    .setAuthor({ name: "Perfil de staff · Elite Football League", iconURL: guild.iconURL() || undefined })
    .setTitle(`🛡️ ${m ? m.displayName : user.username}`)
    .setThumbnail((m || user).displayAvatarURL({ size: 256 }))
    .setFooter(SR_FOOT).setTimestamp();
  const note = isStaffM(m) ? "" : "\n\nℹ️ _No forma parte del staff actualmente._";
  if (!s.n) return emb.setDescription(`🆕 **Sin calificaciones todavía**\n¡Sé el primero con \`/calificar-staff\`! ⭐${note}`);
  emb.setDescription(`## ${srStars(s.avg)}  ${s.avg.toFixed(1)} / 5\n**${srRank(s.avg, s.n)}**${note}`)
    .addFields(
      { name: "📊 Reseñas", value: `**${s.n}**`, inline: true },
      { name: "📅 Últimos 30 días", value: `**${s.month}**`, inline: true },
      { name: "🏆 Posición", value: pos ? `**#${pos}**` : "—", inline: true },
      { name: "📈 Distribución", value: srBars(s) });
  const c = db.prepare("SELECT stars, comment, created FROM staff_ratings WHERE staff_id=? AND comment IS NOT NULL AND comment<>'' ORDER BY created DESC LIMIT 3").all(user.id);
  if (c.length) emb.addFields({ name: "💬 Últimos comentarios",
    value: c.map(r => `${srQuote(r.comment, 160)}\n${"⭐".repeat(r.stars)} · <t:${Math.floor(r.created / 1000)}:R>`).join("\n\n").slice(0, 1024) });
  return emb;
}
function srRankingEmbed() {
  const top = srRanking().slice(0, 10), medal = ["🥇", "🥈", "🥉"];
  const emb = new EmbedBuilder().setColor(SR_GOLD).setTitle("🏆 RANKING DEL STAFF")
    .setFooter({ text: "Elite Football League · Ordenado por promedio y número de reseñas" }).setTimestamp();
  const icon = guild.iconURL({ size: 256 }); if (icon) emb.setThumbnail(icon);
  if (!top.length) return emb.setDescription("Aún no hay calificaciones.\n¡Usa `/calificar-staff` para ser el primero! ⭐");
  return emb.setDescription(top.map((r, k) =>
    `${medal[k] || `\`#${k + 1}\``} <@${r.staff_id}>\n┗ ${srStars(r.avg)} **${r.avg.toFixed(1)}** · ${srPlural(r.n)} · ${srRank(r.avg, r.n)}`).join("\n\n"));
}
function srPanel() {
  const emb = new EmbedBuilder().setColor(SR_GOLD).setTitle("⭐ CALIFICA A NUESTRO STAFF")
    .setDescription("¿Te atendió alguien del staff? ¡Cuéntanos cómo fue tu experiencia!\n\nTu calificación nos ayuda a reconocer al mejor staff y a mejorar cada día. 💛")
    .addFields(
      { name: "1️⃣ Elige", value: "Toca **Calificar staff** y elige a la persona.", inline: true },
      { name: "2️⃣ Califica", value: "Dale de **1 a 5** estrellas ⭐", inline: true },
      { name: "3️⃣ Comenta", value: "Deja un comentario (opcional).", inline: true },
      { name: "🏅 Rangos", value: "💎 Leyenda **4.8+** · 🏆 Élite **4.5+** · ⭐ Destacado **4.0+** · 👍 Correcto **3.0+** · ⚠️ En mejora" })
    .setFooter({ text: "Elite Football League · 1 calificación por persona del staff cada 24 h" });
  const icon = guild.iconURL({ size: 256 }); if (icon) emb.setThumbnail(icon);
  return { embeds: [emb], allowedMentions: { parse: [] }, components: [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("sr_open").setLabel("Calificar staff").setEmoji("⭐").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("sr_rank").setLabel("Ver ranking").setEmoji("🏆").setStyle(ButtonStyle.Secondary))] };
}
async function srLog(staff, rater, stars, comment, s) {
  const id = (db.prepare("SELECT v FROM staff_settings WHERE k='log_channel'").get() || {}).v || E.STAFF_RATINGS_CHANNEL_ID;
  if (!id) return;
  const ch = await guild.channels.fetch(id).catch(() => null);
  if (!ch || !ch.isTextBased()) return;
  const emb = new EmbedBuilder().setColor(srColor(stars))
    .setAuthor({ name: `${rater.displayName} calificó al staff`, iconURL: rater.displayAvatarURL({ size: 64 }) })
    .setTitle("⭐ NUEVA CALIFICACIÓN")
    .setThumbnail(staff.displayAvatarURL({ size: 256 }))
    .setDescription(`## ${"⭐".repeat(stars)}\n**${stars}/5** — ${srVerdict[stars]}`)
    .addFields(
      { name: "🛡️ Staff", value: `<@${staff.id}>`, inline: true },
      { name: "👤 Calificado por", value: `<@${rater.id}>`, inline: true },
      { name: "🏅 Rango", value: srRank(s.avg, s.n), inline: true },
      { name: "💬 Comentario", value: comment ? srQuote(comment) : "_Sin comentario_" },
      { name: "📊 Nuevo promedio", value: srLine(s) })
    .setFooter(SR_FOOT).setTimestamp();
  await ch.send({ embeds: [emb], allowedMentions: { parse: [] } });
}
// Guarda una calificación, la publica en el canal de calificaciones y devuelve el mensaje de agradecimiento
function srSave(staff, rater, stars, comment) {
  db.prepare("INSERT INTO staff_ratings(staff_id,rater_id,stars,comment,created) VALUES(?,?,?,?,?)").run(staff.id, rater.id, stars, comment, Date.now());
  saveSoon();
  const s = srStats(staff.id);
  srLog(staff, rater, stars, comment, s).catch(e => console.error("calificaciones (canal):", e.message));
  return new EmbedBuilder().setColor(srColor(stars)).setTitle("💛 ¡Gracias por tu calificación!")
    .setThumbnail(staff.displayAvatarURL({ size: 256 }))
    .setDescription([`Calificaste a **${staff.displayName}** con:`, `## ${"⭐".repeat(stars)}`, `**${stars}/5** — ${srVerdict[stars]}`,
      comment ? srQuote(comment) : null, "", "Tu opinión ayuda a mejorar el staff de la liga."].filter(x => x !== null).join("\n"))
    .addFields({ name: "📊 Su promedio ahora", value: srLine(s), inline: true }, { name: "🏅 Rango", value: srRank(s.avg, s.n), inline: true })
    .setFooter(SR_FOOT).setTimestamp();
}
// Botones, menú y formulario del sistema de calificaciones (todos usan IDs que empiezan por "sr_")
async function staffInteraction(i) {
  try {
    if (!guild) return void await i.reply({ content: "El bot se está iniciando, prueba en unos segundos.", flags: 64 });
    const id = i.customId;
    if (id === "sr_open") return void await i.reply({ ...srPicker(i.user.id), flags: 64 });
    if (id === "sr_rank") return void await i.reply({ embeds: [srRankingEmbed()], allowedMentions: { parse: [] }, flags: 64 });
    if (id === "sr_pick") {
      const m = guild.members.cache.get(i.values[0]) || await fm(i.values[0]).catch(() => null);
      if (!isStaffM(m) || m.id === i.user.id) return void await i.update(srPicker(i.user.id, "⚠️ Esa persona no se puede calificar. Elige a otro miembro del staff."));
      const w = srWait(m.id, i.user.id);
      return void await i.update(w ? srPicker(i.user.id, w) : srPrompt(m));
    }
    const [kind, staffId, n] = id.split(":"), stars = +n;
    if (!/^\d+$/.test(staffId || "") || !(stars >= 1 && stars <= 5)) return;
    if (staffId === i.user.id) return void await i.reply({ content: "😅 No puedes calificarte a ti mismo.", flags: 64 });
    if (kind === "sr_star") {
      const w = srWait(staffId, i.user.id);
      if (w) return void await i.reply({ content: w, flags: 64, allowedMentions: { parse: [] } });
      const m = guild.members.cache.get(staffId);
      return void await i.showModal(new ModalBuilder().setCustomId(`sr_modal:${staffId}:${stars}`)
        .setTitle([...`${"⭐".repeat(stars)} ${m ? m.displayName : "Staff"}`].slice(0, 45).join(""))
        .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("comment")
          .setLabel("Comentario (opcional)").setPlaceholder("¿Qué tal fue la atención? Cuéntanos en pocas palabras…")
          .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(200))));
    }
    if (kind === "sr_modal" && i.isModalSubmit()) {
      const fromMsg = i.isFromMessage();
      if (fromMsg) await i.deferUpdate(); else await i.deferReply({ flags: 64 });
      const tell = content => fromMsg ? i.followUp({ content, flags: 64, allowedMentions: { parse: [] } }) : i.editReply({ content, allowedMentions: { parse: [] } });
      const staff = await fm(staffId).catch(() => null);
      if (!isStaffM(staff)) return void await tell("⚠️ Esa persona ya no forma parte del staff.");
      const w = srWait(staffId, i.user.id);
      if (w) return void await tell(w);
      const comment = cleanText(i.fields.getTextInputValue("comment")) || null;
      const thanks = srSave(staff, i.member || await fm(i.user.id), stars, comment);
      return void await i.editReply({ embeds: [thanks], components: fromMsg ? [srDoneRow(stars)] : [] });
    }
  } catch (e) {
    console.error("calificaciones:", e);
    const msg = "Ocurrió un error con la calificación: " + clip(e && e.message, 150);
    if (i.deferred || i.replied) i.followUp({ content: msg, flags: 64 }).catch(() => {}); else i.reply({ content: msg, flags: 64 }).catch(() => {});
  }
}
// ---------- 🗑️ Eliminar equipos (del bot y de la web) ----------
// Lista de equipos eliminados: así no vuelven a aparecer al reiniciar (aunque sigan en TEAM_ROLE_IDS)
db.exec(`CREATE TABLE IF NOT EXISTS removed_teams(id TEXT PRIMARY KEY);`);
// Quita un equipo de la liga y de la web: su presupuesto, partidos, ofertas y avisos
function removeTeam(id, label) {
  const k = TEAMS.indexOf(id); if (k > -1) TEAMS.splice(k, 1);
  const tn = label || tname(id);
  db.transaction(() => {
    db.prepare("INSERT OR IGNORE INTO removed_teams(id) VALUES(?)").run(id);
    // Avisar al otro equipo de las ofertas abiertas que se cancelan
    db.prepare("SELECT * FROM offers WHERE (from_team=? OR to_team=?) AND status IN ('pend','ctr')").all(id, id).forEach(o => {
      const other = o.from_team === id ? o.to_team : o.from_team;
      if (TEAMS.includes(other)) notice(other, `La oferta por ${name(o)} se canceló: ${tn} fue eliminado de la liga.`, 1);
    });
    db.prepare("DELETE FROM offers WHERE from_team=? OR to_team=?").run(id, id);
    db.prepare("DELETE FROM matches WHERE home=? OR away=?").run(id, id);
    db.prepare("DELETE FROM notices WHERE team_id=?").run(id);
    db.prepare("DELETE FROM teams WHERE id=?").run(id);
  })();
  saveSoon();
}
// Al arrancar: quita los equipos eliminados y los que ya no tienen rol en Discord (los que salían como números en la web)
function pruneTeams() {
  const removed = new Set(db.prepare("SELECT id FROM removed_teams").all().map(r => r.id));
  const gone = TEAMS.filter(id => removed.has(id) || !guild.roles.cache.has(id));
  gone.forEach(id => removeTeam(id, id));
  if (gone.length) console.log(`Equipos quitados de la liga y de la web (eliminados o sin rol en Discord): ${gone.length}`);
}
// Si se borra el rol de un equipo en Discord, el equipo también desaparece de la web
bot.on("roleDelete", role => {
  if (role.guild.id !== E.GUILD_ID || !TEAMS.includes(role.id)) return;
  removeTeam(role.id, role.name);
  console.log("Rol de equipo borrado en Discord; equipo quitado de la web:", role.name);
  announceTable().catch(e => console.error("tabla:", e.message)); // la tabla del canal se actualiza sin ese equipo
});
// Canales del equipo: los de la categoría de equipos donde el rol tiene permisos propios
function teamChannels(id) {
  if (!E.TEAM_CATEGORY_ID) return [];
  return [...guild.channels.cache.filter(c => c.parentId === E.TEAM_CATEGORY_ID && c.permissionOverwrites && c.permissionOverwrites.cache.has(id)).values()];
}
function teamDeleteConfirm(id, del) {
  const role = guild.roles.cache.get(id), tn = tname(id), chans = del && role ? teamChannels(id) : [];
  const players = guild.members.cache.filter(m => !m.user.bot && m.roles.cache.has(id)).size;
  const nm = db.prepare("SELECT COUNT(*) n FROM matches WHERE home=? OR away=?").get(id, id).n;
  const no = db.prepare("SELECT COUNT(*) n FROM offers WHERE (from_team=? OR to_team=?) AND status IN ('pend','ctr')").get(id, id).n;
  const row = db.prepare("SELECT budget FROM teams WHERE id=?").get(id);
  const discord = !del ? "Se mantienen el rol y el canal del equipo."
    : !role ? "El rol ya no existe en Discord."
    : "Se borra el rol" + (chans.length ? " y el canal " + chans.map(c => `<#${c.id}>`).join(", ") : "") + ".";
  const emb = new EmbedBuilder().setColor(0xD6453D).setTitle("🗑️ ¿ELIMINAR ESTE EQUIPO?")
    .setDescription(`## ${tn}\nSe quitará de la liga y de la web. **Esto no se puede deshacer.**`)
    .addFields(
      { name: "👥 Jugadores con el rol", value: `**${players}**`, inline: true },
      { name: "📅 Partidos que se borran", value: `**${nm}**`, inline: true },
      { name: "💸 Ofertas que se cancelan", value: `**${no}**`, inline: true },
      { name: "💰 Presupuesto", value: row ? `**${money(row.budget)}**` : "—", inline: true },
      { name: "🏷️ En Discord", value: discord })
    .setFooter({ text: "Elite Football League · Solo administradores" });
  if (role && role.color) emb.setColor(role.color);
  return { embeds: [emb], components: [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`te_del:${id}:${del ? 1 : 0}`).setLabel("Sí, eliminar").setEmoji("🗑️").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("te_no").setLabel("Cancelar").setStyle(ButtonStyle.Secondary))] };
}
// Botones de confirmación de /eliminar-equipo
async function teamButton(i) {
  try {
    if (!guild) return void await i.reply({ content: "El bot se está iniciando, prueba en unos segundos.", flags: 64 });
    if (!isAdminM(await who(i))) return void await i.reply({ content: "Solo los administradores pueden eliminar equipos.", flags: 64 });
    if (i.customId === "te_no") return void await i.update({ content: "👍 Cancelado. No se eliminó nada.", embeds: [], components: [] });
    const [, id, d] = i.customId.split(":");
    if (!TEAMS.includes(id)) return void await i.update({ content: "Ese equipo ya no está en la liga.", embeds: [], components: [] });
    await i.deferUpdate();
    const role = guild.roles.cache.get(id), tn = tname(id), chans = d === "1" && role ? teamChannels(id) : [];
    removeTeam(id, tn);
    const done = [`✅ **${tn}** ya no está en la liga ni en la web.`];
    if (d === "1") {
      for (const c of chans) {
        try { await c.delete("Equipo eliminado de la liga"); done.push(`🗑️ Canal **#${c.name}** borrado.`); }
        catch (e) { done.push(`⚠️ No pude borrar el canal #${c.name}: ${e.code === 50013 ? "al bot le falta el permiso «Gestionar canales»" : clip(e.message, 80)}.`); }
      }
      if (role) {
        try { await role.delete("Equipo eliminado de la liga"); done.push("🗑️ Rol del equipo borrado."); }
        catch (e) { done.push(`⚠️ No pude borrar el rol: ${e.code === 50013 ? "sube el rol del bot por encima de los roles de equipo" : clip(e.message, 80)}.`); }
      }
    }
    announceTable().catch(e => console.error("tabla:", e.message)); // la tabla del canal se actualiza sin ese equipo
    if (role) announce({ embeds: [new EmbedBuilder().setColor(0xD6453D).setTitle("❌ EQUIPO ELIMINADO DE LA LIGA")
      .setDescription(`## ${tn}\nya no forma parte de **Elite Football League**.`)
      .setFooter({ text: "Elite Football League" }).setTimestamp()], allowedMentions: { parse: [] } },
      `❌ **Equipo eliminado**: ${tn} ya no forma parte de la liga.`);
    return void await i.editReply({ content: done.join("\n"), embeds: [], components: [] });
  } catch (e) {
    console.error("eliminar equipo:", e);
    const msg = "Ocurrió un error: " + clip(e && e.message, 150);
    if (i.deferred || i.replied) i.followUp({ content: msg, flags: 64 }).catch(() => {}); else i.reply({ content: msg, flags: 64 }).catch(() => {});
  } finally {
    saveSoon();
  }
}
async function registerCommands() {
  try {
    await bot.application.commands.set([]).catch(() => {}); // quita comandos globales viejos
    await guild.commands.set([
      { name: "tabla", description: "Muestra la tabla de posiciones" },
      { name: "partidos", description: "Muestra los próximos partidos y los últimos resultados" },
      { name: "presupuesto", description: "Muestra el presupuesto de tu equipo" },
      { name: "plantilla", description: "Muestra los jugadores que tiene un equipo en su plantilla", options: [
        { type: 3, name: "equipo", description: "Equipo (si no eliges ninguno, se muestra el tuyo)", required: false, autocomplete: true } ] },
      { name: "fichar", description: "Ficha a un jugador para tu equipo (directores técnicos)", options: [
        { type: 6, name: "jugador", description: "Jugador que se une al equipo", required: true },
        { type: 3, name: "equipo", description: "Equipo (elige de la lista)", required: true, autocomplete: true } ] },
      { name: "baja", description: "Da de baja a un jugador de tu equipo (directores técnicos)", options: [
        { type: 6, name: "jugador", description: "Jugador que sale del equipo", required: true },
        { type: 3, name: "equipo", description: "Equipo del que se da de baja (elige de la lista)", required: true, autocomplete: true },
        { type: 3, name: "motivo", description: "Motivo de la baja", required: true, max_length: 200 } ] },
      { name: "anunciar", description: "Haz que el bot escriba un mensaje (administradores)", options: [
        { type: 3, name: "mensaje", description: "Texto a enviar (usa \\n para saltos de línea)", required: true },
        { type: 7, name: "canal", description: "Canal donde enviarlo", channel_types: [0, 5] } ] },
      { name: "agregar-equipo", description: "Crea un equipo nuevo en la liga y en la web (administradores)", options: [
        { type: 3, name: "nombre", description: "Nombre del equipo", required: true, max_length: 40 },
        { type: 3, name: "emoji", description: "Emoji del equipo (del teclado de emojis)", required: true, max_length: 16 },
        { type: 3, name: "color", description: "Color del equipo (elige de la paleta)", required: true, choices: COLORS.map(c => ({ name: c[0], value: c[1] })) } ] },
      { name: "calificar-staff", description: "Califica a un miembro del staff de 1 a 5 ⭐ en un solo paso", options: [
        { type: 6, name: "staff", description: "Miembro del staff que quieres calificar", required: true },
        { type: 4, name: "estrellas", description: "¿Cuántas estrellas le das?", required: true, choices: [
          { name: "⭐⭐⭐⭐⭐  5 · Excelente", value: 5 }, { name: "⭐⭐⭐⭐  4 · Muy buena", value: 4 }, { name: "⭐⭐⭐  3 · Bien", value: 3 },
          { name: "⭐⭐  2 · Regular", value: 2 }, { name: "⭐  1 · Mala", value: 1 } ] },
        { type: 3, name: "comentario", description: "Comentario sobre la atención (opcional)", required: false, max_length: 200 } ] },
      { name: "perfil-staff", description: "Muestra la tarjeta de calificaciones de un miembro del staff", options: [
        { type: 6, name: "staff", description: "Miembro del staff (si no eliges a nadie, se muestra el tuyo)", required: false } ] },
      { name: "ranking-staff", description: "Muestra el top 10 del staff mejor calificado" },
      { name: "panel-calificaciones", description: "Publica el panel para calificar al staff (administradores)", options: [
        { type: 7, name: "canal", description: "Canal donde publicarlo (si no eliges, este canal)", channel_types: [0, 5] } ] },
      { name: "canal-calificaciones", description: "Elige el canal donde se publica cada calificación (administradores)", options: [
        { type: 7, name: "canal", description: "Canal de calificaciones del staff", required: true, channel_types: [0, 5] } ] },
      { name: "eliminar-equipo", description: "Elimina un equipo de la liga y de la web (administradores)", options: [
        { type: 3, name: "equipo", description: "Equipo que quieres eliminar (elige de la lista)", required: true, autocomplete: true },
        { type: 5, name: "borrar-en-discord", description: "¿Borrar también el rol y el canal del equipo en Discord? (por defecto: sí)", required: false } ] }
    ]);
    console.log("Comandos registrados: /tabla /partidos /presupuesto /plantilla /fichar /baja /anunciar /agregar-equipo /calificar-staff /perfil-staff /ranking-staff /panel-calificaciones /canal-calificaciones /eliminar-equipo");
  } catch (e) { console.error("No se pudieron registrar los comandos. Invita el bot de nuevo con el permiso applications.commands:", e.message); }
}
bot.on("interactionCreate", async i => {
  if (i.isAutocomplete()) {
    try {
      if (!["fichar", "baja", "plantilla", "eliminar-equipo"].includes(i.commandName)) return;
      // Roles actuales de quien escribe (llegan con la interacción): el equipo de un DT nuevo aparece al momento
      const q = String(i.options.getFocused() || "").toLowerCase(), me = await who(i);
      const ids = (i.commandName === "plantilla" || isAdminM(me)) ? TEAMS : [teamOf(me)].filter(Boolean);
      await i.respond(ids.map(id => ({ name: tname(id).slice(0, 100), value: id })).filter(c => c.name.toLowerCase().includes(q)).slice(0, 25));
    } catch (e) { console.error("autocompletar:", e.message); }
    return;
  }
  if ((i.isButton() || i.isStringSelectMenu() || i.isModalSubmit()) && i.customId.startsWith("sr_")) return void await staffInteraction(i);
  if (i.isButton() && (i.customId === "te_no" || i.customId.startsWith("te_del:"))) return void await teamButton(i);
  if (!i.isChatInputCommand()) return;
  try {
    if (i.commandName === "tabla") {
      if (!isAdminM(await who(i))) return void await i.reply({ content: "Solo los administradores pueden usar este comando.", flags: 64 });
      return void await i.reply({ embeds: [tableEmbed()], allowedMentions: { parse: [] } });
    }
    if (i.commandName === "partidos") {
      const all = db.prepare("SELECT * FROM matches ORDER BY kick").all();
      const next = all.filter(m => m.hg == null).slice(0, 5).map(m => `📅 ${tname(m.home)} vs ${tname(m.away)} — <t:${Math.floor(kickMs(m.kick) / 1000)}:f>`);
      const done = all.filter(m => m.hg != null).slice(-5).map(m => `⚽ ${tname(m.home)} **${m.hg} – ${m.ag}** ${tname(m.away)}`);
      return void await i.reply({ content: (next.length ? "**Próximos partidos**\n" + next.join("\n") : "No hay partidos programados.") + (done.length ? "\n\n**Últimos resultados**\n" + done.join("\n") : ""), allowedMentions: { parse: [] } });
    }
    if (i.commandName === "plantilla") {
      const me = await who(i), t = i.options.getString("equipo") || teamOf(me);
      if (!t) return void await i.reply({ content: "No tienes el rol de ningún equipo. Elige un equipo de la lista.", flags: 64 });
      if (!TEAMS.includes(t)) return void await i.reply({ content: "Elige un equipo de la lista de la liga.", flags: 64 });
      const all = [...guild.members.cache.filter(m => !m.user.bot && m.roles.cache.has(t)).values()];
      const players = all.filter(m => !isDT(m)).sort((a, b) => a.displayName.localeCompare(b.displayName));
      const dts = all.filter(m => isDT(m));
      const lista = players.map((m, n) => `${n + 1}. <@${m.id}> — ${m.displayName}`).join("\n");
      const emb = new EmbedBuilder().setColor(teamColor(t)).setTitle(`👥 Plantilla de ${tname(t)}`)
        .setDescription((lista || "Este equipo todavía no tiene jugadores.").slice(0, 4000))
        .addFields(
          { name: "📊 Jugadores", value: `**${players.length}/${MAX}**`, inline: true },
          { name: "🧑‍💼 Director técnico", value: (dts.map(m => `<@${m.id}>`).join(", ") || "—").slice(0, 1000), inline: true })
        .setFooter({ text: "Elite Football League · Plantillas" }).setTimestamp();
      return void await i.reply({ embeds: [emb], allowedMentions: { parse: [] } });
    }
    if (i.commandName === "fichar") {
      const me = await who(i), mt = teamOf(me), adm = isAdminM(me), eqId = i.options.getString("equipo");
      if (!canSign(me) && !adm) return void await i.reply({ content: "No tienes el rol necesario para usar este comando.", flags: 64 });
      if (!TEAMS.includes(eqId)) return void await i.reply({ content: "Elige un equipo de la lista de la liga.", flags: 64 });
      if (!adm && eqId !== mt) return void await i.reply({ content: "Solo puedes fichar para tu propio equipo.", flags: 64 });
      const dest = eqId, p = await fm(i.options.getUser("jugador").id).catch(() => null);
      if (!p || p.user.bot || isDT(p)) return void await i.reply({ content: "Ese usuario no se puede fichar.", flags: 64 });
      const from = teamOf(p);
      if (from === dest) return void await i.reply({ content: "Ese jugador ya está en ese equipo.", flags: 64 });
      const rd = guild.roles.cache.get(dest), rf = from && guild.roles.cache.get(from);
      if ((rd && !rd.editable) || (rf && !rf.editable)) return void await i.reply({ content: "No puedo asignar ese rol: sube el rol del bot por encima de los roles de equipo (Ajustes del servidor → Roles) y revisa que tenga el permiso «Gestionar roles».", flags: 64 });
      await i.deferReply({ flags: 64 });
      if (from) await p.roles.remove(from);
      await p.roles.add(dest);
      db.prepare("SELECT * FROM offers WHERE player_id=? AND status IN ('pend','ctr')").all(p.id).forEach(x => {
        set(x.id, "can");
        notice(x.from_team, `Tu oferta por ${p.displayName} se canceló: fichó por ${tname(dest)}.`, 1);
      });
      const tags = [dest].concat(from ? [from] : []);
      announce({ content: "🎉 " + tags.map(t => `<@&${t}>`).join(" "), embeds: [transferEmbed(p, dest, from, 0, i.user.id)], allowedMentions: { roles: tags } },
        transferText(p, dest, from, 0), "transfer");
      return void await i.editReply({ content: `✅ **${p.displayName}** ahora es de **${tname(dest)}**.\n👥 Plantilla: **${sq(dest)}**` });
    }
    if (i.commandName === "baja") {
      const me = await who(i), mt = teamOf(me), adm = isAdminM(me), eqId = i.options.getString("equipo"), motivo = cleanText(i.options.getString("motivo"));
      if (!canSign(me) && !adm) return void await i.reply({ content: "No tienes el rol necesario para usar este comando.", flags: 64 });
      if (!TEAMS.includes(eqId)) return void await i.reply({ content: "Elige un equipo de la lista de la liga.", flags: 64 });
      if (!adm && eqId !== mt) return void await i.reply({ content: "Solo puedes dar de baja a jugadores de tu propio equipo.", flags: 64 });
      if (!motivo) return void await i.reply({ content: "Escribe el motivo de la baja.", flags: 64 });
      const p = await fm(i.options.getUser("jugador").id).catch(() => null);
      if (!p || isDT(p) || !p.roles.cache.has(eqId)) return void await i.reply({ content: "Ese jugador no pertenece a ese equipo, o es director técnico.", flags: 64 });
      const re = guild.roles.cache.get(eqId);
      if (re && !re.editable) return void await i.reply({ content: "No puedo quitar ese rol: sube el rol del bot por encima de los roles de equipo (Ajustes del servidor → Roles) y revisa que tenga el permiso «Gestionar roles».", flags: 64 });
      await i.deferReply({ flags: 64 });
      await p.roles.remove(eqId);
      db.prepare("SELECT * FROM offers WHERE player_id=? AND status IN ('pend','ctr')").all(p.id).forEach(x => {
        set(x.id, "can");
        notice(x.from_team, `Tu oferta por ${p.displayName} se canceló: salió de ${tname(eqId)}.`, 1);
      });
      const emb = new EmbedBuilder().setColor(0xD6453D).setTitle("📤 BAJA OFICIAL")
        .setDescription(`## ${p.displayName}\nya no forma parte de **${tname(eqId)}**`)
        .setThumbnail(p.displayAvatarURL({ size: 256 }))
        .addFields(
          { name: "👤 Jugador", value: `<@${p.id}>`, inline: true },
          { name: "🏟️ Equipo", value: `<@&${eqId}>`, inline: true },
          { name: "🧑‍💼 Registrado por", value: `<@${i.user.id}>`, inline: true },
          { name: "👥 Plantilla", value: `**${sq(eqId)}**`, inline: true },
          { name: "📝 Motivo", value: `>>> ${motivo}` })
        .setFooter({ text: "Elite Football League · Mercado de fichajes" }).setTimestamp();
      // Las bajas se anuncian en su propio canal (BAJAS_CHANNEL_ID)
      announce({ content: `📣 <@&${eqId}>`, embeds: [emb], allowedMentions: { roles: [eqId] } },
        `📤 **Baja**: **${p.displayName}** deja **${tname(eqId)}**. Motivo: ${motivo}. 👥 Plantilla: ${sq(eqId)}`, "bajas");
      return void await i.editReply({ content: `📤 **${p.displayName}** ya no está en **${tname(eqId)}**.\n👥 Plantilla: **${sq(eqId)}**` });
    }
    if (i.commandName === "anunciar") {
      if (!isAdminM(await who(i))) return void await i.reply({ content: "Solo los administradores pueden usar este comando.", flags: 64 });
      const ch = i.options.getChannel("canal") || await guild.channels.fetch(E.ANNOUNCE_CHANNEL_ID || E.TRANSFERS_CHANNEL_ID).catch(() => null);
      if (!ch || !ch.isTextBased()) return void await i.reply({ content: "No encuentro ese canal.", flags: 64 });
      const text = i.options.getString("mensaje").replace(/\\n/g, "\n").slice(0, 1900);
      await ch.send({ content: text, allowedMentions: { parse: ["users", "roles"] } });
      return void await i.reply({ content: `✅ Mensaje enviado en <#${ch.id}>.`, flags: 64 });
    }
    if (i.commandName === "agregar-equipo") {
      if (!isAdminM(await who(i))) return void await i.reply({ content: "Solo los administradores pueden usar este comando.", flags: 64 });
      const nombre = i.options.getString("nombre").replace(/[@#<>]/g, "").replace(/\s+/g, " ").trim(), emoji = i.options.getString("emoji").trim();
      if (!nombre) return void await i.reply({ content: "Escribe el nombre del equipo.", flags: 64 });
      if (!/\p{Extended_Pictographic}/u.test(emoji)) return void await i.reply({ content: "Pon un emoji del teclado de emojis, por ejemplo ⚽.", flags: 64 });
      const hex = i.options.getString("color"), col = COLORS.find(c => c[1] === hex);
      if (!col) return void await i.reply({ content: "Elige un color de la paleta.", flags: 64 });
      const full = (emoji + " " + nombre).slice(0, 100);
      if (TEAMS.some(t => tname(t).toLowerCase() === full.toLowerCase())) return void await i.reply({ content: "Ya existe un equipo con ese nombre.", flags: 64 });
      await i.deferReply({ flags: 64 });
      // Si ya hay un rol con ese nombre que no está en la liga (por ejemplo, creado por otra copia del bot), se usa ese en vez de crear otro
      const prev = guild.roles.cache.find(r => r.name.toLowerCase() === full.toLowerCase() && !TEAMS.includes(r.id) && r.id !== guild.id);
      const role = prev || await guild.roles.create({ name: full, color: parseInt(hex, 16), mentionable: true, reason: "Equipo nuevo en la liga" });
      TEAMS.push(role.id);
      db.prepare("DELETE FROM removed_teams WHERE id=?").run(role.id);
      const bud = +E.START_BUDGET || 15000000;
      // Solo se crea el equipo nuevo: los presupuestos y datos de los demás equipos no se tocan
      db.prepare("INSERT OR IGNORE INTO teams(id,budget) VALUES(?,?)").run(role.id, bud);
      saveSoon();
      let canal = prev ? teamChannels(role.id)[0] || null : null, canalErr = "";
      if (!canal) try {
        canal = await guild.channels.create({ name: (emoji + "-" + nombre).toLowerCase().replace(/\s+/g, "-").slice(0, 100), type: ChannelType.GuildText, parent: E.TEAM_CATEGORY_ID, reason: "Canal del equipo nuevo" });
        await canal.permissionOverwrites.edit(role.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true }).catch(e => console.error("permisos del canal:", e.message));
      } catch (e) { canalErr = e.code === 50013 ? "al bot le falta el permiso «Gestionar canales»" : clip(e.message, 100); console.error("canal del equipo:", e.message); }
      const emb = new EmbedBuilder().setColor(parseInt(hex, 16)).setTitle("🆕 ¡NUEVO EQUIPO EN LA LIGA!")
        .setDescription(`## ${full}`)
        .addFields({ name: "🎨 Color", value: col[0], inline: true }, { name: "💰 Presupuesto inicial", value: `**${money(bud)}**`, inline: true }, { name: "🏷️ Etiqueta", value: `<@&${role.id}>`, inline: true }, ...(canal ? [{ name: "📢 Canal", value: `<#${canal.id}>`, inline: true }] : []))
        .setFooter({ text: "Elite Football League" }).setTimestamp();
      announce({ embeds: [emb], allowedMentions: { parse: [] } }, `🆕 **Nuevo equipo**: ${full} se une a Elite Football League.`);
      announceTable().catch(e => console.error("tabla:", e.message)); // la tabla del canal se actualiza con el equipo nuevo
      return void await i.editReply({ content: `✅ **${full}** ya es un equipo de la liga y aparece en la web con ${money(bud)}. ${canal ? "Canal creado: <#" + canal.id + ">." : "No pude crear el canal: " + canalErr + "."}`, embeds: [new EmbedBuilder().setColor(parseInt(hex, 16)).setTitle(full).setDescription("🎨 " + col[0] + " · #" + hex)] });
    }
    if (i.commandName === "calificar-staff") {
      // Todo en un solo comando: staff + estrellas + comentario opcional
      const u = i.options.getUser("staff"), stars = i.options.getInteger("estrellas");
      if (!u || !(stars >= 1 && stars <= 5)) return void await i.reply({ content: "Elige al staff y cuántas estrellas le das (de 1 a 5).", flags: 64 });
      if (u.id === i.user.id) return void await i.reply({ content: "😅 No puedes calificarte a ti mismo.", flags: 64 });
      const m = await fm(u.id).catch(() => null);
      if (!isStaffM(m)) return void await i.reply({ content: `⚠️ <@${u.id}> no forma parte del staff. Solo puedes calificar a miembros del staff.`, flags: 64, allowedMentions: { parse: [] } });
      const w = srWait(m.id, i.user.id);
      if (w) return void await i.reply({ content: w, flags: 64, allowedMentions: { parse: [] } });
      await i.deferReply({ flags: 64 });
      const thanks = srSave(m, i.member || await fm(i.user.id), stars, cleanText(i.options.getString("comentario")) || null);
      return void await i.editReply({ embeds: [thanks] });
    }
    if (i.commandName === "perfil-staff") {
      const u = i.options.getUser("staff") || i.user, m = await fm(u.id).catch(() => null);
      return void await i.reply({ embeds: [srProfile(m, u)], allowedMentions: { parse: [] } });
    }
    if (i.commandName === "ranking-staff") return void await i.reply({ embeds: [srRankingEmbed()], allowedMentions: { parse: [] } });
    if (i.commandName === "panel-calificaciones") {
      if (!isAdminM(await who(i))) return void await i.reply({ content: "Solo los administradores pueden usar este comando.", flags: 64 });
      const ch = i.options.getChannel("canal") || i.channel;
      if (!ch || !ch.isTextBased()) return void await i.reply({ content: "No encuentro ese canal.", flags: 64 });
      await ch.send(srPanel());
      return void await i.reply({ content: `⭐ Panel de calificaciones publicado en <#${ch.id}>.`, flags: 64 });
    }
    if (i.commandName === "canal-calificaciones") {
      if (!isAdminM(await who(i))) return void await i.reply({ content: "Solo los administradores pueden usar este comando.", flags: 64 });
      const ch = i.options.getChannel("canal");
      if (!ch || !ch.isTextBased()) return void await i.reply({ content: "Elige un canal de texto.", flags: 64 });
      db.prepare("INSERT INTO staff_settings(k,v) VALUES('log_channel',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(ch.id);
      return void await i.reply({ content: `✅ Cada nueva calificación del staff se publicará en <#${ch.id}>.`, flags: 64 });
    }
    if (i.commandName === "eliminar-equipo") {
      if (!isAdminM(await who(i))) return void await i.reply({ content: "Solo los administradores pueden usar este comando.", flags: 64 });
      const id = i.options.getString("equipo"), del = i.options.getBoolean("borrar-en-discord") !== false;
      if (!TEAMS.includes(id)) return void await i.reply({ content: "Elige un equipo de la lista de la liga.", flags: 64 });
      return void await i.reply({ ...teamDeleteConfirm(id, del), flags: 64, allowedMentions: { parse: [] } });
    }
    if (i.commandName === "presupuesto") {
      const t = teamOf(await who(i));
      if (!t) return void await i.reply({ content: "No tienes el rol de ningún equipo.", flags: 64 });
      return void await i.reply({ content: `💰 **${tname(t)}**\nPresupuesto: **${money(budget(t))}**\nDisponible (sin contar ofertas en curso): **${money(avail(t))}**\n👥 Plantilla: **${sq(t)}**`, flags: 64 });
    }
  } catch (e) {
    console.error("comando:", i.commandName, e);
    const msg = e && e.code === 50013
      ? "No tengo permiso para cambiar ese rol. Sube el rol del bot por encima de los roles de equipo en Ajustes del servidor → Roles."
      : "Ocurrió un error: " + clip(e && e.message, 150);
    if (i.deferred || i.replied) i.editReply({ content: msg }).catch(() => {}); else i.reply({ content: msg, flags: 64 }).catch(() => {});
  } finally {
    saveSoon(); // guarda al momento lo que haya cambiado el comando
  }
});
// Cada minuto: mensaje de "día de partido" (a partir de las 8:00) y aviso 1 hora antes
setInterval(async () => {
  if (!guild) return;
  try {
    const now = Date.now();
    for (const m of db.prepare("SELECT * FROM matches WHERE hg IS NULL").all()) {
      const left = kickMs(m.kick) - now;
      if (!m.dia && String(m.kick).slice(0, 10) === todayTZ() && hourTZ() >= 8 && left > -10800000) {
        db.prepare("UPDATE matches SET dia=1 WHERE id=?").run(m.id); matchDay(m);
      }
      if (!m.rem && left > 0 && left <= 3600000) {
        db.prepare("UPDATE matches SET rem=1 WHERE id=?").run(m.id); matchSoon(m);
      }
    }
  } catch (e) { console.error("recordatorios:", e.message); }
}, 60000).unref();

// ---- Guardado externo (Postgres): los datos sobreviven a reinicios ----
// Solo UNA copia de la app puede guardar. Si arranca otra copia (por ejemplo, la del editor de Replit
// mientras la web publicada sigue encendida), la más nueva toma el control y la vieja se apaga.
// Así una copia con datos viejos ya no puede sobrescribir los presupuestos buenos.
const { Pool } = require("pg");
const DB_URL = E.SNAPSHOT_DATABASE_URL || E.DATABASE_URL;
const pool = DB_URL ? new Pool({ connectionString: DB_URL, ssl: { rejectUnauthorized: false } }) : null;
const TABLES = ["teams", "offers", "notices", "matches", "security_log", "staff_ratings", "staff_settings", "removed_teams"];
const INSTANCE = crypto.randomBytes(8).toString("hex");
let last = "", owned = true, saving = false, again = false, restored = false; // restored: no se guarda nada hasta terminar de cargar
async function restore() {
  if (EN_EDITOR) return console.log("🛑 Modo editor: el bot de Discord NO se conecta aquí. Solo funciona en la web publicada (Publishing → Republish).");
  if (!pool) return console.log("AVISO: sin DATABASE_URL, los datos se pierden al reiniciar.");
  await pool.query("CREATE TABLE IF NOT EXISTS snapshot(id INT PRIMARY KEY, data TEXT)");
  await pool.query("ALTER TABLE snapshot ADD COLUMN IF NOT EXISTS owner TEXT");
  const r = await pool.query("SELECT data FROM snapshot WHERE id=1");
  if (!r.rows.length) return console.log("Base de datos externa vacía: empezando de cero.");
  await pool.query("UPDATE snapshot SET owner=$1 WHERE id=1", [INSTANCE]); // esta copia toma el control
  const snap = JSON.parse(r.rows[0].data); last = r.rows[0].data;
  db.transaction(() => TABLES.forEach(t => {
    db.prepare("DELETE FROM " + t).run();
    (snap[t] || []).forEach(row => {
      const k = Object.keys(row);
      db.prepare(`INSERT INTO ${t}(${k.join(",")}) VALUES(${k.map(() => "?").join(",")})`).run(...k.map(c => row[c]));
    });
  }))();
  console.log("Datos restaurados.");
}
function lose() {
  if (!owned) return;
  owned = false;
  console.error("⚠️ Otra copia de la app está usando la misma base de datos. Esta copia se apaga para no sobrescribir datos.");
  try { bot.destroy(); } catch {}
  setTimeout(() => process.exit(0), 1500);
}
async function save() {
  if (!pool || !owned || EN_EDITOR || !restored) return;
  if (saving) { again = true; return; }
  saving = true;
  try {
    // Solo se toca la base de datos cuando hay cambios: así la base gratuita (Neon) puede dormirse y no gasta su límite
    const d = JSON.stringify(Object.fromEntries(TABLES.map(t => [t, db.prepare("SELECT * FROM " + t).all()])));
    if (d === last) return;
    const o = await pool.query("SELECT owner FROM snapshot WHERE id=1");
    if (o.rows.length && o.rows[0].owner && o.rows[0].owner !== INSTANCE) return lose();
    const r = await pool.query(
      "INSERT INTO snapshot(id,data,owner) VALUES(1,$1,$2) ON CONFLICT(id) DO UPDATE SET data=$1, owner=$2 WHERE snapshot.owner=$2 OR snapshot.owner IS NULL",
      [d, INSTANCE]);
    if (!r.rowCount) return lose();
    last = d;
  } finally {
    saving = false;
    if (again) { again = false; setTimeout(() => save().catch(e => console.error("Error guardando:", e.message)), 50); }
  }
}
// Guardado inmediato tras cada cambio (además del guardado cada 5 segundos)
function saveSoon() {
  clearTimeout(saveSoon.t);
  saveSoon.t = setTimeout(() => save().catch(e => console.error("Error guardando:", e.message)), 300);
}
setInterval(() => save().catch(e => console.error("Error guardando:", e.message)), 5000);
process.on("SIGTERM", () => save().catch(() => {}).finally(() => process.exit(0)));

// Render gratis duerme la web tras 15 minutos sin visitas (y con ella el bot): se visita sola cada 10 minutos
if (E.RENDER_EXTERNAL_URL && E.KEEP_ALIVE !== "0") setInterval(() => {
  fetch(E.RENDER_EXTERNAL_URL + "/ping").catch(e => console.error("ping:", e.message));
}, 10 * 60 * 1000).unref();
// La web se enciende al instante (Render la detecta en segundos); los datos y el bot se cargan justo después
app.listen(E.PORT || 3000, () => { console.log("Web en", E.BASE_URL); console.log(">>> Agrega esto en Discord (OAuth2 > Redirects):", E.BASE_URL + "/auth/callback"); });
restore().then(() => {
  restored = true;
  if (EN_EDITOR) return;
  if (!E.DISCORD_TOKEN) return console.error("❌ Falta DISCORD_TOKEN: agrégalo en Render → Environment y vuelve a desplegar.");
  const partes = E.DISCORD_TOKEN.split(".").length;
  if (partes !== 3) console.error(`⚠️ El DISCORD_TOKEN no parece un token de bot: tiene ${E.DISCORD_TOKEN.length} caracteres y ${partes - 1} puntos (un token de bot tiene 2 puntos y unos 70 caracteres). ¿Pegaste el Client Secret o el Application ID? Cópialo de Discord Developer Portal → Bot → Reset Token.`);
  fetch("https://discord.com/api/v10/users/@me", { headers: { Authorization: "Bot " + E.DISCORD_TOKEN } })
    .then(async r => console.log(`Revisión del token (termina en …${E.DISCORD_TOKEN.slice(-4)}): Discord respondió ${r.status}` +
      (r.ok ? ` · bot ${(await r.json()).username}` : r.status === 401 ? " · token no válido o ya reseteado" : "")))
    .catch(e => console.error("Revisión del token: no se pudo consultar a Discord:", e.message));
  return bot.login(E.DISCORD_TOKEN).catch(e => { botError = e.message; console.error("❌ No se pudo conectar el bot a Discord (revisa DISCORD_TOKEN):", e.message); });
}, e => {
  // Sin los datos guardados no se arranca: así nunca se guardan datos vacíos encima de los buenos. Render lo reinicia solo.
  console.error("❌ No se pudieron cargar los datos guardados:", e.message);
  owned = false; process.exit(1);
});
