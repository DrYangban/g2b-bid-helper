import { koreaNoticeTime } from "./notice-search.js";
import { parseWon } from "./recommendation-engine.js?v=15";

const genericTerms = new Set(["용역", "사업", "업무", "공고", "입찰", "계약", "구매", "시행", "선정", "위탁"]);
const hangulGap = /(?<=\p{Script=Hangul}) (?=\p{Script=Hangul})/gu;
const hangul = /\p{Script=Hangul}/u;
const asciiWord = /[a-z0-9]/u;
const graphemes = new Intl.Segmenter("ko", { granularity: "grapheme" });
const spacing = value => value.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu," ");
const fold = value => spacing(value).replace(hangulGap, "");

export function parseSearch(input) {
  const groups = [];
  let group = new Set();
  for (const [token, phrase] of input.normalize("NFKC").replace(/[“”]/gu,'"').matchAll(/"([^"]*)"?|,|[^\s,"]+/gu)) {
    if (token === ",") {
      if (group.size) groups.push([...group]);
      group = new Set();
    } else {
      const term = fold(phrase ?? token);
      if (term) group.add(term);
    }
  }
  if (group.size) groups.push([...group]);
  return groups;
}

function occurrences(title, term, joins) {
  const result = [];
  for (let at = title.indexOf(term); at !== -1; at = title.indexOf(term, at + 1)) {
    const end = at + term.length;
    if (asciiWord.test(term[0]) && at > 0 && asciiWord.test(title[at - 1])) continue;
    if (asciiWord.test(term.at(-1)) && end < title.length && asciiWord.test(title[end])) continue;
    // Keep a short search word from being created by joining the ends of unrelated words.
    if (term.length === 2 && joins.has(at + 1) &&
        ((at > 0 && hangul.test(title[at - 1]) && !joins.has(at)) ||
         (end < title.length && hangul.test(title[end]) && !joins.has(end)))) continue;
    result.push({at, end});
  }
  return result;
}

function orderedGap(positions) {
  let smallest = Infinity;
  for (const first of positions[0]) {
    let end = first.end;
    let gap = 0;
    for (const next of positions.slice(1)) {
      const match = next.find(hit => hit.at >= end);
      if (!match) { gap = Infinity; break; }
      gap += match.at - end;
      end = match.end;
    }
    smallest = Math.min(smallest, gap);
  }
  return smallest;
}

function fullPhraseScore(title, full, joins) {
  if (title === full) return 50;
  let best = 0;
  for (const {at, end} of occurrences(title, full, joins)) {
    const startEdge = at === 0 || joins.has(at) || !/[\p{L}\p{N}]/u.test(title[at - 1]);
    const endEdge = end === title.length || joins.has(end) || !/[\p{L}\p{N}]/u.test(title[end]);
    best = Math.max(best, 24 + 4 * (Number(startEdge) + Number(endEdge)));
  }
  return best;
}

function matchTitle(title, joins, groups) {
  let score = 0;
  let matchedGroups = 0;
  const terms = new Set();
  for (const group of groups) {
    const positions = group.map(term => occurrences(title, term, joins));
    if (positions.some(hits => !hits.length)) continue;
    matchedGroups++;
    group.forEach(term => terms.add(term));
    const full = fold(group.join(" "));
    const weight = group.reduce((total, term) => total + (genericTerms.has(term) ? 2 : 10), 0);
    const exact = fullPhraseScore(title, full, joins);
    const gap = group.length > 1 ? orderedGap(positions) : Infinity;
    score = Math.max(score, weight + exact + (Number.isFinite(gap) ? 6 + 12 / (1 + gap) : 0));
  }
  return matchedGroups ? {score, matchedGroups, terms:[...terms]} : null;
}

export function prepareSearchEntries(notices) {
  return notices.map(notice => {
    const title = spacing(notice["공고명"] ?? "");
    const joins = new Set(Array.from(title.matchAll(hangulGap), (match, index) => match.index - index));
    return {
      notice, title: title.replace(hangulGap, ""), joins,
      registered: koreaNoticeTime(notice.registeredAt) ?? koreaNoticeTime(notice.publishedAt) ?? -Infinity,
      deadline: koreaNoticeTime(notice["입찰마감일"]) ?? Infinity,
      amount: parseWon(notice.allocatedBudget) || parseWon(notice["추정가격(원)"]) || 0n,
    };
  });
}

export function searchEntries(entries, groups, sort) {
  const matched = [];
  for (const entry of entries) {
    const match = groups.length ? matchTitle(entry.title, entry.joins, groups) : {score:0, matchedGroups:0, terms:[]};
    if (match) matched.push({...entry, ...match});
  }
  matched.sort((left, right) => {
    const latest = right.registered - left.registered || 0;
    if (sort === "deadline") return left.deadline - right.deadline || latest;
    if (sort === "amount" && left.amount !== right.amount) return left.amount > right.amount ? -1 : 1;
    if (sort === "relevance") return right.score - left.score || right.matchedGroups - left.matchedGroups || latest;
    return latest;
  });
  return matched;
}

export function highlightRanges(title, terms) {
  if (!terms.length) return [];
  // Fold the title while keeping source offsets, so marks can include original spacing and case.
  const characters = [];
  for (const {segment, index} of graphemes.segment(title)) {
    const normalized = segment.normalize("NFKC").toLowerCase();
    for (let i = 0; i < normalized.length; i++) {
      const char = normalized[i];
      if (/\s/u.test(char)) {
        if (!characters.length || characters.at(-1).char === " ") continue;
        characters.push({char:" ", start:index, end:index + segment.length});
      } else {
        characters.push({char, start:index, end:index + segment.length});
      }
    }
  }
  const unfolded = characters.map(item => item.char).join("").trimEnd();
  const gaps = new Set(Array.from(unfolded.matchAll(hangulGap), match => match.index));
  const offsets = characters.slice(0, unfolded.length).filter((_, index) => !gaps.has(index));
  const folded = unfolded.replace(hangulGap, "");
  const joins = new Set(Array.from(gaps, (gap, index) => gap - index));
  const ranges = terms.flatMap(term => occurrences(folded, term, joins).map(({at,end}) => [offsets[at].start, offsets[end - 1].end]));
  ranges.sort((left,right) => left[0] - right[0]);
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && last[1] >= range[0]) last[1] = Math.max(last[1],range[1]);
    else merged.push(range);
  }
  return merged;
}
