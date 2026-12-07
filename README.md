```markdown
Agentic Merchandising Platform

An AI-powered retail analytics platform for sales performance, product trends, vendor insights, promotional planning, and natural-language business intelligence.

The platform combines Flask, Jinja2, Databricks Unity Catalog, Azure OpenAI, Databricks Genie, SQLite, and a vanilla JavaScript frontend.

> Never commit credentials, tokens, API keys, certificates, local databases, or runtime caches.

---

## Overview

The platform supports retail analysis across the following hierarchy:

```text
Division
  └── Department
        └── Category
              └── Class
                    └── Product / UPC
                          ├── Store detail
                          ├── Vendor detail
                          └── Promotion / NCRC detail
```

Users can analyze revenue, units, margin, market share, cost, allowances, markdowns, and average item value across multiple reporting periods.

---

## Functional Capabilities

### Performance Analytics

- Division-level department performance
- Department-level category performance
- Category-level class performance
- KPI cards and performance heatmaps
- Current versus prior-period comparisons
- Revenue and unit analysis
- AGP/margin analysis
- Market-share analysis
- Cost and allowance analysis
- Markdown analysis
- Top and bottom performer summaries
- Weekly trends
- Sortable and filterable tables
- CSV export
- Drill-down navigation

### Product Analytics

- UPC/item-level performance
- Product, brand, department, category, and class filters
- Top-performing products
- Bottom-performing products
- Product revenue and unit analysis
- Product margin and AIV analysis
- Product cost ladder
- Weekly product trends
- Product detail views

### Vendor Analytics

- Vendor ranking
- Vendor KPI cards
- Vendor financial metrics
- Vendor/category drill-down
- Vendor diagnostic flags
- NCRC performance analysis
- NCRC weekly trends
- AI-generated vendor takeaways

### Promotional Planning

- Look-forward promotion scenarios
- Regular versus recommended price
- Discount depth
- Store tactic
- Recommended units
- Projected unit lift
- Projected revenue and AGP
- Final-plan indicators
- Promotion tactic comparison

### Conversational Intelligence

- Natural-language retail questions
- Page-aware AI context
- Multi-turn conversations
- Structured drill-down state
- Databricks Genie tool calls
- AI-generated tables and charts
- Excel upload analysis
- CSV upload analysis
- PDF upload analysis
- PowerPoint upload analysis

---

## High-Level Architecture

```text
                         +------------------+
                         |   Business User  |
                         +--------+---------+
                                  |
                                  v
                         +------------------+
                         |   Browser UI     |
                         | HTML + JavaScript|
                         +--------+---------+
                                  |
                    +-------------+-------------+
                    |                           |
                    v                           v
           +------------------+        +------------------+
           | Flask Page Routes|        | Flask API Routes|
           +--------+---------+        +--------+---------+
                    |                           |
                    +-------------+-------------+
                                  |
                                  v
                         +------------------+
                         |   Data Service   |
                         +--------+---------+
                                  |
                    +-------------+-------------+
                    |                           |
                    v                           v
           +------------------+        +------------------+
           | In-memory Cache  |        | Databricks SQL  |
           | Four-hour TTL    |        | Unity Catalog   |
           +------------------+        +------------------+


                         AI ARCHITECTURE

+-------------+       +-------------+       +----------------+
| Browser     | ----> | Agent API   | ----> | Agent Service  |
+-------------+       +-------------+       +-------+--------+
                                                    |
                                      +-------------+-------------+
                                      |                           |
                                      v                           v
                              +---------------+           +---------------+
                              | Azure OpenAI |           | Databricks    |
                              | GPT Agent    |           | Genie         |
                              +---------------+           +-------+-------+
                                                                  |
                                                                  v
                                                         Databricks SQL
                                                                  |
                                                                  v
                                                        Unity Catalog Data

