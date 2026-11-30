import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { AnalysisGate, createWorker, model, validateReport } from "./worker.mjs";
import { excerptDigest, redactApprovedText, selectApprovedExcerpts } from "../site/ai-approval.js";

const origin = "https://dryangban.github.io";
const code = "testing-access-000";
const notice = "RTEST00001:000";
const alternate = "RTEST00002:000";
const texts = ["제안서는 2027년 1월 11일 10시까지 제출해야 합니다."];
const sha256 = await excerptDigest(texts);
const permission = {
  geminiFree: true, attribution:"가상 발주기관, 시험용 공고문, 2026년",
  evidenceUrl:"https://www.g2b.go.kr/test-permission",
};
const source = {
  id:"d1", filename:"가상 공고문.pdf", sourceUrl:"https://www.g2b.go.kr/test-only.pdf", format:"pdf",
  sha256, segments:[{location:{page:2}, start:0, end:texts[0].length}], permission,
};
const registry = Object.fromEntries([notice, alternate].map((key) => [key, { documents:[source] }]));
const payload = key => ({ notice:key, documents:[{id:"d1", texts}] });
const fakeResult = {
  sections:[
    {id:"schedule",items:[{type:"required",summary:"제안서는 1월 11일 오전 10시까지 제출합니다.",basis:[{id:"d1-1",quote:texts[0]}]}]},
    {id:"budget",items:[{type:"required",summary:"근거 없는 금액",basis:[{id:"d1-1",quote:"예산은 100억 원이다"}]}]},
  ],
};
const upstream = () => Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify(fakeResult)}]}}]});

function sqlite() {
  const db = new DatabaseSync(":memory:");
  return {exec(query,...args) {
    const statement = db.prepare(query);
    if (!/^SELECT/i.test(query)) {
      statement.run(...args);
      return {toArray:()=>[]};
    }
    return {toArray:()=>statement.all(...args)};
  }};
}

function setup(mock = upstream, expectedExcerpts = [{id:"d1-1",text:texts[0],
  attribution:permission.attribution, permissionUrl:permission.evidenceUrl}], testRegistry = registry, indexFetch) {
  const sql = sqlite();
  let calls = 0;
  const env = { GEMINI_API_KEY:" fixture-only\r\n", DEMO_ACCESS_CODE:code, AI_FREE_TIER_CONFIRMED:"true" };
  const gate = new AnalysisGate({storage:{sql}}, env);
  const worker = createWorker(testRegistry, (url, init) => {
    calls++;
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent");
    assert.equal(init.headers["x-goog-api-key"], "fixture-only");
    const transmitted = JSON.parse(init.body);
    assert(!Object.hasOwn(transmitted,"tools"));
    assert(!Object.hasOwn(transmitted.generationConfig,"temperature"));
    const input = JSON.parse(transmitted.contents[0].parts[0].text);
    const isAutomatic = Boolean(indexFetch);
    assert.deepEqual(transmitted.generationConfig.thinkingConfig,{thinkingLevel:isAutomatic ? "LOW" : "MEDIUM"});
    assert.equal(transmitted.generationConfig.responseFormat.text.mimeType,"APPLICATION_JSON");
    assert.deepEqual(transmitted.generationConfig.responseFormat.text.schema.required,["sections"]);
    if (expectedExcerpts) assert.deepEqual(input.excerpts, expectedExcerpts);
    return mock(input.excerpts);
  },indexFetch);
  env.ANALYSIS_GATE = { idFromName: name => name, get: () => ({
    fetch: (url, options) => gate.fetch(new Request(url,options)),
  }) };
  async function post(value, options = {}) {
    return worker.fetch(new Request("https://worker/v1/analyze",{
      method:"POST",headers:{Origin:options.origin??origin,"Content-Type":"application/json",
        Authorization:options.authorization??"Bearer "+code},
      body:JSON.stringify(value),
    }), env);
  }
  return {env, worker, sql, post, calls: () => calls};
}

