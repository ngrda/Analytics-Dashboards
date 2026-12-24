# Novastyle Dashboards

Business dashboards for Novastyle, built with HTML, JavaScript and Chart.js from CSV data. Metrics are calculated in the browser, with no database and no build step.

The project is planned around four dashboards. Two are available.

| Dashboard | Focus | Status |
|---|---|---|
| [Marketing & Acquisition](marketing_dashboard/README.md) | Spend, acquisition cost, channels and campaigns | Available |
| [CEO Overview](ceo/README.md) | Revenue, costs, customers, sales mix and red flags | Available |
| CFO | | Coming soon |
| COO | | Coming soon |

## Run

You need Python 3 and an internet connection (libraries load from CDN). From the folder that contains `app.py`:

```bash
python app.py
```

The Marketing dashboard opens at http://localhost:8000/marketing_dashboard/index.html. The CEO dashboard is at http://localhost:8000/ceo/index.html, also linked from the top navigation.

## Data

The CSV files live in `data/clean/`.

| File | Used by |
|---|---|
| `customers.csv` | Marketing, CEO |
| `sales.csv` | Marketing, CEO |
| `marketing_campaigns.csv` | Marketing |
| `costs.csv` | CEO |
| `operations.csv` | CEO |

See each dashboard's README for the required columns, metric definitions and limitations.

## Structure

```
novastyle/
├── app.py                  # local server
├── README.md
├── cleaning jupyter/       # data cleaning notebooks
├── data/
│   └── clean/              # CSV files
├── marketing_dashboard/
└── ceo/
```
