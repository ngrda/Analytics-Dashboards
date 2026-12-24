// ---------- Data loading and aggregation ----------
const CSV_PATHS = {
  customers: '../data/clean/customers.csv',
  campaigns: '../data/clean/marketing_campaigns.csv',
  sales: '../data/clean/sales.csv'
};

const CHANNEL_BUCKET_MAP = {
  'Meta Ads': 'Social Media',
  'TikTok Ads': 'Social Media',
  'Influencers': 'Social Media'
};
function bucketChannel(rawChannel) {
  return CHANNEL_BUCKET_MAP[rawChannel] || rawChannel;
}

const FREE_CHANNELS = new Set(['Organic', 'Referral']);

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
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
  const [customers, campaigns, sales] = await Promise.all([
    fetchCsv(CSV_PATHS.customers),
    fetchCsv(CSV_PATHS.campaigns),
    fetchCsv(CSV_PATHS.sales)
  ]);
  return { customers, campaigns, sales };
}

function isoWeekday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const jsDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return (jsDay + 6) % 7;
}

function computeWeekdayAgg(campaigns) {
  const agg = WEEKDAY_LABELS.map(() => ({ conv: 0, spend: 0, clicks: 0, rateConv: 0, paired: 0 }));
  campaigns.forEach(c => {
    if (!campaignHasDate(c)) return;
    const idx = isoWeekday(c.date);
    if (c.clicks > 0 && typeof c.conversions === 'number') { agg[idx].clicks += c.clicks; agg[idx].rateConv += c.conversions; }
    agg[idx].spend += c.spend;
    if (typeof c.conversions === 'number') agg[idx].paired += c.spend;
    agg[idx].conv += (typeof c.conversions === 'number' ? c.conversions : 0);
  });
  return {
    conv: agg.map(d => d.conv),
    spend: agg.map(d => d.spend),
    rate: agg.map(d => d.clicks > 0 ? (d.rateConv / d.clicks) * 100 : null),
    cost: agg.map(d => d.conv > 0 ? d.paired / d.conv : null)
  };
}

function monthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