test("external origins, missing authentication, and unreviewed document content are rejected", async () => {
  const {post,calls} = setup();
  assert.equal((await post(payload(notice),{origin:"https://example.org"})).status,403);
  assert.equal((await post(payload(notice),{authorization:"Bearer wrong-code-00000"})).status,401);
  assert.equal((await post(payload("RTEST00003:000"))).status,404);
  assert.equal((await post({...payload(notice),companyProfile:"private data"})).status,400);
  assert.equal((await post({notice,documents:[{id:"d1",texts:["바뀐 문장입니다."]}]})).status,403);
  assert.equal((await post({notice,documents:[{id:"d1",texts:["가".repeat(70_000)]}]})).status,413);
  assert.equal(calls(),0);
});

test("valid analysis checks quotations, includes locations and reuses the result", async () => {
  const {post,calls} = setup();
  const response = await post(payload(notice));
  assert.equal(response.status,200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"),origin);
  const report = await response.json();
  assert.equal(report.mode,"live");
  assert.equal(report.model,model);
  assert.equal(report.partial,true);
  assert.equal(Object.keys(report.sections).length,14);
  assert.equal(report.discarded,1);
  assert.deepEqual(report.sections.budget,[]);
  assert.deepEqual(report.sections.schedule[0].basis[0].location,{page:2});
  assert.equal(report.sections.schedule[0].basis[0].attribution, permission.attribution);
  assert.equal(report.sections.schedule[0].basis[0].permissionUrl, permission.evidenceUrl);
  const later = await post(payload(notice));
  assert.equal((await later.json()).mode,"reused");
  assert.equal(calls(),1);
});

test("reviewed notices report the reason and sources without verified provider permission stay closed", async () => {
  const {worker,env,post,calls} = setup(upstream, null, {
    [notice]:{documents:[{...source, permission:{...permission, geminiFree:false}}]},
  });
  const cases = [
    ["R26BK01848449:000","attachment_terms_unverified"],
    ["R26BK01851786:000","license_scope_unverified"],
    [notice,"license_scope_unverified"],
    [alternate,"not_approved"],
  ];
  for (const [key,error] of cases) {
    const url = "https://worker/v1/approval?" + new URLSearchParams({ notice:key });
    const response = await worker.fetch(new Request(url,{headers:{Origin:origin}}),env);
    assert.equal(response.status,404);
    assert.deepEqual(await response.json(),{error});
    assert.equal((await post(payload(key))).status,404);
  }
  assert.equal(calls(),0);
});

test("the museum pilot exposes a reviewed summary and only sends registered facts on generation", async (t) => {
  t.mock.timers.enable({apis:["Date"],now:new Date("2026-11-25T20:00:00Z")});
  const key = "R26BK01852410:000";
  const {worker,env,post,calls} = setup((facts) => {
    assert.equal(facts.length,12);
    assert(facts.every(fact => Object.keys(fact).sort().join(",") === "factSection,id,text"));
    const date = facts.find(fact => fact.factSection === "schedule");
    assert.match(date.text,/2026-12-08 10:00/);
    return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify({
      sections:[{id:"schedule",items:[{type:"required",summary:date.text,basis:[{id:date.id,quote:date.text}]}]}],
    })}]}}]});
  },null);
  const approval = () => worker.fetch(new Request("https://worker/v1/approval?" + new URLSearchParams({notice:key}), {
    headers:{Origin:origin},
  }),env);
  const metadata = await (await approval()).json();
  assert.equal(metadata.report.mode,"verified");
  assert.equal(metadata.report.publicFacts,true);
  assert.equal(metadata.converted,true);
  assert.equal((await post({notice:key},{authorization:""})).status,401);
  assert.equal((await post({notice:key,documents:[{id:"d1",texts}]})).status,404);
  assert.equal(calls(),0);
  const result = await (await post({notice:key})).json();
  assert.equal(result.publicFacts,true);
  assert.match(result.sections.schedule[0].basis[0].originalUrl,/fileSeq=2/);
  assert.equal(calls(),1);
  t.mock.timers.setTime(Date.parse("2026-12-08T01:00:00Z"));
  assert.equal((await approval()).status,404);
  assert.equal((await post({notice:key})).status,404);
});

