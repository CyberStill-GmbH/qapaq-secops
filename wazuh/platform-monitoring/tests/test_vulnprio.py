"""KEV/EPSS prioritization: core model, prioritizer job and report."""

from __future__ import annotations

import json
import pathlib
import re

import pytest

import qapaq_vuln_priority as vp
import qapaq_vulnprio as job
from qapaq_platform_common import HttpResult, ProviderError
from conftest import NOW, epss_csv, kev_json

PM = pathlib.Path(__file__).resolve().parents[1]
# --------------------------------------------------------------------------- core


def test_extract_cves_filters_and_dedupes():
    assert vp.extract_cves(["GHSA-xxxx-yyyy", "cve-2021-44228", "CVE-2021-44228", "CVE-2023-0001"]) == ["CVE-2021-44228", "CVE-2023-0001"]
    assert vp.extract_cves("CVE-2020-0003,RHSA-2020:1") == ["CVE-2020-0003"]
    assert vp.extract_cves(None) == []


def test_parse_epss_csv_reads_header(cache_dir):
    scores, model, date = vp.parse_epss_csv((cache_dir / "epss.csv.gz").read_bytes())
    assert scores["CVE-2021-44228"] == (0.97, 0.9999)
    assert model == "v2025.03.14" and date.startswith("2026-11-09")


def test_load_intel_rejects_stale_cache(cache_dir):
    with pytest.raises(ValueError):
        vp.load_intel(cache_dir, max_age_hours=1, now=NOW)
    assert vp.load_intel(cache_dir, now=NOW).loaded


@pytest.mark.parametrize(
    "cves,severity,exposed,fixable,mature,priority",
    [
        (["CVE-2021-44228"], "medium", False, True, False, "P1"),       # KEV wins regardless
        (["CVE-2023-0001"], "high", True, True, False, "P1"),           # EPSS >= 0.5 + exposed
        (["CVE-2023-0001"], "high", False, True, False, "P2"),          # EPSS >= 0.5
        (["CVE-2023-0002"], "critical", True, True, False, "P2"),       # critical + exposed
        (["CVE-2020-0003"], "critical", False, False, False, "P4"),     # low EPSS, no fix, internal
        (["CVE-2020-0003"], "critical", False, True, False, "P3"),      # has a fix → keep
        (["CVE-2020-0003"], "high", True, False, False, "P3"),          # exposed → keep
        (["CVE-2020-0003"], "critical", False, False, True, "P3"),      # mature exploit → keep
        (["CVE-2020-0003"], "high", False, None, False, "P3"),          # fix unknown never demotes
        ([], "critical", False, False, False, "P3"),                    # no CVE → never lowered
        (["CVE-2099-9999"], "critical", False, False, False, "P3"),     # CVE without EPSS → keep
        (["CVE-2023-0002"], "high", False, False, False, "P3"),         # medium EPSS
    ],
)
def test_priority_model(cache_dir, cves, severity, exposed, fixable, mature, priority):
    intel = vp.load_intel(cache_dir, now=NOW)
    block = vp.prioritize(cves, severity, intel, exposed=exposed, fixable=fixable, exploit_mature=mature)
    assert block["priority"] == priority
    assert block["kev"] == ("true" if "CVE-2021-44228" in cves else "false")


def test_priority_block_fields(cache_dir):
    intel = vp.load_intel(cache_dir, now=NOW)
    block = vp.prioritize(["CVE-2023-0001", "CVE-2021-44228"], "high", intel, exposed=False, fixable=True)
    assert block["cve"] == "CVE-2021-44228" and block["kev_ransomware"] == "Known"
    assert block["epss"] == 0.97 and block["epss_band"] == "high"


def test_policy_thresholds_are_configurable(cache_dir):
    (cache_dir / "policy.json").write_text(json.dumps({"epss_high": 0.25}))
    intel = vp.load_intel(cache_dir, now=NOW)
    assert vp.prioritize(["CVE-2023-0002"], "high", intel, exposed=False, fixable=True)["priority"] == "P2"


def test_exposure_sources(cache_dir):
    intel = vp.load_intel(cache_dir, now=NOW)
    assert vp.agent_exposed("qapaq-soc-dev-node", intel)
    assert vp.agent_exposed("QAPAQ-SOC-DEV-NODE", intel)
    assert not vp.agent_exposed("internal-node", intel)


def test_vd_level_mirror():
    assert vp.vd_level_before("High") == 10 and vp.vd_level_before("Critical") == 13
    assert vp.vd_level_after("High", "P4", False) == 5 and vp.vd_level_after("Medium", "P1", True) == 14


def test_rule_file_ids_are_in_reserved_range():
    for name in ("qapaq_watch_platform_rules.xml", "qapaq_watch_vulnprio_rules.xml"):
        ids = [int(i) for i in re.findall(r'rule id="(\d+)"', (PM / "rules" / name).read_text(encoding="utf-8"))]
        assert ids and all(102100 <= i <= 102179 for i in ids)
        assert len(ids) == len(set(ids))


# --------------------------------------------------------------------------- feeds


class FakeGetter:
    def __init__(self, responses):
        self.responses = responses
        self.calls = []

    def __call__(self, url, timeout=60):
        self.calls.append(url)
        return self.responses[url]


def feed_config(tmp_path):
    return {"cache_dir": str(tmp_path / "cache"), "kev_url": "https://kev.example/kev.json",
            "epss_url": "https://epss.example/current.csv.gz", "refresh_hours": 24}