function dayLabel(dateStr) {
  const [, m, d] = dateStr.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${d}`;
}
function dayNum(dateStr) {
  return String(parseInt(dateStr.slice(8, 10), 10));
}

function scopeLabel(month) {
  return month === 'no_date' ? 'No date' : monthLabel(month);
}
function inMonth(dateStr, month) {
  return typeof dateStr === 'string' && dateStr.slice(0, 7) === month;
}
function campaignHasDate(c) {
  return typeof c.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.date);
}

function spendMixFor(campaigns, month) {
  const byBucket = {};
  campaigns.forEach(c => {
    if (typeof c.spend !== 'number') return;
    if (month === 'no_date' ? campaignHasDate(c) : month !== 'all' && !inMonth(c.date, month)) return;
    const b = bucketChannel(c.channel || 'Not specified');
    byBucket[b] = (byBucket[b] || 0) + c.spend;
  });
  const channels = Object.keys(byBucket).sort();
  const spend = channels.map(ch => byBucket[ch]);
  return { channels, spend, total: spend.reduce((s, v) => s + v, 0) };
}

function computeAggregates(customers, campaigns, sales) {
  const validCampaigns = campaigns.filter(c => typeof c.spend === 'number' && !isNaN(c.spend));

  const totalSpend = validCampaigns.reduce((s, c) => s + c.spend, 0);
  const paidCustomers = customers.filter(c => c.acquisition_channel && !FREE_CHANNELS.has(c.acquisition_channel));
  const blendedCAC = totalSpend / paidCustomers.length;

  const revByCustomer = {};
  sales.forEach(s => {
    if (s.customer_id == null || typeof s.total !== 'number') return;
    revByCustomer[s.customer_id] = (revByCustomer[s.customer_id] || 0) + s.total;
  });
  const blendedLTV = paidCustomers.reduce((s, c) => s + (revByCustomer[c.customer_id] || 0), 0) / paidCustomers.length;
  const ratio = blendedLTV / blendedCAC;

  let totalClicksAll = 0, totalConvAll = 0, totalImpressionsAll = 0, totalLeadsAll = 0;
  validCampaigns.forEach(c => {
    if (typeof c.clicks === 'number') totalClicksAll += c.clicks;
    if (typeof c.conversions === 'number') totalConvAll += c.conversions;
    if (typeof c.impressions === 'number') totalImpressionsAll += c.impressions;
    if (typeof c.leads === 'number') totalLeadsAll += c.leads;
  });
  const pairedRate = (rows, num, den) => {
    const ok = rows.filter(c => typeof c[num] === 'number' && c[den] > 0);
    const d = ok.reduce((s, c) => s + c[den], 0);
    return d > 0 ? (ok.reduce((s, c) => s + c[num], 0) / d) * 100 : null;
  };
  const convRate = pairedRate(validCampaigns, 'conversions', 'clicks');

  const monthMap = {};
  validCampaigns.forEach(c => {
    if (!campaignHasDate(c)) return;
    const ym = c.date.slice(0, 7);
    if (!monthMap[ym]) monthMap[ym] = { spend: 0, conv: 0, clicks: 0, impressions: 0 };
    monthMap[ym].spend += c.spend;
    if (typeof c.conversions === 'number') monthMap[ym].conv += c.conversions;
    if (typeof c.clicks === 'number') monthMap[ym].clicks += c.clicks;
    if (typeof c.impressions === 'number') monthMap[ym].impressions += c.impressions;
  });
  const months = Object.keys(monthMap).sort();
  const spendM = months.map(m => monthMap[m].spend);
  const convM = months.map(m => monthMap[m].conv);
  const cacM = months.map(m => monthMap[m].conv > 0 ? monthMap[m].spend / monthMap[m].conv : null);
  const inM = m => validCampaigns.filter(c => campaignHasDate(c) && inMonth(c.date, m));
  const ctrM = months.map(m => pairedRate(inM(m), 'clicks', 'impressions'));
  const convRateM = months.map(m => pairedRate(inM(m), 'conversions', 'clicks'));

  const spendByBucket = {};
  validCampaigns.forEach(c => {
    const b = bucketChannel(c.channel || 'Not specified');
    spendByBucket[b] = (spendByBucket[b] || 0) + c.spend;
  });
  const custCountByChannel = {};
  paidCustomers.forEach(c => {
    custCountByChannel[c.acquisition_channel] = (custCountByChannel[c.acquisition_channel] || 0) + 1;
  });
  const channels = Object.keys(custCountByChannel).filter(ch => ch !== 'Not specified' && spendByBucket[ch] != null).sort();

  const spendMix = channels.map(ch => spendByBucket[ch]);
  const custByChannelVals = channels.map(ch => custCountByChannel[ch]);
  const cacByChannel = channels.map((ch, i) => spendMix[i] / custByChannelVals[i]);
  const ltvByChannel = channels.map(ch => {
    const inCh = paidCustomers.filter(c => c.acquisition_channel === ch);
    return inCh.reduce((s, c) => s + (revByCustomer[c.customer_id] || 0), 0) / inCh.length;
  });
  const roiByChannel = channels.map((ch, i) => ((ltvByChannel[i] - cacByChannel[i]) / cacByChannel[i]) * 100);

  const funnel = {
    impressions: totalImpressionsAll,
    clicks: totalClicksAll,
    leads: totalLeadsAll,
    conversions: totalConvAll,
    endToEndPct: convRate // conversions / clicks, igual que el KPI general
  };

  const wd = computeWeekdayAgg(validCampaigns);
  const weekdayConv = wd.conv;
  const weekdaySpend = wd.spend;
  const weekdayCost = wd.cost;

  const withCpl = validCampaigns.map(c => ({
    id: c.campaign_id,
    date: c.date,
    channel: c.channel || 'Not specified',
    spend: c.spend,
    leads: typeof c.leads === 'number' ? c.leads : 0,
    conversions: typeof c.conversions === 'number' ? c.conversions : 0,
    cpl: (typeof c.leads === 'number' && c.leads > 0) ? c.spend / c.leads : null
  }));
  const topCampaigns = [...withCpl]
    .filter(c => c.conversions > 0)
    .sort((a, b) => b.conversions - a.conversions)
    .slice(0, 8);

  const freePct = (customers.filter(c => FREE_CHANNELS.has(c.acquisition_channel)).length / customers.length) * 100;

  const channelStats = channels.map((ch, i) => ({
    channel: ch, cac: cacByChannel[i], ltv: ltvByChannel[i], roi: roiByChannel[i],
    n: custByChannelVals[i], ratio: ltvByChannel[i] / cacByChannel[i]
  }));
  const byRoiDesc = [...channelStats].sort((a, b) => b.roi - a.roi);
  const best = byRoiDesc[0];
  const worst = byRoiDesc[byRoiDesc.length - 1];
  const unlabeled = paidCustomers.filter(c => c.acquisition_channel === 'Not specified').length;

  const sortedBySpend = [...withCpl].sort((a, b) => a.spend - b.spend);
  const cheapest8 = sortedBySpend.slice(0, 8).filter(c => c.cpl != null);
  const priciest8 = sortedBySpend.slice(-8).filter(c => c.cpl != null);
  const avgCplCheap = cheapest8.reduce((s, c) => s + c.cpl, 0) / cheapest8.length;
  const avgCplPricey = priciest8.reduce((s, c) => s + c.cpl, 0) / priciest8.length;
  const minSpend = sortedBySpend[0].spend;
  const maxSpend = sortedBySpend[sortedBySpend.length - 1].spend;
  const underwaterCount = channelStats.filter(c => c.roi < 0).length;
  const weekdayRate = wd.rate;
  const bestWeekdayIdx = weekdayRate.reduce((best, v, i, arr) => v > arr[best] ? i : best, 0);

  const money = v => '$' + Math.round(v).toLocaleString('en-US');
  const insights = [
    `The blended revenue-per-customer to CAC ratio is ${ratio.toFixed(2)}x — paid customers have ${ratio >= 1 ? 'generated more' : 'generated less'} revenue than the campaign spend per customer.`,
    `Among labeled channels, ${best.channel} has the highest ratio (${best.ratio.toFixed(2)}x, CAC ${money(best.cac)}) and ${worst.channel} the lowest (${worst.ratio.toFixed(2)}x, CAC ${money(worst.cac)}).`,
    `Organic and Referral account for ${freePct.toFixed(0)}% of all customers and have no attributed campaign spend.`,
    `${unlabeled} paid customers have no acquisition channel: they count in blended CAC but not in the channel comparison.`,
    `Cost per lead averages $${avgCplPricey.toFixed(2)} in the 8 highest-spend campaigns and $${avgCplCheap.toFixed(2)} in the 8 lowest (campaigns with lead data).`
  ];

  return {
    totalSpend, blendedCAC, blendedLTV, ratio, paidCustomersCount: paidCustomers.length, totalCustomers: customers.length, convRate,
    months, monthLabel, spendM, convM, cacM, ctrM, convRateM,
    channels, spendMix, custByChannelVals, cacByChannel, ltvByChannel, roiByChannel, underwaterCount,
    funnel,
    weekdays: WEEKDAY_LABELS, weekdayConv, weekdaySpend, weekdayCost, weekdayRate, bestWeekdayIdx,
    topCampaigns,
    totalValidCampaigns: validCampaigns.length, totalCampaigns: campaigns.length,
    insights
  };
}

function computeTrendStats(campaigns, channel, month) {
  const validCampaigns = (campaigns || []).filter(c => typeof c.spend === 'number' && !isNaN(c.spend));
  let scoped = channel === 'all' ? validCampaigns : validCampaigns.filter(c => (c.channel || 'Not specified') === channel);
  if (month === 'no_date') {
    scoped = scoped.filter(c => !campaignHasDate(c));
  } else if (month && month !== 'all') {
    scoped = scoped.filter(c => campaignHasDate(c) && inMonth(c.date, month));
  }

  const monthMap = {};
  scoped.forEach(c => {
    if (!campaignHasDate(c)) return;
    const ym = c.date.slice(0, 7);
    if (!monthMap[ym]) monthMap[ym] = { spend: 0, conv: 0, paired: 0 };
    monthMap[ym].spend += c.spend;
    if (typeof c.conversions === 'number') monthMap[ym].paired += c.spend;
    if (typeof c.conversions === 'number') monthMap[ym].conv += c.conversions;
  });
  const months = Object.keys(monthMap).sort();

  return {
    months,
    spendM: months.map(m => monthMap[m].spend),
    convM: months.map(m => monthMap[m].conv),
    cacM: months.map(m => monthMap[m].conv > 0 ? monthMap[m].paired / monthMap[m].conv : null),
    totalSpend: scoped.reduce((s, c) => s + c.spend, 0),
    campaignCount: scoped.length
  };
}

function computeTrendDailyStats(campaigns, channel, month) {
  const validCampaigns = (campaigns || []).filter(c => typeof c.spend === 'number' && !isNaN(c.spend));
  let scoped = channel === 'all' ? validCampaigns : validCampaigns.filter(c => (c.channel || 'Not specified') === channel);
  scoped = scoped.filter(c => campaignHasDate(c) && inMonth(c.date, month));

  const dayMap = {};
  scoped.forEach(c => {
    const day = c.date.slice(0, 10);
    if (!dayMap[day]) dayMap[day] = { spend: 0, conv: 0, paired: 0 };
    dayMap[day].spend += c.spend;
    if (typeof c.conversions === 'number') dayMap[day].paired += c.spend;
    if (typeof c.conversions === 'number') dayMap[day].conv += c.conversions;
  });
  const days = Object.keys(dayMap).sort();

  return {
    days,
    spendD: days.map(d => dayMap[d].spend),
    convD: days.map(d => dayMap[d].conv),
    cacD: days.map(d => dayMap[d].conv > 0 ? dayMap[d].paired / dayMap[d].conv : null),
    totalSpend: scoped.reduce((s, c) => s + c.spend, 0),
    campaignCount: scoped.length
  };
}

function buildCostCampaigns(campaigns) {
  return campaigns
    .filter(c => typeof c.spend === 'number' && !isNaN(c.spend))
    .map(c => ({
      id: c.campaign_id,
      date: c.date,
      channel: c.channel || 'Not specified',
      spend: c.spend,
      leads: typeof c.leads === 'number' ? c.leads : 0,
      conversions: typeof c.conversions === 'number' ? c.conversions : 0,
      cpl: (typeof c.leads === 'number' && c.leads > 0) ? c.spend / c.leads : null
    }));
}

function fmtMoneyAbbrev(n) {
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + n.toFixed(0);
}
function fmtCountAbbrev(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(n % 1e6 === 0 ? 0 : 1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n % 1e3 === 0 ? 0 : 1) + 'K';
  return Math.round(n).toString();
}
function fmtMoneyInt(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
function fmtInt(n) { return Math.round(n).toLocaleString('en-US'); }
function fmtPct(n, d = 2) { return n.toFixed(d) + '%'; }

if (typeof module !== 'undefined') {
  module.exports = { computeAggregates, buildCostCampaigns, computeWeekdayAgg, bucketChannel, isoWeekday, monthLabel, fmtMoneyAbbrev, fmtMoneyInt, fmtInt, fmtPct, spendMixFor, inMonth, computeTrendStats, computeTrendDailyStats };
}

// ---------- Charts and views ----------
const blue = '#3B82F6', green = '#10B981', amber = '#F59E0B', red = '#EF4444', purple = '#8B5CF6', slate = '#64748B';
const palette = [blue, green, amber, purple, slate, '#EC4899', '#14B8A6'];
const CHANNEL_COLORS = { 'Google Ads': blue, 'Meta Ads': purple, 'Marketplace Ads': amber, 'TikTok Ads': '#0F172A', 'Email Marketing': green, 'Influencers': '#EC4899', 'Social Media': '#F43F5E', 'Organic': '#14B8A6', 'Referral': '#6366F1', 'Not specified': slate };
const channelColors = labels => labels.map(l => CHANNEL_COLORS[l] || '#94A3B8');
const badgeColors = {
  'Google Ads': 'bg-blue-50 text-blue-600',
  'Meta Ads': 'bg-purple-50 text-purple-600',
  'Marketplace Ads': 'bg-amber-50 text-amber-600',
  'TikTok Ads': 'bg-slate-100 text-slate-700',
  'Email Marketing': 'bg-emerald-50 text-emerald-600',
  'Influencers': 'bg-rose-50 text-rose-600',
  'Social Media': 'bg-rose-50 text-rose-600',
  'Not specified': 'bg-slate-100 text-slate-500'
};

const baseOpts = { responsive: true, maintainAspectRatio: false };
const noAxes = { x: { display: false }, y: { display: false } };
const axesWithLabels = (xLabel, yLabel) => ({
  x: {
    grid: { display: false },
    ticks: {
      font: { size: 9 },
      maxTicksLimit: 6,
      autoSkip: true,
      callback: function (val) {
        const raw = this.getLabelForValue(val);
        const m = /^(\d{4})-(\d{2})$/.exec(raw);
        if (!m) return raw;
        const short = MONTH_NAMES[Number(m[2]) - 1].slice(0, 3);
        return `${short} '${m[1].slice(2)}`;
      }
    },
    title: { display: true, text: xLabel, font: { size: 9, weight: '600' }, color: '#64748B' }
  },
  y: {
    grid: { color: '#F1F5F9' },
    ticks: { font: { size: 9 }, maxTicksLimit: 5, callback: v => Math.round(v * 10) / 10 + '%' },
    title: { display: true, text: yLabel, font: { size: 9, weight: '600' }, color: '#64748B' }
  }
});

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