test("automatic requests accept typed facts from the current public index and reuse the generated report", async (t) => {
  t.mock.timers.enable({apis:["Date"],now:new Date("2026-11-25T20:00:00Z")});
  const key = "R26BK00000121:000";
  const pdf = "https://www.g2b.go.kr/test-auto.pdf";
  const original = "https://www.g2b.go.kr/test-auto.hwpx";
  const indexFetch = async url => {
    assert.match(url,/\/ai-index\/21\.json$/);
    return Response.json({collectedAt:new Date().toISOString(),notices:{[key]:[
      {sourceUrl:pdf,filename:"test-auto.pdf",format:"pdf",category:"공고문",documentLabel:"공고서(변환본)"},
      {sourceUrl:original,filename:"test-auto.hwpx",format:"hwpx",category:"공고문",documentLabel:"공고서"},
    ]}});
  };
  const modelReply = facts => {
    assert.deepEqual(facts,[{id:"fact-1",text:"입찰 마감(한국시간): 2026-12-08 10:00",factSection:"schedule"}]);
    return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify({
      sections:[{id:"schedule",items:[{type:"required",summary:"12월 8일 오전 10시까지 제출",basis:[{id:"fact-1",quote:facts[0].text}]}]}],
    })}]}}]});
  };
  const {worker,env,post,calls} = setup(modelReply,null,{},indexFetch);
  const approval = await worker.fetch(new Request("https://worker/v1/approval?public=1&notice="+key,{headers:{Origin:origin}}),env);
  assert.deepEqual(await approval.json(),{publicFacts:true,automatic:true});
  const payload = {notice:key,files:[[pdf,"success"],[original,"success"]],facts:[["bidDeadline","2026-12-08 10:00",0,[2]]]};
  assert.equal((await post({...payload,facts:[["bidDeadline","전화 010-0000-0000",0,[2]]]})).status,400);
  assert.equal((await post({...payload,files:[[original,"restricted"]],facts:[["bidDeadline","2026-12-08 10:00",0,[1,2]]]})).status,400);
  assert.equal((await post({...payload,files:[[pdf,"success"],[original,"restricted"]]})).status,403);
  assert.equal(calls(),0);
  const first = await (await post(payload)).json();
  assert.equal(first.mode,"live");
  assert.equal(first.automatic,true);
  assert.equal(first.sections.schedule[0].basis[0].originalUrl,original);
  assert.equal(first.coverage[1].used,false);
  assert.equal((await (await post(payload)).json()).mode,"reused");
  assert.equal(calls(),1);
});

test("browser redacts common contact patterns and reviewer-selected text before hashing", () => {
  const raw = "담당자: 가나다 · +82 (0)44-000-0000 · buyer @ example.test · 900101-1000000 · " +
    "기재자 나다라 · 마감은 2027-01-11이며 예산은 48,000,000원입니다.";
  const otherName = raw.indexOf("나다라");
  const segment = {location:{page:2},start:0,end:raw.length,redactions:[[otherName,otherName+3]]};
  const [redacted] = selectApprovedExcerpts([{page:2,text:raw}],[segment]);
  assert.equal(redacted, "담당자: [가림] · [가림] · [가림] · [가림] · 기재자 [가림] · " +
    "마감은 2027-01-11이며 예산은 48,000,000원입니다.");
  assert.equal(redactApprovedText(redacted),redacted);
  assert.throws(() => redactApprovedText(raw,[[0,3],[2,4]]),/version_mismatch/);
});

test("an exact hash match cannot override the server contact screen", async () => {
  const dirty = ["연락처는 010-0000-0000 입니다."];
  const dirtySource = {...source, sha256:await excerptDigest(dirty)};
  const {post,calls} = setup(upstream,null,{[notice]:{documents:[dirtySource]}});
  const response = await post({notice,documents:[{id:"d1",texts:dirty}]});
  assert.equal(response.status,403);
  assert.deepEqual(await response.json(),{error:"sensitive_input"});
  assert.equal(calls(),0);
});

