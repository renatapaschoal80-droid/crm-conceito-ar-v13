const BASE_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Cache-Control": "private, no-store",
  "Pragma": "no-cache",
  "Vary": "Authorization",
};
const CUSTOMER_FIELDS = { name: "name", phone: "phone", altPhone: "alt_phone", email: "email", address: "address" };
const ORDER_FIELDS = { customerId: "customer_id", orderNumber: "order_number", service: "service", serviceDate: "service_date", technician: "technician", status: "status" };
const CONTACT_FIELDS = { customerId: "customer_id", serviceOrderId: "service_order_id", serviceSummaryId: "service_summary_id", type: "type", channel: "channel", source: "source", sentDate: "sent_date", returnDate: "return_date", response: "response", note: "note", nextEligibility: "next_eligibility", status: "status" };
const SERVICE_FIELDS = { name: "name", description: "description", price: "price" };

export default {
  async fetch(request, env) {
    // Do not serve even static HTML unless credentials are configured and valid.
    if (!env.CRM_PASSWORD) return response({ error: "CRM indisponível: autenticação não configurada." }, 503);
    if (!authorized(request, env.CRM_PASSWORD)) return new Response("Autenticação necessária", { status: 401, headers: { ...BASE_HEADERS, "WWW-Authenticate": 'Basic realm="CRM Renata", charset="UTF-8"', "Content-Type": "text/plain; charset=utf-8" } });
    if (!env.CRM_DB) return response({ error: "Banco de dados indisponível." }, 503);
    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/$/, "") || "/";
      if (path === "/api/admin/quality-2026/import" && request.method === "POST") return await importQuality2026(request, env.CRM_DB);
      if (path === "/api/state" && request.method === "GET") return response(await getState(env.CRM_DB, url.searchParams.get("since")));
      if (path === "/api/customers" && request.method === "POST") return await createCustomer(request, env.CRM_DB);
      if ((/^\/api\/customers\/[^/]+$/).test(path) && request.method === "PATCH") return await updateCustomer(request, env.CRM_DB, decodeURIComponent(path.split("/").pop()));
      if (path === "/api/orders" && request.method === "POST") return await createOrder(request, env.CRM_DB);
      if ((/^\/api\/orders\/[^/]+$/).test(path) && request.method === "PATCH") return await updateOrder(request, env.CRM_DB, decodeURIComponent(path.split("/").pop()));
      if (path === "/api/services" && request.method === "POST") return await createService(request, env.CRM_DB);
      if (path === "/api/contacts" && request.method === "POST") return await createContact(request, env.CRM_DB);
      const cm = path.match(/^\/api\/contacts\/([^/]+)(?:\/(undo|redo))?$/);
      if (cm && request.method === "PATCH" && !cm[2]) return await updateContact(request, env.CRM_DB, decodeURIComponent(cm[1]));
      if (cm && request.method === "POST" && cm[2]) return await undoRedo(request, env.CRM_DB, decodeURIComponent(cm[1]), cm[2]);
      if (path === "/" && request.method === "GET") return new Response(PAGE_HTML, { status: 200, headers: { ...BASE_HEADERS, "Content-Type": "text/html; charset=utf-8" } });
      if (["/style.css", "/app/style.css"].includes(path) && request.method === "GET") return new Response(PAGE_CSS, { status: 200, headers: { ...BASE_HEADERS, "Content-Type": "text/css; charset=utf-8" } });
      if (["/alignment.css", "/app/alignment.css"].includes(path) && request.method === "GET") return new Response(PAGE_ALIGNMENT_CSS, { status: 200, headers: { ...BASE_HEADERS, "Content-Type": "text/css; charset=utf-8" } });
      if (["/app.js", "/app/app.js"].includes(path) && request.method === "GET") return new Response(PAGE_JS, { status: 200, headers: { ...BASE_HEADERS, "Content-Type": "text/javascript; charset=utf-8" } });
      if (["/service-catalog.js", "/app/service-catalog.js"].includes(path) && request.method === "GET") return new Response(PAGE_CATALOG, { status: 200, headers: { ...BASE_HEADERS, "Content-Type": "text/javascript; charset=utf-8" } });
      return response({ error: "Rota não encontrada." }, 404);
    } catch (e) {
      if (e instanceof HttpError) return response({ error: e.message }, e.status);
      if (e && /UNIQUE constraint failed: idempotency_keys\.key/.test(e.message || "")) return response({ error: "Idempotency-Key já usado em outra criação." }, 409);
      if (e && /FOREIGN KEY constraint failed/.test(e.message || "")) return response({ error: "Referência inexistente ou inválida." }, 422);
      if (e && /UNIQUE constraint failed/.test(e.message || "")) return response({ error: "Valor duplicado." }, 409);
      return response({ error: "Erro interno." }, 500);
    }
  },
};
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
function response(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { ...BASE_HEADERS, "Content-Type": "application/json; charset=utf-8" } }); }
function authorized(req, password) {
  const h = req.headers.get("Authorization") || "";
  if (!h.startsWith("Basic ")) return false;
  try {
    const bytes = Uint8Array.from(atob(h.slice(6)), char => char.charCodeAt(0));
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const sep = decoded.indexOf(":");
    return sep >= 0 && decoded.slice(0, sep) === "renata" && constantTimeEqual(decoded.slice(sep + 1), password);
  } catch { return false; }
}
function constantTimeEqual(a, b) { if (a.length !== b.length) return false; let diff = 0; for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i); return diff === 0; }
async function body(req) { let obj; try { obj = await req.json(); } catch { throw new HttpError(400, "JSON inválido."); } if (!obj || Array.isArray(obj) || typeof obj !== "object") throw new HttpError(400, "O corpo deve ser um objeto JSON."); return obj; }
function clean(input, fields, required = []) {
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (!(key in fields)) throw new HttpError(400, `Campo não permitido: ${key}`);
    if (value === null && ["service_order_id", "service_summary_id"].includes(fields[key])) { out[key] = null; continue; }
    if (typeof value !== "string" && !(key === "price" && typeof value === "number")) throw new HttpError(400, `Tipo inválido para ${key}.`);
    if (typeof value === "string" && value.length > (key === "note" || key === "address" || key === "description" ? 10000 : 1000)) throw new HttpError(400, `Campo muito longo: ${key}`);
    out[key] = typeof value === "string" ? value.trim() : value;
    if (key === "price" && typeof out[key] === "string") out[key] = out[key] === "" ? 0 : Number(out[key]);
  }
  for (const key of required) if (out[key] === undefined || out[key] === "") throw new HttpError(400, `Campo obrigatório: ${key}`);
  if (out.price !== undefined && (!Number.isFinite(out.price) || out.price < 0)) throw new HttpError(400, "price deve ser um número não negativo.");
  return out;
}
function uuid() { return crypto.randomUUID(); }
function now() { return new Date().toISOString(); }
function idempotency(request) { const key = request.headers.get("Idempotency-Key"); if (!key || key.length > 200 || !key.trim()) throw new HttpError(400, "Idempotency-Key obrigatório (máximo 200 caracteres)."); return key.trim(); }
async function create(db, request, operation, table, fields, required, extras = {}) {
  const key = idempotency(request); const data = clean(await body(request), fields, required);
  const prev = await db.prepare("SELECT operation, resource_id FROM idempotency_keys WHERE key = ?").bind(key).first();
  if (prev) { if (prev.operation !== operation) throw new HttpError(409, "Idempotency-Key já usado em outra operação."); const row = await db.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(prev.resource_id).first(); if (!row) throw new HttpError(409, "Chave de idempotência já consumida."); return response({ id: row.id, replayed: true }, 200); }
  const id = uuid(), timestamp = now();
  const hasTimestamps = table === "customers" || table === "contacts";
  const columns = ["id", ...Object.values(fields), ...Object.keys(extras), ...(hasTimestamps ? ["created_at", "updated_at"] : [])];
  const values = [id, ...Object.keys(fields).map(k => data[k] ?? (k === "price" ? 0 : (["serviceOrderId","serviceSummaryId"].includes(k) ? null : ""))), ...Object.values(extras), ...(hasTimestamps ? [timestamp, timestamp] : [])];
  if (table === "contacts" && data.serviceOrderId && data.serviceSummaryId) throw new HttpError(400, "Um contato não pode apontar para uma OS e um resumo ao mesmo tempo.");
  const placeholders = columns.map(() => "?").join(",");
  const stmts = [db.prepare("INSERT INTO idempotency_keys (key, operation, resource_id, created_at) VALUES (?, ?, ?, ?)").bind(key, operation, id, timestamp), db.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${placeholders})`).bind(...values), bump(db)];
  if (table === "contacts") {
    const initial = Object.fromEntries(Object.keys(CONTACT_FIELDS).map(k => [k, data[k] ?? (["serviceOrderId","serviceSummaryId"].includes(k) ? null : "")]));
    const initialAction = ["Concluído", "atendida"].includes(initial.status) && (initial.response || initial.returnDate) ? "return" : "create";
    stmts.splice(2, 0, auditInsert(db, id, initialAction, null, initial, timestamp));
  }
  await db.batch(stmts);
  return response({ id, replayed: false }, 201);
}
function bump(db) { return db.prepare("UPDATE app_meta SET value = value + 1 WHERE key = 'revision'"); }
function auditInsert(db, id, action, before, after, at) { return db.prepare("INSERT INTO contact_audit (id, contact_id, action, at, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?)").bind(uuid(), id, action, at, before === null ? null : JSON.stringify(before), JSON.stringify(after)); }
async function createCustomer(req, db) { return create(db, req, "customer", "customers", CUSTOMER_FIELDS, ["name"]); }
async function createOrder(req, db) { return create(db, req, "order", "service_orders", ORDER_FIELDS, ["customerId", "orderNumber", "service"]); }
async function createService(req, db) { return create(db, req, "service", "services", SERVICE_FIELDS, ["name"]); }
async function createContact(req, db) { return create(db, req, "contact", "contacts", CONTACT_FIELDS, ["customerId", "type"]); }
function toCustomer(r) { return { id:r.id,name:r.name,phone:r.phone,altPhone:r.alt_phone,email:r.email,address:r.address }; }
function toOrder(r) { return { id:r.id,customerId:r.customer_id,orderNumber:r.order_number,service:r.service,serviceDate:r.service_date,technician:r.technician,status:r.status,sourceStatus:r.source_status,sourceSector:r.source_sector,sourceWorkOrderId:r.source_work_order_id }; }
function toSummary(r) { return { id:r.id,customerId:r.customer_id,service:r.service,serviceDate:r.service_date,technician:r.technician,status:r.status,sourceStatus:r.source_status,sourceKey:r.source_key }; }
function toService(r) { return { id:r.id,name:r.name,description:r.description,price:r.price }; }
function toContact(r, audit = []) { return { id:r.id,customerId:r.customer_id,serviceOrderId:r.service_order_id,serviceSummaryId:r.service_summary_id,type:r.type,channel:r.channel,source:r.source,sentDate:r.sent_date,returnDate:r.return_date,response:r.response,note:r.note,nextEligibility:r.next_eligibility,status:r.status,audit }; }
async function getState(db, since) {
  const meta = await db.prepare("SELECT value FROM app_meta WHERE key='revision'").first();
  const revision = Number(meta?.value ?? 0);
  if (since !== null && since !== "" && Number(since) === revision) return { revision, unchanged: true };
  const [customers, orders, summaries, services, contacts, audits] = await Promise.all([
    db.prepare("SELECT id,name,phone,alt_phone,email,address FROM customers ORDER BY name,id").all(),
    db.prepare("SELECT id,customer_id,order_number,service,service_date,technician,status,source_status,source_sector,source_work_order_id FROM service_orders ORDER BY service_date DESC,id").all(),
    db.prepare("SELECT id,customer_id,service,service_date,technician,status,source_status,source_key FROM service_summaries ORDER BY service_date DESC,id").all(),
    db.prepare("SELECT id,name,description,price FROM services ORDER BY name,id").all(),
    db.prepare("SELECT id,customer_id,service_order_id,service_summary_id,type,channel,source,sent_date,return_date,response,note,next_eligibility,status FROM contacts ORDER BY sent_date DESC,id").all(),
    db.prepare("SELECT contact_id,action,at,before_json,after_json FROM contact_audit ORDER BY rowid").all(),
  ]);
  const byId = new Map(); for (const a of audits.results) { if (!byId.has(a.contact_id)) byId.set(a.contact_id, []); byId.get(a.contact_id).push({ action:a.action,at:a.at,before:a.before_json ? JSON.parse(a.before_json) : null,after:JSON.parse(a.after_json) }); }
  return { revision, customers: customers.results.map(toCustomer), serviceOrders: orders.results.map(toOrder), serviceSummaries: summaries.results.map(toSummary), services: services.results.map(toService), contacts: contacts.results.map(r => toContact(r, byId.get(r.id) || [])) };
}
async function patchRow(req, db, id, table, fieldMap, allowEmpty = []) {
  const data = clean(await body(req), fieldMap); if (!Object.keys(data).length) throw new HttpError(400, "Nenhum campo para alterar.");
  const old = await db.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first(); if (!old) throw new HttpError(404, "Registro não encontrado.");
  const sets = Object.keys(data).map(k => `${fieldMap[k]} = ?`); const vals = Object.keys(data).map(k => data[k]);
  sets.push("updated_at = ?"); vals.push(now(), id);
  await db.batch([db.prepare(`UPDATE ${table} SET ${sets.join(", ")} WHERE id = ?`).bind(...vals), bump(db)]);
  return response({ id });
}
async function updateCustomer(req, db, id) {
  const data = clean(await body(req), CUSTOMER_FIELDS); if (!Object.keys(data).length) throw new HttpError(400, "Nenhum campo para alterar.");
  const old = await db.prepare("SELECT * FROM customers WHERE id=?").bind(id).first(); if (!old) throw new HttpError(404, "Cliente não encontrado.");
  const before = { name:old.name,phone:old.phone,altPhone:old.alt_phone,email:old.email,address:old.address };
  const stamp = now(); const assignments = Object.keys(data).map(k => `${CUSTOMER_FIELDS[k]}=?`); const params = Object.keys(data).map(k => data[k]); assignments.push("updated_at=?"); params.push(stamp,id);
  await db.batch([db.prepare("INSERT INTO customer_versions (id,customer_id,name,phone,alt_phone,email,address,changed_at) VALUES (?,?,?,?,?,?,?,?)").bind(uuid(),id,old.name,old.phone,old.alt_phone,old.email,old.address,stamp), db.prepare(`UPDATE customers SET ${assignments.join(",")} WHERE id=?`).bind(...params), bump(db)]);
  return response({ id, previousVersion: before });
}
async function updateOrder(req, db, id) { return patchRow(req, db, id, "service_orders", ORDER_FIELDS); }
async function updateContact(req,db,id) {
 const data=clean(await body(req),CONTACT_FIELDS); if(!Object.keys(data).length) throw new HttpError(400,"Nenhum campo para alterar.");
 const row=await db.prepare("SELECT * FROM contacts WHERE id=?").bind(id).first(); if(!row) throw new HttpError(404,"Contato não encontrado.");
 const before=Object.fromEntries(Object.entries(CONTACT_FIELDS).map(([k,c])=>[k,row[c]])); const after={...before,...data};
 if(after.serviceOrderId&&after.serviceSummaryId) throw new HttpError(400,"Um contato não pode apontar para uma OS e um resumo ao mesmo tempo.");
 const action=(Object.hasOwn(data,"response")||Object.hasOwn(data,"returnDate")||Object.hasOwn(data,"nextEligibility"))?"return":"update";
 const latest=await db.prepare("SELECT rowid rid FROM contact_audit WHERE contact_id=? ORDER BY rowid DESC LIMIT 1").bind(id).first();
 const stamp=now(), auditId=uuid(), sets=Object.keys(data).map(k=>`${CONTACT_FIELDS[k]}=?`);
 const guard=Object.values(CONTACT_FIELDS).map(c=>`${c} IS ?`).join(" AND ");
 const sql=`UPDATE contacts SET ${[...sets,"updated_at=?"].join(",")} WHERE id=? AND ${guard} AND COALESCE((SELECT MAX(rowid) FROM contact_audit WHERE contact_id=?),0)=?`;
 const args=[...Object.keys(data).map(k=>data[k]),stamp,id,...Object.keys(CONTACT_FIELDS).map(k=>before[k]),id,latest?.rid??0];
 const result=await db.batch([
  db.prepare(sql).bind(...args),
  db.prepare("INSERT INTO contact_audit(id,contact_id,action,at,before_json,after_json) SELECT ?,?,?,?,?,? WHERE changes()=1").bind(auditId,id,action,stamp,JSON.stringify(before),JSON.stringify(after)),
  db.prepare("UPDATE app_meta SET value=value+1 WHERE key='revision' AND EXISTS(SELECT 1 FROM contact_audit WHERE id=? AND contact_id=?)").bind(auditId,id)
 ]);
 if(!result?.[0]?.meta?.changes) throw new HttpError(409,"Contato alterado em paralelo; recarregue antes de tentar novamente."); return response({id,action});
}

async function replayHistoryAttempt(db,key,id,direction) {
 if(!key) return null;
 const saved=await db.prepare("SELECT operation,resource_id FROM idempotency_keys WHERE key=?").bind(key).first();
 if(!saved) return null;
 const operation=`history:${direction}`, resource=String(saved.resource_id||""), split=resource.lastIndexOf("|");
 const contactId=split<0?resource:resource.slice(0,split), auditId=split<0?"":resource.slice(split+1);
 if(saved.operation!==operation||contactId!==id||!auditId) throw new HttpError(409,"Idempotency-Key já usado em outra ação.");
 const event=await db.prepare("SELECT id FROM contact_audit WHERE id=? AND contact_id=? AND action=?").bind(auditId,id,direction).first();
 if(!event) throw new HttpError(409,"A chave de histórico não aponta para uma auditoria confirmada.");
 return response({id,action:direction,replayed:true},200);
}

async function undoRedo(request,db,id,direction) {
 const rawKey=request.headers.get("Idempotency-Key")||"", key=rawKey.trim();
 if(rawKey && (!key||key.length>200)) throw new HttpError(400,"Idempotency-Key inválida (máximo 200 caracteres).");
 const replay=await replayHistoryAttempt(db,key,id,direction); if(replay) return replay;
 const row=await db.prepare("SELECT * FROM contacts WHERE id=?").bind(id).first(); if(!row) throw new HttpError(404,"Contato não encontrado.");
 const h=(await db.prepare("SELECT rowid rid,action,before_json,after_json FROM contact_audit WHERE contact_id=? ORDER BY rowid DESC LIMIT 2").bind(id).all()).results;
 const e=h[0]; if(!e) throw new HttpError(409,"Nada para desfazer/refazer.");
 const before=Object.fromEntries(Object.entries(CONTACT_FIELDS).map(([k,c])=>[k,row[c]])); let target,action,expected=e.rid;
 if(direction==="undo") {
  let original={}; try{original=JSON.parse(e.after_json||"{}")}catch{}
  const completed=["Concluído","atendida"].includes(before.status);
  const historicalCreateReturn=e.action==="create" && completed &&
   typeof before.response==="string" && before.response.trim()!=="" &&
   typeof before.returnDate==="string" && before.returnDate.trim()!=="" &&
   Object.entries(CONTACT_FIELDS).every(([k])=>Object.hasOwn(original,k)&&original[k]===before[k]);
  let undoBefore={}; if(h[1]?.action==="undo") try{undoBefore=JSON.parse(h[1].before_json||"{}")}catch{}
  const explicitReturn=e.action==="return" && completed &&
   typeof before.response==="string" && before.response.trim()!=="" &&
   typeof before.returnDate==="string" && before.returnDate.trim()!=="" &&
   original.response===before.response && original.returnDate===before.returnDate &&
   ["Concluído","atendida"].includes(original.status);
  const validRedo=e.action==="redo" && completed && h[1]?.action==="undo" &&
   undoBefore.response===before.response && undoBefore.returnDate===before.returnDate &&
   typeof before.response==="string" && before.response.trim()!=="" &&
   typeof before.returnDate==="string" && before.returnDate.trim()!=="" &&
   ["Concluído","atendida"].includes(undoBefore.status);
  if(!historicalCreateReturn&&!explicitReturn&&!validRedo) throw new HttpError(409,"Só é possível desfazer retorno concluído com evidência consistente no registro e snapshot.");
  target={status:"Retorno desfeito"}; action="undo";
 } else {
  if(e.action!=="undo"||!e.before_json||!e.after_json||!h[1]) throw new HttpError(409,"Redo só após undo válido.");
  let b,a; try{b=JSON.parse(e.before_json);a=JSON.parse(e.after_json)}catch{throw new HttpError(409,"Evento undo inválido.");}
  if(a._undoProtocol!=="status-only-v1"||before.status!=="Retorno desfeito"||!["Concluído","atendida"].includes(b.status)) throw new HttpError(409,"Último undo não pertence ao protocolo status-only.");
  target={status:b.status}; action="redo";
 }
 const stamp=now(), auditId=uuid(), resourceId=`${id}|${auditId}`;
 const statements=[
  db.prepare("UPDATE contacts SET status=?,updated_at=? WHERE id=? AND status IS ? AND COALESCE((SELECT MAX(rowid) FROM contact_audit WHERE contact_id=?),0)=?").bind(target.status,stamp,id,before.status,id,expected),
  db.prepare("INSERT INTO contact_audit(id,contact_id,action,at,before_json,after_json) SELECT ?,?,?,?,?,? WHERE changes()=1").bind(auditId,id,action,stamp,JSON.stringify(before),JSON.stringify({...target,_undoProtocol:"status-only-v1"}))
 ];
 if(key) statements.push(db.prepare("INSERT INTO idempotency_keys(key,operation,resource_id,created_at) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM contact_audit WHERE id=? AND contact_id=? AND action=?)").bind(key,`history:${action}`,resourceId,stamp,auditId,id,action));
 statements.push(db.prepare("UPDATE app_meta SET value=value+1 WHERE key='revision' AND EXISTS(SELECT 1 FROM contact_audit WHERE id=? AND contact_id=?)").bind(auditId,id));
 let result;
 try { result=await db.batch(statements); }
 catch(error) { if(key && /UNIQUE constraint failed: idempotency_keys\.key/.test(error.message||"")) { const duplicate=await replayHistoryAttempt(db,key,id,direction); if(duplicate) return duplicate; } throw error; }
 if(!result?.[0]?.meta?.changes) { const duplicate=await replayHistoryAttempt(db,key,id,direction); if(duplicate) return duplicate; throw new HttpError(409,"Histórico/contato alterado em paralelo; recarregue antes de tentar novamente."); }
 return response({id,action,replayed:false});
}

const QUALITY_2026_BATCH_ID = "crm-quality-import-2026-v1";
const QUALITY_2026_OPERATION = "quality_import";

function validateQuality2026Payload(data) {
  if (!data || data.batchId !== QUALITY_2026_BATCH_ID || data.idempotencyKey !== QUALITY_2026_BATCH_ID ||
      data.sourceWorkbook !== "conciliacao_crm_antigo_novo_atualizada.xlsx" || data.sourceSheet !== "Pesquisas 22" ||
      data.channel !== "not_recorded" || data.count !== 22 || !Array.isArray(data.contacts) || data.contacts.length !== 22) {
    throw new HttpError(400, "Lote de pesquisa inválido ou fora do escopo aprovado.");
  }
  const ids = new Set(), auditIds = new Set(), eventIds = new Set();
  let withReply = 0, withoutReply = 0;
  const auditFields = ["customerId", "serviceOrderId", "serviceSummaryId", "type", "channel", "source", "sentDate", "returnDate", "response", "note", "nextEligibility", "status"];
  for (const item of data.contacts) {
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    if (!item || !uuidPattern.test(item.id || "") || !uuidPattern.test(item.auditId || "") || !uuidPattern.test(item.legacyEventId || "") ||
        !uuidPattern.test(item.customerId || "") || ids.has(item.id) || auditIds.has(item.auditId) || eventIds.has(item.legacyEventId)) {
      throw new HttpError(400, "O lote contém identificador ausente ou duplicado.");
    }
    ids.add(item.id); auditIds.add(item.auditId); eventIds.add(item.legacyEventId);
    const isOrder = Boolean(item.serviceOrderId);
    if (isOrder === Boolean(item.serviceSummaryId) || item.type !== "Pesquisa de qualidade" || item.channel !== "" ||
        item.source !== `Importação histórica do CRM antigo · evento ${item.legacyEventId}` ||
        item.guard?.referenceKind !== (isOrder ? "os" : "resumo") || item.guard?.serviceStatus !== "completed" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(item.guard?.serviceDate || "") || typeof item.guard?.service !== "string" || !item.guard.service ||
        typeof item.sentDate !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(item.sentDate) ||
        typeof item.returnDate !== "string" || typeof item.response !== "string" || typeof item.note !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(item.nextEligibility || "")) {
      throw new HttpError(400, "Evento com campos ou vínculo incompatíveis com a pesquisa histórica.");
    }
    const replied = Boolean(item.response.trim());
    if (replied) {
      withReply++;
      if (!item.returnDate || item.status !== "Concluído") throw new HttpError(400, "Retorno registrado sem data ou status coerente.");
    } else {
      withoutReply++;
      if (item.returnDate !== "" || item.status !== "Aguardando retorno") throw new HttpError(400, "Evento sem resposta com status ou retorno incompatível.");
    }
    if (!item.after || auditFields.some(field => item.after[field] !== item[field])) {
      throw new HttpError(400, "O snapshot de auditoria diverge do evento.");
    }
  }
  if (withReply !== 2 || withoutReply !== 20 || data.contactCountWithReply !== 2 || data.contactCountWithoutReply !== 20) {
    throw new HttpError(400, "A quantidade de respostas não corresponde ao lote reconciliado.");
  }
  return data.contacts;
}

async function quality2026Counts(db) {
  return db.prepare(`SELECT
    (SELECT value FROM app_meta WHERE key='revision') AS revision,
    (SELECT COUNT(*) FROM customers) AS customers,
    (SELECT COUNT(*) FROM service_orders) AS service_orders,
    (SELECT COUNT(*) FROM service_summaries) AS service_summaries,
    (SELECT COUNT(*) FROM contacts) AS contacts,
    (SELECT COUNT(*) FROM contact_audit) AS contact_audit,
    (SELECT COUNT(*) FROM idempotency_keys) AS idempotency_keys`).first();
}

async function verifyQuality2026Import(db, rows, replayed) {
  const placeholders = rows.map(() => "?").join(",");
  const contacts = await db.prepare(`SELECT id,customer_id,service_order_id,service_summary_id,type,channel,source,sent_date,return_date,response,note,next_eligibility,status FROM contacts WHERE id IN (${placeholders})`).bind(...rows.map(item => item.id)).all();
  const audits = await db.prepare(`SELECT id,contact_id,action,after_json FROM contact_audit WHERE id IN (${placeholders})`).bind(...rows.map(item => item.auditId)).all();
  const key = await db.prepare("SELECT operation,resource_id FROM idempotency_keys WHERE key=?").bind(QUALITY_2026_BATCH_ID).first();
  const meta = await db.prepare("SELECT value FROM app_meta WHERE key='revision'").first();
  const contactById = new Map((contacts.results || []).map(row => [row.id, row]));
  const auditById = new Map((audits.results || []).map(row => [row.id, row]));
  if (!key || key.operation !== QUALITY_2026_OPERATION || key.resource_id !== QUALITY_2026_BATCH_ID ||
      contactById.size !== 22 || auditById.size !== 22 || Number(meta?.value ?? 0) < 50) {
    throw new HttpError(409, "A verificação do lote não encontrou todos os registros e auditorias esperados.");
  }
  for (const item of rows) {
    const row = contactById.get(item.id);
    const expected = {
      customer_id: item.customerId, service_order_id: item.serviceOrderId ?? null, service_summary_id: item.serviceSummaryId ?? null,
      type: item.type, channel: item.channel, source: item.source, sent_date: item.sentDate, return_date: item.returnDate,
      response: item.response, note: item.note, next_eligibility: item.nextEligibility, status: item.status
    };
    if (!row || Object.entries(expected).some(([field, value]) => row[field] !== value)) {
      throw new HttpError(409, "Um contato importado não corresponde ao registro reconciliado.");
    }
    const audit = auditById.get(item.auditId);
    if (!audit || audit.contact_id !== item.id || audit.action !== "create" || audit.after_json !== JSON.stringify(item.after)) {
      throw new HttpError(409, "Uma auditoria de criação não corresponde ao evento reconciliado.");
    }
  }
  return response({ imported: 22, auditRows: 22, replayed, importRevision: 50, currentRevision: Number(meta.value) }, replayed ? 200 : 201);
}

async function importQuality2026(request, db) {
  const data = await body(request);
  const rows = validateQuality2026Payload(data);
  const existingKey = await db.prepare("SELECT operation,resource_id FROM idempotency_keys WHERE key=?").bind(QUALITY_2026_BATCH_ID).first();
  if (existingKey) {
    if (existingKey.operation !== QUALITY_2026_OPERATION || existingKey.resource_id !== QUALITY_2026_BATCH_ID) {
      throw new HttpError(409, "A chave está ocupada por outra operação.");
    }
    return verifyQuality2026Import(db, rows, true);
  }
  const counts = await quality2026Counts(db);
  if (Number(counts?.revision) !== 49 || Number(counts?.customers) !== 1232 || Number(counts?.service_orders) !== 12 ||
      Number(counts?.service_summaries) !== 650 || Number(counts?.contacts) !== 0 || Number(counts?.contact_audit) !== 0 ||
      Number(counts?.idempotency_keys) !== 0) {
    throw new HttpError(409, "As precondições mudaram; o lote não foi gravado.");
  }
  const refCheckSql = rows.map(item => {
    const table = item.serviceOrderId ? "service_orders" : "service_summaries";
    return `CASE WHEN EXISTS (SELECT 1 FROM ${table} WHERE id=? AND customer_id=? AND service_date=? AND service=? AND status='completed') THEN 1 ELSE 0 END`;
  }).join(" + ");
  const refParams = rows.flatMap(item => [item.serviceOrderId || item.serviceSummaryId, item.customerId, item.guard.serviceDate, item.guard.service]);
  const refResult = await db.prepare(`SELECT ${refCheckSql} AS matched`).bind(...refParams).first();
  if (Number(refResult?.matched) !== 22) throw new HttpError(409, "Um ou mais vínculos de OS/resumo mudaram; o lote não foi gravado.");

  const timestamp = now();
  const refGuards = rows.map(item => {
    const table = item.serviceOrderId ? "service_orders" : "service_summaries";
    return `EXISTS (SELECT 1 FROM ${table} WHERE id=? AND customer_id=? AND service_date=? AND service=? AND status='completed')`;
  }).join(" AND ");
  const refGuardParams = rows.flatMap(item => [item.serviceOrderId || item.serviceSummaryId, item.customerId, item.guard.serviceDate, item.guard.service]);
  const keyInsert = db.prepare(`INSERT INTO idempotency_keys (key,operation,resource_id,created_at)
    SELECT ?,?,?,? WHERE (SELECT value FROM app_meta WHERE key='revision')=?
    AND (SELECT COUNT(*) FROM customers)=? AND (SELECT COUNT(*) FROM service_orders)=?
    AND (SELECT COUNT(*) FROM service_summaries)=? AND (SELECT COUNT(*) FROM contacts)=?
    AND (SELECT COUNT(*) FROM contact_audit)=? AND (SELECT COUNT(*) FROM idempotency_keys)=?
    AND ${refGuards}`)
    .bind(QUALITY_2026_BATCH_ID, QUALITY_2026_OPERATION, QUALITY_2026_BATCH_ID, timestamp, 49, 1232, 12, 650, 0, 0, 0, ...refGuardParams);
  const statements = [keyInsert];
  for (const item of rows) {
    statements.push(db.prepare(`INSERT INTO contacts (id,customer_id,service_order_id,type,channel,source,sent_date,return_date,response,note,next_eligibility,status,created_at,updated_at,service_summary_id)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM idempotency_keys WHERE key=? AND operation=? AND resource_id=?)`)
      .bind(item.id, item.customerId, item.serviceOrderId ?? null, item.type, item.channel, item.source, item.sentDate, item.returnDate, item.response, item.note, item.nextEligibility, item.status, timestamp, timestamp, item.serviceSummaryId ?? null, QUALITY_2026_BATCH_ID, QUALITY_2026_OPERATION, QUALITY_2026_BATCH_ID));
  }
  for (const item of rows) {
    statements.push(db.prepare(`INSERT INTO contact_audit (id,contact_id,action,at,before_json,after_json)
      SELECT ?,?,'create',?,NULL,? WHERE EXISTS (SELECT 1 FROM contacts WHERE id=?)`)
      .bind(item.auditId, item.id, timestamp, JSON.stringify(item.after), item.id));
  }
  statements.push(db.prepare(`UPDATE app_meta SET value=value+1 WHERE key='revision' AND value=?
    AND EXISTS (SELECT 1 FROM idempotency_keys WHERE key=? AND operation=? AND resource_id=?)`)
    .bind(49, QUALITY_2026_BATCH_ID, QUALITY_2026_OPERATION, QUALITY_2026_BATCH_ID));
  await db.batch(statements);
  const committedKey = await db.prepare("SELECT operation,resource_id FROM idempotency_keys WHERE key=?").bind(QUALITY_2026_BATCH_ID).first();
  if (!committedKey) throw new HttpError(409, "As precondições foram alteradas durante a gravação; nenhum registro foi gravado.");
  return verifyQuality2026Import(db, rows, false);
}
