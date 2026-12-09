import test from "node:test";
import assert from "node:assert/strict";
import { bidParticipation } from "./site/bid-participation.js";
import { prepareNotices, rankNotices } from "./site/recommendation-engine.js";

const notice = (id, contractMethod, bidMethod, title = "정보시스템 유지보수", extra = {}) => ({
  noticeId: id, revision: "000", contractMethod, bidMethod, "공고명": title,
  "입찰마감일": "2026-12-15 17:00:00", ...extra,
});

test("classifies official modes and leaves ambiguous private contracts unresolved", () => {
  const cases = [
    [notice("A", "일반경쟁", "전자입찰"), "competitive", "conditional"],
    [notice("B", "제한경쟁", "전자입찰"), "limited", "conditional"],
    [notice("C", "지명경쟁", "전자입찰"), "designated", "restricted"],
    [notice("D", "수의계약", "전자입찰", "전산 유지보수 소액수의 견적제출 안내"), "smallQuote", "conditional"],
    [notice("E", "수의(총액)소액-견적입찰(2인 이상 견적 제출)", "전자입찰"), "smallQuote", "conditional"],
    [notice("F", "수의계약", "전자시담"), "negotiation", "restricted"],
    [notice("G", "수의계약", "전자시담(다자간)"), "multiNegotiation", "restricted"],
    [notice("H", "수의계약", "전자입찰", "수의계약 견적서 제출"), "quote", "conditional"],
    [notice("I", "수의계약", "전자입찰", "소액수의 시담 안내"), "direct", "unknown"],
    [notice("J", null, null, "[수의시담] 서버 유지보수"), "unknown", "unknown"],
    [notice("K", "수의계약", null), "direct", "unknown"],
    [notice("L", "수의계약", null, "단일 대상", {noticeKind:"다자간수의시담"}), "multiNegotiation", "restricted"],
  ];
  for (const [item, code, status] of cases) {
    assert.equal(bidParticipation(item).code, code, item.noticeId);
    assert.equal(bidParticipation(item).status, status, item.noticeId);
  }
});

test("a designated or negotiation notice cannot enter ranking despite keyword match or an older open revision", () => {
  const old = notice("D", "제한경쟁", "전자입찰");
  const inputs = [notice("A", "일반경쟁", "전자입찰"), notice("B", "제한경쟁", "전자입찰"),
    notice("C", "수의계약", "전자입찰", "정보시스템 유지보수 소액수의 견적제출"),
    old, {...old, revision:"001", contractMethod:"수의계약", bidMethod:"전자시담"},
    notice("E", "수의계약", "전자시담(다자간)"), notice("F", "지명경쟁", "전자입찰")];
  const profile = {industries: [], fields: [], keywords:"정보시스템"};
  const time = Date.parse("2026-12-09T12:00:00+09:00");
  for (const excludeClosed of [true, false]) {
    const ranked = rankNotices(prepareNotices(inputs), profile, {excludeClosed}, time);
    assert.deepEqual(ranked.map(item => item.notice.noticeId).sort(), ["A", "B", "C"]);
  }
});
