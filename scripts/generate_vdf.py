import os, platform, json, subprocess, env, sys, webbrowser, base64

SCRIPT_DIR = os.path.dirname(__file__)
OUT_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, "../out"))
LOG_PATH = os.path.join(OUT_DIR, "logs")
VERSION_PATH = os.path.abspath(os.path.join(SCRIPT_DIR, "../data/Version.json"))
CONFIG_PATH = os.path.abspath(os.path.join(SCRIPT_DIR, "config.json"))
with open(CONFIG_PATH, "r", encoding="utf-8") as f:
    config = json.load(f)
    DEMO = config.get("demo", False)
    PLAYTEST = config.get("playtest", False)

APP_ID = 4481480 if PLAYTEST else 3580480 if DEMO else 3544920

DEPOTS = {
    "windows": {
        "id": str(APP_ID + 1),
        "folder": f"../out/windows{'-demo' if DEMO else ''}{'-playtest' if PLAYTEST else ''}"
    },
    "mac": {
        "id": str(APP_ID + 2),
        "folder": f"../out/mac{'-demo' if DEMO else ''}{'-playtest' if PLAYTEST else ''}"
    },
    "linux": {
        "id": str(APP_ID + 3),
        "folder": f"../out/linux{'-demo' if DEMO else ''}{'-playtest' if PLAYTEST else ''}"
    }
}


def detect_platform():
    if "-p" in sys.argv:
        return ["windows", "mac", "linux"]
    system = platform.system()
    if system == "Windows":
        return ["windows", "linux"]
    elif system == "Darwin":
        return ["mac"]
    else:
        raise RuntimeError(f"Unsupported OS: {system}")


def get_git_info():
    try:
        branch = subprocess.run(
            ["git", "rev-parse", "--abbrev-ref", "HEAD"],
            cwd=os.path.abspath(os.path.join(SCRIPT_DIR, "..")),
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=True,
            text=True
        ).stdout.strip()
        hash = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=os.path.abspath(os.path.join(SCRIPT_DIR, "..")),
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=True,
            text=True
        ).stdout.strip()
        return {
            "branch": branch,
            "hash": hash
        }
    except Exception:
        return "nogit"


def get_build_description():
    try:
        with open(VERSION_PATH, "r", encoding="utf-8") as f:
            version_data = json.load(f)
            version_id = version_data.get("id", "Unnamed Build")
    except Exception as e:
        print(f"Warning: Failed to read Version.json: {e}")
        version_id = "Unnamed Build"

    git_info = get_git_info()
    return f"{version_id} {git_info['branch']}@{git_info['hash']}"


def generate_depot_vdf(depot):
    content_root = os.path.abspath(os.path.join(SCRIPT_DIR, depot["folder"]))
    return f'''"DepotBuildConfig"
{{
    "DepotID" "{depot['id']}"
    "ContentRoot" "{content_root}"
    "FileMapping"
    {{
        "LocalPath" "*"
        "DepotPath" "."
        "recursive" "1"
    }}
    "FileExclusion" "*.pdb"
    "FileExclusion" ".DS_Store"
    "FileExclusion" "node_modules/.bin/*"
    "FileExclusion" "*/node_modules/.bin/*"
}}'''


def get_set_live_branch():
    if "-l" not in sys.argv:
        return ""
    index = sys.argv.index("-l")
    if index + 1 >= len(sys.argv) or sys.argv[index + 1].startswith("-"):
        raise RuntimeError("Missing Steam branch name after -l")
    return sys.argv[index + 1]


def generate_app_build_vdf(platform_keys):
    desc = get_build_description()
    depots_block = "\n".join(
        [f'        "{DEPOTS[key]["id"]}" "depot_build_{DEPOTS[key]["id"]}.vdf"' for key in platform_keys]
    )
    set_live = get_set_live_branch()
    set_live_line = f'\n    "SetLive" "{set_live}"' if set_live else ""
    return f'''"AppBuild"
{{
    "AppID" "{APP_ID}"
    "Desc" "{desc}"
    "BuildOutput" "{LOG_PATH}"{set_live_line}
    "Depots"
    {{
{depots_block}
    }}
}}'''


