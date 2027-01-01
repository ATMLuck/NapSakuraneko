"""Local Compose upgrade coordinator. Never imported by the WebUI or the image."""
import argparse
import contextlib
import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import runpy
import secrets
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time

ROOT = Path.cwd()
HOME = Path.home() / ".local/share/napsakuraneko"
CLIENT = IMAGE = SERVICE = "napsakuraneko"
REPO = "ATMLuck/NapSakuraneko"
SOURCE = f"https://github.com/{REPO}.git"
PROFILES = {"state": "/var/lib/napsakuraneko", "qq_profile": "/home/probe/.config/QQ"}
SECRET = "/run/secrets"
CONFIG = "/etc/napsakuraneko/config.json"
LABEL = "com.docker.compose."
TOOLS = ["upgrade.sh", "deploy/upgrade.py", "deploy/compose.quick.yaml",
         "deploy/seccomp-qq.json", "compose.server.yaml"]


class Error(Exception):
    pass


def require(value, message):
    if not value:
        raise Error(message)
    return value


def run(*args, cwd=None, env=None, timeout=120, stdin=None, stdout=subprocess.PIPE, visible=False):
    """Capture command results privately. Never echo Docker inspect or Compose diagnostics."""
    try:
        p = subprocess.run(args, cwd=cwd, env=env, stdin=stdin or subprocess.DEVNULL,
                           stdout=None if visible else stdout, stderr=None if visible else subprocess.PIPE,
                           timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise Error(f"{args[0]} 执行异常或超时") from None
    require(p.returncode == 0, f"{args[0]} {args[1]} 执行失败")
    return (p.stdout or b"").decode().strip()


def docker(*args, **kwargs):
    return run("docker", *args, **kwargs)


def write(path, data):
    """Crash-safe replacement on the same filesystem, including the directory entry."""
    if not isinstance(data, bytes):
        data = (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name, path)
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024*1024), b""):
            h.update(chunk)
    return h.hexdigest()


def version(text):
    require(isinstance(text, str) and re.fullmatch(r"(0|[1-9]\d{0,9})(\.(0|[1-9]\d{0,9})){2}", text, re.ASCII),
            "版本号必须为规范的三段数字")
    parts = tuple(map(int, text.split(".")))
    require(max(parts) <= 4294967295, "版本号溢出")
    return parts


def parse(args):
    p = argparse.ArgumentParser(allow_abbrev=False, prog="bash upgrade.sh")
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="仅检查版本")
    mode.add_argument("--build-only", action="store_true", help="只构建和验证候选镜像")
    mode.add_argument("--rollback", action="store_true", help="离线回退")
    p.add_argument("--to", metavar="vX.Y.Z")
    p.add_argument("--yes", action="store_true", help="跳过常规确认，不适用于恢复备份")
    opts = p.parse_args(args)
    if opts.to is not None:
        require(not opts.rollback and opts.to.startswith("v"), "--to 需要正式版标签且不可与 --rollback 同用")
        version(opts.to[1:])
    return opts


def remote_commit(tag):
    ref = "refs/tags/" + tag
    refs = run("git", "ls-remote", "--exit-code", SOURCE, ref, ref+"^{}", timeout=40)
    table = {k: v for v, k in (line.split() for line in refs.splitlines())}
    sha = table.get(ref+"^{}", table.get(ref, ""))
    require(re.fullmatch("[0-9a-f]{40}", sha), "无法解析正式标签对应的提交")
    return sha


def release(target):
    suffix = "tags/" + target if target else "latest"
    try:
        body = run("curl", "-qfsS", "--proto", "=https", "--max-time", "20", "--max-filesize", "524288",
                   "-H", "Accept: application/vnd.github+json", "-A", "NapSakuraneko",
                   f"https://api.github.com/repos/{REPO}/releases/{suffix}")
    except Error:
        raise Error("无法确认正式发布，请检查版本是否存在、网络和 GitHub 配额") from None
    data = json.loads(body)
    tag = data["tag_name"]
    require(data["draft"] is False and data["prerelease"] is False and tag.startswith("v")
            and (not target or tag == target) and
            data["html_url"] == f"https://github.com/{REPO}/releases/tag/{tag}", "目标不是本仓库正式发布")
    version(tag[1:])
    sha = remote_commit(tag)
    local = run("git", "-C", ROOT, "tag", "--list", tag)
    if local:
        require(run("git", "-C", ROOT, "rev-parse", "refs/tags/"+tag+"^{commit}") == sha,
                "部署仓库内的同名标签指向不同提交")
    if re.fullmatch("[0-9a-f]{40}", data.get("target_commitish", "")):
        require(sha == data["target_commitish"], "发布提交与标签不一致")
    return tag[1:], sha


