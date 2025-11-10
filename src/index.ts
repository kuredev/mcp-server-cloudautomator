#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import fs from "node:fs";
import path from "node:path";
import url from "node:url";

import ky from "ky";

const packageJson = JSON.parse(
  fs.readFileSync(path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'),
);

const API_BASE = process.env.CLOUDAUTOMATOR_API_URL || "https://manager.cloudautomator.com/api/v1";
const API_KEY = process.env.CLOUDAUTOMATOR_API_KEY;

if (!API_BASE) {
  console.error("CLOUDAUTOMATOR_API_URL environment variable is not set");
  process.exit(1);
}
if (!API_KEY) {
  console.error("CLOUDAUTOMATOR_API_KEY environment variable is not set");
  process.exit(1);
}

const server = new McpServer({
  name: "mcp-server-cloudautomator",
  version: packageJson.version,
  capabilities: {
    resources: {},
    tools: {},
  },
});

const api = ky.create({
  prefixUrl: API_BASE,
  headers: {
    'Authorization': `Bearer ${API_KEY}`,
    'Content-Type': 'application/json',
  },
});

const listResources = async (resource: string, pageNumber: number, pageSize: number): Promise<string> => {
  return await api.get(`${resource}?page%5Bnumber%5D=${pageNumber}&page%5Bsize%5D=${pageSize}`).text(); // don't parse body as json
};

const listNestedResources = async (parentResource: string, parentId: number, resource: string, pageNumber: number, pageSize: number): Promise<string> => {
  return await api.get(`${parentResource}/${parentId}/${resource}?page%5Bnumber%5D=${pageNumber}&page%5Bsize%5D=${pageSize}`).text(); // don't parse body as json
};

const getResource = async (resource: string, id: number): Promise<string> => {
  return await api.get(`${resource}/${id}`).text(); // don't parse body as json
};

const getNestedResource = async (parentResource: string, parentId: number, resource: string, id?: number): Promise<string> => {
  const urlPath = id !== undefined ? `${parentResource}/${parentId}/${resource}/${id}` : `${parentResource}/${parentId}/${resource}`;
  return await api.get(urlPath).text(); // don't parse body as json
};

// 既存の listResources/getResource 群の直下あたりに追記
const postResource = async (resource: string, body: unknown): Promise<string> => {
  // ky は { json } を渡すと JSON.stringify してくれます
  return await api.post(resource, { json: body }).text(); // JSON API を文字列のまま返す
};

// action_value 内の boolean を "true"/"false" へ（API仕様）
function stringifyBooleans(obj: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "boolean") out[k] = v ? "true" : "false";
    else if (Array.isArray(v)) out[k] = v.map((x) => typeof x === "boolean" ? (x ? "true" : "false") : x);
    else if (v && typeof v === "object") out[k] = stringifyBooleans(v as Record<string, unknown>);
    else out[k] = v;
  }
  return out;
}

server.tool(
  "list-jobs",
  "List all jobs with pagination. ジョブの一覧を取得（ページネーションあり）。",
  {
    pageNumber: z.number(),
    pageSize: z.number()
  },
  async ({ pageNumber = 1, pageSize = 10 }) => {
    try {
      return {
        content: [{
          type: 'text',
          text: await listResources("jobs", pageNumber, pageSize),
        }],
        isError: false,
      };
    } catch (error) {
      console.error("Fetch error: ", error);
      return {
        content: [{
          type: 'text',
          text: `Couldn't list jobs. pageNumber=${pageNumber} pageSize=${pageSize}`,
        }],
        isError: true,
      };
    }
  }
);

server.tool(
  "create-job",
  "Create a job (POST /jobs). ジョブを作成します。action_value の boolean は 'true'/'false' 文字列に変換。",
  {
    name: z.string(),
    group_id: z.number(),
    for_workflow: z.boolean().optional(),
    aws_account_id: z.number().optional(),
    aws_account_ids: z.array(z.number()).optional(), // bulk_* アクション用（aws_account_id とは排他）
    google_cloud_account_id: z.number().optional(),
    rule_type: z.enum(["cron","immediate_execution","webhook","schedule","sqs_v2","amazon_sns","no_rule"]),
    rule_value: z.record(z.any()).optional(),        // そのまま渡す
    action_type: z.string(),
    action_value: z.record(z.any()),                 // 後段で boolean を文字列化
    allow_runtime_action_values: z.boolean().optional(),
    effective_date: z.string().optional(),           // yyyy/mm/dd (JST)
    expiration_date: z.string().optional(),          // yyyy/mm/dd (JST)
    completed_post_process_id: z.array(z.number()).optional(),
    failed_post_process_id: z.array(z.number()).optional(),
  },
  async (args) => {
    const {
      aws_account_id, aws_account_ids,
      allow_runtime_action_values, action_value,
      ...rest
    } = args;

    // 相関バリデーション（API仕様に準拠）
    if (aws_account_id && aws_account_ids) {
      return {
        content: [{ type: "text", text: "Couldn't create a job. Specify either aws_account_id or aws_account_ids, not both." }],
        isError: true,
      };
    }
    if (allow_runtime_action_values && action_value && Object.keys(action_value).length > 0) {
      return {
        content: [{ type: "text", text: "Couldn't create a job. allow_runtime_action_values=true requires empty action_value." }],
        isError: true,
      };
    }

    // boolean を "true"/"false" 文字列化
    const payload = {
      ...rest,
      ...(aws_account_id ? { aws_account_id } : {}),
      ...(aws_account_ids ? { aws_account_ids } : {}),
      allow_runtime_action_values,
      action_value: stringifyBooleans(action_value as Record<string, unknown>),
    };

    try {
      const text = await postResource("jobs", payload);
      return {
        content: [{ type: "text", text }],
        isError: false,
      };
    } catch (error: any) {
      console.error("Fetch error: ", error);
      return {
        content: [{ type: "text", text: `Couldn't create a job. ${error?.message ?? ""}` }],
        isError: true,
      };
    }
  }
);

