import { addVerifiedAi, dateTime, documentChecklist, documentEvidence, evaluateEligibility, noticeKey,
  publishedEvidence } from "./bid-workflow.js?v=13";
import { publicFact } from "./ai-facts.js?v=9";

export const roles = {
  manager:["Manager","실행 조정 · 규칙"],research:["Research","공개 자료 확인 · 규칙"],
  analysis:["Analysis","사실 정리 및 선택적 Gemini"],eligibility:["Eligibility","회사 자격 비교 · 규칙"],
  critic:["Risk/Critic","근거·상충 확인 · 규칙"],draft:["Draft","보고서·목록 작성 · 규칙"],
  human:["Human Supervisor","담당자 확인 및 결정"],
};
export const stepLabels = {waiting:"대기",running:"실행 중",done:"완료",partial:"부분 완료",failed:"실패",review:"사용자 확인 필요"};
export const causes = {company:"회사 정보 부족",document:"문서 분석 부족",complex:"복합 조건",proof:"증빙 필요"};
const missing = () => ({kind:"api",partial:true,facts:[],files:[],conflicts:[]});
const deniedBeforeCall = new Set(["access_required","not_approved","license_scope_unverified","attachment_terms_unverified",
  "no_public_facts","no_public_files","public_index_unavailable","not_enabled","busy","minute_limit","daily_limit",
  "sensitive_input","version_mismatch","invalid_input","input_limit"]);
const knownErrors = new Set([...deniedBeforeCall,"gemini_limit","gemini_timeout","gemini_unavailable","gemini_request_rejected",
  "invalid_model_report","model_incomplete","service_unavailable","request_timeout","attachment_index_unavailable",
  "attachment_index_partial","attachment_metadata_missing","no_supported_attachments","attachment_download_failed","attachment_read_failed",
  "download_timeout","extraction_timeout","rules_timeout","rules_unavailable","cors_network","no_readable_files","restricted","encrypted"]);
const transient = new Set(["attachment_index_unavailable","download_timeout","extraction_timeout","rules_timeout",
  "attachment_download_failed","cors_network","http_error","service_unavailable"]);
const issueName = {budget:"사업금액",estimate:"추정가격",base:"기초금액",duration:"수행 기간",dateRange:"수행 기간",
  endDate:"종료일",proposalDeadline:"제안서 마감",bidDeadline:"입찰 마감",opening:"개찰",joint:"공동수급",subcontract:"하도급"};
const ms = value => Math.round(Math.max(0,value)*100)/100;
const result = (state,message,value,error) => ({state,message,value,error});
const safeError = (error, fallback) => knownErrors.has(error?.message) ? error.message : fallback;

function payloadFromEvidence(key,evidence) {
  const files = evidence.files;
  if (!files?.length) return undefined;
  const facts = evidence.facts.flatMap(fact=>{
    const [page,section,paragraph] = [fact.source?.location?.page,fact.source?.location?.section,fact.source?.location?.paragraph];
    const index = files.findIndex(([url])=>url === fact.source?.url);
    return index < 0 || !page && !paragraph ? [] : [[fact.type,fact.value,index,page ? [page] : [section ?? 0,paragraph]]];
  });
  return {notice:key,facts,files:files.map(([url,state,digest])=>digest ? [url,state,digest] : [url,state])};
}

export async function researchNotice(input, services, fresh = false) {
  if (input.warning) return result("review","최신 차수·취소 상태를 확인해야 합니다.",{evidence:missing(),source:"api",readError:null});
  if (!fresh && (input.cached?.facts.length || input.cached?.details?.length) &&
      (!input.preferDetails || input.cached.detailVersion)) {
    return result(input.cached.coverage?.status === "processed" && !input.cached.coverage.omitted ? "done" : "partial",
      "저장된 공고·차수의 근거 "+input.cached.facts.length+"개를 재사용했습니다.",
      {evidence:input.cached,source:"cache",payload:payloadFromEvidence(noticeKey(input.notice),input.cached)});
  }
  let fallback;
  if (!fresh) {
    const published = await services.published(input.notice).catch(()=>undefined);
    const evidence = publishedEvidence(published);
    if (evidence.facts.length) {
      fallback = result("partial","공개 사전 처리 근거 "+evidence.facts.length+"개를 불러왔습니다.",
        {evidence,source:"published"});
      if (!input.preferDetails) return fallback;
    }
  }
  try {
    const data = await services.read(input.notice,input.signal);
    const evidence = documentEvidence(data);
    const count = evidence.facts.length+(evidence.details?.length ?? 0);
    const complete = data.coverage?.status === "processed" && data.coverage?.omitted === 0 && count;
    const error = data.coverage?.error;
    if (!count && fallback) return {...fallback,value:{...fallback.value,readError:error}};
    return result(complete ? "done" : count ? "partial" : "failed",
      "첨부 "+(data.coverage?.selected ?? 0)+"건 처리 요청 · 구조화 근거 "+count+"개",
      {evidence,source:"fresh",payload:data,readError:error},error);
  } catch (error) {
    input.signal?.throwIfAborted();
    const key = safeError(error,"attachment_read_failed");
    if (fallback) return {...fallback,value:{...fallback.value,readError:key}};
    return result("failed","문서 읽기에 실패해 공개 API 자료를 다음 단계로 전달했습니다.",
      {evidence:missing(),source:"api",readError:key},key);
  }
}

