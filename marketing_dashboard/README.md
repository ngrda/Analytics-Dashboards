# Novastyle · Marketing & Acquisition Dashboard

A local marketing dashboard for Novastyle. It reads three CSV files and turns them into an interactive report: spend, blended CAC, revenue per customer, channel comparison, acquisition funnel, weekday performance and campaign rankings. No database and no build step.

It is a static HTML + JavaScript page using Tailwind, Chart.js and PapaParse (all from CDN, so you need an internet connection). Business figures are calculated in the browser from the CSVs every time the page loads.

## Run

You only need Python 3. There is nothing to install.

```bash
python app.py
```

Run it from the repository root, where `app.py` lives.

The browser opens at http://localhost:8000/marketing_dashboard/index.html. Don't open `index.html` directly from disk, because the browser will block the CSV loading.

## Views

- **Trend:** spend vs. conversions by month (or by day within a month), cost per conversion and spend mix. Filter by month and channel.
- **Channel:** all-time CAC vs. revenue per customer, return on CAC and customers acquired, for labeled channels.
- **Funnel:** impressions, clicks, leads and conversions, plus monthly CTR and conversion rate.
- **Weekday:** conversion rate, cost per conversion and spend by day of the week.
- **Top Camp.:** the 15 campaigns with most conversions, or all matches when filtered.
- **Cost:** cheapest and most expensive campaigns, and spend distribution.

Top Camp. and Cost can be filtered by channel, date range, spend and minimum conversions.

## Add your data

Place the three files in `data/clean/` at the repository root. To update the dashboard, replace them and reload the page.

| File | Columns used |
|---|---|
| `customers.csv` | `customer_id`, `acquisition_channel` |
| `marketing_campaigns.csv` | `campaign_id`, `date`, `channel`, `spend`, `impressions`, `clicks`, `leads`, `conversions` |
| `sales.csv` | `customer_id`, `total` |

### CSV details that matter

- The first row must be the header, with these exact column names. Use a dot for decimals and no currency symbols.
- Dates use the `YYYY-MM-DD` format.
- Campaigns without a numeric `spend` are skipped.
- Campaigns without a date count in totals but not in time-based charts.

## How the metrics work

- **Blended CAC:** total campaign spend divided by paid customers.
- **Revenue per customer:** average sales total of paid customers. It is revenue, not margin, so it is not a true lifetime value.
- **Paid customers:** customers with an acquisition channel other than `Organic` or `Referral`.
- **Channel grouping:** Meta Ads, TikTok Ads and Influencers are grouped as `Social Media` to match customer data.
- **Conversions:** campaign events, not unique customers.
- **Ratios:** conversion rate, CTR and cost per conversion use only campaigns that have both values. Cost per lead by channel is total spend divided by total leads.

## Limitations

- Blended CAC assumes all campaign spend acquired the paid customers in `customers.csv`.
- Channel results are all-time only: many `signup_date` values are later than the customer's first purchase, so they cannot define monthly cohorts.
- Customers with no channel label count in the blended figures but not in the channel comparison.

## Structure

```
novastyle/
├── app.py                  # local server
├── data/clean/
│   ├── customers.csv
│   ├── marketing_campaigns.csv
│   └── sales.csv
└── marketing_dashboard/
    ├── index.html          # marketing dashboard
    ├── main.js             # data loading, calculations and charts
    ├── style.css
    └── README.md
```