def source_version(tree, target):
    text = (tree / "CMakeLists.txt").read_text()
    match = re.search(r"^project\(NapSakuraneko VERSION (\S+) ", text, re.M)
    require(match and match[1] == target and read(tree/"webui/package.json")["version"] == target
            and read(tree/"vcpkg.json")["version-string"] == target, "标签、核心、依赖清单和 WebUI 版本不一致")
    for file in TOOLS + ["build.sh"]:
        require((tree/file).is_file() and not (tree/file).is_symlink(), "目标缺少正式升级工具或部署文件")


@contextlib.contextmanager
def checkout(target, sha):
    # Fetch into a disposable object database, leaving even FETCH_HEAD in the operator's clone alone.
    with tempfile.TemporaryDirectory(prefix="ns-source-") as tmp:
        git = Path(tmp)/"objects.git"
        tree = Path(tmp)/"source"
        run("git", "init", "--bare", git)
        run("git", "-C", git, "fetch", "--no-tags", "--depth=1", SOURCE, f"refs/tags/v{target}", timeout=300)
        require(run("git", "-C", git, "rev-parse", "FETCH_HEAD^{commit}") == sha, "标签在下载期间发生变化")
        run("git", "-C", git, "worktree", "add", "--detach", tree, sha)
        source_version(tree, target)
        yield tree


def inspect(container, fields):
    def item(key):
        if key.startswith("label:"):
            return '{{json (index .Config.Labels "'+LABEL+key[6:]+'")}}'
        return "{{json ."+key+"}}"
    template = "[" + ",".join(map(item, fields)) + "]"
    return json.loads(docker("inspect", "--type", "container", "--format", template, container))


def image_id(image):
    return docker("image", "inspect", "--format", "{{.Id}}", image)


def doctor(container):
    return json.loads(docker("exec", container, "napsakuraneko", "doctor", "--json", timeout=8))


def healthy(container, expected, img, seconds=90):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        status, health, actual = inspect(container, ["State.Status", "State.Health.Status", "Image"])
        require(actual == img and status == "running" and health != "unhealthy", "镜像或容器健康检查失败")
        if health == "healthy":
            d = doctor(container)
            require(d["version"] == expected and d["storageHealthy"] and d["webuiEnabled"]
                    and d["live"] and not d["access"]["validation"], "核心版本、数据库或 WebUI 异常")
            if d["bridge"]:
                docker("exec", container, "bash", "-ec", r"""
get() {
    exec 3<>/dev/tcp/127.0.0.1/6960
    printf 'GET %s HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n' "$1" >&3
    cat <&3
    exec 3>&-
}
get /healthz | grep -q '"live":true'
index=$(get /)
grep -q 'HTTP/1.1 200' <<< "$index"
js=$(grep -oE '/assets/[A-Za-z0-9_-]+\.js' <<< "$index" | head -1)
test -n "$js"
get "$js" | grep -q 'HTTP/1.1 200'
""", timeout=8)
                return d
        time.sleep(1)
    raise Error("等待 Healthcheck 或 QQ 桥接超时")


def verify_candidate(tree, target, sha):
    ident = image_id(IMAGE+":candidate")
    meta = docker("image", "inspect", "--format",
                  '{{.Os}}/{{.Architecture}} {{index .Config.Labels "org.opencontainers.image.version"}} '
                  '{{index .Config.Labels "org.opencontainers.image.revision"}}', ident)
    require(meta == f"linux/amd64 {target} {sha}", "候选镜像平台、版本或提交不符")
    name = "ns-candidate-"+secrets.token_hex(8)
    seccomp = tree/"deploy/seccomp-qq.json"
    with contextlib.ExitStack() as resources:
        mounts = []
        for key, dest in PROFILES.items():
            vol = name+"-"+key
            docker("volume", "create", vol)
            resources.callback(docker, "volume", "rm", vol)
            mounts += ["-v", vol+":"+dest]
        cid = docker("run", "--pull=never", "-d", "--name", name, "--network=none", "--log-driver=none",
                     "--cap-drop=ALL", "--init", "--shm-size=512m", "--ulimit", "core=0",
                     "--security-opt=no-new-privileges:true", "--security-opt=seccomp="+str(seccomp),
                     "--tmpfs", "/run/napsakuraneko:uid=11001,gid=11001,mode=0700,size=64m",
                     "--health-cmd=napsakuraneko status >/dev/null 2>&1", "--health-interval=3s",
                     "--env", "NS_UPDATES_OFFLINE=1", *mounts, ident)
        resources.callback(docker, "rm", "-f", cid)
        d = healthy(cid, target, ident)
        a = d["access"]
        require(not d["online"] and d["wsState"] == "waiting_token" and not any(
            a[k] for k in ("allowAllGroups", "allowAllPrivate", "privateCount", "groupCount")),
            "候选默认配置不符合隔离要求")
    return ident