test("the Worker adds CORS without modifying immutable proxy response headers", async () => {
  const {env,post} = setup();
  env.ANALYSIS_GATE.get = () => ({fetch: async () => Response.redirect("https://example.org/")});
  const response = await post(payload(notice));
  assert.equal(response.status,302);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"),origin);
  assert.equal(response.headers.get("Location"),"https://example.org/");
});

test("free-tier flag and global per-day, per-minute and concurrent quotas", async (t) => {
  t.mock.timers.enable({apis:["Date"],now:new Date("2026-11-25T20:00:00Z")});
  let start;
  let finish;
  const begun = new Promise(resolve => { start = resolve; });
  const pending = new Promise(resolve => { finish = resolve; });
  const {post,sql,env} = setup(() => { start(); return pending; });
  env.AI_FREE_TIER_CONFIRMED = "false";
  assert.equal((await post(payload(notice))).status,503);
  env.AI_FREE_TIER_CONFIRMED = "true";
  const first = post(payload(notice));
  await begun;
  assert.equal((await (await post(payload(alternate))).json()).error,"busy");
  finish(upstream());
  await first;
  sql.exec("INSERT INTO requests VALUES (?)", Date.now()-20_000);
  sql.exec("INSERT INTO requests VALUES (?)", Date.now()-12_000);
  const limited = await post(payload(alternate));
  assert.equal((await limited.json()).error,"minute_limit");
  assert.equal(limited.headers.get("Retry-After"),"40");
  const oldRequest = Date.now() - 300_000;
  for(let i=0;i<11;i++) sql.exec("INSERT INTO requests VALUES (?)",oldRequest-i);
  assert.equal((await (await post(payload(alternate))).json()).error,"daily_limit");
});

test("provider limit is surfaced and no fallback model is called", async () => {
  const {post,calls} = setup(() => new Response("upstream hidden",{status:429,headers:{"Retry-After":"120"}}));
  const response = await post(payload(notice));
  assert.equal(response.status,429);
  assert.deepEqual(await response.json(),{error:"gemini_limit"});
  assert.equal(response.headers.get("Retry-After"),"120");
  assert.equal((await (await post(payload(alternate))).json()).error,"gemini_limit");
  assert.equal(calls(),1);
});

test("confirmed qualifications are shown without trusting invented numbers and unchanged files reuse one generation", async () => {
  const key = "R26BK00000072:000";
  const url = "https://www.g2b.go.kr/public.pdf";
  const indexFetch = async () => Response.json({collectedAt:new Date().toISOString(),notices:{[key]:[
    {sourceUrl:url,filename:"public.pdf",format:"pdf",category:"공고문",documentLabel:"공고서"},
  ]}});
  const {post,calls} = setup(excerpts => {
    assert(excerpts.every(({text}) => !text.includes("public.pdf")));
    const [license,budget] = excerpts;
    assert.equal(license.forceType,"required");
    assert.match(license.text,/위탁급식영업 신고/);
    return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify({sections:[
      {id:"licenses",items:[{type:"information",summary:"선택 제출",basis:[{id:license.id,quote:license.text}]}]},
      {id:"budget",items:[{type:"information",summary:"8,000원",basis:[{id:budget.id,quote:budget.text}]}]},
    ]})}]}}]});
  },null,{},indexFetch);
  const payload = {notice:key,files:[[url,"success","a".repeat(64)]],facts:[
    ["licenseRequired","foodService",0,[2]],["budget",9000,0,[1]],
  ]};
  const report = await (await post(payload)).json();
  assert.equal(report.mode,"live");
  assert.equal(report.sections.licenses[0].structured,true);
  assert.equal(report.sections.licenses[0].type,"required");
  assert.deepEqual(report.sections.budget,[]);
  assert.equal((await (await post(payload)).json()).providerCalls,0);
  assert.equal(calls(),1);
  const changed = {...payload,files:[[url,"success","b".repeat(64)]]};
  assert.equal((await (await post(changed)).json()).providerCalls,1);
  assert.equal(calls(),2);
});