function renderKPIs(agg) {
  document.getElementById('methodConvCount').textContent = '~' + fmtMoneyAbbrev(agg.funnel.conversions).replace('$', '');
  document.getElementById('methodCustCount').textContent = fmtInt(agg.totalCustomers);
  document.getElementById('kpiSpend').textContent = fmtMoneyAbbrev(agg.totalSpend);
  document.getElementById('kpiCAC').textContent = fmtMoneyInt(agg.blendedCAC);
  document.getElementById('kpiLTV').textContent = fmtMoneyInt(agg.blendedLTV);
  document.getElementById('kpiCustomers').textContent = fmtInt(agg.paidCustomersCount);
  document.getElementById('kpiConvRate').textContent = fmtPct(agg.convRate);

  const ratioEl = document.getElementById('kpiRatio');
  const ratioCard = document.getElementById('kpiRatioCard');
  const healthy = agg.ratio >= 1;
  ratioEl.innerHTML = agg.ratio.toFixed(2) + 'x' + (healthy ? '' : ' <span class="text-[10px] font-semibold">⚠</span>');
  ratioEl.className = 'text-lg font-bold ' + (healthy ? 'text-emerald-600' : 'text-rose-600');
  ratioCard.className = 'card px-3 py-2 ring-1 ' + (healthy ? 'ring-emerald-200' : 'ring-rose-200');
}

function showLoadError(err) {
  console.error(err);
  ['kpiSpend', 'kpiCAC', 'kpiLTV', 'kpiCustomers', 'kpiConvRate', 'kpiRatio'].forEach(id => {
    document.getElementById(id).textContent = '—';
  });
  document.getElementById('kpiRatio').title = err.message;
  document.getElementById('stageTitle').textContent = 'Could not load data';
  document.getElementById('stageSub').textContent = err.message;
  document.getElementById('insightText').textContent = 'Make sure you\'re serving the site with "python app.py" (not opening the HTML file directly) and that the CSVs are in data/clean/ at the repo root.';
}

function killChart(c) { if (c) c.destroy(); return null; }

