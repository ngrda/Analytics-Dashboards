// ============================================================================
// data.js — Carga y agregación de datos.
// TODO lo que se muestra en el dashboard se calcula aquí, en vivo, a partir
// de los 3 CSV (customers.csv, marketing_campaigns.csv, sales.csv).
// No hay ningún número o array escrito a mano: si cambian los CSV, el
// dashboard entero se recalcula solo.
// ============================================================================

const CSV_PATHS = {
  customers: '../data/clean/customers.csv',
  campaigns: '../data/clean/marketing_campaigns.csv',
  sales: '../data/clean/sales.csv'
};

// Canales "pagos" (con costo) que aparecen en marketing_campaigns.csv se
// agrupan en los mismos buckets que acquisition_channel de customers.csv,
// para poder cruzar ambos datasets de forma consistente (ver panel "Methodology").
const CHANNEL_BUCKET_MAP = {
  'Meta Ads': 'Social Media',
  'TikTok Ads': 'Social Media',
  'Influencers': 'Social Media'
};
function bucketChannel(rawChannel) {
  return CHANNEL_BUCKET_MAP[rawChannel] || rawChannel;
}

// Canales de adquisición sin costo (no vienen de campañas pagas)
const FREE_CHANNELS = new Set(['Organic', 'Referral']);

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function fetchCsv(path) {
  return fetch(path)
    .then(r => {
      if (!r.ok) throw new Error(`No se pudo leer ${path} (HTTP ${r.status})`);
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

// Devuelve el día de la semana (0=Mon..6=Sun) de una fecha "YYYY-MM-DD",
// sin desfases de zona horaria (parseamos año/mes/día a mano en vez de
// dejar que el motor de JS interprete el string).
function isoWeekday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const jsDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
  return (jsDay + 6) % 7; // 0=Mon..6=Sun
}

// Agrega conversiones/spend/costo por día de semana para CUALQUIER subconjunto
// de campañas (todas, o filtradas por canal/fecha/spend/conversiones). Se usa
// tanto para el cálculo inicial (computeAggregates) como para la pestaña
// Weekday cuando el usuario aplica filtros.
function computeWeekdayAgg(campaigns) {
  const agg = WEEKDAY_LABELS.map(() => ({ conv: 0, spend: 0, clicks: 0, rateConv: 0 }));
  campaigns.forEach(c => {
    if (!campaignHasDate(c)) return;
    const idx = isoWeekday(c.date);
    if (c.clicks > 0 && typeof c.conversions === 'number') { agg[idx].clicks += c.clicks; agg[idx].rateConv += c.conversions; }
    agg[idx].spend += c.spend;
    agg[idx].conv += (typeof c.conversions === 'number' ? c.conversions : 0);
  });
  return {
    conv: agg.map(d => d.conv),
    spend: agg.map(d => d.spend),
    rate: agg.map(d => d.clicks > 0 ? (d.rateConv / d.clicks) * 100 : null),
    cost: agg.map(d => d.conv > 0 ? d.spend / d.conv : null)
  };
}

function monthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

// Etiqueta de un día concreto ('2024-03-05' -> 'Mar 5'), usada en la cabecera
// de Trend cuando se filtra a un mes y el eje X pasa a ser diario.
function dayLabel(dateStr) {
  const [, m, d] = dateStr.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${d}`;
}
// Solo el número de día ('2024-03-05' -> '5'), para los ticks del eje X: ya
// se sabe el mes por el filtro activo, así que basta con el día.
function dayNum(dateStr) {
  return String(parseInt(dateStr.slice(8, 10), 10));
}

// Como monthLabel(), pero entiende el pseudo-mes 'no_date' usado en el
// selector de la pestaña Channel.
function scopeLabel(month) {
  return month === 'no_date' ? 'No date' : monthLabel(month);
}

// customers.csv y sales.csv no tienen necesariamente un campo de fecha (el
// código original nunca lo usa). Para poder filtrar el panel "Channel" por
// mes de forma honesta, intentamos detectar un campo de fecha reconocible en
// cada uno; si no existe, esa fuente se deja sin filtrar en vez de inventar
// un cruce temporal que los datos no soportan (ver `customersDated` /
// `salesDated` en computeChannelStats).
const DATE_FIELD_CANDIDATES = ['date', 'signup_date', 'acquisition_date', 'created_at', 'order_date', 'sale_date', 'purchase_date', 'signup_at'];
function detectDateField(rows) {
  if (!rows || !rows.length) return null;
  const keys = Object.keys(rows[0]);
  return DATE_FIELD_CANDIDATES.find(k => keys.includes(k)) || null;
}
function inMonth(dateStr, month) {
  return typeof dateStr === 'string' && dateStr.slice(0, 7) === month;
}
function campaignHasDate(c) {
  return typeof c.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.date);
}

// Recalcula TODO lo que pinta el panel "Channel" (spend, CAC, LTV, ROI,
// clientes por canal) acotado a un mes concreto, o sin acotar si
// month === 'all'. Reusa exactamente la misma lógica que computeAggregates
// para el bloque de canales, así que con month === 'all' da los mismos
// números que AGG.
function computeChannelStats(customers, campaigns, sales, month) {
  const custDateField = detectDateField(customers);
  const salesDateField = detectDateField(sales);

  const validCampaigns = campaigns.filter(c => typeof c.spend === 'number' && !isNaN(c.spend));
  const noDateCampaigns = validCampaigns.filter(c => !campaignHasDate(c));

  // 'no_date' es un pseudo-mes: agrupa exactamente las campañas que 'all'
  // incluye pero que ningún mes real puede mostrar (por no tener fecha).
  // Así, sumar cada mes real + 'no_date' reconstruye 'all' campaign-por-campaign.
  const campaignsInScope = month === 'all' ? validCampaigns
    : month === 'no_date' ? noDateCampaigns
    : validCampaigns.filter(c => inMonth(c.date, month));

  // customers.csv/sales.csv no tienen relación directa con la fecha de la
  // campaña, así que para 'no_date' (igual que para 'all') no tiene sentido
  // acotarlos por mes: se dejan sin filtrar.
  const customersInScope = (month === 'all' || month === 'no_date' || !custDateField)
    ? customers
    : customers.filter(c => inMonth(c[custDateField], month));

  const salesInScope = (month === 'all' || month === 'no_date' || !salesDateField)
    ? sales
    : sales.filter(s => inMonth(s[salesDateField], month));

  const paidCustomers = customersInScope.filter(c => c.acquisition_channel && !FREE_CHANNELS.has(c.acquisition_channel));

  const revByCustomer = {};
  salesInScope.forEach(s => {
    if (s.customer_id == null || typeof s.total !== 'number') return;
    revByCustomer[s.customer_id] = (revByCustomer[s.customer_id] || 0) + s.total;
  });

  const spendByBucket = {};
  campaignsInScope.forEach(c => {
    const b = bucketChannel(c.channel || 'Not specified');
    spendByBucket[b] = (spendByBucket[b] || 0) + c.spend;
  });

  const custCountByChannel = {};
  paidCustomers.forEach(c => {
    custCountByChannel[c.acquisition_channel] = (custCountByChannel[c.acquisition_channel] || 0) + 1;
  });

  // Solo canales presentes en ambos datasets dentro del mes (con spend y con clientes)
  const channels = Object.keys(custCountByChannel).filter(ch => spendByBucket[ch] != null).sort();
  const spendMix = channels.map(ch => spendByBucket[ch]);
  const custByChannelVals = channels.map(ch => custCountByChannel[ch]);
  const cacByChannel = channels.map((ch, i) => spendMix[i] / custByChannelVals[i]);
  const ltvByChannel = channels.map(ch => {
    const inCh = paidCustomers.filter(c => c.acquisition_channel === ch);
    return inCh.reduce((s, c) => s + (revByCustomer[c.customer_id] || 0), 0) / inCh.length;
  });
  const roiByChannel = channels.map((ch, i) => ((ltvByChannel[i] - cacByChannel[i]) / cacByChannel[i]) * 100);
  const underwaterCount = roiByChannel.filter(v => v < 0).length;

  return {
    channels, spendMix, custByChannelVals, cacByChannel, ltvByChannel, roiByChannel, underwaterCount,
    totalSpend: spendMix.reduce((s, v) => s + v, 0),
    paidCustomersCount: paidCustomers.length,
    campaignCount: campaignsInScope.length,
    customersDated: !!custDateField,
    salesDated: !!salesDateField,
    noDateCount: noDateCampaigns.length,
    noDateSpend: noDateCampaigns.reduce((s, c) => s + c.spend, 0)
  };
}

// ============================================================================
// computeAggregates: toma los 3 datasets ya parseados y produce TODO lo que
// las vistas necesitan. Ninguna cifra de este objeto está escrita a mano.
// ============================================================================
function computeAggregates(customers, campaigns, sales) {
  const validCampaigns = campaigns.filter(c => typeof c.spend === 'number' && !isNaN(c.spend));

  // ---------- KPIs blended (customers.csv x sales.csv) ----------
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
  const convRate = (totalConvAll / totalClicksAll) * 100;

  // ---------- Trend (mensual) ----------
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
  const ctrM = months.map(m => monthMap[m].impressions > 0 ? (monthMap[m].clicks / monthMap[m].impressions) * 100 : null);
  const convRateM = months.map(m => monthMap[m].clicks > 0 ? (monthMap[m].conv / monthMap[m].clicks) * 100 : null);

  // ---------- Canales (blended CAC/LTV/ROI, cruzando customers + sales) ----------
  const spendByBucket = {};
  validCampaigns.forEach(c => {
    const b = bucketChannel(c.channel || 'Not specified');
    spendByBucket[b] = (spendByBucket[b] || 0) + c.spend;
  });
  const custCountByChannel = {};
  paidCustomers.forEach(c => {
    custCountByChannel[c.acquisition_channel] = (custCountByChannel[c.acquisition_channel] || 0) + 1;
  });
  // Solo canales presentes en ambos datasets (con spend y con clientes)
  const channels = Object.keys(custCountByChannel).filter(ch => spendByBucket[ch] != null).sort();

  const spendMix = channels.map(ch => spendByBucket[ch]);
  const custByChannelVals = channels.map(ch => custCountByChannel[ch]);
  const cacByChannel = channels.map((ch, i) => spendMix[i] / custByChannelVals[i]);
  const ltvByChannel = channels.map(ch => {
    const inCh = paidCustomers.filter(c => c.acquisition_channel === ch);
    return inCh.reduce((s, c) => s + (revByCustomer[c.customer_id] || 0), 0) / inCh.length;
  });
  const roiByChannel = channels.map((ch, i) => ((ltvByChannel[i] - cacByChannel[i]) / cacByChannel[i]) * 100);

  // ---------- Funnel ----------
  const funnel = {
    impressions: totalImpressionsAll,
    clicks: totalClicksAll,
    leads: totalLeadsAll,
    conversions: totalConvAll,
    endToEndPct: convRate // conversions / clicks, igual que el KPI general
  };

  // ---------- Día de la semana ----------
  const wd = computeWeekdayAgg(validCampaigns);
  const weekdayConv = wd.conv;
  const weekdaySpend = wd.spend;
  const weekdayCost = wd.cost;

  // ---------- Top campañas por conversiones ----------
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

  // ---------- Insights dinámicos ----------
  const freePct = (customers.filter(c => FREE_CHANNELS.has(c.acquisition_channel)).length / customers.length) * 100;

  const channelStats = channels.map((ch, i) => ({
    channel: ch, cac: cacByChannel[i], ltv: ltvByChannel[i], roi: roiByChannel[i],
    n: custByChannelVals[i], ratio: ltvByChannel[i] / cacByChannel[i]
  }));
  const byRoiDesc = [...channelStats].sort((a, b) => b.roi - a.roi);
  const best = byRoiDesc[0];
  const worst = byRoiDesc[byRoiDesc.length - 1];
  const secondBest = byRoiDesc[1];
  const smallestSample = [...channelStats].sort((a, b) => a.n - b.n)[0];

  const sortedBySpend = [...withCpl].sort((a, b) => a.spend - b.spend);
  const cheapest8 = sortedBySpend.slice(0, 8).filter(c => c.cpl != null);
  const priciest8 = sortedBySpend.slice(-8).filter(c => c.cpl != null);
  const avgCplCheap = cheapest8.reduce((s, c) => s + c.cpl, 0) / cheapest8.length;
  const avgCplPricey = priciest8.reduce((s, c) => s + c.cpl, 0) / priciest8.length;
  const minSpend = sortedBySpend[0].spend;
  const maxSpend = sortedBySpend[sortedBySpend.length - 1].spend;
  const cplTrendPhrase = avgCplPricey < avgCplCheap
    ? `tend to have a lower cost per lead ($${avgCplPricey.toFixed(2)} vs $${avgCplCheap.toFixed(2)} for the cheapest ones)`
    : `don't achieve a better cost per lead ($${avgCplPricey.toFixed(2)} vs $${avgCplCheap.toFixed(2)} for the cheapest ones)`;

  const underwaterCount = channelStats.filter(c => c.roi < 0).length;
  const weekdayRate = wd.rate;
  const bestWeekdayIdx = weekdayRate.reduce((best, v, i, arr) => v > arr[best] ? i : best, 0);

  const insights = [
    `The blended revenue-per-customer to CAC ratio is ${ratio.toFixed(2)}x — acquisition currently ${ratio >= 1 ? 'brings in more revenue than it costs (before margin)' : 'costs more than the revenue it brings'}.`,
    best.channel === 'Not specified' && secondBest
      ? `"Not specified" technically ranks highest by ROI (${best.ratio.toFixed(2)}x), but that just reflects missing channel data — among labeled channels, ${secondBest.channel} performs best (${secondBest.ratio.toFixed(2)}x ratio, CAC $${Math.round(secondBest.cac).toLocaleString('en-US')}); ${worst.channel} is the weakest (${worst.ratio.toFixed(2)}x, CAC $${Math.round(worst.cac).toLocaleString('en-US')}).`
      : `${best.channel} is the strongest paid channel (${best.ratio.toFixed(2)}x ratio, CAC $${Math.round(best.cac).toLocaleString('en-US')}); ${worst.channel} is the weakest (${worst.ratio.toFixed(2)}x, CAC $${Math.round(worst.cac).toLocaleString('en-US')}).`,
    `Organic + Referral bring in ${freePct.toFixed(0)}% of new customers at $0 acquisition cost — prioritize referrals and SEO before scaling paid channels.`,
    `"${smallestSample.channel}" has the ${smallestSample.ratio >= byRoiDesc[Math.floor(byRoiDesc.length/2)].ratio ? 'highest' : 'lowest'} ratio (${smallestSample.ratio.toFixed(2)}x) but only ${smallestSample.n} customers — small sample, treat with caution.`,
    `Campaign spend ranges from $${Math.round(minSpend).toLocaleString('en-US')} to $${Math.round(maxSpend).toLocaleString('en-US')} — the priciest campaigns ${cplTrendPhrase}.`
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

// Recalcula la serie mensual (spend/conversiones/CAC) de la pestaña "Trend"
// acotada a un canal concreto, o sin acotar si channel === 'all'. Misma
// lógica que el bloque "Trend" de computeAggregates, pero filtrando primero
// por canal (canal crudo de marketing_campaigns.csv, igual que el filtro de
// la pestaña Cost).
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
    if (!campaignHasDate(c)) return; // no se puede ubicar en el eje temporal (p.ej. scope "No date")
    const ym = c.date.slice(0, 7);
    if (!monthMap[ym]) monthMap[ym] = { spend: 0, conv: 0 };
    monthMap[ym].spend += c.spend;
    if (typeof c.conversions === 'number') monthMap[ym].conv += c.conversions;
  });
  const months = Object.keys(monthMap).sort();

  return {
    months,
    spendM: months.map(m => monthMap[m].spend),
    convM: months.map(m => monthMap[m].conv),
    cacM: months.map(m => monthMap[m].conv > 0 ? monthMap[m].spend / monthMap[m].conv : null),
    totalSpend: scoped.reduce((s, c) => s + c.spend, 0),
    campaignCount: scoped.length
  };
}

// Igual que computeTrendStats, pero desglosada por DÍA en vez de por mes.
// Se usa en Trend cuando hay un mes concreto seleccionado (no 'all' ni
// 'no_date'), donde un único punto por mes ya no aporta nada.
function computeTrendDailyStats(campaigns, channel, month) {
  const validCampaigns = (campaigns || []).filter(c => typeof c.spend === 'number' && !isNaN(c.spend));
  let scoped = channel === 'all' ? validCampaigns : validCampaigns.filter(c => (c.channel || 'Not specified') === channel);
  scoped = scoped.filter(c => campaignHasDate(c) && inMonth(c.date, month));

  const dayMap = {};
  scoped.forEach(c => {
    const day = c.date.slice(0, 10);
    if (!dayMap[day]) dayMap[day] = { spend: 0, conv: 0 };
    dayMap[day].spend += c.spend;
    if (typeof c.conversions === 'number') dayMap[day].conv += c.conversions;
  });
  const days = Object.keys(dayMap).sort();

  return {
    days,
    spendD: days.map(d => dayMap[d].spend),
    convD: days.map(d => dayMap[d].conv),
    cacD: days.map(d => dayMap[d].conv > 0 ? dayMap[d].spend / dayMap[d].conv : null),
    totalSpend: scoped.reduce((s, c) => s + c.spend, 0),
    campaignCount: scoped.length
  };
}

// ---------- Construye el dataset por-campaña para la pestaña "Cost" ----------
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

// Permite testear este archivo con Node (fuera del navegador) sin afectar
// el comportamiento en el navegador, donde `module` no existe.
if (typeof module !== 'undefined') {
  module.exports = { computeAggregates, buildCostCampaigns, computeWeekdayAgg, bucketChannel, isoWeekday, monthLabel, fmtMoneyAbbrev, fmtMoneyInt, fmtInt, fmtPct, computeChannelStats, detectDateField, inMonth, computeTrendStats, computeTrendDailyStats };
}
// ============================================================================
// charts.js — Renderizado de gráficos. Todo lee de `AGG` (calculado en
// data.js a partir de los CSV) y de `allCampaigns` (dataset por-campaña para
// la pestaña Cost). No hay cifras de negocio escritas a mano en este archivo,
// solo estilos (colores, tamaños de fuente).
// ============================================================================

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
        // "2024-01" -> "Jan '24"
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

// Plugin genérico: dibuja un total (y una etiqueta opcional) en el centro
// de cualquier doughnut. Se activa poniendo options.plugins.centerText.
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

// Plugin genérico: resalta el pico (valor máximo) de cada dataset de una
// línea con un punto y una etiqueta encima mostrando el valor formateado.
// Se activa poniendo options.plugins.peakLabels = { format(value, datasetIndex, dataset) }.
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
      // Etiqueta con fondo blanco (para que se lea sobre el área rellena)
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
        // En vista diaria el tick del eje solo trae el número de día; el
        // tooltip completa con el mes ("Mar 5") para no perder el contexto.
        tooltip: { callbacks: { title: items => byDay ? dayLabel(stats.days[items[0].dataIndex]) : monthLabel(stats.months[items[0].dataIndex]) } },
        // Marca el pico de cada línea (mayor gasto, mayor nº de conversiones)
        // con un punto y su valor exacto encima, para verlo sin pasar el ratón.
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
  // El donut de mix ahora sí respeta el filtro de mes de Trend (reutiliza
  // computeChannelStats, la misma función que usa la pestaña Channel) para
  // mostrar la mezcla real de ese mes. El filtro de canal lo deja intacto:
  // filtrar la mezcla por un único canal no aportaría nada (sería un solo
  // trozo del 100%).
  const mixStats = computeChannelStats(rawCustomers, rawCampaigns, rawSales, month);
  document.getElementById('sub2Title').textContent = month === 'all' ? 'Spend Mix by Channel' : `Spend Mix by Channel — ${scopeLabel(month)}`;
  sub2Chart = killChart(sub2Chart);
  sub2Chart = new Chart(document.getElementById('sub2'), { type: 'doughnut', data: { labels: mixStats.channels, datasets: [{ data: mixStats.spendMix, backgroundColor: channelColors(mixStats.channels), borderWidth: 0 }] }, options: { ...baseOpts, radius: '70%', plugins: { legend: { position: 'right', align: 'center', labels: { boxWidth: 16, font: { size: 13 }, padding: 12 } }, centerText: { text: fmtMoneyAbbrev(mixStats.totalSpend), subtext: 'Total Spend' } }, cutout: '62%' } });
}

