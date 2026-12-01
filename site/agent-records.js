import { causes, roles } from "./agent-workflow.js?v=12";
import { participation } from "./bid-workflow.js?v=12";

export const issueStates = {pending:"미검토",reviewed:"확인 완료",waiting:"추가 자료 필요"};
const min = value => /^(?:\d{1,5})(?:[.]\d{1,2})?$/u.test(String(value)) ? Number(value) : null;
const clean = (value, limit) => typeof value === "string" ? value.trim().slice(0,limit) : "";

export function superviseRun(run, input, reviewedAt = Date.now()) {
  if (!run) return undefined;
  const issues = Object.fromEntries((run.issueIds ?? []).flatMap(id=>{
    const reviewer = input.issues?.[id];
    if (!reviewer || !Object.hasOwn(issueStates,reviewer.state) || reviewer.state === "pending") return [];
    return [[id,{state:reviewer.state,note:clean(reviewer.note,360)}]];
  }));
  const decision = Object.hasOwn(participation,input.decision) ? input.decision : "review";
  run.supervisor = {decision,done:input.done === true,reviewedAt,issues,feedback:clean(input.feedback,1600),
    manualMinutes:min(input.manualMinutes),assistedMinutes:min(input.assistedMinutes)};
  return run.supervisor;
}

export function recordAgentRun(work,notice,id,result,time,kind) {
  const run = {id,noticeId:notice.noticeId,revision:notice.revision,time,kind,logs:result.logs,
    elapsedMs:result.elapsedMs,retries:result.retries,unknown:result.unknown,reviewCount:result.reviewCount,
    modelCalls:result.modelCalls,modelReused:result.modelReused,modelMode:result.modelMode,modelError:result.modelError,
    localReuse:result.usedCache,documents:result.draft.checklist.filter(row=>row.entryType==="document").length,
    issueIds:result.draft.issues.map(issue=>issue.id),supervisor:undefined};
  work.agentRuns = [...(work.agentRuns ?? []),run].slice(-5);
  return run;
}

const keys = Object.keys(roles).filter(key=>key!=="human");
export const workflowColumns = ["측정 구분","공고번호","차수","실행 시각",...keys.map(key=>roles[key][0]+" ms"),
  "전체 자동 처리 ms","재검토 횟수","자격 중 확인 필요","회사 정보 부족","문서 분석 부족","복합 조건","증빙 필요",
  "Gemini 실제 호출 확인","Gemini 기존 결과 재사용","저장 근거 재사용","검출 서류","담당자 검토","최종 기록",
  "기존 수동 업무 분 (입력)","AI 활용 업무 분 (입력)"];
export const feedbackColumns = ["공고번호","차수","실행 시각","검토 완료","최종 기록","사용자 피드백","확인 항목 ID","확인 결과","확인 메모"];

export function workflowKpiRows(runs) {
  return runs.map(run=>[
    run.kind,run.noticeId,run.revision,new Date(run.time).toISOString(),...keys.map(key=>{
      const completed = run.logs.filter(entry=>entry.role === key && entry.state !== "running");
      if (!completed.length) return "";
      if (key === "manager") return completed.at(-1).ms;
      return Math.round(completed.reduce((total,entry)=>total+entry.ms,0)*100)/100;
    }),
    run.elapsedMs,run.retries,run.reviewCount,...Object.keys(causes).map(cause=>run.unknown[cause]),
    run.modelCalls === null ? "미확인" : run.modelCalls,run.modelReused ? "예" : "아니요",
    run.localReuse ? "예" : "아니요",run.documents,run.supervisor?.done ? "완료" : "검토 중",
    run.supervisor ? participation[run.supervisor.decision] : "",
    run.supervisor?.manualMinutes ?? "",run.supervisor?.assistedMinutes ?? "",
  ]);
}

export function workflowFeedbackRows(runs) {
  return runs.filter(run=>run.supervisor).flatMap(run=>{
    const review = run.supervisor;
    const standard = [run.noticeId,run.revision,new Date(run.time).toISOString(),review.done ? "완료" : "검토 중",
      participation[review.decision],review.feedback];
    const issues = Object.entries(review.issues);
    return issues.length ? issues.map(([id,item])=>[...standard,id,issueStates[item.state],item.note]) : [[...standard,"","",""]];
  });
}
