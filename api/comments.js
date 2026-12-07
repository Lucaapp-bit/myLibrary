import crypto from "node:crypto";
import { put, list, del } from "@vercel/blob";

// Commenti dei visitatori: arrivano "in attesa" e compaiono sul sito solo dopo l'approvazione di Luca (pagina admin).
// Stanno in Vercel Blob: ogni salvataggio crea comments/<timestamp>.json e restano gli ultimi 5 backup.
const sha = s => crypto.createHash("sha256").update(String(s)).digest();
const samePassword = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const oneLine = (s, max) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const multiLine = (s, max) => String(s ?? "").replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
const hasLink = s => /https?:\/\/|www\.|\.(com|net|org|ru|xyz|top|info)\b/i.test(s);
const MAX_PENDING = 100;

async function versions() {
  const { blobs } = await list({ prefix: "comments/" });
  return blobs.filter(b => b.pathname.endsWith(".json")).sort((a, b) => b.pathname.localeCompare(a.pathname));
}
async function readAll() {
  const [latest] = await versions();
  if (!latest) return [];
  const r = await fetch(latest.url);
  if (!r.ok) throw new Error("lettura commenti non riuscita");
  const d = await r.json();
  return Array.isArray(d) ? d : [];
}
async function saveAll(items) {
  await put(`comments/${Date.now()}.json`, JSON.stringify(items, null, 2), {
    access: "public", addRandomSuffix: false, contentType: "application/json",
  });
  const old = (await versions()).slice(5);
  if (old.length) await del(old.map(b => b.url));
}
const byNewest = (a, b) => String(b.createdAt).localeCompare(String(a.createdAt));
const publicView = c => ({ id: c.id, name: c.name, text: c.text, createdAt: c.createdAt });

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    try {
      const approved = (await readAll()).filter(c => c.approved).sort(byNewest).slice(0, 200).map(publicView);
      return res.status(200).json({ comments: approved });
    } catch { return res.status(500).json({ error: "Impossibile leggere i commenti." }); }
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Metodo non consentito." });

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};

  // Invio pubblico, senza password: finisce in attesa di approvazione
  if (body.action === "submit") {
    const name = oneLine(body.name, 60), text = multiLine(body.text, 600);
    if (body.website) return res.status(200).json({ ok: true });                 // campo esca: i bot lo riempiono
    if (Number(body.elapsed) < 2500) return res.status(200).json({ ok: true });  // inviato troppo in fretta: bot
    if (!name || text.length < 3) return res.status(400).json({ error: "Scrivi il tuo nome e un messaggio." });
    if (hasLink(name) || hasLink(text)) return res.status(400).json({ error: "I link non sono consentiti nei commenti." });
    try {
      const all = await readAll();
      if (all.filter(c => !c.approved).length >= MAX_PENDING) return res.status(429).json({ error: "Troppi commenti in attesa: riprova tra qualche giorno." });
      if (all.some(c => c.name === name && c.text === text)) return res.status(200).json({ ok: true });
      all.push({ id: crypto.randomUUID(), name, text, createdAt: new Date().toISOString(), approved: false });
      await saveAll(all);
      return res.status(200).json({ ok: true });
    } catch { return res.status(500).json({ error: "Non sono riuscito a inviare il commento. Riprova." }); }
  }

  // Tutto il resto è riservato a Luca
  const { ADMIN_PASSWORD } = process.env;
  if (!ADMIN_PASSWORD) return res.status(500).json({ error: "Manca la variabile ADMIN_PASSWORD su Vercel." });
  if (!samePassword(body.password ?? "", ADMIN_PASSWORD)) { await sleep(500); return res.status(401).json({ error: "Password errata." }); }

  try {
    const all = await readAll();
    if (body.action === "list") return res.status(200).json({ comments: [...all].sort(byNewest) });
    const id = String(body.id ?? "");
    const item = all.find(c => c.id === id);
    if (!item) return res.status(404).json({ error: "Commento non trovato." });
    if (body.action === "approve") { item.approved = true; await saveAll(all); return res.status(200).json({ ok: true }); }
    if (body.action === "delete") { await saveAll(all.filter(c => c.id !== id)); return res.status(200).json({ ok: true }); }
    return res.status(400).json({ error: "Azione non valida." });
  } catch (e) {
    const hint = /token|store|access/i.test(String(e && e.message)) ? " Controlla che l'archivio Blob sia collegato al progetto." : "";
    return res.status(500).json({ error: "Errore nel salvataggio." + hint });
  }
}
