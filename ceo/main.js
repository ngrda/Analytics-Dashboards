
// ---------- Data loading ----------
const CSV_PATHS = {
  sales: '../data/clean/sales.csv',
  customers: '../data/clean/customers.csv',
  costs: '../data/clean/costs.csv',
  operations: '../data/clean/operations.csv'
};

// Traffic-light thresholds used by the Red flags tab (percentages).
const THRESHOLDS = {
  returnCancelRate: { warn: 5, bad: 8 },
  delayRate: { warn: 5, bad: 10 },

  unallocatedCost: { warn: 1, bad: 5 }     // share of total cost with no area
};

const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function fetchCsv(path) {
  return fetch(path)
    .then(r => {
      if (!r.ok) throw new Error(`Could not read ${path} (HTTP ${r.status})`);
      return r.text();
    })
    .then(text => Papa.parse(text, { header: true, dynamicTyping: true, skipEmptyLines: true }).data);
}

async function loadAllData() {
  const [sales, customers, costs, operations] = await Promise.all([
    fetchCsv(CSV_PATHS.sales), fetchCsv(CSV_PATHS.customers),
    fetchCsv(CSV_PATHS.costs), fetchCsv(CSV_PATHS.operations)
  ]);
  return { sales, customers, costs, operations };
}

// ---------- Formatting ----------
function fmtMoneyAbbrev(n) {
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  if (a >= 1e6) return sign + '$' + (a / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return sign + '$' + (a / 1e3).toFixed(1) + 'K';
  return sign + '$' + a.toFixed(0);
}
function fmtMoneyInt(n) { return (n < 0 ? '-' : '') + '$' + Math.round(Math.abs(n)).toLocaleString('en-US'); }
function fmtInt(n) { return Math.round(n).toLocaleString('en-US'); }
function fmtPct(n, d = 1) { return n.toFixed(d) + '%'; }
function monthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}
function monthShort(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} '${String(y).slice(2)}`;
}

// Assigns unlabeled cost lines to the only area of the same type missing that month.
function reclassifyCosts(costs) {
  const rows = costs
    .filter(c => typeof c.date === 'string' && typeof c.amount === 'number')
    .map(c => ({ ym: c.date.slice(0, 7), area: c.area || 'Not specified', type: c.cost_type, amount: c.amount, reclassified: false }));

  const knownByType = {};
  rows.forEach(r => {
    if (r.area === 'Not specified') return;
    (knownByType[r.type] = knownByType[r.type] || new Set()).add(r.area);
  });
  const present = {};
  rows.forEach(r => { if (r.area !== 'Not specified') present[r.ym + '|' + r.area] = true; });

  rows.forEach(r => {
    if (r.area !== 'Not specified') return;
    const candidates = [...(knownByType[r.type] || [])].filter(a => !present[r.ym + '|' + a]);
    if (candidates.length === 1) {
      r.area = candidates[0];
      r.reclassified = true;
      present[r.ym + '|' + r.area] = true;
    } else {
      r.area = 'Unallocated';
    }
  });
  return rows;
}

// One pass over the CSVs, grouped by month and day.
function buildModel(sales, customers, costs, operations) {
  const segByCustomer = {};
  customers.forEach(c => { segByCustomer[c.customer_id] = c.segment || 'Not specified'; });
  const opsById = {};
  operations.forEach(o => { opsById[o.order_id] = o; });

  const costRows = reclassifyCosts(costs);
  const validSales = sales.filter(s => typeof s.date === 'string' && typeof s.total === 'number');

  const yms = validSales.map(s => s.date.slice(0, 7)).sort();
  const months = [];
  if (yms.length) {
    let [y, m] = yms[0].split('-').map(Number);
    const [ey, em] = yms[yms.length - 1].split('-').map(Number);
    while (y < ey || (y === ey && m <= em)) {
      months.push(`${y}-${String(m).padStart(2, '0')}`);
      m++; if (m > 12) { m = 1; y++; }
    }
  }

  const byDay = {};
  const byMonth = {};
  months.forEach(ym => {
    byMonth[ym] = { revenue: 0, orders: 0, custSet: new Set(), cat: {}, ch: {}, city: {}, seg: {}, segCust: {},
                    matched: 0, bad: 0, delayed: 0, lost: 0, cost: 0, costArea: {} };
  });
  const add = (obj, k, v) => { obj[k] = (obj[k] || 0) + v; };

  validSales.forEach(s => {
    const b = byMonth[s.date.slice(0, 7)];
    if (!b) return;
    b.revenue += s.total;
    b.orders += 1;
    b.custSet.add(s.customer_id);
    const bd = byDay[s.date] || (byDay[s.date] = { revenue: 0, orders: 0, custSet: new Set() });
    bd.revenue += s.total; bd.orders += 1; bd.custSet.add(s.customer_id);
    add(b.cat, s.category || 'Not specified', s.total);
    add(b.ch, s.channel || 'Not specified', s.total);
    add(b.city, s.sale_city || 'Not specified', s.total);
    const seg = segByCustomer[s.customer_id] || 'Not specified';
    add(b.seg, seg, s.total);
    (b.segCust[seg] = b.segCust[seg] || new Set()).add(s.customer_id);

    const op = opsById[s.order_id];
    if (op) {
      b.matched += 1;
      const isBad = op.returned === 1 || op.shipping_status === 'Cancelled' || op.shipping_status === 'Returned';
      if (isBad) { b.bad += 1; b.lost += s.total; }
      if (op.shipping_status === 'Delayed') b.delayed += 1;
    }
  });

  costRows.forEach(r => {
    const b = byMonth[r.ym];
    if (!b) return;
    b.cost += r.amount;
    add(b.costArea, r.area, r.amount);
  });

  return {
    months, byMonth, byDay,
    stats: {
      orders: validSales.length,
      customers: customers.length,
      ordersWithOps: validSales.filter(s => opsById[s.order_id]).length,
      reclassifiedCount: costRows.filter(r => r.reclassified).length,
      reclassifiedAmount: costRows.filter(r => r.reclassified).reduce((s, r) => s + r.amount, 0),
      unallocatedAmount: costRows.filter(r => r.area === 'Unallocated').reduce((s, r) => s + r.amount, 0),
      totalCosts: costRows.reduce((s, r) => s + r.amount, 0),
      totalRevenue: validSales.reduce((s, r) => s + r.total, 0)
    }
  };
}

function sumMaps(list) {
  const out = {};
  list.forEach(m => Object.keys(m).forEach(k => { out[k] = (out[k] || 0) + m[k]; }));
  return out;
}

