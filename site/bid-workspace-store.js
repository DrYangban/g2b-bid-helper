import { noticeKey, noticeVersion } from "./bid-workflow.js?v=10";

const storageKey = "g2b-bid-helper:bid-workspace:v1";
const day = 86_400_000;
const limit = 60;

export function createWorkspaceStore(storage, now = () => Date.now()) {
  let entries;
  try {
    const parsed = JSON.parse(storage.getItem(storageKey));
    entries = Array.isArray(parsed) ? new Map(parsed.filter(([key,value])=> noticeKey(value?.notice) === key)) : new Map();
  } catch {
    entries = new Map();
  }
  let failed = false;
  const persist = () => {
    try {
      storage.setItem(storageKey,JSON.stringify([...entries]));
      failed = false;
    } catch {
      failed = true;
    }
  };
  const get = notice => entries.get(noticeKey(notice));
  function update(notice, modify) {
    const key = noticeKey(notice);
    if (!key) return undefined;
    const version = noticeVersion(notice);
    const previous = entries.get(key);
    const current = previous ? structuredClone(previous) : {saved:false,decision:"review",items:[],kpis:{},started:now()};
    if (previous && previous.version !== version) {
      current.review = undefined;
      current.evidence = undefined;
      current.analysis = undefined;
      current.items = current.items.filter(item=>item.origin === "user");
      current.kpis = {};
      current.completed = undefined;
      current.decision = "review";
    }
    current.notice = notice;
    current.version = version;
    modify(current);
    if (!previous && entries.size >= limit) {
      const reusable = [...entries.keys()].find(id=>!entries.get(id).saved);
      if (!reusable) return undefined;
      entries.delete(reusable);
    }
    entries.set(key,current);
    persist();
    return current;
  }
  return {
    get, update,
    currentEvidence(notice) {
      const record = get(notice);
      return record?.version === noticeVersion(notice) && record.evidence && now()-record.evidenceAt < day ?
        record.evidence : undefined;
    },
    saved() { return [...entries.values()].filter(item=>item.saved).reverse(); },
    measured() { return [...entries.values()].filter(item=>Object.keys(item.kpis ?? {}).length); },
    agentRuns() { return [...entries.values()].flatMap(item=>item.agentRuns ?? []); },
    get storageFailed() { return failed; },
  };
}

export const kpiColumns = ["측정 구분","공고번호","차수","최근 측정 시각","자격 비교 ms","비교 조건 수","충족","미충족",
  "확인 필요","해당 없음","체크리스트 생성 ms","시스템 추출 제출서류 수","Gemini 호출 횟수 (확인됨)",
  "Gemini 캐시 재사용","로컬 근거 재사용","전체 업무 경과 ms","경과 종료 여부"];

export function kpiRows(records, now = Date.now, kind = "운영 브라우저 측정") {
  return records.map(({notice,kpis,started,completed})=> [
    kpis.kind ?? kind,notice.noticeId,notice.revision,kpis.time ? new Date(kpis.time).toISOString() : "",
    kpis.eligibilityMs,kpis.conditions,kpis.met,kpis.unmet,kpis.review,kpis.na,kpis.checklistMs,kpis.documents,
    kpis.geminiCalls,kpis.geminiReused === undefined ? "" : kpis.geminiReused ? "예" : "아니요",
    kpis.localReuse === undefined ? "" : kpis.localReuse ? "예" : "아니요",
    started ? Math.max(0,(completed ?? now())-started) : "",completed ? "최종 선택 기록" : "진행 중",
  ]);
}
