"""Collect and merge the public BidMate notice snapshot."""

import argparse
import json
import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from threading import Lock
from urllib.parse import unquote

import requests

from bid_conditions import NOTICE_TYPES, _enrich, _lookup_conditions, _notice_key
from g2b import API_URL, KOREA_TIME, BidApiError, fetch_rows, load_service_key


PUBLIC_DATA = "https://dryangban.github.io/g2b-bid-helper/data/"
SCHEMA_VERSION = 3
PARTICIPATION_FIELDS_VERSION = 1
OVERLAP = timedelta(hours=2)
HISTORY_DAYS = 30
BOOTSTRAP_LIMIT = 180
INCREMENTAL_LIMIT = 80
AUXILIARY_LIMIT = 24


def kst(value):
    if not isinstance(value, str):
        return None
    try:
        stamp = datetime.fromisoformat(value)
    except ValueError:
        return None
    if len(value.strip()) < 16:
        return None
    return stamp.replace(tzinfo=KOREA_TIME) if stamp.tzinfo is None else stamp.astimezone(KOREA_TIME)


def windows(start, end):
    """Use inclusive minute boundaries with no gaps or duplicate boundary minutes."""
    minute = timedelta(minutes=1)
    while start <= end:
        stop = min(start + timedelta(days=7) - minute, end)
        yield start, stop
        start = stop + minute


def notice_time(notice):
    return kst(notice.get("updatedAt")) or kst(notice.get("registeredAt")) or kst(notice.get("publishedAt"))


def identity(notice):
    return notice.get("noticeId"), notice.get("revision")


def canceled(notice):
    return any(word in (notice.get("noticeKind") or "") for word in ("취소", "삭제"))


def keep_newer(old, new):
    if old["revision"] != new["revision"]:
        return old if old["revision"] > new["revision"] else new
    if canceled(old) != canceled(new):
        return old if canceled(old) else new
    old_time, new_time = notice_time(old), notice_time(new)
    if old_time and (new_time is None or old_time > new_time):
        return old
    return new


def merge_notices(previous, incoming, end):
    notices = {}
    for notice in [*previous.get("noticeStates", []), *previous.get("notices", []), *incoming]:
        number, revision = identity(notice)
        if not number or not revision:
            continue
        if number in notices:
            notice = keep_newer(notices[number], notice)
        notices[number] = notice

    retained, closed = [], []
    horizon = (end - timedelta(days=HISTORY_DAYS - 1)).replace(hour=0, minute=0)
    unverified = 0
    for notice in notices.values():
        deadline = kst(notice.get("입찰마감일"))
        event = notice_time(notice)
        if not canceled(notice) and (deadline and deadline > end or not deadline and (event is None or event >= horizon)):
            retained.append(notice)
            unverified += deadline is None
        elif any(stamp and stamp >= horizon for stamp in (deadline, event)):
            closed.append({"closed": True, **{key: notice[key] for key in ("noticeId", "revision", "noticeKind", "updatedAt",
                           "registeredAt", "publishedAt", "입찰마감일") if key in notice}})

    retained.sort(key=lambda notice: (notice.get("publishedAt") or notice.get("registeredAt") or "", *identity(notice)), reverse=True)
    closed.sort(key=identity)
    return retained, closed, unverified


def load_published(name):
    with requests.get(PUBLIC_DATA + name, params={"check": int(datetime.now(KOREA_TIME).timestamp())},
                      timeout=(5, 25), allow_redirects=False) as response:
        if response.status_code == 404:
            return {}
        response.raise_for_status()
        if len(response.content) > 32 * 1024 * 1024:
            raise ValueError("published snapshot size")
        data = response.json()
        if not isinstance(data, dict):
            raise ValueError("published snapshot type")
        return data


def write_snapshot(path, data, service_key):
    snapshot = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    if service_key in unquote(snapshot):
        raise BidApiError("공개 데이터에 인증키가 포함되어 저장을 중단했습니다.")
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(snapshot + "\n", encoding="utf-8")
    temporary.replace(path)


