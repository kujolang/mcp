const MAX_GATEWAY_RESPONSE_BYTES = 1_048_576;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function validateGateway(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("gateway must be an absolute URL");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))) {
    throw new Error("non-loopback gateways must use HTTPS");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("gateway URL must not contain credentials, query parameters, or a fragment");
  }
  return `${url.origin}${url.pathname}`.replace(/\/$/, "");
}

export async function readGatewayJson(response) {
  if (!response.body) return {};
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_GATEWAY_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error("gateway response exceeded 1 MiB");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const raw = new TextDecoder().decode(Buffer.concat(chunks, size));
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(`gateway returned non-JSON (${response.status})`);
  }
}
