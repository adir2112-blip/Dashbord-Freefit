// Background service worker

// Local (machine) YYYY-MM-DD — NOT toISOString(), which is UTC and can be off
// by a calendar day for a few hours around Israel midnight.
function localDateStr(d) {
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
}

const CX_BASE = 'https://movement.3cx.eu:5001';
const CX_USER = '1adirlev@targetcall.co.il';
const CX_PASS = 't1YuBY2gKo';
const SUPABASE_URL = 'https://cyabqvtdfskxhxxtlrge.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImN5YWJxdnRkZnNreGh4eHRscmdlIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTgzNzg5NzcsImV4cCI6MjExMzk1NDk3N30.70HVh8AhBYEvagEy9YdT2XqOvE84edWtFtldiboLAbA';

const CX_AGENTS = {
  'נטלי לוי':       '8286',
  'אושרית עזריה':   '8282',
  'רווית מורדכייב': '8234',
  'אריאל אזייב':    '8213',
  'קרן אורמן יהודה': '8256',
};

const SEYATA_BASE = 'https://syatacrm.co.il/S-TCFreeFit';
const SEYATA_AGENT_MAP = {
  '1765965703808025': 'נטלי לוי',
  '1767597713200425': 'אושרית עזריה',
  '1777281114324896': 'רווית מורדכייב',
  '1766313896188966': 'אליסיה ברדה',
  '1779188818326557': 'אריאל אזייב',
  '1796736188716511': 'קרן אורמן יהודה',
};

let cx_token = null;

// Sync sales from Seyata directly (no open tab required)
async function syncSalesFromBackground() {
  try {
    const today = new Date();
    const dateStr = today.getFullYear().toString() +
      String(today.getMonth()+1).padStart(2,'0') +
      String(today.getDate()).padStart(2,'0');
    const todayStr = localDateStr(today);

    const res = await fetch(SEYATA_BASE + '/api/mn_Service_Requests?sr_StatusReason=2&sr_ResponseDate=' + dateStr + '&sr_change_date=' + dateStr + '&_limit=500', { credentials: 'include' });
    if (!res.ok) throw new Error('Seyata error: ' + res.status);
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('Invalid response');

    const salesByAgent = {};
    data.forEach(r => {
      const name = SEYATA_AGENT_MAP[String(r.sr_sub_Treatment)];
      if (!name) return;
      if (!salesByAgent[name]) salesByAgent[name] = { leads: 0, renewals: 0 };
      if (r.sr_Accepted === 3) salesByAgent[name].renewals++;
      else salesByAgent[name].leads++;
    });

    const exRes = await fetch(SUPABASE_URL+'/rest/v1/daily_stats?date=eq.'+todayStr, {
      headers:{'apikey':SUPABASE_KEY,'Authorization':'Bearer '+SUPABASE_KEY,'Prefer':'return=representation'}
    });
    const existData = await exRes.json();
    const existMap = {};
    (existData||[]).forEach(r => existMap[r.agent_name] = r);

    let total = 0;
    for (const [name, s] of Object.entries(salesByAgent)) {
      const total_sales = s.leads + s.renewals;
      const ex = existMap[name];
      if (ex) {
        await fetch(SUPABASE_URL+'/rest/v1/daily_stats?date=eq.'+todayStr+'&agent_name=eq.'+encodeURIComponent(name), {
          method:'PATCH',
          headers:{'apikey':SUPABASE_KEY,'Authorization':'Bearer '+SUPABASE_KEY,'Content-Type':'application/json','Prefer':'return=minimal'},
          body: JSON.stringify({ leads: s.leads, renewals: s.renewals, total_sales })
        });
      } else {
        await fetch(SUPABASE_URL+'/rest/v1/daily_stats', {
          method:'POST',
          headers:{'apikey':SUPABASE_KEY,'Authorization':'Bearer '+SUPABASE_KEY,'Content-Type':'application/json','Prefer':'return=minimal'},
          body: JSON.stringify([{ date:todayStr, agent_name:name, calls:0, hours:0, leads:s.leads, renewals:s.renewals, hmo:0, total_sales, daily_leads:0 }])
        });
      }
      total += total_sales;
    }

    const detail = Object.entries(salesByAgent).map(([n,s])=>n.split(' ')[0]+':'+(s.leads+s.renewals)).join(' | ');
    await chrome.storage.local.set({ lastSaleSync: new Date().toLocaleTimeString('he-IL'), lastSaleCount: total, lastSaleAgents: detail, lastSaleError: '' });
    console.log('[FreeFit BG] ✅ Sales synced:', detail);
    return true;
  } catch(e) {
    console.error('[FreeFit BG] Sales error:', e.message);
    await chrome.storage.local.set({ lastSaleError: e.message });
    return false;
  }
}

