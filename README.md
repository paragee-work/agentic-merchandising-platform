
```markdown
# Agentic Merchandising Platform

An AI-powered retail analytics platform for sales performance, product trends, vendor insights, promotional planning, and natural-language business intelligence.

## Overview

The platform helps merchandising teams analyze retail performance across:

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

- Revenue, units, AGP/margin, market share, cost, allowances, markdown, and AIV analysis.
- Division, department, category, class, and product drill-downs.
- Current versus prior-period comparisons.
- YTD, L52W, L26W, and L12W reporting periods.
- Heatmaps, KPI cards, tables, charts, and CSV exports.
- Weekly sales and product trends.
- Store-level performance.
- Vendor diagnostics and financial metrics.
- NCRC-level performance analysis.
- Promotional planning recommendations.
- AI-powered natural-language questions.
- Excel, CSV, PDF, and PowerPoint document analysis.

## Architecture

```mermaid
flowchart TD
    USER[User] --> UI[Browser UI]
    UI --> FLASK[Flask Application]
    FLASK --> DATA[Data Service]
    DATA --> CACHE[In-memory Cache]
    DATA --> DB[Databricks Unity Catalog]

    UI --> AGENT[AI Agent API]
    AGENT --> OPENAI[Azure OpenAI]
    AGENT --> GENIE[Databricks Genie]
    GENIE --> DB
    AGENT --> SQLITE[SQLite Conversation Store]
```

## Agentic Workflow

```mermaid
flowchart TD
    Q[User Question] --> C[Add Page Context]
    C --> H[Load Conversation History]
    H --> GPT[Azure OpenAI Agent]
    GPT --> D{Requires Data?}
    D -->|No| A[Direct Answer]
    D -->|Yes| T[Call query_genie Tool]
    T --> G[Databricks Genie]
    G --> SQL[Generate SQL]
    SQL --> DB[Query Unity Catalog]
    DB --> R[Return Results]
    R --> GPT
    GPT --> FINAL[Grounded Business Answer]
    A --> SAVE[Save Conversation]
    FINAL --> SAVE
```

The agent:

1. Receives the user question and dashboard context.
2. Loads conversation history and drill-down state.
3. Determines whether retail data is required.
4. Calls Databricks Genie when necessary.
5. Executes analytical queries against Unity Catalog.
6. Interprets the results using Azure OpenAI.
7. Saves the answer and context for follow-up questions.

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
│       ├── display_data.py
│       └── helpers.py
├── frontend/
│   ├── templates/
│   │   ├── pages/
│   │   ├── components/
│   │   └── layout/
│   └── static/
│       ├── css/
│       └── js/
└── scripts/
```

## Main Pages

| Route | Purpose |
|---|---|
| `/division` | Division and department performance |
| `/department?id=<id>` | Department and category performance |
| `/category-overview` | Category and class overview |
| `/category` | Category-level class analysis |
| `/product-trends` | UPC/product performance |
| `/vendor` | Vendor insights and diagnostics |

## Main Data Sources

The application reads live data from Databricks Unity Catalog tables for:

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
- OpenPyXL
- PDFPlumber
- Python-PPTX

## Performance

- Four-hour in-memory cache.
- Cache prewarming on startup.
- Per-query cache locks.
- Databricks connection retries.
- Databricks keepalive queries.
- Query timing logs.
- On-demand loading for detailed store and product data.
- Duplicate navigation protection.

## Setup

```powershell
cd C:\analytics_dashboard\src

py -m venv .venv
.\.venv\Scripts\Activate.ps1

py -m pip install -r requirements.txt
```

Create `src/.env` with Databricks, Azure OpenAI, authentication, and Flask configuration.

Run the application:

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

The application includes login protection, session authentication, security headers, upload validation, failed-login throttling, and protected diagnostic routes.

## Limitations

- No inventory or stock-level data is currently connected.
- Promotion recommendations depend on the available look-forward data.
- Cache is process-local.
- Databricks cold starts can slow initial requests.
- Product and vendor detail queries may take longer on first load.
```
