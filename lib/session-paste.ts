export type PastedSession = { ok: true; value: string } | { ok: false; message: string };

/** First check of a pasted landlord session, before anything is sent. The server checks it again against the landlord. */
export function checkPastedSession(raw: string): PastedSession {
  let text = raw.trim();
  if (!text) return { ok: false, message: "Klistra in Cookie-raden från Bostadsförmedlingen." };
  if (/^cookie:/i.test(text)) text = text.slice(7).trim();
  if (/[\r\n]/.test(text)) return { ok: false, message: "Klistra in en enda rad: värdet på Cookie, inte hela sidan." };
  if (/^[{[]/.test(text)) return { ok: false, message: "Det här ser ut som kod, inte en Cookie-rad. Kopiera värdet på raden Cookie." };
  if (/autostarttoken|orderref|qrstart/i.test(text)) return { ok: false, message: "Det där är inte en session. Klistra aldrig in något från BankID." };
  if (/^\+?[\d\s-]{10,16}$/.test(text)) return { ok: false, message: "Det där ser ut som ett personnummer. Skriv aldrig det här. Klistra in Cookie-raden." };
  if (!text.includes("=")) return { ok: false, message: "Det ser inte ut som en Cookie-rad. Den ska se ut som namn=värde; namn2=värde2." };
  if (/[^\x20-\x7e]/.test(text)) return { ok: false, message: "Cookie-raden innehåller tecken som inte hör dit. Kopiera den igen." };
  if (text.length > 4096) return { ok: false, message: "Raden är för lång för att vara en Cookie. Kopiera bara raden Cookie." };
  return { ok: true, value: text };
}