function renderChannel() {
  const month = document.getElementById('filterMonth').value;
  const stats = computeChannelStats(rawCustomers, rawCampaigns, rawSales, month);
  const scopeSuffix = month === 'all' ? '' : ` · ${scopeLabel(month)}`;

  document.getElementById('stageTitle').textContent = 'CAC vs Revenue per Customer by Channel';
  document.getElementById('stageSub').textContent = month === 'all'
    ? 'Blended, aligned to real customers.csv cohorts'
    : month === 'no_date'
      ? 'Blended for campaigns with no date — spend not attributable to any calendar month'
      : `Blended for ${scopeLabel(month)}${(!stats.customersDated || !stats.salesDated) ? ' — spend filtered by month; customers.csv/sales.csv have no date field, so revenue and CAC still reflects all-time cohorts' : ''}`;
  document.getElementById('stageBadge').textContent = stats.channels.length
    ? `${stats.underwaterCount} of ${stats.channels.length} channels with revenue below CAC${scopeSuffix}`
    : `No campaigns${scopeSuffix}`;
  document.getElementById('stageBadge').className = 'text-[10px] font-semibold px-2 py-1 rounded-full border border-rose-200 bg-rose-50 text-rose-600';

  const note = document.getElementById('channelFilterNote');
  if (month === 'no_date') {
    // Ya estás viendo exactamente las campañas sin fecha — no repetir el aviso.
    note.textContent = `${fmtInt(stats.campaignCount)} campaigns, $${fmtInt(stats.totalSpend)} spend — select each month + "No date" and they sum to "All months"`;
  } else {
    const noDateNote = stats.noDateCount
      ? `${fmtInt(stats.noDateCount)} campaign${stats.noDateCount === 1 ? '' : 's'} without a date ($${fmtInt(stats.noDateSpend)} spend — see "No date" in this filter)`
      : '';
    const scopeNote = month === 'all' ? '' : `${stats.channels.length} channels, ${fmtInt(stats.campaignCount)} campaigns in ${scopeLabel(month)}`;
    note.textContent = [scopeNote, noDateNote].filter(Boolean).join(' · ');
  }

  mainChart = killChart(mainChart);
  mainChart = new Chart(document.getElementById('mainChart'), {
    type: 'bar',
    data: { labels: stats.channels, datasets: [{ label: 'CAC', data: stats.cacByChannel, backgroundColor: red, borderRadius: 6 }, { label: 'Revenue / customer', data: stats.ltvByChannel, backgroundColor: green, borderRadius: 6 }] },
    options: { ...baseOpts, plugins: { legend: { position: 'top', align: 'end', labels: { boxWidth: 8, font: { size: 10 } } } }, scales: { y: { grid: { color: '#F1F5F9' }, ticks: { font: { size: 9 } } }, x: { grid: { display: false }, ticks: { font: { size: 9 } } } } }
  });
  document.getElementById('sub1Title').textContent = 'Revenue Return on CAC (before margin)';
  sub1Chart = killChart(sub1Chart);
  sub1Chart = new Chart(document.getElementById('sub1'), { type: 'bar', data: { labels: stats.channels.map(c => c.split(' ')[0]), datasets: [{ data: stats.roiByChannel, backgroundColor: stats.roiByChannel.map(v => v >= 0 ? green : red), borderRadius: 4 }] }, options: { ...baseOpts, indexAxis: 'y', plugins: { legend: { display: false } }, scales: { x: { grid: { color: '#F1F5F9' }, ticks: { font: { size: 8 } } }, y: { grid: { display: false }, ticks: { font: { size: 8 } } } } } });
  document.getElementById('sub2Title').textContent = 'Customers Acquired by Channel';
  sub2Chart = killChart(sub2Chart);
  sub2Chart = new Chart(document.getElementById('sub2'), { type: 'doughnut', data: { labels: stats.channels, datasets: [{ data: stats.custByChannelVals, backgroundColor: channelColors(stats.channels), borderWidth: 0 }] }, options: { ...baseOpts, radius: '70%', plugins: { legend: { position: 'right', align: 'center', labels: { boxWidth: 16, font: { size: 13 }, padding: 12 } }, centerText: { text: fmtInt(stats.paidCustomersCount), subtext: 'Customers', font: '700 12px Inter, system-ui, sans-serif', subFont: '600 7px Inter, system-ui, sans-serif' } }, cutout: '62%' } });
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

  // Predeterminado: Top 15 mejores campañas. En cuanto se aplica un filtro
  // (canal, fecha, spend, conversiones) se muestran TODAS las que hagan match
  // — y ahora también afecta a los dos gráficos de la derecha.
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

  // El doughnut NO se ve afectado por los filtros — siempre todas las campañas.
  document.getElementById('sub1Title').textContent = 'Conversions by Channel (All Campaigns)';
  const allTop = allCampaigns.filter(c => c.conversions > 0);
  const chCounts = {}; allTop.forEach(c => { chCounts[c.channel] = (chCounts[c.channel] || 0) + c.conversions; });
  const totalConvAllTop = Object.values(chCounts).reduce((a, b) => a + b, 0);
  sub1Chart = killChart(sub1Chart);
  sub1Chart = new Chart(document.getElementById('sub1'), { type: 'doughnut', data: { labels: Object.keys(chCounts), datasets: [{ data: Object.values(chCounts), backgroundColor: channelColors(Object.keys(chCounts)), borderWidth: 0 }] }, options: { ...baseOpts, radius: '70%', plugins: { legend: { position: 'right', align: 'center', labels: { boxWidth: 11, font: { size: 11 }, padding: 10 } }, centerText: { text: fmtInt(totalConvAllTop), subtext: 'Conversions', font: '700 12px Inter, system-ui, sans-serif', subFont: '600 7px Inter, system-ui, sans-serif' } }, cutout: '62%' } });

  // ---- Cost per Lead por canal — respeta los filtros. Más accionable que
  // tramos artificiales: muestra directamente qué canal sale caro/barato.
  // Campañas sin datos de "leads" no tienen CPL calculable y se excluyen — lo
  // dejamos explícito en el título para que el total no confunda. ----
  const cplItems = filtered.filter(c => c.cpl != null);
  const excludedNoLeads = filtered.length - cplItems.length;
  const cplByChannel = {};
  cplItems.forEach(c => { (cplByChannel[c.channel] = cplByChannel[c.channel] || []).push(c.cpl); });
  const cplChannels = Object.keys(cplByChannel).sort((a, b) => {
    const avg = arr => arr.reduce((s, v) => s + v, 0) / arr.length;
    return avg(cplByChannel[a]) - avg(cplByChannel[b]);
  });
  const cplAvgByChannel = cplChannels.map(ch => cplByChannel[ch].reduce((s, v) => s + v, 0) / cplByChannel[ch].length);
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
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => `$${ctx.parsed.x.toFixed(2)} avg · ${cplCountByChannel[ctx.dataIndex]} campaigns` } } },
      scales: { x: { grid: { color: '#F1F5F9' }, ticks: { font: { size: 8 } } }, y: { grid: { display: false }, ticks: { font: { size: 8 } } } }
    }
  });
}

