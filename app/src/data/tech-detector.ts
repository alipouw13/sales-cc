import { choice } from "@/data/live";
import { CRM_LABEL, VENDOR_NAME } from "@/data/owner";
import type {
  Milestones_6e94e684Model,
  NotebookPages_6e94e684Model,
  Notes_6e94e684Model,
  Opportunities_6e94e684Model,
  TechStack_6e94e684Model,
} from "../../generated";

type Comp = TechStack_6e94e684Model.TechStack_6e94e684Read;
type Note = Notes_6e94e684Model.Notes_6e94e684Read;
type Page = NotebookPages_6e94e684Model.NotebookPages_6e94e684Read;
type Opportunity = Opportunities_6e94e684Model.Opportunities_6e94e684Read;
type Milestone = Milestones_6e94e684Model.Milestones_6e94e684Read;

const L = "https://learn.microsoft.com/en-us/";
const AWS_CMP = "https://learn.microsoft.com/en-us/azure/architecture/aws-professional/";
const GCP_CMP = "https://learn.microsoft.com/en-us/azure/architecture/gcp-professional/";

export interface CatalogEntry {
  key: string;
  title: string;
  vendor: string;
  kind: "Primary" | "Competitor" | "Third party" | "Legacy";
  layer: string;
  iconKey: string;
  platformAlternative: string;
  docsUrl: string;
  compareUrl: string;
  rx: RegExp;
}

const MS_RAW: [string, string, string, string, string, RegExp][] = [
  ["fabric", "Microsoft Fabric", "Processing & engineering", "fabric", L + "fabric/", /\bfabric\b|\bonelake\b/i],
  ["databricks_az", "Azure Databricks", "Processing & engineering", "databricks", L + "azure/databricks/", /azure databricks/i],
  ["synapse", "Azure Synapse Analytics", "Processing & engineering", "synapse", L + "azure/synapse-analytics/", /\bsynapse\b/i],
  ["adx", "Azure Data Explorer", "Processing & engineering", "adx", L + "azure/data-explorer/", /data explorer|\bkusto\b/i],
  ["adf", "Azure Data Factory", "Integration & ingestion", "adf", L + "azure/data-factory/", /data factory|\badf\b/i],
  ["eventhubs", "Event Hubs", "Integration & ingestion", "eventhubs", L + "azure/event-hubs/", /event hubs?\b/i],
  ["servicebus", "Service Bus", "Integration & ingestion", "servicebus", L + "azure/service-bus-messaging/", /service bus/i],
  ["logicapps", "Logic Apps", "Integration & ingestion", "logicapps", L + "azure/logic-apps/", /logic apps?/i],
  ["apim", "API Management", "Integration & ingestion", "apim", L + "azure/api-management/", /\bapim\b|api management|ai gateway/i],
  ["storage", "Azure Storage / ADLS", "Storage & databases", "storage", L + "azure/storage/", /\badls\b|data lake storage|blob storage/i],
  ["sqldb", "Azure SQL Database", "Storage & databases", "sqldb", L + "azure/azure-sql/database/", /azure sql\b(?! mi| managed)/i],
  ["sqlmi", "Azure SQL Managed Instance", "Storage & databases", "sqlmi", L + "azure/azure-sql/managed-instance/", /sql mi\b|managed instance/i],
  ["sqlvm", "SQL Server on Azure VMs", "Storage & databases", "sqlvm", L + "azure/azure-sql/virtual-machines/", /azure sql vm|sql on[- ]prem to azure sql vm|arc[- ]enabled sql/i],
  ["cosmos", "Azure Cosmos DB", "Storage & databases", "cosmos", L + "azure/cosmos-db/", /cosmos ?db/i],
  ["postgres", "Azure Database for PostgreSQL", "Storage & databases", "postgres", L + "azure/postgresql/", /azure (database for )?postgres/i],
  ["redis", "Azure Cache for Redis", "Storage & databases", "redis", L + "azure/azure-cache-for-redis/", /azure (cache for |managed )?redis/i],
  ["powerbi", "Power BI", "BI & analytics", "powerbi", L + "power-bi/", /power ?bi\b/i],
  ["aas", "Azure Analysis Services", "BI & analytics", "aas", L + "azure/analysis-services/", /azure analysis services|\baas\b/i],
  ["foundry", "Microsoft Foundry models", "AI & agents", "foundry", L + "azure/ai-foundry/", /\bfoundry\b/i],
  ["aoai", "Azure OpenAI", "AI & agents", "aoai", L + "azure/ai-foundry/openai/", /azure openai|\baoai\b/i],
  ["search", "Azure AI Search", "AI & agents", "search", L + "azure/search/", /ai search|cognitive search/i],
  ["aml", "Azure Machine Learning", "AI & agents", "aml", L + "azure/machine-learning/", /azure machine learning|azure ml\b/i],
  ["copilotstudio", "Copilot Studio", "AI & agents", "copilotstudio", L + "microsoft-copilot-studio/", /copilot studio/i],
  ["appservice", "App Service", "Sources & apps", "appservice", L + "azure/app-service/", /app service/i],
  ["functions", "Azure Functions", "Sources & apps", "functions", L + "azure/azure-functions/", /azure functions/i],
  ["aks", "Azure Kubernetes Service", "Sources & apps", "aks", L + "azure/aks/", /\baks\b|azure kubernetes/i],
  ["aca", "Azure Container Apps", "Sources & apps", "aca", L + "azure/container-apps/", /container apps/i],
  ["avd", "Azure Virtual Desktop", "Sources & apps", "avd", L + "azure/virtual-desktop/", /azure virtual desktop|\bavd\b/i],
  ["github", "GitHub", "Infrastructure & ops", "devops", "https://docs.github.com/", /github copilot/i],
  ["defender", "Defender for Cloud", "Security & governance", "defender", L + "azure/defender-for-cloud/", /defender for cloud/i],
  ["sentinel", "Microsoft Sentinel", "Security & governance", "sentinel", L + "azure/sentinel/", /\bsentinel\b/i],
  ["purview", "Microsoft Purview", "Security & governance", "purview", L + "purview/", /\bpurview\b/i],
  ["arc", "Azure Arc", "Infrastructure & ops", "arc", L + "azure/azure-arc/", /\bazure arc\b/i],
];