// Get token from storage or login
async function getCXToken() {
  // Try stored token first
  const stored = await chrome.storage.local.get(['cx_token']);
  if (stored.cx_token) {
    cx_token = stored.cx_token;
    return cx_token;
  }
  return null;
}

// Login to get new token
async function loginCX() {
  try {
    const res = await fetch(CX_BASE + '/connect/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `client_id=PhoneSystem&grant_type=password&username=${encodeURIComponent(CX_USER)}&password=${encodeURIComponent(CX_PASS)}`
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.access_token) {
      cx_token = 'Bearer ' + data.access_token;
      await chrome.storage.local.set({ cx_token });
      console.log('[FreeFit BG] New 3CX token obtained ✓');
      return cx_token;
    }
  } catch(e) {
    console.log('[FreeFit BG] Login error:', e.message);
  }
  return null;
}

// Sync calls from 3CX
async function syncCallsFromBackground() {
  let token = await getCXToken();
  if (!token) {
    token = await loginCX();
    if (!token) {
      console.log('[FreeFit BG] Cannot get 3CX token');
      return;
    }
  }

  try {
    const today = new Date();
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0);
    const fromStr = new Date(from.getTime()-3*3600000).toISOString();
    const toStr   = new Date(from.getTime()+21*3600000).toISOString();
    const todayStr = localDateStr(today);

    // Get existing rows to preserve sales
    const exRes = await fetch(SUPABASE_URL+'/rest/v1/daily_stats?date=eq.'+todayStr, {
      headers:{'apikey':SUPABASE_KEY,'Authorization':'Bearer '+SUPABASE_KEY,'Prefer':'return=representation'}
    });
    const existData = await exRes.json();
    const existMap = {};
    (existData||[]).forEach(r => existMap[r.agent_name] = r);

    const callsByAgent = {};
    const hoursByAgent = {};

    for (const [name, ext] of Object.entries(CX_AGENTS)) {
      const url = CX_BASE+`/xapi/v1/ReportUserActivity/Pbx.GetUserActivity(`+
        `clientTimeZone='Asia%2FJerusalem',periodFrom=${encodeURIComponent(fromStr)},`+
        `periodTo=${encodeURIComponent(toStr)},groupNumber='',extensionDns='${ext}',`+
        `waitInterval='0%3A00%3A0',includeQueueCalls=true,callArea=2,groupingType=0)?%24top=100&%24skip=0`;

      const res = await fetch(url, { headers:{'Accept':'application/json','Cache-Control':'no-store','Authorization':token} });
      
      if (res.status === 401) {
        // Token expired — login and retry
        cx_token = null;
        await chrome.storage.local.remove('cx_token');
        token = await loginCX();
        if (!token) return;
        const res2 = await fetch(url, { headers:{'Accept':'application/json','Cache-Control':'no-store','Authorization':token} });
        const d2 = await res2.json();
        const active2 = (d2.value||[]).filter(r=>r.AnsweredCount>0);
        callsByAgent[name] = (d2.value||[]).reduce((s,r)=>s+(r.AnsweredCount||0),0);
        if (active2.length>0) {
          const first=new Date(active2[0].DateTimeInterval), last=new Date(active2[active2.length-1].DateTimeInterval);
          hoursByAgent[name] = parseFloat(((last-first)/3600000+1).toFixed(1));
        } else hoursByAgent[name] = 0;
        continue;
      }

      const d = await res.json();
      const active = (d.value||[]).filter(r=>r.AnsweredCount>0);
      callsByAgent[name] = (d.value||[]).reduce((s,r)=>s+(r.AnsweredCount||0),0);
      if (active.length>0) {
        const first=new Date(active[0].DateTimeInterval), last=new Date(active[active.length-1].DateTimeInterval);
        hoursByAgent[name] = parseFloat(((last-first)/3600000+1).toFixed(1));
      } else hoursByAgent[name] = 0;
    }

    // Save to Supabase
    for (const [name, calls] of Object.entries(callsByAgent)) {
      const hours = hoursByAgent[name]||0;
      const ex = existMap[name];
      if (ex) {
        await fetch(SUPABASE_URL+'/rest/v1/daily_stats?date=eq.'+todayStr+'&agent_name=eq.'+encodeURIComponent(name), {
          method:'DELETE', headers:{'apikey':SUPABASE_KEY,'Authorization':'Bearer '+SUPABASE_KEY,'Prefer':'return=minimal'}
        });
        await fetch(SUPABASE_URL+'/rest/v1/daily_stats', {
          method:'POST', headers:{'apikey':SUPABASE_KEY,'Authorization':'Bearer '+SUPABASE_KEY,'Content-Type':'application/json','Prefer':'return=minimal'},
          body: JSON.stringify([{date:todayStr,agent_name:name,calls,hours,leads:ex.leads||0,renewals:ex.renewals||0,hmo:ex.hmo||0,total_sales:ex.total_sales||0,daily_leads:ex.daily_leads||0}])
        });
      } else {
        await fetch(SUPABASE_URL+'/rest/v1/daily_stats', {
          method:'POST', headers:{'apikey':SUPABASE_KEY,'Authorization':'Bearer '+SUPABASE_KEY,'Content-Type':'application/json','Prefer':'return=minimal'},
          body: JSON.stringify([{date:todayStr,agent_name:name,calls,hours,leads:0,renewals:0,hmo:0,total_sales:0,daily_leads:0}])
        });
      }
    }

    const detail = Object.entries(callsByAgent).map(([n,c])=>n.split(' ')[0]+':'+c).join(' | ');
    await chrome.storage.local.set({ lastCallSync: new Date().toLocaleTimeString('he-IL'), lastCallDetail: detail, lastCallError: '' });
    console.log('[FreeFit BG] ✅ Calls synced:', detail);

  } catch(e) {
    console.error('[FreeFit BG] Calls error:', e.message);
    await chrome.storage.local.set({ lastCallError: e.message });
  }
}

