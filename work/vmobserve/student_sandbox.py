"""Local teaching sandbox. No network, host writable mounts or command input."""
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

MAX_SOURCE = 16384


def validate_submission(code, rounds):
    if type(rounds) is not int or not 1 <= rounds <= 5:
        raise ValueError("重复轮数应为 1 至 5。")
    if not isinstance(code, str) or not code.strip() or len(code.encode("utf-8")) > MAX_SOURCE:
        raise ValueError("请填写 course_touch，源码上限为 16 KiB。")
    # This endpoint only accepts the worksheet's C loop exercise. Reject line
    # splicing, directives, strings and arbitrary calls before invoking GCC.
    if any(ch in code for ch in ("\\", "\0", "?", "\r")):
        raise ValueError("请使用编辑器中的 C 函数模板，不支持转义或续行。")
    # Only this exact, bounded first-line parameter is accepted.
    program = re.sub(r"\A#define COURSE_STEP_PAGES [1248]\n", "", code)
    body = re.sub(r"/\*.*?\*/|//[^\n]*", " ", program, flags=re.S)
    if re.search(r"[^A-Za-z0-9_ \t\n{}()\[\];,+*/%<>=!&|\-]|<%|%>|%:|<:|:>", body):
        raise ValueError("请保留 course_touch 定义，只允许首行的 COURSE_STEP_PAGES 设置为 1、2、4 或 8。")
    if not re.match(r"\s*static\s+size_t\s+course_touch\s*\(", body):
        raise ValueError("请保留模板开头的 static size_t course_touch 函数签名。")
    depth = 0
    closed = False
    for char in body:
        if closed and not char.isspace():
            raise ValueError("只提交一个 course_touch 函数。")
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            closed = depth <= 0
        elif depth == 0 and char == ";":
            raise ValueError("请保留模板函数定义，不要添加全局声明。")
    words = re.findall(r"[a-zA-Z_][a-zA-Z_0-9]*", body)
    calls = re.findall(r"([a-zA-Z_][a-zA-Z_0-9]*)\s*\(", body)
    if (words.count("course_touch") != 1 or any(w.startswith("_") or w in ("asm", "extern") for w in words)
            or set(calls) - {"course_touch", "if", "for", "while", "return", "sizeof", "else"}):
        raise ValueError("一键练习仅支持单个 course_touch 函数中的循环、判断和内存写入，请勿调用外部函数。")
    return code.encode("utf-8")


def student_command(folder, rounds, output):
    """Server chooses all paths and arguments; the submission never enters argv."""
    paths = [Path(__file__), folder, output, Path(__file__).with_name("process_guard.py")]
    prefix = []
    if os.name == "nt":
        names = subprocess.check_output(["wsl.exe", "--list", "--quiet"], timeout=12).decode("utf-16-le")
        names = [n.strip().lstrip("\ufeff") for n in names.splitlines() if n.strip()]
        distro = os.getenv("VMOBSERVE_WSL_DISTRO", "").strip()
        if not distro:
            distro = next((n for n in names if n.startswith("VMObserveTrial-")), "Ubuntu")
        if distro not in names:
            raise ValueError("未找到课程 WSL 或 Ubuntu。请先完成实验环境安装。")
        prefix = ["wsl.exe", "-d", distro, "--exec"]
        paths = [subprocess.check_output([*prefix, "/usr/bin/wslpath", "-a", p.resolve().as_posix()],
                                         timeout=12, stderr=subprocess.PIPE).decode("utf-8").strip()
                 for p in paths]
        if len(paths) != 4 or any(not p.startswith("/") for p in paths):
            raise ValueError("无法定位实验目录，请检查 WSL 挂载。")
        prefix += ["/usr/bin/python3", "-I", "-B", paths[3], "--state", paths[1] + "/wsl-process.json",
                   "--lease", "12", "--grace", "5", "--"]
    elif not sys.platform.startswith("linux"):
        raise ValueError("一键运行需要 Linux 或 Windows WSL2。")
    return [*prefix, "/usr/bin/unshare", "--user", "--map-root-user", "--mount", "--net", "--ipc",
            "--uts", "--pid", "--fork", "--kill-child", "--", "/usr/bin/python3", "-I", "-B",
            str(paths[0]), str(paths[1]), str(rounds), str(paths[2])]


