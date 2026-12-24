# CEO Overview

Company health for executives: is Novastyle growing, what does it cost, and what needs attention?

## KPIs

| KPI | Definition |
|---|---|
| Gross revenue | Sum of `sales.total` |
| Net revenue (est.) | Gross revenue minus cancelled or returned orders found in `operations.csv` |
| Cost / revenue | All costs / gross revenue |
| Active customers | Customers with at least one order in the period |
| Average order value | Gross revenue / orders |
| Returned / cancelled | Share of orders with operations data |

Views: Growth, Costs, Customers, Mix, Red flags. Run `python app.py` from the project root and open `/ceo/index.html`.

## Limitations

- Operations data does not cover every order, so net revenue is an upper bound.
- The data has no cost of goods sold, so no product margin is calculated.
- Costs exceed revenue and do not reconcile with campaign spend.
- `segment` is a current label and `delay_days` does not always match `shipping_status`.