export async function analyzeEvidence(input, research, services, allowProvider) {
  const evidence = research.evidence;
  const payload = research.payload;
  let report;
  let calls = 0;
  let mode = "rules";
  let error;
  if (!input.warning && payload && (payload.facts.length || input.useGemini)) {
    report = services.cachedAi?.(payload);
    if (!report && allowProvider && input.useGemini) {
      try {
        report = await services.gemini(payload,input.signal);
      } catch (failure) {
        input.signal?.throwIfAborted();
        error = safeError(failure,"gemini_unavailable");
        calls = deniedBeforeCall.has(error) ? 0 : null;
      }
    }
    if (report) {
      mode = report.mode ?? "model";
      calls = Number.isInteger(report.providerCalls) ? report.providerCalls : mode === "reused" || mode === "verified" ? 0 : null;
    }
  }
  const based = report ? addVerifiedAi(evidence,report) : evidence;
  const facts = based.facts.filter(fact=>fact.source && publicFact(fact.type,fact.value));
  const info = {evidence:based,report,calls,mode,error,
    overview:facts.filter(fact=>["scope","budget","schedule","period"].includes(publicFact(fact.type,fact.value)?.section))};
  return result(!facts.length || error ? "partial" : "done",
    (report ? mode === "reused" || mode === "verified" ? "기존 Gemini 보고서 재사용" : "Gemini 응답과 규칙 근거 연결" :
      "규칙으로 공개 사실 정리")+" · 유효 근거 "+facts.length+"개",info,error);
}

export function compareCompany(input, analysis) {
  const review = evaluateEligibility(input.notice,input.profile,analysis.evidence);
  return result(review.counts.review ? "review" : "done",
    "충족 "+review.counts.met+" · 미충족 "+review.counts.unmet+" · 확인 필요 "+review.counts.review,review);
}