const OTHER_RAW: [string, string, string, CatalogEntry["kind"], string, RegExp, string, string, string][] = [
  ["aws", "AWS (cloud)", "AWS", "Competitor", "Infrastructure & ops", /\baws\b|amazon web services/i, "Microsoft Azure", "https://docs.aws.amazon.com/", AWS_CMP],
  ["s3", "Amazon S3", "AWS", "Competitor", "Storage & databases", /\bamazon s3\b|\bs3\b(?! bucket policy)/i, "Azure Blob Storage / OneLake", "https://docs.aws.amazon.com/s3/", AWS_CMP],
  ["redshift", "Amazon Redshift", "AWS", "Competitor", "Processing & engineering", /redshift/i, "Fabric Data Warehouse", "https://docs.aws.amazon.com/redshift/", AWS_CMP],
  ["glue", "AWS Glue", "AWS", "Competitor", "Integration & ingestion", /aws glue|\bglue (jobs?|catalog|etl)\b/i, "Data Factory in Fabric", "https://docs.aws.amazon.com/glue/", AWS_CMP],
  ["emr", "Amazon EMR", "AWS", "Competitor", "Processing & engineering", /\bemr\b/i, "Fabric Spark / Azure Databricks", "https://docs.aws.amazon.com/emr/", AWS_CMP],
  ["sagemaker", "Amazon SageMaker", "AWS", "Competitor", "AI & agents", /sagemaker/i, "Microsoft Foundry / Azure Machine Learning", "https://docs.aws.amazon.com/sagemaker/", AWS_CMP],
  ["bedrock", "Amazon Bedrock", "AWS", "Competitor", "AI & agents", /\bbedrock\b/i, "Microsoft Foundry", "https://docs.aws.amazon.com/bedrock/", AWS_CMP],
  ["kinesis", "Amazon Kinesis", "AWS", "Competitor", "Integration & ingestion", /kinesis/i, "Event Hubs / Fabric Real-Time Intelligence", "https://docs.aws.amazon.com/kinesis/", AWS_CMP],
  ["quicksight", "Amazon QuickSight", "AWS", "Competitor", "BI & analytics", /quicksight/i, "Power BI", "https://docs.aws.amazon.com/quicksight/", AWS_CMP],
  ["eks", "Amazon EKS", "AWS", "Competitor", "Sources & apps", /\beks\b/i, "Azure Kubernetes Service", "https://docs.aws.amazon.com/eks/", AWS_CMP],
  ["rds", "Amazon RDS / Aurora", "AWS", "Competitor", "Storage & databases", /\brds\b|\baurora\b/i, "Azure SQL / Azure Database for PostgreSQL", "https://docs.aws.amazon.com/rds/", AWS_CMP],
  ["dynamodb", "Amazon DynamoDB", "AWS", "Competitor", "Storage & databases", /dynamodb/i, "Azure Cosmos DB", "https://docs.aws.amazon.com/dynamodb/", AWS_CMP],
  ["gcp", "Google Cloud", "Google", "Competitor", "Infrastructure & ops", /\bgcp\b|google cloud/i, "Microsoft Azure", "https://cloud.google.com/docs", GCP_CMP],
  ["bigquery", "BigQuery", "Google", "Competitor", "Processing & engineering", /bigquery|big query/i, "Fabric Data Warehouse / OneLake", "https://cloud.google.com/bigquery/docs", GCP_CMP],
  ["vertex", "Vertex AI", "Google", "Competitor", "AI & agents", /vertex ai|\bvertex\b/i, "Microsoft Foundry", "https://cloud.google.com/vertex-ai/docs", GCP_CMP],
  ["looker", "Looker", "Google", "Competitor", "BI & analytics", /\blooker\b/i, "Power BI", "https://cloud.google.com/looker/docs", GCP_CMP],
  ["snowflake", "Snowflake", "Snowflake", "Competitor", "Processing & engineering", /snowflake/i, "Microsoft Fabric (OneLake + Warehouse)", "https://docs.snowflake.com/", L + "fabric/"],
  ["databricks", "Databricks (non-Azure)", "Databricks", "Competitor", "Processing & engineering", /(?<!azure )databricks/i, "Azure Databricks / Microsoft Fabric", "https://docs.databricks.com/", L + "fabric/"],
  ["palantir", "Palantir", "Palantir", "Competitor", "AI & agents", /palantir|foundry ontology/i, "Microsoft Fabric IQ / Foundry", "https://www.palantir.com/docs/", L + "fabric/"],
  ["tableau", "Tableau", "Salesforce", "Competitor", "BI & analytics", /tableau/i, "Power BI", "https://help.tableau.com/", L + "power-bi/"],
  ["qlik", "Qlik", "Qlik", "Competitor", "BI & analytics", /\bqlik/i, "Power BI", "https://help.qlik.com/", L + "power-bi/"],
  ["cognos", "IBM Cognos", "IBM", "Legacy", "BI & analytics", /cognos/i, "Power BI", "https://www.ibm.com/docs/en/cognos-analytics", L + "power-bi/"],
  ["teradata", "Teradata", "Teradata", "Legacy", "Storage & databases", /teradata/i, "Fabric Data Warehouse", "https://docs.teradata.com/", L + "fabric/data-warehouse/"],
  ["oracle", "Oracle Database", "Oracle", "Legacy", "Storage & databases", /\boracle\b(?! goldengate)/i, "Azure SQL MI / Oracle Database@Azure", "https://docs.oracle.com/en/database/", L + "azure/oracle/"],
  ["netezza", "IBM Netezza", "IBM", "Legacy", "Storage & databases", /netezza/i, "Fabric Data Warehouse", "https://www.ibm.com/docs/en/netezza", L + "fabric/data-warehouse/"],
  ["db2", "IBM Db2", "IBM", "Legacy", "Storage & databases", /\bdb2\b/i, "Azure SQL", "https://www.ibm.com/docs/en/db2", L + "azure/azure-sql/"],
  ["sqlserver_onprem", "SQL Server (on-prem)", "Microsoft", "Legacy", "Storage & databases", /sql server[^\n.]{0,30}(on[- ]prem|legacy|migrat)/i, "Azure SQL Managed Instance / Azure SQL VM", L + "sql/sql-server/", L + "azure/azure-sql/migration-guides/"],
  ["hadoop", "Hadoop / Cloudera", "Cloudera", "Legacy", "Processing & engineering", /cloudera|hadoop|hortonworks/i, "Fabric Spark / Azure Databricks", "https://docs.cloudera.com/", L + "fabric/data-engineering/"],
  ["mainframe", "Mainframe", "IBM", "Legacy", "Sources & apps", /mainframe|\bz\/os\b|\bcobol\b/i, "Azure mainframe modernization", "", L + "azure/architecture/mainframe/"],
  ["vmware", "VMware", "Broadcom", "Legacy", "Infrastructure & ops", /vmware/i, "Azure VMware Solution", "", L + "azure/azure-vmware/"],
  ["informatica", "Informatica", "Informatica", "Third party", "Integration & ingestion", /informatica/i, "Data Factory in Fabric", "https://docs.informatica.com/", L + "fabric/data-factory/"],
  ["dbt", "dbt", "dbt Labs", "Third party", "Processing & engineering", /\bdbt\b/i, "Fabric Data Warehouse (dbt adapter)", "https://docs.getdbt.com/", L + "fabric/data-warehouse/"],
  ["kafka", "Kafka / Confluent", "Confluent", "Third party", "Integration & ingestion", /confluent|\bkafka\b/i, "Event Hubs / Fabric Eventstream", "https://docs.confluent.io/", L + "azure/event-hubs/"],
  ["mongodb", "MongoDB", "MongoDB", "Third party", "Storage & databases", /mongo ?db/i, "Azure Cosmos DB / DocumentDB", "https://www.mongodb.com/docs/", L + "azure/cosmos-db/"],
  ["splunk", "Splunk", "Cisco", "Competitor", "Security & governance", /splunk/i, "Microsoft Sentinel", "https://docs.splunk.com/", L + "azure/sentinel/"],
  ["datadog", "Datadog", "Datadog", "Third party", "Infrastructure & ops", /datadog/i, "Azure Monitor", "https://docs.datadoghq.com/", L + "azure/azure-monitor/"],
  ["okta", "Okta", "Okta", "Competitor", "Security & governance", /\bokta\b/i, "Microsoft Entra ID", "https://help.okta.com/", L + "entra/"],
  ["collibra", "Collibra", "Collibra", "Competitor", "Security & governance", /collibra/i, "Microsoft Purview", "", L + "purview/"],
];

