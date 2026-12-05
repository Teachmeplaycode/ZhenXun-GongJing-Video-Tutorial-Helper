"""One isolated test invocation. The application compares stdout with the expected result."""
import json
import os
import resource
import selectors
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

OUTPUT_LIMIT = 32 * 1024


def child_limits():
    resource.setrlimit(resource.RLIMIT_FSIZE, (8 << 20, 8 << 20))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))


def run(command, timeout, data=b""):
    started = time.monotonic()
    deadline = started + timeout
    verdict = "executed"
    with tempfile.TemporaryFile() as stdin, selectors.DefaultSelector() as selector:
        stdin.write(data)
        stdin.seek(0)
        with subprocess.Popen(command, stdin=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              start_new_session=True, preexec_fn=child_limits) as process:
            output = {process.stdout: bytearray(), process.stderr: bytearray()}
            for stream in output:
                selector.register(stream, selectors.EVENT_READ)
            try:
                while selector.get_map():
                    remaining = deadline - time.monotonic()
                    if remaining <= 0 or not (ready := selector.select(remaining)):
                        verdict = "time_limit"
                        break
                    for key, _ in ready:
                        chunk = os.read(key.fd, 4096)
                        if not chunk:
                            selector.unregister(key.fileobj)
                            continue
                        buffer = output[key.fileobj]
                        buffer.extend(chunk[:max(0, OUTPUT_LIMIT - len(buffer))])
                        if len(buffer) == OUTPUT_LIMIT:
                            verdict = "output_limit"
                            break
                    if verdict != "executed":
                        break
                if verdict == "executed" and process.wait(timeout=max(0, deadline - time.monotonic())) != 0:
                    verdict = "runtime_error"
            except subprocess.TimeoutExpired:
                verdict = "time_limit"
            finally:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
    return {
        "verdict": verdict,
        "output": output[process.stdout].decode("utf-8", errors="replace"),
        "stderr": output[process.stderr].decode("utf-8", errors="replace"),
        "durationMs": round((time.monotonic() - started) * 1000),
    }


def main():
    payload = json.load(sys.stdin)
    if payload["language"] == "cpp":
        Path("main.cpp").write_text(payload["source"], encoding="utf-8")
        compiled = run(["g++", "-std=c++20", "-O2", "main.cpp", "-o", "solution"], 8)
        if compiled["verdict"] != "executed":
            compiled["verdict"] = "compile_error" if compiled["verdict"] == "runtime_error" else compiled["verdict"]
            return compiled
        command = ["/work/solution"]
    else:
        Path("main.py").write_text(payload["source"], encoding="utf-8")
        command = ["python", "-I", "-B", "/work/main.py"]
    return run(command, 4, payload["input"].encode("utf-8"))


if __name__ == "__main__":
    print(json.dumps(main(), ensure_ascii=False))