def preflight():
    require(sys.version_info >= (3, 9) and platform.system() == "Linux" and platform.machine() == "x86_64",
            "需要 Linux x86_64 / WSL2 和 Python 3.9+")
    for tool in ("docker", "git", "curl", "bash", "sha256sum", "tar", "gzip", "flock"):
        require(shutil.which(tool), "缺少工具 "+tool)
    docker("buildx", "version")
    docker("compose", "version")
    context = docker("context", "show")
    endpoint = docker("context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}")
    require(endpoint.startswith("unix://") and not os.environ.get("DOCKER_HOST", "").startswith(("ssh:", "tcp:")),
            "仅支持本地 Docker 上下文")
    host = docker("info", "--format", "{{.OSType}}/{{.Architecture}} {{.ID}}")
    require(host.startswith("linux/x86_64 "), "需要 linux/amd64 Docker Engine")
    return context, host.split()[1]


def private(path):
    require(not path.is_symlink(), "升级目录不能是符号链接")
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    st = path.stat()
    require(st.st_uid == os.getuid() and st.st_mode & 0o077 == 0 and os.access(path, os.W_OK),
            "升级目录须为当前用户私有且可写 (0700)")


@contextlib.contextmanager
def lock(home):
    private(home)
    with (home/"upgrade.lock").open("a") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Error("另一个升级或回滚任务正在运行") from None
        yield


def check_space(home, needed=0):
    require(shutil.disk_usage(home).free >= needed+256*1024**2, "备份目录空间不足")
    require(shutil.disk_usage(tempfile.gettempdir()).free >= 512*1024**2, "源码和下载临时目录空间不足")


def exclusive(volumes, owner=""):
    for name in volumes:
        docker("volume", "inspect", "--format", "{{.Name}}", name)
        ids = docker("ps", "-aq", "--no-trunc", "--filter", "volume="+name).split()
        require(all(i == owner for i in ids), "QQ 或状态卷也被其他容器引用，停止操作")


def bot_id(project):
    return docker("ps", "-aq", "--no-trunc", "--filter", "label="+LABEL+"project="+project,
                  "--filter", "label="+LABEL+"service=astrbot")


def normalize_ports(ports):
    result = {}
    for key, entries in (ports or {}).items():
        by_port = {}
        for entry in entries or []:
            ip = entry.get("HostIp") or ""
            by_port.setdefault(str(entry["HostPort"]), set()).add(ip)
        normalized = []
        for host_port, ips in sorted(by_port.items()):
            if ips <= {"", "0.0.0.0"} or ips in ({"", "::"}, {"0.0.0.0", "::"}, {"", "0.0.0.0", "::"}):
                normalized.append({"HostIp": "", "HostPort": host_port})
            else:
                for ip in sorted(ips):
                    normalized.append({"HostIp": ip, "HostPort": host_port})
        if normalized:
            result[key] = normalized
    return result


def actual():
    cid, img, project, service, files, mounts, networks, ports, security, restart, directory = inspect(CLIENT, [
        "Id", "Image", "label:project", "label:service", "label:project.config_files",
        "Mounts", "NetworkSettings.Networks", "HostConfig.PortBindings", "HostConfig.SecurityOpt",
        "HostConfig.RestartPolicy.Name", "label:project.working_dir"])
    require(service == SERVICE and re.fullmatch("[a-z0-9][a-z0-9_-]*", project), "无法确定 Compose 项目")
    require(files and not any("test.yaml" in x for x in files.split(",")), "不支持临时联调清单")
    mounted = {m["Destination"]: [m["Type"], m.get("Name") or m["Source"], m["RW"]] for m in mounts
               if m["Type"] != "tmpfs"}
    paths = set(mounted)
    require(paths in (set(PROFILES.values()), set(PROFILES.values()) | {CONFIG, SECRET}), "未识别的部署挂载")
    for path in PROFILES.values():
        require(mounted[path][0] == "volume" and mounted[path][2], "持久卷不可用")
    if CONFIG in paths:
        require(mounted[CONFIG][::2] == ["bind", False] and mounted[SECRET][::2] == ["volume", False],
                "配置或令牌未以只读方式挂载")
    require("no-new-privileges:true" in security, "客户端权限策略异常")
    sandbox = next(json.loads(s[8:]) for s in security if s.startswith("seccomp="))
    return dict(cid=cid, image=img, project=project, files=files.split(","), cwd=directory,
                mounts=mounted, networks=sorted(networks), ports=normalize_ports(ports), sandbox=sandbox,
                restart=restart, mode="file" if CONFIG in paths else "managed", bot=bot_id(project))


def persistence(info):
    return {key: info["mounts"][path][1] for key, path in PROFILES.items()}


def binding(plan):
    service = plan["services"][SERVICE]
    ports = {}
    for port in service.get("ports", []):
        key = str(port["target"])+"/"+port.get("protocol", "tcp")
        ports.setdefault(key, []).append({"HostIp": port.get("host_ip", ""), "HostPort": port["published"]})
    mounts = {}
    for mount in service["volumes"]:
        source = mount["source"]
        if mount["type"] == "volume":
            source = plan["volumes"][source]["name"]
        mounts[mount["target"]] = [mount["type"], source, not mount.get("read_only", False)]
    return dict(mounts=mounts, networks=sorted(plan["networks"][n]["name"] for n in service["networks"]),
                ports=normalize_ports(ports), restart=service.get("restart") or "no")