def collect_snapshot(service_key, previous, end):
    horizon = (end - timedelta(days=HISTORY_DAYS - 1)).replace(hour=0, minute=0)
    has_cursor = previous.get("schemaVersion") == SCHEMA_VERSION
    incremental = has_cursor and previous.get("participationFieldsVersion") == PARTICIPATION_FIELDS_VERSION
    cursor = end
    if has_cursor:
        cursor = kst(previous.get("window", {}).get("end"))
        if not cursor or cursor > end:
            raise BidApiError("이전 게시본의 증분 수집 기준 시각이 올바르지 않습니다.")
    if incremental:
        mode = "incremental"
        start = cursor - OVERLAP
        end = min(end, cursor + timedelta(days=6))
    else:
        mode = "participation-backfill" if has_cursor else "bootstrap"
        start = horizon

    counts = Counter()
    lock = Lock()

    def on_request(operation):
        with lock:
            if sum(counts.values()) >= (INCREMENTAL_LIMIT if incremental else BOOTSTRAP_LIMIT):
                raise BidApiError("한 번의 수집에서 허용한 API 요청 수를 초과했습니다.")
            if operation != API_URL.rsplit("/", 1)[-1] and sum(
                value for name, value in counts.items() if name.startswith("aux")
            ) >= AUXILIARY_LIMIT:
                raise BidApiError("입찰 조건 부가 조회 요청 수를 초과했습니다.")
            prefix = "aux" if operation != API_URL.rsplit("/", 1)[-1] else "notices"
            counts[prefix] += 1

    scans = [(first, last, "1") for first, last in windows(start, end)]
    change_start = cursor - OVERLAP
    scans.extend((first, last, "3") for first, last in windows(change_start, end))

    def fetch_slice(scan):
        first, last, mode = scan
        return fetch_rows(service_key, first, last, page_size=500, max_pages=45, time_limit=300,
                          extra_params={"inqryDiv": mode}, on_request=on_request, retry_transient=True)

    with ThreadPoolExecutor(max_workers=3) as executor:
        batches = list(executor.map(fetch_slice, scans))

    raw_rows = {}
    for batch in batches:
        for item in batch:
            key = _notice_key(item)
            if key:
                raw_rows.setdefault(key, []).append(item)
    empty = {"regions": {}, "licenses": {}}
    current = {}
    for key, items in raw_rows.items():
        for raw in items:
            notice = _enrich(raw, empty)
            old = current.get(key)
            if old is None or keep_newer(old[0], notice) is notice:
                current[key] = (notice, raw)

    scan_start = max(start, end - timedelta(days=1))
    details, coverage = _lookup_conditions(service_key, scan_start, end, set(current), on_request=on_request)
    prior = {identity(notice): notice for notice in previous.get("notices", [])}
    incoming = []
    for key, (basic, raw) in current.items():
        notice = _enrich(raw, details)
        old = prior.get(key)
        if old and not canceled(basic) and notice_time(basic) == notice_time(old):
            for detail, field in (("regions", "permittedRegions"), ("licenses", "licenses")):
                if not notice["conditions"][field] and key not in details[detail]:
                    notice["conditions"][field] = old.get("conditions", {}).get(field, [])
            if not notice.get("noticeAttachments") and old.get("noticeAttachments"):
                notice["noticeAttachments"] = old["noticeAttachments"]
        incoming.append(notice)

    notices, states, unverified = merge_notices(previous, incoming, end)
    published = [kst(notice.get("publishedAt")) for notice in notices]
    first_visible = min((date for date in published if date), default=horizon)
    return {
        "schemaVersion": SCHEMA_VERSION,
        "participationFieldsVersion": PARTICIPATION_FIELDS_VERSION,
        "noticeTypes": list(NOTICE_TYPES),
        "collectedAt": datetime.now(KOREA_TIME).isoformat(timespec="seconds"),
        "window": {"start": first_visible.isoformat(), "end": end.isoformat()},
        "scanWindow": {"start": scan_start.isoformat(), "end": end.isoformat()},
        "conditionCoverage": coverage,
        "collection": {"mode": mode,
                       "from": start.isoformat(), "queries": len(scans), "apiRequests": dict(counts),
                       "rows": sum(map(len, batches)), "uniqueUpdates": len(current), "searchable": len(notices),
                       "verifiedDeadline": len(notices) - unverified, "unverifiedDeadline": unverified, "closedStates": len(states)},
        "notices": notices,
        "noticeStates": states,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--from-pages", action="store_true", help="기존 공개본의 성공한 수집 시점부터 이어서 수집")
    parser.add_argument("--prior-output", type=Path, help="기존 공개본을 읽기 전용 작업 파일로 저장")
    options = parser.parse_args()
    try:
        service_key = load_service_key()
        if not service_key:
            raise BidApiError("G2B_SERVICE_KEY가 비어 있습니다. Actions Secret을 확인해 주세요.")
        if options.from_pages:
            previous = load_published("bids.json")
        elif options.output.is_file():
            previous = json.loads(options.output.read_text(encoding="utf-8"))
        else:
            previous = {}
        if previous and (not isinstance(previous.get("notices"), list) or not kst(previous.get("collectedAt"))):
            raise ValueError("invalid prior snapshot")
        end = (datetime.now(KOREA_TIME) - timedelta(minutes=2)).replace(second=0, microsecond=0)
        data = collect_snapshot(service_key, previous, end)
        write_snapshot(options.output, data, service_key)
        if options.prior_output:
            write_snapshot(options.prior_output, previous, service_key)
    except BidApiError as error:
        print(error, file=sys.stderr)
        return 1
    except (OSError, ValueError, requests.RequestException):
        print("이전 게시본을 읽거나 새 공개 데이터를 저장하지 못했습니다. 기존 사이트를 유지합니다.", file=sys.stderr)
        return 1
    print("나라장터 수집 " + json.dumps(data["collection"], ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
