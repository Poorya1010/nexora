const MIN_INTERVAL_MS = 350; // Conservative spacing below the documented 3 req/s ceiling.

export async function reserveSupplierSlot(db, now = Date.now()) {
  if (!db) throw new Error("D1_REQUIRED_FOR_SUPPLIER_RATE_LIMIT");

  await db.prepare(
    "INSERT OR IGNORE INTO supplier_rate_limit(bucket, next_allowed_at) VALUES ('global', 0)"
  ).run();

  const row = await db.prepare(
    `UPDATE supplier_rate_limit
       SET next_allowed_at = MAX(next_allowed_at, ?1) + ?2
     WHERE bucket = 'global'
     RETURNING next_allowed_at`
  ).bind(now, MIN_INTERVAL_MS).first();

  if (!row || !Number.isFinite(Number(row.next_allowed_at))) {
    throw new Error("SUPPLIER_RATE_LIMIT_RESERVATION_FAILED");
  }

  const waitMs = Math.max(0, Number(row.next_allowed_at) - MIN_INTERVAL_MS - now);
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}