// KPIs for any list of months. Net revenue only deducts orders found in operations.csv.
function aggregateWindow(model, monthList) {
  const bs = monthList.map(m => model.byMonth[m]);
  const revenue = bs.reduce((s, b) => s + b.revenue, 0);
  const orders = bs.reduce((s, b) => s + b.orders, 0);
  const cost = bs.reduce((s, b) => s + b.cost, 0);
  const costArea = sumMaps(bs.map(b => b.costArea));
  const custSet = new Set();
  bs.forEach(b => b.custSet.forEach(c => custSet.add(c)));
  const segCust = {};
  bs.forEach(b => Object.keys(b.segCust).forEach(seg => {
    segCust[seg] = segCust[seg] || new Set();
    b.segCust[seg].forEach(c => segCust[seg].add(c));
  }));
  const matched = bs.reduce((s, b) => s + b.matched, 0);
  const bad = bs.reduce((s, b) => s + b.bad, 0);
  const delayed = bs.reduce((s, b) => s + b.delayed, 0);
  const lost = bs.reduce((s, b) => s + b.lost, 0);

  return {
    months: monthList, custSet,
    revenue, orders, aov: orders ? revenue / orders : 0,
    active: custSet.size,
    revPerCustomer: custSet.size ? revenue / custSet.size : 0,
    cost, costArea,
    netRevenue: revenue - lost,
    costRatio: revenue ? (cost / revenue) * 100 : null,
    matched, bad, delayed, lost,
    badRate: matched ? (bad / matched) * 100 : null,
    delayRate: matched ? (delayed / matched) * 100 : null,
    lostPct: revenue ? (lost / revenue) * 100 : null,
    cat: sumMaps(bs.map(b => b.cat)),
    ch: sumMaps(bs.map(b => b.ch)),
    city: sumMaps(bs.map(b => b.city)),
    seg: sumMaps(bs.map(b => b.seg)),
    segCustCount: Object.fromEntries(Object.keys(segCust).map(k => [k, segCust[k].size])),
    monthly: {
      revenue: monthList.map(m => model.byMonth[m].revenue),
      cost: monthList.map(m => model.byMonth[m].cost),
      net: monthList.map(m => model.byMonth[m].revenue - model.byMonth[m].lost),
      costRatio: monthList.map(m => model.byMonth[m].revenue ? (model.byMonth[m].cost / model.byMonth[m].revenue) * 100 : null),
      orders: monthList.map(m => model.byMonth[m].orders),
      active: monthList.map(m => model.byMonth[m].custSet.size),
      aov: monthList.map(m => model.byMonth[m].orders ? model.byMonth[m].revenue / model.byMonth[m].orders : null),
      badRate: monthList.map(m => model.byMonth[m].matched ? (model.byMonth[m].bad / model.byMonth[m].matched) * 100 : null),
      delayRate: monthList.map(m => model.byMonth[m].matched ? (model.byMonth[m].delayed / model.byMonth[m].matched) * 100 : null)
    }
  };
}

// Current and previous windows of L months. Retention needs one extra window to compare.
function getWindows(model, L, endIdx) {
  if (endIdx < 2 * L - 1) return null;
  const cur = model.months.slice(endIdx - L + 1, endIdx + 1);
  const prev = model.months.slice(endIdx - 2 * L + 1, endIdx - L + 1);
  const curAgg = aggregateWindow(model, cur);
  const prevAgg = aggregateWindow(model, prev);
  let kept = 0;
  prevAgg.custSet.forEach(c => { if (curAgg.custSet.has(c)) kept++; });
  curAgg.retention = prevAgg.active ? (kept / prevAgg.active) * 100 : null;
  prevAgg.retention = null;
  if (endIdx >= 3 * L - 1) {
    const older = aggregateWindow(model, model.months.slice(endIdx - 3 * L + 1, endIdx - 2 * L + 1));
    let stayed = 0;
    older.custSet.forEach(c => { if (prevAgg.custSet.has(c)) stayed++; });
    prevAgg.retention = older.active ? (stayed / older.active) * 100 : null;
  }
  return { cur: curAgg, prev: prevAgg, ctx: curAgg, mode: 'period' };
}

function dayMetrics(model, ym) {
  const [y, m] = ym.split('-').map(Number);
  const n = new Date(y, m, 0).getDate();
  const out = { revenue: [], orders: [], active: [], aov: [], rpc: [] };
  for (let d = 1; d <= n; d++) {
    const b = model.byDay[`${ym}-${String(d).padStart(2, '0')}`];
    const rev = b ? b.revenue : 0, o = b ? b.orders : 0, a = b ? b.custSet.size : 0;
    out.revenue.push(rev); out.orders.push(o); out.active.push(a);
    out.aov.push(o ? rev / o : null); out.rpc.push(a ? rev / a : null);
  }
  return out;
}

// A single month vs the month before, with daily series.
function getMonthWindow(model, idx) {
  if (idx < 1 || idx >= model.months.length) return null;
  const curAgg = aggregateWindow(model, [model.months[idx]]);
  const prevAgg = aggregateWindow(model, [model.months[idx - 1]]);
  curAgg.retention = null;
  curAgg.daily = dayMetrics(model, model.months[idx]);
  prevAgg.daily = dayMetrics(model, model.months[idx - 1]);
  const ctx = aggregateWindow(model, model.months.slice(Math.max(0, idx - 11), idx + 1));
  return { cur: curAgg, prev: prevAgg, ctx, mode: 'month' };
}

function validMonthIndexes(model) {
  const out = [];
  for (let i = 1; i < model.months.length; i++) out.push(i);
  return out;
}

function validEndIndexes(model, L) {
  const out = [];
  for (let i = 2 * L - 1; i < model.months.length; i++) out.push(i);
  return out;
}

const pctChange = (cur, prev) => (prev ? ((cur - prev) / Math.abs(prev)) * 100 : null);

// ---------- Status rules ----------
function statusGrowth(g) { return g == null ? 'warn' : g >= 5 ? 'good' : g >= 0 ? 'warn' : 'bad'; }
function statusMarginDelta(pts) { return pts == null ? 'warn' : pts >= 0 ? 'good' : pts > -2 ? 'warn' : 'bad'; }
function statusCost(v) { return v == null ? 'warn' : v > 100 ? 'bad' : v > 90 ? 'warn' : 'good'; }
function statusRateHigh(v, t) { return v == null ? 'warn' : v >= t.bad ? 'bad' : v >= t.warn ? 'warn' : 'good'; }