def verify(plan, info):
    s = plan["services"][SERVICE]
    require(plan["name"] == info["project"] and s["container_name"] == CLIENT, "项目或容器名不匹配")
    require(set(plan["services"]) <= {SERVICE, "astrbot"} and bool(info["bot"]) == ("astrbot" in plan["services"]),
            "AstrBot 依赖关系发生变化")
    require(s["environment"].get("NS_CLIENT_SETUP") == info["mode"] and not s.get("privileged")
            and not s.get("entrypoint") and not s.get("command") and s["cap_drop"] == ["ALL"]
            and not s.get("cap_add") and "no-new-privileges:true" in s["security_opt"], "客户端权限或启动方式不符")
    for key, value in binding(plan).items():
        require(value == info[key], "编排与实际部署不符："+key)
    for service in plan["services"].values():
        require(not service.get("secrets") and not service.get("env_file") and not service.get("configs")
                and not service.get("labels") and not service.get("entrypoint") and not service.get("command")
                and set(service.get("environment", {})) <= {"NS_CLIENT_SETUP", "NS_UPDATES_OFFLINE"},
                "不保存含自定义凭据或命令的编排")


def compose(project, files, pair, env, *args, directory=None):
    cmd = ["compose", "-p", project, "--env-file", "/dev/null"]
    if directory:
        cmd += ["--project-directory", directory]
    for file in files:
        cmd += ["-f", file]
    if pair:
        cmd += ["--profile", "pair"]
    clean = {k: v for k, v in os.environ.items() if not k.startswith(("COMPOSE_", "NS_"))}
    return docker(*cmd, *args, env={**clean, **env}, timeout=130)


def environment(info):
    env = {"NS_CLIENT_SETUP": info["mode"], "NS_RESTART_POLICY": info["restart"]}
    web = info["ports"].get("6960/tcp", [])
    if web:
        env.update(NS_WEBUI_PORT=web[0]["HostPort"], NS_WEBUI_BIND=web[0]["HostIp"] or "0.0.0.0")
    if info["mode"] == "file":
        env.update(NS_CLIENT_CONFIG=info["mounts"][CONFIG][1], NS_PROFILE_VOLUME=persistence(info)["qq_profile"],
                   NS_SECRET_VOLUME=info["mounts"][SECRET][1], NS_ASTRBOT_NETWORK=info["networks"][0])
    if info["bot"]:
        img, ports = inspect(info["bot"], ["Config.Image", "HostConfig.PortBindings"])
        env["NS_ASTRBOT_IMAGE"] = img
        ui = normalize_ports(ports).get("6185/tcp", [])
        if ui:
            env.update(NS_ASTRBOT_PORT=ui[0]["HostPort"], NS_ASTRBOT_BIND=ui[0]["HostIp"] or "0.0.0.0")
    return env


def render(info, base, overrides, ref, restored=False):
    env = dict(environment(info), NS_CLIENT_IMAGE=ref)
    plan = json.loads(compose(info["project"], [base, *overrides], info["bot"], env, "config", "--format", "json",
                              directory=base.parent))
    s = plan["services"][SERVICE]
    s.pop("build", None)
    require(s["image"] == ref, "覆盖文件阻止镜像切换")
    s["pull_policy"] = "never"
    # Never allow Compose to silently create a new account volume or network.
    used_volumes = {m["source"] for svc in plan["services"].values()
                    for m in svc.get("volumes", []) if m.get("type") == "volume"}
    used_networks = {net for svc in plan["services"].values()
                     for net in (svc.get("networks") or {})}
    plan["volumes"] = {k: {"name": spec["name"], "external": True}
                       for k, spec in plan.get("volumes", {}).items() if k in used_volumes}
    plan["networks"] = {k: {"name": spec["name"], "external": True}
                        for k, spec in plan.get("networks", {}).items() if k in used_networks}
    if restored:
        # The recorded, verified fresh restore volumes supersede Compose's original defaults.
        for key, volume in persistence(info).items():
            plan["volumes"][key]["name"] = volume
    verify(plan, info)
    return plan


def sandbox(plan, base):
    options = plan["services"][SERVICE]["security_opt"]
    path = next(item[8:] for item in options if item.startswith("seccomp="))
    return read(base.parent/path)


def release_dir(home, rec):
    version(rec["version"])
    return home/"releases"/(rec["version"] + ("-"+rec["restored"] if rec.get("restored") else ""))