// ジョブワークフロー作成: POST /job_workflows
server.tool(
  "create-job-workflow",
  "Create a job workflow (POST /job_workflows). ジョブワークフローを作成します。",
  {
    name: z.string(),
    group_id: z.number(),
    first_job_id: z.number(),
    following_job_ids: z.array(z.number()).optional(), // 後続ジョブ
  },
  async ({ name, group_id, first_job_id, following_job_ids }) => {
    // payload 組み立て（following_job_ids は空配列や未指定なら省略）
    const payload: Record<string, unknown> = {
      name,
      group_id,
      first_job_id,
      ...(following_job_ids && following_job_ids.length
        ? { following_job_ids }
        : {}),
    };

    // 任意の軽い相関チェック（重複/自身の混入を防ぐ）
    if (following_job_ids?.includes(first_job_id)) {
      return {
        content: [{ type: "text", text: "Couldn't create a job workflow. following_job_ids に first_job_id を含めないでください。" }],
        isError: true,
      };
    }
    if (following_job_ids && new Set(following_job_ids).size !== following_job_ids.length) {
      return {
        content: [{ type: "text", text: "Couldn't create a job workflow. following_job_ids に重複があります。" }],
        isError: true,
      };
    }

    try {
      const text = await postResource("job_workflows", payload);
      return { content: [{ type: "text", text }], isError: false };
    } catch (error: any) {
      console.error("Fetch error: ", error);
      return {
        content: [{ type: "text", text: `Couldn't create a job workflow. ${error?.message ?? ""}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  "get-job",
  "Get a job with a specific ID. 指定されたIDのジョブを取得。",
  { jobId: z.number() },
  async ({ jobId }) => {
    try {
      return {
        content: [{
          type: 'text',
          text: await getResource("jobs", jobId),
        }],
        isError: false,
      };
    } catch (error) {
      console.error("Fetch error: ", error);
      return {
        content: [{
          type: 'text',
          text: `Couldn't get a job. jobId=${jobId}`,
        }],
        isError: true,
      };
    }
  }
);

server.tool(
  "get-log",
  "Get a job log with a specific ID. 指定されたIDのジョブログを取得。",
  { logId: z.number() },
  async ({ logId }) => {
    try {
      return {
        content: [{
          type: 'text',
          text: await getResource("logs", logId),
        }],
        isError: false,
      };
    } catch (error) {
      console.error("Fetch error: ", error);
      return {
        content: [{
          type: 'text',
          text: `Couldn't get a log. logId=${logId}`,
        }],
        isError: true,
      };
    }
  }
);

server.tool(
  "get-resource-operation-results",
  "Get resource operation results which belongs to the job log with a specific ID. 指定されたIDのジョブログのリソース操作結果を取得。",
  { logId: z.number() },
  async ({ logId }) => {
    try {
      return {
        content: [{
          type: 'text',
          text: await getNestedResource("logs", logId, "resource_operation_results"),
        }],
        isError: false,
      };
    } catch (error) {
      console.error("Fetch error: ", error);
      return {
        content: [{
          type: 'text',
          text: `Couldn't get a resource operation results. logId=${logId}`,
        }],
        isError: true,
      };
    }
  }
);

server.tool(
  "list-job-workflows",
  "List all job workflows with pagination. ジョブワークフローの一覧を取得（ページネーションあり）。",
  {
    pageNumber: z.number(),
    pageSize: z.number()
  },
  async ({ pageNumber = 1, pageSize = 10 }) => {
    try {
      return {
        content: [{
          type: 'text',
          text: await listResources("job_workflows", pageNumber, pageSize),
        }],
        isError: false,
      };
    } catch (error) {
      console.error("Fetch error: ", error);
      return {
        content: [{
          type: 'text',
          text: `Couldn't list job workflows. pageNumber=${pageNumber} pageSize=${pageSize}`,
        }],
        isError: true,
      };
    }
  }
);

