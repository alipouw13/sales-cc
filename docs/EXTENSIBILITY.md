# Customer Extensibility Guide

Account Command Center is designed so any organization can adapt it to their **CRM schema**, **usage/ARR telemetry**, **product portfolio**, **terminology**, and **weekly KPIs** using declarative JSON files in `config/` - without editing Python sync logic or React components.

---

## 1. Branding & Terminology (`cc_config.json` → `branding`)

Edit `branding` in `cc_config.json` (and run `python setup/sync_app_config.py --config my_setup.json` to sync `app/src/data/owner.ts`):

```json
"branding": {
  "app_title": "Account Command Center",
  "crm_label": "Dynamics 365",
  "activity_label": "Activities",
  "account_id_label": "Account ID",
  "specialist_label": "Solution Specialist",
  "usage_label": "Monthly ARR",
  "vendor_name": "Contoso Cloud"
}
```

- Leaving `crm.url` blank disables external CRM hyperlinks cleanly across the UI and emails while keeping all pipeline/activity views functional.
- Setting `crm.url` (e.g., `https://contoso.crm.dynamics.com`) and optional `crm.app_id` turns opportunity, contact, activity, and milestone titles into clickable deep links.

---

## 2. CRM Adapter Schema (`config/crm_schema.json`)

Out of the box, `config/crm_schema.json` maps **standard Dynamics 365 Sales** entities (`systemuser`, `account`, `opportunity`, `task`, `contact`, `connection`).

### Enabling custom entities (milestones, deal teams, or custom task categories)
If your Dynamics 365 / Dataverse environment or SQL-exposed CRM has custom tables or columns:
1. **Custom fields on standard entities**: Update `entities.account.external_id_col` (e.g., `accountnumber` or a custom external ID column), `entities.opportunity.number_col`, or `entities.opportunity.stage_col`.
2. **Custom task category option set**: Set `entities.task.category_col` to your picklist column and map integer codes to display names in `entities.task.category_codes` (restricted to categories listed in `config/lists_schema.json` → `Activities.TaskCategory`, or extend both).
3. **Deal teams (`entities.deal_team`)**: Set `"enabled": true` and specify `table`, `opportunity_ref_col`, and `user_name_col` (or keep `"enabled": false` to use the standard `connections` table).
4. **Milestones (`entities.milestone` & `entities.milestone_team`)**: Set `"enabled": true` and map `table`, `id_col`, `opportunity_ref_col`, `name_col`, `status_col`, `due_col`, and `status_map`.

All table and column identifiers in `crm_schema.json` are strictly validated (`^[A-Za-z_][A-Za-z0-9_]{0,127}$`) by `dv_shim.py` before any SQL query is built.

---

## 3. Usage / Consumption Telemetry (`config/telemetry_schema.json`)

The **Usage** page and **Spike alerts** are optional:
- **Without Power BI**: Leave `consumption.primary_model` blank in `cc_config.json`. `consumption_refresh.py` exits cleanly with `status: skipped_disabled` and writes zero fake rows.
- **With your own Power BI semantic model**:
  1. Set `consumption.primary_model` (`dataset` and `workspace`) in `cc_config.json`.
  2. Edit `config/telemetry_schema.json` → `queries` (`monthly_by_account`, `service_by_account`, and optional `pillars_by_account`) with your DAX query templates (`{id_list}` is substituted with integer `ExternalAccountId` values) and column mappings (`account_id`, `month_key`, `usage_usd`, `service_name`, `service_group`, `pillar`).
  3. Customize `pillar_Normalize` to group service pillars on the Usage page.

---

## 4. Product & Competitive Catalog (`config/product_catalog.json`)

Controls the **Accounts > Tech stack** diagram, automated architecture suggestions from call notes/milestones, and product newsletter tagging:
- `vendor_name`: Display name for your primary portfolio (e.g., `"Contoso"`, `"Microsoft"`, `"Acme"`).
- `primary_products`: Array of `{ key, title, layer, icon, docs_url, pattern }` entries representing your solutions across the 8 architecture layers (`Sources & apps`, `Integration & ingestion`, `Storage & databases`, `Processing & engineering`, `BI & analytics`, `AI & agents`, `Security & governance`, `Infrastructure & ops`).
- `other_products`: Competitor, third-party, and legacy technologies with `platform_alternative` and `compare_url` links.
- `workload_to_product`: Regex mappings from CRM milestone/opportunity workloads to catalog `key`s.

---

## 5. Weekly Impact Rubric (`config/role_rubric.json`)

Customizes the Friday **Weekly impact** digest (`impact_data.py`) prepared for 1:1 manager check-ins:
- `role_title`: Title of the role (e.g., `"Solution Engineer"`, `"Account Executive"`, `"Customer Success Manager"`).
- `dimensions`: KPI dimensions (`pipeline_and_deals`, `technical_execution`, `customer_engagement`, `usage_and_adoption`) and narrative guidance.

---

## 6. Local Private Overlays (`local_overlays/`)

Need to maintain internal org-specific schemas on your own machine while keeping the repository 100% public-safe?
- Store private configs in `local_overlays/*.local.json` or `my_setup.json` (both are gitignored and excluded by `build_package.py` and `Publish-PublicRepo.ps1`).
- Always run `python setup/verify_public_ready.py` before committing or publishing.