Agent Service ----> SQLite Conversation Store
```

---

## Codebase Structure

```text
analytics_dashboard/
├── README.md
├── .gitignore
└── src/
    ├── requirements.txt
    ├── startup.txt
    │
    ├── backend/
    │   ├── app.py
    │   ├── agent_instructions.md
    │   ├── genie_instructions.md
    │   │
    │   ├── routes/
    │   │   ├── __init__.py
    │   │   ├── auth.py
    │   │   ├── views.py
    │   │   ├── api_data.py
    │   │   ├── api_vendor.py
    │   │   ├── api_ai.py
    │   │   ├── api_admin.py
    │   │   └── api_upload.py
    │   │
    │   ├── services/
    │   │   ├── data_service.py
    │   │   ├── databricks_client.py
    │   │   ├── filter_api.py
    │   │   ├── agent_service.py
    │   │   ├── genie_service.py
    │   │   ├── ai_service.py
    │   │   ├── conversation_store.py
    │   │   ├── upc3_service.py
    │   │   └── performance_log.py
    │   │
    │   └── utils/
    │       ├── display_data.py
    │       ├── display_overrides.py
    │       └── helpers.py
    │
    ├── frontend/
    │   ├── templates/
    │   │   ├── layout/
    │   │   │   └── base.html
    │   │   ├── components/
    │   │   │   ├── header.html
    │   │   │   └── chatbot.html
    │   │   └── pages/
    │   │       ├── login.html
    │   │       ├── division.html
    │   │       ├── department.html
    │   │       ├── category-overview.html
    │   │       ├── category.html
    │   │       ├── product-trends.html
    │   │       └── vendor.html
    │   │
    │   └── static/
    │       ├── css/
    │       └── js/
    │           ├── dashboard/
    │           ├── components/
    │           └── utils/
    │
    └── scripts/
        ├── SQL hierarchy scripts
        ├── Databricks query utilities
        ├── mapping scripts
        ├── validation scripts
        └── static tests
```

---

## Backend Responsibilities

| Module | Responsibility |
|---|---|
| `app.py` | Creates Flask app, registers routes, security headers, cache prewarming |
| `views.py` | Renders dashboard pages and prepares page data |
| `api_data.py` | KPI, heatmap, trend, store, UPC, and filter APIs |
| `api_vendor.py` | Vendor details, vendor takeaways, and NCRC trends |
| `api_ai.py` | Chat, Genie, agent streaming, and conversation APIs |
| `api_upload.py` | File upload validation and document extraction |
| `api_admin.py` | Connection and data diagnostics |
| `auth.py` | Login, sessions, and failed-login throttling |
| `data_service.py` | Databricks queries, transformations, cache, and normalization |
| `databricks_client.py` | Databricks SQL connection and retry logic |
| `filter_api.py` | Payload-driven filtered data access |
| `agent_service.py` | Agent orchestration and Genie calls |
| `genie_service.py` | Databricks Genie integration |
| `conversation_store.py` | SQLite messages and drill-down state |
| `display_data.py` | Display-data JSON parsing and field normalization |
| `helpers.py` | Periods, comparisons, labels, and hierarchy helpers |

---

## Application Request Flow

```text
1. User opens a dashboard page
              |
              v
2. Browser sends an HTML request to Flask
              |
              v
3. Flask page route requests data from data_service.py
              |
              v
4. Data service checks the in-memory cache
              |
        +-----+-----+
        |           |
     Cache hit   Cache miss
        |           |
        v           v
 Return rows   Execute SQL in Databricks
                    |
                    v
             Flatten Display_data
                    |
                    v
             Normalize field names
                    |
                    v
             Filter and deduplicate
                    |
                    v
             Store result in cache
              |
              v
5. Flask renders the Jinja2 HTML page
              |
              v
6. Browser renders KPIs, heatmaps, tables, and charts
              |
              v
7. Additional store, vendor, product, or trend data
   is requested through APIs when required
```

---

## Agentic Workflow

```text
1. User asks a business question
              |
              v
2. Current page context is added
   - Division
   - Department
   - Category
   - Product
   - Period
   - Active filters
              |
              v
3. Conversation history and drill-down state are loaded
              |
              v
4. Question is sent to the Azure OpenAI agent
              |
              v
