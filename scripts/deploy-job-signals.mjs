// Puts the LinkedIn job signals live: the crm_job_signals table, the job-signals function, and its morning schedule. Safe to run again.
// Usage: node scripts/deploy-job-signals.mjs [--no-cron]
import { readFileSync } from "node:fs";
import postgres from "postgres";
const env = {};
for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split(/\r?\n/)) { const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, ""); }
for (const k of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_ACCESS_TOKEN", "CRON_SECRET", "DATABASE_URL"]) if (!env[k]) { console.error(k + " is empty in .env.local."); process.exit(1); }
const base = env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, ""), ref = base.match(/https:\/\/([a-z0-9]+)\.supabase\.co/)[1];
const sql = postgres(env.DATABASE_URL, { ssl: "require", max: 1, onnotice: () => {} });
try {
  for (const m of ["20261226000001_job_signals", "20261226000002_job_signals_estimate"]) await sql.unsafe(readFileSync(new URL("../supabase/migrations/" + m + ".sql", import.meta.url), "utf8")); console.log("table: crm_job_signals ready");
  const form = new FormData(); form.append("metadata", JSON.stringify({ entrypoint_path: "index.ts", name: "job-signals", verify_jwt: false }));
  for (const f of ["index.ts", "parse.ts"]) form.append("file", new Blob([readFileSync(new URL("../supabase/functions/job-signals/" + f, import.meta.url))], { type: "application/typescript" }), f);
  const r = await fetch("https://api.supabase.com/v1/projects/" + ref + "/functions/deploy?slug=job-signals", { method: "POST", headers: { Authorization: "Bearer " + env.SUPABASE_ACCESS_TOKEN }, body: form });
  if (!r.ok) throw new Error("Deploying job-signals failed: " + r.status + " " + (await r.text()).slice(0, 300));
  console.log("function: job-signals deployed (version " + ((await r.json()).version ?? "?") + ")");
  if (!process.argv.includes("--no-cron")) {
    await sql.unsafe(`select cron.unschedule('job-signals') where exists (select 1 from cron.job where jobname = 'job-signals')`);
    await sql`select cron.schedule('job-signals', '*/5 4-6 * * *', ${"select net.http_post(url := '" + base + "/functions/v1/job-signals', headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', '" + env.CRON_SECRET + "'), body := '{\"action\":\"tick\"}'::jsonb, timeout_milliseconds := 150000)"})`;
    console.log("cron: job-signals every 5 minutes, 9:30 to 12:25 IST");
  }
} finally { await sql.end(); }
