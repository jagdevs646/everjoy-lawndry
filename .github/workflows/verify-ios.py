import json
import os
import subprocess
import time
from pathlib import Path

bundle = "com.everjoy.lawndry"
directory = Path(os.environ["RUNNER_TEMP"])
app = directory / "everjoy-ios/Build/Products/Debug-iphonesimulator/App.app"


def simctl(*args, timeout=40, env=None):
    return subprocess.run(
        ["xcrun", "simctl", *args], check=True, capture_output=True,
        text=True, timeout=timeout, env=env
    ).stdout.strip()


def until(description, limit, action):
    deadline = time.monotonic() + limit
    while True:
        try:
            return action()
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
            if time.monotonic() > deadline:
                print(error.stderr or str(error), flush=True)
                raise RuntimeError(description) from error
            time.sleep(5)


devices = json.loads(simctl("list", "devices", "available", "--json"))["devices"]
iphones = [d for group in devices.values() for d in group if d["name"].startswith("iPhone")]
phone = next((p for p in iphones if p["name"] == "iPhone 16e"), iphones[0])
udid = phone["udid"]
print(f"Booting {phone['name']}", flush=True)
simctl("boot", udid, timeout=120)
# Installing the app and launching it can succeed before the boot-status command
# finishes waiting for the simulator's unrelated system migrations.
until("Simulator app installation did not become available", 330, lambda: simctl("install", udid, str(app)))
print("Installed Everjoy", flush=True)
pid = until("Everjoy did not launch", 90, lambda: simctl("launch", udid, bundle))
print(f"Launched {pid}", flush=True)
container = Path(simctl("get_app_container", udid, bundle, "data"))
result = container / "Documents/sign-in-verification.txt"
deadline = time.monotonic() + 100
while not result.is_file() and time.monotonic() < deadline:
    time.sleep(1)
message = result.read_text() if result.is_file() else "No WKWebView verification result"
print(message, flush=True)
if not message.startswith("PASS iOS WKWebView:"):
    try:
        print(simctl("spawn", udid, "log", "show", "--last", "4m", "--predicate",
                     'eventMessage CONTAINS "Everjoy simulator sign-in check"'), flush=True)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        print(error, flush=True)
    raise SystemExit(1)
simctl("io", udid, "screenshot", str(directory / "everjoy-ios-simulator.png"))