def save_release(home, rec, tree, plan, security):
    directory = release_dir(home, rec)
    private(directory)
    for name in TOOLS:
        write(directory/name, (tree/name).read_bytes())
    write(directory/"seccomp-qq.json", security)
    s = plan["services"][SERVICE]
    # Compose omits zero-valued soft/hard limits on every JSON round-trip, including restore.
    if s.get("ulimits", {}).get("core") == {}:
        s["ulimits"]["core"] = 0
    s["security_opt"] = ["no-new-privileges:true", "seccomp="+str(directory/"seccomp-qq.json")]
    # Escape literal dollars on the second Compose parse.
    write(directory/"compose.yaml", json.dumps(plan, ensure_ascii=False, indent=2).replace("$", "$$").encode())
    rec["checks"] = {file: digest(directory/file) for file in [*TOOLS, "compose.yaml", "seccomp-qq.json"]}


def validated(home, rec):
    directory = release_dir(home, rec)
    for file, sha in rec["checks"].items():
        require(digest(directory/file) == sha, "已保存的升级工具或部署文件发生变化")
    return directory


def invoke(home, rec, *args):
    directory = validated(home, rec)
    return compose(rec["project"], [directory/"compose.yaml"], rec["bot"], {"NS_CLIENT_IMAGE": rec["ref"]}, *args)


def plan_for(home, rec):
    plan = json.loads(invoke(home, rec, "config", "--format", "json"))
    require(plan["services"][SERVICE]["image"] == rec["ref"], "持久化镜像引用不符")
    return plan


def persist(home, rec):
    directory = validated(home, rec)
    env = {"COMPOSE_FILE": str(directory/"compose.yaml"), "COMPOSE_PROJECT_NAME": rec["project"],
           "COMPOSE_PROFILES": "pair" if rec["bot"] else "", "NS_CLIENT_IMAGE": rec["ref"]}
    require(not any(re.search(r"['\r\n]", v) for v in env.values()), "部署路径包含不支持的字符")
    write(home/"deployment.env", "".join(f"{k}='{v}'\n" for k, v in env.items()).encode())


def volume_tool(img, volume, command, *, writable=False, **io):
    docker("volume", "inspect", "--format", "{{.Name}}", volume)
    return docker("run", "-i", "--pull=never", "--rm", "--network=none", "--log-driver=none",
                  "--read-only", "--user=0", "--cap-drop=ALL", "--cap-add=DAC_OVERRIDE",
                  "--cap-add=CHOWN", "--cap-add=FOWNER", "--security-opt=no-new-privileges:true",
                  "--mount", "type=volume,volume-nocopy,src="+volume+",dst=/data"+("" if writable else ",readonly"),
                  "--entrypoint", "bash", img, "-euc", command, timeout=1800, **io)


def backup_size(info):
    # Do not attach a second container to a live QQ profile even for a read-only size check.
    return sum(int(docker("exec", info["cid"], "du", "-s", "-B1", path).split()[0])
               for path in PROFILES.values())


def validate_tar(path, state):
    # Read the complete gzip stream, never extract account paths onto the host.
    import gzip
    schema = None
    with gzip.open(path, "rb") as gz:
        while gz.read(1024*1024):
            pass
    with tarfile.open(path, "r:gz") as archive:
        for entry in archive:
            require(not entry.name.startswith("/") and ".." not in Path(entry.name).parts, "备份路径异常")
            if state and entry.name == "./state.db":
                require(entry.isfile(), "数据库文件异常")
                header = archive.extractfile(entry).read(100)
                require(header.startswith(b"SQLite format 3\0"), "SQLite 文件头异常")
                schema = int.from_bytes(header[60:64], "big")
    require(not state or schema, "未找到数据库版本")
    return schema


def backup(home, old, info, folder):
    private(folder)
    directory = validated(home, old)
    for file in ("compose.yaml", "seccomp-qq.json"):
        write(folder/file, (directory/file).read_bytes())
    volumes = persistence(info)
    manifest = dict(project=old["project"], image=old["image"], version=old["version"],
                    configVersion=2, volumes=volumes, checks={})
    for key, volume in volumes.items():
        out = folder/(key+".tar.gz")
        with out.open("xb") as f:
            volume_tool(old["image"], volume, "tar --numeric-owner -C /data -czf - .", stdout=f)
            os.fsync(f.fileno())
        schema = validate_tar(out, key == "state")
        if schema:
            manifest["schema"] = schema
    for file in ("compose.yaml", "seccomp-qq.json", "state.tar.gz", "qq_profile.tar.gz"):
        manifest["checks"][file] = digest(folder/file)
    write(folder/"manifest.json", manifest)
    return digest(folder/"manifest.json")


def verify_backup(point):
    folder = Path(point["backup"])
    require(point["checksum"] == digest(folder/"manifest.json"), "回滚清单校验失败")
    manifest = read(folder/"manifest.json")
    old = point["old"]
    require(manifest["project"] == old["project"] and manifest["image"] == old["image"]
            and manifest["volumes"] == old["volumes"], "回滚点与部署不匹配")
    for name, sha in manifest["checks"].items():
        require(digest(folder/name) == sha, "备份校验失败")
    return manifest