// Listen for webRequest to capture token (backup method)
chrome.webRequest?.onBeforeSendHeaders?.addListener(
  (details) => {
    const authHeader = details.requestHeaders?.find(h => h.name.toLowerCase() === 'authorization');
    if (authHeader && authHeader.value.startsWith('Bearer ')) {
      cx_token = authHeader.value;
      chrome.storage.local.set({ cx_token: authHeader.value });
    }
  },
  { urls: ['https://movement.3cx.eu/*'] },
  ['requestHeaders']
);

async function ensureAlarms() {
  // Only create alarms that don't already exist — calling create() on an
  // existing alarm resets its countdown, which can stall periodic sync
  // indefinitely if the service worker wakes for unrelated reasons.
  const wanted = { seyataSync: 10, cxSync: 10, cxReload: 60, midnightReset: 1, selfUpdate: 5 };
  for (const [name, periodInMinutes] of Object.entries(wanted)) {
    const existing = await chrome.alarms.get(name);
    if (!existing) chrome.alarms.create(name, { periodInMinutes });
  }
  console.log('[FreeFit] Alarms ensured ✓');
}

// Run on install AND on every browser/extension startup (covers Reload button too)
chrome.runtime.onInstalled.addListener(ensureAlarms);
chrome.runtime.onStartup.addListener(ensureAlarms);
ensureAlarms();

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'seyataSync') {
    // Runs directly from background — no open Seyata tab required
    const ok = await syncSalesFromBackground();
    maybeSyncIncomingLeads();
    if (!ok) {
      // Fallback: if a Seyata tab happens to be open, sync via content script
      const tabs = await chrome.tabs.query({ url: 'https://syatacrm.co.il/*' });
      if (tabs.length > 0) {
        try {
          await chrome.scripting.executeScript({ target: { tabId: tabs[0].id }, files: ['content.js'] });
        } catch(e) {}
        setTimeout(() => chrome.tabs.sendMessage(tabs[0].id, { action: 'sync' }, ()=>{}), 500);
      }
    }
  }

  if (alarm.name === 'cxSync') {
    // Try background sync first (no need for 3CX tab open)
    await syncCallsFromBackground();
  }

  if (alarm.name === 'cxReload') {
    const tabs = await chrome.tabs.query({ url: 'https://movement.3cx.eu/*' });
    if (tabs.length > 0) {
      const tabId = tabs[0].id;
      // Navigate to User Activity page to trigger token refresh
      await chrome.tabs.update(tabId, { url: 'https://movement.3cx.eu:5001/#/reports/userActivity' });
      console.log('[FreeFit] 3CX navigated to User Activity ✓');
      // Wait for page load then sync
      setTimeout(async () => {
        await syncCallsFromBackground();
        console.log('[FreeFit] Auto-sync after navigation complete ✓');
      }, 15000);
    }
  }

  if (alarm.name === 'midnightReset') {
    const now = new Date();
    const h = now.getHours(), m = now.getMinutes();
    // Run at 00:00-00:01 Israel time
    if (h === 0 && m === 0) {
      await midnightReset();
    }
  }
});

