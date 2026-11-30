import test from "node:test";
import assert from "node:assert/strict";
import {runAgentWorkflow} from "./site/agent-workflow.js";
import {documentEvidence} from "./site/bid-workflow.js";
import {createWorkspaceStore} from "./site/bid-workspace-store.js";
import {feedbackColumns,recordAgentRun,superviseRun,workflowColumns,workflowFeedbackRows,workflowKpiRows} from "./site/agent-records.js";
import {demoCompanies} from "./site/demo-company-profiles.js";

const url = "https://www.g2b.go.kr/example.pdf";
const notice = {noticeId:"R26BK01863426",revision:"000","입찰마감일":"2026-12-15 10:00:00",
  "공고 상세 링크":"https://www.g2b.go.kr/link/PNPE027_01",conditions:{permittedRegions:["전국"]}};
const standardFacts = [["industryAlternative","video"],["directProduct","video"],["requiredDocument","proposal"],
  ["bidDeadline","2026-12-15 10:00"],["eligibilityRule","national"],["task","video"]];
function publicRead(facts = standardFacts, changes = {}) {
  return {notice:"R26BK01863426:000",facts:facts.map(([type,value,index=0])=>[type,value,index,[2]]),files:[[url,"success","a".repeat(64)]],
    sources:[{sourceUrl:url,filename:"공고문 PDF"}],coverage:{status:"processed",selected:1,omitted:0,
      documents:[{sourceUrl:url,filename:"공고문 PDF",status:"success",reason:null}]},...changes};
}
function mock(overrides = {}) {
  let now = 0;
  const calls = {read:0,gemini:0};
  return {calls,services:{clock:()=>now++,published:async()=>undefined,read:async()=>{calls.read++;return publicRead();},
    gemini:async()=>{calls.gemini++;return {mode:"live",providerCalls:1,sections:{}};},...overrides}};
}

test("normal workflow executes each role in order and uses a single requested model call",async()=>{
  const {calls,services}=mock();
  const run=await runAgentWorkflow({notice,profile:demoCompanies.content,useGemini:true},services);
  assert.deepEqual(run.logs.slice(0,4).map(entry=>entry.role),["manager","research","research","analysis"]);
  assert.equal(run.logs.at(-1).state,"review");
  assert.equal(run.draft.checklist.length,1);
  assert.equal(run.modelCalls,1);
  assert.equal(calls.gemini,1);
  assert.equal(run.retries,0);
  assert.equal(run.draft.eligibility.rows.find(row=>row.category==="industry").status,"met");
  assert.equal(Object.values(run.unknown).reduce((a,b)=>a+b,0),run.reviewCount);
  assert(run.elapsedMs>0);
});

test("partial document read distinguishes omission from confirmed mismatch and company information absent",async()=>{
  const failure={sourceUrl:"https://www.g2b.go.kr/scan.pdf",filename:"스캔 첨부",status:"failed",reason:"encrypted"};
  const data=publicRead(undefined,{coverage:{status:"partial",selected:2,omitted:1,documents:[failure]}});
  const {services}=mock({read:async()=>data});
  const mismatch=await runAgentWorkflow({notice,profile:{registrationCodes:"1468",inventoryConfirmed:"yes"}},services);
  assert(mismatch.draft.issues.some(issue=>issue.text.includes("미충족")));
  assert(mismatch.draft.issues.some(issue=>issue.text.includes("스캔 첨부")));
  assert.equal(mismatch.retries,0);
  const absent=await runAgentWorkflow({notice,profile:{}},services);
  assert(absent.unknown.company>0);
  assert.equal(absent.draft.eligibility.counts.unmet,0);
});

test("Critic requests one bounded reread for missing documents and older conflicting evidence",async()=>{
  const prior=documentEvidence(publicRead([["bidDeadline","2026-12-14 10:00"],["budget",1234]],
    {conflicts:["budget"]}));
  const {calls,services}=mock();
  const checked=await runAgentWorkflow({notice,profile:demoCompanies.content,cached:prior,useGemini:true},services);
  assert.equal(checked.retries,1);
  assert.equal(calls.read,1);
  assert.equal(calls.gemini,1);
  assert.equal(checked.draft.checklist.length,1);
  assert(!checked.draft.issues.some(issue=>issue.id==="deadline:api"));
  assert(checked.logs.some(entry=>entry.role==="manager" && /재확인/.test(entry.message)));
});

