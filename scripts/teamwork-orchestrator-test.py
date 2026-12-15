import asyncio
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "server" / "src"))

from teamwork_orchestrator import (  # noqa: E402
    FileOwnershipConflictError,
    FileOwnershipRegistry,
    execute_teamwork_phase2,
    is_teamwork_command,
    start_teamwork_phase1,
)


def test_command_detection() -> None:
    assert is_teamwork_command("/teamwork build unit tests") is True
    assert is_teamwork_command("  /TEAMWORK  refactor parser") is True
    assert is_teamwork_command("fix bug in parser") is False


def test_exclusive_file_ownership() -> None:
    reg = FileOwnershipRegistry()
    reg.claim("worker-1", ["src/a.ts", "./src/b.ts"])
    try:
        reg.claim("worker-2", ["SRC/A.TS"])
        raise AssertionError("Expected FileOwnershipConflictError")
    except FileOwnershipConflictError:
        pass
    reg.release("worker-1")
    reg.claim("worker-2", ["src/a.ts"])


async def test_phase1_and_phase2() -> None:
    with tempfile.TemporaryDirectory() as tmpdir:
        events = []

        async def send_json(msg):
            events.append(msg)

        run_state = await start_teamwork_phase1(
            request_id="req-1",
            raw_request="/teamwork verify sandboxed test flow",
            workspace_root=tmpdir,
            send_json=send_json,
            integrity_mode="strict",
        )
        run_id = run_state["runId"]
        assert run_state["phase"] == "PHASE_1_SCOPING"
        assert run_state["status"] == "AWAITING_APPROVAL"
        assert events[-1]["event"] == "scoping_ready"
        assert (Path(tmpdir) / ".ai-help-agent" / "teamwork" / run_id / "prompt_artifact.json").exists()

        # Strict mode with passing sandboxed executor
        def passing_sandbox(req):
            return {
                "ok": True,
                "exitCode": 0,
                "isolationMode": "APPCONTAINER_JOB_CONTAINED",
                "hostFallback": "ZERO",
                "stdout": "PASS",
                "stderr": "",
            }

        result = await execute_teamwork_phase2(
            run_id=run_id,
            approved=True,
            send_json=send_json,
            sandbox_executor=passing_sandbox,
        )
        assert result["ok"] is True
        assert result["status"] == "COMPLETED"
        assert events[-1]["event"] == "completed"
        assert events[-1]["activeRole"] == "SuccessAuditor"

        # Strict mode with failing sandboxed executor must reject sign-off
        run_state_fail = await start_teamwork_phase1(
            request_id="req-2",
            raw_request="/teamwork strict failure test",
            workspace_root=tmpdir,
            send_json=send_json,
            integrity_mode="strict",
        )

        def failing_sandbox(req):
            return {
                "ok": False,
                "exitCode": 1,
                "isolationMode": "APPCONTAINER_JOB_CONTAINED",
                "hostFallback": "ZERO",
                "stdout": "",
                "stderr": "Command failed",
            }

        fail_result = await execute_teamwork_phase2(
            run_id=run_state_fail["runId"],
            approved=True,
            send_json=send_json,
            sandbox_executor=failing_sandbox,
        )
        assert fail_result["ok"] is False
        assert fail_result["status"] == "FAILED"

        # Exploratory mode can sign off without passing receipts, and cancel works
        run_state_cancel = await start_teamwork_phase1(
            request_id="req-3",
            raw_request="/teamwork cancel test",
            workspace_root=tmpdir,
            send_json=send_json,
            integrity_mode="exploratory",
        )
        cancel_res = await execute_teamwork_phase2(
            run_id=run_state_cancel["runId"],
            approved=False,
            send_json=send_json,
        )
        assert cancel_res["ok"] is False
        assert cancel_res["status"] == "CANCELLED"


def main() -> None:
    test_command_detection()
    test_exclusive_file_ownership()
    asyncio.run(test_phase1_and_phase2())
    print("PASS: teamwork-orchestrator-test.py")


if __name__ == "__main__":
    main()