async function midnightReset() {
  try {
    // Get yesterday's date (we're now in the new day)
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = localDateStr(yesterday);
    const todayStr = localDateStr(new Date());

    console.log('[FreeFit] Midnight reset — clearing', todayStr, '(keeping', yesterdayStr, ')');

    // Delete today's rows (which are actually yesterday's data carried over)
    const res = await fetch(SUPABASE_URL + '/rest/v1/daily_stats?date=eq.' + todayStr, {
      method: 'DELETE',
      headers: { 'apikey': SUPABASE_KEY, 'Authorization': 'Bearer ' + SUPABASE_KEY, 'Prefer': 'return=minimal' }
    });
    console.log('[FreeFit] ✅ Midnight reset complete, status:', res.status);
    await chrome.storage.local.set({ lastMidnightReset: todayStr });
  } catch(e) {
    console.error('[FreeFit] Midnight reset error:', e.message);
  }
}

// ── עדכון עצמי אוטומטי ──
// משימה מתוזמנת במחשב (auto-update/setup-auto-update.bat) מושכת את הקבצים העדכניים מ-GitHub.
// כאן התוסף בודק כל 5 דקות אם ה-manifest.json בדיסק בגרסה חדשה מזו שרצה עכשיו, ואם כן טוען את עצמו מחדש.
async function checkSelfUpdate() {
  try {
    const res = await fetch(chrome.runtime.getURL('manifest.json') + '?t=' + Date.now(), { cache: 'no-store' });
    const onDisk = (await res.json()).version;
    const running = chrome.runtime.getManifest().version;
    if (onDisk && onDisk !== running) {
      console.log('[AutoUpdate] גרסה חדשה בדיסק', running, '→', onDisk, '— טוען מחדש');
      await chrome.storage.local.set({ lastSelfUpdate: new Date().toLocaleString('he-IL') + ' · ' + running + ' → ' + onDisk });
      chrome.runtime.reload();
    }
  } catch (e) {
    console.log('[AutoUpdate] בדיקה נכשלה:', e.message);
  }
}
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === 'selfUpdate') checkSelfUpdate(); });

