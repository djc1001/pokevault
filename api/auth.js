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
  if (!stored || stored === "google-oauth") return false;
  const [salt, keyHex] = String(stored).split(":");
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, "hex");
  return derived.length === keyBuf.length && crypto.timingSafeEqual(derived, keyBuf);
}

function getBaseUrl(req) {
  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto}://${host}`;
}

export default async function handler(req, res) {
  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  const googleClientId = process.env.GOOGLE_CLIENT_ID || "";
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET || "";
  const googleEnabled = Boolean(googleClientId && googleClientSecret);

  if (!dbUrl) {
    return res.status(200).json({ configured: false, googleEnabled, error: "DATABASE_URL is not configured on Vercel." });
  }

  const sql = neon(dbUrl);

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        auth_provider TEXT NOT NULL DEFAULT 'password',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'password'`;

    if (req.method === "GET") {
      const action = String(req.query.action || "");

      // 1. Start Google OAuth 2.0 Redirect
      if (action === "google_start") {
        if (!googleEnabled) {
          return res.redirect("/#sso_error=" + encodeURIComponent("Google SSO not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Vercel."));
        }
        const redirectUri = `${getBaseUrl(req)}/api/auth?action=google_callback`;
        const stateToken = signToken({ nonce: crypto.randomBytes(8).toString("hex") }, dbUrl);
        const params = new URLSearchParams({
          client_id: googleClientId,
          redirect_uri: redirectUri,
          response_type: "code",
          scope: "openid email profile",
          state: stateToken,
          prompt: "select_account"
        });
        return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
      }

      // 2. Google OAuth 2.0 Callback
      if (action === "google_callback") {
        const code = String(req.query.code || "");
        const stateParam = String(req.query.state || "");
        const oauthErr = String(req.query.error || "");
        if (oauthErr || !code) {
          return res.redirect("/#sso_error=" + encodeURIComponent(oauthErr || "Google sign-in canceled"));
        }
        if (!verifyToken(stateParam, dbUrl)) {
          return res.redirect("/#sso_error=" + encodeURIComponent("Invalid OAuth state. Please try again."));
        }

        const redirectUri = `${getBaseUrl(req)}/api/auth?action=google_callback`;
        const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            code,
            client_id: googleClientId,
            client_secret: googleClientSecret,
            redirect_uri: redirectUri,
            grant_type: "authorization_code"
          })
        });
        const tokenData = await tokenResp.json();
        if (!tokenResp.ok || !tokenData.access_token) {
          return res.redirect("/#sso_error=" + encodeURIComponent(tokenData.error_description || "Google token exchange failed"));
        }

        const userResp = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
          headers: { Authorization: `Bearer ${tokenData.access_token}` }
        });
        const profile = await userResp.json();
        const email = String(profile.email || "").trim().toLowerCase();
        if (!email) {
          return res.redirect("/#sso_error=" + encodeURIComponent("Google account did not return an email"));
        }
        const displayName = String(profile.name || email.split("@")[0]).trim();

        const existing = await sql`SELECT id, email, display_name FROM users WHERE email = ${email} LIMIT 1`;
        let userId, finalName;
        if (existing.length > 0) {
          userId = existing[0].id;
          finalName = existing[0].display_name || displayName;
        } else {
          userId = `u-${crypto.randomUUID()}`;
          finalName = displayName;
          await sql`
            INSERT INTO users (id, email, display_name, password_hash, auth_provider)
            VALUES (${userId}, ${email}, ${finalName}, 'google-oauth', 'google')
          `;
        }

        const sessionToken = signToken({ userId, email, displayName: finalName }, dbUrl);
        const hashPayload = new URLSearchParams({
          sso_token: sessionToken,
          sso_id: userId,
          sso_email: email,
          sso_name: finalName
        }).toString();
        return res.redirect(`/#${hashPayload}`);
      }

      // 3. Session & Capabilities Check
      const auth = String(req.headers.authorization || "");
      const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      const user = verifyToken(token, dbUrl);
      return res.status(200).json({
        configured: true,
        googleEnabled,
        user: user ? { id: user.userId, email: user.email, displayName: user.displayName } : null
      });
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
        INSERT INTO users (id, email, display_name, password_hash, auth_provider)
        VALUES (${userId}, ${cleanEmail}, ${name}, ${pwHash}, 'password')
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
        SELECT id, email, display_name, password_hash, auth_provider FROM users WHERE email = ${cleanEmail} LIMIT 1
      `;
      if (rows.length === 0) {
        return res.status(401).json({ error: "Invalid email or password" });
      }
      if (rows[0].password_hash === "google-oauth") {
        return res.status(401).json({ error: "This account uses Continue with Google" });
      }
      if (!checkPassword(cleanPass, rows[0].password_hash)) {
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