export function critique(input,research,analysis,review) {
  const {facts,coverage,conflicts = []} = analysis.evidence;
  const issues = [];
  const category = Object.fromEntries(Object.keys(causes).map(cause=>[cause,0]));
  const add = (id,cause,text,source,severity="review")=>issues.push({id,cause,text,source,severity});
  if (input.warning) add("revision","complex",input.warning,undefined,"critical");
  for (const [index,row] of review.rows.entries()) {
    if (row.status === "review") {
      const cause = row.cause ?? (row.source ? "proof" : "document");
      category[cause]++;
      add("eligibility:"+index,cause,row.text,row.source);
    } else if (row.status === "unmet") {
      add("eligibility:"+index,"proof","미충족 · "+row.text,row.source,"critical");
    }
  }
  const excluded = coverage?.documents?.filter(doc=>doc.status !== "success") ?? [];
  for (const [index,item] of excluded.entries()) add("file:"+index,"document",
    "첨부 "+(item.status === "failed" ? "읽기 실패" : "일부 읽음")+" · "+item.filename,
    {url:item.sourceUrl,label:item.filename});
  if (analysis.evidence.partial || !coverage || coverage.omitted || !facts.length) {
    add("coverage","document",coverage?.omitted ? "처리 범위 밖 첨부 "+coverage.omitted+"건은 원문에서 확인하세요." :
      "첨부 전체와 표·이미지의 누락 여부를 확인해야 합니다.");
  }
  if (analysis.error) add("model","document","Gemini 응답을 검증할 수 없어 공개 사실만 사용했습니다.");
  let mayConflict = false;
  for (const type of Object.keys(issueName)) {
    const entries = facts.filter(fact=>fact.type === type);
    if (conflicts.includes(type) || new Set(entries.map(e=>JSON.stringify(e.value))).size > 1) {
      mayConflict = true;
      add("conflict:"+type,"complex",issueName[type]+" 값이 서로 달라 원문 우선순위를 확인하세요.",entries[0]?.source,"critical");
    }
  }
  const mainDeadline = dateTime(input.notice["입찰마감일"]);
  const documentDeadline = facts.find(fact=>fact.type === "bidDeadline");
  if (mainDeadline && documentDeadline && dateTime(documentDeadline.value) && dateTime(documentDeadline.value) !== mainDeadline) {
    mayConflict = true;
    add("deadline:api","complex","API와 첨부의 입찰 마감이 다릅니다.",documentDeadline.source,"critical");
  }
  if (facts.some(fact=>fact.type === "industryAlternative") &&
      facts.some(fact=>["industryRegistration","industryCode"].includes(fact.type))) {
    mayConflict = true;
    add("industry:group","complex","서로 다른 등록 업종 조건이 함께 있습니다. AND/OR와 적용 대상을 확인하세요.",
      facts.find(fact=>fact.type === "industryAlternative").source);
  }
  const details = analysis.evidence.details ?? [];
  const docs = facts.filter(fact=>["requiredDocument","optionalDocument","conditionalDocument"].includes(fact.type) && fact.source);
  const explicitDocs = details.filter(item=>item.kind==="document" && item.duty==="필수" && item.phase==="입찰");
  const routes = details.filter(item=>item.kind==="route");
  const reviewRoutes = Object.groupBy(routes,item=>item.name);
  for (const [name,entries] of Object.entries(reviewRoutes)) {
    if (["method","deadline"].some(key=>new Set(entries.map(item=>item[key]).filter(Boolean)).size>1)) {
      add("route:"+name,"complex",name+"의 제출 방법·기한이 여러 가지로 읽혔습니다. 적용 대상을 원문에서 확인하세요.",entries[0].source,"critical");
    }
  }
  const electronic = routes.find(item=>item.name==="전자입찰서" && item.deadline && documentDeadline?.value &&
    item.deadline!==documentDeadline.value);
  if (electronic) {
    mayConflict = true;
    add("route:electronic-conflict","complex","전자투찰 기한이 자료 안에서 다르게 읽혔습니다. 원문 시각을 확인하세요.",electronic.source,"critical");
  }
  const sizes = details.filter(item=>item.name==="기업 규모 증빙");
  if (new Set(sizes.map(item=>item.scope)).size>1) {
    add("size:scope","complex","중소기업과 소기업 문구가 함께 있어 참가 대상과 예외를 확인해야 합니다.",sizes[0].source,"critical");
  }
  const separate = routes.find(item=>["별도 가격제안서","심사용 인쇄본","기술제안서"].includes(item.name));
  if (separate) add("separate:submission","complex","전자입찰서와 별도 제출의 시각·방법·장소 및 인쇄본·USB 요건을 각각 확인하세요.",separate.source);
  if (!docs.length && !explicitDocs.length) add("documents:empty","document","확인된 제출서류가 0개입니다. 제출 의무를 원문에서 확인하세요.",undefined,"critical");
  else if (!explicitDocs.length && !docs.some(fact=>fact.type === "requiredDocument")) {
    add("documents:required","document","필수로 확인된 제출서류가 없습니다. 조건부 서류와 누락 여부를 확인하세요.");
  }
  const claims = Object.values(analysis.report?.sections ?? {}).flat();
  const linked = claim => analysis.report?.approvedContext || claim.basis?.length && claim.basis.every(ref=>facts.some(fact=>ref.sourceUrl === fact.source?.url &&
    ref.quote === fact.text && !conflicts.includes(fact.type) && !(fact.type==="bidDeadline" && issues.some(item=>item.id==="deadline:api")) &&
    ["page","section","paragraph","line"].every(part=>ref.location?.[part] === fact.source?.location?.[part])));
  const discarded = claims.filter(claim=>!linked(claim)).length;
  if (discarded) add("model:unlinked","document","구조화된 원문 근거와 대조하지 못한 AI 항목 "+discarded+"개를 종합 보고서에서 제외했습니다.");
  const appendixWeak = research.source === "cache" || research.source === "published";
  const explicitConditions = new Set(["regionRequired","industryRegistration","industryAlternative","licenseRequired","companyRequired","directProduct"]);
  const retryReason = !input.warning && (appendixWeak && (mayConflict || !docs.length || !facts.some(f=>explicitConditions.has(f.type))) ?
    "저장된 근거의 누락 또는 상충을 최신 공개 첨부로 재확인" :
    transient.has(research.readError) || excluded.some(doc=>transient.has(doc.reason)) ? "일시적 첨부 읽기 오류 재확인" : "");
  const critical = issues.filter(issue=>issue.severity === "critical");
  const reviewLater = issues.filter(issue=>issue.severity !== "critical");
  return result(issues.length ? "review" : "done", "주요 위험 "+critical.length+" · 담당자 확인 "+reviewLater.length,
    {issues:[...critical,...reviewLater],counts:category,retryReason,unbacked:discarded,verifiedClaims:claims.filter(linked)});
}

