import test from "node:test";
import assert from "node:assert/strict";
import { addVerifiedAi, documentChecklist, documentEvidence, evaluateEligibility, evaluateLogic, latestNotices,
  progressOf, publishedEvidence, revisionWarning } from "./site/bid-workflow.js";
import { browserOnlyFact, publicFact, publicGeminiPayload } from "./site/ai-facts.js";
import { createWorkspaceStore, kpiColumns, kpiRows } from "./site/bid-workspace-store.js";
import { demoCompanies } from "./site/demo-company-profiles.js";

const url = "https://www.g2b.go.kr/example.pdf";
const notice = {noticeId:"R26BK01863426",revision:"000","공고명":"경주분석 실시간 영상 운영",
  "입찰마감일":"2026-12-15 10:00:00","공고 상세 링크":"https://www.g2b.go.kr/link/PNPE027_01",
  conditions:{permittedRegions:["전국"]}};
const makeFacts = (...facts) => documentEvidence({facts:facts.map(([type,value])=>[type,value,0,[2]]),
  sources:[{sourceUrl:url,filename:"공고문.pdf"}],files:[[url,"success","confirmed-file"]]});
const rowsFor = (review,category) => review.rows.filter(row=>row.category === category);
const at = rows => rows.map(row=>row.status);

test("actual content-notice OR codes and production with seeded company",()=>{
  const evidence = makeFacts(["industryAlternative","video"],["directProduct","video"],["licenseRequired","g2b"]);
  const result = evaluateEligibility(notice,demoCompanies.content,evidence);
  assert.deepEqual(at(rowsFor(result,"industry")),["met"]);
  assert.deepEqual(at(rowsFor(result,"production")),["met"]);
  assert.deepEqual(at(rowsFor(result,"license")),["met"]);
  assert.deepEqual(at(rowsFor(result,"region")),["na"]);
  assert(result.counts.review > 0 && result.partial);
  assert.match(result.overall,/사람이 최종 판단/);
});

test("confirmed mismatch differs from missing inventory and expired documents",()=>{
  const evidence = makeFacts(["regionRequired","busan"],["industryRegistration","software1468"],["directProduct","maintenance"]);
  const regional = {...notice,conditions:{}};
  const mismatch = evaluateEligibility(regional,{region:"경기도",registrationCodes:"3230",inventoryConfirmed:"yes"},evidence);
  assert.deepEqual(at(rowsFor(mismatch,"region")),["unmet"]);
  assert.deepEqual(at(rowsFor(mismatch,"industry")),["unmet"]);
  assert.deepEqual(at(rowsFor(mismatch,"production")),["unmet"]);
  const absent = evaluateEligibility(regional,{},evidence);
  assert(!absent.counts.met && !absent.counts.unmet);
  const expired = evaluateEligibility(regional,{...demoCompanies.it,
    productionRecords:"8111189901 | 2025-01-01 | 2026-12-14"},evidence);
  assert.deepEqual(at(rowsFor(expired,"production")),["unmet"]);
  const undated = evaluateEligibility(regional,{...demoCompanies.it,productionRecords:"8111189901"},evidence);
  assert.deepEqual(at(rowsFor(undated,"production")),["review"]);
});

test("joint action, region conflict, evidence loss and conditional exceptions do not auto-approve",()=>{
  const evidence = makeFacts(["regionRequired","busan"],["joint","allowed"],["companyRequired","small"],["lateSmeProofDays",5]);
  const reviewed = evaluateEligibility(notice,{region:"경기도",companyType:"large",jointCapacity:"yes"},evidence);
  assert(rowsFor(reviewed,"region").every(row=>row.status === "review"));
  assert(rowsFor(reviewed,"company").every(row=>row.status === "review"));
  assert(rowsFor(reviewed,"joint").every(row=>row.status === "review"));
  const unknownLogic = evaluateLogic({mode:"all",children:[
    {test:"met"},{mode:"any",children:[{test:"unmet"},{test:"review"}]},
  ]}, node=>node.test);
  assert.equal(unknownLogic,"review");
});

test("only cited typed facts can corroborate an AI claim",()=>{
  const evidence = makeFacts(["industryAlternative","video"]);
  const quote = evidence.facts[0].text;
  const response = report=>addVerifiedAi(evidence,{mode:"reused",sections:{industry:[{summary:"untrusted",
    basis:[{sourceUrl:url,quote,location:{page:report}}]}]}});
  assert.equal(response(3).ai.verifiedFacts,0);
  assert.equal(response(2).ai.verifiedFacts,1);
  const legacy = publishedEvidence({fields:{licenses:{status:"conflict",findings:[{type:"licenseRequired",value:"g2b",at:[{doc:0,page:1}]}]}},
    documents:[{sourceUrl:url,filename:"공고문"}]});
  assert.equal(legacy.facts.length,0);
});

test("checklist labels documents and tasks, carries state forward and resets on source change",()=>{
  const evidence = makeFacts(["requiredDocument","proposal"],["document","seal"],["conditionalDocument","agent"],
    ["proposalDeadline","2026-12-15 10:00"],["proposalMethod","efiling"],["proposalCopies",3],["awardThreshold",85]);
  const one = documentChecklist(evidence);
  assert.equal(one.length,4);
  assert.equal(one[0].duty,"필수");
  assert.equal(one[0].method,"e-발주시스템 전자 제출");
  assert.equal(one[1].due,"");
  assert.equal(one[1].duty,"조건부");
  assert.equal(one[3].duty,"확인 업무");
  const edited = [...one,{id:"user:a",origin:"user",state:"na",title:"내가 추가"}];
  edited[0].state="done";
  edited[0].note="확인 완료";
  assert.equal(progressOf(edited),25);
  assert.equal(documentChecklist(evidence,edited)[0].state,"done");
  const moved = structuredClone(evidence);
  moved.facts[0].source.version="new-file";
  const regenerated = documentChecklist(moved,edited);
  assert.equal(regenerated[0].state,"todo");
  assert.equal(regenerated.at(-1).origin,"user");
});

