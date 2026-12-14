const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const fn = require("../netlify/functions/soil-public");
const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const UPSTREAM = {
  generated_at: "2026-11-23T20:51:41+00:00",
  sites: [{
    id: 1, name: "Grass corner", location: "3 mi NW of Axtell", latitude: 40.5, longitude: -99.1, logger_name: "ai_shop_test",
    last_read_at: "2026-11-23T20:00:00+00:00",
    latest: [{ depth_in: 2, temp_f: 51, water_pct: 18.4, raw_moisture: 0.4 }],
    surface_day: { date: "2026-11-22", avg_f: 51.2, high_f: 54.9, low_f: 49, readings: 48, avg_7day_f: 54.5 },
    water_series: { depths_in: [2], points: [{ t: "2026-11-23T19:30:00+00:00", w: [18.3], t_f: [51.1], raw: 1 }, { t: "2026-11-23T20:00:00+00:00", w: [18.4], t_f: [51.0] }] },
  }, { id: 2, name: "No readings yet", last_read_at: null }],
};

const SEASON = {
  sites: [{
    id: 1, name: "Grass corner", logger_name: "ai_shop_test", latitude: 40.5,
    depths_in: [2, 6],
    days: [{
      date: "2026-11-22",
      w_avg: [18.1, 22.4], w_high: [19.0, 22.8], w_low: [17.2, 22.0],
      t_avg: [51.2, 50.8], t_high: [54.9, 51.5], t_low: [49.0, 50.1],
      readings: 48,
    }],
  }],
};

async function withFetch(router, fn2) {
  const before = global.fetch, calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return router(String(url), options, calls.length);
  };
  try { await fn2(calls); } finally { global.fetch = before; }
}

function jsonOk(value) {
  return new Response(JSON.stringify(value), { status: 200 });
}

test("only GET and HEAD are allowed", async () => {
  const r = await fn.handler({ httpMethod: "POST" });
  assert.equal(r.statusCode, 405);
});

test("without the key it refuses before calling Supabase and is not cached", async () => {
  delete process.env.SOIL_SUPABASE_KEY;
  await withFetch(() => new Response("{}"), async (calls) => {
    const r = await fn.handler({ httpMethod: "GET" });
    assert.equal(r.statusCode, 503);
    assert.equal(r.headers["Cache-Control"], "no-store");
    assert.equal(calls.length, 0);
  });
});

test("reads the public-only RPC with the env key and returns display fields only, cached 10 minutes", async () => {
  process.env.SOIL_SUPABASE_KEY = "publishable-key-for-tests";
  await withFetch((url) => {
    if (url.includes("soil_public_season")) return jsonOk(SEASON);
    return jsonOk(UPSTREAM);
  }, async (calls) => {
    const r = await fn.handler({ httpMethod: "GET" });
    assert.equal(r.statusCode, 200);
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /\/rest\/v1\/rpc\/soil_public_sites$/);
    assert.match(calls[1].url, /\/rest\/v1\/rpc\/soil_public_season$/);
    assert.equal(JSON.parse(calls[0].options.body).p_days, 366);
    assert.equal(JSON.parse(calls[1].options.body).p_days, 400);
    assert.equal(calls[0].options.headers.apikey, "publishable-key-for-tests");
    assert.match(r.headers["Cache-Control"], /public, max-age=600/);
    const body = JSON.parse(r.body);
    assert.equal(body.sites.length, 1, "sites without readings are dropped");
    const site = body.sites[0];
    assert.deepEqual(Object.keys(site).sort(), ["last_read_at", "latest", "location", "name", "season", "surface_day", "water_series"]);
    assert.deepEqual(site.latest, [{ depth_in: 2, temp_f: 51, water_pct: 18.4 }]);
    assert.deepEqual(site.water_series.points, [
      { t: "2026-11-23T19:30:00.000Z", w: [18.3], t_f: [51.1] },
      { t: "2026-11-23T20:00:00.000Z", w: [18.4], t_f: [51.0] },
    ]);
    assert.deepEqual(Object.keys(site.surface_day).sort(), ["avg_7day_f", "avg_f", "date", "high_f", "low_f"]);
    assert.deepEqual(site.season.depths_in, [2, 6]);
    assert.deepEqual(site.season.days, [{
      date: "2026-11-22",
      w_avg: [18.1, 22.4], w_high: [19.0, 22.8], w_low: [17.2, 22.0],
      t_avg: [51.2, 50.8], t_high: [54.9, 51.5], t_low: [49.0, 50.1],
    }]);
    assert.doesNotMatch(r.body, /latitude|longitude|logger_name|raw_moisture|publishable-key|"readings"/);
  });
});

