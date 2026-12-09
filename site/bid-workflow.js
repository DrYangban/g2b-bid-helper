import { businessRegions } from "./industry-catalog.js";
import { publicFact, factLocation } from "./ai-facts.js?v=9";
import { officialAttachmentUrl } from "./attachment-source.js?v=13";

export const categories = {
  region:"지역 제한", industry:"등록 업종", license:"필수 면허·자격", company:"기업 규모",
  production:"직접생산확인", record:"유사 사업 실적", personnel:"인력·경력",
  support:"기술지원·추가 증빙", joint:"공동수급·예외", other:"기타 필수 요건",
};
export const statuses = {met:"충족", unmet:"미충족", review:"확인 필요", na:"해당 없음"};
export const companyTypes = {micro:"소상공인", small:"소기업", medium:"중기업", large:"중견·대기업",
  nonprofit:"비영리기관", other:"기타"};
export const preparationStates = {todo:"미착수", doing:"진행 중", done:"완료", na:"해당 없음"};
export const participation = {review:"검토 중", planned:"참여 예정", declined:"미참여", ready:"준비 완료"};
export const profileExtraFields = ["companyType","registrationCodes","licenseRecords","productionRecords","certificateRecords",
  "experienceRecords","personnelRecords","capacity","jointCapacity","inventoryConfirmed"];

const codePattern = /^\d{4}$/u;
const productPattern = /^\d{10}$/u;
const locations = Object.keys({seoul:1,busan:1,daegu:1,incheon:1,gwangju:1,daejeon:1,ulsan:1,sejong:1,gyeonggi:1,
  gangwon:1,chungbuk:1,chungnam:1,jeonbuk:1,jeonnam:1,gyeongbuk:1,gyeongnam:1,jeju:1});
const regionLabels = Object.fromEntries(locations.map((key,index) => [key,businessRegions[index][0]]));
const industries = {software1468:["1468"],cleaning1162:["1162"],video:["3244","3230"]};
const products = {maintenance:"8111189901",cleaning:"7611150101",video:"8213160301"};
export const licenseNames = {foodService:"위탁급식영업 신고",buildingHygiene:"건물위생관리업 신고",
  infoComm:"정보통신공사업 등록",g2b:"나라장터 입찰참가자격 등록",software:"소프트웨어사업자 등록"};
export const roles = {cook:"조리종사원",manager:"총괄 관리자",technician:"기술 인력"};
const sizeProofs = {small:"소기업·소상공인 확인서",sme:"중소기업확인서",smeWide:"중기업·소기업·소상공인 확인서"};
const clean = value => typeof value === "string" ? value.normalize("NFC").trim() : "";
const compact = text => clean(text).replace(/[\s·ㆍ]/gu,"").toLowerCase();
const lines = text => clean(text).split(/\r?\n/u).map(line => line.split("|").map(clean)).filter(row => row[0]).slice(0,100);
const range = value => /^\d{1,3}$/u.test(value ?? "") ? Number(value) : null;

export function noticeKey(notice) {
  if (typeof notice?.noticeId !== "string" || !/^[A-Z0-9]{6,28}$/u.test(notice.noticeId) ||
      !/^\d{3}$/u.test(notice.revision ?? "")) return "";
  return notice.noticeId + ":" + notice.revision;
}

export function dateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value ?? "")) return "";
  const iso = Date.parse(value+"T00:00:00Z");
  return Number.isFinite(iso) && new Date(iso).toISOString().startsWith(value+"T") ? value : "";
}