// ---------- Rotating insights ----------
function buildInsights(w, L) {
  const { cur, prev } = w;
  const rg = pctChange(cur.revenue, prev.revenue);
  const dirWord = g => g == null ? 'flat' : g >= 0 ? 'up' : 'down';
  const out = [];

  const isMonth = w.mode === 'month';
  const spanTxt = isMonth ? `in ${monthLabel(cur.months[0])}` : `over the last ${L} months`;
  const prevTxt = isMonth ? monthLabel(prev.months[0]) : `the previous ${L}`;
  out.push(`Revenue was ${fmtMoneyAbbrev(cur.revenue)} ${spanTxt}, ${dirWord(rg)}${rg == null ? '' : ' ' + Math.abs(rg).toFixed(1) + '%'} vs ${prevTxt} (${fmtMoneyAbbrev(prev.revenue)}).`);

  out.push(`Total costs are ${fmtMoneyAbbrev(cur.cost)}, ${fmtPct(cur.costRatio, 0)} of gross revenue. Cost and campaign data do not reconcile, so read this with caution.`);

  const cats = Object.keys(cur.cat).filter(c => c !== 'Not specified' && prev.cat[c]);
  if (cats.length > 1) {
    const growth = cats.map(c => ({ c, g: pctChange(cur.cat[c], prev.cat[c]) })).sort((a, b) => b.g - a.g);
    const top = growth[0], low = growth[growth.length - 1];
    out.push(`${top.c} grew the most (${top.g >= 0 ? '+' : ''}${top.g.toFixed(1)}%); ${low.c} is the weakest category (${low.g >= 0 ? '+' : ''}${low.g.toFixed(1)}%).`);
  }

  const ag = pctChange(cur.active, prev.active);
  const vipRev = cur.seg['VIP'] ? (cur.seg['VIP'] / cur.revenue) * 100 : null;
  out.push(`${fmtInt(cur.active)} active customers (${ag >= 0 ? '+' : ''}${ag.toFixed(1)}%)${cur.retention != null ? `; ${cur.retention.toFixed(0)}% of the previous period's customers bought again` : ''}${vipRev != null ? `${cur.retention != null ? ', and' : ';'} customers currently labeled VIP generate ${vipRev.toFixed(0)}% of revenue` : ''}.`);

  if (cur.badRate != null) {
    out.push(`${fmtPct(cur.badRate)} of orders are returned or cancelled (at least ${fmtMoneyAbbrev(cur.lost)} of revenue) and ${fmtPct(cur.delayRate)} are marked as delayed.`);
  }
  return out;
}

// ---------- Red flags scorecard ----------
function buildScorecard(w) {
  const { cur, prev } = w;
  const rows = [];
  const dir = (v, higherIsBetter) => (v == null || isNaN(v) || v === 0) ? null : (higherIsBetter ? v > 0 : v < 0);

  const rg = pctChange(cur.revenue, prev.revenue);
  rows.push({ name: 'Revenue', cur: fmtMoneyAbbrev(cur.revenue), prev: fmtMoneyAbbrev(prev.revenue), change: fmtChange(rg, '%'), good: dir(rg, true), status: statusGrowth(rg), rule: 'Green ≥ +5%, red < 0%' });

  const ng = pctChange(cur.netRevenue, prev.netRevenue);
  rows.push({ name: 'Net revenue (est.)', cur: fmtMoneyAbbrev(cur.netRevenue), prev: fmtMoneyAbbrev(prev.netRevenue), change: fmtChange(ng, '%'), good: dir(ng, true), status: statusGrowth(ng), rule: 'Green ≥ +5%, red < 0%' });

  const cr = cur.costRatio - prev.costRatio;
  rows.push({ name: 'Total cost / revenue', cur: fmtPct(cur.costRatio, 0), prev: fmtPct(prev.costRatio, 0), change: fmtChange(cr, ' pts'), good: dir(cr, false), status: statusCost(cur.costRatio), rule: 'Red above 100%, amber above 90%' });

  const ag = pctChange(cur.active, prev.active);
  rows.push({ name: 'Active customers', cur: fmtInt(cur.active), prev: fmtInt(prev.active), change: fmtChange(ag, '%'), good: dir(ag, true), status: ag == null ? 'warn' : ag >= 2 ? 'good' : ag >= 0 ? 'warn' : 'bad', rule: 'Green ≥ +2%, red < 0%' });
  if (cur.retention != null) {
    const d = prev.retention == null ? null : cur.retention - prev.retention;
    rows.push({ name: 'Customer retention', cur: fmtPct(cur.retention, 0), prev: prev.retention == null ? '—' : fmtPct(prev.retention, 0), change: fmtChange(d, ' pts'), good: dir(d, true), status: d == null ? 'warn' : statusMarginDelta(d), rule: 'Vs previous window of equal length; red if down 2+ pts' });
  }

  const aovG = pctChange(cur.aov, prev.aov);
  rows.push({ name: 'Average order value', cur: fmtMoneyInt(cur.aov), prev: fmtMoneyInt(prev.aov), change: fmtChange(aovG, '%'), good: dir(aovG, true), status: aovG == null ? 'warn' : aovG >= 2 ? 'good' : aovG >= 0 ? 'warn' : 'bad', rule: 'Green ≥ +2%, red < 0%' });

  if (cur.badRate != null && prev.badRate != null) {
    rows.push({ name: 'Orders returned or cancelled', cur: fmtPct(cur.badRate), prev: fmtPct(prev.badRate), change: fmtChange(cur.badRate - prev.badRate, ' pts'), good: dir(cur.badRate - prev.badRate, false), status: statusRateHigh(cur.badRate, THRESHOLDS.returnCancelRate), rule: `Amber ≥ ${THRESHOLDS.returnCancelRate.warn}%, red ≥ ${THRESHOLDS.returnCancelRate.bad}%` });
    rows.push({ name: 'Orders delayed', cur: fmtPct(cur.delayRate), prev: fmtPct(prev.delayRate), change: fmtChange(cur.delayRate - prev.delayRate, ' pts'), good: dir(cur.delayRate - prev.delayRate, false), status: statusRateHigh(cur.delayRate, THRESHOLDS.delayRate), rule: `Amber ≥ ${THRESHOLDS.delayRate.warn}%, red ≥ ${THRESHOLDS.delayRate.bad}%` });
  }

  const unalloc = cur.cost ? ((cur.costArea['Unallocated'] || 0) / cur.cost) * 100 : 0;
  const unallocPrev = prev.cost ? ((prev.costArea['Unallocated'] || 0) / prev.cost) * 100 : 0;
  if (unalloc > 0 || unallocPrev > 0) rows.push({ name: 'Costs without an area', cur: fmtPct(unalloc), prev: fmtPct(unallocPrev), change: fmtChange(unalloc - unallocPrev, ' pts'), good: dir(unalloc - unallocPrev, false), status: statusRateHigh(unalloc, THRESHOLDS.unallocatedCost), rule: `Amber ≥ ${THRESHOLDS.unallocatedCost.warn}%, red ≥ ${THRESHOLDS.unallocatedCost.bad}%` });
  return rows;
}

function fmtChange(v, unit) {
  if (v == null || isNaN(v)) return '—';
  return (v >= 0 ? '+' : '') + v.toFixed(1) + unit;
}

if (typeof module !== 'undefined') {
  module.exports = { buildModel, getWindows, getMonthWindow, validMonthIndexes, validEndIndexes, buildInsights, buildScorecard, reclassifyCosts, aggregateWindow, pctChange };
}

if (typeof document !== 'undefined') {

// ---------- Chart styling, shared with the Marketing dashboard ----------
const blue = '#3B82F6', green = '#10B981', amber = '#F59E0B', red = '#EF4444', purple = '#8B5CF6', slate = '#64748B';
const palette = [blue, green, amber, purple, slate, '#EC4899', '#14B8A6'];
const AREA_COLORS = { Inventory: blue, Payroll: purple, Marketing: amber, Logistics: green, Rent: '#EC4899', Technology: '#14B8A6', Administration: slate, Unallocated: '#CBD5E1' };
const CHANNEL_COLORS = { Web: blue, Marketplace: amber, 'Physical Store': green, 'Not specified': slate };
const SEGMENT_COLORS = { VIP: purple, Returning: blue, New: green, Inactive: slate, 'Not specified': '#94A3B8' };
const BAR_PALETTE = [blue, green, amber, purple, '#EC4899', '#06B6D4', '#F97316', '#6366F1', '#84CC16', '#14B8A6', '#EF4444', '#A855F7'];
function colorMapFor(names) {
  const map = {};
  [...names].sort().forEach((n, i) => { map[n] = BAR_PALETTE[i % BAR_PALETTE.length]; });
  return map;
}
const STATUS_STYLE = {
  good: { dot: 'bg-emerald-500', pill: 'bg-emerald-50 text-emerald-600', ring: 'ring-emerald-200', text: 'text-emerald-600', label: 'On track' },
  warn: { dot: 'bg-amber-400', pill: 'bg-amber-50 text-amber-600', ring: 'ring-amber-200', text: 'text-amber-600', label: 'Watch' },
  bad:  { dot: 'bg-rose-500', pill: 'bg-rose-50 text-rose-600', ring: 'ring-rose-200', text: 'text-rose-600', label: 'Red flag' }
};

let MODEL = null, WIN = null, WIN_L = 12, currentTab = 'growth';
let mainChart = null, sub1Chart = null, sub2Chart = null;

const $ = id => document.getElementById(id);
const killChart = c => { if (c) c.destroy(); return null; };
const moneyTick = v => fmtMoneyAbbrev(v);
const baseOpts = { responsive: true, maintainAspectRatio: false };
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

Chart.register({
  id: 'centerText',
  afterDatasetsDraw(chart) {
    const opts = chart.config.options.plugins && chart.config.options.plugins.centerText;
    if (!opts || opts.text == null) return;
    const { ctx, chartArea } = chart;
    if (!chartArea) return;
    const cx = (chartArea.left + chartArea.right) / 2;
    const cy = (chartArea.top + chartArea.bottom) / 2;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = opts.color || '#1e293b';
    ctx.font = opts.font || '700 15px Inter, system-ui, sans-serif';
    ctx.fillText(opts.text, cx, opts.subtext ? cy - 8 : cy);
    if (opts.subtext) {
      ctx.fillStyle = opts.subColor || '#94a3b8';
      ctx.font = opts.subFont || '600 8px Inter, system-ui, sans-serif';
      ctx.fillText(opts.subtext, cx, cy + 9);
    }
    ctx.restore();
  }
});

Chart.register({
  id: 'peakLabels',
  afterDatasetsDraw(chart) {
    const opts = chart.config.options.plugins && chart.config.options.plugins.peakLabels;
    if (!opts) return;
    const { ctx } = chart;
    chart.data.datasets.forEach((ds, di) => {
      if (ds.peakLabel === false) return;
      const meta = chart.getDatasetMeta(di);
      if (!meta || meta.hidden) return;
      let peakIdx = -1, peakVal = -Infinity;
      (ds.data || []).forEach((v, i) => {
        if (typeof v === 'number' && v > peakVal) { peakVal = v; peakIdx = i; }
      });
      if (peakIdx === -1) return;
      const point = meta.data[peakIdx];
      if (!point) return;
      const { x, y } = point.getProps(['x', 'y'], true);
      const color = ds.borderColor || '#1e293b';
      const label = opts.format ? opts.format(peakVal, di, ds) : String(peakVal);
      ctx.save();
      ctx.font = '700 10px Inter, system-ui, sans-serif';
      const textWidth = ctx.measureText(label).width;
      const textY = y - 9;
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = '#fff';
      ctx.fillRect(x - textWidth / 2 - 3, textY - 12, textWidth + 6, 14);
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(label, x, textY + 2);
      ctx.restore();
    });
  }
});

function lineDs(label, data, color, opts = {}) {
  if (opts.prev) {
    return { label, data, borderColor: color, backgroundColor: 'transparent', borderWidth: 1.5, borderDash: [5, 4], tension: .3, fill: false, pointRadius: 0, pointHoverRadius: 4, peakLabel: false };
  }
  const r = opts.pointRadius == null ? 3 : opts.pointRadius;
  return { label, data, borderColor: color, backgroundColor: rgba(color, opts.alpha || .06), borderWidth: 2, tension: .3, fill: true, pointRadius: r, pointHoverRadius: 5, pointBackgroundColor: color, pointBorderColor: '#fff', pointBorderWidth: 1 };
}
const legendTop = { position: 'top', align: 'end', labels: { boxWidth: 8, font: { size: 10 } } };
const legendTopSmall = { position: 'top', align: 'end', labels: { boxWidth: 8, font: { size: 9 } } };

const yAxis = (fmt, size = 9) => ({ beginAtZero: true, grid: { color: '#F1F5F9' }, ticks: { font: { size }, maxTicksLimit: 5, callback: fmt } });
const xAxis = (size = 9, limit = 6) => ({ grid: { display: false }, ticks: { font: { size }, maxTicksLimit: limit } });
const axisTitle = (axis, text, size = 9) => ({ ...axis, title: { display: true, text, font: { size, weight: '600' }, color: '#64748B' } });

function monthsLabelsFor(agg) { return agg.months.map(monthShort); }

function twoPeriodTooltip(fmt) {
  return {
    callbacks: {
      title: items => monthLabel(WIN.cur.months[items[0].dataIndex]),
      label: ctx => {
        const agg = ctx.datasetIndex === 0 ? WIN.cur : WIN.prev;
        const v = ctx.parsed.y;
        return `${ctx.dataset.label} (${monthShort(agg.months[ctx.dataIndex])}): ${v == null ? '—' : fmt(v)}`;
      }
    }
  };
}

function setHeader(title, sub, badge, badgeClass) {
  $('stageTitle').textContent = title;
  $('stageSub').textContent = sub;
  const b = $('stageBadge');
  b.textContent = badge;
  b.className = 'text-[10px] font-semibold px-2 py-1 rounded-full border ' + (badgeClass || 'border-blue-200 bg-blue-50 text-blue-600');
}
function periodText() {
  const c = WIN.cur.months, p = WIN.prev.months;
  if (c.length === 1) return `${monthLabel(c[0])} vs ${monthLabel(p[0])}`;
  return `${monthLabel(c[0])} – ${monthLabel(c[c.length - 1])} vs ${monthLabel(p[0])} – ${monthLabel(p[p.length - 1])}`;
}
const BADGE_GOOD = 'border-emerald-200 bg-emerald-50 text-emerald-600';
const BADGE_BAD = 'border-rose-200 bg-rose-50 text-rose-600';
const BADGE_WARN = 'border-amber-200 bg-amber-50 text-amber-600';

function showChartMode() { $('mainChart').style.display = ''; $('tableWrap').classList.add('hidden'); }
function showTableMode() {
  mainChart = killChart(mainChart);
  $('mainChart').style.display = 'none';
  $('tableWrap').classList.remove('hidden');
}

function doughnut(canvasId, labels, values, colors, centerText, centerSub, fmt = fmtMoneyAbbrev) {
  const total = values.reduce((a, b) => a + b, 0);
  const many = labels.length > 5;
  return new Chart($(canvasId), {
    type: 'doughnut',
    data: { labels, datasets: [{ data: values, backgroundColor: colors, borderWidth: 0 }] },
    options: { ...baseOpts, radius: many ? '90%' : '70%', cutout: '62%',
      plugins: {
        legend: { position: 'right', align: 'center', labels: many ? { boxWidth: 11, font: { size: 11 }, padding: 6 } : { boxWidth: 16, font: { size: 13 }, padding: 12 } },
        tooltip: { callbacks: { label: ctx => `${ctx.label}: ${fmt(ctx.parsed)}${total ? ` (${((ctx.parsed / total) * 100).toFixed(1)}%)` : ''}` } },
        centerText: { text: centerText, subtext: centerSub }
      } }
  });
}
function doughnutCount(canvasId, labels, values, colors, centerText, centerSub) {
  return doughnut(canvasId, labels, values, colors, centerText, centerSub, fmtInt);
}

function sortedEntries(obj) { return Object.entries(obj).sort((a, b) => b[1] - a[1]); }

const isMonthMode = () => WIN.mode === 'month';

const fitTo = (arr, n) => Array.from({ length: n }, (_, i) => (i < arr.length ? arr[i] : null));
const dayLabels = agg => agg.daily.revenue.map((_, i) => String(i + 1));
function dailyTooltip(fmt) {
  return { callbacks: {
    title: items => `${monthLabel(WIN.cur.months[0])} · day ${items[0].dataIndex + 1}`,
    label: ctx => {
      const agg = ctx.datasetIndex === 0 ? WIN.cur : WIN.prev;
      return `${ctx.dataset.label} (${monthShort(agg.months[0])}): ${ctx.parsed.y == null ? '—' : fmt(ctx.parsed.y)}`;
    } } };
}
function dailyLineConfig(key, color, fmt, tickFmt, yTitle, opts = {}) {
  const n = WIN.cur.daily[key].length;
  const small = !!opts.small;
  return {
    type: 'line',
    data: { labels: dayLabels(WIN.cur), datasets: [
      lineDs(monthShort(WIN.cur.months[0]), fitTo(WIN.cur.daily[key], n), color, { alpha: small ? .08 : .06, pointRadius: small ? 2 : 2 }),
      lineDs(monthShort(WIN.prev.months[0]), fitTo(WIN.prev.daily[key], n), slate, { prev: true })
    ].map(d => ({ ...d, spanGaps: true })) },
    options: { ...baseOpts, interaction: { mode: 'index', intersect: false }, layout: small ? undefined : { padding: { top: 14, right: 34 } },
      plugins: { legend: small ? legendTopSmall : legendTop, tooltip: dailyTooltip(fmt), peakLabels: small ? undefined : { format: opts.peak || (v => fmt(v)) } },
      scales: small
        ? { x: axisTitle(xAxis(8, 8), 'Day of month', 8), y: axisTitle(yAxis(tickFmt, 8), yTitle, 8) }
        : { x: axisTitle(xAxis(9, 10), 'Day of month'), y: { position: 'left', ...yAxis(tickFmt) } } }
  };
}

// Tab: Growth
function renderGrowth() {
  const { cur, prev } = WIN;
  const month = isMonthMode();
  const g = pctChange(cur.revenue, prev.revenue);
  setHeader(month ? 'Revenue by day — month vs previous month' : 'Revenue — current vs previous period', periodText(), `${g >= 0 ? '+' : ''}${g.toFixed(1)}% revenue`, g >= 0 ? BADGE_GOOD : BADGE_BAD);
  showChartMode();
  $('sub1Title').textContent = 'Revenue by sales channel';
  $('sub2Title').textContent = month ? 'Average order value by day' : 'Average order value by month';

  mainChart = killChart(mainChart);
  if (month) {
    mainChart = new Chart($('mainChart'), dailyLineConfig('revenue', blue, fmtMoneyAbbrev, moneyTick, 'Revenue ($)'));
  } else {
    mainChart = new Chart($('mainChart'), {
      type: 'line',
      data: { labels: monthsLabelsFor(cur), datasets: [ lineDs('Current', cur.monthly.revenue, blue), lineDs('Previous', prev.monthly.revenue, slate, { prev: true }) ] },
      options: { ...baseOpts, interaction: { mode: 'index', intersect: false }, layout: { padding: { top: 14, right: 34 } },
        plugins: { legend: legendTop, tooltip: twoPeriodTooltip(fmtMoneyAbbrev), peakLabels: { format: v => fmtMoneyAbbrev(v) } },
        scales: { y: { position: 'left', ...yAxis(moneyTick) }, x: xAxis() } }
    });
  }

  const ch = sortedEntries(cur.ch);
  sub1Chart = killChart(sub1Chart);
  sub1Chart = doughnut('sub1', ch.map(e => e[0]), ch.map(e => e[1]), ch.map(e => CHANNEL_COLORS[e[0]] || '#94A3B8'), fmtMoneyAbbrev(cur.revenue), 'Revenue');

  sub2Chart = killChart(sub2Chart);
  if (month) {
    sub2Chart = new Chart($('sub2'), dailyLineConfig('aov', green, fmtMoneyInt, v => '$' + Math.round(v), 'AOV ($)', { small: true }));
  } else {
    sub2Chart = new Chart($('sub2'), {
      type: 'line',
      data: { labels: monthsLabelsFor(cur), datasets: [ lineDs('Current', cur.monthly.aov, green, { alpha: .08 }), lineDs('Previous', prev.monthly.aov, slate, { prev: true }) ] },
      options: { ...baseOpts, interaction: { mode: 'index', intersect: false },
        plugins: { legend: legendTopSmall, tooltip: twoPeriodTooltip(fmtMoneyInt) },
        scales: { x: axisTitle(xAxis(8, 5), 'Month', 8), y: axisTitle(yAxis(v => '$' + Math.round(v), 8), 'AOV ($)', 8) } }
    });
  }
}

// Tab: Costs
function renderMargin() {
  const { cur, prev } = WIN;
  const month = isMonthMode();
  const pts = cur.costRatio - prev.costRatio;
  setHeader('Revenue vs total cost', periodText() + ' · Cost data does not reconcile with campaign spend', `Cost / revenue ${fmtPct(cur.costRatio, 0)} (${pts >= 0 ? '+' : ''}${pts.toFixed(1)} pts)`, cur.costRatio > 100 ? BADGE_BAD : BADGE_GOOD);
  showChartMode();
  $('sub1Title').textContent = 'Where the money goes (cost by area)';
  $('sub2Title').textContent = month ? 'Cost / revenue — last 12 months' : 'Cost / revenue by month';

  mainChart = killChart(mainChart);
  if (month) {
    const labels = ['Gross revenue', 'Net revenue', 'Total costs'];
    const cols = [blue, green, red];
    const vals = a => [a.revenue, a.netRevenue, a.cost];
    mainChart = new Chart($('mainChart'), {
      type: 'bar',
      data: { labels, datasets: [
        { label: monthShort(cur.months[0]), data: vals(cur), backgroundColor: cols, borderRadius: 6 },
        { label: monthShort(prev.months[0]), data: vals(prev), backgroundColor: cols.map(c => c + '55'), borderRadius: 6 }
      ] },
      options: { ...baseOpts,
        plugins: { legend: { ...legendTop, labels: { ...legendTop.labels, generateLabels: () => [
            { text: `${monthShort(cur.months[0])} (solid)`, fillStyle: '#475569', strokeStyle: '#475569', lineWidth: 0, datasetIndex: 0 },
            { text: `${monthShort(prev.months[0])} (faded)`, fillStyle: '#CBD5E1', strokeStyle: '#CBD5E1', lineWidth: 0, datasetIndex: 1 }
          ] }, onClick: () => {} },
          tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${fmtMoneyAbbrev(ctx.parsed.y)}` } } },
        scales: { y: { position: 'left', ...yAxis(moneyTick) }, x: { grid: { display: false }, ticks: { font: { size: 10 } } } } }
    });
  } else {
    mainChart = new Chart($('mainChart'), {
      type: 'line',
      data: { labels: monthsLabelsFor(cur), datasets: [ lineDs('Gross revenue', cur.monthly.revenue, blue), lineDs('Net revenue', cur.monthly.net, green), lineDs('Total costs', cur.monthly.cost, red) ] },
      options: { ...baseOpts, interaction: { mode: 'index', intersect: false }, layout: { padding: { top: 14, right: 34 } },
        plugins: { legend: legendTop,
          tooltip: { callbacks: { title: items => monthLabel(cur.months[items[0].dataIndex]), label: ctx => `${ctx.dataset.label}: ${fmtMoneyAbbrev(ctx.parsed.y)}` } },
          peakLabels: { format: v => fmtMoneyAbbrev(v) } },
        scales: { y: { position: 'left', ...yAxis(moneyTick) }, x: xAxis() } }
    });
  }

  const areas = sortedEntries(cur.costArea);
  sub1Chart = killChart(sub1Chart);
  sub1Chart = doughnut('sub1', areas.map(e => e[0]), areas.map(e => e[1]), areas.map(e => AREA_COLORS[e[0]] || '#94A3B8'), fmtMoneyAbbrev(cur.cost), 'Total Costs');

  sub2Chart = killChart(sub2Chart);
  if (month) {
    const c = WIN.ctx;
    const gmC = c.monthly.costRatio;
    const last = gmC.length - 1;
    sub2Chart = new Chart($('sub2'), {
      type: 'line',
      data: { labels: monthsLabelsFor(c), datasets: [ lineDs('Cost / revenue', gmC, green, { alpha: .08, pointRadius: gmC.map((_, i) => (i === last ? 6 : 2)) }) ] },
      options: { ...baseOpts, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { display: false },
          tooltip: { callbacks: { title: items => monthLabel(c.months[items[0].dataIndex]), label: ctx => `Cost / revenue: ${ctx.parsed.y == null ? '—' : ctx.parsed.y.toFixed(1) + '%'}` } } },
        scales: { x: axisTitle(xAxis(8, 5), 'Month', 8), y: axisTitle(yAxis(v => Math.round(v) + '%', 8), 'Cost / revenue (%)', 8) } }
    });
  } else {
    const gmM = cur.monthly.costRatio, gmP = prev.monthly.costRatio;
    sub2Chart = new Chart($('sub2'), {
      type: 'line',
      data: { labels: monthsLabelsFor(cur), datasets: [ lineDs('Current', gmM, green, { alpha: .08 }), lineDs('Previous', gmP, slate, { prev: true }) ] },
      options: { ...baseOpts, interaction: { mode: 'index', intersect: false },
        plugins: { legend: legendTopSmall, tooltip: twoPeriodTooltip(v => v.toFixed(1) + '%') },
        scales: { x: axisTitle(xAxis(8, 5), 'Month', 8), y: axisTitle(yAxis(v => Math.round(v) + '%', 8), 'Cost / revenue (%)', 8) } }
    });
  }
}

// Tab: Customers
function renderCustomers() {
  const { cur, prev } = WIN;
  const month = isMonthMode();
  const ag = pctChange(cur.active, prev.active);
  setHeader(month ? 'Active customers per day' : 'Active customers per month', periodText(), `${fmtInt(cur.active)} active (${ag >= 0 ? '+' : ''}${ag.toFixed(1)}%)`, ag >= 0 ? BADGE_GOOD : BADGE_BAD);
  showChartMode();
  $('sub1Title').textContent = 'Active customers by current segment';
  $('sub2Title').textContent = month ? 'Active customers — last 12 months' : 'Revenue per active customer by month';

  mainChart = killChart(mainChart);
  if (month) {
    mainChart = new Chart($('mainChart'), dailyLineConfig('active', purple, fmtInt, v => fmtInt(v), 'Customers', { peak: v => `${fmtInt(v)} cust.` }));
  } else {
    mainChart = new Chart($('mainChart'), {
      type: 'line',
      data: { labels: monthsLabelsFor(cur), datasets: [ lineDs('Current', cur.monthly.active, purple), lineDs('Previous', prev.monthly.active, slate, { prev: true }) ] },
      options: { ...baseOpts, interaction: { mode: 'index', intersect: false }, layout: { padding: { top: 14, right: 34 } },
        plugins: { legend: legendTop, tooltip: twoPeriodTooltip(fmtInt), peakLabels: { format: v => `${fmtInt(v)} cust.` } },
        scales: { y: { position: 'left', ...yAxis(v => fmtInt(v)) }, x: xAxis() } }
    });
  }

  const seg = sortedEntries(cur.segCustCount);
  sub1Chart = killChart(sub1Chart);
  sub1Chart = doughnutCount('sub1', seg.map(e => e[0]), seg.map(e => e[1]), seg.map(e => SEGMENT_COLORS[e[0]] || '#94A3B8'), fmtInt(cur.active), 'Customers');

  sub2Chart = killChart(sub2Chart);
  if (month) {
    const c = WIN.ctx, last = c.months.length - 1;
    sub2Chart = new Chart($('sub2'), {
      type: 'line',
      data: { labels: monthsLabelsFor(c), datasets: [ lineDs('Active customers', c.monthly.active, purple, { alpha: .08, pointRadius: c.monthly.active.map((_, i) => (i === last ? 6 : 2)) }) ] },
      options: { ...baseOpts, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { display: false },
          tooltip: { callbacks: { title: items => monthLabel(c.months[items[0].dataIndex]), label: ctx => `Active customers: ${fmtInt(ctx.parsed.y)}` } } },
        scales: { x: axisTitle(xAxis(8, 5), 'Month', 8), y: axisTitle(yAxis(v => fmtInt(v), 8), 'Customers', 8) } }
    });
  } else {
    const rpc = a => a.monthly.revenue.map((r, i) => a.monthly.active[i] ? r / a.monthly.active[i] : null);
    sub2Chart = new Chart($('sub2'), {
      type: 'line',
      data: { labels: monthsLabelsFor(cur), datasets: [ lineDs('Current', rpc(cur), green, { alpha: .08 }), lineDs('Previous', rpc(prev), slate, { prev: true }) ] },
      options: { ...baseOpts, interaction: { mode: 'index', intersect: false },
        plugins: { legend: legendTopSmall, tooltip: twoPeriodTooltip(fmtMoneyInt) },
        scales: { x: axisTitle(xAxis(8, 5), 'Month', 8), y: axisTitle(yAxis(v => '$' + Math.round(v), 8), 'Revenue / customer ($)', 8) } }
    });
  }
}

// Tab: Mix
function renderMix() {
  const { cur, prev } = WIN;
  const cats = sortedEntries(cur.cat).map(e => e[0]);
  const growthOf = c => pctChange(cur.cat[c] || 0, prev.cat[c] || 0);
  const ranked = cats.map(c => ({ c, g: growthOf(c) })).filter(x => x.g != null).sort((x, y) => y.g - x.g);
  const best = ranked[0];
  setHeader('Revenue by category', periodText(),
    best ? `Top: ${best.c} ${best.g >= 0 ? '+' : ''}${best.g.toFixed(1)}%` : `${cats.length} categories`,
    best && best.g < 0 ? BADGE_BAD : BADGE_GOOD);
  showChartMode();
  $('sub1Title').textContent = 'Revenue by city';
  $('sub2Title').textContent = 'Revenue vs growth by category';

  const catColors = colorMapFor(Object.keys({ ...cur.cat, ...prev.cat }));
  mainChart = killChart(mainChart);
  mainChart = new Chart($('mainChart'), {
    type: 'bar',
    data: { labels: cats, datasets: [
      { label: 'Current', data: cats.map(c => cur.cat[c] || 0), backgroundColor: cats.map(c => catColors[c]), borderRadius: 6 },
      { label: 'Previous', data: cats.map(c => prev.cat[c] || 0), backgroundColor: cats.map(c => catColors[c] + '55'), borderRadius: 6 }
    ] },
    options: { ...baseOpts, indexAxis: 'y',
      plugins: {
        legend: { ...legendTop, labels: { ...legendTop.labels,
          generateLabels: () => [
            { text: 'Current (solid)', fillStyle: '#475569', strokeStyle: '#475569', lineWidth: 0, datasetIndex: 0 },
            { text: 'Previous (faded)', fillStyle: '#CBD5E1', strokeStyle: '#CBD5E1', lineWidth: 0, datasetIndex: 1 }
          ] }, onClick: () => {} },
        tooltip: { callbacks: {
          label: ctx => `${ctx.dataset.label}: ${fmtMoneyAbbrev(ctx.parsed.x)}`,
          afterLabel: ctx => {
            if (ctx.datasetIndex !== 0) return '';
            const g = growthOf(cats[ctx.dataIndex]);
            return g == null ? '' : `Growth: ${g >= 0 ? '+' : ''}${g.toFixed(1)}%`;
          } } } },
      scales: { x: yAxis(moneyTick), y: { grid: { display: false }, ticks: { font: { size: 10 } } } } }
  });

  const cityColors = colorMapFor(Object.keys(cur.city));
  const cityList = sortedEntries(cur.city);
  const topCities = cityList.slice(0, 10);
  const otherSum = cityList.slice(10).reduce((sum, e) => sum + e[1], 0);
  const cityLabels = topCities.map(e => e[0]).concat(otherSum > 0 ? ['Other'] : []);
  const cityValues = topCities.map(e => e[1]).concat(otherSum > 0 ? [otherSum] : []);
  const cityCols = topCities.map(e => cityColors[e[0]]).concat(otherSum > 0 ? ['#94A3B8'] : []);
  sub1Chart = killChart(sub1Chart);
  sub1Chart = doughnut('sub1', cityLabels, cityValues, cityCols, fmtMoneyAbbrev(cityValues.reduce((x, y) => x + y, 0)), 'Revenue');

  const pts = cats.map(c => ({ c, x: cur.cat[c] || 0, y: growthOf(c) })).filter(p => p.y != null);
  const nameLabels = {
    id: 'pointNames',
    afterDatasetsDraw(chart) {
      const { ctx, chartArea } = chart;
      const meta = chart.getDatasetMeta(0);
      ctx.save();
      ctx.font = '600 9px Inter, system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      const placed = [];
      const hits = (r) => placed.some(p => r.x1 < p.x2 && r.x2 > p.x1 && r.y1 < p.y2 && r.y2 > p.y1);
      const dots = meta.data.map((el, i) => ({ x: el.x, y: el.y, r: { x1: el.x - 8, x2: el.x + 8, y1: el.y - 8, y2: el.y + 8 } }));
      meta.data.forEach((el, i) => {
        const name = pts[i].c, w = ctx.measureText(name).width, h = 10;
        const options = [
          { align: 'left', x: el.x + 11, y: el.y, x1: el.x + 11, x2: el.x + 11 + w },
          { align: 'right', x: el.x - 11, y: el.y, x1: el.x - 11 - w, x2: el.x - 11 },
          { align: 'center', x: el.x, y: el.y - 15, x1: el.x - w / 2, x2: el.x + w / 2 },
          { align: 'center', x: el.x, y: el.y + 15, x1: el.x - w / 2, x2: el.x + w / 2 }
        ];
        let pick = options.find(o => {
          const r = { x1: o.x1, x2: o.x2, y1: o.y - h / 2, y2: o.y + h / 2 };
          const inside = r.x1 >= chartArea.left && r.x2 <= chartArea.right + 6 && r.y1 >= chartArea.top - 4 && r.y2 <= chartArea.bottom;
          const dotHit = dots.some((d, j) => j !== i && r.x1 < d.r.x2 && r.x2 > d.r.x1 && r.y1 < d.r.y2 && r.y2 > d.r.y1);
          return inside && !hits(r) && !dotHit;
        }) || options[0];
        placed.push({ x1: pick.x1, x2: pick.x2, y1: pick.y - h / 2, y2: pick.y + h / 2 });
        ctx.textAlign = pick.align;
        ctx.fillStyle = '#475569';
        ctx.fillText(name, pick.x, pick.y);
      });
      ctx.restore();
    }
  };
  sub2Chart = killChart(sub2Chart);
  sub2Chart = new Chart($('sub2'), {
    type: 'scatter',
    data: { datasets: [{ data: pts.map(p => ({ x: p.x, y: p.y })), backgroundColor: pts.map(p => catColors[p.c]),
      borderColor: '#fff', borderWidth: 2, pointRadius: 7, pointHoverRadius: 9 }] },
    options: { ...baseOpts, layout: { padding: { right: 8, top: 6 } },
      plugins: { legend: { display: false },
        tooltip: { callbacks: {
          title: items => pts[items[0].dataIndex].c,
          label: ctx => [`Revenue: ${fmtMoneyAbbrev(ctx.parsed.x)}`, `Growth: ${ctx.parsed.y >= 0 ? '+' : ''}${ctx.parsed.y.toFixed(1)}%`] } } },
      scales: {
        x: { ...axisTitle({ grid: { color: '#F1F5F9' }, grace: '8%', ticks: { font: { size: 8 }, maxTicksLimit: 5, callback: moneyTick } }, 'Revenue ($)', 8) },
        y: { ...axisTitle({ grid: { color: c => (c.tick && c.tick.value === 0 ? '#94A3B8' : '#F1F5F9') }, grace: '15%', ticks: { font: { size: 8 }, maxTicksLimit: 5, callback: v => (v > 0 ? '+' : '') + Math.round(v) + '%' } }, 'Growth (%)', 8) } } },
    plugins: [nameLabels]
  });
}

// Tab: Red flags
function renderFlags() {
  const rows = buildScorecard(WIN);
  const bad = rows.filter(r => r.status === 'bad').length, warn = rows.filter(r => r.status === 'warn').length;
  setHeader('Health scorecard', periodText(), `${bad} red · ${warn} watch`, bad ? BADGE_BAD : warn ? BADGE_WARN : BADGE_GOOD);
  showTableMode();
  $('sub1Title').textContent = 'Cost as % of revenue by area';
  $('sub2Title').textContent = isMonthMode() ? 'Returned/cancelled and delayed orders — last 12 months (%)' : 'Returned/cancelled and delayed orders by month (%)';

  $('flagsBody').innerHTML = rows.map(r => {
    const s = STATUS_STYLE[r.status];
    const changeColor = r.good === true ? 'text-emerald-600' : r.good === false ? 'text-rose-600' : 'text-slate-400';
    return `<tr class="align-top">
      <td class="py-2 px-2 font-semibold text-slate-700">${r.name}</td>
      <td class="py-2 px-2 text-slate-800 whitespace-nowrap">${r.cur}</td>
      <td class="py-2 px-2 text-slate-400 whitespace-nowrap">${r.prev}</td>
      <td class="py-2 px-2 font-semibold ${changeColor}">${r.change}</td>
      <td class="py-2 px-2"><span class="inline-flex items-center gap-1.5 text-[10px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${s.pill}"><span class="w-1.5 h-1.5 rounded-full ${s.dot}"></span>${s.label}</span></td>
      <td class="py-2 px-2 text-[10px] text-slate-400">${r.rule}</td>
    </tr>`;
  }).join('');

  const { cur, prev } = WIN;
  const areas = Object.keys(cur.costArea).sort((a, b) => cur.costArea[b] - cur.costArea[a]);
  sub1Chart = killChart(sub1Chart);
  sub1Chart = new Chart($('sub1'), {
    type: 'bar',
    data: { labels: areas, datasets: [
      { label: 'Current', data: areas.map(a => (cur.costArea[a] / cur.revenue) * 100), backgroundColor: areas.map(a => AREA_COLORS[a] || '#94A3B8'), borderRadius: 4 },
      { label: 'Previous', data: areas.map(a => ((prev.costArea[a] || 0) / prev.revenue) * 100), backgroundColor: areas.map(a => (AREA_COLORS[a] || '#94A3B8') + '55'), borderRadius: 4 }
    ] },
    options: { ...baseOpts, indexAxis: 'y',
      plugins: { legend: { ...legendTopSmall, labels: { ...legendTopSmall.labels,
          generateLabels: () => [
            { text: 'Current (solid)', fillStyle: '#475569', strokeStyle: '#475569', lineWidth: 0, datasetIndex: 0 },
            { text: 'Previous (faded)', fillStyle: '#CBD5E1', strokeStyle: '#CBD5E1', lineWidth: 0, datasetIndex: 1 }
          ] }, onClick: () => {} },
        tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${ctx.parsed.x.toFixed(1)}% of revenue` } } },
      scales: { x: { grid: { color: '#F1F5F9' }, ticks: { font: { size: 8 }, maxTicksLimit: 5, callback: v => Math.round(v) + '%' } }, y: { grid: { display: false }, ticks: { font: { size: 8 } } } } }
  });

  const rateSrc = isMonthMode() ? WIN.ctx : cur;
  sub2Chart = killChart(sub2Chart);
  sub2Chart = new Chart($('sub2'), {
    type: 'line',
    data: { labels: monthsLabelsFor(rateSrc), datasets: [
      lineDs('Returned / cancelled', rateSrc.monthly.badRate, red, { alpha: .08, pointRadius: 2 }),
      lineDs('Delayed', rateSrc.monthly.delayRate, amber, { alpha: .08, pointRadius: 2 })
    ] },
    options: { ...baseOpts, interaction: { mode: 'index', intersect: false },
      plugins: { legend: legendTopSmall,
        tooltip: { callbacks: { title: items => monthLabel(rateSrc.months[items[0].dataIndex]), label: ctx => `${ctx.dataset.label}: ${ctx.parsed.y == null ? '—' : ctx.parsed.y.toFixed(1) + '%'}` } } },
      scales: { x: axisTitle(xAxis(8, 5), 'Month', 8), y: axisTitle(yAxis(v => Math.round(v) + '%', 8), 'Orders (%)', 8) } }
  });
}

const RENDERERS = { growth: renderGrowth, margin: renderMargin, customers: renderCustomers, mix: renderMix, flags: renderFlags };

function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll('.tabbtn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  RENDERERS[tab]();
}
document.querySelectorAll('.tabbtn').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));