5. Agent decides whether retail data is required
              |
        +-----+-----+
        |           |
      No data     Data required
        |           |
        v           v
 Direct answer  Call query_genie tool
                    |
                    v
          Apply table-routing rules
                    |
                    v
          Apply data-quality rules
                    |
                    v
          Send precise question to Genie
                    |
                    v
          Genie generates analytical SQL
                    |
                    v
          SQL executes in Databricks
                    |
                    v
          Rows and query result return
                    |
                    v
          Agent interprets the result
                    |
                    v
          Agent creates grounded answer
                    |
                    v
6. Conversation and drill state are saved
              |
              v
7. Answer, rows, SQL, and follow-ups return to UI
```

### Agent Data Rules

- Historical questions use finalized weekly actuals.
- Promotion questions use the look-forward promotion table.
- NCRC questions are routed to the correct data source.
- Incomplete weeks are excluded by default.
- Known fiscal-week anomalies are corrected in query logic.
- Raw actuals are deduplicated before aggregation.
- Additive metrics are summed.
- AIV and AGP rates are recalculated from totals.
- Answers should only mention metrics present in the result.
- Empty or placeholder model responses can trigger a forced Genie call.

---

## Retail Data Hierarchy

```text
Division Overview
└── Department Overview
    └── Category Overview
        └── Class Performance
            └── Product / UPC Performance
                ├── Brand
                ├── Weekly Metrics
                ├── Store Detail
                └── Vendor / NCRC Detail