export function dateTime(value) {
  const found = clean(value).match(/^(\d{4}-\d{2}-\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/u);
  return found && dateOnly(found[1]) ? found[1]+" "+found[2]+":"+found[3] : "";
}

export function noticeVersion(notice) {
  return JSON.stringify([noticeKey(notice), clean(notice["공고명"]),clean(notice.noticeKind),dateTime(notice["입찰마감일"]),
    clean(notice["추정가격(원)"]),notice.allocatedBudget ?? null,notice.conditions ?? {}]);
}

function regionValue(value) {
  const text = clean(value);
  return businessRegions.find(names => names.includes(text))?.[0] ?? "";
}

function credentialRecords(text) {
  return lines(text).map(([key,from,to]) => ({key:compact(key),from:dateOnly(from),to:dateOnly(to), permanent:to === "무기한"}));
}

export function normalizeCompany(profile = {}) {
  const originalCodes = clean(profile.registrationCodes).split(/[\s,;]+/u).filter(Boolean);
  const codes = originalCodes.filter(code => codePattern.test(code));
  const personnel = lines(profile.personnelRecords).map(([role,count,years]) =>
    ({role:Object.keys(roles).find(key => roles[key] === role),count:range(count),years:range(years)}));
  const certificates = credentialRecords(profile.certificateRecords);
  const licenses = credentialRecords(profile.licenseRecords);
  return {region:regionValue(profile.region),type:Object.hasOwn(companyTypes,profile.companyType) ? profile.companyType : "",
    codes:[...new Set(codes)],licenses,certificates,products:credentialRecords(profile.productionRecords)
      .filter(record => productPattern.test(record.key)),records:lines(profile.experienceRecords),personnel,
    joint:["yes","no"].includes(profile.jointCapacity) ? profile.jointCapacity : "",
    inventoryConfirmed:profile.inventoryConfirmed === "yes" && originalCodes.length === codes.length &&
      lines(profile.productionRecords).every(([code])=>productPattern.test(code))};
}

function source(url, label, location) {
  const safeUrl = officialAttachmentUrl(url);
  return safeUrl && typeof label === "string" ? {url:safeUrl,label:label.slice(0,250),location} : undefined;
}
const apiSource = notice => source(notice["공고 상세 링크"],"나라장터 공고·API 조건");

export function documentEvidence(result) {
  const facts = (result.facts ?? []).flatMap(([type,value,index,where]) => {
    const fact = publicFact(type,value);
    const document = result.sources?.[index];
    const location = factLocation(where);
    const basis = location && document && source(document.sourceUrl,document.filename,location);
    if (basis && result.files?.[index]?.[2]) basis.version = result.files[index][2];
    return fact && basis ? [{type,value,text:fact.text,source:basis}] : [];
  });
  const details = (result.details ?? []).flatMap(({doc,where,...item})=>{
    const file = result.sources?.[doc];
    const location = factLocation(where);
    const basis = location && file && source(file.sourceUrl,file.filename,location);
    return basis && ["document","qualification","route"].includes(item.kind) ? [{...item,source:basis}] : [];
  });
  return {kind:"document",partial:true,facts,details,detailVersion:result.detailVersion,
    files:result.files?.map(([url,state,digest])=>[url,state,digest ?? ""]) ?? [],
    coverage:result.coverage, conflicts:result.conflicts ?? []};
}

export function publishedEvidence(report) {
  const facts = Object.values(report?.fields ?? {}).filter(field=>field.status === "found").flatMap(field =>
    field.findings.flatMap(({type,value,at}) => {
      const fact = publicFact(type,value);
      const basis = at.flatMap(({doc,...location}) => {
        const file = report.documents[doc];
        const link = file && source(file.sourceUrl,file.filename,location);
        return link ? [link] : [];
      })[0];
      return fact && basis ? [{type,value,text:fact.text,source:basis}] : [];
    }));
  return {kind:"published",partial:true,facts,files:[],conflicts:[],
    coverage:report ? {status:report.status,omitted:report.omitted ?? 0,
      documents:(report.documents ?? []).map(({filename,sourceUrl,state})=>({filename,sourceUrl,status:state?.status ?? "partial",reason:state?.reason}))} : undefined};
}

export function addVerifiedAi(evidence, report) {
  const items = Object.values(report.sections ?? {}).flat();
  const sections = new Set();
  const facts = evidence.facts.map(fact => {
    const entry = items.find(item => item.basis?.some(ref => ref.sourceUrl === fact.source.url && ref.quote === fact.text &&
      ["page","section","paragraph","line"].every(key=>ref.location?.[key] === fact.source.location?.[key])));
    if (!entry) return fact;
    sections.add(fact.type);
    return {...fact,aiVerified:true};
  });
  return {...evidence,facts,ai:{mode:report.mode ?? "unknown",verifiedFacts:sections.size,partial:report.partial !== false}};
}

export function evaluateLogic(node, leaf) {
  if (node.test) return leaf(node);
  if (!["all","any"].includes(node.mode) || !node.children?.length) return "review";
  const values = node.children.map(child => evaluateLogic(child,leaf));
  if (node.mode === "all") return values.includes("unmet") ? "unmet" :
    values.every(value => value === "met" || value === "na") ? "met" : "review";
  return values.includes("met") ? "met" : values.every(value => value === "unmet") ? "unmet" : "review";
}

const check = (test, value) => ({test,value});
const any = (test, choices) => ({mode:"any",children:choices.map(value=>check(test,value))});
const unknown = check("manual","");

function conditionFor(fact) {
  const {type,value} = fact;
  switch (type) {
    case "regionRequired": return ["region",check("region",regionLabels[value])];
    case "industryRegistration": case "industryAlternative": return ["industry",any("code",industries[value] ?? [])];
    case "industryCode": return ["industry",unknown];
    case "licenseRequired":
      if (value === "direct") return ["production",unknown];
      if (value === "sme" || value === "small") return null;
      return ["license",check("license",licenseNames[value])];
    case "certificate": return ["license",unknown];
    case "companyRequired": return ["company",{mode:"all",children:[check("company",value),check("sizeProof",value)]}];
    case "directProduct": return ["production",check("product",products[value])];
    case "productCode": return ["production",unknown];
    case "experienceComparable": return ["record",check("experience",value)];
    case "experienceRequired": case "experienceCount": case "experienceYears": return ["record",unknown];
    case "roleMinimum": return ["personnel",check("staff",value)];
    case "roleExperience": return ["personnel",check("years",value)];
    case "technicalSupportProof": return ["support",unknown];
    case "joint": return ["joint",value === "prohibited" ? check("noJoint",value) : unknown];
    case "exceptionRule": case "lateSmeProofDays": return ["joint",unknown];
    case "eligibilityRule": case "qualification": case "awardThreshold": return ["other",unknown];
    default: return null;
  }
}

function credentialStatus(records, labels, deadline, complete) {
  const matching = records.filter(record => labels.some(label => compact(label) === record.key));
  if (!matching.length) return complete ? "unmet" : "review";
  if (!deadline) return "review";
  return evaluateLogic({mode:"any",children:matching.map(record=>check("date",record))}, ({value}) => {
    if (value.from && value.from > deadline || value.to && value.to < deadline) return "unmet";
    if (value.from && (value.permanent || value.to)) return "met";
    return "review";
  });
}

function compareLeaf(node, company, deadline) {
  const {test,value} = node;
  switch (test) {
    case "region": return !company.region || !value ? "review" : company.region === value ? "met" : "unmet";
    case "code": return company.codes.includes(value) ? "met" : company.inventoryConfirmed ? "unmet" : "review";
    case "license": return value ? credentialStatus([...company.licenses,...company.certificates],[value],deadline,company.inventoryConfirmed) : "review";
    case "product": return value ? credentialStatus(company.products,[value],deadline,company.inventoryConfirmed) : "review";
    case "sizeProof": return credentialStatus(company.certificates,[sizeProofs[value],
      ...(value === "smeWide" ? [sizeProofs.sme,sizeProofs.small] : [])],deadline,company.inventoryConfirmed);
    case "company":
      if (!company.type || ["other","nonprofit"].includes(company.type)) return "review";
      return (value === "small" ? ["small","micro"] : ["medium","small","micro"]).includes(company.type) ? "met" : "unmet";
    case "noJoint": return company.joint === "no" ? "na" : "review";
    case "experience": {
      if (!deadline) return "review";
      const [scope,years,count] = value;
      const limit = new Date(deadline+"T00:00:00Z");
      limit.setUTCFullYear(limit.getUTCFullYear()-years);
      const earliest = limit.toISOString().slice(0,10);
      const proofs = new Set(company.records.filter(([title,date,proof]) =>
        title === scope && proof && dateOnly(date) && date >= earliest && date <= deadline).map(row=>compact(row[2])));
      return proofs.size >= count ? "met" : "review";
    }
    case "staff": case "years": {
      const [role,number] = value;
      const matches = company.personnel.filter(item => item.role === role);
      if (matches.length !== 1) return "review";
      const current = matches[0][test === "staff" ? "count" : "years"];
      return current === null ? "review" : current >= number ? "met" : "unmet";
    }
    default: return "review";
  }
}

const companyView = {
  region: company => company.region,
  industry: company => company.codes.join(", "),
  company: company => companyTypes[company.type],
  license: company => [...company.licenses,...company.certificates].map(item=>item.key+(item.to ? " (~"+item.to+")" : "")).join(", "),
  production: company => company.products.map(item=>item.key+(item.to ? " (~"+item.to+")" : "")).join(", "),
  record: company => company.records.length ? "등록한 실적 "+company.records.length+"건" : "",
  personnel: company => company.personnel.filter(item=>item.role).map(item=>roles[item.role]+
    " "+(item.count === null ? "인원 미입력" : item.count+"명")+" · "+(item.years === null ? "경력 미입력" : item.years+"년")).join(", "),
  joint: company => company.joint === "yes" ? "공동수급 검토 가능" : company.joint === "no" ? "단독 참여만 검토" : "",
};

export function evaluateEligibility(notice, profile, evidence = {facts:[]}) {
  const company = normalizeCompany(profile);
  const rows = [];
  const api = notice.conditions ?? {};
  const apiBasis = apiSource(notice);
  const deadline = dateTime(notice["입찰마감일"]).slice(0,10) ||
    evidence.facts.find(fact=>fact.type === "bidDeadline")?.value.slice(0,10);
  const regionFacts = evidence.facts.filter(fact=>fact.type === "regionRequired");
  const nationwide = api.permittedRegions?.some(region=>clean(region) === "전국") && api.permittedRegions.length === 1;
  const parsedRegions = (api.permittedRegions ?? []).map(regionValue);
  const recognizedRegions = parsedRegions.length && parsedRegions.every(Boolean);
  const hasJoint = evidence.facts.some(fact=>fact.type === "joint" && fact.value === "allowed");
  const regionConflict = regionFacts.length > 1 || regionFacts.some(fact=>nationwide ||
    recognizedRegions && (parsedRegions.length !== 1 || !parsedRegions.includes(regionLabels[fact.value])));
  const add = (category, text, condition, basis, aiVerified = false, conflict = false) => {
    let final = conflict ? "review" : evaluateLogic(condition,node=>compareLeaf(node,company,deadline));
    if (condition.test === "noJoint") final = compareLeaf(condition,company,deadline);
    const exception = final === "unmet" && ((category === "company" && evidence.facts.some(fact=>fact.type === "lateSmeProofDays")) ||
        (["region","industry","production","license","personnel"].includes(category) && hasJoint && company.joint !== "no"));
    if (exception) final = "review";
    const reasons = {met:"구조화된 조건이 입력 정보와 일치합니다. 원문 기준일과 증빙을 최종 확인하세요.",
      unmet:"확인된 조건과 입력 정보가 일치하지 않습니다.",review:"조건의 적용 범위·증빙 또는 입력 정보를 더 확인해야 합니다.",
      na:"입력한 참여 방식에는 이 조건이 적용되지 않습니다."};
    const holding = companyView[category]?.(company);
    const cause = final !== "review" ? undefined : conflict || exception ? "complex" :
      condition.test === "manual" ? (text.includes("적용 여부가 확인되지") || !basis ? "document" :
        ["industry","region","joint"].includes(category) ? "complex" : "proof") :
      !holding && companyView[category] ? "company" : "proof";
    rows.push({category,text,status:final,holding:holding || "구조화된 보유 정보 없음",cause,
      reason:conflict ? "API와 문서의 범위가 다르거나 여러 조건의 연결을 확인해야 합니다." : reasons[final],
      source:basis,aiVerified});
  };
  const sizeDetails = (evidence.details ?? []).filter(item=>item.kind==="qualification" && item.name==="기업 규모 증빙");
  const sizeScopes = new Set(sizeDetails.map(item=>item.scope));
  const explicitWide = sizeScopes.has("wide");
  const sizeConflict = explicitWide && sizeScopes.has("small");
  const sizeTiming = sizeDetails.find(item=>item.condition);
  for (const fact of evidence.facts) {
    if (explicitWide && ["companyRequired","licenseRequired"].includes(fact.type) && fact.value==="small") continue;
    const mapped = conditionFor(fact);
    if (!mapped) continue;
    const [category,condition] = mapped;
    if (fact.type === "licenseRequired" && fact.value === "direct" &&
        evidence.facts.some(item=>item.type === "directProduct")) continue;
    if (["experienceRequired","experienceYears","experienceCount"].includes(fact.type) &&
        evidence.facts.some(item=>item.type === "experienceComparable")) continue;
    add(category,fact.text,condition,fact.source,fact.aiVerified,category === "region" && regionConflict);
  }
  if (explicitWide && (sizeConflict || !evidence.facts.some(fact=>fact.type==="companyRequired" && ["sme","smeWide"].includes(fact.value)))) {
    add("company",(sizeConflict ? "중소기업과 소기업 문구가 함께 표시됨" : "중소기업 범위의 기업 규모 증빙")+" · "+
      (sizeTiming?.condition || "적용 범위와 발급기한 원문 확인"),
      unknown,(sizeTiming ?? sizeDetails.find(item=>item.scope==="wide"))?.source);
  }
  for (const item of (evidence.details ?? []).filter(item=>item.kind==="qualification" && item.name==="업종 등록")) {
    if (rows.some(row=>row.category==="industry" && row.text.includes(item.code))) continue;
    add("industry","원문 등록 업종 "+item.code+" · "+item.condition,unknown,item.source);
  }
  if (api.permittedRegions?.length && (regionConflict || !regionFacts.length)) {
    if (nationwide && !regionConflict) rows.push({category:"region",text:"API 참가가능 지역 전국",status:"na",
      holding:company.region || "입력 없음",reason:"API에 전국으로 명시되어 있습니다. 별도 문서 조건이 있는지는 확인하세요.",source:apiBasis});
    else add("region","API 참가 가능 지역 "+api.permittedRegions.join(", "),
      recognizedRegions ? any("region",parsedRegions) : unknown,apiBasis,false,regionConflict || api.jointRegionRestricted);
  }
  if (api.licenses?.length) {
    for (const rule of api.licenses) {
      const label = [rule.name,rule.alternatives,rule.specialties].filter(Boolean).join(" / ");
      const singleCode = api.licenses.length === 1 && !rule.alternatives && !rule.specialties &&
        clean(rule.name).match(/^(\d{4})$|^[\p{L}\s]{2,60}\s*\((\d{4})\)$/u);
      if (label) add("industry","API 업종·면허 조건 · "+label,
        singleCode ? check("code",singleCode[1] || singleCode[2]) : unknown,apiBasis);
    }
  } else if (api.industryLimited === "N" && !rows.some(row=>row.category === "industry")) {
    rows.push({category:"industry",text:"API 업종 제한 없음",status:"na",holding:"해당 없음",
      reason:"API 업종 제한 표시 기준입니다. 별도 등록·면허는 원문에서 확인하세요.",source:apiBasis});
  }
  if (api.experienceCompetition) add("record","API 실적 경쟁 표시 · 인정 범위와 증빙 확인",unknown,apiBasis);
  if (api.jointRegionRestricted) add("joint","공동수급 구성원 지역 제한 적용",unknown,apiBasis);
  if (api.prequalification || api.designatedCompetition || api.participationRestricted) {
    add("other","API 참가 제한·지명 또는 입찰참가자격 사전심사 표시",unknown,apiBasis);
  }
  for (const [category,title] of Object.entries(categories)) {
    if (!rows.some(row=>row.category === category)) add(category,title+"의 적용 여부가 확인되지 않았습니다.",unknown,apiBasis);
  }
  const counts = Object.fromEntries(Object.keys(statuses).map(status=>[status,rows.filter(row=>row.status === status).length]));
  const canceled = /취소|삭제/u.test(notice.noticeKind ?? "");
  return {kind:"eligibility-review",rows,counts,canceled,partial:true,overall:canceled ? "취소 공고 · 참여 보류" :
    counts.unmet ? "미충족 조건 있음 · 최종 판단 보류" : "원문·증빙 확인 필요 · 사람이 최종 판단"};
}

const documentLabels = {requiredDocument:"필수",optionalDocument:"선택",conditionalDocument:"조건부"};

function uniqueFact(facts,type) {
  const found = facts.filter(fact=>fact.type === type);
  return new Set(found.map(fact=>fact.value)).size === 1 ? found[0] : undefined;
}

export function documentChecklist(evidence, existing = []) {
  const facts = evidence?.facts ?? [];
  const previous = new Map(existing.map(item=>[item.id,item]));
  const generated = new Map();
  for (const fact of facts) {
    const isTask = ["proposalCopies","submissionFormat","technicalSupportProof","awardThreshold"].includes(fact.type);
    if (!(isTask || Object.hasOwn(documentLabels,fact.type)) || !fact.source) continue;
    const id = "doc:"+fact.type+":"+fact.value;
    if (generated.has(id)) continue;
    const proposal = fact.value === "proposal" || ["proposalCopies","submissionFormat"].includes(fact.type);
    const price = fact.value === "priceProposal";
    // The shared evidence label covers both the electronic bid and a separate price proposal.
    const deadlineFact = proposal ? uniqueFact(facts,"proposalDeadline") : undefined;
    const channel = proposal ? uniqueFact(facts,"proposalMethod") : undefined;
    const title = isTask ? (fact.type === "technicalSupportProof" || fact.type === "awardThreshold" ? "원문 검토 · " : "")+fact.text :
      price ? "가격제안서·가격입찰서의 개별 제출 요건 확인" : fact.text.slice(fact.text.indexOf(": ")+2);
    const due = deadlineFact?.value ?? "";
    const method = channel?.text.split(": ").slice(1).join(": ") ?? "";
    const version = JSON.stringify([fact.source,due,method]);
    const old = previous.get(id);
    const duty = price || fact.type === "technicalSupportProof" || fact.type === "awardThreshold" ? "확인 업무" :
      isTask ? "필수" : documentLabels[fact.type];
    generated.set(id,{id,origin:"system",entryType:isTask || price ? "task" : "document",title,duty,due,method,state:old?.version === version ? old.state : "todo",
      note:old?.note ?? "", edits:old?.version === version ? old.edits : undefined,
      sources:[fact.source,deadlineFact?.source,channel?.source].filter(Boolean),version});
  }
  const details = evidence?.details ?? [];
  const routes = details.filter(item=>item.kind==="route");
  const detailed = new Map();
  for (const item of details.filter(item=>item.kind==="document")) {
    const id = "detail:"+item.phase+":"+item.name;
    const earlier = detailed.get(id);
    if (earlier && (earlier.duty !== item.duty || earlier.condition && item.condition && earlier.condition !== item.condition ||
        earlier.copies && item.copies && earlier.copies !== item.copies)) {
      detailed.set(id,{...earlier,duty:"확인 업무",condition:"제출 의무 또는 부수가 다른 원문 위치를 확인",copies:0,
        sources:[...earlier.sources,item.source]});
      continue;
    }
    if (!earlier || !earlier.copies && item.copies || !earlier.condition && item.condition) {
      detailed.set(id,{...earlier,...item,copies:item.copies || earlier?.copies,
        condition:item.condition || earlier?.condition,sources:[...(earlier?.sources ?? []),item.source]});
    }
  }
  for (const [id,item] of detailed) {
    const routeName = {"가격입찰서":"전자입찰서","심사용 인쇄본 제안서":"심사용 인쇄본",USB:"심사용 인쇄본"}[item.name] ?? item.name;
    const matching = item.phase==="입찰" ? routes.filter(route=>route.name===routeName) : [];
    const possible = key=>{
      const found = matching.filter(route=>route[key]);
      return found.some(route=>route.direct) ? found.filter(route=>route.direct) : found;
    };
    const confirmed = key=>{
      const found = possible(key);
      return new Set(found.map(route=>route[key])).size===1 ? found[0] : undefined;
    };
    const typedBid = uniqueFact(facts,"bidDeadline");
    const electronic = matching.length && routeName==="전자입찰서" ? typedBid : undefined;
    const deadline = confirmed("deadline"), channel = confirmed("method"), place = confirmed("place");
    const disputed = new Set(possible("deadline").map(route=>route.deadline)).size > 1;
    let due = disputed || electronic && deadline && electronic.value !== deadline.deadline ? "" :
      deadline?.deadline ?? electronic?.value ?? "";
    const sameDay = typedBid && due.match(/^가격입찰 마감일 (\d\d:\d\d)$/u);
    if (sameDay) due = typedBid.value.slice(0,10)+" "+sameDay[1];
    const method = channel?.method ?? "";
    const sources = [item.source, ...item.sources,deadline?.source,channel?.source,place?.source,
      electronic?.source,sameDay && typedBid.source].filter(Boolean)
      .filter((source,index,list)=>list.findIndex(value=>JSON.stringify(value)===JSON.stringify(source))===index);
    const version = JSON.stringify([sources,due,method,place?.place,item.copies,item.duty,item.condition]);
    const old = previous.get(id);
    generated.set(id,{id,origin:"system",entryType:"document",title:item.name,duty:item.duty,due,method,
      stage:item.phase,place:place?.place,condition:item.condition,copies:item.copies||undefined,state:old?.version===version ? old.state : "todo",
      note:old?.note ?? "",edits:old?.version===version ? old.edits : undefined,sources,version});
  }
  if (Array.from(detailed.values()).some(item=>["가격입찰서","별도 가격제안서"].includes(item.name))) {
    for (const [id,item] of generated) if (id.startsWith("doc:") && id.endsWith(":priceProposal") &&
        Array.from(detailed.values()).some(detail=>detail.name==="별도 가격제안서") &&
        Array.from(detailed.values()).some(detail=>detail.name==="가격입찰서")) generated.delete(id);
  }
  return [...generated.values(),...existing.filter(item=>item.origin === "user")];
}

export function progressOf(items = []) {
  const active = items.filter(item=>item.state !== "na");
  return active.length ? Math.round(active.filter(item=>item.state === "done").length / active.length * 100) : null;
}

export function latestNotices(notices) {
  const latest = new Map();
  for (const notice of notices) {
    if (!noticeKey(notice)) continue;
    const previous = latest.get(notice.noticeId);
    if (!previous || notice.revision > previous.revision ||
        notice.revision === previous.revision && /취소|삭제/u.test(notice.noticeKind ?? "")) latest.set(notice.noticeId,notice);
  }
  return latest;
}

export function revisionWarning(saved, latest) {
  if (!latest) return "최신 수집 범위 밖 · 정정·취소 여부를 나라장터에서 확인하세요.";
  if (/취소|삭제/u.test(latest.noticeKind ?? "")) return "최신 공고가 취소 또는 삭제됨 · 참여 보류";
  if (latest.closed) return "최신 차수 입찰 마감 · 저장한 검토 기록만 표시됩니다.";
  if (latest.revision > saved.revision) return "정정공고 "+latest.revision+"차 · 자격과 준비 항목 재확인 필요";
  if (noticeVersion(latest) !== noticeVersion(saved)) return "같은 차수의 공개 조건이 변경됨 · 재확인 필요";
  return "";
}