// ---------- KPI strip ----------
function deltaHtml(change, unit, higherIsBetter) {
  if (change == null || isNaN(change)) return '<span class="text-slate-400">no comparison</span>';
  const good = higherIsBetter ? change >= 0 : change <= 0;
  const arrow = change >= 0 ? '▲' : '▼';
  const txt = `${arrow} ${Math.abs(change).toFixed(1)}${unit}`;
  return `<span class="${good ? 'text-emerald-600' : 'text-rose-600'}">${txt}</span> <span class="text-slate-400 font-medium">vs prev</span>`;
}
function setKpi(id, value, deltaHtmlStr, status) {
  $(id).textContent = value;
  $(id + 'Delta').innerHTML = deltaHtmlStr;
  const card = $(id + 'Card');
  card.className = 'card px-3 py-2 ring-1 ' + STATUS_STYLE[status].ring;
}

function renderKPIs() {
  const { cur, prev } = WIN;
  const rg = pctChange(cur.revenue, prev.revenue);
  const ng = pctChange(cur.netRevenue, prev.netRevenue);
  const crPts = cur.costRatio - prev.costRatio;
  const ag = pctChange(cur.active, prev.active);
  const aovG = pctChange(cur.aov, prev.aov);

  setKpi('kpiRevenue', fmtMoneyAbbrev(cur.revenue), deltaHtml(rg, '%', true), statusGrowth(rg));
  setKpi('kpiGM', fmtMoneyAbbrev(cur.netRevenue), deltaHtml(ng, '%', true), statusGrowth(ng));
  setKpi('kpiOp', fmtPct(cur.costRatio, 0), deltaHtml(crPts, ' pts', false), statusCost(cur.costRatio));
  setKpi('kpiActive', fmtInt(cur.active), deltaHtml(ag, '%', true), ag == null ? 'warn' : ag >= 2 ? 'good' : ag >= 0 ? 'warn' : 'bad');
  setKpi('kpiAOV', fmtMoneyInt(cur.aov), deltaHtml(aovG, '%', true), aovG == null ? 'warn' : aovG >= 2 ? 'good' : aovG >= 0 ? 'warn' : 'bad');
  if (cur.badRate != null) {
    setKpi('kpiBad', fmtPct(cur.badRate), deltaHtml(cur.badRate - prev.badRate, ' pts', false), statusRateHigh(cur.badRate, THRESHOLDS.returnCancelRate));
  }
}