export const CATALOG: Record<string, CatalogEntry> = Object.fromEntries([
  ...MS_RAW.map(([key, title, layer, iconKey, docsUrl, rx]): [string, CatalogEntry] => [
    key,
    { key, title, vendor: VENDOR_NAME, kind: "Primary", layer, iconKey, platformAlternative: "", docsUrl, compareUrl: "", rx },
  ]),
  ...OTHER_RAW.map(([key, title, vendor, kind, layer, rx, platformAlternative, docsUrl, compareUrl]): [string, CatalogEntry] => [
    key,
    { key, title, vendor, kind, layer, iconKey: "", platformAlternative, docsUrl, compareUrl, rx },
  ]),
]);

const WORKLOAD: [RegExp, string][] = [
  [/fabric|onelake|power ?bi|synapse to fabric|p2f/i, "fabric"],
  [/databricks/i, "databricks_az"],
  [/openai|other models/i, "aoai"],
  [/foundry iq|search/i, "search"],
  [/azure machine learning/i, "aml"],
  [/copilot studio/i, "copilotstudio"],
  [/sql mi|managed instance/i, "sqlmi"],
  [/sql vm|sql on-prem to azure sql vm|arc-enabled sql/i, "sqlvm"],
  [/databases - sql|azure sql db/i, "sqldb"],
  [/cosmos/i, "cosmos"],
  [/apim|ai gateway/i, "apim"],
  [/app service/i, "appservice"],
  [/azure functions|\bfunctions\b/i, "functions"],
  [/defender for cloud/i, "defender"],
  [/sentinel/i, "sentinel"],
  [/purview/i, "purview"],
  [/github copilot/i, "github"],
  [/\baks\b|kubernetes/i, "aks"],
  [/container apps/i, "aca"],
  [/redis/i, "redis"],
];

