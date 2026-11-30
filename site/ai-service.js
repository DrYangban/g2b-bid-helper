import { publicGeminiPayload } from "./ai-facts.js?v=9";

const service = "https://g2b-bid-helper-ai.kupaksa.workers.dev";
const reportCache = new Map();
const cacheAge = 24 * 60 * 60 * 1_000;
let sessionCode;

export const hasAiSession = () => Boolean(sessionCode);
export function setAiSession(value) {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(value ?? "")) return false;
  sessionCode = value;
  return true;
}
export const clearAiSession = () => { sessionCode = undefined; };

export async function requestAi(path, options = {}) {
  let response, value;
  try {
    response = await fetch(service + path,{credentials:"omit",cache:"no-store",redirect:"error",referrerPolicy:"no-referrer",...options});
    value = await response.json();
  } catch {
    if (options.signal?.aborted) {
      if (options.signal.reason?.name === "TimeoutError") throw Error("request_timeout");
      options.signal.throwIfAborted();
    }
    throw Error("service_unavailable");
  }
  if (!response.ok) {
    const error = Error(value.error ?? "service_unavailable");
    error.retryAfter = Number(response.headers.get("Retry-After")) || 0;
    throw error;
  }
  return value;
}

export function postAi(payload, signal) {
  if (!sessionCode) throw Error("access_required");
  return requestAi("/v1/analyze",{
    method:"POST",signal:AbortSignal.any([signal,AbortSignal.timeout(64_000)]),
    headers:{"Content-Type":"application/json",Authorization:"Bearer "+sessionCode},
    body:JSON.stringify(payload),
  });
}

const cacheSignature = payload => JSON.stringify(publicGeminiPayload(payload));
export function rememberPublicReport(payload, report) {
  if (!payload?.files || !report?.publicFacts || !report.automatic) return;
  const signature = cacheSignature(payload);
  reportCache.set(signature,{report,expires:Date.now()+cacheAge});
  if (reportCache.size > 8) reportCache.delete(reportCache.keys().next().value);
}

export function memoryPublicReport(payload) {
  if (!payload?.files) return undefined;
  const signature = cacheSignature(payload);
  const entry = reportCache.get(signature);
  if (!entry || entry.expires <= Date.now()) {
    reportCache.delete(signature);
    return undefined;
  }
  return {...entry.report,mode:"reused",providerCalls:0,modelMilliseconds:0};
}

export async function analyzeWorkflowAi(payload, signal) {
  if (!hasAiSession()) throw Error("access_required");
  const outbound = publicGeminiPayload(payload);
  if (!outbound.facts.length) throw Error("no_public_facts");
  const verified = await requestAi("/v1/approval?"+new URLSearchParams({notice:outbound.notice,public:"1"}),
    {signal:AbortSignal.any([signal,AbortSignal.timeout(8_000)])});
  if (verified.publicFacts && verified.report?.publicFacts) {
    return {...verified.report,mode:"verified",providerCalls:0};
  }
  if (!verified.automatic) throw Error("not_approved");
  try {
    const result = await postAi(outbound,signal);
    rememberPublicReport(payload,result);
    return result;
  } catch (error) {
    if (error.message === "access_required") clearAiSession();
    throw error;
  }
}