// ---------- Filters and startup ----------
function populateEndSelect() {
  const sel = $('filterEnd');
  const idxs = validEndIndexes(MODEL, WIN_L);
  sel.innerHTML = idxs.map(i => `<option value="${i}">${monthLabel(MODEL.months[i])}</option>`).join('');
  sel.value = String(idxs[idxs.length - 1]);
}

function populateMonthSelect() {
  const sel = $('filterMonth');
  sel.innerHTML = '<option value="">Whole period</option>' +
    validMonthIndexes(MODEL).map(i => `<option value="${i}">${monthLabel(MODEL.months[i])}</option>`).reverse().join('');
  sel.value = '';
}

function recompute() {
  const monthVal = $('filterMonth').value;
  const monthMode = monthVal !== '';
  $('filterLength').disabled = monthMode;
  $('filterEnd').disabled = monthMode;
  $('filterLength').classList.toggle('opacity-50', monthMode);
  $('filterEnd').classList.toggle('opacity-50', monthMode);

  if (monthMode) {
    WIN = getMonthWindow(MODEL, parseInt(monthVal, 10));
    $('periodNote').textContent = `${monthLabel(WIN.cur.months[0])} vs ${monthLabel(WIN.prev.months[0])}`;
  } else {
    WIN = getWindows(MODEL, WIN_L, parseInt($('filterEnd').value, 10));
    $('periodNote').textContent = `${WIN_L} months vs the ${WIN_L} before`;
  }
  renderKPIs();
  setupInsights(buildInsights(WIN, WIN_L));
  RENDERERS[currentTab]();
}

