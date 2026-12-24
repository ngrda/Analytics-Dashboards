# Novastyle · CEO Overview Dashboard

A local executive dashboard for Novastyle. It reads four CSV files and turns them into an interactive report: revenue, net revenue, cost ratio, active customers, order value, returns and a health scorecard. No database and no build step.

It is a static HTML + JavaScript page using Tailwind, Chart.js and PapaParse (all from CDN, so you need an internet connection). Business figures are calculated in the browser from the CSVs every time the page loads.

## Run

You only need Python 3. There is nothing to install.

```bash
python app.py
```

Run it from the repository root, where `app.py` lives. Then open http://localhost:8000/ceo/index.html, or use the **CEO** link in the Marketing dashboard. Don't open `index.html` directly from disk, because the browser will block the CSV loading.

## Views

- **Growth:** revenue against the previous period, revenue by sales channel and average order value.
- **Costs:** gross revenue, net revenue and total costs, cost by area and cost / revenue.
- **Customers:** active customers, their current segment and revenue per active customer.
- **Mix:** revenue by category and city, and revenue vs. growth by category.
- **Red flags:** health scorecard, cost as % of revenue by area, and returned/cancelled and delayed orders.

Compare the last 12, 6 or 3 months with the same number of months before, ending in any month with enough history. You can also pick a single month to compare it with the previous one.

## Add your data

Place the four files in `data/clean/` at the repository root. To update the dashboard, replace them and reload the page.

| File | Columns used |
|---|---|
| `sales.csv` | `order_id`, `date`, `customer_id`, `category`, `channel`, `sale_city`, `total` |
| `customers.csv` | `customer_id`, `segment` |
| `costs.csv` | `date`, `area`, `cost_type`, `amount` |
| `operations.csv` | `order_id`, `shipping_status`, `returned` |

### CSV details that matter

- The first row must be the header, with these exact column names. Use a dot for decimals and no currency symbols.
- Dates use the `YYYY-MM-DD` format.
- Sales without a date or a numeric total are skipped, as are costs without a date or a numeric amount.
- At least 6 months of sales are needed.

## How the metrics work

- **Gross revenue:** sum of sales totals.
- **Net revenue (est.):** gross revenue minus cancelled or returned orders found in `operations.csv`.
- **Cost / revenue:** all costs divided by gross revenue.
- **Active customers:** customers with at least one order in the period.
- **Retention:** share of the previous period's customers who bought again. It is not shown for a single month.
- **Average order value:** gross revenue divided by orders.
- **Returned / cancelled and delayed:** shares of the orders that have operations data.
- **Unlabeled costs:** assigned to the only area of the same cost type missing that month; otherwise shown as `Unallocated`.

## Red flag rules

| Metric | Red flag |
|---|---|
| Revenue and net revenue | Below 0% growth |
| Total cost / revenue | Above 100% |
| Active customers and average order value | Below 0% growth |
| Customer retention | Down 2 points or more vs. the previous window |
| Returned / cancelled orders | 8% or more |
| Delayed orders | 10% or more |
| Costs without an area | 5% or more |

## Limitations

- Operations data does not cover every order, so net revenue is an upper bound.
- There is no cost of goods sold, so no product margin is calculated.
- Total costs exceed revenue, and marketing costs do not reconcile with campaign spend.
- `segment` is a current label, not a history.
- `shipping_status` and `delay_days` do not always agree; delays use `shipping_status`.

## Structure

```
novastyle/
├── app.py                  # local server
├── data/clean/
│   ├── costs.csv
│   ├── customers.csv
│   ├── operations.csv
│   └── sales.csv
└── ceo/
    ├── index.html          # CEO dashboard
    ├── main.js             # data loading, calculations and charts
    ├── style.css
    └── README.md
```