export function draftReview(input,analysis,eligibility,risk) {
  const checklist = documentChecklist(analysis.evidence,input.items);
  return result(risk.issues.length ? "partial" : "done","준비 항목 "+checklist.length+"개 · 근거와 담당자 검토를 포함했습니다.",
    {overview:analysis.overview,aiOverview:risk.verifiedClaims.filter(claim=>claim.summary).slice(0,12),
      localConditions:(analysis.evidence.details ?? []).filter(item=>item.kind!=="document"),
      eligibility,issues:risk.issues,checklist,sourceNotice:noticeKey(input.notice)});
}

export async function runAgentWorkflow(input,services) {
  if (!noticeKey(input.notice)) throw Error("invalid_notice");
  const clock = services.clock ?? (()=>performance.now());
  const started = clock();
  const logs = [];
  const stage = (role,state,attempt,message,elapsed=0,error) => {
    const entry = {role,state,attempt,message,ms:ms(elapsed),...(error ? {error} : {})};
    logs.push(entry);
    services.onStep?.(entry);
  };
  const execute = async (role,attempt,operation) => {
    input.signal?.throwIfAborted();
    stage(role,"running",attempt,"처리 중");
    const begin = clock();
    let done;
    try { done = await operation(); }
    catch {
      input.signal?.throwIfAborted();
      stage(role,"failed",attempt,"역할 처리 중 예상하지 못한 오류가 발생했습니다.",clock()-begin,"stage_failed");
      throw Error("stage_failed");
    }
    input.signal?.throwIfAborted();
    stage(role,done.state,attempt,done.message,clock()-begin,done.error);
    return done.value;
  };
  let retries = 0;
  let modelCalls = 0;
  let modelReused = false;
  let modelMode = "rules";
  let modelError;
  stage("manager","running",1,"공고번호·차수 확인 및 역할 실행 계획 준비");
  let research = await execute("research",1,()=>researchNotice(input,services));
  // Use Gemini once at most and only after document rechecks, so a retry cannot repeat a generation.
  let analysis = await execute("analysis",1,()=>analyzeEvidence(input,research,services,false));
  let eligibility = await execute("eligibility",1,()=>compareCompany(input,analysis));
  let risk = await execute("critic",1,()=>critique(input,research,analysis,eligibility));
  const followUp = risk.retryReason || (input.useGemini && !input.warning && !research.payload?.facts.length &&
    ["cache","published"].includes(research.source) ? "기존 근거를 원본에서 확인해 Gemini 전달 범위 검증" : "");
  if (followUp) {
    retries = 1;
    stage("manager","running",2,followUp+" · 최대 1회");
    const refreshed = await execute("research",2,()=>researchNotice(input,services,true));
    if (refreshed.evidence.facts.length || refreshed.evidence.details?.length) research = refreshed;
    else {
      const initial = research;
      research = {...initial,readError:refreshed.readError ?? "no_public_facts"};
    }
  }
  if (retries || input.useGemini && !analysis.report && !input.warning) {
    analysis = await execute("analysis",2,()=>analyzeEvidence(input,research,services,true));
    eligibility = await execute("eligibility",2,()=>compareCompany(input,analysis));
    risk = await execute("critic",2,()=>critique(input,research,analysis,eligibility));
  }
  if (retries && research.readError) {
    risk.issues.unshift({id:"recheck:failed",cause:"document",severity:"review",text:"공개 첨부를 한 번 다시 확인했으나 일부 근거를 확보하지 못했습니다."});
  }
  modelCalls = analysis.calls;
  modelReused = ["reused","verified"].includes(analysis.mode);
  modelMode = analysis.mode;
  modelError = analysis.error;
  const draft = await execute("draft",1,()=>draftReview(input,analysis,eligibility,risk));
  stage("manager",risk.issues.length ? "partial" : "done",retries+1,
    retries ? "한 번 재검토한 뒤 남은 항목을 담당자에게 전달" : "자동 단계 결과를 통합해 담당자에게 전달",clock()-started);
  stage("human","review",1,"담당자가 근거와 최종 참여 여부를 검토합니다.");
  return {draft,evidence:analysis.evidence,logs,retries,unknown:risk.counts,reviewCount:eligibility.counts.review,
    elapsedMs:ms(clock()-started),modelCalls,modelReused,modelMode,modelError,
    researchSource:research.source,usedCache:research.source === "cache" || research.source === "published" || modelReused};
}
