#!/usr/bin/env node
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { readGatewayJson, validateGateway } from "./gateway-transport.mjs";
import { controlledCall, validateControl, controlledResultSchema, idValid } from "./controlled-ability.mjs";

export function startAbilityMcp({ control = null, gatewayTransport = null } = {}) {
if (control) validateControl(control);

const server = { name: "kujo-ability", version: "1.3.1" };
const base = validateGateway(process.env.KUJO_ABILITY_GATEWAY_URL || "http://127.0.0.1:8080");
const token = process.env.KUJO_ABILITY_GATEWAY_TOKEN || "";
const configuredTimeout = Number(process.env.KUJO_ABILITY_REQUEST_TIMEOUT_MS || 30000);
const timeoutMs = Number.isFinite(configuredTimeout) ? Math.min(Math.max(configuredTimeout, 1000), 60000) : 30000;

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const reply = (id, result) => write({ jsonrpc: "2.0", id, result });
const fail = (id, code, message, data) => write({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } });

async function gateway(path, options = {}) {
  if (gatewayTransport) return gatewayTransport(path, options);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers = { accept: "application/json", "content-type": "application/json", "x-request-id": randomUUID(), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) };
  try {
    const { signal: _externalSignal, ...requestOptions } = options;
    const response = await fetch(`${base}${path}`, { ...requestOptions, headers, signal: controller.signal, redirect: "error" });
    const body = await readGatewayJson(response);
    if (!response.ok) {
      const error = new Error(body?.error?.message || body?.message || `gateway returned ${response.status}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body?.data ?? body;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
  }
}

let toolCache = new Map();
function validateTool(tool) {
  if (!tool || typeof tool !== "object") throw new Error("gateway tool descriptor must be an object");
  if (typeof tool.name !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(tool.name)) throw new Error("gateway tool descriptor has an invalid name");
  if (typeof tool.abilityId !== "string" || tool.abilityId.length > 240 || !/^[a-z][a-z0-9_-]{0,63}(\.[a-z][a-z0-9_-]{0,63}){2,}$/.test(tool.abilityId)) throw new Error(`gateway tool '${tool.name}' has an invalid Ability ID`);
  if (typeof tool.abilityVersion !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(tool.abilityVersion)) throw new Error(`gateway tool '${tool.name}' has an invalid Ability version`);
  if (typeof tool.abilityDigest !== "string" || !/^[0-9a-f]{64}$/.test(tool.abilityDigest)) throw new Error(`gateway tool '${tool.name}' has an invalid Ability digest`);
  if (!Array.isArray(tool.effects)) throw new Error(`gateway tool '${tool.name}' has invalid effects`);
  if (!tool.inputSchema || tool.inputSchema.type !== "object" ||
    ("properties" in tool.inputSchema && (!tool.inputSchema.properties || typeof tool.inputSchema.properties !== "object" || Array.isArray(tool.inputSchema.properties)))) throw new Error(`gateway tool '${tool.name}' has an invalid input schema`);
  if (typeof tool.execution !== "string" || !/^\/v1\/abilities\/[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*\/run$/.test(tool.execution)) throw new Error(`gateway tool '${tool.name}' has an invalid execution path`);
  return tool;
}

function hostInputSchema(schema) {
  return {
    ...schema,
    properties: {
      ...schema.properties,
      _kujo: {
        type: "object",
        description: "Adapter control values; removed before canonical input validation.",
        properties: {
          invocationId: { type: "string", minLength: 1, maxLength: 240 },
          idempotencyKey: { type: "string", minLength: 1, maxLength: 255 },
          approvalId: { type: "string", minLength: 1, maxLength: 255 },
        },
        additionalProperties: false,
      },
    },
  };
}

function hostAnnotations(annotations = {}) {
  return {
    title: annotations.title,
    readOnlyHint: annotations.readOnlyHint ?? annotations.readonly,
    destructiveHint: annotations.destructiveHint ?? annotations.destructive,
    idempotentHint: annotations.idempotentHint ?? annotations.idempotent,
    openWorldHint: annotations.openWorldHint,
  };
}

async function listTools(signal) {
  const catalog = await gateway("/v1/ai/mcp/tools", { signal });
  if (!Array.isArray(catalog.tools)) throw new Error("gateway returned an invalid tool catalog");
  const tools = catalog.tools.map(validateTool);
  if (new Set(tools.map((tool) => tool.name)).size !== tools.length) throw new Error("gateway returned duplicate tool names");
  toolCache = new Map(tools.map((tool) => [tool.name, tool]));
  const projected = tools.map(({ name, title, description, inputSchema, outputSchema, annotations, abilityId, abilityVersion, abilityDigest, effects }) => ({
    name, title, description, inputSchema: control ? inputSchema : hostInputSchema(inputSchema),
    outputSchema: control ? controlledResultSchema : outputSchema && {
      type: "object", required: ["result"], properties: { result: outputSchema, ability: { type: "string" }, receipt: { type: "object" } },
    },
    annotations: hostAnnotations(annotations),
    _meta: { "kujo/abilityId": abilityId, "kujo/abilityVersion": abilityVersion, "kujo/abilityDigest": abilityDigest, "kujo/effects": effects },
  }));
  return projected;
}

const mcpResult = (data, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, ...(isError ? { isError: true } : {}) });

async function callTool(name, args, signal, requestId = null) {
  if (!toolCache.has(name)) await listTools(signal);
  const tool = toolCache.get(name);
  if (!tool) throw new Error(`unknown tool: ${name}`);
  const invocationId = typeof args?._kujo?.invocationId === "string" ? args._kujo.invocationId : `mcp-${randomUUID()}`;
  const idempotencyKey = typeof args?._kujo?.idempotencyKey === "string" ? args._kujo.idempotencyKey : "";
  const approvalId = typeof args?._kujo?.approvalId === "string" ? args._kujo.approvalId : "";
  const input = { ...(args || {}) }; delete input._kujo;
  const data = await gateway(tool.execution, {
    method: "POST",
    headers: { ...(requestId ? { "x-request-id": requestId } : {}), ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}), ...(approvalId ? { "x-ability-approval": approvalId } : {}) },
    body: JSON.stringify({ input, invocation_id: invocationId, ...(approvalId ? { approval_id: approvalId } : {}) }),
    signal,
  });
  return mcpResult(data);
}

const inflight = new Map();

async function handle(request) {
  const { id, method, params = {} } = request;
  if (method === "notifications/initialized") return;
  if (method === "notifications/cancelled") {
    inflight.get(params.requestId)?.abort();
    return;
  }
  if (method === "initialize") return reply(id, { protocolVersion: "2025-11-25", capabilities: { tools: { listChanged: false } }, serverInfo: server });
  if (method === "ping") return reply(id, {});
  if (method === "tools/list" || method === "tools/call") {
    if (control && (inflight.has(id) || inflight.size >= 8)) return reply(id, mcpResult({ok:false,outcome:"not_admitted",code:"mcp_request_in_progress"}, true));
    const controller = new AbortController();
    inflight.set(id, controller);
    try {
      const callContext = control ? {mcp_server_id: control.server_id, mcp_session_id: control.session_id,
        rpc_request_id: id, mcp_request_id: randomUUID(), mcp_invocation_id: randomUUID(), tool_name: params.name} : null;
      const result = method === "tools/list"
        ? { tools: await listTools(controller.signal) }
        : control ? mcpResult(await controlledCall(control, callContext, params.arguments || {}, async admission => {
          const answer = await callTool(params.name, {...params.arguments, _kujo: {invocationId: admission.ability_invocation_id, idempotencyKey: admission.idempotency_key}}, controller.signal, callContext.mcp_request_id);
          return answer.structuredContent;
        })) : await callTool(params.name, params.arguments || {}, controller.signal);
      if (control && method === "tools/call" && !result.structuredContent.ok) result.isError = true;
      return reply(id, result);
    } finally {
      inflight.delete(id);
    }
  }
  fail(id, -32601, control ? "method not found" : `method not found: ${method}`);
}

function acceptLine(line) {
  if (!line.trim()) return;
  if (control && Buffer.byteLength(line) > 8192) return fail(null, -32600, "controlled request exceeds limit");
  let request;
  try { request = JSON.parse(line); } catch { return fail(null, -32700, "parse error"); }
  if (control && (!request || typeof request !== "object" || Array.isArray(request) || request.jsonrpc !== "2.0" || typeof request.method !== "string" || (!request.method.startsWith("notifications/") && !idValid(request.id)))) return fail(null, -32600, "invalid controlled request");
  Promise.resolve(handle(request)).catch((error) => {
    if (control) { if (request.id !== undefined) reply(request.id, mcpResult({ok:false,outcome:"completion_uncertain",code:"mcp_transport_failed"}, true)); return; }
    const details = error?.body?.error?.code ? { code: error.body.error.code, status: error.status } : undefined;
    if (request.id !== undefined) reply(request.id, mcpResult({ ok: false, error: String(error.message || error), ...(details ? { details } : {}) }, true));
  });
}
if (!control) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  lines.on("line", acceptLine);
  return {close: () => lines.close()};
}
// Bound the incomplete line too; checking only readline's completed line is late.
let pendingBytes = Buffer.alloc(0), stopped = false;
process.stdin.on("data", chunk => {
  if (stopped) return;
  let rest = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  while (rest.length) {
    const newline = rest.indexOf(10), count = newline < 0 ? rest.length : newline;
    if (pendingBytes.length + count > 8192) { stopped = true; pendingBytes = Buffer.alloc(0); fail(null,-32600,"controlled request exceeds limit"); process.stdin.destroy(); return; }
    pendingBytes = Buffer.concat([pendingBytes,rest.subarray(0,count)]);
    if (newline < 0) return;
    try { acceptLine(new TextDecoder("utf-8",{fatal:true}).decode(pendingBytes)); }
    catch { fail(null,-32700,"invalid UTF-8 request"); }
    pendingBytes = Buffer.alloc(0); rest = rest.subarray(count+1);
  }
});
process.stdin.on("end", () => { if (pendingBytes.length) fail(null,-32700,"incomplete request"); });
return {close: () => {stopped=true;process.stdin.destroy();}};
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) startAbilityMcp();