function renderTrend() {
  const channel = document.getElementById('filterTrendChannel').value;
  const month = document.getElementById('filterTrendMonth').value;
  const byDay = month !== 'all' && month !== 'no_date';
  const stats = byDay ? computeTrendDailyStats(rawCampaigns, channel, month) : computeTrendStats(rawCampaigns, channel, month);
  const rawLabels = byDay ? stats.days : stats.months;
  const chartLabels = byDay ? stats.days.map(dayNum) : stats.months;
  const spendArr = byDay ? stats.spendD : stats.spendM;
  const convArr = byDay ? stats.convD : stats.convM;
  const cacArr = byDay ? stats.cacD : stats.cacM;

  const scopeParts = [];
  if (month !== 'all') scopeParts.push(scopeLabel(month));
  if (channel !== 'all') scopeParts.push(channel);
  const scopeSuffix = scopeParts.length ? ` · ${scopeParts.join(' · ')}` : '';
  const hasData = rawLabels.length > 0;

  document.getElementById('stageTitle').textContent = byDay ? 'Spend vs Conversions — Daily Trend' : 'Spend vs Conversions — Monthly Trend';
  document.getElementById('stageSub').textContent = hasData
    ? `${byDay ? dayLabel(rawLabels[0]) : monthLabel(rawLabels[0])} – ${byDay ? dayLabel(rawLabels[rawLabels.length - 1]) : monthLabel(rawLabels[rawLabels.length - 1])}, ${stats.campaignCount} campaigns${scopeSuffix}`
    : `No campaigns${scopeSuffix}`;
  document.getElementById('stageBadge').textContent = byDay ? `${rawLabels.length} days` : `${rawLabels.length} months`;
  document.getElementById('stageBadge').className = 'text-[10px] font-semibold px-2 py-1 rounded-full border border-blue-200 bg-blue-50 text-blue-600';
  document.getElementById('trendFilterNote').textContent = scopeParts.length
    ? `${fmtInt(stats.campaignCount)} campaigns, $${fmtInt(stats.totalSpend)} spend`
    : '';

  mainChart = killChart(mainChart);
  mainChart = new Chart(document.getElementById('mainChart'), {
    type: 'line',
    data: {
      labels: chartLabels, datasets: [
        { label: 'Spend ($)', data: spendArr, borderColor: blue, backgroundColor: 'rgba(59,130,246,.06)', borderWidth: 2, tension: .3, fill: true, yAxisID: 'y', pointRadius: 3, pointHoverRadius: 5, pointBackgroundColor: blue, pointBorderColor: '#fff', pointBorderWidth: 1 },
        { label: 'Conversions', data: convArr, borderColor: green, backgroundColor: 'rgba(16,185,129,.06)', borderWidth: 2, tension: .3, fill: true, yAxisID: 'y1', pointRadius: 3, pointHoverRadius: 5, pointBackgroundColor: green, pointBorderColor: '#fff', pointBorderWidth: 1 }
      ]
    },
    options: {
      ...baseOpts,
      plugins: {
        legend: { position: 'top', align: 'end', labels: { boxWidth: 8, font: { size: 10 } } },
        tooltip: { callbacks: { title: items => byDay ? dayLabel(stats.days[items[0].dataIndex]) : monthLabel(stats.months[items[0].dataIndex]) } },
        peakLabels: { format: (value, di) => di === 0 ? fmtMoneyAbbrev(value) : `${fmtInt(value)} conv.` }
      },
      scales: {
        y: { position: 'left', grid: { color: '#F1F5F9' }, ticks: { font: { size: 9 } } },
        y1: { position: 'right', grid: { drawOnChartArea: false }, ticks: { font: { size: 9 } } },
        x: {
          grid: { display: false },
          ticks: { maxTicksLimit: byDay ? 15 : 6, font: { size: 9 } },
          title: byDay ? { display: true, text: monthLabel(month), font: { size: 9, weight: '600' }, color: '#64748B' } : undefined
        }
      }
    }
  });
  document.getElementById('sub1Title').textContent = byDay ? 'Daily Cost per Conversion' : 'Monthly Cost per Conversion';
  sub1Chart = killChart(sub1Chart);
  sub1Chart = new Chart(document.getElementById('sub1'), {
    type: 'line',
    data: { labels: chartLabels, datasets: [{ data: cacArr, borderColor: red, backgroundColor: 'rgba(239,68,68,.08)', borderWidth: 2, tension: .3, fill: true, pointRadius: 3, pointHoverRadius: 5, pointBackgroundColor: red, pointBorderColor: '#fff', pointBorderWidth: 1 }] },
    options: {
      ...baseOpts,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: items => byDay ? dayLabel(stats.days[items[0].dataIndex]) : monthLabel(stats.months[items[0].dataIndex]),
            label: ctx => ctx.parsed.y == null ? 'No conversions' : `$${ctx.parsed.y.toFixed(2)} / conversion`
          }
        }
      },
      scales: byDay
        ? { x: { grid: { display: false }, ticks: { maxTicksLimit: 15, font: { size: 8 } }, title: { display: true, text: monthLabel(month), font: { size: 8, weight: '600' }, color: '#64748B' } }, y: { grid: { color: '#F1F5F9' }, ticks: { font: { size: 8 } } } }
        : noAxes
    }
  });
  const mix = spendMixFor(rawCampaigns, month);
  document.getElementById('sub2Title').textContent = month === 'all' ? 'Spend Mix by Channel' : `Spend Mix by Channel — ${scopeLabel(month)}`;
  sub2Chart = killChart(sub2Chart);
  sub2Chart = new Chart(document.getElementById('sub2'), { type: 'doughnut', data: { labels: mix.channels, datasets: [{ data: mix.spend, backgroundColor: channelColors(mix.channels), borderWidth: 0 }] }, options: { ...baseOpts, radius: '70%', plugins: { legend: { position: 'right', align: 'center', labels: { boxWidth: 16, font: { size: 13 }, padding: 12 } }, centerText: { text: fmtMoneyAbbrev(mix.total), subtext: 'Total Spend' } }, cutout: '62%' } });
}

