# Novastyle Dashboards

Business dashboards for Novastyle, built with HTML, JavaScript and Chart.js from CSV data.

The project is planned around four dashboards. **Currently only one is available: Marketing.**

| Dashboard | Status |
|---|---|
| [Marketing & Acquisition](marketing_dashboard/README.md) | Available |
| CEO | Coming soon |
| CFO | Coming soon |
| COO | Coming soon |

## Run

You need Python 3 and an internet connection (libraries load from CDN). From the repository root:

```bash
python app.py
```

The Marketing dashboard opens at http://localhost:8000/marketing_dashboard/index.html.

## Data

Place `customers.csv`, `marketing_campaigns.csv` and `sales.csv` in `data/clean/`. See the [Marketing README](marketing_dashboard/README.md) for the required columns.

## Structure

```
novastyle/
├── app.py                  # local server
├── README.md
├── data/clean/             # CSV files
└── marketing_dashboard/
```