```

### Supported Reporting Periods

| Display Label | Internal Value | Default Comparison |
|---|---|---|
| Year to Date | `year_to_date` | `previous_year_to_date` |
| Last 52 Weeks | `last_52_weeks` | `previous_52weeks` |
| Last 26 Weeks | `last_26_weeks` | `previous_26weeks` |
| Last 12 Weeks | `last_12_weeks` | `previous_12weeks` |

---

## Databricks Tables

The current application uses:

```text
Catalog: box_ai_databrick_merch
Schema: default
```

| Table | Purpose |
|---|---|
| `unmasked_division_overview_dummy` | Division and department overview |
| `unmasked_department_overview_dummy` | Department KPI support |
| `unmasked_cat_insight_and_act_overview_dummy` | Category overview |
| `unmasked_class_performance_heatmap_dummy` | Class performance |
| `new_product_trends_weekly_data_dummy_unmasked_flattened` | Weekly UPC actuals |
| `unmasked_product_trends_weekly_data_dummy` | Product weekly data |
| `unmasked_product_trends_upc_performance_data_dummy_new` | Raw UPC/NCRC performance |
| `unmasked_product_trends_upc_performance_data_dummy_new_flattened` | Flattened UPC/NCRC data |
| `unmasked_store_sales_details_dummy` | Store-level performance |
| `unmasked_fiscal_vendor_level_display_dummy` | Vendor performance |
| `unmasked_vendor_insights_v2_dummy` | Vendor diagnostics |
| `unmasked_ncrc_vendor_weekly_trends_dummy` | NCRC/vendor weekly trends |
| `unmasked_look_forward_transformed_data_dummy` | Promotion planning |
| `unmasked_trends_dummy` | Cross-page trends |

---

## Available Metrics

- Revenue/sales
- Units
- AGP/margin percentage
- AGP dollars
- Market share
- Dead-net cost
- Vendor allowances
- Markdown percentage
- Average item value
- Current-period values
- Prior-period values
- Percentage-change values
- Weekly trend metrics
- Store-level metrics
- Vendor-level metrics
- Product-level metrics
- Promotion projections

Common fields include:

```text
SALES_P1
SALES_P2
UNITS_P1
UNITS_P2
AGP_PCT_P1
AGP_PCT_P2
AGP_DOLLAR_P1
AGP_DOLLAR_P2
MARKET_SHARE_FOOD_P1
MARKET_SHARE_FOOD_P2
DEADNET_COST_P1
DEADNET_COST_P2
TOTAL_ALLOWANCES_P1
TOTAL_ALLOWANCES_P2
MARKDOWN_PCT_P1
MARKDOWN_PCT_P2
AIV_P1
AIV_P2
```

---

## Data Normalization

The data service:

- Parses `Display_data` JSON.
- Converts nested display data into flat fields.
- Normalizes hierarchy IDs.
- Normalizes hierarchy names.
- Applies display-name overrides.
- Converts known fractions to percentages.
- Removes placeholder aggregate rows.
- Filters zero-value rows.
- Deduplicates hierarchy records.
- Computes missing cost components.
- Applies period and comparison filters.
- Applies known fiscal-week corrections.

---

## Frontend Components

| Component | Responsibility |
|---|---|
| `dashboard.js` | Dashboard state, heatmaps, tables, sorting, filtering, exports |
| `api-client.js` | Central API wrapper and payload builder |
| `kpi.js` | KPI cards, comparisons, animations, budgets |
| `heatmap.js` | Heatmap rendering |
| `product-table.js` | Product table and filters |
| `store-sales.js` | Store-sales modal |
| `weekly-trends.js` | Weekly trends modal |
| `trend-modal.js` | Multi-period trend detail |
| `chatbot.js` | Chat interface |
| `contextual_agent.js` | Page context and contextual questions |
| `chat-upload.js` | File upload UI |
| `upc3-promo.js` | Promotion and NCRC workflow |
| `insight-summary.js` | Revenue and YoY performance highlights |
| `ufilter.js` | Shared filter panel |
| `format.js` | Currency, units, and percentage formatting |

### Current UI Improvements

- Performance highlights
- Largest-by-revenue summary
- Fastest-growth summary
- Largest-decline summary
- Data-through-week indicators
- No-data KPI states
- Compact page spacing
- Responsive layouts
- Two-column Department chart layout
- Query timing logs
- Duplicate navigation protection
- Heatmap/table switching
- CSV export

---

## API Surface

### HTML Routes

```text
GET /
GET /division
GET /department?id=<dept_id>&period=<period>
GET /category-overview?dept=<dept_id>&cat=<cat_id>&period=<period>
GET /category?dept=<dept_id>&id=<cat_id>&period=<period>
GET /product-trends?dept=<dept_id>&period=<period>
GET /vendor?dept=<dept_id>&period=<period>
GET /login
```

### Data APIs

```text
GET /api/dept-rows
GET /api/cat-rows
GET /api/class-rows
GET /api/trend-data
GET /api/upc-weekly
GET /api/pt-rows
GET /api/store-sales
GET /api/weekly-trends
```

### Filter APIs

```text
POST /api/filter-data/heatmap
POST /api/filter-data/division
POST /api/filter-data/department
POST /api/filter-data/category
POST /api/filter-data/class
POST /api/filter-data/vendor
POST /api/filter-data/stores
POST /api/filter-data/upc
POST /api/filter-data/trends
```

Example payload:

```json
{
  "time_period": "year_to_date",
  "comparison": "previous_year_to_date",
  "dept_id": "1",
  "cat_id": "10",
  "class_id": "4",
  "limit": 100
}
```

### Vendor APIs

```text
GET /api/vendor/detail
GET /api/vendor/takeaway
GET /api/vendor/ncrc-trend
```

### AI APIs

```text
POST /api/chat
POST /api/genie
POST /api/genie/stream
POST /api/query
POST /api/clear
POST /api/chat-upload
GET  /api/chat/threads
GET  /api/chat/thread/<thread_id>
```

### Diagnostics

```text
GET /api/connection-test
GET /api/sanity-check
GET /api/upc-count
GET /api/docs
```

---

## Caching and Performance

The application queries a remote Databricks SQL Warehouse.

Current performance features:

- Four-hour in-memory cache.
- Cache keys include period, comparison, and hierarchy filters.
- Per-key locks prevent duplicate queries.
- Shared cursor operations are serialized.
- Databricks connection retries up to three times.
- CloudFetch is disabled.
- Startup cache prewarming.
- Databricks keepalive queries.
- Query timing logs.
- On-demand loading of detailed data.
- Redundant initial class queries removed.
- Duplicate navigation protection.

The first request after a restart may be slow because:

- The Databricks warehouse may be cold.
- The application cache is empty.
- Large detail queries may execute for the first time.

---

## Security

Implemented controls:

- Environment-based secrets
- Password-hash authentication
- Session login protection
- Failed-login throttling
- Protected Swagger access
- Development-only debug routes
- Security response headers
- Secure upload filenames
- File extension validation
- Upload size limits
- Temporary-file cleanup

Production requirements:

- Use a strong `SECRET_KEY`.
- Never commit `.env`.
- Never commit Databricks tokens.
- Never commit Azure OpenAI keys.
- Never commit certificates.
- Restrict CORS.
- Add CSRF protection.
- Use a production WSGI server.
- Review uploaded-file privacy.
- Apply prompt-injection controls to uploaded documents.

---

## Setup

### Prerequisites

- Python 3.10+
- Databricks SQL Warehouse access
- Databricks host
- Databricks token
- Databricks HTTP path
- Azure OpenAI endpoint
- Azure OpenAI API key

### Install

```powershell
cd C:\analytics_dashboard\src

