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

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/api/contact") return contact(req, env);
    return env.ASSETS.fetch(req);
  },
};
