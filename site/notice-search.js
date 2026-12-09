const koreaOffset = 9 * 3_600_000;
const day = 86_400_000;

export function koreaNoticeTime(value) {
  const match = typeof value === "string" && value.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)(\+09:00)?$/u);
  if (!match) return null;
  const [, date, clock] = match;
  const time = Date.parse(`${date}T${clock}+09:00`);
  return Number.isFinite(time) && new Date(time + koreaOffset).toISOString().startsWith(`${date}T${clock}`) ? time : null;
}

export const canceledNotice = notice => /취소|삭제/u.test(notice.noticeKind ?? "");

export function inSearchPeriod(notice, days, now = Date.now()) {
  const deadline = koreaNoticeTime(notice["입찰마감일"]);
  if (canceledNotice(notice) || deadline !== null && deadline <= now) return false;
  if (!days) return true;
  const begin = Math.floor((now + koreaOffset) / day) * day - koreaOffset - (days - 1) * day;
  const posted = koreaNoticeTime(notice.publishedAt ?? notice.registeredAt);
  return posted !== null && posted >= begin && posted <= now;
}
