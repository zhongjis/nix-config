# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
# ─── How to run ───
# SessionStart runs python3 detached-inbox.py --detach /path/to/delivery.

import fcntl
import os
import select
import subprocess
import sys
import time
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager, suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Final, TextIO

CHECK_INTERVAL: Final = 1
RETRY_DELAY: Final = 5
LOG_RETENTION: Final = 14 * 86400


@dataclass(frozen=True, slots=True)
class Owner:
    pid: int
    terminal: str
    thread: str
    request: Path
    delivery: str

    def active(self, token: str) -> bool:
        """Only the latest SessionStart may own the waiter for this harness."""
        try:
            os.kill(self.pid, 0)  # Liveness probe only; never signal this PID.
            return self.request.read_text(encoding="ascii") == token
        except (FileNotFoundError, ProcessLookupError):
            return False

    def log(self, output: TextIO | None, message: str) -> None:
        if output is not None:
            timestamp = datetime.now(UTC).isoformat(timespec="seconds")
            with suppress(OSError):
                print(f"{timestamp} terminal={self.terminal} thread={self.thread} {message}", file=output, flush=True)


@contextmanager
def open_log(directory: Path) -> Iterator[TextIO | None]:
    """Log I/O must not affect ownership or delivery."""
    cutoff = time.time() - LOG_RETENTION
    with suppress(OSError):
        for path in directory.glob("waiter.*"):
            with suppress(OSError):
                if path.stat().st_mtime < cutoff:
                    path.unlink()
    files = ExitStack()
    try:
        log = files.enter_context(NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=directory, prefix="waiter.", delete=False,
        ))
    except OSError:
        yield None
        return
    try:
        yield log
    finally:
        with suppress(OSError):
            files.close()
        with suppress(OSError):
            path = Path(log.name)
            if path.stat().st_size == 0:
                path.unlink()


def wait_for_exit(owner: Owner, token: str, log: TextIO | None) -> tuple[int, str]:
    """Stream stderr with context, and reap the owned child before releasing the lock."""
    with subprocess.Popen(
        ["orch", "inbox", "wait", "--deliver", owner.delivery],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
    ) as child:
        try:
            assert child.stderr is not None  # Guaranteed by stderr=PIPE.
            pipe = child.stderr.fileno()
            pending = b""
            last_line = ""
            open_pipes = [pipe]
            while owner.active(token):
                status = child.poll()
                readable, _, _ = select.select(open_pipes, [], [], CHECK_INTERVAL if status is None else 0)
                if readable:
                    chunk = os.read(pipe, 65536)
                    if not chunk:
                        open_pipes = []
                    lines = (pending + chunk).split(b"\n")
                    pending = lines.pop()
                    for line in lines:
                        last_line = line.decode(errors="replace")
                        owner.log(log, f"event=waiter_stderr detail={last_line}")
                elif status is not None:
                    if pending:
                        last_line = pending.decode(errors="replace")
                        owner.log(log, f"event=waiter_stderr detail={last_line}")
                    return status, last_line
            return 0, ""
        finally:
            # Reap our direct child even on ownership or pipe I/O errors. Never signal a stored PID.
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


def supervise(owner: Owner, token: str) -> None:
    """Serialize waiters through both replacement and delayed retries."""
    log_dir = owner.request.parent.parent
    with owner.request.with_suffix(".lock").open("a", encoding="ascii") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not owner.active(token):
            return
        with open_log(log_dir) as log:
            while owner.active(token):
                status, last_line = wait_for_exit(owner, token, log)
                if status in (0, 2, 5) or (status == 1 and last_line.startswith("error=role_denied ")):
                    return
                if status != 4:
                    code = 128 - status if status < 0 else status
                    owner.log(log, f"event=waiter_retry status={code}")
                deadline = time.monotonic() + RETRY_DELAY
                while owner.active(token) and time.monotonic() < deadline:
                    time.sleep(CHECK_INTERVAL)


def main() -> None:
    os.umask(0o077)
    local_state = os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state"
    requests = Path(local_state) / "orch/inbox/supervisors"
    action, delivery, *arguments = sys.argv[1:]
    codex_thread = os.environ.get("CODEX_THREAD_ID")
    pid = int(os.environ["ORCH_INBOX_PID"])
    owner = Owner(
        pid=pid,
        terminal=os.environ["HC_TERMINAL_ID"],
        thread=codex_thread or os.environ["ANTIGRAVITY_CONVERSATION_ID"],
        request=requests / f"{'codex' if codex_thread else 'agy'}.{pid}.request",
        delivery=delivery,
    )
    if action == "--supervise":
        (token,) = arguments
        supervise(owner, token)
        return
    if action != "--detach" or arguments:
        raise SystemExit("usage: detached-inbox.py --detach DELIVERY")

    try:
        help_result = subprocess.run(
            ["orch", "inbox", "wait", "--help"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False,
        )
    except FileNotFoundError:
        return
    if help_result.returncode != 0:
        return
    requests.mkdir(parents=True, exist_ok=True)

    # Publish replacement synchronously in SessionStart. A successor waits on the
    # old supervisor's lock; only the old supervisor can terminate its own waiter.
    with NamedTemporaryFile(mode="w", encoding="ascii", dir=requests, delete=False) as request:
        token = Path(request.name).name
        request.write(token)
    Path(request.name).replace(owner.request)
    subprocess.Popen(
        [sys.executable, __file__, "--supervise", owner.delivery, token],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        start_new_session=True,
    )


if __name__ == "__main__":
    main()