function renderChannel() {
  const stats = AGG;
  document.getElementById('stageTitle').textContent = 'CAC vs Revenue per Customer by Channel';
  document.getElementById('stageSub').textContent = 'All-time totals. Customers and spend with no channel label are not compared here.';
  document.getElementById('stageBadge').textContent = `${stats.underwaterCount} of ${stats.channels.length} channels with revenue below CAC`;
  document.getElementById('stageBadge').className = 'text-[10px] font-semibold px-2 py-1 rounded-full border border-rose-200 bg-rose-50 text-rose-600';

  mainChart = killChart(mainChart);
  mainChart = new Chart(document.getElementById('mainChart'), {
    type: 'bar',
    data: { labels: stats.channels, datasets: [{ label: 'CAC', data: stats.cacByChannel, backgroundColor: red, borderRadius: 6 }, { label: 'Revenue / customer', data: stats.ltvByChannel, backgroundColor: green, borderRadius: 6 }] },
    options: { ...baseOpts, plugins: { legend: { position: 'top', align: 'end', labels: { boxWidth: 8, font: { size: 10 } } } }, scales: { y: { grid: { color: '#F1F5F9' }, ticks: { font: { size: 9 }, callback: v => fmtMoneyAbbrev(v) } }, x: { grid: { display: false }, ticks: { font: { size: 9 } } } } }
  });
  document.getElementById('sub1Title').textContent = 'Revenue Return on CAC (before margin)';
  sub1Chart = killChart(sub1Chart);
  sub1Chart = new Chart(document.getElementById('sub1'), { type: 'bar', data: { labels: stats.channels, datasets: [{ data: stats.roiByChannel, backgroundColor: stats.roiByChannel.map(v => v >= 0 ? green : red), borderRadius: 4 }] }, options: { ...baseOpts, indexAxis: 'y', plugins: { legend: { display: false } }, scales: { x: { grid: { color: '#F1F5F9' }, ticks: { font: { size: 8 }, callback: v => v + '%' } }, y: { grid: { display: false }, ticks: { font: { size: 8 } } } } } });
  document.getElementById('sub2Title').textContent = 'Customers Acquired by Channel';
  sub2Chart = killChart(sub2Chart);
  sub2Chart = new Chart(document.getElementById('sub2'), { type: 'doughnut', data: { labels: stats.channels, datasets: [{ data: stats.custByChannelVals, backgroundColor: channelColors(stats.channels), borderWidth: 0 }] }, options: { ...baseOpts, radius: '70%', plugins: { legend: { position: 'right', align: 'center', labels: { boxWidth: 16, font: { size: 13 }, padding: 12 } }, centerText: { text: fmtInt(stats.custByChannelVals.reduce((s, v) => s + v, 0)), subtext: 'Labeled', font: '700 12px Inter, system-ui, sans-serif', subFont: '600 7px Inter, system-ui, sans-serif' } }, cutout: '62%' } });
}

function renderFunnel() {
  const f = AGG.funnel;
  document.getElementById('stageTitle').textContent = 'Acquisition Funnel';
  document.getElementById('stageSub').textContent = `Aggregated across ${AGG.totalValidCampaigns} campaigns`;
  document.getElementById('stageBadge').textContent = `${f.endToEndPct.toFixed(2)}% conversions/clicks`;
  document.getElementById('stageBadge').className = 'text-[10px] font-semibold px-2 py-1 rounded-full border border-amber-200 bg-amber-50 text-amber-600';

  mainChart = new Chart(document.getElementById('mainChart'), {
    type: 'bar',
    data: { labels: ['Impressions', 'Clicks', 'Leads', 'Conversions'], datasets: [{ data: [f.impressions, f.clicks, f.leads, f.conversions], backgroundColor: [blue, green, amber, red], borderRadius: 6 }] },
    options: { ...baseOpts, indexAxis: 'y', plugins: { legend: { display: false } }, scales: { x: { type: 'logarithmic', grid: { color: '#F1F5F9' }, ticks: { font: { size: 9 }, maxTicksLimit: 5, autoSkip: true, callback: v => { const l = Math.log10(v); return Number.isInteger(l) ? fmtCountAbbrev(v) : null; } } }, y: { grid: { display: false }, ticks: { font: { size: 10 } } } } }
  });
  document.getElementById('sub1Title').textContent = 'Monthly CTR';
  sub1Chart = new Chart(document.getElementById('sub1'), { type: 'line', data: { labels: AGG.months, datasets: [{ data: AGG.ctrM, borderColor: blue, backgroundColor: 'rgba(59,130,246,.08)', borderWidth: 2, tension: .3, fill: true, pointRadius: 0 }] }, options: { ...baseOpts, plugins: { legend: { display: false } }, scales: axesWithLabels('Month', 'CTR (%)') } });
  document.getElementById('sub2Title').textContent = 'Monthly Conversion Rate';
  sub2Chart = new Chart(document.getElementById('sub2'), { type: 'line', data: { labels: AGG.months, datasets: [{ data: AGG.convRateM, borderColor: amber, backgroundColor: 'rgba(245,158,11,.08)', borderWidth: 2, tension: .3, fill: true, pointRadius: 0 }] }, options: { ...baseOpts, plugins: { legend: { display: false } }, scales: axesWithLabels('Month', 'Conversion Rate (%)') } });
}

function renderWeekday() {
  const topDay = AGG.weekdays[AGG.bestWeekdayIdx];
  document.getElementById('stageTitle').textContent = 'Conversion Rate by Day of Week';
  document.getElementById('stageSub').textContent = `${topDay} has the highest conversions per click`;
  document.getElementById('stageBadge').textContent = `${topDay} peak`;
  document.getElementById('stageBadge').className = 'text-[10px] font-semibold px-2 py-1 rounded-full border border-emerald-200 bg-emerald-50 text-emerald-600';

  mainChart = new Chart(document.getElementById('mainChart'), {
    type: 'bar',
    data: { labels: AGG.weekdays, datasets: [{ data: AGG.weekdayRate, backgroundColor: AGG.weekdays.map((_, i) => i === AGG.bestWeekdayIdx ? green : blue), borderRadius: 6 }] },
    options: { ...baseOpts, plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => fmtPct(ctx.parsed.y) } } }, scales: { y: { beginAtZero: true, grid: { color: '#F1F5F9' }, ticks: { font: { size: 9 }, callback: v => v + '%' } }, x: { grid: { display: false }, ticks: { font: { size: 9 } } } } }
  });
  document.getElementById('sub1Title').textContent = 'Cost per Conversion by Day';
  sub1Chart = new Chart(document.getElementById('sub1'), { type: 'line', data: { labels: AGG.weekdays, datasets: [{ data: AGG.weekdayCost, borderColor: red, backgroundColor: 'rgba(239,68,68,.08)', borderWidth: 2, tension: .3, fill: true, pointRadius: 3, pointHoverRadius: 5, pointBackgroundColor: red, pointBorderColor: '#fff', pointBorderWidth: 1 }] }, options: { ...baseOpts, plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => `$${ctx.parsed.y.toFixed(2)} / conversion` } } }, scales: { y: { grid: { color: '#F1F5F9' }, ticks: { font: { size: 8 } } }, x: { grid: { display: false }, ticks: { font: { size: 8 } } } } } });
  document.getElementById('sub2Title').textContent = 'Spend by Day';
  sub2Chart = new Chart(document.getElementById('sub2'), { type: 'doughnut', data: { labels: AGG.weekdays, datasets: [{ data: AGG.weekdaySpend, backgroundColor: palette, borderWidth: 0 }] }, options: { ...baseOpts, radius: '90%', cutout: '62%', plugins: { legend: { position: 'right', align: 'center', labels: { boxWidth: 11, font: { size: 11 }, padding: 6 } }, tooltip: { callbacks: { label: ctx => fmtMoneyInt(ctx.parsed) } }, centerText: { text: fmtMoneyAbbrev(AGG.weekdaySpend.reduce((s, v) => s + v, 0)), subtext: 'Total Spend', font: '700 12px Inter, system-ui, sans-serif', subFont: '600 7px Inter, system-ui, sans-serif' } } } });
}