py -m venv .venv
.\.venv\Scripts\Activate.ps1

py -m pip install -r requirements.txt
```

### Configure

Create:

```text
C:\analytics_dashboard\src\.env
```

Example:

```env
DATABRICKS_HOST=https://<workspace>.azuredatabricks.net
DATABRICKS_TOKEN=<token>
DATABRICKS_HTTP_PATH=/sql/1.0/warehouses/<warehouse-id>
DATABRICKS_GENIE_SPACE_ID=<genie-space-id>

AZURE_OPENAI_API_KEY=<api-key>
AZURE_OPENAI_ENDPOINT=https://<resource>.services.ai.azure.com/
AZURE_OPENAI_API_VERSION=2025-01-01-preview

OPENAI_AGENT_MODEL=gpt-4o
OPENAI_AGENT_MAX_TURNS=6

SECRET_KEY=<strong-secret>

AUTH_USER_1_NAME=<login-name>
AUTH_USER_1_EMAIL=<email>
AUTH_USER_1_PASSWORD_HASH=<werkzeug-password-hash>
```

### Run

```powershell
cd C:\analytics_dashboard\src\backend
py app.py
```

Open:

```text
http://127.0.0.1:5000
```

---

## Diagnostics and Validation

After logging in, check:

```text
http://127.0.0.1:5000/api/connection-test
http://127.0.0.1:5000/api/sanity-check?period=year_to_date
```

Inspect the Flask terminal for:

```text
Invalid access token
Query failed
Databricks not configured
Cache miss/expired
```

Run the static validation:

```powershell
cd C:\analytics_dashboard\src
.\.venv\Scripts\python.exe scripts/test_upc3_compare_static.py
```

Expected result:

```text
6 static UPC3 comparison checks passed
```

---

## Known Limitations

- Inventory quantity data is not currently connected.
- Stock-cover data is not currently connected.
- Out-of-stock data is not currently connected.
- Promotion recommendations depend on available look-forward data.
- Cache is process-local.
- Cache is not shared across multiple workers.
- Login throttling is in-memory.
- Databricks cold starts can slow initial requests.
- Product and vendor detail queries may be slower on first access.
- Some upstream data corrections are encoded in application logic.
- Legacy `.bak` files and historical SQL scripts remain in the repository.
- Monetary values are formatted as USD.

---

## Repository Safety Checklist

Before committing:

```powershell
git status
git diff --check
```

Never commit:

```text
src/.env
src/.venv/
src/chat_history.db
src/chat_history.db-shm
src/chat_history.db-wal
src/backend/certs/
*.pem
*.pfx
*.key
```

Recommended workflow:

```text
Inspect
  ↓
Make a focused change
  ↓
Run validation
  ↓
Test the affected page
  ↓
Review the Git diff
  ↓
Commit
  ↓
Push
```
```
