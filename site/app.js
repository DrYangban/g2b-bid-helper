import { cellValue, noticeLink, saveCsv } from "./bid-ui.js";
import { mountRecommendations } from "./recommendation-view.js?v=15";
import { mountWorkspace } from "./bid-workspace-view.js?v=14";
import { mountAgentWorkflow } from "./agent-workflow-view.js?v=14";
import { attachmentButton } from "./attachment-view.js?v=13";
import { setAttachmentSnapshot } from "./attachment-source.js?v=13";
import { hasPublishedRequirements, requirementButton, setRequirementSnapshot } from "./requirement-view.js?v=13";
import { aiReportButton } from "./ai-report.js?v=15";
import { inSearchPeriod } from "./notice-search.js";
import { bidParticipation } from "./bid-participation.js";
import { participationLabels } from "./participation-labels.js";
import { highlightRanges, parseSearch, prepareSearchEntries, searchEntries } from "./keyword-search.js";

const fields = [
  ["공고명", "title"],
  ["발주기관", "agency"],
  ["입찰마감일", "deadline"],
  ["추정가격(원)", "price"],
  ["공고 상세 링크", "detail"],
];
const pageSize = 25;
const numberFormat = new Intl.NumberFormat("ko-KR");
const koreaDateTime = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  dateStyle: "medium",
  timeStyle: "short",
  hourCycle: "h23",
});

const keywords = document.querySelector("#keywords");
const preprocessed = document.querySelector("#search-preprocessed");
const period = document.querySelector("#search-period");
const sort = document.querySelector("#search-sort");
const excludeRestricted = document.querySelector("#search-exclude-restricted");
const download = document.querySelector("#download");
const status = document.querySelector("#status");
const table = document.querySelector("#table-wrap");
const rows = document.querySelector("#rows");
const pagination = document.querySelector("#pagination");
const previous = document.querySelector("#previous");
const next = document.querySelector("#next");
const pageNumber = document.querySelector("#page-number");
let agentAction;
const recommendations = mountRecommendations(notice=>workspace.actions(notice),()=>workspace.renderSaved(),notice=>agentAction(notice));
const workspace = mountWorkspace(recommendations.getProfile,aiReportButton,notice=>agentAction?.(notice));
agentAction = mountAgentWorkflow(workspace);
workspace.renderSaved();

let snapshot;
let entries = [];
let matches = [];
let eligibleCount = 0;
let page = 0;
let hasQuery = false;

function noticeRow({notice, terms}) {
  const row = document.createElement("tr");
  for (const [key, column] of fields) {
    const cell = row.insertCell();
    cell.className = column;
    const value = cellValue(notice, key);
    if (column === "detail") {
      const link = noticeLink(value, "공고 보기");
      if (link) cell.append(link);
    } else if (column === "price") {
      cell.textContent = value.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    } else if (column === "deadline" && !value) {
      cell.textContent = "마감일 원문 확인";
    } else if (column === "title") {
      let offset = 0;
      for (const [start, end] of highlightRanges(value, terms)) {
        const mark = document.createElement("mark");
        mark.textContent = value.slice(start, end);
        cell.append(value.slice(offset, start), mark);
        offset = end;
      }
      cell.append(value.slice(offset), participationLabels(notice));
    } else {
      cell.textContent = value;
    }
  }
  const attachments = row.insertCell();
  attachments.className = "detail";
  const actions = document.createElement("div");
  actions.className = "notice-document-actions";
  actions.append(requirementButton(notice), aiReportButton(notice), workspace.actions(notice), agentAction(notice), attachmentButton(notice));
  attachments.append(actions);
  return row;
}