const STATUS_RX: [string, RegExp][] = [
  ["Retiring", /migrat\w* (off|away|from)|moving off|move off|replac\w*|sunset\w*|decommission\w*|retir\w*|consolidat\w* (off|away)/i],
  ["Evaluating", /evaluat\w*|\bpoc\b|proof of concept|pilot\w*|consider\w*|explor\w*|assess\w*|compar\w*|bake-?off|rfp/i],
  ["Planned", /plan\w* to|roadmap|will (move|migrate|adopt|use)|next (year|quarter)|target (state|architecture)/i],
  ["In use", /\bin production\b|\blive on\b|\brunning on\b|\bdeployed\b|\bwent live\b|\bcompleted\b/i],
];

const RANK: Record<string, number> = { "In use": 3, Retiring: 2, Planned: 1, Evaluating: 0 };

function statusNear(text: string, idx: number, end: number): { status: string; explicit: boolean; sentence: string } {
  const a = Math.max(text.lastIndexOf(".", idx), text.lastIndexOf("\n", idx)) + 1;
  const dot = text.indexOf(".", end);
  const nl = text.indexOf("\n", end);
  const b = Math.min(...[dot, nl].filter((x) => x >= 0), text.length);
  const sent = text.slice(a, b).trim();
  for (const [name, rx] of STATUS_RX) {
    if (rx.test(sent)) return { status: name, explicit: true, sentence: sent };
  }
  return { status: "In use", explicit: false, sentence: sent };
}