// ── Incoming leads per day (same filters as the Seyata board card
//    "סה"כ לידים שהגיעו החודש"). If that card's filters change, update here. ──
const LEADS_FILTER = {
  leadStatus: 1,                                  // נקלט תקין
  statusReasons: [1, 2, 4, 5, 6, 7],              // אין מענה, נמכר, המשך טיפול, סירוב, קשר ראשוני, הצעת מחיר
  excludedSubStatus: [36, 43, 17, 38, 32, 35, 34, 45, 48],
  excludedProvider: 'db1f3164-28ef-4f87-a4a2-bfcd5ce64d14',   // גלסיקס לקוח נטש
  companyField: '1763884615410954',
  excludedCompanies: ['כללית אקטיב', 'מאוחדת', 'לאומית FIT', 'רכישת מנוי פרטי לאחר מנוי חברה', 'שיקומי', 'SHIKOMI'],
  typeField: '1764836480580709',
  excludedTypes: ['1764836496628453'],            // חידוש מנוי
};
const CLOSED_FILTER = { subStatus: 15, newSaleType: '1764836490286893' };   // נמכר + סוג מכירה "מנוי חדש"
const INS_FIELDS = {
  type: '1763884615410954',   // שם חברה (חבר / בהצדעה / חבר מביא חבר / חברה ...)
  club: '1788852255909448',   // חברה\מועדון צרכנות (B.G / amigo ...)
  plan: '1763884601427610',   // שם מסלול שהוצע ללקוח
};

async function seyataJson(query) {
  const res = await fetch(SEYATA_BASE + '/api/mn_Service_Requests?' + query, { credentials: 'include' });
  if (!res.ok) throw new Error('Seyata ' + res.status);
  const data = JSON.parse((await res.text()).replace(/:(\d{16,})/g, ':"$1"'));
  if (!Array.isArray(data)) throw new Error('Seyata: bad response');
  return data;
}