test("a missing season RPC still returns the rest of the payload", async () => {
  process.env.SOIL_SUPABASE_KEY = "publishable-key-for-tests";
  await withFetch((url) => {
    if (url.includes("soil_public_season")) return new Response("nope", { status: 404 });
    return jsonOk(UPSTREAM);
  }, async (calls) => {
    const r = await fn.handler({ httpMethod: "GET" });
    assert.equal(r.statusCode, 200);
    assert.equal(calls.length, 2);
    const site = JSON.parse(r.body).sites[0];
    assert.equal(site.season, undefined);
    assert.equal(site.name, "Grass corner");
    assert.match(r.headers["Cache-Control"], /public, max-age=600/);
  });
});

test("an upstream failure is a 502 that is not cached", async () => {
  process.env.SOIL_SUPABASE_KEY = "publishable-key-for-tests";
  await withFetch(() => new Response("nope", { status: 500 }), async () => {
    const r = await fn.handler({ httpMethod: "GET" });
    assert.equal(r.statusCode, 502);
    assert.equal(r.headers["Cache-Control"], "no-store");
  });
});

test("/soiltemps reads /api/soil, not soil_temp.json, and carries no database key", () => {
  const html = read("soiltemps.html");
  assert.match(html, /fetch\('\/api\/soil'\)/);
  assert.doesNotMatch(html, /soil_temp\.json/);
  assert.doesNotMatch(html, /supabase|sb_publishable|apikey/i);
  assert.doesNotMatch(html, /uncalibrated|Learn more|Last updated|Readings come from/);
  assert.match(html, /&Prime;/);
  assert.match(html, /class="summary-label">Current<\/p>/);
  assert.doesNotMatch(html, /dayLabel/);
  assert.match(html, /stat-l">Average/);
  assert.match(html, /stat-l">High/);
  assert.match(html, /stat-l">Low/);
  assert.doesNotMatch(html, /7-day average|2&Prime;&ndash;6&Prime;/);
  assert.match(html, /<div class="no-data">Coming soon<\/div>/);
  assert.match(html, /DATA_START = '2026-11-24T06:00:00Z'/);
  assert.doesNotMatch(html, /25\.4/);
  assert.doesNotMatch(html, /WATER_DEPTHS|FOOT_GROUPS|return sum \/ 3|soil-cut|soilGrain|First foot|0-12/);
  assert.match(html, /Soil Moisture/);
  assert.match(html, /blockGrid\(site, 'water'\)/);
  assert.match(html, /'12-6 AM', '6 AM-12 PM', '12-6 PM', '6 PM-12 AM'/);
  assert.match(html, /t_avg/);
  assert.match(html, /water_series/);
  assert.match(html, /WATER_AMBER = '#E0A23B'/);
  assert.match(html, /WATER_STONE = '#DAD6CD'/);
  assert.match(html, /WATER_PAPER = '#F3F1EC'/);
  assert.match(html, /WATER_SKY = '#4C93C9'/);
  assert.match(html, /WATER_INDIGO = '#3B4FD2'/);
  assert.match(html, /WATER_TOP_TICKS = \[20, 25, 30, 35, 40\]/);
  assert.match(html, /WATER_DEEP_TICKS = \[10, 20, 30, 40, 50\]/);
  assert.match(html, /TOP_STOPS = \[\[20, rgbOf\(WATER_AMBER\)\], \[26, rgbOf\(WATER_STONE\)\], \[28, rgbOf\(WATER_PAPER\)\], \[34, rgbOf\(WATER_SKY\)\], \[40, rgbOf\(WATER_INDIGO\)\]\]/);
  assert.match(html, /Top foot/);
  assert.match(html, /14&ndash;33<span class="unit">&Prime;<\/span>/);
  assert.doesNotMatch(html, /Soil water, last 7 days/);
  assert.doesNotMatch(html, /Soil temp at /);
  assert.match(html, />Temp<\/th>/);
  assert.match(html, /2<span class="unit">&Prime;<\/span> soil temp &deg;F/);
  assert.equal((html.match(/&deg;F/g) || []).length, 1);
  assert.match(html, /today-label">Today/);
  assert.match(html, /Math\.round/);
  assert.doesNotMatch(html, /#C9A227|#5E7F3A|#A8841A/);
  assert.doesNotMatch(html, /season-head/);
  assert.doesNotMatch(html, /displayDepth|d - 1/);
  assert.doesNotMatch(html, /depth-toggle|depthToggle|1&ndash;17&Prime;/);
  assert.doesNotMatch(read("netlify/functions/soil-public.js"), /displayDepth/);
  assert.match(read("_redirects"), /^\/api\/soil\s+\/\.netlify\/functions\/soil-public\s+200$/m);
});

test("/soiltemps and /updates use the home page stylesheet, nav and footer", () => {
  const navLabels = (html) => [...html.match(/<ul class="n-links"[\s\S]*?<\/ul>/)[0].matchAll(/>([^<>]+)<\/a>/g)].map((m) => m[1].replace("&amp;", "&"));
  const footLabels = (html) => [...html.match(/<ul class="f-nav">[\s\S]*?<\/ul>/)[0].matchAll(/>([^<>]+)<\/a>/g)].map((m) => m[1].replace("&amp;", "&"));
  const home = read("index.html");
  assert.match(home, /<link rel="stylesheet" href="\/assets\/site\.css">/);
  assert.doesNotMatch(home, /<style>/);
  for (const file of ["soiltemps.html", "updates.html"]) {
    const html = read(file);
    assert.match(html, /<link rel="stylesheet" href="\/assets\/site\.css">/, file);
    assert.deepEqual(navLabels(html), navLabels(home), `${file} nav`);
    assert.deepEqual(footLabels(html), footLabels(home), `${file} footer`);
    assert.match(html, /<script src="\/assets\/nav\.js" defer><\/script>/, file);
    assert.doesNotMatch(html, /fonts\.googleapis|gradient/i, file);
  }
});

test("a 2.5 point rise at 2 inches over 3 hours marks the block where that rise happened", () => {
  const html = read("soiltemps.html");
  const start = html.indexOf("function rainBlocks(points)");
  const end = html.indexOf("\nconst deg", start);
  assert.ok(start > 0 && end > start);
  const rainBlocks = new Function(`
const TZ = 'America/Chicago';
const fmtDayKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const isNum = v => typeof v === 'number' && Number.isFinite(v);
function chicagoHour(iso) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' });
  const part = fmt.formatToParts(new Date(iso)).find(p => p.type === 'hour');
  const h = part ? Number(part.value) : 0;
  return h === 24 ? 0 : h;
}
function chicagoQuarter(iso) { return Math.floor(chicagoHour(iso) / 6); }
${html.slice(start, end)}
return rainBlocks;`)();
  const halfHour = (startIso, values) => values.map((w, i) => ({ t: new Date(Date.parse(startIso) + i * 1800000).toISOString(), w: [w] }));
  assert.deepEqual(rainBlocks(halfHour("2026-11-29T00:00:00Z", [20, 20, 20, 20, 20, 20, 22.5])), ["2026-11-28|3"]);
  assert.deepEqual(rainBlocks(halfHour("2026-11-29T00:00:00Z", [20, 20, 20, 20, 20, 20, 22.4])), []);
  assert.deepEqual(rainBlocks(halfHour("2026-11-29T00:00:00Z", [30, 30, 30, 30, 30, 30, 27])), []);
  assert.deepEqual(rainBlocks(halfHour("2026-12-03T09:00:00Z", [20, 20, 20, 20, 20, 20, 24])), ["2026-12-03|1"]);
  const across = [20, 20, 20, 20, 20, 20, 24, 28, 30, 31, 31.2, 31.4];
  assert.deepEqual(rainBlocks(halfHour("2026-11-29T00:30:00Z", across)), ["2026-11-28|3"]);
  assert.match(html, /fill="#4C93C9"/);
  assert.doesNotMatch(html, /Rainfall|rained|rain drop/i);
});

test("soil_public_sites day cap migration only raises the cap to 366", () => {
  const sql = read("sentek/acre-ops-migrations/20261214230000_soil_public_sites_raise_day_cap.sql");
  const body = sql.replace(/--[^\n]*/g, "");
  assert.match(body, /create or replace function public\.soil_public_sites\(p_days integer default 7\)/);
  assert.match(body, /least\(greatest\(coalesce\(p_days, 7\), 1\), 366\)/);
  assert.doesNotMatch(body, /, 14\)/);
  assert.doesNotMatch(body, /create or replace function public\.soil_ingest|create table|alter table|insert into public\.soil_loggers/i);
});

test("season SQL is a new public read function and does not change ingest", () => {
  const sql = read("sentek/acre-ops-migrations/20261124140000_soil_public_season.sql");
  const body = sql.replace(/--[^\n]*/g, "");
  assert.match(sql, /create function public\.soil_public_season/);
  assert.match(sql, /grant execute on function public\.soil_public_season\(integer\) to anon/);
  assert.doesNotMatch(body, /create or replace function public\.soil_ingest|create table|alter table|insert into public\.soil_loggers/i);
  assert.match(sql, /active and l\.public/);
});
