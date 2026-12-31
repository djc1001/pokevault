import { neon } from "@neondatabase/serverless";
import { verifyToken } from "./auth.js";

export default async function handler(req, res) {
  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!dbUrl) {
    return res.status(200).json({
      configured: false,
      message: "Set DATABASE_URL (Neon Postgres) in Vercel Project Settings to enable cloud sync."
    });
  }

  const sql = neon(dbUrl);

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS vault_snapshots (
        vault_id TEXT PRIMARY KEY,
        user_id TEXT,
        payload JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`ALTER TABLE vault_snapshots ADD COLUMN IF NOT EXISTS user_id TEXT`;

    const authHeader = String(req.headers.authorization || "");
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const authedUser = token ? verifyToken(token, dbUrl) : null;
    if (token && !authedUser) {
      return res.status(401).json({ error: "Session expired. Please sign in again." });
    }

    if (req.method === "GET") {
      const requestedId = String(req.query.vaultId || "").trim();
      const targetVaultId = authedUser ? `user:${authedUser.userId}` : requestedId;

      if (!targetVaultId) {
        return res.status(200).json({ configured: true, message: "Database connected" });
      }

      const rows = await sql`
        SELECT payload, updated_at FROM vault_snapshots WHERE vault_id = ${targetVaultId} LIMIT 1
      `;
      if (rows.length === 0) {
        return res.status(404).json({ configured: true, error: "No cloud vault found yet" });
      }
      return res.status(200).json({ configured: true, data: rows[0].payload, updatedAt: rows[0].updated_at });
    }

    if (req.method === "PUT") {
      const { vaultId, data } = req.body || {};
      const targetVaultId = authedUser ? `user:${authedUser.userId}` : String(vaultId || "").trim();
      const targetUserId = authedUser ? authedUser.userId : null;

      if (!targetVaultId || targetVaultId.length < 4) {
        return res.status(400).json({ error: "Sign in or enter a Vault Sync ID (4+ characters)" });
      }
      if (!data || !Array.isArray(data.cards) || !Array.isArray(data.binders)) {
        return res.status(400).json({ error: "Invalid vault payload" });
      }

      const serialized = JSON.stringify(data);
      await sql`
        INSERT INTO vault_snapshots (vault_id, user_id, payload, updated_at)
        VALUES (${targetVaultId}, ${targetUserId}, ${serialized}::jsonb, NOW())
        ON CONFLICT (vault_id)
        DO UPDATE SET user_id = COALESCE(EXCLUDED.user_id, vault_snapshots.user_id),
                      payload = EXCLUDED.payload,
                      updated_at = NOW()
      `;
      return res.status(200).json({ configured: true, ok: true, updatedAt: new Date().toISOString() });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Database error" });
  }
}
