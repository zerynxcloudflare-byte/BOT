export const DEFAULT_DAILY_CONFIG_LIMIT = 50;
export const MAX_DAILY_CONFIG_LIMIT = 50;

export async function reserveDailyConfig(DB, day, requestKey, configuredLimit = DEFAULT_DAILY_CONFIG_LIMIT) {
  const date = String(day || "");
  const key = String(requestKey || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !key || key.length > 200) {
    throw new Error("Invalid daily config reservation key");
  }
  const parsed = Number(configuredLimit);
  const limit = Number.isSafeInteger(parsed) && parsed > 0
    ? Math.min(MAX_DAILY_CONFIG_LIMIT, parsed)
    : DEFAULT_DAILY_CONFIG_LIMIT;

  const inserted = await DB.prepare(
    "INSERT INTO zerynx_config_daily_events(request_key,usage_date) " +
    "SELECT ?,? WHERE (SELECT COUNT(*) FROM zerynx_config_daily_events WHERE usage_date=?) < ? " +
    "ON CONFLICT(request_key) DO NOTHING RETURNING request_key"
  ).bind(key, date, date, limit).first();

  if (inserted) return { allowed: true, duplicate: false, limit };
  const existing = await DB.prepare(
    "SELECT request_key FROM zerynx_config_daily_events WHERE request_key=?"
  ).bind(key).first();
  if (existing) return { allowed: true, duplicate: true, limit };
  const usage = await DB.prepare(
    "SELECT COUNT(*) AS used FROM zerynx_config_daily_events WHERE usage_date=?"
  ).bind(date).first();
  return { allowed: false, duplicate: false, limit, used: Number(usage?.used || limit) };
}

export async function releaseDailyConfig(DB, requestKey) {
  const key=String(requestKey||"");
  if(!key||key.length>200)return false;
  const result=await DB.prepare("DELETE FROM zerynx_config_daily_events WHERE request_key=?").bind(key).run();
  return Number(result?.meta?.changes||0)>0;
}
