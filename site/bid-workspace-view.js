import { cellValue, noticeLink, saveCsv } from "./bid-ui.js";
import { readBidPrice, rankNotices, prepareNotices } from "./recommendation-engine.js";
import { getRequirementReview } from "./requirement-view.js?v=13";
import { analyzePublicNotice } from "./requirement-analysis.js?v=13";
import { addVerifiedAi, categories, dateTime, documentChecklist, documentEvidence, evaluateEligibility, latestNotices,
  noticeKey, noticeVersion, participation, preparationStates, progressOf, publishedEvidence, revisionWarning,
  statuses } from "./bid-workflow.js?v=14";
import { createWorkspaceStore, kpiColumns, kpiRows } from "./bid-workspace-store.js?v=12";
import { recordAgentRun, superviseRun } from "./agent-records.js?v=14";

const byId = id => document.getElementById(id);
const make = (tag,text = "",className = "") => {
  const item = document.createElement(tag);
  item.textContent = text;
  if (className) item.className = className;
  return item;
};

function button(text, action) {
  const item = make("button",text,"attachment-button");
  item.type = "button";
  item.addEventListener("click",action);
  return item;
}

function select(label, options, value, change) {
  const wrapper = make("label",label+" ");
  const input = make("select");
  for (const [key,name] of Object.entries(options)) {
    const option = make("option",name);
    option.value = key;
    input.append(option);
  }
  input.value = value;
  input.addEventListener("change",()=>change(input.value));
  wrapper.append(input);
  return wrapper;
}

function basisLink(ref) {
  if (!ref) return make("span","원문 출처 확인 필요");
  const at = ref.location ?? {};
  const where = [at.page && at.page+"쪽", at.section && "구역 "+at.section,
    at.paragraph && "문단 "+at.paragraph,at.line && "줄 "+at.line].filter(Boolean).join(" · ");
  const label = ref.label+(where ? " · "+where : "");
  return noticeLink(ref.url,label) ?? make("span",label);
}

const metricTime = () => performance.now();
const rounded = value => Math.round(value * 100) / 100;
const deadlineLabel = notice => dateTime(notice["입찰마감일"]) || "확인 필요";
const revisionLabel = record => record.notice.noticeId+" · "+record.notice.revision+"차";
const titleOf = notice => cellValue(notice,"공고명") || "제목 미제공";
function remaining(notice) {
  const deadline = dateTime(notice["입찰마감일"]);
  if (!deadline) return "남은 기간 확인 필요";
  const millis = Date.parse(deadline.replace(" ","T")+"+09:00") - Date.now();
  if (millis <= 0) return "마감";
  const days = Math.floor(millis/86_400_000);
  return days ? days+"일 이상 남음" : "24시간 미만 남음";
}

