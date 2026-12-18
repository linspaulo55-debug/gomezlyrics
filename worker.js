// Recebe o formulário de contato do site e manda por e-mail (Cloudflare Email Routing).
// O e-mail de destino fica no segredo DEST, configurado no painel da Cloudflare (não fica no código).
import { EmailMessage } from "cloudflare:email";

const FROM = "site@gomezlyrics.com";
const ORIGINS = ["https://gomezlyrics.com", "https://www.gomezlyrics.com", "https://vi-vicio.github.io"];

const b64 = s => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const head = s => `=?UTF-8?B?${b64(s)}?=`;
const clean = (v, n) => String(v ?? "").replace(/\r/g, "").trim().slice(0, n);

function cors(req) {
  const o = req.headers.get("Origin");
  return ORIGINS.includes(o) ? { "Access-Control-Allow-Origin": o, "Vary": "Origin" } : {};
}
const json = (req, status, body) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors(req) } });

async function contact(req, env) {
  if (req.method === "OPTIONS")
    return new Response(null, { headers: { ...cors(req), "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type" } });
  if (req.method !== "POST") return json(req, 405, { ok: false });
  let d; try { d = await req.json(); } catch { return json(req, 400, { ok: false, error: "bad" }); }
  // armadilha pra robô: campo escondido preenchido ou formulário enviado rápido demais
  if (d.website || (d.t && d.t < 2500)) return json(req, 200, { ok: true });
  const first = clean(d.first, 60).replace(/\n/g, " "), last = clean(d.last, 60).replace(/\n/g, " ");
  const email = clean(d.email, 120), msg = clean(d.msg, 5000);
  const report = d.kind === "report", okMail = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email);
  if (report ? (!msg || (email && !okMail)) : (!first || !msg || !okMail)) return json(req, 400, { ok: false, error: "fields" });
  if (!env.DEST || !env.MAIL) return json(req, 500, { ok: false, error: "setup" });
  const name = `${first} ${last}`.trim() || (report ? "anônimo" : "");
  const ctx = report && d.ctx && typeof d.ctx === "object" ? d.ctx : null;
  const type = clean(d.type, 80).replace(/\n/g, " ");
  const where = ctx ? `${clean(ctx.daily, 20)}, ${clean(ctx.mode, 20)}` : "";
  const subject = report ? `Gomez Lyrics: report${type ? " – " + type : ""}${where ? " (" + where + ")" : ""}` : "Gomez Lyrics: mensagem de " + name;
  let body = `Nome: ${name}\nE-mail: ${email || "(não informado)"}\n`;
  if (report) {
    body += `Problema: ${type || "(não escolhido)"}\n\n${msg}\n\n--- Rodada ---\n`;
    if (ctx) for (const [k, v] of Object.entries(ctx)) body += `${clean(k, 20)}: ${clean(Array.isArray(v) ? v.join(" | ") : v, 600)}\n`;
    else body += "(nenhuma rodada carregada)\n";
  } else body += `\n${msg}\n`;
  const id = `<${crypto.randomUUID()}@gomezlyrics.com>`;
  const raw = [
    `From: ${head("Gomez Lyrics")} <${FROM}>`,
    `To: <${env.DEST}>`,
    ...(okMail ? [`Reply-To: ${head(name)} <${email}>`] : []),
    `Subject: ${head(subject)}`,
    `Message-ID: ${id}`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    b64(body).replace(/.{76}/g, "$&\r\n"),
  ].join("\r\n");
  try {
    await env.MAIL.send(new EmailMessage(FROM, env.DEST, raw));
    return json(req, 200, { ok: true });
  } catch (e) {
    console.error("send failed", e && e.message);
    return json(req, 502, { ok: false, error: "send" });
  }
}