test("the confirmed project limit caps the app and resets on the Pacific day boundary", async (t) => {
  t.mock.timers.enable({apis:["Date"],now:new Date("2026-11-25T08:05:00Z")});
  const {post,sql,env,calls} = setup();
  env.GEMINI_FREE_RPD = "2";
  const yesterday = Date.parse("2026-11-25T07:59:00Z");
  for (let i=0;i<6;i++) sql.exec("INSERT INTO requests VALUES (?)",yesterday-i);
  assert.equal((await post(payload(notice))).status,200);
  assert.equal((await (await post(payload(alternate))).json()).error,"daily_limit");
  assert.equal(calls(),1);
});

test("the authenticated fictional report verifies its sources and reuses the same generation", async (t) => {
  t.mock.timers.enable({apis:["Date"],now:new Date("2026-11-25T20:00:00Z")});
  const reply = (excerpts) => {
    assert.equal(excerpts.length,6);
    assert.match(excerpts[0].text,/체험용 가상 공고/);
    const sections = [["scope",0],["eligibility",2],["documents",3],["schedule",4],["risks",5]].map(([id, i]) => {
      const quote = excerpts[i].text.split(". ")[0];
      return {id,items:[{type:"required", summary:quote, basis:[{id:excerpts[i].id, quote}]}]};
    });
    return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify({sections})}]}}]});
  };
  const {env,worker,post,calls,sql} = setup(reply, null);
  const check = (authorization, body) => worker.fetch(new Request("https://worker/v1/model-check", {
    method:"POST", headers:{Origin:origin, Authorization:authorization}, body,
  }), env);
  const bearer = "Bearer " + code;
  assert.equal((await check("")).status,401);
  assert.equal((await check(bearer,"아무 내용")).status,400);
  assert.equal(calls(),0);
  for (let i=0;i<12;i++) sql.exec("INSERT INTO requests VALUES (?)",Date.now()-300_000-i);
  assert.equal((await (await post(payload(notice))).json()).error,"daily_limit");
  // Workers can expose a zero-length POST body as a readable stream.
  const response = await check(bearer, "");
  assert.equal(response.status,200);
  const report = await response.json();
  assert.equal(report.model,"gemini-3.6-flash");
  assert.equal(report.synthetic,true);
  assert.equal(report.mode,"live");
  assert.match(report.sections.schedule[0].basis[0].quote,/2027년 1월 11일 오전 10시/);
  assert.deepEqual(await (await check(bearer)).json(), {...report,mode:"reused",providerCalls:0,modelMilliseconds:0});
  assert.equal(calls(),1);
});

test("verified excerpts longer than 18,000 characters stay bounded and are labeled partial", async () => {
  const longTexts = Array.from({length:6},() => "가".repeat(4_000));
  const lateCondition = "검수 승인 후에만 잔금 30%를 지급합니다.";
  longTexts[5] = "가".repeat(4_000 - lateCondition.length) + lateCondition;
  const sha256 = await excerptDigest(longTexts);
  const longSource = {...source,sha256,segments:longTexts.map((text,i) => ({location:{page:i+1},start:0,end:text.length}))};
  const {post,calls} = setup((excerpts) => {
    assert.equal(excerpts.reduce((count,item) => count + item.text.length,0),24_000);
    assert(excerpts.at(-1).text.endsWith(lateCondition));
    return upstream();
  },null,{[notice]:{documents:[longSource]}});
  const response = await post({notice,documents:[{id:"d1",texts:longTexts}]});
  assert.equal(response.status,200);
  assert.equal((await response.json()).partial,true);
  assert.equal(calls(),1);
});

test("browser uses the approved normalized text range and invalid evidence is removed", () => {
  assert.deepEqual(selectApprovedExcerpts([{page:2,text:"  "+texts[0]}],source.segments),texts);
  assert.throws(() => selectApprovedExcerpts([{page:3,text:texts[0]}],source.segments),/version_mismatch/);
  assert.deepEqual(validateReport(fakeResult,[]).sections.schedule,[]);
});