def compatible(old, manifest):
    # On a clean stop the schema is in the SQLite header. An outstanding WAL/journal
    # or an unknown format is not evidence of backwards compatibility.
    try:
        header = volume_tool(old["image"], old["volumes"]["state"], """
cd /data
test ! -s state.db-wal && test ! -s state.db-journal
od -An -j60 -N4 -tu1 state.db
""")
        schema = int.from_bytes(bytes(map(int, header.split())), "big")
        return schema == manifest["schema"] == 3 and manifest["configVersion"] == 2
    except Error:
        return False


def confirm_restore(point):
    print("需要从", point["time"], "的备份恢复到独立卷。此后产生的配置、聊天映射、登录和业务记录将不在恢复卷中。"
          "保留现有卷。请核对未决发件，切勿重发。")
    require(sys.stdin.isatty() and input("输入 RESTORE 确认数据回退：") == "RESTORE",
            "未确认恢复，已保留现场。请核对后再执行 --rollback")


def restore(home, old, point):
    confirm_restore(point)
    folder = Path(point["backup"])
    plan = plan_for(home, old)
    batch = secrets.token_hex(8)
    for key in PROFILES:
        name = f"{old['project']}-restore-{batch}-{key}"
        require(not docker("volume", "ls", "-q", "--filter", "name=^"+name+"$"), "恢复卷已存在")
        docker("volume", "create", name)
        with (folder/(key+".tar.gz")).open("rb") as data:
            volume_tool(old["image"], name, "tar --same-owner --numeric-owner -C /data -xzpf -",
                        writable=True, stdin=data)
        plan["volumes"][key] = {"name": name, "external": True}
        old["volumes"][key] = name
    # Write to a separate location so an interrupted restore never invalidates the original.
    directory = release_dir(home, old)
    old["restored"] = batch
    old["restoredVolumes"] = True
    save_release(home, old, directory, plan, read(directory/"seccomp-qq.json"))
    require(binding(plan_for(home, old)) == binding(plan), "恢复卷未正确映射")


def wait_idle(cid):
    for _ in range(65):
        d = doctor(cid)
        if not any([d["work"]["items"], d["work"]["wsItems"], d["images"]["pending"]]):
            return
        time.sleep(1)
    raise Error("仍有在途工作，请暂停上游任务后重试")


def stop(cid):
    docker("stop", "-t", "15", cid, timeout=30)
    status, code = inspect(cid, ["State.Status", "State.ExitCode"])
    require(status == "exited" and code == 0, "未能正常停止客户端")


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def event(home, state, phase):
    point = state["pending"]
    point["phase"] = phase
    state["events"].append(dict(time=now(), phase=phase, backup=point["backup"],
                                source=point["old"]["version"], target=point["new"]["version"],
                                sha=point["new"]["sha"], image=point["new"]["image"],
                                previousImage=point["old"]["image"]))
    write(home/"upgrade-history.json", state)
    print(phase, flush=True)


def activate(home, rec):
    require(image_id(rec["image"]) == rec["image"], "所需本地镜像不存在")
    docker("tag", rec["image"], rec["ref"])
    require(image_id(rec["ref"]) == rec["image"], "镜像标签已变化")
    invoke(home, rec, "up", "-d", "--no-deps", "--no-build", "--pull", "never", "--force-recreate",
           "--wait", "--wait-timeout", "90", SERVICE)
    check_running(home, rec)


def check_running(home, rec):
    info = actual()
    verify(plan_for(home, rec), info)
    require(info["bot"] == rec["bot"] and info["sandbox"] == read(validated(home, rec)/"seccomp-qq.json"),
            "AstrBot 或 seccomp 发生变化")
    healthy(info["cid"], rec["version"], rec["image"])
    exclusive(rec["volumes"].values(), info["cid"])


def commit(home, state, rec, phase):
    point = state["pending"]
    success = phase == "upgraded"
    if success:
        docker("tag", point["old"]["image"], IMAGE+":previous")
        state["rollback"] = point
    elif phase == "rolled_back":
        state.pop("rollback", None)
    docker("tag", rec["image"], IMAGE+":quick")
    require(image_id(IMAGE+":quick") == rec["image"], "quick 标签不匹配")
    persist(home, rec)
    check_running(home, rec)
    state["active"] = rec
    state["pending"] = None
    state["events"].append(dict(time=now(), phase=phase, version=rec["version"], image=rec["image"],
                                backup=point["backup"], sha=rec["sha"]))
    write(home/"upgrade-history.json", state)
    print(phase, rec["version"], "请重新登录 WebUI，按需确认 QQ 登录。")
    print("持久部署参数", home/"deployment.env")


