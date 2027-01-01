"""No production paths, remote requests, Docker tags or accounts."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
from unittest import mock

spec = importlib.util.spec_from_file_location("upgrade", "deploy/upgrade.py")
u = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)
docker = u.docker


@contextlib.contextmanager
def fails(*errors):
    try:
        yield
    except errors or (u.Error,) as error:
        if isinstance(error, u.Error) and error.args[0].startswith("simulated"):
            print("rejected:", str(error), flush=True)
        return
    raise AssertionError("expected rejection")


def offline(tmp):
    with contextlib.redirect_stderr(io.StringIO()):
        for args in ("--to v01.0.1", "--rollback --to v1.0.2", "--build-only --check", "--to v1.1.1;exit",
                     "--rollback --build-only", "--to v1.2.3-alpha", "--to v1.2.4294967296", "--fake"):
            with fails(u.Error, SystemExit):
                u.parse(args.split())
    assert u.version("1.10.0") > u.version("1.9.1")
    assert u.parse(["--to", "v1.0.1", "--build-only"]).build_only
    with u.lock(tmp):
        with fails(), u.lock(tmp):
            pass
    with fails():
        u.check_space(tmp, 10**18)
    with fails():
        u.source_version(Path.cwd(), "1.2.9")
    with mock.patch.object(u, "run", side_effect=u.Error("offline")), fails():
        u.release(None)
    with mock.patch.object(u, "run", return_value='{"draft":true,"tag_name":"v1.0.1"}'), fails():
        u.release(None)
    response = json.dumps({"draft":False, "prerelease":False, "tag_name":"v1.0.1",
                           "html_url":"https://github.com/ATMLuck/NapSakuraneko/releases/tag/v1.0.1"})
    with mock.patch.object(u, "run", side_effect=[response, "", response, response, "v1.0.1", "0"*40]), \
            mock.patch.object(u, "remote_commit", return_value="1"*40):
        assert u.release("v1.0.1") == ("1.0.1", "1"*40)
        with fails():
            u.release("v1.0.2")
        with fails():
            u.release("v1.0.1")
    # A real local bare fetch, detached worktree, annotated tag and tag drift.
    repo = tmp/"local"
    repo.mkdir()
    for name in u.TOOLS+["build.sh", "CMakeLists.txt", "vcpkg.json", "webui/package.json"]:
        (repo/name).parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(name, repo/name)
    git = lambda *args: u.run("git", "-C", repo, "-c", "user.name=test", "-c", "user.email=test@invalid", *args)
    git("init", "-q")
    git("add", ".")
    git("commit", "-qm", "fixture")
    v = u.read(repo/"webui/package.json")["version"]
    git("tag", "-a", "v"+v, "-m", "test")
    with mock.patch.object(u, "SOURCE", repo.as_uri()):
        sha = u.remote_commit("v"+v)
        assert sha == git("rev-parse", "HEAD")
        with u.checkout(v, sha) as tree:
            assert tree != repo and (tree/"build.sh").exists()
        with fails(), u.checkout(v, "0"*40):
            pass
    mock_bin = tmp/"bin"
    mock_bin.mkdir()
    for tool, cmd in {"curl":"exit 2", "docker":'case "$1 $2" in "buildx build") touch "$TMPDIR/built";; esac'}.items():
        (mock_bin/tool).write_text("#!/bin/bash\n"+cmd+"\n")
        (mock_bin/tool).chmod(0o700)
    env = dict(os.environ, PATH=str(mock_bin)+":"+os.environ["PATH"], TMPDIR=str(tmp))
    with fails():
        u.run("bash", "build.sh", "--candidate", env=env)
    assert not (tmp/"built").exists() and not list(tmp.glob("napsakuraneko.*"))
    # Verify build.sh saves the image tar to ./.temp on normal builds, skips --candidate, and cleans up on save failure.
    save_bin = tmp/"save-bin"
    save_bin.mkdir()
    (save_bin/"curl").write_text(
        "#!/bin/bash\nout=''\nwhile [[ $# -gt 0 ]]; do\n"
        "  if [[ $1 == --output ]]; then out=$2; shift 2; else shift; fi\ndone\n"
        "if [[ -n $out ]]; then cat >/dev/null; printf 'deb' > \"$out\"; else\n"
        "  printf '{\"data\":{\"url\":\"https://qqdl.gtimg.cn/qqfile/QQNTV2/9.9.38/release/1f13231a/QQ_3.2.36_261216_amd64_01.deb?sign=ok\"}}\\n'\n"
        "fi\n")
    (save_bin/"sha256sum").write_text("#!/bin/bash\nexit 0\n")
    (save_bin/"docker").write_text(
        "#!/bin/bash\nif [[ $1 == save ]]; then\n"
        "  [[ ${FAIL_SAVE:-0} == 1 ]] && exit 1\n"
        "  [[ $2 == --output ]] || exit 2\n"
        "  out=$3; shift 3; printf '%s\\n' \"$*\" > \"$out\"\n"
        "fi\n")
    for tool in ("curl", "sha256sum", "docker"):
        (save_bin/tool).chmod(0o700)
    save_env = dict(os.environ, PATH=str(save_bin)+":"+os.environ["PATH"], TMPDIR=str(tmp))
    u.run("bash", "build.sh", "--candidate", cwd=repo, env=save_env)
    assert not (repo/".temp").exists() and not list(tmp.glob("napsakuraneko.*"))
    u.run("bash", "build.sh", cwd=repo, env=save_env)
    tar = repo/".temp"/f"napsakuraneko-{v}.tar"
    assert tar.is_file() and tar.read_text() == f"napsakuraneko:{v} napsakuraneko:quick\n"
    assert list((repo/".temp").iterdir()) == [tar] and not list(tmp.glob("napsakuraneko.*"))
    with fails():
        u.run("bash", "build.sh", cwd=repo, env=dict(save_env, FAIL_SAVE="1"))
    assert tar.read_text() == f"napsakuraneko:{v} napsakuraneko:quick\n"
    assert list((repo/".temp").iterdir()) == [tar] and not list(tmp.glob("napsakuraneko.*"))
    plan = {"services": {u.SERVICE: {
        "ports": [{"target": 6960, "published": "6960", "protocol": "tcp"}],
        "volumes": [{"type": "volume", "source": "state", "target": "/var/lib/napsakuraneko"}],
        "networks": {"default": None}, "restart": "on-failure"}},
        "volumes": {"state": {"name": "p_state"}}, "networks": {"default": {"name": "p_default"}}}
    assert u.binding(plan)["ports"] == {"6960/tcp": [{"HostIp": "", "HostPort": "6960"}]}
    # Port normalization equates empty, 0.0.0.0 and dual-stack 0.0.0.0+:: hostless binds without blurring loopback or :: only.
    assert u.normalize_ports({"6960/tcp": [{"HostIp": "0.0.0.0", "HostPort": "6960"}]}) == \
        {"6960/tcp": [{"HostIp": "", "HostPort": "6960"}]}
    assert u.normalize_ports({"6960/tcp": [{"HostIp": "0.0.0.0", "HostPort": "6960"}, {"HostIp": "::", "HostPort": "6960"}]}) == \
        {"6960/tcp": [{"HostIp": "", "HostPort": "6960"}]}
    assert u.normalize_ports({"6960/tcp": [{"HostIp": "127.0.0.1", "HostPort": "6960"}]}) == \
        {"6960/tcp": [{"HostIp": "127.0.0.1", "HostPort": "6960"}]}
    assert u.normalize_ports({"6960/tcp": [{"HostIp": "::", "HostPort": "6960"}]}) == \
        {"6960/tcp": [{"HostIp": "::", "HostPort": "6960"}]}
    assert u.normalize_ports({"6960/tcp": None}) == {}
    # environment() preserves wildcard bind as 0.0.0.0 so compose.server.yaml does not fall back to 127.0.0.1.
    sample_info = {
        "project": "p", "mode": "managed", "restart": "on-failure", "bot": "",
        "ports": {"6960/tcp": [{"HostIp": "", "HostPort": "6960"}]},
        "mounts": {
            "/var/lib/napsakuraneko": ["volume", "p_state", True],
            "/home/probe/.config/QQ": ["volume", "p_qq", True],
        },
        "networks": ["ext_net"],
    }
    assert u.environment(sample_info)["NS_WEBUI_BIND"] == "0.0.0.0"
    assert u.environment({**sample_info, "ports": {"6960/tcp": [{"HostIp": "127.0.0.1", "HostPort": "6960"}]}})["NS_WEBUI_BIND"] == "127.0.0.1"
    # render() marks only service-referenced volumes and networks external, dropping unused top-level entries.
    rendered_json = json.dumps({
        "name": "p",
        "services": {
            u.SERVICE: {
                "container_name": u.CLIENT, "image": "napsakuraneko:1.0.1",
                "cap_drop": ["ALL"], "security_opt": ["no-new-privileges:true"],
                "environment": {"NS_CLIENT_SETUP": "managed"}, "restart": "on-failure",
                "ports": [{"target": 6960, "published": "6960", "protocol": "tcp"}],
                "volumes": [
                    {"type": "volume", "source": "state", "target": "/var/lib/napsakuraneko"},
                    {"type": "volume", "source": "qq_profile", "target": "/home/probe/.config/QQ"},
                ],
                "networks": {"astrbot_existing": None},
            },
            "astrbot": {
                "image": "soulter/astrbot:latest",
                "volumes": [{"type": "bind", "source": "/opt/astrbot/data", "target": "/AstrBot/data"}],
                "networks": {"astrbot_existing": None},
            },
        },
        "volumes": {
            "state": {"name": "p_state"}, "qq_profile": {"name": "p_qq"},
            "astrbot_data": {"name": "p_astrbot_data"},
        },
        "networks": {
            "default": {"name": "p_default"},
            "astrbot_existing": {"name": "ext_net", "external": True},
        },
    })
    pair_info = {**sample_info, "bot": "bot-cid"}
    with mock.patch.object(u, "inspect", return_value=["soulter/astrbot:latest", {}]), \
            mock.patch.object(u, "compose", return_value=rendered_json):
        rendered = u.render(pair_info, Path("deploy/compose.quick.yaml"), [], "napsakuraneko:1.0.1")
        assert set(rendered["volumes"]) == {"state", "qq_profile"}
        assert set(rendered["networks"]) == {"astrbot_existing"}
        assert all(v["external"] for v in rendered["volumes"].values())
        assert all(n["external"] for n in rendered["networks"].values())
        with fails():
            u.verify(rendered, {**pair_info, "ports": {"6960/tcp": [{"HostIp": "127.0.0.1", "HostPort": "6960"}]}})
    print("offline checks passed", flush=True)


def auth(route, password, cookie=""):
    # File-mode fixture only. Setup data stays in memory and is never logged or passed in argv.
    data = {"username":"fixture", "password":password} if route != "state" else {}
    if route == "setup":
        data["setupCode"] = docker("exec", u.CLIENT, "cat", "/run/secrets/webui_setup_code")
    body = json.dumps(data) if data else ""
    packet = "\r\n".join([("POST" if data else "GET")+" /api/v1/auth/"+route+" HTTP/1.1",
                          "Host: localhost", "Connection: close", "Content-Type: application/json",
                          "Content-Length: "+str(len(body)), "Cookie: "+cookie, "", body])
    raw = subprocess.run(["docker","exec","-i",u.CLIENT,"bash","-ec",
                          "exec 3<>/dev/tcp/127.0.0.1/6960; cat >&3; cat <&3"],
                         input=packet.encode(), stdout=subprocess.PIPE, timeout=10, check=True)
    header, result = raw.stdout.decode().split("\r\n\r\n")
    assert header.startswith("HTTP/1.1 200") and json.loads(result)["authenticated"] == bool(data)
    if data:
        return header.split("Set-Cookie: ")[1].split(";")[0]


def drill(tmp, before, after, mode):
    name = "ns-f-"+secrets.token_hex(6)
    u.CLIENT = name+"-client"
    u.IMAGE = name
    home = tmp/name
    u.private(home)
    pair = mode == "pair"
    server = mode == "file"
    print("Testing", mode, name, flush=True)
    base = Path.cwd()/("compose.server.yaml" if server else "deploy/compose.quick.yaml")
    overlay = home/"offline.yaml"
    overlay.write_text(f"""