async function syncIncomingLeads() {
  // Daily sync: only the current month is written. A month is "locked" once it ends:
  // its last sync (last working day) stays as the month-end snapshot.
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth(), 1);
  return syncLeadsRange(from, now);
}
// Core sync for an arbitrary [from, to] range. Used by the daily sync (current month)
// and by the one-time historical backfill (called month-by-month).
async function syncLeadsRange(from, to) {
  try {
    const now = to;
    const ymd = d => localDateStr(d).replace(/-/g, '');
    const range = 'sr_CreationDate.gte=' + ymd(from) + '&sr_CreationDate.lte=' + ymd(now);

    const all = await seyataJson(range + '&_limit=20000');
    const F = LEADS_FILTER;
    const base = all.filter(r =>
      r.sr_LeadStatus == F.leadStatus &&
      F.statusReasons.includes(+r.sr_StatusReason) &&
      r.sr_sub_Treatment != null && String(r.sr_sub_Treatment) !== '0' &&
      !F.excludedSubStatus.includes(+r.sr_SubStatusReason) &&
      r.sr_LeadProvider !== F.excludedProvider);

    const excluded = new Set();
    const dyn = async (olt, value) => {
      const q = range + '&$custom$whereDynamic=' + encodeURIComponent(JSON.stringify({ piOlt: olt, piValue: value })) + '&_select=sr_ID&_limit=20000';
      (await seyataJson(q)).forEach(r => excluded.add(String(r.sr_ID)));
    };
    for (const c of F.excludedCompanies) await dyn(F.companyField, c);
    await dyn(F.typeField, F.excludedTypes);

    const leads = base.filter(r => !excluded.has(String(r.sr_ID)));

    // Closed = Seyata card "לידים החודש שנסגרו": created in range, sub-status נמכר (15),
    // sale type מנוי חדש. Its filters differ from the leads card on purpose (Adir's 65% calc).
    const newSale = new Set();
    (await seyataJson(range + '&$custom$whereDynamic=' + encodeURIComponent(JSON.stringify({ piOlt: F.typeField, piValue: [CLOSED_FILTER.newSaleType] })) + '&_select=sr_ID&_limit=20000'))
      .forEach(r => newSale.add(String(r.sr_ID)));
    const closedRecs = all.filter(r => +r.sr_SubStatusReason === CLOSED_FILTER.subStatus && newSale.has(String(r.sr_ID)));
    const leadIds = new Set(leads.map(r => String(r.sr_ID)));
    const closedIds = new Set(closedRecs.map(r => String(r.sr_ID)));
    const recs = leads.concat(closedRecs.filter(r => !leadIds.has(String(r.sr_ID))));

    // Extra dimensions for the insights page (order-line fields + lookup names)
    const get = async path => {
      const res = await fetch(SEYATA_BASE + '/api/' + path, { credentials: 'include' });
      if (!res.ok) throw new Error('Seyata ' + res.status);
      return JSON.parse((await res.text()).replace(/:(\d{16,})/g, ':"$1"'));
    };
    const minId = recs.reduce((m, r) => Math.min(m, +r.sr_ID), Infinity);
    const olValues = async (olt) => {
      const map = {};
      if (!isFinite(minId)) return map;
      const names = {};
      (await get('ft_Product_File?pf_oltID=' + olt)).forEach(p => { names[p.pf_ID] = p.pf_ProductDescription; });
      (await get('ft_Order_Lines?ol_oltID=' + olt + '&ol_requestID.gte=' + minId + '&_limit=50000'))
        .forEach(o => { const v = names[o.ol_pfDescOrFreeText] || String(o.ol_pfDescOrFreeText || '').trim(); if (v) map[String(o.ol_requestID)] = v; });
      return map;
    };
    const typeOf = await olValues(INS_FIELDS.type);
    const clubOf = await olValues(INS_FIELDS.club);
    const planOf = await olValues(INS_FIELDS.plan);
    const stName = {}, subName = {}, provName = {};
    (await get('status_reasons_management?_limit=200')).forEach(x => { stName[x.srm_reason_code] = String(x.srm_reason).trim(); });
    (await get('sub_status_reasons_management?_limit=500')).forEach(x => { subName[x.ssrm_reason_code] = String(x.ssrm_reason).trim(); });
    (await get('lead_providers?_limit=100')).forEach(x => { provName[x.id] = String(x.ml_Name).trim(); });

    const byDay = {};
    const emptyIns = () => ({ type: {}, club: {}, prov: {}, st: {}, ref: {}, hour: {}, plan: {}, open: {}, list: [] });
    for (let d = new Date(from); d <= now; d.setDate(d.getDate() + 1)) byDay[localDateStr(d)] = { leads: 0, closed: 0, by_agent: {}, ins: emptyIns() };
    const lc = (obj, k, inL, inC) => { const o = obj[k] || (obj[k] = { l: 0, c: 0 }); if (inL) o.l++; if (inC) o.c++; };
    const inc = (obj, k) => { obj[k] = (obj[k] || 0) + 1; };
    recs.forEach(r => {
      const c = String(r.sr_CreationDate);
      const key = c.slice(0, 4) + '-' + c.slice(4, 6) + '-' + c.slice(6, 8);
      const day = byDay[key];
      if (!day) return;
      const id = String(r.sr_ID);
      const st = +r.sr_StatusReason;
      const inL = leadIds.has(id), inC = closedIds.has(id);
      if (inL) day.leads++;
      if (inC) day.closed++;
      const agent = SEYATA_AGENT_MAP[String(r.sr_sub_Treatment)] || 'אחר';
      lc(day.by_agent, agent, inL, inC);
      const I = day.ins;
      lc(I.type, typeOf[id] || 'לא צוין', inL, inC);
      lc(I.club, clubOf[id] || 'לא צוין', inL, inC);
      lc(I.prov, provName[r.sr_LeadProvider] || (r.sr_Lead ? 'אחר' : 'פנייה ידנית'), inL, inC);
      lc(I.hour, String(parseInt(String(r.sr_CreationTime || '0').padStart(6, '0').slice(0, 2), 10)), inL, inC);
      if (inL) inc(I.st, stName[st] || String(st));
      if (inL && st === 5) inc(I.ref, subName[+r.sr_SubStatusReason] || 'ללא סיבה');
      if (inC && planOf[id]) inc(I.plan, planOf[id]);
      if (inL && !inC && st !== 5 && st !== 2) inc(I.open, agent);
      // Lead list for the dashboard's compare popup (no names/phones — request id only).
      // c=1: counted as closed; x=1: closed but not part of the leads count.
      I.list.push({ i: +r.sr_ID, t: String(r.sr_CreationTime || '').padStart(6, '0').slice(0, 4), a: agent, y: typeOf[id] || '', k: clubOf[id] || '', s: stName[st] || String(st), r: st === 5 ? (subName[+r.sr_SubStatusReason] || '') : '', c: inC ? 1 : 0, x: inL ? 0 : 1 });
    });

    const rows = Object.entries(byDay).map(([date, v]) => ({ date, leads: v.leads, closed: v.closed, by_agent: v.by_agent, ins: v.ins, updated_at: new Date().toISOString() }));
    const up = await fetch(SUPABASE_URL + '/rest/v1/daily_incoming_leads?on_conflict=date', {
      method: 'POST',
      headers: { 'apikey': SUPABASE_KEY, 'Authorization': 'Bearer ' + SUPABASE_KEY, 'Content-Type': 'application/json', 'Prefer': 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(rows),
    });
    if (!up.ok) throw new Error('Supabase ' + up.status);
    console.log('[FreeFit] Incoming leads synced:', rows.length, 'days');
  } catch (e) {
    console.warn('[FreeFit] Incoming leads sync failed:', e.message);
  }
}
// ── Renewals: "פגי תוקף" import batches on the Seyata renewals board ──
// Relevant = every status except כפול (8), לקוח קיים (9), שירות לקוחות (10); closed = נמכר (2).
const RENEWALS_BOARD = '94a97252-85fe-4023-9077-9267b6613497';
const RENEWAL_EXCLUDED_STATUS = [8, 9, 10];
async function syncRenewals(opts) {
  try {
    const get = async path => {
      const res = await fetch(SEYATA_BASE + '/api/' + path, { credentials: 'include' });
      if (!res.ok) throw new Error('Seyata ' + res.status);
      return JSON.parse((await res.text()).replace(/:(\d{16,})/g, ':"$1"'));
    };
    // Batches = import names used by the board's cards; keep the 3 newest
    const batches = {};
    (await get('info_components?ic_board_ID=' + RENEWALS_BOARD)).forEach(c => (c.ic_where || []).forEach(w => {
      if (w.key === 'importName' && Array.isArray(w.value)) w.value.forEach(v => { if (v && v.id) batches[v.id] = String(v.caption || '').trim(); });
    }));
    const allIds = Object.keys(batches).map(Number).sort((a, b) => b - a);
    const ids = (opts && opts.all) ? allIds : allIds.slice(0, 3);
    const agentName = {};
    (await get('sr_Sub_Treatment?_limit=500')).forEach(a => {
      const n = String(a.sst_Description || '').trim();
      if (a.sst_agent_ccid) agentName[String(a.sst_agent_ccid)] = n;
      if (a.sst_sub_Treatment) agentName[String(a.sst_sub_Treatment)] = n;
    });
    Object.assign(agentName, SEYATA_AGENT_MAP);
    const stName = {}, subName = {};
    (await get('status_reasons_management?_limit=200')).forEach(x => { stName[x.srm_reason_code] = String(x.srm_reason).trim(); });
    (await get('sub_status_reasons_management?_limit=500')).forEach(x => { subName[x.ssrm_reason_code] = String(x.ssrm_reason).trim(); });
    const rows = [];
    for (const id of ids) {
      const recs = await seyataJson('sr_import_id=' + id + '&_limit=20000');
      const by_agent = {}, by_status = {}, list = [];
      let relevant = 0, closed = 0;
      recs.forEach(r => {
        const st = +r.sr_StatusReason;
        const sName = stName[st] || String(st);
        by_status[sName] = (by_status[sName] || 0) + 1;
        const rel = !RENEWAL_EXCLUDED_STATUS.includes(st);
        const agent = agentName[String(r.sr_sub_Treatment)] || (r.sr_sub_Treatment && String(r.sr_sub_Treatment) !== '0' ? 'אחר' : 'לא שויך');
        if (rel) {
          relevant++;
          const a = by_agent[agent] || (by_agent[agent] = { l: 0, c: 0 });
          a.l++;
          if (st === 2) { a.c++; closed++; }
        }
        list.push({ i: +r.sr_ID, a: agent, s: sName, r: subName[+r.sr_SubStatusReason] || '', x: rel ? 0 : 1 });
      });
      rows.push({ batch_id: id, name: batches[id], total: recs.length, relevant, closed, by_agent, by_status, list, updated_at: new Date().toISOString() });
    }
    if (!rows.length) return;
    const up = await fetch(SUPABASE_URL + '/rest/v1/renewal_batches?on_conflict=batch_id', {
      method: 'POST',
      headers: { 'apikey': SUPABASE_KEY, 'Authorization': 'Bearer ' + SUPABASE_KEY, 'Content-Type': 'application/json', 'Prefer': 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(rows),
    });
    if (!up.ok) throw new Error('Supabase ' + up.status);
    console.log('[FreeFit] Renewals synced:', rows.map(r => r.name).join(', '));
  } catch (e) {
    console.warn('[FreeFit] Renewals sync failed:', e.message);
  }
}

// ── One-time historical backfill (triggered from the extension popup) ──
// Pulls past months from Seyata into daily_incoming_leads (leads/close-rate/club)
// and all renewal batches into renewal_batches. Idempotent: safe to re-run / resume.
async function setBF(status, extra) {
  await chrome.storage.local.set(Object.assign({ backfillStatus: status, backfillTs: Date.now() }, extra || {}));
}
async function backfillLeads(startYmd) {
  const start = new Date((startYmd || '2026-01-01') + 'T12:00:00');
  const now = new Date();
  const months = [];
  let cur = new Date(start.getFullYear(), start.getMonth(), 1);
  while (cur <= now) { months.push(new Date(cur)); cur.setMonth(cur.getMonth() + 1); }
  let done = 0;
  for (const mStart of months) {
    const mEnd = new Date(mStart.getFullYear(), mStart.getMonth() + 1, 0);
    const to = mEnd > now ? now : mEnd;
    await setBF('לידים ' + localDateStr(mStart).slice(0, 7) + ' (' + (done + 1) + '/' + months.length + ')');
    try { await syncLeadsRange(mStart, to); } catch (e) { console.warn('[FreeFit] backfill leads', localDateStr(mStart), e.message); }
    done++;
    await new Promise(r => setTimeout(r, 1500));
  }
}
async function runBackfill(fromYmd) {
  try {
    await chrome.storage.local.set({ backfillError: '', backfillDone: 0 });
    await setBF('מתחיל…');
    await backfillLeads(fromYmd || '2026-01-01');
    await setBF('חידושים…');
    try { await syncRenewals({ all: true }); } catch (e) { console.warn('[FreeFit] backfill renewals', e.message); }
    await setBF('✅ הסתיים', { backfillDone: Date.now() });
  } catch (e) {
    await setBF('❌ שגיאה', { backfillError: String((e && e.message) || e) });
  }
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.action === 'backfill') { runBackfill(msg.from); sendResponse({ started: true }); return true; }
});

// Leads sync runs only Sun–Thu 09:00–18:59, at most once an hour (to keep Supabase traffic low)
async function maybeSyncIncomingLeads() {
  const now = new Date();
  const day = now.getDay(), hour = now.getHours();
  if (day > 4 || hour < 9 || hour > 18) return;
  const { leadsLastSync = 0 } = await chrome.storage.local.get('leadsLastSync');
  if (Date.now() - leadsLastSync < 55 * 60 * 1000) return;
  await chrome.storage.local.set({ leadsLastSync: Date.now() });
  syncIncomingLeads();
  syncRenewals();
}
maybeSyncIncomingLeads();
