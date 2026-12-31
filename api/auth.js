import { neon } from "@neondatabase/serverless";
import crypto from "node:crypto";

function getSecret(dbUrl) {
  return process.env.AUTH_SECRET || crypto.createHash("sha256").update(dbUrl || "pokevault-dev").digest("hex");
}

export function signToken(payload, dbUrl) {
  const data = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 })).toString("base64url");
  const sig = crypto.createHmac("sha256", getSecret(dbUrl)).update(data).digest("base64url");
  return `${data}.${sig}`;
}

export function verifyToken(token, dbUrl) {
  if (!token || !token.includes(".")) return null;
  const [data, sig] = token.split(".");
  const expected = crypto.createHmac("sha256", getSecret(dbUrl)).update(data).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    if (!parsed.exp || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function checkPassword(password, stored) {
  const [salt, keyHex] = String(stored || "").split(":");
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, "hex");
  return derived.length === keyBuf.length && crypto.timingSafeEqual(derived, keyBuf);
}

export default async function handler(req, res) {
  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!dbUrl) {
    return res.status(200).json({ configured: false, error: "DATABASE_URL is not configured on Vercel." });
  }

  const sql = neon(dbUrl);

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    if (req.method === "GET") {
      const auth = String(req.headers.authorization || "");
      const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      const user = verifyToken(token, dbUrl);
      if (!user) return res.status(200).json({ configured: true, user: null });
      return res.status(200).json({ configured: true, user: { id: user.userId, email: user.email, displayName: user.displayName } });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method not allowed" });
    }

    const { action, email, password, displayName } = req.body || {};
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanPass = String(password || "");

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: "Enter a valid email address" });
    }
    if (cleanPass.length < 6) {
      return res.status(400).json({ error: "Password must be at least 6 characters" });
    }

    if (action === "register") {
      const existing = await sql`SELECT id FROM users WHERE email = ${cleanEmail} LIMIT 1`;
      if (existing.length > 0) {
        return res.status(409).json({ error: "An account with this email already exists" });
      }
      const userId = `u-${crypto.randomUUID()}`;
      const name = String(displayName || "").trim() || cleanEmail.split("@")[0];
      const pwHash = hashPassword(cleanPass);

      await sql`
        INSERT INTO users (id, email, display_name, password_hash)
        VALUES (${userId}, ${cleanEmail}, ${name}, ${pwHash})
      `;

      const token = signToken({ userId, email: cleanEmail, displayName: name }, dbUrl);
      return res.status(201).json({
        configured: true,
        token,
        user: { id: userId, email: cleanEmail, displayName: name }
      });
    }

    if (action === "login") {
      const rows = await sql`
        SELECT id, email, display_name, password_hash FROM users WHERE email = ${cleanEmail} LIMIT 1
      `;
      if (rows.length === 0 || !checkPassword(cleanPass, rows[0].password_hash)) {
        return res.status(401).json({ error: "Invalid email or password" });
      }
      const u = rows[0];
      const token = signToken({ userId: u.id, email: u.email, displayName: u.display_name }, dbUrl);
      return res.status(200).json({
        configured: true,
        token,
        user: { id: u.id, email: u.email, displayName: u.display_name }
      });
    }

    return res.status(400).json({ error: "Invalid auth action" });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Authentication error" });
  }
}