export interface ArchSuggestion {
  id: string;
  action: "add" | "update";
  entry: CatalogEntry;
  existing?: Comp;
  proposedStatus: string;
  evidence: string;
}

/** Detect unapplied architecture additions or status updates from recent calls, OneNote notes, opportunities and CRM milestones. */
export function detectArchSuggestions(
  accountId: number,
  stack: Comp[],
  notes: Note[],
  pages: Page[],
  opps: Opportunity[],
  milestones: Milestone[],
  dismissed: Set<string>,
): ArchSuggestion[] {
  const byKey = new Map<string, Comp>();
  const byTitle = new Map<string, Comp>();
  let haveAzDbx = false;
  for (const c of stack) {
    const ik = (c.ItemKey ?? "").split("|")[1];
    if (ik) byKey.set(ik, c);
    if (c.Title) byTitle.set(c.Title.trim().toLowerCase(), c);
    if (ik === "databricks_az" || (c.Title ?? "").toLowerCase() === "azure databricks") haveAzDbx = true;
  }

  const oppTitle = new Map<number, string>();
  opps.forEach((o) => o.ID !== undefined && oppTitle.set(o.ID, o.Title ?? ""));

  const candidates = new Map<string, { status: string; explicit: boolean; evidence: string; priority: number }>();
  const record = (key: string, status: string, explicit: boolean, evidence: string, priority: number) => {
    const prev = candidates.get(key);
    if (!prev || priority > prev.priority || (priority === prev.priority && (RANK[status] ?? 0) > (RANK[prev.status] ?? 0))) {
      candidates.set(key, { status, explicit, evidence, priority });
    }
  };

  // 1. CRM milestones (Completed milestones promote Planned/Evaluating components to In use)
  for (const m of milestones) {
    const st = choice(m.Status);
    if (st === "Cancelled") continue;
    const opp = m.OpportunityRef ? oppTitle.get(m.OpportunityRef) : "";
    const wl = `${m.Workload ?? ""} ${m.Title ?? ""}`;
    for (const [rx, key] of WORKLOAD) {
      if (rx.test(wl)) {
        const status = st === "Completed" ? "In use" : /poc|pilot/i.test(wl) ? "Evaluating" : "Planned";
        const label = `${CRM_LABEL} milestone (${st || "Open"}): ${[opp, m.Title, m.Workload && `Workload ${m.Workload}`].filter(Boolean).join(" · ")}`;
        record(key, status, true, label, st === "Completed" ? 3 : 2);
        break;
      }
    }
  }

  // 2. Recent call notes & OneNote pages
  const scanText = (raw: string, label: string, prio: number) => {
    const t = raw.replace(/\s+/g, " ").trim();
    if (!t) return;
    for (const entry of Object.values(CATALOG)) {
      if (entry.key === "databricks" && haveAzDbx) continue;
      const mm = entry.rx.exec(t);
      if (!mm || mm.index === undefined) continue;
      const { status, explicit, sentence } = statusNear(t, mm.index, mm.index + mm[0].length);
      if (entry.kind === "Primary" && !byKey.has(entry.key) && !byTitle.has(entry.title.toLowerCase()) && !explicit && prio < 2) continue;
      record(entry.key, status, explicit, `${label}: "${sentence.slice(0, 170)}"`, prio);
    }
  };

  for (const n of notes.slice(0, 30)) {
    const text = `${n.Title ?? ""}. ${n.Body ?? ""}\n${n.Takeaways ?? ""}`;
    scanText(text, `Call note (${n.NoteDate || "recent"}): ${n.Title ?? "Call"}`, 2);
  }
  for (const p of pages.slice(0, 25)) {
    const text = `${p.Title ?? ""}. ${p.Summary ?? ""}\n${(p.Content ?? "").slice(0, 1500)}`;
    scanText(text, `OneNote (${p.PageDate || "recent"}): ${p.Title ?? "Note"}`, 2);
  }
  for (const o of opps) {
    scanText(o.Title ?? "", `Opportunity: ${o.Title ?? ""}`, 1);
  }

  const out: ArchSuggestion[] = [];
  for (const [key, cand] of candidates.entries()) {
    const entry = CATALOG[key];
    if (!entry) continue;
    const ex = byKey.get(key) ?? byTitle.get(entry.title.toLowerCase());
    if (!ex) {
      const id = `${accountId}|add|${key}`;
      if (dismissed.has(id)) continue;
      out.push({ id, action: "add", entry, proposedStatus: cand.status, evidence: cand.evidence });
    } else if (!ex.Hidden) {
      const curStatus = ex.Status || "In use";
      const promoteToInUse = cand.status === "In use" && (curStatus === "Planned" || curStatus === "Evaluating");
      const moveToRetiring = cand.status === "Retiring" && curStatus !== "Retiring" && cand.explicit;
      if (promoteToInUse || moveToRetiring) {
        const id = `${accountId}|upd|${ex.ID}|${cand.status}`;
        if (dismissed.has(id)) continue;
        out.push({ id, action: "update", entry, existing: ex, proposedStatus: cand.status, evidence: cand.evidence });
      }
    }
  }
  return out.sort((a, b) => Number(a.action !== "update") - Number(b.action !== "update")).slice(0, 8);
}
