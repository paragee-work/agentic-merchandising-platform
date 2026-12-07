# Agentic Merchandising Platform

An AI-powered retail analytics platform for sales performance, product trends, vendor insights, promotional planning, and natural-language business intelligence.

## Overview

The platform analyzes retail data across:

```text
Division
  └── Department
        └── Category
              └── Class
                    └── Product / UPC
                          ├── Store
                          ├── Vendor
                          └── Promotion / NCRC
```

## Key Features

- Revenue, units, margin, market share, cost, allowances, markdown, and AIV analysis.
- Division, department, category, class, and product drill-downs.
- YTD, L52W, L26W, and L12W reporting periods.
- KPI cards, heatmaps, tables, charts, and CSV export.
- Weekly sales and product trends.
- Store-level performance analysis.
- Vendor diagnostics and financial metrics.
- NCRC performance analysis.
- Promotional planning recommendations.
- AI-powered natural-language questions.
- Excel, CSV, PDF, and PowerPoint analysis.

## Architecture

```text
Browser UI
    |
    v
Flask Application
    |
    +── Page Routes ──> Jinja2 Templates
    |
    +── API Routes ───> Data Service
    |                       |
    |                       +── In-memory Cache
    |                       |
    |                       +── Databricks Unity Catalog
    |
    +── Agent API ────> Agent Service
                            |
                            +── Azure OpenAI
                            +── Databricks Genie
                            +── SQLite Conversation Store
```

## Agentic Workflow

```text
User Question
     |
     v
Add Page Context and Active Filters
     |
     v
Load Conversation History and Drill State
     |
     v
Azure OpenAI Agent
     |
     +── Simple question ──> Direct Answer
     |
     +── Data question ────> query_genie Tool
                                  |
                                  v
                         Databricks Genie
                                  |
                                  v
                         Analytical SQL
                                  |
                                  v
                         Databricks Data
                                  |
                                  v
                         Grounded Business Answer
                                  |
                                  v
                         Save Conversation State
```

The agent:

1. Receives the user question and dashboard context.
2. Loads previous conversation state.
3. Determines whether retail data is required.
4. Uses Databricks Genie for data questions.
5. Applies table-routing and data-quality rules.
6. Executes analytical queries.
7. Produces a grounded business answer.
8. Saves conversation and drill-down state.

## Codebase

```text
src/
├── backend/
│   ├── app.py
│   ├── routes/
│   │   ├── views.py
│   │   ├── api_data.py
│   │   ├── api_vendor.py
│   │   ├── api_ai.py
│   │   ├── api_admin.py
│   │   ├── api_upload.py
│   │   └── auth.py
│   ├── services/
│   │   ├── data_service.py
│   │   ├── databricks_client.py
│   │   ├── filter_api.py
│   │   ├── agent_service.py
│   │   ├── genie_service.py
│   │   └── conversation_store.py
│   └── utils/
│
├── frontend/
│   ├── templates/
│   │   ├── layout/
│   │   ├── components/
│   │   └── pages/
│   └── static/
│       ├── css/
│       └── js/
│
└── scripts/
```

## Main Pages

| Route | Purpose |
|---|---|
| `/division` | Division and department performance |
| `/department?id=<id>` | Department and category performance |
| `/category-overview` | Category and class overview |
| `/category` | Category-level class analysis |
| `/product-trends` | UPC and product performance |
| `/vendor` | Vendor insights and diagnostics |

## Data Sources

The platform reads live data from Databricks Unity Catalog tables for:

- Division and department performance
- Category and class performance
- Product and UPC trends
- Store sales
- Vendor metrics
- Vendor diagnostics
- NCRC performance
- Promotion planning
- Weekly trends

## Technology Stack

- Python
- Flask
- Jinja2
- Vanilla JavaScript
- CSS
- Databricks SQL Warehouse
- Unity Catalog
- Azure OpenAI
- Databricks Genie
- SQLite

## Performance

- Four-hour in-memory cache.
- Cache prewarming at startup.
- Per-key query locks.
- Databricks connection retries.
- Databricks keepalive queries.
- Query timing logs.
- On-demand loading for detailed views.
- Duplicate navigation protection.
- Redundant initial queries removed.

## Setup

```powershell
cd C:\analytics_dashboard\src

py -m venv .venv
.\.venv\Scripts\Activate.ps1

py -m pip install -r requirements.txt
```

Create:

```text
C:\analytics_dashboard\src\.env
```

Configure Databricks, Azure OpenAI, authentication, and Flask settings.

Run:

```powershell
cd C:\analytics_dashboard\src\backend
py app.py
```

Open:

```text
http://127.0.0.1:5000
```

## Diagnostics

```text
/api/connection-test
/api/sanity-check?period=year_to_date
/api/upc-count
/api/docs
```

Run validation:

```powershell
cd C:\analytics_dashboard\src
.\.venv\Scripts\python.exe scripts/test_upc3_compare_static.py
```

Expected result:

```text
6 static UPC3 comparison checks passed
```

## Security

Do not commit:

```text
.env
.venv/
chat_history.db*
backend/certs/
*.pem
*.pfx
*.key
```

The application includes authentication, session protection, security headers, upload validation, failed-login throttling, and protected diagnostic routes.

## Limitations

- Inventory and stock-level data are not currently connected.
- Promotion recommendations depend on available look-forward data.
- Cache is process-local.
- Databricks cold starts can slow the first request.
- Product and vendor detail queries may take longer on first load.
- Monetary values are displayed in USD.