test("persistent conflicts remain escalated, zero submissions are never invented",async()=>{
  const read=async()=>publicRead([["bidDeadline","2026-12-14 10:00"],["budget",1000],["budget",2000],
    ["industryAlternative","video"],["industryRegistration","software1468"]],{conflicts:["proposalDeadline"]});
  const {services}=mock({read});
  const run=await runAgentWorkflow({notice,profile:{}},services);
  assert.deepEqual(run.draft.checklist,[]);
  for(const issue of ["deadline:api","conflict:budget","conflict:proposalDeadline","industry:group","documents:empty"]) {
    assert(run.draft.issues.some(item=>item.id===issue),issue);
  }
  assert.equal(run.retries,0);
});

test("transient errors retry once, and a provider limit falls back without a second Gemini attempt",async()=>{
  let reads=0;
  let requests=0;
  const {services}=mock({
    read:async()=>{reads++;if(reads===1) throw Error("download_timeout");return publicRead();},
    gemini:async()=>{requests++;throw Error("gemini_limit");},
  });
  const outcome=await runAgentWorkflow({notice,profile:demoCompanies.content,useGemini:true},services);
  assert.equal(reads,2);
  assert.equal(outcome.retries,1);
  assert.equal(requests,1);
  assert.equal(outcome.modelCalls,null);
  assert.equal(outcome.modelError,"gemini_limit");
  assert.equal(outcome.draft.checklist.length,1);
  assert(outcome.logs.some(entry=>entry.role==="research" && entry.state==="failed"));
  const repeated=await runAgentWorkflow({notice,profile:{}},{...services,read:async()=>{throw Error("download_timeout");}});
  assert.equal(repeated.retries,1);
  assert.equal(repeated.draft.checklist.length,0);
});

test("fresh same-version grounding and memory report are reused, unlinked model output is withheld",async()=>{
  const prior=documentEvidence(publicRead());
  const trusted=prior.facts[0];
  const {services,calls}=mock({cachedAi:()=>({mode:"reused",providerCalls:0,sections:{scope:[
    {summary:"근거 연결",basis:[{quote:trusted.text,sourceUrl:url,location:{page:2}}]},
    {summary:"근거 없는 텍스트",basis:[{quote:"근거 부족",sourceUrl:url,location:{page:2}}]},
  ]}})});
  const run=await runAgentWorkflow({notice,profile:demoCompanies.content,cached:prior,useGemini:true},services);
  assert.equal(calls.read,0);
  assert.equal(calls.gemini,0);
  assert.equal(run.modelCalls,0);
  assert(run.modelReused);
  assert.equal(run.draft.aiOverview.length,1);
  assert(run.draft.issues.some(issue=>issue.id==="model:unlinked"));
  const stale=await runAgentWorkflow({notice,profile:{},warning:"정정공고 001차",useGemini:true},services);
  assert.equal(stale.draft.issues[0].id,"revision");
  assert.equal(calls.gemini,0);
});

test("support proof and 85-point score stay manual review, and supervision survives reload in local records",async()=>{
  const {services}=mock({read:async()=>publicRead([...standardFacts,["technicalSupportProof","manufacturer"],["awardThreshold",85]])});
  const result=await runAgentWorkflow({notice,profile:demoCompanies.it},services);
  assert(result.draft.issues.some(issue=>issue.text.includes("기술지원")));
  assert(result.draft.issues.some(issue=>issue.text.includes("85점")));
  assert(result.draft.checklist.some(item=>item.duty==="확인 업무"));
  const map=new Map();
  const storage={getItem:key=>map.get(key),setItem:(key,value)=>map.set(key,value)};
  const store=createWorkspaceStore(storage);
  const issue=result.draft.issues[0].id;
  store.update(notice,record=>{
    const saved=recordAgentRun(record,notice,"id",result,Date.now(),"모의 시험");
    superviseRun(saved,{done:true,decision:"declined",manualMinutes:"",assistedMinutes:"5.25",
      feedback:"담당자가 통화로 재확인",issues:{[issue]:{state:"reviewed",note:"추가 증빙 필요"}}});
  });
  const runs=createWorkspaceStore(storage).agentRuns();
  assert(runs[0].supervisor.done);
  assert.equal(runs[0].supervisor.issues[issue].state,"reviewed");
  assert.equal(runs[0].supervisor.manualMinutes,null);
  assert.equal(runs[0].supervisor.assistedMinutes,5.25);
  assert.equal(workflowKpiRows(runs)[0].length,workflowColumns.length);
  assert.equal(workflowFeedbackRows(runs)[0].length,feedbackColumns.length);
});
