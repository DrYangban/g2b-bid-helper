import { cellValue, noticeLink, saveCsv } from "./bid-ui.js";
import { readBidPrice } from "./recommendation-engine.js";
import { analyzePublicNotice } from "./requirement-analysis.js?v=13";
import { getRequirementReview } from "./requirement-view.js?v=13";
import { analyzeWorkflowAi, hasAiSession, memoryPublicReport, setAiSession } from "./ai-service.js?v=13";
import { causes, roles, runAgentWorkflow, stepLabels } from "./agent-workflow.js?v=14";
import { categories, dateTime, noticeKey, participation, statuses } from "./bid-workflow.js?v=14";
import { feedbackColumns, issueStates, workflowColumns, workflowFeedbackRows, workflowKpiRows } from "./agent-records.js?v=14";

const byId = id=>document.getElementById(id);
function node(tag,text="",className="") {
  const item = document.createElement(tag);
  item.textContent = text;
  if (className) item.className = className;
  return item;
}
function action(label,handler) {
  const item = node("button",label,"attachment-button");
  item.type="button";
  item.addEventListener("click",handler);
  return item;
}
function select(label,options) {
  const line = node("label",label+" ");
  const field = node("select");
  for (const [value,text] of Object.entries(options)) {
    const option = node("option",text);
    option.value=value;
    field.append(option);
  }
  line.append(field);
  return [line,field];
}
function field(label,tag="input",limit=200) {
  const line=node("label",label+" ");
  const input=node(tag);
  input.maxLength=limit;
  line.append(input);
  return [line,input];
}
function origin(source) {
  if (!source) return node("span","원문 근거를 직접 확인하세요.");
  const where=source.location ?? {};
  const location=[where.page && where.page+"쪽",where.section && "구역 "+where.section,
    where.paragraph && "문단 "+where.paragraph,where.line && "줄 "+where.line].filter(Boolean).join(" · ");
  const label=source.label+(location ? " · "+location : "");
  return noticeLink(source.url,label) ?? node("span",label);
}
function disclosure(title,...items) {
  const details=node("details");
  details.append(node("summary",title),...items);
  return details;
}

const errorNames = {
  no_public_files:"대상 첨부 없음",attachment_index_unavailable:"첨부 목록 연결 불가",
  attachment_index_partial:"일부 조회 실패로 첨부 주소 미확인",attachment_metadata_missing:"공개 목록에 다운로드 주소 없음",
  no_supported_attachments:"자동으로 읽을 수 있는 공개 첨부 없음",attachment_download_failed:"첨부 다운로드 실패",
  attachment_read_failed:"다운로드한 문서 읽기 실패",gemini_unavailable:"Gemini 분석 응답 실패",gemini_timeout:"Gemini 응답 시간 초과",
  gemini_limit:"Gemini 무료 한도 응답",minute_limit:"분당 요청 제한",daily_limit:"일일 요청 제한",busy:"다른 분석 진행 중",
  access_required:"데모 접근 코드 확인",request_timeout:"응답 시간 초과",
  stage_failed:"역할 내부 오류",not_approved:"외부 전송 승인 근거 없음",version_mismatch:"첨부 버전 불일치",
};

