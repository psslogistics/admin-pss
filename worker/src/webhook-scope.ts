/** Webhook reference resolution is authorization-adjacent: a valid carrier
 * signature does not authorize changing other carriers or choosing arbitrarily
 * among duplicate tenant references. Unknown/ambiguous events stay received. */
export type WebhookShipment = { id:string; client_id:string; provider:string; status:string };
type Match = { shipment: WebhookShipment | null; ambiguous: boolean };
export async function resolveWebhookShipment(db: D1Database, provider:string, values: Iterable<string>, correlations = false): Promise<Match> {
  const refs = [...new Set([...values].map(x => x.trim()).filter(x => x && x.length <= 256))].slice(0, 6);
  if (!refs.length) return { shipment:null, ambiguous:false };
  const placeholders = refs.map(()=>"?").join(",");
  // Common reference fields are covered by existing indexes. Legacy typed
  // LR/master/job columns do not yet all have indexes, so use one bounded
  // OR scan for those fields; compare both result sets to catch conflicts.
  const common = correlations ? ["id","tracking_number","provider_reference","order_id","pss_reference"] : ["id","tracking_number","provider_reference"];
  const query = async (fields: string[]) => {
    // UNION (not UNION ALL) de-duplicates one shipment matching multiple keys.
    const sql = fields.map(field=>`SELECT id,client_id,provider,status FROM shipments WHERE provider = ? AND ${field} IN (${placeholders})`).join(" UNION ");
    const args = fields.flatMap(()=>[provider,...refs]);
    return (await db.prepare(`${sql} LIMIT 2`).bind(...args).all<WebhookShipment>()).results;
  };
  const indexed = await query(common);
  if(indexed.length > 1) return {shipment:null,ambiguous:true};
  const typed = correlations ? ["lr_number","master_awb","provider_booking_id"] : ["lr_number","master_awb"];
  const typedSql = typed.map(field=>`${field} IN (${placeholders})`).join(" OR ");
  const typedRows = (await db.prepare(`SELECT id,client_id,provider,status FROM shipments WHERE provider=? AND (${typedSql}) LIMIT 2`).bind(provider,...typed.flatMap(()=>refs)).all<WebhookShipment>()).results;
  const rows = [...new Map([...indexed,...typedRows].map(row=>[row.id,row])).values()];
  return rows.length === 1 ? {shipment:rows[0],ambiguous:false} : {shipment:null,ambiguous:rows.length>1};
}
export function secureDelhiveryAssetUrl(value: string, permitS3: boolean): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    const host = url.hostname.toLowerCase();
    const delhivery = host === "delhivery.com" || host.endsWith(".delhivery.com") || host.endsWith(".delhivery.co.in") || host.endsWith(".delhivery.net");
    const s3 = host === "s3.amazonaws.com" || host.endsWith(".s3.amazonaws.com") || host.endsWith(".s3.ap-south-1.amazonaws.com");
    return delhivery || (permitS3 && s3) ? url : null;
  } catch { return null; }
}