function renderResults() {
  const total = eligibleCount;
  const count = matches.length;
  const pageCount = Math.ceil(count / pageSize);
  table.hidden = count === 0;
  download.disabled = count === 0;
  pagination.hidden = pageCount < 2;
  rows.replaceChildren(...matches.slice(page * pageSize, (page + 1) * pageSize).map(noticeRow));
  previous.disabled = page === 0;
  next.disabled = page >= pageCount - 1;
  pageNumber.textContent = [page + 1, pageCount].join(" / ");

  if (!total) {
    status.textContent = "선택한 기간에 표시할 용역 입찰공고가 없습니다.";
  } else if (!count) {
    status.textContent = "조건에 맞는 공고가 없습니다. 검색어를 줄이거나 다른 검색어로 바꿔 보세요. 적용한 필터도 확인할 수 있습니다.";
  } else {
    status.textContent = "검색 대상 " + numberFormat.format(total) + "건 중 " +
      numberFormat.format(count) + "건";
  }
}

function applySearch() {
  if (!snapshot) return;
  const groups = parseSearch(keywords.value);
  if (hasQuery !== Boolean(groups.length)) {
    hasQuery = Boolean(groups.length);
    sort.value = hasQuery ? "relevance" : "latest";
  }
  const now = Date.now();
  const eligible = entries.filter(({notice}) => inSearchPeriod(notice, Number(period.value), now) &&
    (!excludeRestricted.checked || bidParticipation(notice).status !== "restricted"));
  eligibleCount = eligible.length;
  const candidates = preprocessed.checked && !preprocessed.disabled ?
    eligible.filter(({notice}) => hasPublishedRequirements(notice)) : eligible;
  matches = searchEntries(candidates, groups, sort.value);
  page = 0;
  renderResults();
}

function downloadCsv() {
  const names = fields.map(([key]) => key);
  const filename = "나라장터_용역입찰공고_" + snapshot.collectedAt.slice(0, 10).replaceAll("-", "") + ".csv";
  saveCsv(filename, names, matches.map(({notice}) => names.map((key) => cellValue(notice, key))));
}

async function loadNotices() {
  status.textContent = "공고를 불러오는 중입니다…";
  try {
    const response = await fetch("./data/bids.json", { cache: "no-cache" });
    if (response.status === 404) {
      status.textContent = "아직 게시된 공고 데이터가 없습니다. 첫 수집과 배포가 끝난 뒤 다시 확인해 주세요.";
      recommendations.loadError();
      return;
    }
    if (!response.ok) {
      throw new Error("공고 파일 응답 오류");
    }
    const data = await response.json();
    const dates = [data.window?.start, data.window?.end, data.collectedAt];
    if (
      !dates.every((value) => typeof value === "string" && Number.isFinite(Date.parse(value))) ||
      !Array.isArray(data.notices) ||
      data.notices.some((notice) => !notice || typeof notice !== "object" || Array.isArray(notice))
    ) {
      throw new Error("공고 파일 형식 오류");
    }

    const [start, end, collected] = dates.map((value) => new Date(value));
    entries = prepareSearchEntries(data.notices);
    snapshot = data;
    workspace.setSnapshot(data);
    setAttachmentSnapshot(data);
    void setRequirementSnapshot(data).then((available) => {
      if (snapshot !== data) return;
      preprocessed.disabled = !available;
      if (preprocessed.checked) applySearch();
      else renderResults();
      recommendations.updateRequirementIndex(available);
    });
    document.querySelector("#window").textContent = koreaDateTime.format(start) + " ~ " +
      koreaDateTime.format(end) + " (한국시간)";
    document.querySelector("#collected-at").textContent = koreaDateTime.format(collected);
    document.querySelector("#metadata").hidden = false;
    document.querySelector("#stale").hidden = Date.now() - end.getTime() <= 8 * 60 * 60 * 1000;
    keywords.disabled = data.notices.length === 0;
    period.disabled = false;
    sort.disabled = false;
    excludeRestricted.disabled = false;
    applySearch();
    recommendations.setSnapshot(data);
  } catch {
    status.textContent = "공고를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.";
    recommendations.loadError();
  }
}

keywords.addEventListener("input", applySearch);
period.addEventListener("change", applySearch);
sort.addEventListener("change", applySearch);
excludeRestricted.addEventListener("change", applySearch);
preprocessed.addEventListener("input", applySearch);
download.addEventListener("click", downloadCsv);
previous.addEventListener("click", () => {
  page -= 1;
  renderResults();
});
next.addEventListener("click", () => {
  page += 1;
  renderResults();
});

loadNotices();