def recover(home, state):
    import copy
    point = state["pending"]
    old = copy.deepcopy(point.get("recovery", point["old"]))
    new = point["new"]
    require(old["bot"] == bot_id(old["project"]), "AstrBot 实例发生变化")
    require(image_id(old["image"]) == old["image"], "原镜像不存在")
    if point.get("manual"):
        require(image_id(IMAGE+":previous") == old["image"], "previous 与回滚点不符")
    plan = plan_for(home, old)
    ids = docker("ps", "-aq", "--no-trunc", "--filter", "name=^/"+CLIENT+"$").split()
    if ids:
        info = actual()
        if info["image"] == new["image"]:
            verify(plan_for(home, new), info)
        else:
            verify(plan, info)
        require(info["image"] in (old["image"], new["image"]), "当前实例与操作记录不符")
        exclusive(old["volumes"].values(), info["cid"])
        status = inspect(info["cid"], ["State.Status"])[0]
        if info["image"] == old["image"]:
            if status == "exited":
                docker("start", info["cid"])
            check_running(home, old)
            if point.get("manual") or point["phase"] == "recovering":
                commit(home, state, old, "rolled_back" if point.get("manual") else "recovered")
                return
            state["pending"] = None
            state["events"].append(dict(time=now(), phase="resumed", version=old["version"]))
            write(home/"upgrade-history.json", state)
            print("原客户端已恢复")
            return
        if point.get("manual") and status == "running":
            wait_idle(info["cid"])
        if status in ("running", "restarting"):
            docker("stop", "-t", "15", info["cid"])
        require(inspect(info["cid"], ["State.Status"])[0] in ("exited", "created"), "新容器未停止")
    else:
        exclusive(old["volumes"].values())
    manifest = verify_backup(point)
    if not point.get("recovery") and not compatible(old, manifest):
        event(home, state, "restore_required")
        restore(home, old, point)
        point["recovery"] = old
    exclusive(old["volumes"].values(), ids[0] if ids else "")
    event(home, state, "recovering")
    activate(home, old)
    commit(home, state, old, "rolled_back" if point.get("manual") else "recovered")


def prune(home, state):
    # Only remove known, superseded successful batches. Never prune Docker globally.
    successes = [e for e in state["events"] if e["phase"] == "upgraded"]
    for entry in successes[:-2]:
        folder = Path(entry["backup"])
        if folder.parent == home/"backups" and (folder/"manifest.json").is_file() and not folder.is_symlink():
            shutil.rmtree(folder)
    keep = {release_dir(home, state["active"]), release_dir(home, state["rollback"]["old"])}
    for e in state["events"]:
        if e["phase"] == "switching":
            folder = home/"releases"/e["source"]
            if folder not in keep and (folder/"compose.yaml").is_file() and not folder.is_symlink():
                shutil.rmtree(folder)


