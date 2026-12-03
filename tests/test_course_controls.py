"""Synthetic negative-path checks; these are not real Linux experiment results."""
import copy
import json
from pathlib import Path
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "work"))
from vmobserve.thp_policy import parse_policy, policy_comparisons
from vmobserve.runner import environment as capture_environment, parser, plan_cases
from vmobserve.server import experiment_args, Workbench
from vmobserve.diagnosis import diagnose
import test_allocator
from vmobserve.student import CONDITIONS, CONTRACT_CASES, CONTRACT_LOG, compare_student_runs, contract_checks, contract_mismatch_hint, verify_student_run
from vmobserve.replay import replay_student_contract
from vmobserve.allocator import parse_allocator, validate_allocator


class ControlsTests(unittest.TestCase):
    def test_process_readback_requires_matching_kernel_status(self):
        condition = dict(process_thp="disable", process_thp_disabled=1, madvise_result=0)
        raw = "BEGIN_PROCESS pid=123\nPid:\t123\nTHP_enabled:\t0\nEND_PROCESS\n"
        parse_policy(condition, raw, {"process_thp": "disable"}, 123)
        self.assertEqual(condition["status_thp_enabled"], 0)
        for broken in ("", raw.replace("THP_enabled:\t0", "THP_enabled:\t1"), raw.replace("Pid:\t123", "Pid:\t124")):
            with self.assertRaises(ValueError):
                parse_policy(condition, broken, {"process_thp": "disable"}, 123)
        with self.assertRaises(ValueError):
            parse_policy({}, raw, {"process_thp": "disable"}, 123)

    def test_legacy_cannot_gain_policy_confirmation(self):
        condition = {}
        parse_policy(condition, "", {}, 123)
        self.assertEqual(condition, {})

    def pair(self):
        cases = []
        for policy in ("allow", "disable"):
            c = dict(pattern="sparse", page_bytes=4096, huge_bytes=2097152, region_bytes=33554432,
                     stride_bytes=2097152, writes=16, huge_aligned=True, madvise_result=0,
                     process_thp_disabled=int(policy == "disable"), status_thp_enabled=int(policy == "allow"))
            sample = dict(swap_kib=0, action_major=0, rss_kib=32768 if policy == "allow" else 64,
                          huge_kib=32768 if policy == "allow" else 0)
            cases.append(dict(id=policy, suite="thp", parameters=dict(pattern="sparse", thp="on", repeat=1, process_thp=policy),
                              validation=dict(status="passed"), data=dict(condition=c, samples=[sample])))
        return cases

    def test_control_requires_positive_allowed_group_and_equal_conditions(self):
        cases = self.pair()
        self.assertTrue(policy_comparisons(cases)[0]["control_valid"])
        cases[0]["data"]["samples"][0]["huge_kib"] = 0
        self.assertFalse(policy_comparisons(cases)[0]["control_valid"])
        cases[0]["data"]["condition"]["stride_bytes"] *= 2
        self.assertEqual(policy_comparisons(cases), [])

    def test_control_missing_proof_never_confirms(self):
        cases = self.pair()
        del cases[0]["data"]["condition"]["status_thp_enabled"]
        self.assertFalse(policy_comparisons(cases)[0]["control_valid"])
        self.assertEqual(policy_comparisons(cases[:1]), [])

    def test_student_counts_are_failure_not_successful_standard_action(self):
        records, raw = test_allocator.AllocatorTests().evidence()
        records[0].update(probe_version=2, course_code="student")
        for sample in records[3:6]:
            sample["written_positions"] = 0
        # Even an accidentally matching final byte cannot hide an unfinished loop.
        data = parse_allocator(records, raw, {"requested_kib": 1, "course_code": "student"})
        validation = validate_allocator(data)
        self.assertEqual(validation["status"], "failed")
        case = dict(id="student", suite="course", status="completed", integrity="verified", data=data,
                    validation=validation, artifacts={"jsonl": "raw.jsonl"})
        findings = diagnose(dict(cases=[case]))["findings"]
        self.assertEqual([f["rule"] for f in findings], ["course_task_incomplete"])
        with self.assertRaises(ValueError):
            parse_allocator(records, raw, {"requested_kib": 1, "course_code": "reference"})

    def test_student_contract_scores_memory_and_return_value_separately(self):
        rows = [{"check": name, "stride": stride, "previous": previous, "limit": limit,
                 "returned": limit, "memory_ok": True}
                for name, (stride, previous, limit) in CONTRACT_CASES.items()]
        def read():
            return contract_checks("\n".join(json.dumps(row) for row in rows))
        self.assertTrue(all(row["status"] == "passed" for row in read()))
        rows[2]["memory_ok"] = False
        self.assertEqual(read()[2]["status"], "failed")
        rows[1]["returned"] = 0
        self.assertEqual(read()[1]["status"], "failed")
        rows.pop()
        with self.assertRaises(ValueError):
            read()

    def test_replay_rebuilds_student_grade_from_manifested_output(self):
        cached = {"status": "passed", "checks": [{"status": "passed"}], "evidence": CONTRACT_LOG}
        rows = [{"check": name, "stride": stride, "previous": previous, "limit": limit,
                 "returned": limit, "memory_ok": name != "empty_stage"}
                for name, (stride, previous, limit) in CONTRACT_CASES.items()]
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            log = folder / CONTRACT_LOG
            log.parent.mkdir()
            log.write_text("\n".join(json.dumps(row) for row in rows), encoding="utf-8")
            grade = replay_student_contract(folder, cached, {CONTRACT_LOG: "hash"}, {})
            self.assertEqual(grade["status"], "failed")
            self.assertEqual([row["status"] for row in grade["checks"]],
                             ["failed", "passed", "passed", "passed"])
            self.assertEqual(replay_student_contract(folder, cached, {}, {})["status"], "unverified")
            errors = {CONTRACT_LOG: "artifact hash mismatch"}
            self.assertEqual(replay_student_contract(folder, cached, {CONTRACT_LOG: "hash"}, errors)["status"],
                             "unverified")

    def test_student_acceptance_distinguishes_environment_and_duplicate_run(self):
        env = {key: "known" for key in CONDITIONS}
        first = {"report_sha256": "first", "environment": env, "compiler": "gcc 13",
                 "source_sha256": {"student": "same"}, "repeats": 1}
        other = {**first, "report_sha256": "other", "environment": {**env, "page_bytes": 16384}}
        result = compare_student_runs(first, other)
        self.assertEqual(result["environment_differences"], ["page_bytes"])
        self.assertFalse(result["recorded_environment_matches"])
        self.assertTrue(result["same_sources"])
        self.assertFalse(result["same_run"])
        self.assertTrue(compare_student_runs(first, first)["same_run"])

    def test_student_mismatch_hints_and_run_errors_are_explicit(self):
        self.assertIn("165 (0xA5)", contract_mismatch_hint({"memory_ok": False, "actual_byte": 165, "expected_byte": 7}))
        self.assertIn("54 (0x36)", contract_mismatch_hint({"memory_ok": False, "actual_byte": 7, "expected_byte": 54}))
        self.assertIn("越界", contract_mismatch_hint({"memory_ok": False, "actual_byte": 7, "expected_byte": 165}))
        self.assertEqual(contract_mismatch_hint({"memory_ok": True, "actual_byte": 0, "expected_byte": 0}), "")
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "no-such-run"
            with self.assertRaisesRegex(ValueError, "does not exist"):
                verify_student_run(missing)
            empty = Path(tmp) / "empty"
            empty.mkdir()
            with self.assertRaisesRegex(ValueError, "report.json not found"):
                verify_student_run(empty)

    def test_runner_detects_wsl2_execution_context_by_default(self):
        env_without_override = {k: v for k, v in os.environ.items() if k != "VMOBSERVE_CONTEXT"}
        with patch.dict(os.environ, env_without_override, clear=True), \
                patch("vmobserve.runner.platform.system", return_value="Linux"):
            with patch("vmobserve.runner.platform.release", return_value="6.6.87.2-microsoft-standard-WSL2"):
                self.assertEqual(capture_environment()["execution_context"], "wsl2")
            with patch("vmobserve.runner.platform.release", return_value="6.6.0-28.0.0.34.oe2403.x86_64"):
                self.assertEqual(capture_environment()["execution_context"], "linux-local")

    def test_public_plans_and_commands(self):
        for mode, count in (("demand512", 1), ("stack", 3), ("lesson-cow", 1), ("lesson-thp", 2), ("policy", 2)):
            with self.subTest(lesson=mode):
                lesson = plan_cases(parser().parse_args(experiment_args(mode, cow_fraction="1/2", mib=64)))
                self.assertEqual(len(lesson), count)
                self.assertTrue(all(c["parameters"]["repeat"] == 1 for c in lesson))
                if mode == "lesson-cow":
                    self.assertEqual(lesson[0]["arguments"], ["64", "1/2"])
        plan = plan_cases(parser().parse_args(["--suite", "thp", "--thp", "on", "--thp-process", "pair"]))
        self.assertEqual(len(plan), 12)
        self.assertEqual(len({c["id"] for c in plan}), 12)
        self.assertTrue(all(c["parameters"]["thp"] == "on" for c in plan))
        self.assertEqual([c["parameters"]["process_thp"] for c in plan[:4]], ["allow", "disable", "disable", "allow"])
        app = Workbench("local")
        self.assertEqual(experiment_args("student")[-4:], ["--suite", "course", "--course-code", "student"])
        self.assertIn("--thp-process", experiment_args("policy"))
        self.assertEqual(app.command(experiment_args("policy-recheck"), Path("parent"))[-2:], ["--recheck-kind", "process"])


if __name__ == "__main__":
    unittest.main()