def write_files(env):
    platform_keys = detect_platform()
    os.makedirs(OUT_DIR, exist_ok=True)

    for key in platform_keys:
        depot = DEPOTS[key]
        path = os.path.join(OUT_DIR, f'depot_build_{depot["id"]}.vdf')
        with open(path, "w", encoding="utf-8") as f:
            f.write(generate_depot_vdf(depot))
        print(f"Wrote {path}")

    app_path = os.path.join(OUT_DIR, f'app_build_{APP_ID}.vdf')
    with open(app_path, "w", encoding="utf-8") as f:
        f.write(generate_app_build_vdf(platform_keys))
    print(f"Wrote {app_path}")
    return app_path


def steam_config_vdf():
    value = os.environ.get("STEAM_CONFIG_VDF") or env.ENV.get("STEAM_CONFIG_VDF")
    if value and value != "STEAM_CONFIG_VDF":
        return value
    return ""


def restore_steam_config(steamcmd_path, home=None):
    encoded = steam_config_vdf()
    if not encoded:
        return
    data = base64.b64decode(encoded)
    steamcmd_dir = os.path.dirname(os.path.abspath(steamcmd_path)) if os.path.sep in steamcmd_path or (os.path.altsep and os.path.altsep in steamcmd_path) else os.getcwd()
    config_paths = [os.path.join(steamcmd_dir, "config", "config.vdf")]
    # Linux SteamCMD reads cached credentials from $HOME/Steam/config, not the install dir.
    if platform.system() != "Windows":
        steam_home = home or os.environ.get("HOME") or os.path.expanduser("~")
        config_paths.append(os.path.join(steam_home, "Steam", "config", "config.vdf"))
        config_paths.append(os.path.join(steam_home, ".steam", "steam", "config", "config.vdf"))
    for config_path in config_paths:
        os.makedirs(os.path.dirname(config_path), exist_ok=True)
        with open(config_path, "wb") as f:
            f.write(data)
        os.chmod(config_path, 0o600)


def steam_login_args():
    username = env.get("STEAM_USERNAME")
    password = env.get("STEAM_PASSWORD")
    guard_code = env.get("STEAM_GUARD_CODE")
    args = ["+login", username]
    if steam_config_vdf():
        return args
    if password and password != "STEAM_PASSWORD":
        args.append(password)
        if guard_code and guard_code != "STEAM_GUARD_CODE":
            args.append(guard_code)
    return args


def redact_login_args(args):
    redacted = []
    hide_next = 0
    for arg in args:
        if hide_next:
            redacted.append("********")
            hide_next -= 1
            continue
        redacted.append(arg)
        if arg == "+login":
            hide_next = 2 if env.get("STEAM_PASSWORD") not in ("", "STEAM_PASSWORD", None) else 0
    return redacted


if __name__ == "__main__":
    env.load()
    app_path = write_files(env)
    steamcmd = env.get("STEAMCMD")
    if steamcmd == "STEAMCMD":
        steamcmd = "steamcmd"
    cmd = [
        steamcmd,
        *steam_login_args(),
        "+run_app_build", app_path,
        "+quit"
    ]

    if "-u" in sys.argv:
        steamcmd_dir = os.path.join(OUT_DIR, ".steam")
        os.makedirs(steamcmd_dir, exist_ok=True)

        child_env = os.environ.copy()
        child_env["HOME"] = steamcmd_dir
        restore_steam_config(
            steamcmd if os.path.isabs(steamcmd) or os.path.exists(steamcmd) else os.path.join(os.getcwd(), steamcmd),
            home=steamcmd_dir,
        )

        result = subprocess.run(cmd, cwd=OUT_DIR, env=child_env)
        if result.returncode != 0:
            sys.exit(result.returncode)
    else:
        print("\nRun this command to upload build:\n")
        steam_home = os.path.join(OUT_DIR, ".steam")
        printable = " ".join([cmd[0], *redact_login_args(cmd[1:-3]), *cmd[-3:]])
        if platform.system() == "Windows":
            print(f'set "HOME={steam_home}" && ' + printable)
        else:
            print(f'HOME="{steam_home}" ' + printable)

    if "-s" in sys.argv and not os.environ.get("CI"):
        url = "https://partner.steamgames.com/apps/builds/" + str(APP_ID)
        if platform.system() == "Windows":
            os.startfile(url)
        else:
            webbrowser.open(url)
