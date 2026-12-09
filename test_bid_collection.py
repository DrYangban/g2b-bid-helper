import unittest
from datetime import timedelta
from unittest.mock import Mock, patch

import requests

from collect_bids import OVERLAP, PARTICIPATION_FIELDS_VERSION, collect_snapshot, kst, merge_notices, windows
from g2b import fetch_rows


NOW = kst("2026-12-09 12:00:00")
END = "2026-12-14 17:00:00"


def row(number, revision="000", *, posted="2026-12-02 18:39:00", changed=None, deadline=END, kind="등록공고"):
    return {"bidNtceNo": number, "bidNtceOrd": revision, "bidNtceNm": "검증용 공고", "bidNtceDt": posted,
            "rgstDt": posted, "chgDt": changed, "bidClseDt": deadline, "ntceKindNm": kind}


def public(number, revision="000", **fields):
    item = row(number, revision, **fields)
    return {"noticeId": number, "revision": revision, "publishedAt": item["bidNtceDt"], "updatedAt": item["chgDt"],
            "noticeKind": item["ntceKindNm"], "입찰마감일": item["bidClseDt"]}


class BidCollectionTest(unittest.TestCase):
    def test_transient_timeout_reuses_the_same_page_and_counts_the_retry(self):
        good = Mock(status_code=200)
        good.json.return_value = {"response": {"header": {"resultCode": "00"}, "body": {"totalCount": 1, "items": [row("A")]}}}
        calls = []
        with patch("g2b.requests.Session") as session, patch("g2b.sleep"):
            get = session.return_value.__enter__.return_value.get
            get.side_effect = [requests.Timeout(), good]
            self.assertEqual(fetch_rows("unit-only-marker", NOW, NOW, on_request=calls.append, retry_transient=True), [row("A")])
        self.assertEqual([call.kwargs["params"]["pageNo"] for call in get.call_args_list], [1, 1])
        self.assertEqual(len(calls), 2)

    def test_thirty_korean_calendar_days_cover_all_minutes(self):
        start = kst("2026-11-10 00:00:00")
        parts = list(windows(start, NOW))
        self.assertEqual(len(parts), 5)
        self.assertEqual((parts[0][0], parts[-1][1]), (start, NOW))
        self.assertTrue(all(end - first < timedelta(days=7) for first, end in parts))
        for left, right in zip(parts, parts[1:]):
            self.assertEqual(left[1] + timedelta(minutes=1), right[0])

    def test_latest_revision_cancel_and_extended_deadline(self):
        previous = {"notices": [public("LONG", posted="2026-09-01 12:00:00"), public("CANCEL"),
                                public("REVISE"), public("EXTEND"), public("CLOSED", deadline="2026-12-09 11:00:00")]}
        updates = [public("REVISE", "001", kind="변경공고"), public("REVISE", kind="취소공고"),
                   public("CANCEL", kind="취소공고", changed="2026-12-09 09:00:00"), public("CANCEL"),
                   public("EXTEND", changed="2026-12-09 09:00:00", deadline="2026-12-16 17:00:00"),
                   public("EXTEND", changed="2026-12-09 08:00:00")]
        visible, closed, unknown = merge_notices(previous, updates, NOW)
        self.assertEqual({x["noticeId"]: x["revision"] for x in visible}, {"LONG": "000", "EXTEND": "000", "REVISE": "001"})
        self.assertEqual({x["noticeId"] for x in closed}, {"CLOSED", "CANCEL"})
        self.assertEqual(next(x for x in visible if x["noticeId"] == "EXTEND")["입찰마감일"], "2026-12-16 17:00:00")
        self.assertEqual(unknown, 0)
        self.assertEqual(merge_notices({"noticeStates": closed}, [public("CANCEL")], NOW)[0], [])

    def test_incremental_covers_failed_or_missing_runs_and_tracks_pages(self):
        cursor = kst("2026-12-07 06:00:00")
        old = public("ALREADY")
        old["conditions"] = {"permittedRegions": ["전남"]}
        previous = {"schemaVersion": 3, "participationFieldsVersion": PARTICIPATION_FIELDS_VERSION,
                    "window": {"end": cursor.isoformat()}, "notices": [old]}

        def fetch(_, start, end, **options):
            mode = options["extra_params"]["inqryDiv"]
            self.assertEqual((start, end), (cursor - OVERLAP, NOW))
            self.assertEqual(options["page_size"], 500)
            options["on_request"]("getBidPblancListInfoServc02")
            return [row("ALREADY"), row("NEW")] if mode == "1" else [row("NEW", "001", kind="변경공고")]

        with patch("collect_bids.fetch_rows", side_effect=fetch), patch("collect_bids._lookup_conditions", return_value=(
            {"regions": {}, "licenses": {}}, {"regions": {"status": "unavailable"}})):
            snapshot = collect_snapshot("unit-only-marker", previous, NOW)
        self.assertEqual(snapshot["collection"]["mode"], "incremental")
        self.assertEqual(snapshot["collection"]["apiRequests"], {"notices": 2})
        result = {x["noticeId"]: x for x in snapshot["notices"]}
        self.assertEqual(result["NEW"]["revision"], "001")
        self.assertEqual(result["ALREADY"]["conditions"]["permittedRegions"], ["전남"])

    def test_missing_participation_fields_trigger_one_backfill_without_losing_active_notices(self):
        cursor = NOW - timedelta(hours=2)
        previous = {"schemaVersion": 3, "window": {"end": cursor.isoformat()},
                    "notices": [public("OLDER", posted="2026-09-01 12:00:00"), public("MUSEUM")]}
        museum = {**row("MUSEUM"), "bidMethdNm": "전자입찰", "cntrctCnclsMthdNm": "제한경쟁"}

        def fetch(_, start, end, **options):
            if options["extra_params"]["inqryDiv"] == "3":
                self.assertEqual(start, cursor - OVERLAP)
                return []
            return [museum] if start <= kst(museum["rgstDt"]) <= end else []

        with patch("collect_bids.fetch_rows", side_effect=fetch), patch("collect_bids._lookup_conditions", return_value=(
            {"regions": {}, "licenses": {}}, {})):
            snapshot = collect_snapshot("unit-only-marker", previous, NOW)
        self.assertEqual(snapshot["collection"]["mode"], "participation-backfill")
        self.assertEqual(snapshot["participationFieldsVersion"], PARTICIPATION_FIELDS_VERSION)
        result = {notice["noticeId"]: notice for notice in snapshot["notices"]}
        self.assertEqual(set(result), {"MUSEUM", "OLDER"})
        self.assertEqual(result["MUSEUM"]["contractMethod"], "제한경쟁")
        self.assertEqual(result["MUSEUM"]["bidMethod"], "전자입찰")


if __name__ == "__main__":
    unittest.main()
