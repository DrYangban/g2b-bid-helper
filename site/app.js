import { cellValue, noticeLink, saveCsv } from "./bid-ui.js";
import { mountRecommendations } from "./recommendation-view.js?v=12";
import { mountWorkspace } from "./bid-workspace-view.js?v=12";
import { mountAgentWorkflow } from "./agent-workflow-view.js?v=12";
import { attachmentButton } from "./attachment-view.js?v=5b1";
import { setAttachmentSnapshot } from "./attachment-source.js?v=5b1";
import { hasPublishedRequirements, requirementButton, setRequirementSnapshot } from "./requirement-view.js?v=12";
import { aiReportButton } from "./ai-report.js?v=12";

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
let matches = [];
let page = 0;

function noticeRow(notice) {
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
  const total = snapshot.notices.length;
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
    status.textContent = "이 기간에 등록된 용역 입찰공고가 없습니다.";
  } else if (!count) {
    status.textContent = "키워드에 맞는 공고가 없습니다. 검색어를 지우면 전체 공고를 볼 수 있습니다.";
  } else {
    status.textContent = "전체 " + numberFormat.format(total) + "건 중 " +
      numberFormat.format(count) + "건";
  }
}

function applySearch() {
  const terms = keywords.value.toLowerCase().split(/[,\s]+/).filter(Boolean);
  matches = snapshot.notices.filter((notice) => {
    if (!preprocessed.disabled && preprocessed.checked && !hasPublishedRequirements(notice)) return false;
    if (!terms.length) return true;
    const title = cellValue(notice, "공고명").toLowerCase();
    return terms.some((term) => title.includes(term));
  });
  page = 0;
  renderResults();
}

function downloadCsv() {
  const names = fields.map(([key]) => key);
  const filename = "나라장터_용역입찰공고_" + snapshot.collectedAt.slice(0, 10).replaceAll("-", "") + ".csv";
  saveCsv(filename, names, matches.map((notice) => names.map((key) => cellValue(notice, key))));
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
    document.querySelector("#stale").hidden = Date.now() - collected.getTime() <= 8 * 60 * 60 * 1000;
    keywords.disabled = data.notices.length === 0;
    applySearch();
    recommendations.setSnapshot(data);
  } catch {
    status.textContent = "공고를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.";
    recommendations.loadError();
  }
}

keywords.addEventListener("input", applySearch);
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