function renderCost() {
  document.getElementById('stageTitle').textContent = 'Cheapest vs. Most Expensive Campaigns';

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
      const tag = cheapIds.has(c.id) ? 'CHEAPEST' : priceyIds.has(c.id) ? 'PRICIEST' : '';
      const tagClass = tag === 'CHEAPEST' ? 'bg-emerald-50 text-emerald-600' : tag === 'PRICIEST' ? 'bg-rose-50 text-rose-600' : '';
      return rowHtml(c, tag, tagClass);
    }).join('');
  } else {
    tbody.innerHTML = cheapest.map(c => rowHtml(c, 'CHEAPEST', 'bg-emerald-50 text-emerald-600')).join('') + priciest.map(c => rowHtml(c, 'PRICIEST', 'bg-rose-50 text-rose-600')).join('');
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

  // El doughnut NO se ve afectado por los filtros — siempre todas las campañas.
  document.getElementById('sub2Title').textContent = 'Channel Mix — All Campaigns';
  const chCounts = {}; allCampaigns.forEach(c => { chCounts[c.channel] = (chCounts[c.channel] || 0) + 1; });
  sub2Chart = killChart(sub2Chart);
  sub2Chart = new Chart(document.getElementById('sub2'), { type: 'doughnut', data: { labels: Object.keys(chCounts), datasets: [{ data: Object.values(chCounts), backgroundColor: channelColors(Object.keys(chCounts)), borderWidth: 0 }] }, options: { ...baseOpts, radius: '70%', plugins: { legend: { position: 'right', align: 'center', labels: { boxWidth: 12, font: { size: 11 }, padding: 10 } }, centerText: { text: fmtInt(allCampaigns.length), subtext: 'Campaigns' } }, cutout: '62%' } });
}