server.tool(
  "get-job-workflow",
  "Get a job workflow with a specific ID. 指定されたIDのジョブワークフローを取得。",
  { jobWorkflowId: z.number() },
  async ({ jobWorkflowId }) => {
    try {
      return {
        content: [{
          type: 'text',
          text: await getResource("job_workflows", jobWorkflowId),
        }],
        isError: false,
      };
    } catch (error) {
      console.error("Fetch error: ", error);
      return {
        content: [{
          type: 'text',
          text: `Couldn't get a job workflow. jobWorkflowId=${jobWorkflowId}`,
        }],
        isError: true,
      };
    }
  }
);

server.tool(
  "list-post-processes",
  "List all post processes with pagination. 後処理の一覧を取得（ページネーションあり）。",
  {
    pageNumber: z.number(),
    pageSize: z.number()
  },
  async ({ pageNumber = 1, pageSize = 10 }) => {
    try {
      return {
        content: [{
          type: 'text',
          text: await listResources("post_processes", pageNumber, pageSize),
        }],
        isError: false,
      };
    } catch (error) {
      console.error("Fetch error: ", error);
      return {
        content: [{
          type: 'text',
          text: `Couldn't list post processes. pageNumber=${pageNumber} pageSize=${pageSize}`,
        }],
        isError: true,
      };
    }
  }
);

server.tool(
  "get-post-process",
  "Get a post process with a specific ID. 指定されたIDの後処理を取得。",
  { postProcessId: z.number() },
  async ({ postProcessId }) => {
    try {
      return {
        content: [{
          type: 'text',
          text: await getResource("post_processes", postProcessId),
        }],
        isError: false,
      };
    } catch (error) {
      console.error("Fetch error: ", error);
      return {
        content: [{
          type: 'text',
          text: `Couldn't get a post process. postProcessId=${postProcessId}`,
        }],
        isError: true,
      };
    }
  }
);

server.tool(
  "list-group-aws-accounts",
  "List all AWS accounts with pagination. グループに属するAWSアカウントの一覧を取得（ページネーションあり）。",
  {
    groupId: z.number(),
    pageNumber: z.number(),
    pageSize: z.number()
  },
  async ({ groupId, pageNumber = 1, pageSize = 10 }) => {
    try {
      return {
        content: [{
          type: 'text',
          text: await listNestedResources("groups", groupId, "aws_accounts", pageNumber, pageSize),
        }],
        isError: false,
      };
    } catch (error) {
      console.error("Fetch error: ", error);
      return {
        content: [{
          type: 'text',
          text: `Couldn't list AWS accounts. groupId=${groupId} pageNumber=${pageNumber} pageSize=${pageSize}`,
        }],
        isError: true,
      };
    }
  }
);

server.tool(
  "get-group-aws-account",
  "Get an AWS account which belongs to the group with a specific ID. グループに属する指定されたIDのAWSアカウントを取得。",
  {
    groupId: z.number(),
    awsAccountId: z.number()
  },
  async ({ groupId, awsAccountId }) => {
    try {
      return {
        content: [{
          type: 'text',
          text: await getNestedResource("groups", groupId, "aws_accounts", awsAccountId),
        }],
        isError: false,
      };
    } catch (error) {
      console.error("Fetch error: ", error);
      return {
        content: [{
          type: 'text',
          text: `Couldn't get an AWS account. groupId=${groupId} awsAccountId=${awsAccountId}`,
        }],
        isError: true,
      };
    }
  }
);

server.tool(
  "list-group-google-cloud-accounts",
  "List all Google Cloud accounts with pagination. グループに属するGoogle Cloudアカウントの一覧を取得（ページネーションあり）。",
  {
    groupId: z.number(),
    pageNumber: z.number(),
    pageSize: z.number()
  },
  async ({ groupId, pageNumber = 1, pageSize = 10 }) => {
    try {
      return {
        content: [{
          type: 'text',
          text: await listNestedResources("groups", groupId, "google_cloud_accounts", pageNumber, pageSize),
        }],
        isError: false,
      };
    } catch (error) {
      console.error("Fetch error: ", error);
      return {
        content: [{
          type: 'text',
          text: `Couldn't list Google Cloud accounts. groupId=${groupId} pageNumber=${pageNumber} pageSize=${pageSize}`,
        }],
        isError: true,
      };
    }
  }
);

server.tool(
  "get-group-google-cloud-account",
  "Get a Google Cloud account which belongs to the group with a specific ID. グループに属する指定されたIDのGoogle Cloudアカウントを取得。",
  {
    groupId: z.number(),
    googleCloudAccountId: z.number()
  },
  async ({ groupId, googleCloudAccountId }) => {
    try {
      return {
        content: [{
          type: 'text',
          text: await getNestedResource("groups", groupId, "google_cloud_accounts", googleCloudAccountId),
        }],
        isError: false,
      };
    } catch (error) {
      console.error("Fetch error: ", error);
      return {
        content: [{
          type: 'text',
          text: `Couldn't get a Google Cloud account. groupId=${groupId} googleCloudAccountId=${googleCloudAccountId}`,
        }],
        isError: true,
      };
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Cloud Automator MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});
