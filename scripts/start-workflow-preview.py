"""Start one isolated JobBored dashboard and API pair from a Finder shortcut."""

import argparse
import fcntl
import json
import os
from pathlib import Path
import shutil
import secrets
import socket
import subprocess
import sys
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
LOCAL = "127.0.0.1"
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def read_json(url):
    with HTTP.open(url, timeout=1) as response:
        return json.load(response)


def find_node():
    candidates = [shutil.which("node"), *sorted((Path.home() / ".nvm/versions/node").glob("v24.*/bin/node"), reverse=True)]
    for candidate in candidates:
        if candidate and os.access(candidate, os.X_OK):
            version = subprocess.check_output([str(candidate), "-p", "process.versions.node"], text=True)
            if int(version.split(".")[0]) >= 24:
                return str(candidate)
    raise RuntimeError("Install Node 24 or newer to open JobBored.")


def preview_directory():
    configured = os.environ.get("JOBBORED_PREVIEW_DIR")
    if configured:
        return Path(configured).expanduser().resolve()
    git_dir = subprocess.check_output(["git", "rev-parse", "--absolute-git-dir"], cwd=ROOT, text=True).strip()
    return Path(git_dir) / "workflow-preview-v1"


def check_service(service, port, instance):
    origin = f"http://{LOCAL}:{port}"
    if service == "api":
        status = read_json(origin + "/api/workflow/health")
        return (status.get("ok") is True and status.get("workflow") == "job-bored-workflow.v1"
                and status.get("previewInstance") == instance)
    status = read_json(urllib.request.Request(origin + "/__proxy/ping", headers={"Origin": origin}))
    return status.get("ok") is True and status.get("desktopVersion") == instance


def ensure_service(service, script, port, node, runtime, env):
    receipt = runtime / (service + ".json")
    try:
        previous = json.loads(receipt.read_text())
        if previous.get("port") == port and previous.get("instance") and check_service(service, port, previous["instance"]):
            return previous["pid"]
    except (OSError, KeyError, ValueError):
        pass
    with socket.socket() as probe:
        if probe.connect_ex((LOCAL, port)) == 0:
            raise RuntimeError(f"Port {port} is already in use. Choose a different preview port or close its owning process.")
    log = runtime / (service + ".log")
    instance = "workflow-preview-" + secrets.token_hex(12)
    process_env = {**env, "PORT": str(port), "JOBBORED_PREVIEW_INSTANCE": instance, "JOBBORED_DESKTOP_VERSION": instance}
    with log.open("ab") as stream:
        process = subprocess.Popen([node, str(script)], cwd=ROOT, env=process_env,
                                   stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT,
                                   start_new_session=True, close_fds=True)
    try:
        for _ in range(100):
            if process.poll() is not None:
                break
            try:
                if check_service(service, port, instance):
                    receipt.write_text(json.dumps({"pid": process.pid, "port": port, "instance": instance}))
                    return process.pid
            except (OSError, ValueError):
                pass
            time.sleep(0.15)
        raise RuntimeError(f"The preview {service} did not become ready. See {log}.")
    except BaseException:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=8)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--no-open", action="store_true", help="Verify the services without opening the browser")
    options = parser.parse_args()
    node = find_node()
    runtime = preview_directory()
    runtime.mkdir(parents=True, exist_ok=True, mode=0o700)
    settings_path = runtime / "settings.json"
    settings = json.loads(settings_path.read_text()) if settings_path.is_file() else {}
    web = int(os.environ.get("JOBBORED_PREVIEW_WEB_PORT", "8107"))
    api = int(os.environ.get("JOBBORED_PREVIEW_API_PORT", settings.get("apiPort", "3867")))
    workflow_name = settings.get("workflowDirectory", "workflow")
    if not isinstance(workflow_name, str) or not workflow_name.startswith("workflow") or Path(workflow_name).name != workflow_name:
        raise ValueError("The workflow directory must be inside the local preview runtime.")
    if web == api or not all(0 < port <= 65535 for port in (web, api)):
        raise RuntimeError("The dashboard and API need two distinct TCP ports.")
    url = f"http://{LOCAL}:{web}"
    api_url = f"http://{LOCAL}:{api}"
    with (runtime / "launcher.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        config_path = runtime / "config.js"
        config = {"jobBoredApiUrl": api_url, "jobPostingScrapeUrl": api_url,
                  "atsScoringServerUrl": api_url + "/api/ats-scorecard",
                  "roleWorkflowApiBaseUrl": api_url, "roleWorkflowEnabled": True, "roleWorkflowFixture": True}
        preview_roles = runtime / "roles.json"
        if preview_roles.is_file():
            roles = json.loads(preview_roles.read_text())
            if not isinstance(roles, list):
                raise ValueError(f"Expected a list of preview roles in {preview_roles}.")
            config["roleWorkflowPreviewRoles"] = roles
        config_path.write_text("window.COMMAND_CENTER_CONFIG = " + json.dumps(config) + ";\n")
        # Build a local environment so existing live service or credential settings cannot leak into the preview.
        env = {key: os.environ[key] for key in ("PATH", "HOME", "TMPDIR", "LANG") if key in os.environ}
        fixture = ROOT / "tests/fixtures/workflow-preview"
        env.update({"JOBBORED_PREVIEW": "1", "JOBBORED_WORKFLOW": "1", "JOBBORED_DESKTOP": "1",
                    "JOBBORED_HOME": str(runtime / "home"), "HERMES_HOME": str(runtime / "hermes"),
                    "JOBBORED_EDITORIAL_CONTENT_PATH": str(fixture / "content.json"),
                    "JOBBORED_EDITORIAL_LEDGER_PATH": str(fixture / "ledger.json"),
                    "JOBBORED_EDITORIAL_STYLE_PATH": str(fixture / "style.md"),
                    "JOBBORED_WORKFLOW_DIR": str(runtime / workflow_name),
                    "JOBBORED_DASHBOARD_CONFIG_PATH": str(config_path), "JOBBORED_API_PORT": str(api),
                    "COMMAND_CENTER_TLS": "false", "HTTPS": "false", "LISTEN_HOST": LOCAL,
                    "COMMAND_CENTER_LISTEN_HOST": LOCAL, "COMMAND_CENTER_ALLOWED_ORIGINS": url})
        role_profiles = runtime / "role-profiles.json"
        if role_profiles.is_file():
            env["JOBBORED_PREVIEW_ROLE_PROFILES_PATH"] = str(role_profiles)
        chromium = os.environ.get("JOBBORED_CHROMIUM_PATH")
        if not chromium:
            installed = list((Path.home() / "Library/Caches/ms-playwright").glob(
                "chromium_headless_shell-*/chrome-headless-shell-mac-*/chrome-headless-shell"))
            if installed:
                chromium = str(max(installed, key=lambda path: path.stat().st_mtime))
        if chromium:
            env["JOBBORED_CHROMIUM_PATH"] = chromium
            env["JOBBORED_CHROMIUM_SANDBOX"] = "1"
            env["JOBBORED_CHROMIUM_SINGLE_PROCESS"] = "1"
        api_pid = ensure_service("api", ROOT / "server/index.mjs", api, node, runtime, env)
        web_pid = ensure_service("dashboard", ROOT / "dev-server.mjs", web, node, runtime, env)
    print(f"JobBored preview ready at {url}/ (dashboard {web_pid}, workflow API {api_pid}).", flush=True)
    if not options.no_open:
        subprocess.run(["/usr/bin/open", url + "/"], check=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as exc:
        sys.exit(str(exc))