const renderers = { trend: renderTrend, channel: renderChannel, funnel: renderFunnel, weekday: renderWeekday, top: renderTop, cost: renderCost };
// ============================================================================
// main.js — Orquesta la carga de datos y la interacción. No contiene datos
// de negocio: solo llama a data.js (cálculo) y charts.js (dibujo).
// ============================================================================

let AGG = null;            // resultado de computeAggregates() — todo el análisis
let allCampaigns = null;   // dataset por-campaña para la pestaña Cost
let rawCustomers = null, rawCampaigns = null, rawSales = null; // datasets crudos, para recalcular el panel Channel por mes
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
  document.getElementById('channelFilters').classList.toggle('hidden', tab !== 'channel');
  document.getElementById('trendFilters').classList.toggle('hidden', tab !== 'trend');
  if (AGG) renderers[tab]();
}

document.querySelectorAll('.tabbtn').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));

// Filtros de la pestaña Cost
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

document.getElementById('filterMonth').addEventListener('change', () => { if (currentTab === 'channel') renderers.channel(); });
document.getElementById('filterTrendChannel').addEventListener('change', () => { if (currentTab === 'trend') renderers.trend(); });
document.getElementById('filterTrendMonth').addEventListener('change', () => { if (currentTab === 'trend') renderers.trend(); });