def deploy(home, state, opts, engine):
    pending = state.get("pending")
    if pending:
        print("上一次中断阶段", pending["phase"], "备份位置", pending["backup"])
        require(opts.rollback, "请先核对容器与卷，再用 --rollback 恢复")
        recover(home, state)
        return
    info = actual()
    require(info["project"] == state["project"] and engine == state["engine"], "项目或 Docker 引擎已变化")
    exclusive(persistence(info).values(), info["cid"])
    old = state.get("active")
    if old:
        require(info["image"] == old["image"] and old["bot"] == info["bot"],
                "部署与上次记录不一致")
        verify(plan_for(home, old), info)
        require(read(validated(home, old)/"seccomp-qq.json") == info["sandbox"], "seccomp 已变化")
    if opts.rollback:
        point = require(state.get("rollback"), "无本地回滚点")
        verify_backup(point)
        require(old and image_id(IMAGE+":previous") == point["old"]["image"], "previous 镜像不匹配")
        print("离线回滚", old["version"], "→", point["old"]["version"])
        confirm(opts)
        state["pending"] = dict(point, manual=True)
        event(home, state, "rollback_requested")
        recover(home, state)
        return
    d = doctor(info["cid"])
    current = d["version"]
    version(current)
    require(not old or old["version"] == current, "记录与当前版本不一致")
    require(d["mode"] == "client" and d["webuiEnabled"] and not d["access"]["validation"] and d["storageHealthy"],
            "禁止操作受限、无 WebUI 或异常部署")
    target, sha = release(opts.to)
    print(f"项目 {info['project']}  {info['mode']}  pair={bool(info['bot'])}  v{current} → v{target}  {sha}")
    require(state["pins"].get(target, sha) == sha, "已有同名标签指向不同提交")
    if version(target) <= version(current):
        print("当前版本相同或领先，无需升级")
        return
    if opts.check:
        return
    healthy(info["cid"], current, info["image"])
    docker("exec", info["cid"], "test", "-s", PROFILES["state"]+"/state.db")
    running_ref = inspect(info["cid"], ["Config.Image"])[0]
    require(running_ref not in (IMAGE+":candidate", IMAGE+":previous", IMAGE+":"+target),
            "当前实例使用候选、回滚或目标标签，拒绝覆盖")
    engine_free = docker("run", "--rm", "--network=none", "--read-only", "--cap-drop=ALL",
                         "--pull=never", "--entrypoint", "df", info["image"], "-B1", "--output=avail", "/")
    require(int(engine_free.split()[-1]) >= 2*1024**3, "Docker 可用空间不足 2 GiB")
    check_space(home, backup_size(info))
    overrides = old["overrides"] if old else info["files"][1:]
    if not old:
        source_version(ROOT, current)
        base = Path(info["files"][0])
        require(base.name in ("compose.quick.yaml", "compose.yaml", "compose.server.yaml") and base.is_absolute(),
                "未识别部署清单")
        require((base.name == "compose.server.yaml") == (info["mode"] == "file"), "部署模式不一致")
        old_plan = render(info, base, overrides, IMAGE+":"+current)
        require(sandbox(old_plan, base) == info["sandbox"], "原始 seccomp 与容器不匹配")
        revision = docker("image", "inspect", "--format",
                          '{{index .Config.Labels "org.opencontainers.image.revision"}}', info["image"])
        old = record(info, current, info["image"], revision if re.fullmatch("[0-9a-f]{40}", revision) else "", overrides)
    print("仅构建并隔离验证候选镜像" if opts.build_only else "先隔离验证，再停机备份并仅替换客户端")
    confirm(opts)
    with checkout(target, sha) as tree:
        rel = "deploy/compose.quick.yaml" if info["mode"] == "managed" else "compose.server.yaml"
        plan = render(info, tree/rel, overrides, IMAGE+":"+target, old.get("restoredVolumes", False))
        security = sandbox(plan, tree/rel)
        run("bash", "build.sh", "--candidate", cwd=tree, timeout=5400, visible=True)
        img = verify_candidate(tree, target, sha)
        require(remote_commit("v"+target) == sha, "构建期间标签发生变化")
        new = record(info, target, img, sha, overrides)
        new["restoredVolumes"] = old.get("restoredVolumes", False)
        require(actual() == info and image_id(IMAGE+":candidate") == img, "构建期间部署或候选镜像发生变化")
        docker("tag", img, new["ref"])
        if opts.build_only:
            write(home/"candidate.json", {"version": target, "sha": sha, "image": img})
            print("候选镜像已验证，运行实例未变更")
            return
        if not state.get("active"):
            save_release(home, old, ROOT, old_plan, info["sandbox"])
        save_release(home, new, tree, plan, security)
    verify(plan_for(home, new), info)
    verify(plan_for(home, old), info)
    check_space(home, backup_size(info))
    wait_idle(info["cid"])
    require(actual() == info and image_id(new["ref"]) == img, "切换前实例发生变化")
    exclusive(persistence(info).values(), info["cid"])
    folder = home/"backups"/(time.strftime("%Y%m%d-%H%M%S")+"-"+secrets.token_hex(4))
    point = dict(old=old, new=new, backup=str(folder), time=now())
    state["pins"][target] = sha
    state["pending"] = point
    event(home, state, "stopping")
    try:
        stop(info["cid"])
        event(home, state, "backing_up")
        exclusive(persistence(info).values(), info["cid"])
        point["checksum"] = backup(home, old, info, folder)
        verify_backup(point)
        event(home, state, "switching")
        activate(home, new)
        event(home, state, "verified")
        commit(home, state, new, "upgraded")
    except Exception:
        if state.get("pending"):
            print("切换中止，核实本地回滚点")
            recover(home, state)
        raise
    prune(home, state)


def record(info, ver, img, revision, overrides):
    return dict(version=ver, ref=IMAGE+":"+ver, image=img, sha=revision, project=info["project"],
                bot=info["bot"], mode=info["mode"], volumes=persistence(info), overrides=overrides)


def confirm(opts):
    if not opts.yes:
        require(sys.stdin.isatty() and input("确认执行？[y/N] ").lower() in ("y", "yes"), "已取消")


def main():
    os.umask(0o077)
    opts = parse(sys.argv[1:])
    context, engine = preflight()
    print("Docker 上下文", context)
    require(not HOME.resolve().is_relative_to(ROOT.resolve()), "升级数据必须保存在工作区外")
    with lock(HOME):
        path = HOME/"upgrade-history.json"
        if path.exists():
            state = read(path)
            require(state["engine"] == engine, "切换了 Docker 引擎，请恢复原上下文")
        else:
            state = dict(engine=engine, project=actual()["project"], pins={}, events=[])
        # A failed build never updates the active deployment. Pin verified candidates separately.
        if (HOME/"candidate.json").exists():
            candidate = read(HOME/"candidate.json")
            state["pins"].setdefault(candidate["version"], candidate["sha"])
        if state.get("active"):
            src = validated(HOME, state["active"])/"deploy/upgrade.py"
            saved = runpy.run_path(str(src))
            try:
                saved["deploy"](HOME, state, opts, engine)
            except saved["Error"] as error:
                raise Error(str(error)) from None
        else:
            deploy(HOME, state, opts, engine)


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError):
        sys.exit("操作中断，请先查看升级记录和容器状态。")
    except Error as error:
        sys.exit("upgrade.sh: "+str(error))
    except Exception as error:
        sys.exit("upgrade.sh: "+type(error).__name__+"。请检查部署文件、卷、权限及升级记录。")
