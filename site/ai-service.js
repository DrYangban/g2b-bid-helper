import { publicGeminiPayload } from "./ai-facts.js?v=9";
import { excerptDigest, selectApprovedExcerpts } from "./ai-approval.js?v=6b3";
import { readApprovedAttachment } from "./requirement-analysis.js?v=12";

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

export function approvedReportSections(sections, excerpts) {
  const numbers = value=>value.replace(/(\d),(?=\d{3}\b)/gu,"$1").match(/\d+(?:\.\d+)?/gu) ?? [];
  return Object.fromEntries(Object.entries(sections ?? {}).map(([name,items])=>[name,
    items.filter(item=>typeof item.summary==="string" && item.basis?.length &&
      numbers(item.summary).every(number=>item.basis.some(ref=>typeof ref.quote==="string" && numbers(ref.quote).includes(number))) &&
      item.basis.every(ref=>excerpts.some(source=>ref.sourceUrl===source.url &&
        typeof ref.quote==="string" && ref.quote.length>=8 && source.text.includes(ref.quote) &&
        ["page","section","paragraph","line"].every(key=>ref.location?.[key]===source.location[key]))) )]));
}

export async function analyzeWorkflowAi(payload, signal) {
  if (!hasAiSession()) throw Error("access_required");
  const outbound = publicGeminiPayload(payload);
  const verified = await requestAi("/v1/approval?"+new URLSearchParams({notice:outbound.notice,public:"1"}),
    {signal:AbortSignal.any([signal,AbortSignal.timeout(8_000)])});
  if (verified.publicFacts && verified.report?.publicFacts) {
    return {...verified.report,mode:"verified",providerCalls:0};
  }
  try {
    if (verified.documents?.length) {
      const [noticeId,revision] = outbound.notice.split(":");
      const budget = {remaining:24*1024*1024};
      const readSignal = AbortSignal.any([signal,AbortSignal.timeout(40_000)]);
      const documents = [], excerpts = [];
      for (const doc of verified.documents) {
        try {
          const extracted = await readApprovedAttachment({noticeId,revision},doc,budget,readSignal);
          const texts = selectApprovedExcerpts(extracted.parts,doc.segments);
          if (await excerptDigest(texts) !== doc.sha256) continue;
          documents.push({id:doc.id,texts});
          excerpts.push(...doc.segments.map((segment,index)=>({location:segment.location,url:doc.sourceUrl,text:texts[index]})));
        } catch { signal.throwIfAborted(); }
      }
      if (!documents.length) throw Error("version_mismatch");
      const report = await postAi({notice:outbound.notice,documents},signal);
      return {...report,sections:approvedReportSections(report.sections,excerpts),approvedContext:true,partial:true};
    }
    if (!verified.automatic) throw Error("not_approved");
    if (!outbound.facts.length) throw Error("no_public_facts");
    const result = await postAi(outbound,signal);
    rememberPublicReport(payload,result);
    return result;
  } catch (error) {
    if (error.message === "access_required") clearAiSession();
    throw error;
  }
}