// Rellena un <select> de mes con todos los meses reales de AGG + el
// pseudo-mes "No date" cuando aplica. Se usa tanto para el filtro de la
// pestaña Channel como para el nuevo filtro de mes de la pestaña Trend.
function populateMonthFilter(selectId) {
  const sel = document.getElementById(selectId);
  AGG.months.forEach(m => {
    const opt = document.createElement('option');
    opt.value = m; opt.textContent = monthLabel(m);
    sel.appendChild(opt);
  });
  // "No date" agrupa las campañas con spend válido pero sin fecha — el
  // pseudo-mes que falta para que la suma de todos los meses + este
  // reconstruya exactamente "All months".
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

// Describe qué filtros están activos en texto legible, p.ej. para mostrar
// "Filtered by Channel: Meta Ads, Conversions ≥ 10" junto a la tabla.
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

// Barra de insights: rota entre las 5 frases generadas dinámicamente en data.js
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

// ---------- Arranque: carga los 3 CSV, calcula todo, y pinta la primera vista ----------
async function init() {
  try {
    const { customers, campaigns, sales } = await loadAllData();
    AGG = computeAggregates(customers, campaigns, sales);
    allCampaigns = buildCostCampaigns(campaigns);
    rawCustomers = customers; rawCampaigns = campaigns; rawSales = sales;

    renderKPIs(AGG);
    populateChannelFilter();
    populateTrendChannelFilter();
    populateMonthFilter('filterMonth');
    populateMonthFilter('filterTrendMonth');
    setFilterBounds();
    setupInsights(AGG.insights);
    switchTab('trend');
  } catch (err) {
    showLoadError(err);
  }
}

init();