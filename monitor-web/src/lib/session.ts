// Signed, expiring session cookie (HMAC-SHA256 via Web Crypto: works in Proxy and routes).
export const SESSION_COOKIE = "tb_session";
export const SESSION_DAYS = 7;

const enc = new TextEncoder();

function secret(): string {
  const s = process.env.MONITOR_SESSION_SECRET ?? "";
  if (s.length < 16) throw new Error("MONITOR_SESSION_SECRET must be set (at least 16 characters)");
  return s;
}

async function hmac(data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret()), { name: "HMAC", hash: "SHA-256" },
    false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function createSession(): Promise<{ value: string; maxAge: number }> {
  const maxAge = SESSION_DAYS * 86400;
  const exp = Math.floor(Date.now() / 1000) + maxAge;
  return { value: `${exp}.${await hmac(`v1.${exp}`)}`, maxAge };
}

export async function verifySession(value: string | undefined): Promise<boolean> {
  if (!value) return false;
  const [exp, sig] = value.split(".");
  if (!exp || !sig || !/^\d+$/.test(exp) || Number(exp) < Date.now() / 1000) return false;
  try {
    return sameString(sig, await hmac(`v1.${exp}`));
  } catch {
    return false;
  }
}

export async function checkPassword(given: string): Promise<boolean> {
  const expected = process.env.MONITOR_PASSWORD ?? "";
  if (!expected) return false;
  // compare digests so timing does not reveal the length or a prefix
  const [a, b] = await Promise.all([given, expected].map(async (s) =>
    Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))).join(",")));
  return sameString(a, b);
}