test("revisions, cancellations and persisted progress survive reload without reusing old evidence",()=>{
  const saved = new Map();
  const memory = {getItem:key=>saved.get(key),setItem:(key,value)=>saved.set(key,value)};
  let now = Date.parse("2026-11-30T00:00:00Z");
  const workflow = createWorkspaceStore(memory,()=>now);
  workflow.update(notice,item=>{
    item.saved=true; item.evidence=makeFacts(["requiredDocument","proposal"]); item.evidenceAt=now;
    item.items=documentChecklist(item.evidence); item.items[0].state="done"; item.kpis={time:now,geminiCalls:0};
  });
  const afterReload = createWorkspaceStore(memory,()=>now);
  assert.equal(afterReload.saved().length,1);
  assert.equal(progressOf(afterReload.get(notice).items),100);
  assert.equal(kpiRows(afterReload.measured(),()=>now)[0].length,kpiColumns.length);
  const corrected = {...notice,revision:"001"};
  assert.match(revisionWarning(notice,latestNotices([notice,corrected]).get(notice.noticeId)),/정정공고 001차/);
  assert.match(revisionWarning(notice,{...corrected,noticeKind:"취소"}),/취소/);
  assert.equal(afterReload.get(corrected),undefined);
  now += 86_400_001;
  assert.equal(afterReload.currentEvidence(notice),undefined);
  const sameRevision = {...notice,"입찰마감일":"2026-12-16 10:00:00"};
  afterReload.update(sameRevision,()=>{});
  assert.equal(afterReload.get(sameRevision).items.length,0);
});

test("a separate price proposal never inherits the electronic bid deadline or method",()=>{
  const [item] = documentChecklist(makeFacts(["requiredDocument","priceProposal"],
    ["bidDeadline","2026-12-11 10:00"],["priceMethod","g2b"]));
  assert.equal(item.duty,"확인 업무");
  assert.equal(item.entryType,"task");
  assert.equal(item.due,"");
  assert.equal(item.method,"");
  assert.equal(item.sources.length,1);
});

test("independently sourced prices, channels and paper copies remain separate",()=>{
  const evidence = {...makeFacts(["bidDeadline","2026-12-11 10:00"]),details:[
    {kind:"document",name:"가격입찰서",phase:"입찰",duty:"필수",source:{url}},
    {kind:"document",name:"별도 가격제안서",phase:"입찰",duty:"필수",copies:1,source:{url}},
    {kind:"route",name:"전자입찰서",deadline:"2026-12-11 10:00",method:"나라장터 전자 제출",source:{url}},
    {kind:"route",name:"별도 가격제안서",deadline:"가격입찰 마감일 15:00",method:"인편 또는 우편",source:{url}},
  ]};
  const [electronic,sealed] = documentChecklist(evidence);
  assert.equal(electronic.due,"2026-12-11 10:00");
  assert.equal(sealed.due,"2026-12-11 15:00");
  assert.equal(sealed.method,"인편 또는 우편");
  assert.equal(sealed.copies,1);
});

test("approved excerpts require matching quotations, locations and numbers",async()=>{
  const {approvedReportSections} = await import("./site/ai-service.js");
  const text = "참가 서류는 원본 7부를 방문 제출한다.";
  const item = (summary,page) => ({summary,basis:[{quote:text,sourceUrl:url,location:{page}}]});
  const checked = approvedReportSections({documents:[item("원본 7부 방문",2),item("원본 9부",2),item("원본 7부",3)]},
    [{url,text,location:{page:2}}]);
  assert.deepEqual(checked.documents.map(x=>x.summary),["원본 7부 방문"]);
});

test("IT manufacturer proof and facility 85-point score remain local and do not become eligibility proofs",()=>{
  const evidence = makeFacts(["technicalSupportProof","manufacturer"],["awardThreshold",85]);
  const review = evaluateEligibility(notice,demoCompanies.it,evidence);
  assert(rowsFor(review,"support").some(row=>row.status === "review"));
  assert(rowsFor(review,"other").some(row=>row.text.includes("85점") && row.status === "review"));
  assert(evidence.facts.every(fact=>browserOnlyFact(fact.type)));
  assert(!browserOnlyFact("industryAlternative"));
  assert.equal(publicFact("technicalSupportProof","회사 담당자 전화"),undefined);
  assert.deepEqual(publicGeminiPayload({notice:"id",files:[],profile:{company:"local"},sources:[{filename:"local"}],
    facts:[["awardThreshold",85],["industryAlternative","video"],["companyPhone","local"]]}),
  {notice:"id",files:[],facts:[["industryAlternative","video"]]});
});

test("only distinct, comparable and timely case records count toward an explicit experience condition",()=>{
  const evidence = makeFacts(["experienceComparable",["건물 청소",2,2]]);
  const old = "건물 청소 | 2021-01-01 | 오래된 실적";
  const first = "건물 청소 | 2025-01-01 | 1번";
  const second = "건물 청소 | 2026-03-01 | 2번";
  const duplicate = evaluateEligibility(notice,{experienceRecords:[old,first,first].join("\n")},evidence);
  assert.deepEqual(at(rowsFor(duplicate,"record")),["review"]);
  const matched = evaluateEligibility(notice,{experienceRecords:[old,first,second].join("\n")},evidence);
  assert.deepEqual(at(rowsFor(matched,"record")),["met"]);
});