services:
  napsakuraneko:
    container_name: {u.CLIENT}
    ports: !override []
    logging: !override {{driver: none}}
    environment:
      NS_UPDATES_OFFLINE: "1"
  astrbot:
    ports: !override []
    logging: !override {{driver: none}}
""" + ("" if server else "networks:\n  default:\n    internal: true\n"))
    env = {"NS_CLIENT_IMAGE":before}
    args = [name, [base,overlay], pair, env]
    sha = docker("image", "inspect", "--format", '{{index .Config.Labels "org.opencontainers.image.revision"}}', after)
    target = docker("image", "inspect", "--format", '{{index .Config.Labels "org.opencontainers.image.version"}}', after)
    assert u.version(target) and len(sha) == 40
    with contextlib.ExitStack() as cleanup:
        def teardown():
            # Only the disposable project, including any failed Compose replacement.
            containers = docker("ps", "-aq", "--filter", "label="+u.LABEL+"project="+name).split()
            if containers:
                docker("rm", "-f", *containers)
            volumes = docker("volume", "ls", "-q", "--filter", "name=^"+name).split()
            if volumes:
                docker("volume", "rm", *volumes)
            networks = docker("network", "ls", "--format", "{{.Name}}", "--filter", "name=^"+name).split()
            for network in networks:
                docker("network", "rm", network)
            tags = docker("image", "ls", "--format", "{{.Repository}}:{{.Tag}}", name).split()
            if tags:
                docker("image", "rm", *tags)
        cleanup.callback(teardown)
        if server:
            env.update(NS_CLIENT_CONFIG=str(home/"config.json"), NS_ASTRBOT_NETWORK=name+"-net",
                       NS_SECRET_VOLUME=name+"-secret", NS_PROFILE_VOLUME=name+"-qq")
            shutil.copyfile("config/server.example.json", home/"config.json")
            docker("network", "create", "--internal", name+"-net")
            docker("volume", "create", name+"-qq")
            docker("volume", "create", name+"-secret")
            u.volume_tool(before, name+"-secret", "cat /proc/sys/kernel/random/uuid >/data/webui_setup_code; "
                          "chown 11001:11001 /data/webui_setup_code; chmod 400 /data/webui_setup_code", writable=True)
            u.volume_tool(before, name+"-secret", "cat /proc/sys/kernel/random/uuid >/data/onebot_token; "
                          "chown 11001:11001 /data/onebot_token; chmod 400 /data/onebot_token", writable=True)
            (home/"config.json").chmod(0o644)
        plan = json.loads(u.compose(*args, "config", "--format", "json"))
        assert all(not s.get("ports") and s["logging"]["driver"]=="none" for s in plan["services"].values())
        assert all(v["name"].startswith(name) for v in plan["volumes"].values())
        assert all(n["name"].startswith(name) for n in plan["networks"].values())
        docker("tag", after, name+":candidate")
        docker("tag", before, name+":quick")
        u.compose(*args, "up", "-d", "--pull", "never", "--no-build", "--wait", "--wait-timeout", "100")
        info = u.actual()
        version = u.doctor(u.CLIENT)["version"]
        assert u.version(target) > u.version(version)
        u.healthy(u.CLIENT, version, info["image"])
        password = secrets.token_hex(20)
        if server:
            cookie = auth("setup", password)
        docker("exec", u.CLIENT, "touch", "/var/lib/napsakuraneko/.ns-check")
        state = dict(engine="fixture", project=name, pins={}, events=[])
        def act(*options):
            u.deploy(home, state, u.parse(["--yes", *options]), "fixture")
        # Only replace upstream discovery and the expensive build. All Docker,
        # health, compose, backup, recovery and role checks run against real containers.
        run = u.run
        def local(*a, **kw):
            if a[:2] == ("bash", "build.sh"):
                assert a[2:] == ("--candidate",)
                return ""
            return run(*a, **kw)
        cleanup.enter_context(mock.patch.object(u, "run", local))
        cleanup.enter_context(mock.patch.object(u, "release", return_value=(target, sha)))
        cleanup.enter_context(mock.patch.object(u, "remote_commit", return_value=sha))
        cleanup.enter_context(mock.patch.object(u, "checkout", side_effect=lambda *_:contextlib.nullcontext(Path.cwd())))
        cleanup.enter_context(mock.patch.dict(os.environ, NS_CLIENT_IMAGE=name+":quick"))
        if mode == "managed":
            act("--check")
            act("--build-only", "--to", "v"+target)
            assert u.actual() == info and u.image_id(name+":quick") == info["image"]
            assert not (home/"upgrade-history.json").exists()
            with mock.patch.object(u, "backup", side_effect=u.Error("simulated backup failure")), fails():
                act()
            assert u.actual() == info and not state["pending"]
            with mock.patch.object(u, "activate", side_effect=u.Error("simulated creation failure")), fails():
                act()
            assert u.actual() == info and not state["pending"]
            healthy = u.healthy
            def reject_new_client(container, expected, *a, **kw):
                if expected == target and container == u.actual()["cid"]:
                    raise u.Error("simulated startup failure")
                return healthy(container, expected, *a, **kw)
            with mock.patch.object(u, "healthy", reject_new_client), fails():
                act()
            assert not state["pending"] and u.doctor(u.CLIENT)["version"] == version and u.actual()["cid"] != info["cid"]
        act("--to", "v"+target)
        new = u.actual()
        active = state["active"]
        assert u.validated(home, active).is_dir()
        assert u.read(home/"upgrade-history.json")["active"] == active
        with mock.patch.object(u, "release", return_value=(target, sha)):
            act()
            assert u.actual() == new
        if server:
            auth("state", password, cookie)
            auth("login", password)
        assert new["cid"] != info["cid"] and new["bot"] == info["bot"] and new["mounts"] == info["mounts"]
        assert u.image_id(name+":quick") == new["image"] and u.image_id(name+":previous") == info["image"]
        assert u.read(home/"upgrade-history.json")["pending"] is None
        assert all((p.stat().st_mode & 0o077)==0 for p in home.rglob("*") if p.name != "config.json")
        docker("exec", u.CLIENT, "test", "-f", "/var/lib/napsakuraneko/.ns-check")
        # Persisted version is pinned even with an old export in the caller's environment.
        os.environ["NS_CLIENT_IMAGE"] = name+":"+version
        docker("compose", "--env-file", home/"deployment.env", "up", "-d", "--no-deps", "--no-build",
               "--pull", "never", "--force-recreate", "--wait", u.SERVICE)
        u.check_running(home, state["active"])
        docker("exec", u.CLIENT, "test", "-f", "/var/lib/napsakuraneko/.ns-check")
        with mock.patch.object(u, "release", side_effect=AssertionError("must remain offline")):
            if server:
                compatible = u.compatible
                def migrated(old, manifest):
                    volume = old["volumes"]["state"]
                    assert volume == name+"_state"
                    u.volume_tool(after, volume, r"printf '\000\000\000\004' | dd of=/data/state.db bs=1 seek=60 conv=notrunc",
                                  writable=True)
                    return compatible(old, manifest)
                with mock.patch.object(u, "compatible", migrated), mock.patch.object(sys.stdin, "isatty", return_value=False), fails():
                    act("--rollback")
                assert state["pending"]["phase"] == "restore_required"
                state = u.read(home/"upgrade-history.json")
                with fails():
                    act()
                with mock.patch.object(u, "confirm_restore"):
                    act("--rollback")
                assert u.persistence(u.actual()) != u.persistence(info)
                docker("exec", u.CLIENT, "test", "-f", "/var/lib/napsakuraneko/.ns-check")
                auth("login", password)
                restored = u.actual()
                u.render(restored, base, [str(overlay)], name+":"+target, state["active"]["restoredVolumes"])
            else:
                act("--rollback")
                assert u.actual()["mounts"] == info["mounts"] and u.actual()["bot"] == info["bot"]
                assert u.doctor(u.CLIENT)["version"] == version
        print(mode, "passed", flush=True)


with tempfile.TemporaryDirectory(prefix="ns-f-tests-") as directory:
    root = Path(directory)
    offline(root)
    if sys.argv[1:]:
        assert len(sys.argv) in (4,5) and sys.argv[1] == "--docker"
        for choice in ([sys.argv[4]] if len(sys.argv)==5 else ["managed", "pair", "file"]):
            assert choice in ("managed","pair","file")
            drill(root, *sys.argv[2:4], choice)