def run_isolated(job, rounds, output):
    # Called only inside a fresh user, PID, mount, IPC and network namespace.
    if os.getpid() != 1 or os.getuid() != 0:
        raise RuntimeError("student namespace unavailable")
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from vmobserve.runner import source_entries
    data = (job / "student.c").read_bytes()
    validate_submission(data.decode("utf-8"), rounds)
    root = job / "isolate"
    root.mkdir()

    def mount(*args):
        subprocess.run(["/usr/bin/mount", "-n", *args], check=True)

    mount("-t", "tmpfs", "-o", "size=128m,nr_inodes=8192,nosuid,nodev", "tmpfs", root)
    for name in ("usr", "etc", "dev", "tmp", "proc", "work"):
        (root / name).mkdir()
    for name in ("bin", "sbin", "lib", "lib64"):
        if Path("/" + name).is_symlink():
            (root / name).symlink_to("usr/" + name)
        elif Path("/" + name).exists():
            raise RuntimeError("requires merged /usr")
    # WSL mounts drivers under /usr/lib. Never inherit those submounts.
    for name in ("bin", "sbin", "include", "lib64", "libexec", "lib/gcc", "lib/x86_64-linux-gnu",
                 "lib/aarch64-linux-gnu", "lib/python3", "lib/python3." + str(sys.version_info.minor)):
        src = Path("/usr") / name
        if src.is_dir():
            dest = root / "usr" / name
            dest.mkdir(parents=True, exist_ok=True)
            mount("--bind", src, dest)
            mount("-o", "remount,bind,ro,nosuid,nodev", dest)
    mount("-t", "proc", "-o", "ro,nosuid,nodev,noexec", "proc", root / "proc")
    (root / "dev/null").touch()
    mount("--bind", "/dev/null", root / "dev/null")
    shutil.copyfile("/etc/os-release", root / "etc/os-release")
    thp = Path("/sys/kernel/mm/transparent_hugepage")
    for path in [thp / name for name in ("enabled", "defrag", "hpage_pmd_size")] + list(thp.glob("hugepages-*/enabled")):
        if path.is_file():
            target = root / path.relative_to("/")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(path.read_text())
    for src, rel in source_entries():
        target = root / "work" / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, target)
    (root / "student.c").write_bytes(data)
    import ctypes
    if ctypes.CDLL(None).prctl(4, 0, 0, 0, 0):  # PR_SET_DUMPABLE, protect supervisor /proc entries
        raise RuntimeError("cannot protect namespace supervisor")
    command = ["/usr/sbin/chroot", str(root), "/usr/bin/setpriv", "--no-new-privs",
               "--bounding-set=-all", "--inh-caps=-all", "--ambient-caps=-all",
               "/usr/bin/prlimit", "--core=0", "--cpu=15", "--as=402653184",
               "--fsize=8388608", "--nofile=128", "--", "/usr/bin/python3", "-I", "-B",
               "/work/run_all.py", "--suite", "course", "--course-code", "student",
               "--student-source", "/student.c", "--repeats", str(rounds), "--timeout", "6"]
    result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            env={"PATH": "/usr/bin:/bin", "HOME": "/tmp", "LANG": "C.UTF-8"}, timeout=150)
    runs = list((root / "work/runs").glob("*"))
    if len(runs) != 1 or not re.fullmatch(r"\d{8}T\d{6}\.\d{6}Z", runs[0].name):
        raise RuntimeError("isolated runner did not produce a report")
    run = runs[0]
    if run.is_symlink() or any(p.is_symlink() or not (p.is_dir() or p.is_file()) for p in run.rglob("*")):
        raise RuntimeError("unexpected output type")
    output.mkdir(exist_ok=True, parents=True)
    stage = job / "result"
    shutil.copytree(run, stage, copy_function=shutil.copyfile)
    destination = output / run.name
    if destination.exists():
        raise RuntimeError("duplicate run")
    stage.rename(destination)
    print("RUN_DIRECTORY=" + str(destination), flush=True)
    return result.returncode


if __name__ == "__main__":
    sys.exit(run_isolated(Path(sys.argv[1]).resolve(), int(sys.argv[2]), Path(sys.argv[3]).resolve()))