function renderTop() {
  if (!allCampaigns) {
    document.getElementById('stageSub').textContent = 'Loading campaign data…';
    document.getElementById('stageBadge').textContent = '…';
    document.getElementById('filterCount').textContent = '';
    return;
  }

  const filtered = getFilteredCampaigns().filter(c => c.conversions > 0);
  const sorted = [...filtered].sort((a, b) => b.conversions - a.conversions);
  const filtersActive = document.getElementById('filterChannel').value !== 'all'
    || document.getElementById('filterDateStart').value || document.getElementById('filterDateEnd').value
    || document.getElementById('filterSpendMin').value || document.getElementById('filterSpendMax').value
    || document.getElementById('filterConvMin').value;
  const displayed = filtersActive ? sorted : sorted.slice(0, 15);

  document.getElementById('stageTitle').textContent = filtersActive ? `Campaigns by Conversions — Filtered` : `Top ${displayed.length} Campaigns by Conversions`;
  document.getElementById('stageSub').textContent = filtersActive
    ? `${sorted.length.toLocaleString('en-US')} campaigns matching filters, ranked by conversions`
    : `Best-performing of ${sorted.length.toLocaleString('en-US')} campaigns with conversions`;
  document.getElementById('stageBadge').textContent = displayed.length ? `${displayed.length} campaigns` : 'No matches';
  document.getElementById('stageBadge').className = 'text-[10px] font-semibold px-2 py-1 rounded-full border ' + (displayed.length ? 'border-slate-200 bg-slate-50 text-slate-600' : 'border-rose-200 bg-rose-50 text-rose-600');
  document.getElementById('filterCount').textContent = filtersActive ? `Filtered by ${describeActiveFilters().join(', ')} — ${sorted.length} match` : '';

  const tbody = document.getElementById('topCampaignsBody'); tbody.innerHTML = '';
  if (!displayed.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="py-6 text-center text-slate-400 text-xs">No campaigns match these filters — try widening the range.</td></tr>`;
  } else {
    tbody.innerHTML = displayed.map((c, i) => {
      const badge = badgeColors[c.channel] || 'bg-slate-100 text-slate-700';
      const rankTag = i < 15 ? `<span class="bg-emerald-50 text-emerald-600 px-1.5 py-0.5 rounded text-[10px] font-semibold">#${i + 1}</span>` : '';
      return `<tr class="hover:bg-slate-50">
        <td class="py-1.5 px-2 font-semibold text-slate-900">${c.id}</td>
        <td class="py-1.5 px-2 text-slate-500">${c.date || 'No date'}</td>
        <td class="py-1.5 px-2"><span class="${badge} px-1.5 py-0.5 rounded text-[10px] font-medium">${c.channel}</span></td>
        <td class="py-1.5 px-2">$${c.spend.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
        <td class="py-1.5 px-2">${c.leads.toLocaleString('en-US')}</td>
        <td class="py-1.5 px-2 font-semibold text-slate-900">${c.conversions.toLocaleString('en-US')}</td>
        <td class="py-1.5 px-2">${c.cpl ? '$' + c.cpl.toFixed(2) : '—'}</td>
        <td class="py-1.5 px-2">${rankTag}</td>
      </tr>`;
    }).join('');
  }

  document.getElementById('sub1Title').textContent = 'Conversions by Channel (All Campaigns)';
  const allTop = allCampaigns.filter(c => c.conversions > 0);
  const chCounts = {}; allTop.forEach(c => { chCounts[c.channel] = (chCounts[c.channel] || 0) + c.conversions; });
  const totalConvAllTop = Object.values(chCounts).reduce((a, b) => a + b, 0);
  sub1Chart = killChart(sub1Chart);
  sub1Chart = new Chart(document.getElementById('sub1'), { type: 'doughnut', data: { labels: Object.keys(chCounts), datasets: [{ data: Object.values(chCounts), backgroundColor: channelColors(Object.keys(chCounts)), borderWidth: 0 }] }, options: { ...baseOpts, radius: '70%', plugins: { legend: { position: 'right', align: 'center', labels: { boxWidth: 11, font: { size: 11 }, padding: 10 } }, centerText: { text: fmtInt(totalConvAllTop), subtext: 'Conversions', font: '700 12px Inter, system-ui, sans-serif', subFont: '600 7px Inter, system-ui, sans-serif' } }, cutout: '62%' } });

  const cplItems = filtered.filter(c => c.cpl != null);
  const excludedNoLeads = filtered.length - cplItems.length;
  const cplByChannel = {};
  cplItems.forEach(c => { (cplByChannel[c.channel] = cplByChannel[c.channel] || []).push(c); });
  const cplOf = rows => rows.reduce((s, c) => s + c.spend, 0) / rows.reduce((s, c) => s + c.leads, 0);
  const cplChannels = Object.keys(cplByChannel).sort((a, b) => cplOf(cplByChannel[a]) - cplOf(cplByChannel[b]));
  const cplAvgByChannel = cplChannels.map(ch => cplOf(cplByChannel[ch]));
  const cplCountByChannel = cplChannels.map(ch => cplByChannel[ch].length);
  const cplTitleBase = filtersActive ? `Cost per Lead by Channel (Filtered, ${cplItems.length})` : `Cost per Lead by Channel (All ${cplItems.length})`;
  const cplExcludedNote = excludedNoLeads > 0 ? ` <span class="text-slate-300 normal-case">· ${excludedNoLeads} excluded, no lead data</span>` : '';
  document.getElementById('sub2Title').innerHTML = cplTitleBase + cplExcludedNote;
  sub2Chart = killChart(sub2Chart);
  sub2Chart = new Chart(document.getElementById('sub2'), {
    type: 'bar',
    data: { labels: cplChannels, datasets: [{ data: cplAvgByChannel, backgroundColor: channelColors(cplChannels), borderRadius: 6 }] },
    options: {
      ...baseOpts,
      indexAxis: 'y',
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => `$${ctx.parsed.x.toFixed(2)} per lead · ${cplCountByChannel[ctx.dataIndex]} campaigns` } } },
      scales: { x: { grid: { color: '#F1F5F9' }, ticks: { font: { size: 8 } } }, y: { grid: { display: false }, ticks: { font: { size: 8 } } } }
    }
  });
}

