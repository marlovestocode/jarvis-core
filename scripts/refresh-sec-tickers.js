'use strict';
// Refreshes <data>/stockman.sec-tickers.json (SEC's ticker to company-ID list) for the research agent. Run it under plain Node, not Electron:
// www.sec.gov answers HTTP 403 to Electron's TLS stack (CL-0103). Public data, one request, generic client name with no contact detail.
//   node scripts/refresh-sec-tickers.js            (data folder: %APPDATA%\jarvis-core, or JARVIS_DATA_DIR)
const fs = require('node:fs');
const path = require('node:path');
const UA = 'JARVIS-StockMan-research (personal, non-commercial)';
(async () => {
  const dir = process.env.JARVIS_DATA_DIR || path.join(process.env.APPDATA || '', 'jarvis-core');
  const res = await fetch('https://www.sec.gov/files/company_tickers.json', { headers: { 'User-Agent': UA, Accept: 'application/json' }, redirect: 'manual' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const n = Object.keys(json).length;
  if (!(n > 1000)) throw new Error(`only ${n} companies in the answer; not saved`);
  const file = path.join(dir, 'stockman.sec-tickers.json');
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(json)); fs.renameSync(`${file}.tmp`, file);
  console.log(`saved ${n} companies to ${file}`);
})().catch(err => { console.error(`could not refresh: ${err.message}`); process.exit(1); });