def test_refresh_downloads_follows_redirect_and_caches(tmp_path):
    config = feed_config(tmp_path)
    getter = FakeGetter({
        "https://kev.example/kev.json": HttpResult(200, kev_json(count_pad=150)),
        "https://epss.example/current.csv.gz": HttpResult(302, b"", {"Location": "https://cdn.example/e.csv.gz"}),
        "https://cdn.example/e.csv.gz": HttpResult(200, epss_csv(extra=10001)),
    })
    result = job.refresh_feeds(config, NOW, getter)
    assert result["refreshed"] and result["kev"] == 151 and result["epss"] >= 10001
    again = job.refresh_feeds(config, NOW, getter)
    assert again["refreshed"] is False and len(getter.calls) == 3


def test_refresh_rejects_truncated_feeds_and_keeps_cache(tmp_path, cache_dir):
    config = feed_config(tmp_path)
    config["cache_dir"] = str(cache_dir)
    before = (cache_dir / "kev.json").read_bytes()
    getter = FakeGetter({"https://kev.example/kev.json": HttpResult(200, kev_json())})
    with pytest.raises(ProviderError):
        job.refresh_feeds(config, NOW, getter, force=True)
    assert (cache_dir / "kev.json").read_bytes() == before
    getter = FakeGetter({"https://kev.example/kev.json": HttpResult(503, b"")})
    with pytest.raises(ProviderError):
        job.refresh_feeds(config, NOW, getter, force=True)


def test_redirect_must_stay_https():
    getter = FakeGetter({"https://a.example/": HttpResult(301, b"", {"Location": "http://b.example/"})})
    with pytest.raises(ProviderError):
        job.fetch("https://a.example/", getter)


# --------------------------------------------------------------------------- prioritizer job


class FakeIndexer:
    def __init__(self, hits):
        self.hits = hits
        self.calls = 0

    def search(self, index, body):
        assert index == "wazuh-states-vulnerabilities-*"
        self.calls += 1
        page = self.hits if self.calls == 1 else []
        return {"hits": {"hits": page}}


def vd_hit(agent, cve, severity, n=0):
    return {"_source": {"agent": {"id": "001", "name": agent}, "package": {"name": f"pkg{n}", "version": "1"},
                        "vulnerability": {"id": cve, "severity": severity}}, "sort": [agent, cve, n]}


def test_run_end_to_end(tmp_path, cache_dir):
    config = {"cache_dir": str(cache_dir), "state_file": str(tmp_path / "state.json"), "output_file": str(tmp_path / "out.jsonl"),
              "refresh_hours": 24, "exposure": {"agents": ["qapaq-soc-dev-node"]}}
    indexer = FakeIndexer([
        vd_hit("qapaq-soc-dev-node", "CVE-2021-44228", "Critical", 1),   # KEV + exposed → P1
        vd_hit("internal-node", "CVE-2020-0003", "High", 2),           # low EPSS, fix UNKNOWN → stays P3
        vd_hit("internal-node", "CVE-2023-0002", "High", 3),           # P3
        vd_hit("qapaq-soc-dev-node", "CVE-2020-0004", "High", 4),        # exposed host → never P4
    ])
    result = job.cmd_run(config, NOW, indexer=indexer, getter=None, do_sync=False)
    report = result["report"]
    assert set(report) == {"wazuh-vd", "total"}
    # VD: fix status unknown → nothing demoted; KEV still raises
    assert report["wazuh-vd"]["before"]["high_or_critical"] == 4 and report["wazuh-vd"]["after"]["high_or_critical"] == 4
    assert report["wazuh-vd"]["priority"].get("P4", 0) == 0
    events = [json.loads(l) for l in (tmp_path / "out.jsonl").read_text(encoding="utf-8").splitlines()]
    findings = [e for e in events if e["qapaq"]["event_type"] == "finding"]
    # only the VD P1 is emitted; P3 findings are not emitted one by one
    assert [e["qapaq"]["vuln"]["finding_id"].split("|")[0] for e in findings] == ["001"]
    assert findings[0]["qapaq"]["vuln"]["asset_type"] == "agent"
    assert any(e["qapaq"]["event_type"] == "summary" for e in events)
    exposure = json.loads((cache_dir / "exposure.json").read_text(encoding="utf-8"))
    assert exposure["agents"] == ["qapaq-soc-dev-node"] and set(exposure) == {"generated_at", "agents"}
    # second run: no change → no new findings, no new summary
    indexer.calls = 0
    again = job.cmd_run(config, NOW, indexer=indexer, getter=None, do_sync=False)
    assert again["events"] == 0


def test_cdb_lists_never_demote_on_unknown_fix(cache_dir):
    intel = vp.load_intel(cache_dir, now=NOW)
    findings = job.evaluate([
        {"kind": "wazuh-vd", "id": "1", "asset": "internal", "cves": ["CVE-2020-0003"], "severity": "High", "fixable": None,
         "mature": False, "package": "", "package_version": "", "title": ""},
        {"kind": "wazuh-vd", "id": "2", "asset": "internal", "cves": ["CVE-2020-0004"], "severity": "High", "fixable": None,
         "mature": False, "package": "", "package_version": "", "title": ""},
        {"kind": "wazuh-vd", "id": "3", "asset": "qapaq-soc-dev-node", "cves": ["CVE-2020-0004"], "severity": "High",
         "fixable": None, "mature": False, "package": "", "package_version": "", "title": ""},
    ], intel)
    lists = job.cdb_lists(findings, intel)
    assert lists["qapaq-vuln-noise"].startswith("CVE-0000-0000.invalid")  # fix unknown → never noise
    assert lists["qapaq-vuln-kev"] == "CVE-2021-44228:kev\n"