export function mountWorkspace(getProfile, aiAction, agentAction) {
  const storage = {getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value)};
  const store = createWorkspaceStore(storage);
  const dialog = byId("workspace-dialog");
  const status = byId("workspace-status");
  const body = byId("workspace-body");
  const results = byId("workspace-list");
  let latest = new Map();
  let hasSnapshot = false;
  let active;
  let activeJob;
  const profileTag = () => getProfile().auditVersion ?? "";
  const measurementKind = () => getProfile().company?.startsWith("[가상]") ?
    "운영 브라우저 측정 · 가상 회사" : "운영 브라우저 측정";
  const message = text => {
    const storageNote = store.storageFailed ? " 브라우저 저장 공간에 기록하지 못해 새로고침하면 변경 내용이 사라질 수 있습니다." : "";
    (dialog.open ? status : byId("workspace-message")).textContent = text+storageNote;
  };
  const outOfDate = notice => !hasSnapshot ? "" : revisionWarning(notice,latest.get(notice.noticeId));
  const freshReview = record => record?.review && record.review.profileTag === profileTag() &&
    (!record.review.documentBased || Boolean(store.currentEvidence(record.notice))) && !outOfDate(record.notice);

  function saveRecord(notice, change) {
    const record = store.update(notice, change);
    if (!record) message("저장 공간을 확보하려면 기존 관심 공고를 해제해 주세요.");
    return record;
  }

  function countRow(state, evidence, checkDuration, review, localReuse) {
    state.kpis = {...state.kpis, time:Date.now(),eligibilityMs:checkDuration,conditions:review.rows.length,
      ...review.counts,localReuse,kind:measurementKind(),geminiCalls:state.kpis.geminiCalls ?? 0};
    state.review = {counts:review.counts,overall:review.overall,profileTag:profileTag(),documentBased:evidence.facts.length > 0};
  }

  function updateChecklist(state,evidence) {
    const t = metricTime();
    state.items = documentChecklist(evidence,state.items);
    state.kpis = {...state.kpis,time:Date.now(),checklistMs:rounded(metricTime()-t),
      documents:state.items.filter(item=>item.origin === "system" && item.entryType === "document").length};
  }

  function compare(notice,evidence,localReuse) {
    const started = metricTime();
    const review = evaluateEligibility(notice,getProfile(),evidence);
    const duration = rounded(metricTime()-started);
    if (!outOfDate(notice)) saveRecord(notice,state=>countRow(state,evidence,duration,review,localReuse));
    return review;
  }

  function ingest(notice, evidence, report, timing) {
    saveRecord(notice,state=>{
      if (evidence?.facts.length) {
        const previous = state.evidence;
        const sameFiles = JSON.stringify(previous?.files) === JSON.stringify(evidence.files);
        const sameFacts = JSON.stringify(previous?.facts.map(({type,value,source})=>[type,value,source])) ===
          JSON.stringify(evidence.facts.map(({type,value,source})=>[type,value,source]));
        if (!(sameFiles && sameFacts)) {
          state.review = undefined;
          state.analysis = undefined;
          if (previous) state.decision = "review";
        }
        state.evidence = sameFiles && sameFacts && !report ? previous : evidence;
        state.evidenceAt = Date.now();
        if (state.items.some(item=>item.origin === "system") && !(sameFiles && sameFacts)) {
          updateChecklist(state,evidence);
        }
      }
      if (report) {
        state.analysis = {mode:report.mode ?? "기록됨",partial:report.partial !== false,
          verifiedFacts:evidence?.ai?.verifiedFacts ?? 0,time:Date.now()};
        const reuse = report.mode === "reused" || report.mode === "verified";
        const calls = Number.isSafeInteger(report.providerCalls) && report.providerCalls >= 0 ? report.providerCalls : reuse ? 0 : undefined;
        state.kpis = {...state.kpis,time:Date.now(),geminiReused:report.mode === "reused",
          geminiServerMs:timing?.server,geminiCalls:calls === undefined ? state.kpis.geminiCalls : (state.kpis.geminiCalls ?? 0)+calls};
      }
    });
    if (!byId("workspace-view").hidden) renderSaved();
  }

  const evidenceFor = notice => store.currentEvidence(notice) ?? {kind:"api",partial:true,facts:[],files:[]};

  function editItem(notice,id,edit) {
    return saveRecord(notice,record=>{
      const item = record.items.find(value=>value.id === id);
      if (item) edit(item,record);
    });
  }

  function itemEditor(notice, item, stale) {
    const card = make("article","","requirement-field");
    const edits = item.edits ?? {};
    card.append(make("h4",edits.title || item.title),
      make("p",(item.origin === "system" ? "시스템 추출" : "사용자 추가")+" · "+item.duty+
        (Object.keys(edits).length ? " · 사용자 수정 있음" : ""),"form-note"),
      make("p","제출 기한 "+((edits.due ?? item.due) || "확인 필요")+" · 제출 방법 "+((edits.method ?? item.method) || "확인 필요")));
    if (item.stage) card.append(make("p",[item.stage,item.place,item.copies ? item.copies+(item.title==="USB" ? "매" : "부") : "",
      item.condition].filter(Boolean).join(" · ")));
    for (const ref of item.sources ?? []) card.append(basisLink(ref), document.createElement("br"));
    if (item.origin === "user") card.append(make("p","사용자 작성 항목 · 원문과 대조해 주세요.","form-note"));
    const state = select("준비 상태",preparationStates,item.state,value=>{
      editItem(notice,item.id,row=>{row.state=value;});
      refreshProgress(notice);
    });
    state.querySelector("select").disabled = stale;
    card.append(state);
    const details = make("details");
    details.append(make("summary","담당자 메모 및 항목 수정"));
    const field = (label,value,property) => {
      const wrap = make("label",label+" ");
      const input = make(property === "note" ? "textarea" : "input");
      input.value = value ?? "";
      input.maxLength = property === "note" ? 1000 : 180;
      input.disabled = stale;
      input.addEventListener("input",()=>{
        editItem(notice,item.id,row=>{
          const next = input.value.trim();
          if (property === "note" || row.origin === "user") row[property] = next || (property === "title" ? row[property] : "");
          else {
            row.edits ??= {};
            if (!next || row[property] === next) delete row.edits[property];
            else row.edits[property] = next;
          }
        });
      });
      input.addEventListener("change",()=>message("변경을 저장했습니다. 수정한 제목·기한·방법은 화면을 다시 열면 반영됩니다."));
      wrap.append(input);
      return wrap;
    };
    details.append(field("담당자 메모",item.note,"note"),field("항목 이름",edits.title ?? item.title,"title"),
      field("제출 기한",edits.due ?? item.due,"due"),field("제출 방법",edits.method ?? item.method,"method"));
    if (item.origin === "user") {
      const duty = select("필수 여부",{필수:"필수",선택:"선택",조건부:"조건부",미정:"미정"},item.duty,value=>{
        editItem(notice,item.id,row=>{row.duty=value;});
      });
      duty.querySelector("select").disabled = stale;
      const remove = button("사용자 항목 삭제",()=>{
        editItem(notice,item.id,(_,record)=>{record.items=record.items.filter(row=>row.id !== item.id);});
        renderReview(notice,active.review);
      });
      remove.disabled=stale;
      details.append(duty,remove);
    }
    card.append(details);
    return card;
  }

  const progressText = items => {
    const current = progressOf(items);
    return current === null ? "준비 진행률 · 계산할 항목 없음" : "준비 진행률 · "+current+"%";
  };

  function refreshProgress(notice) {
    const progress = byId("workspace-progress");
    if (progress) progress.textContent=progressText(store.get(notice)?.items ?? []);
    renderSaved();
  }

  function renderReview(notice, review) {
    const record = store.get(notice);
    const warning = outOfDate(notice);
    const items = record?.items ?? [];
    const toolbar = make("div","","profile-actions");
    const star = button(record?.saved ? "관심 해제" : "관심 저장",()=>{
      saveRecord(notice,state=>{state.saved=!state.saved;});
      renderReview(notice,review);
      renderSaved();
      message(store.get(notice)?.saved ? "관심 공고에 저장했습니다." : "관심 목록에서 제외했습니다.");
    });
    const official = noticeLink(cellValue(notice,"공고 상세 링크"),"나라장터에서 원문 열기");
    const reread = button("공개 첨부 읽고 다시 비교",()=>void loadEvidence(notice,true));
    reread.disabled = Boolean(warning);
    toolbar.append(star,reread);
    if (official) toolbar.append(official);
    if (warning) toolbar.append(make("p",warning,"coverage-note"));
    const summary = make("section","","requirement-group");
    summary.append(make("h3","참가 자격 검토"),
      make("p",getProfile().company ? "비교 프로필 · "+getProfile().company : "맞춤 추천의 회사 프로필에 비교 정보를 입력할 수 있습니다."),
      make("p",warning || review.overall,"requirement-status"),
      make("p",Object.entries(statuses).map(([key,label])=>label+" "+review.counts[key]+"건").join(" · ")),
      make("p","공개 자료 일부를 대조했습니다. 자격의 최종 충족과 입찰 참여 결정은 원문과 증빙을 검토한 담당자가 판단합니다.","form-note"));
    if (getProfile().capacity) summary.append(make("p","입력한 수행 규모 상한 · "+getProfile().capacity+"원. 사업 수행 가능성은 담당자가 확인합니다.","form-note"));
    const findings = make("div","","workspace-findings");
    for (const row of review.rows) {
      const line = make("article","","requirement-field");
      line.append(make("h4",categories[row.category]+" · "+statuses[row.status]),
        make("p",row.text),make("p","보유 현황 · "+row.holding+" · "+row.reason,"form-note"),
        basisLink(row.source));
      if (row.aiVerified) line.append(make("p","AI 보고서에서도 같은 구조화 근거 확인","form-note"));
      findings.append(line);
    }
    const eligibility = make("details");
    eligibility.open=true;
    eligibility.append(make("summary","조건별 근거와 회사 보유 현황"),findings);
    summary.append(eligibility);
    const checklist = make("section","","requirement-group");
    const progress = make("p",progressText(items),"form-note");
    progress.id = "workspace-progress";
    const title = make("h3","입찰 준비 체크리스트");
    const generate = button("확인된 서류로 체크리스트 만들기",()=>{
      const evidence = evidenceFor(notice);
      const sources = evidence.facts.filter(fact=>["requiredDocument","optionalDocument","conditionalDocument"].includes(fact.type));
      saveRecord(notice,state=>updateChecklist(state,evidence));
      renderReview(notice,review);
      renderSaved();
      message(sources.length ? "확인된 제출서류와 준비 업무를 불러왔습니다. 마감과 제출 방법은 원문에서 확인하세요." :
        "필수·선택·조건부 제출서류가 확인되지 않았습니다. 원문을 검토하고 직접 추가할 수 있습니다.");
    });
    const add = button("준비 업무 직접 추가",()=>{
      saveRecord(notice,state=>{
        if (state.items.filter(item=>item.origin === "user").length >= 40) return;
        state.items.push({id:"user:"+crypto.randomUUID(),origin:"user",title:"새 준비 항목",
          duty:"미정",due:"",method:"",state:"todo",note:""});
      });
      renderReview(notice,review);
    });
    generate.disabled = Boolean(warning) || !store.currentEvidence(notice);
    add.disabled = Boolean(warning);
    checklist.append(title,progress,generate,add,
      make("p","진행률은 목록에서 해당 없음을 제외한 완료 비율입니다. 공고에 있는 제출서류 전체의 준비 상태는 원문을 확인하세요.","form-note"),
      ...items.map(item=>itemEditor(notice,item,Boolean(warning))));
    const decision = select("담당자 최종 선택",participation,record?.decision ?? "review",value=>{
      saveRecord(notice,state=>{state.decision=value;state.completed=value === "review" ? undefined : Date.now();});
      renderSaved();
    });
    decision.querySelector("select").disabled = Boolean(warning);
    checklist.append(decision);
    body.replaceChildren(toolbar,summary,checklist);
  }

  async function loadEvidence(notice, refresh) {
    activeJob?.abort();
    const controller = activeJob = new AbortController();
    const visible = () => dialog.open && active?.key === noticeKey(notice) && !controller.signal.aborted;
    if (outOfDate(notice)) return;
    if (!refresh && store.currentEvidence(notice)) return;
    if (!refresh) {
      const prior = await getRequirementReview(notice);
      if (!visible()) return;
      const published = publishedEvidence(prior);
      if (published.facts.length) {
        ingest(notice,published);
        active.review=compare(notice,published,true);
        renderReview(notice,active.review);
        message("기존 요건 분석을 재사용했습니다. 최신 첨부가 필요하면 다시 읽을 수 있습니다.");
        return;
      }
    }
    message("공개 첨부에서 참가 및 제출 조건을 읽는 중입니다.");
    try {
      const result = await analyzePublicNotice(notice,controller.signal,(phase,file)=>{
        if (!visible()) return;
        message(phase === "rules" ? "원문 근거를 구조화하고 있습니다." : file ? "공개 첨부 확인 중 · "+file : "공개 첨부 목록 확인 중");
      });
      if (!visible()) return;
      const evidence = documentEvidence(result);
      if (evidence.facts.length) ingest(notice,evidence);
      active.review = compare(notice,evidence,false);
      renderReview(notice,active.review);
      message("첨부에서 확인된 조건을 비교했습니다. Gemini 호출 없이 처리했습니다.");
    } catch {
      if (visible()) message("공개 첨부에서 확인할 수 있는 조건이 부족합니다. 원문을 열거나 첨부 읽기를 다시 시도할 수 있습니다.");
    }
  }

  function open(notice) {
    if (!noticeKey(notice)) return;
    activeJob?.abort();
    active = {key:noticeKey(notice),notice};
    byId("workspace-notice").textContent = titleOf(notice);
    if (!dialog.open) dialog.showModal();
    const evidence = evidenceFor(notice);
    active.review = compare(notice,evidence,evidence.kind !== "api");
    renderReview(notice,active.review);
    message(outOfDate(notice) || (evidence.kind === "api" ? "공개 API 조건을 먼저 표시했습니다." : "이 브라우저의 분석 근거를 재사용했습니다."));
    if (evidence.kind === "api") void loadEvidence(notice,false);
  }

  function actions(notice) {
    const control = button("우리 회사 참가 자격 확인",()=>open(notice));
    control.disabled = !noticeKey(notice);
    return control;
  }

  function renderSaved() {
    const cards = store.saved().map(record=>{
      const notice = record.notice;
      const warning = outOfDate(notice);
      const card = make("article","","recommendation-card workspace-saved");
      const {value,label} = readBidPrice(notice);
      const score = rankNotices(prepareNotices([notice]),getProfile(),{excludeClosed:false})[0]?.score;
      const progress = progressText(record.items);
      card.append(make("h3",titleOf(notice)),make("p",revisionLabel(record)+" · "+(cellValue(notice,"발주기관") || "발주기관 미제공")),
        make("p",(value === null ? "금액 확인 필요" : label+" "+value.toLocaleString("ko-KR")+"원")+" · 마감 "+deadlineLabel(notice)+" · "+remaining(notice)),
        make("p","추천 "+(score === undefined ? "비교할 추천 점수 없음" : score+"점")+" · "+progress),
        make("p","참가 자격 · "+(freshReview(record) ? record.review.overall :
          record.review ? "입력 또는 출처 조건 재검토 필요" : "검토 이력 없음")),
        make("p","AI 분석 · "+(record.analysis ? "보고서 열람 이력"+(record.analysis.partial ? " · 일부 범위" : "") : "열람 이력 없음")+
          " · 담당자 기록 "+participation[record.decision]));
      if (warning) card.append(make("p",warning,"coverage-note"));
      const buttons = make("div","","profile-actions");
      buttons.append(actions(notice));
      const workflowButton = agentAction(notice);
      if (workflowButton) buttons.append(workflowButton);
      if (!warning) buttons.append(aiAction(notice));
      const current = latest.get(notice.noticeId);
      if (current && !current.closed && current.revision > notice.revision) buttons.append(button("최신 차수 검토",()=>open(current)));
      buttons.append(button("관심 해제",()=>{
        saveRecord(notice,state=>{state.saved=false;});
        renderSaved();
        message("관심 목록에서 제외했습니다.");
      }));
      card.append(buttons);
      return card;
    });
    results.replaceChildren(...(cards.length ? cards : [make("p","아직 저장한 공고가 없습니다. 공고별 참가 자격 화면에서 관심 공고로 저장하세요.")]));
    byId("workspace-kpi").disabled = store.measured().length === 0;
  }

  byId("workspace-close").addEventListener("click",()=>dialog.close());
  dialog.addEventListener("close",()=>{
    if (dialog.open) return;
    activeJob?.abort();
    active = undefined;
    renderSaved();
  });
  byId("workspace-kpi").addEventListener("click",()=>saveCsv("BidMate_KPI.csv",kpiColumns,kpiRows(store.measured())));
  document.addEventListener("bidmate-open-review",event=>open(event.detail));
  document.addEventListener("bidmate-work-start",event=>saveRecord(event.detail,()=>{}));
  document.addEventListener("bidmate-document",({detail})=>ingest(detail.notice,documentEvidence(detail.payload)));
  document.addEventListener("bidmate-analysis",({detail})=>{
    const {notice,payload,report,timing} = detail;
    const base = payload ? documentEvidence(payload) : store.currentEvidence(notice);
    ingest(notice,base && addVerifiedAi(base,report),report,timing);
  });
  renderSaved();
  return {
    actions,renderSaved,
    setSnapshot(data){hasSnapshot=true;latest=latestNotices([...data.notices,...(data.noticeStates ?? [])]);renderSaved();},
    agentContext(notice) {
      const record = store.get(notice);
      return {cached:store.currentEvidence(notice),items:record?.version === noticeVersion(notice) ? record.items : [],
        warning:outOfDate(notice),profile:structuredClone(getProfile())};
    },
    saveAgentResult(notice,id,result,kind) {
      const evidence = result.evidence;
      const record = saveRecord(notice,state=>{
        if (!outOfDate(notice)) {
          const old = state.evidence;
          const changed = JSON.stringify(old?.files) !== JSON.stringify(evidence.files);
          if (evidence.facts.length) {
            if (changed && old) {
              state.analysis = undefined;
              state.decision = "review";
            }
            state.evidence = evidence;
            if (result.researchSource !== "cache" || !old || changed) state.evidenceAt = Date.now();
            state.items = result.draft.checklist;
          }
          state.review = {counts:result.draft.eligibility.counts,overall:result.draft.eligibility.overall,
            profileTag:profileTag(),documentBased:Boolean(evidence.facts.length)};
          if (result.modelMode !== "rules") state.analysis = {mode:result.modelMode,partial:true,time:Date.now()};
          const durations = role => result.logs.filter(event=>event.role===role && event.state!=="running")
            .reduce((total,event)=>total+event.ms,0);
          const counts = result.draft.eligibility.counts;
          state.kpis = {...state.kpis,time:Date.now(),kind:measurementKind(),eligibilityMs:rounded(durations("eligibility")),
            conditions:result.draft.eligibility.rows.length,...counts,checklistMs:rounded(durations("draft")),
            documents:result.draft.checklist.filter(item=>item.entryType==="document").length,
            localReuse:result.usedCache,geminiReused:result.modelReused,
            geminiCalls:result.modelCalls === null ? state.kpis.geminiCalls : (state.kpis.geminiCalls ?? 0)+result.modelCalls};
        }
        recordAgentRun(state,notice,id,result,Date.now(),kind);
      });
      renderSaved();
      return Boolean(record) && !store.storageFailed;
    },
    saveSupervision(notice,id,review) {
      const warning = outOfDate(notice);
      const record = saveRecord(notice,state=>{
        const run = state.agentRuns?.find(item=>item.id===id);
        const current = superviseRun(run,{...review,decision:warning && ["planned","ready"].includes(review.decision) ? "review" : review.decision});
        if (!current || warning) return;
        state.decision = current.decision;
        state.completed = current.done ? current.reviewedAt : undefined;
      });
      renderSaved();
      return Boolean(record?.agentRuns?.some(item=>item.id===id)) && !store.storageFailed;
    },
    agentRuns() {return store.agentRuns();},
  };
}