// ---------- contador de partidas (anônimo) ----------
// Cada navegador manda um código aleatório (pid), sem nome, e-mail ou IP. Fica no banco D1 (binding DB).
const MODES = ["lyrics", "listen", "listen-hard", "clip", "dle"];
let ready = false;
async function setup(env) {
  if (ready) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS plays (ts INTEGER, day INTEGER, ev TEXT, mode TEXT, daily INTEGER, win INTEGER, tries INTEGER, song TEXT, lang TEXT, pid TEXT)`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS plays_day ON plays(day)`).run();
  ready = true;
}
async function play(req, env) {
  if (req.method === "OPTIONS")
    return new Response(null, { headers: { ...cors(req), "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type" } });
  if (req.method !== "POST") return json(req, 405, { ok: false });
  const o = req.headers.get("Origin");
  if (o && !ORIGINS.includes(o)) return json(req, 403, { ok: false });
  if (!env.DB) return json(req, 200, { ok: true, off: true }); // banco ainda não ligado
  let d; try { d = await req.json(); } catch { return json(req, 400, { ok: false }); }
  const ev = d.e === "visit" ? "visit" : "play";
  const day = Number.isInteger(d.day) && d.day > 20000 && d.day < 40000 ? d.day : Math.floor(Date.now() / 864e5);
  const pid = clean(d.pid, 24).replace(/[^a-z0-9]/gi, "");
  if (!pid) return json(req, 400, { ok: false });
  const mode = ev === "play" ? (MODES.includes(d.mode) ? d.mode : null) : null;
  if (ev === "play" && !mode) return json(req, 400, { ok: false });
  try {
    await setup(env);
    await env.DB.prepare(`INSERT INTO plays VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(
      Date.now(), day, ev, mode, d.daily ? 1 : 0, d.win ? 1 : 0, Math.max(0, Math.min(99, d.tries | 0)),
      ev === "play" ? clean(d.song, 80) : null, clean(d.lang, 4), pid).run();
    return json(req, 200, { ok: true });
  } catch (e) { console.error("play", e && e.message); return json(req, 500, { ok: false }); }
}
async function stats(req, env) {
  if (!env.STATS_KEY || req.headers.get("x-key") !== env.STATS_KEY) return json(req, 401, { ok: false, error: "key" });
  if (!env.DB) return json(req, 200, { ok: false, error: "db" });
  await setup(env);
  const q = (sql, ...b) => env.DB.prepare(sql).bind(...b).all().then(r => r.results);
  const today = Math.max(...(await q(`SELECT COALESCE(MAX(day),0) d FROM plays`)).map(r => r.d), Math.floor(Date.now() / 864e5));
  const since = today - 13;
  const [tot] = await q(`SELECT COUNT(DISTINCT pid) people, SUM(ev='play') plays, COUNT(DISTINCT CASE WHEN ev='play' THEN pid END) players FROM plays`);
  const days = await q(`SELECT day, COUNT(DISTINCT pid) people, SUM(ev='play') plays, COUNT(DISTINCT CASE WHEN ev='play' THEN pid END) players FROM plays WHERE day>=? GROUP BY day ORDER BY day DESC`, since);
  const modes = await q(`SELECT day, mode, daily, COUNT(*) n, SUM(win) wins, AVG(CASE WHEN win=1 THEN tries END) avg FROM plays WHERE ev='play' AND day>=? GROUP BY day, mode, daily`, since);
  const dailySongs = await q(`SELECT day, mode, song, COUNT(*) n, SUM(win) wins FROM plays WHERE ev='play' AND daily=1 AND day>=? GROUP BY day, mode, song ORDER BY day DESC`, since);
  const hard = await q(`SELECT song, COUNT(*) n, SUM(win) wins FROM plays WHERE ev='play' AND mode<>'dle' GROUP BY song HAVING n>=3 ORDER BY (1.0*SUM(win)/COUNT(*)) ASC, n DESC LIMIT 10`);
  const langs = await q(`SELECT lang, COUNT(DISTINCT pid) people FROM plays GROUP BY lang ORDER BY people DESC`);
  return json(req, 200, { ok: true, today, tot, days, modes, dailySongs, hard, langs });
}
const STATS_HTML = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Gomez Lyrics · estatísticas</title>
<style>body{margin:0;background:#0d0a09;color:#f3e6d6;font:15px/1.5 system-ui,sans-serif}main{max-width:760px;margin:0 auto;padding:28px 16px 60px}h1{font:500 30px Georgia,serif;margin:0 0 4px}h2{font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:#c9a27e;margin:34px 0 10px}
.big{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.big div{background:#1a1311;border:1px solid #2f231d;border-radius:14px;padding:14px;text-align:center}.big b{display:block;font-size:30px}.big span{color:#a8917e;font-size:13px}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{padding:7px 8px;border-bottom:1px solid #2a201b;text-align:left}th{color:#a8917e;font-weight:600}td.m{white-space:nowrap}td.n{text-align:right;font-variant-numeric:tabular-nums}.m{color:#a8917e}
th.n{text-align:right}
#f{position:fixed;inset:0;display:grid;place-items:center;margin:0}#k{width:min(260px,70vw);padding:12px 16px;border-radius:12px;border:1px solid #3a2b23;background:#1a1311;color:inherit;font:16px system-ui;text-align:center;letter-spacing:.2em;outline:none;transition:border-color .2s}#k:focus{border-color:#c9a27e}#k.bad{border-color:#f07a7a;animation:sh .35s}@keyframes sh{20%,60%{transform:translateX(-7px)}40%,80%{transform:translateX(7px)}}#app[hidden]{display:none}</style></head>
<body><form id="f"><input id="k" type="password" aria-label="Senha" autocomplete="current-password" autofocus></form><main id="app" hidden><h1>Gomez Lyrics</h1><p class="m">Estatísticas anônimas das partidas</p><div id="out"></div></main>
<script>
const NM={lyrics:"Lyricdle",listen:"Heardle","listen-hard":"Heardle (hard)",clip:"Clipdle",dle:"Gomezdle"};
const ds=d=>new Date(d*864e5).toLocaleDateString("pt-BR",{day:"2-digit",month:"short",timeZone:"UTC"});
const pct=(a,b)=>b?Math.round(a/b*100)+"%":"–";
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
async function go(k){const r=await fetch("/api/stats",{headers:{"x-key":k}});const d=await r.json().catch(()=>({}));
 if(!d.ok){const k=document.getElementById("k");k.classList.remove("bad");void k.offsetWidth;k.classList.add("bad");k.select();sessionStorage.removeItem("k");return false;}
 sessionStorage.setItem("k",k);const t=d.tot||{};
 const td=d.days.find(x=>x.day===d.today)||{};
 let h='<div class="big"><div><b>'+(t.people||0)+'</b><span>pessoas no total</span></div><div><b>'+(t.players||0)+'</b><span>pessoas que jogaram</span></div><div><b>'+(t.plays||0)+'</b><span>partidas no total</span></div></div>';
 h+='<h2>Hoje · '+ds(d.today)+'</h2><div class="big"><div><b>'+(td.people||0)+'</b><span>pessoas</span></div><div><b>'+(td.players||0)+'</b><span>jogaram</span></div><div><b>'+(td.plays||0)+'</b><span>partidas</span></div></div>';
 const mt=d.modes.filter(x=>x.day===d.today);
 h+='<h2>Jogos de hoje</h2><table><tr><th>Jogo</th><th></th><th class="n">Partidas</th><th class="n">Acertos</th><th class="n">Média de tentativas</th></tr>'+(mt.length?mt.sort((a,b)=>b.n-a.n).map(x=>'<tr><td>'+NM[x.mode]+'</td><td class="m">'+(x.daily?"do dia":"infinito")+'</td><td class="n">'+x.n+'</td><td class="n">'+pct(x.wins,x.n)+'</td><td class="n">'+(x.avg?x.avg.toFixed(1).replace(".",","):"–")+'</td></tr>').join(""):'<tr><td colspan="5" class="m">Ninguém jogou ainda hoje.</td></tr>')+'</table>';
 const sd=d.dailySongs.filter(x=>x.day===d.today);
 if(sd.length) h+='<h2>Música do dia (hoje)</h2><table><tr><th>Jogo</th><th>Música</th><th class="n">Jogaram</th><th class="n">Acertaram</th></tr>'+sd.map(x=>'<tr><td>'+NM[x.mode]+'</td><td>'+esc(x.song)+'</td><td class="n">'+x.n+'</td><td class="n">'+pct(x.wins,x.n)+'</td></tr>').join("")+'</table>';
 h+='<h2>Últimos 14 dias</h2><table><tr><th>Dia</th><th class="n">Pessoas</th><th class="n">Jogaram</th><th class="n">Partidas</th></tr>'+d.days.map(x=>'<tr><td>'+ds(x.day)+'</td><td class="n">'+x.people+'</td><td class="n">'+x.players+'</td><td class="n">'+x.plays+'</td></tr>').join("")+'</table>';
 if(d.hard.length) h+='<h2>Músicas mais difíceis</h2><table><tr><th>Música</th><th class="n">Partidas</th><th class="n">Acertos</th></tr>'+d.hard.map(x=>'<tr><td>'+esc(x.song)+'</td><td class="n">'+x.n+'</td><td class="n">'+pct(x.wins,x.n)+'</td></tr>').join("")+'</table>';
 const LN={en:"Inglês",es:"Espanhol",pt:"Português"};
 h+='<h2>Idiomas</h2><table>'+d.langs.map(x=>'<tr><td>'+(LN[x.lang]||esc(x.lang)||"–")+'</td><td class="n">'+x.people+' pessoas</td></tr>').join("")+'</table>';
 document.getElementById("out").innerHTML=h;document.getElementById("f").remove();document.getElementById("app").hidden=false;return true;}
document.getElementById("f").onsubmit=e=>{e.preventDefault();go(document.getElementById("k").value);};
const s=sessionStorage.getItem("k");if(s)go(s);
</script></body></html>`;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/api/contact") return contact(req, env);
    if (url.pathname === "/api/play") return play(req, env);
    if (url.pathname === "/api/stats") return stats(req, env);
    if (url.pathname === "/stats" || url.pathname === "/stats/")
      return new Response(STATS_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
    return env.ASSETS.fetch(req);
  },
};