function renderCost() {
  document.getElementById('stageTitle').textContent = 'Lowest vs. Highest Spend Campaigns';

  if (!allCampaigns) {
    document.getElementById('stageSub').textContent = 'Loading campaign data…';
    document.getElementById('stageBadge').textContent = '…';
    document.getElementById('filterCount').textContent = '';
    return;
  }

  const filtered = getFilteredCampaigns();
  const sorted = [...filtered].sort((a, b) => a.spend - b.spend);
  const cheapest = sorted.slice(0, 8);
  const priciest = sorted.slice(-8).reverse();
  const n = filtered.length;
  const totalSpend = filtered.reduce((s, c) => s + c.spend, 0);
  const minSpend = n ? sorted[0].spend : 0;
  const maxSpend = n ? sorted[n - 1].spend : 0;
  const filtersActive = document.getElementById('filterChannel').value !== 'all'
    || document.getElementById('filterDateStart').value || document.getElementById('filterDateEnd').value
    || document.getElementById('filterSpendMin').value || document.getElementById('filterSpendMax').value
    || document.getElementById('filterConvMin').value;

  document.getElementById('stageSub').textContent = filtersActive
    ? `${n.toLocaleString('en-US')} campaigns matching filters, of ${allCampaigns.length} total with valid spend · ${fmtMoneyAbbrev(totalSpend)} filtered spend · scroll to see all`
    : `8 lowest- and 8 highest-spend campaigns, of ${allCampaigns.length} with valid spend data`;
  document.getElementById('stageBadge').textContent = n ? `${fmtMoneyAbbrev(minSpend)} – ${fmtMoneyAbbrev(maxSpend)} range` : 'No matches';
  document.getElementById('stageBadge').className = 'text-[10px] font-semibold px-2 py-1 rounded-full border ' + (n ? 'border-slate-200 bg-slate-50 text-slate-600' : 'border-rose-200 bg-rose-50 text-rose-600');
  document.getElementById('filterCount').textContent = filtersActive ? `Filtered by ${describeActiveFilters().join(', ')} — ${n} match` : '';

  const tbody = document.getElementById('topCampaignsBody'); tbody.innerHTML = '';
  const rowHtml = (c, tag, tagClass) => `<tr class="hover:bg-slate-50">
      <td class="py-1.5 px-2 font-semibold text-slate-900">${c.id}</td>
      <td class="py-1.5 px-2 text-slate-500">${c.date || 'No date'}</td>
      <td class="py-1.5 px-2"><span class="${badgeColors[c.channel] || "bg-slate-100 text-slate-700"} px-1.5 py-0.5 rounded text-[10px] font-medium">${c.channel}</span></td>
      <td class="py-1.5 px-2">$${c.spend.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
      <td class="py-1.5 px-2">${c.leads.toLocaleString('en-US')}</td>
      <td class="py-1.5 px-2 font-semibold text-slate-900">${c.conversions.toLocaleString('en-US')}</td>
      <td class="py-1.5 px-2">${c.cpl ? '$' + c.cpl.toFixed(2) : '—'}</td>
      <td class="py-1.5 px-2">${tag ? `<span class="${tagClass} px-1.5 py-0.5 rounded text-[10px] font-semibold">${tag}</span>` : ''}</td>
    </tr>`;

  if (n === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="py-6 text-center text-slate-400 text-xs">No campaigns match these filters — try widening the range.</td></tr>`;
  } else if (filtersActive) {
    const cheapIds = new Set(cheapest.map(c => c.id)), priceyIds = new Set(priciest.map(c => c.id));
    tbody.innerHTML = sorted.map(c => {
      const tag = cheapIds.has(c.id) ? 'LOWEST' : priceyIds.has(c.id) ? 'HIGHEST' : '';
      const tagClass = tag === 'LOWEST' ? 'bg-emerald-50 text-emerald-600' : tag === 'HIGHEST' ? 'bg-rose-50 text-rose-600' : '';
      return rowHtml(c, tag, tagClass);
    }).join('');
  } else {
    tbody.innerHTML = cheapest.map(c => rowHtml(c, 'LOWEST', 'bg-emerald-50 text-emerald-600')).join('') + priciest.map(c => rowHtml(c, 'HIGHEST', 'bg-rose-50 text-rose-600')).join('');
  }

  const selectedChannel = document.getElementById('filterChannel').value;
  const spendDistPrefix = selectedChannel === 'all' ? 'Total' : selectedChannel;
  document.getElementById('sub1Title').textContent = `${spendDistPrefix} Spend Distribution ($10K buckets)`;
  const bucketSize = 10000;
  const numBuckets = n ? Math.max(1, Math.ceil((maxSpend + 1) / bucketSize)) : 0;
  const bucketCounts = new Array(numBuckets).fill(0);
  filtered.forEach(c => {
    let idx = Math.floor(c.spend / bucketSize);
    if (idx >= numBuckets) idx = numBuckets - 1;
    bucketCounts[idx]++;
  });
  const bucketLabels = bucketCounts.map((_, i) => `$${i * 10}K–${(i + 1) * 10}K`);
  const bucketColors = bucketCounts.map((_, i) => palette[i % palette.length]);
  sub1Chart = killChart(sub1Chart);
  sub1Chart = new Chart(document.getElementById('sub1'), {
    type: 'bar',
    data: { labels: bucketLabels, datasets: [{ data: bucketCounts, backgroundColor: bucketColors, borderRadius: 4 }] },
    options: { ...baseOpts, plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => `${ctx.parsed.y} campaigns` } } }, scales: { y: { grid: { color: '#F1F5F9' }, ticks: { font: { size: 8 }, precision: 0 } }, x: { grid: { display: false }, ticks: { font: { size: 7 } } } } }
  });

  document.getElementById('sub2Title').textContent = 'Channel Mix — All Campaigns';
  const chCounts = {}; allCampaigns.forEach(c => { chCounts[c.channel] = (chCounts[c.channel] || 0) + 1; });
  sub2Chart = killChart(sub2Chart);
  sub2Chart = new Chart(document.getElementById('sub2'), { type: 'doughnut', data: { labels: Object.keys(chCounts), datasets: [{ data: Object.values(chCounts), backgroundColor: channelColors(Object.keys(chCounts)), borderWidth: 0 }] }, options: { ...baseOpts, radius: '70%', plugins: { legend: { position: 'right', align: 'center', labels: { boxWidth: 12, font: { size: 11 }, padding: 10 } }, centerText: { text: fmtInt(allCampaigns.length), subtext: 'Campaigns' } }, cutout: '62%' } });
}

const renderers = { trend: renderTrend, channel: renderChannel, funnel: renderFunnel, weekday: renderWeekday, top: renderTop, cost: renderCost };

// ---------- UI state, filters and startup ----------
let AGG = null;
let allCampaigns = null;
let rawCustomers = null, rawCampaigns = null, rawSales = null;
let mainChart = null, sub1Chart = null, sub2Chart = null;
let currentTab = 'trend';

function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll('.tabbtn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  mainChart = killChart(mainChart); sub1Chart = killChart(sub1Chart); sub2Chart = killChart(sub2Chart);
  const canvas = document.getElementById('mainChart'), tableWrap = document.getElementById('tableWrap');
  if (tab === 'top' || tab === 'cost') { canvas.classList.add('hidden'); tableWrap.classList.remove('hidden'); }
  else { canvas.classList.remove('hidden'); tableWrap.classList.add('hidden'); }
  document.getElementById('costFilters').classList.toggle('hidden', tab !== 'cost' && tab !== 'top');
  document.getElementById('trendFilters').classList.toggle('hidden', tab !== 'trend');
  if (AGG) renderers[tab]();
}

document.querySelectorAll('.tabbtn').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));

['filterChannel', 'filterDateStart', 'filterDateEnd', 'filterSpendMin', 'filterSpendMax', 'filterConvMin'].forEach(id => {
  document.getElementById(id).addEventListener('input', () => { if (currentTab === 'cost' || currentTab === 'top') renderers[currentTab](); });
});
document.getElementById('filterResetBtn').addEventListener('click', () => {
  document.getElementById('filterChannel').value = 'all';
  document.getElementById('filterDateStart').value = '';
  document.getElementById('filterDateEnd').value = '';
  document.getElementById('filterSpendMin').value = '';
  document.getElementById('filterSpendMax').value = '';
  document.getElementById('filterConvMin').value = '';
  if (currentTab === 'cost' || currentTab === 'top') renderers[currentTab]();
});

document.getElementById('filterTrendChannel').addEventListener('change', () => { if (currentTab === 'trend') renderers.trend(); });
document.getElementById('filterTrendMonth').addEventListener('change', () => { if (currentTab === 'trend') renderers.trend(); });

function populateMonthFilter(selectId) {
  const sel = document.getElementById(selectId);
  AGG.months.forEach(m => {
    const opt = document.createElement('option');
    opt.value = m; opt.textContent = monthLabel(m);
    sel.appendChild(opt);
  });
  const hasNoDateCampaigns = (rawCampaigns || []).some(c => typeof c.spend === 'number' && !isNaN(c.spend) && !campaignHasDate(c));
  if (hasNoDateCampaigns) {
    const opt = document.createElement('option');
    opt.value = 'no_date'; opt.textContent = 'No date';
    sel.appendChild(opt);
  }
}

function populateChannelFilter() {
  const sel = document.getElementById('filterChannel');
  [...new Set(allCampaigns.map(c => c.channel))].sort().forEach(ch => {
    const opt = document.createElement('option');
    opt.value = ch; opt.textContent = ch;
    sel.appendChild(opt);
  });
}

function populateTrendChannelFilter() {
  const sel = document.getElementById('filterTrendChannel');
  [...new Set(allCampaigns.map(c => c.channel))].sort().forEach(ch => {
    const opt = document.createElement('option');
    opt.value = ch; opt.textContent = ch;
    sel.appendChild(opt);
  });
}

function setFilterBounds() {
  if (!allCampaigns.length) return;
  const dates = allCampaigns.filter(campaignHasDate).map(c => c.date).sort();
  const dStart = document.getElementById('filterDateStart'), dEnd = document.getElementById('filterDateEnd');
  dStart.min = dEnd.min = dates[0];
  dStart.max = dEnd.max = dates[dates.length - 1];
  const spends = allCampaigns.map(c => c.spend);
  document.getElementById('filterSpendMin').placeholder = `Min ($${Math.floor(Math.min(...spends)).toLocaleString('en-US')})`;
  document.getElementById('filterSpendMax').placeholder = `Max ($${Math.ceil(Math.max(...spends)).toLocaleString('en-US')})`;
  const maxConv = Math.max(...allCampaigns.map(c => c.conversions));
  document.getElementById('filterConvMin').max = maxConv;
  document.getElementById('filterConvMin').placeholder = `Min conversions (0–${maxConv})`;
}

function describeActiveFilters() {
  const parts = [];
  const channel = document.getElementById('filterChannel').value;
  if (channel !== 'all') parts.push(`Channel: ${channel}`);
  const dateStart = document.getElementById('filterDateStart').value;
  const dateEnd = document.getElementById('filterDateEnd').value;
  if (dateStart || dateEnd) parts.push(`Date: ${dateStart || '…'} to ${dateEnd || '…'}`);
  const spendMin = document.getElementById('filterSpendMin').value;
  const spendMax = document.getElementById('filterSpendMax').value;
  if (spendMin || spendMax) parts.push(`Spend: $${spendMin || '0'}–$${spendMax || '∞'}`);
  const convMin = document.getElementById('filterConvMin').value;
  if (convMin) parts.push(`Conversions ≥ ${convMin}`);
  return parts;
}

function getFilteredCampaigns() {
  if (!allCampaigns) return [];
  const channel = document.getElementById('filterChannel').value;
  const dateStart = document.getElementById('filterDateStart').value;
  const dateEnd = document.getElementById('filterDateEnd').value;
  const spendMin = parseFloat(document.getElementById('filterSpendMin').value);
  const spendMax = parseFloat(document.getElementById('filterSpendMax').value);
  const convMin = parseFloat(document.getElementById('filterConvMin').value);
  return allCampaigns.filter(c => {
    if (channel !== 'all' && c.channel !== channel) return false;
    if ((dateStart || dateEnd) && !campaignHasDate(c)) return false;
    if (dateStart && c.date < dateStart) return false;
    if (dateEnd && c.date > dateEnd) return false;
    if (!isNaN(spendMin) && c.spend < spendMin) return false;
    if (!isNaN(spendMax) && c.spend > spendMax) return false;
    if (!isNaN(convMin) && c.conversions < convMin) return false;
    return true;
  });
}

function setupInsights(insights) {
  let ii = 0;
  const insightEl = document.getElementById('insightText');
  insightEl.textContent = insights[0];
  setInterval(() => {
    ii = (ii + 1) % insights.length;
    insightEl.style.opacity = 0;
    setTimeout(() => { insightEl.textContent = insights[ii]; insightEl.style.opacity = 1; }, 200);
  }, 4500);
}

async function init() {
  try {
    const { customers, campaigns, sales } = await loadAllData();
    AGG = computeAggregates(customers, campaigns, sales);
    allCampaigns = buildCostCampaigns(campaigns);
    rawCustomers = customers; rawCampaigns = campaigns; rawSales = sales;

    renderKPIs(AGG);
    populateChannelFilter();
    populateTrendChannelFilter();
    populateMonthFilter('filterTrendMonth');
    setFilterBounds();
    setupInsights(AGG.insights);
    switchTab('trend');
  } catch (err) {
    showLoadError(err);
  }
}

init();
