import { neon } from "@neondatabase/serverless";

export default async function handler(req, res) {
  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!dbUrl) {
    return res.status(200).json({
      configured: false,
      message: "Set DATABASE_URL (Vercel Postgres / Neon) in Vercel Project Settings to enable cloud sync."
    });
  }

  const sql = neon(dbUrl);

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS vault_snapshots (
        vault_id TEXT PRIMARY KEY,
        payload JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    if (req.method === "GET") {
      const vaultId = String(req.query.vaultId || "").trim();
      if (!vaultId) {
        return res.status(200).json({ configured: true, message: "Database connected" });
      }
      const rows = await sql`
        SELECT payload, updated_at FROM vault_snapshots WHERE vault_id = ${vaultId} LIMIT 1
      `;
      if (rows.length === 0) {
        return res.status(404).json({ configured: true, error: "No cloud vault found for that Sync ID" });
      }
      return res.status(200).json({ configured: true, data: rows[0].payload, updatedAt: rows[0].updated_at });
    }

    if (req.method === "PUT") {
      const { vaultId, data } = req.body || {};
      const cleanId = String(vaultId || "").trim();
      if (!cleanId || cleanId.length < 4) {
        return res.status(400).json({ error: "Vault Sync ID must be at least 4 characters" });
      }
      if (!data || !Array.isArray(data.cards) || !Array.isArray(data.binders)) {
        return res.status(400).json({ error: "Invalid vault payload" });
      }
      const serialized = JSON.stringify(data);
      await sql`
        INSERT INTO vault_snapshots (vault_id, payload, updated_at)
        VALUES (${cleanId}, ${serialized}::jsonb, NOW())
        ON CONFLICT (vault_id)
        DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()
      `;
      return res.status(200).json({ configured: true, ok: true, updatedAt: new Date().toISOString() });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Database error" });
  }
}