export function mountAgentWorkflow(workspace) {
  const dialog=byId("agent-dialog");
  const body=byId("agent-body");
  const state=byId("agent-status");
  const modelForm=byId("agent-model-form");
  const modelCode=byId("agent-model-code");
  const modelCodeLabel=byId("agent-model-code-label");
  let active;
  let runController;
  let roleCards;

  const formatMs=amount=>amount.toLocaleString("ko-KR",{maximumFractionDigits:2})+" ms";
  const startingLog=()=>Object.fromEntries(Object.keys(roles).map(role=>{
    const item=node("li","","agent-role");
    const heading=node("strong",roles[role][0]);
    const status=node("p","대기");
    item.append(heading,node("p",roles[role][1],"form-note"),status);
    item.dataset.state="waiting";
    return [role,{item,status,total:0}];
  }));
  function showStep(entry) {
    const box=roleCards[entry.role];
    if (!box) return;
    if (entry.state !== "running") box.total+=entry.ms;
    const time=entry.state==="running" || entry.role==="human" ? "" : " · "+formatMs(box.total);
    box.item.dataset.state=entry.state;
    box.status.textContent=stepLabels[entry.state]+time+(entry.attempt>1 ? " · "+entry.attempt+"차" : "")+" · "+entry.message+
      (entry.error ? " · "+(errorNames[entry.error] ?? entry.error) : "");
  }

  function renderResult(notice,id,final,saved) {
    const {draft}=final;
    const modelLabel = final.modelMode==="live" ? "Gemini 응답 사용" : final.modelReused ? "Gemini 기존 결과 재사용" : "공개 사실 규칙 분석";
    const summary=node("section","","requirement-group");
    const original=noticeLink(cellValue(notice,"공고 상세 링크"),"나라장터 공고 원문");
    if (original) summary.append(original);
    const price=readBidPrice(notice);
    summary.append(node("h3","사업 개요와 일정"),
      node("p",modelLabel+" · Gemini 확인 호출 "+(final.modelCalls ?? "미확인")+"회"+(final.modelError ? " · "+(errorNames[final.modelError] ?? final.modelError) : "")),
      node("p","자동 처리 "+formatMs(final.elapsedMs)+" · 재검토 "+final.retries+"회","form-note"));
    const apiDeadline=dateTime(notice["입찰마감일"]);
    summary.append(node("p","공개 API 기준 · "+(price.value===null ? "금액 확인 필요" : price.label+" "+price.value.toLocaleString("ko-KR")+"원")+
      " · "+(apiDeadline ? "입찰 마감 "+apiDeadline : "입찰 마감 확인 필요")));
    for (const item of draft.overview) {
      const row=node("li",item.text+" · ");
      row.append(origin(item.source));
      summary.append(row);
    }
    if (!draft.overview.length) summary.append(node("p","문서에 근거한 사업·일정 항목을 확인해야 합니다."));
    if (draft.aiOverview.length) summary.append(disclosure("원문 근거를 확인한 AI 요약",
      ...draft.aiOverview.map(claim=>{
        const line=node("p",claim.summary+" · ");
        for (const ref of claim.basis ?? []) line.append(origin({url:ref.sourceUrl,label:ref.filename,location:ref.location})," ");
        return line;
      })));

    const supervisor=node("form","","requirement-group");
    supervisor.append(node("h3","위험과 담당자 확인"),
      node("p",Object.entries(causes).map(([key,label])=>label+" "+final.unknown[key]+"건").join(" · "),"form-note"),
      node("p",draft.eligibility.overall,"requirement-status"));
    const issues={};
    for (const issue of draft.issues) {
      const [statusLabel,statusField]=select("확인 상태",issueStates);
      const [memoLabel,memo]=field("확인 메모","input",360);
      issues[issue.id]={statusField,memo};
      const box=node("article","","requirement-field");
      box.append(node("h4",(issue.severity==="critical" ? "주요 위험 · " : "")+causes[issue.cause]),node("p",issue.text),
        origin(issue.source),disclosure("확인 조치 입력",statusLabel,memoLabel));
      supervisor.append(box);
    }
    const qualifications=disclosure("회사별 참가 자격 · 조건별 근거",
      ...draft.eligibility.rows.map(row=>{
        const line=node("p",categories[row.category]+" · "+statuses[row.status]+" · "+row.text+
          " · 보유 현황 "+row.holding+" · "+row.reason+" · ");
        line.append(origin(row.source));
        return line;
      }));
    const prep=node("section","","requirement-group");
    prep.append(node("h3","제출서류와 준비 체크리스트"));
    if (draft.localConditions?.length) prep.append(disclosure("원문에서 읽은 제출 경로와 추가 조건",
      ...draft.localConditions.map(item=>{
        const line=node("p",[item.name,item.method,item.deadline,item.place,item.code,item.condition].filter(Boolean).join(" · ")+" · ");
        line.append(origin(item.source));
        return line;
      })));
    for (const item of draft.checklist) {
      const line=node("p",item.title+" · "+item.duty+" · "+(item.due || "기한 확인 필요")+" · "+(item.method || "방법 확인 필요")+" · ");
      if (item.stage) line.append([item.stage,item.place,item.copies ? item.copies+(item.title==="USB" ? "매" : "부") : "",
        item.condition].filter(Boolean).join(" · ")+" · ");
      for (const source of item.sources ?? []) line.append(origin(source)," ");
      if (item.origin==="user") line.append("사용자 추가");
      prep.append(line);
    }
    if (!draft.checklist.length) prep.append(node("p","확인된 준비 항목이 없습니다. 원문을 검토하고 준비 업무를 추가하세요."));
    if (saved) prep.append(action("준비 상태 수정하기",()=>{
      dialog.close();
      document.dispatchEvent(new CustomEvent("bidmate-open-review",{detail:notice}));
    }));
    const [decisionLabel,decision]=select("담당자 최종 참여 결정",participation);
    decision.value="review";
    const [feedbackLabel,feedback]=field("오류·누락·개선 의견","textarea",1600);
    feedback.rows=3;
    const [manualLabel,manual]=field("기존 수동 업무시간 (분)","input",8);
    const [assistedLabel,assisted]=field("AI 활용 업무시간 (분)","input",8);
    manual.inputMode=assisted.inputMode="decimal";
    const confirm=node("label"," 담당자 검토를 완료했습니다");
    const done=node("input");
    done.type="checkbox";
    confirm.prepend(done);
    const save=node("button","담당자 검토 및 피드백 저장","primary");
    save.type="submit";
    const reviewFooter=node("section","","requirement-group agent-supervision");
    reviewFooter.append(node("h3","담당자 최종 검토"),
      node("p","최종 선택과 작성 내용은 이 브라우저에서 관리합니다. 업무시간은 실제로 확인한 경우 입력하세요.","form-note"),
      decisionLabel,confirm,manualLabel,assistedLabel,feedbackLabel,save);
    if (!saved) save.disabled=true;
    if (draft.issues.some(issue=>issue.id==="revision")) {
      decision.querySelector('[value="planned"]').disabled=true;
      decision.querySelector('[value="ready"]').disabled=true;
    }
    supervisor.append(qualifications,prep,reviewFooter);
    supervisor.addEventListener("submit",event=>{
      event.preventDefault();
      const entered=Object.fromEntries(Object.entries(issues).map(([key,data])=>
        [key,{state:data.statusField.value,note:data.memo.value}]));
      const success=workspace.saveSupervision(notice,id,{decision:decision.value,done:done.checked,issues:entered,
        feedback:feedback.value,manualMinutes:manual.value,assistedMinutes:assisted.value});
      state.textContent=success ? "담당자 검토와 피드백을 브라우저에 기록했습니다." : "브라우저 저장을 확인할 수 없습니다.";
      if (success && done.checked) showStep({role:"human",state:"done",attempt:1,ms:0,message:"담당자가 직접 검토 완료를 표시했습니다."});
      else if (success) showStep({role:"human",state:"review",attempt:1,ms:0,message:"임시 검토 기록 저장"});
      refreshExports();
    });
    const log=disclosure("실제 역할 실행 기록",...final.logs.filter(entry=>entry.state!=="running").map(entry=>
      node("p",roles[entry.role][0]+" · "+stepLabels[entry.state]+" · "+entry.attempt+"차 · "+formatMs(entry.ms)+" · "+entry.message)));
    body.replaceChildren(summary,supervisor,log);
  }

  async function start(notice,useGemini) {
    runController?.abort();
    const control=runController=new AbortController();
    const context=workspace.agentContext(notice);
    const id=crypto.randomUUID();
    roleCards=startingLog();
    byId("agent-roles").replaceChildren(...Object.values(roleCards).map(card=>card.item));
    body.replaceChildren();
    const current=()=>runController===control && dialog.open && !control.signal.aborted;
    state.textContent="종합 검토를 실행하고 있습니다.";
    modelForm.hidden=true;
    try {
      const final=await runAgentWorkflow({...context,notice,useGemini,preferDetails:true,signal:control.signal},{
        published:getRequirementReview,
        read:(notice,signal)=>analyzePublicNotice(notice,signal,()=>{},{includeEmpty:true}),
        cachedAi:memoryPublicReport,
        gemini:analyzeWorkflowAi,
        onStep:entry=>{if(current()) showStep(entry);},
      });
      if (!current()) return;
      const kind=context.profile.company?.startsWith("[가상]") ? "운영 실측 · 가상 회사" : "운영 실측";
      const saved=workspace.saveAgentResult(notice,id,final,kind);
      state.textContent=saved ? "종합 검토 결과를 준비했습니다. 아래 항목을 검토해 주세요." :
        "종합 검토 결과를 준비했습니다. 브라우저에 저장할 수 없습니다.";
      renderResult(notice,id,final,saved);
      refreshExports();
      modelCodeLabel.hidden=hasAiSession();
      modelForm.hidden=useGemini && !["access_required"].includes(final.modelError) || Boolean(context.warning);
    } catch {
      if (!current()) return;
      showStep({role:"manager",state:"failed",attempt:1,ms:0,message:"종합 검토를 끝내지 못했습니다."});
      state.textContent="종합 검토를 끝내지 못했습니다. 닫고 다시 실행하거나 개별 공고 기능을 이용하세요.";
    }
  }
  function open(notice) {
    active=notice;
    byId("agent-notice").textContent=cellValue(notice,"공고명");
    const profile=workspace.agentContext(notice).profile;
    byId("agent-profile").textContent="비교 프로필 · "+(profile.company || "회사명 미입력 · 현재 브라우저 회사 프로필");
    modelCode.value="";
    if (!dialog.open) dialog.showModal();
    void start(notice,false);
  }
  const refreshExports=()=>{
    byId("agent-kpi").disabled=workspace.agentRuns().length===0;
    byId("agent-feedback-csv").disabled=!workspace.agentRuns().some(run=>run.supervisor);
  };
  modelForm.addEventListener("submit",event=>{
    event.preventDefault();
    if (!active) return;
    if (!hasAiSession() && !setAiSession(modelCode.value)) {
      state.textContent="기존 데모 접근 코드를 입력해 주세요.";
      return;
    }
    modelCode.value="";
    void start(active,true);
  });
  byId("agent-close").addEventListener("click",()=>dialog.close());
  dialog.addEventListener("close",()=>{
    if (dialog.open) return;
    runController?.abort();
    active=undefined;
    modelCode.value="";
  });
  byId("agent-kpi").addEventListener("click",()=>saveCsv("BidMate_Workflow_KPI.csv",workflowColumns,workflowKpiRows(workspace.agentRuns())));
  byId("agent-feedback-csv").addEventListener("click",()=>saveCsv("BidMate_Workflow_Feedback.csv",feedbackColumns,workflowFeedbackRows(workspace.agentRuns())));
  byId("workspace-view-button").addEventListener("click",refreshExports);
  refreshExports();
  return notice=>{
    const button=action("AI 종합 입찰 검토",()=>open(notice));
    button.disabled=!noticeKey(notice);
    return button;
  };
}
