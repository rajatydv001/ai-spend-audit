const { Client } = require("pg");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const e = process.env;
async function main() {
  if (e.VERCEL_ENV !== "preview" || e.VERCEL_GIT_COMMIT_REF !== "ops/preview-runtime-check-20261216" || e.AUDIT_PREVIEW_MIGRATION !== "isolated-preview-db-20261216") throw new Error("preview guard");
  const database = new URL(e.DATABASE_URL);
  if (!["postgresql:", "postgres:"].includes(database.protocol)) throw new Error("direct postgres url required");
  const c = new Client({connectionString:e.DATABASE_URL, connectionTimeoutMillis:12000, statement_timeout:15000});
  await c.connect();
  try {
    const {rows} = await c.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
    if (rows.length !== 0) throw new Error("expected empty preview schema");
  } finally { await c.end(); }
  process.stdout.write("Preview empty-schema guard passed\n");
  try { execFileSync("./node_modules/.bin/prisma", ["migrate","deploy"], {timeout:90000, stdio:"pipe"}); }
  catch(err) { const m = String(err.stdout??"")+" "+String(err.stderr??""); throw new Error("migrate deploy failed "+(m.match(/\bP\d{4}\b/)?.[0]??"")); }
  process.stdout.write("Prisma preview migrations applied\n");
  const smoke = new Client({connectionString:e.DATABASE_URL,connectionTimeoutMillis:12000,statement_timeout:15000});
  await smoke.connect();
  try {
    const {rows} = await smoke.query("SELECT to_regclass('public.\"Audit\"') IS NOT NULL AS present");
    if (rows[0].present !== true) throw new Error("audit table missing");
    await smoke.query("BEGIN");
    await smoke.query("CREATE TEMP TABLE preview_smoke (value text)");
    await smoke.query("INSERT INTO preview_smoke VALUES ($1)", ["ok"]);
    if ((await smoke.query("SELECT value FROM preview_smoke")).rows[0].value!=="ok") throw new Error("postgres smoke read mismatch");
    await smoke.query("ROLLBACK");
  } finally { await smoke.end(); }
  process.stdout.write("Preview PostgreSQL read/write verified\n");
  const url = new URL(e.UPSTASH_REDIS_REST_URL);
  if (url.protocol!=="https:") throw new Error("Redis HTTPS required");
  const key = "preview-runtime-smoke:"+randomUUID();
  const cmd = async (args) => {
    const response = await fetch(url,{method:"POST",headers:{authorization:"Bearer "+e.UPSTASH_REDIS_REST_TOKEN,"content-type":"application/json"},body:JSON.stringify(args),signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw new Error("Redis HTTP "+response.status);
    const result = await response.json();
    if (result.error) throw new Error("Redis command rejected");
    return result.result;
  };
  if(await cmd(["SET",key,"ok","EX",60])!=="OK" || await cmd(["GET",key])!=="ok") throw new Error("Redis read/write mismatch");
  await cmd(["DEL",key]);
  process.stdout.write("Preview Redis read/write verified\n");
}
main().catch(err=>{const message = /^(preview guard|direct postgres url required|expected empty preview schema|migrate deploy failed P\d{4}|migrate deploy failed |audit table missing|postgres smoke read mismatch|Redis HTTPS required|Redis HTTP \d+|Redis command rejected|Redis read\/write mismatch)$/.test(err.message)?err.message:"storage operation failed ("+String(err.code??err.name??"unknown").replace(/[^a-zA-Z0-9_-]/g,"")+")";console.error(message);process.exitCode=1;});