let insightTimer = null, insightTimeout = null;
function setupInsights(insights) {
  clearInterval(insightTimer); clearTimeout(insightTimeout);
  let ii = 0;
  const el = $('insightText');
  el.style.opacity = 1;
  el.textContent = insights[0];
  insightTimer = setInterval(() => {
    ii = (ii + 1) % insights.length;
    el.style.opacity = 0;
    insightTimeout = setTimeout(() => { el.textContent = insights[ii]; el.style.opacity = 1; }, 200);
  }, 5500);
}

function showLoadError(err) {
  console.error(err);
  ['kpiRevenue', 'kpiGM', 'kpiOp', 'kpiActive', 'kpiAOV', 'kpiBad'].forEach(id => { $(id).textContent = '—'; });
  $('stageTitle').textContent = 'Could not load data';
  $('stageSub').textContent = err.message;
  $('insightText').textContent = 'Make sure you\'re serving the site with "python app.py" (not opening the HTML file directly) and that sales.csv, customers.csv, costs.csv and operations.csv are in data/clean/ at the repo root.';
}

async function init() {
  try {
    const { sales, customers, costs, operations } = await loadAllData();
    MODEL = buildModel(sales, customers, costs, operations);
    if (MODEL.months.length < 6) throw new Error('Not enough months of sales data (need at least 6 to compare two periods).');

    const lengthSel = $('filterLength');
    [...lengthSel.options].forEach(o => { if (2 * parseInt(o.value, 10) > MODEL.months.length) o.remove(); });
    WIN_L = parseInt(lengthSel.value, 10);
    populateEndSelect();
    populateMonthSelect();

    const st = MODEL.stats;
    $('methodOrders').textContent = fmtInt(st.orders);
    $('methodOpsPct').textContent = Math.round((st.ordersWithOps / st.orders) * 100) + '%';
    $('methodReclass').textContent = st.reclassifiedCount ? `${st.reclassifiedCount} cost line(s) (${fmtMoneyAbbrev(st.reclassifiedAmount)})` : 'none';
    $('methodCostRatio').textContent = (st.totalCosts / st.totalRevenue).toFixed(2);

    lengthSel.addEventListener('change', () => { WIN_L = parseInt(lengthSel.value, 10); populateEndSelect(); recompute(); });
    $('filterEnd').addEventListener('change', recompute);
    $('filterMonth').addEventListener('change', recompute);

    recompute();
  } catch (err) {
    showLoadError(err);
  }
}
init();

}
