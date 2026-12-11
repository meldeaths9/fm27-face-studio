"""AI 그림 연결: 무료 웹 연동 / 무료 자동(Cloudflare) / 구독(ChatGPT Codex CLI) / API 키.

모든 자동 방식은 generate(...) -> PIL.Image 하나로 통일한다.
"""
from __future__ import annotations

import base64
import io
import json
import os
import logging
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

log = logging.getLogger("providers")

from PIL import Image

from . import gemini

PROVIDERS = [
    # id, 이름, 묶음, 사진 참고 가능, 설명
    {"id": "web_gemini", "name": "제미나이 웹", "group": "free_web", "ref": True,
     "url": "https://gemini.google.com/app", "desc": "프롬프트를 복사하고 제미나이를 열어요. 무료 계정으로 하루 여러 장."},
    {"id": "codex", "name": "ChatGPT 구독 (Codex CLI)", "group": "sub", "ref": True,
     "desc": "ChatGPT 구독 사용량으로 생성. Codex CLI 설치와 로그인이 필요해요. (실험 기능)"},
    {"id": "local", "name": "내 PC 그림도구", "group": "local", "ref": True,
     "desc": "내 그래픽카드로 그려요. 요금 없음. 'AI로 한꺼번에 그리기'에서 설치해요."},
    {"id": "gemini", "name": "Google Gemini API", "group": "api", "ref": True,
     "desc": "쓴 만큼 요금. 결제를 등록한 키가 필요해요."},
    {"id": "openai", "name": "OpenAI API", "group": "api", "ref": True,
     "desc": "쓴 만큼 요금 (gpt-image)."},
    {"id": "xai", "name": "xAI (그록) API", "group": "api", "ref": False,
     "desc": "쓴 만큼 요금 (Grok Imagine)."},
]
BY_ID = {p["id"]: p for p in PROVIDERS}
DEFAULT_MODELS = {
    "gemini": "gemini-3.1-flash-image",
    "openai": "gpt-image-2",
    "xai": "grok-imagine-image-2.0",
}

# 설정 화면에서 고르는 모델 (이름, 1장 값 USD · 1024px 기준, 2026-11 요금표)
MODEL_CHOICES = {
    "gemini": [
        {"id": "gemini-3.1-flash-image", "name": "나노 바나나 2 · 기본, 추천", "usd": 0.067, "small_usd": 0.045},
        {"id": "gemini-nano-banana-2.1", "name": "나노 바나나 2.1 · 새 모델", "usd": 0.034},
        {"id": "gemini-3.1-flash-lite-image", "name": "나노 바나나 2 라이트 · 싸고 빠름", "usd": 0.034},
        {"id": "gemini-3-pro-image", "name": "나노 바나나 프로 · 가장 좋은 품질, 비쌈", "usd": 0.134},
    ],
}


class ProviderError(Exception):
    pass


def _http(url: str, body: bytes, headers: dict, timeout: int = 180) -> dict:
    req = urllib.request.Request(url, data=body, method="POST", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="ignore")
        try:
            j = json.loads(raw)
            msg = (j.get("error") or {}).get("message") if isinstance(j.get("error"), dict) else None
            msg = msg or j.get("error") or (j.get("errors") or [{}])[0].get("message") or raw[:400]
        except Exception:
            msg = raw[:400]
        raise ProviderError(f"HTTP {e.code}: {msg}") from None
    except urllib.error.URLError as e:
        raise ProviderError(f"연결 실패: {e.reason}") from None


def _multipart(fields: dict, files: list[tuple[str, str, bytes, str]]) -> tuple[bytes, str]:
    boundary = "----fs" + uuid.uuid4().hex
    out = io.BytesIO()
    for k, v in fields.items():
        out.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    for name, filename, data, mime in files:
        out.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{filename}"\r\n'
                  f"Content-Type: {mime}\r\n\r\n".encode())
        out.write(data)
        out.write(b"\r\n")
    out.write(f"--{boundary}--\r\n".encode())
    return out.getvalue(), f"multipart/form-data; boundary={boundary}"


def _png_bytes(im: Image.Image, max_side: int = 1024) -> bytes:
    im = im.convert("RGB")
    im.thumbnail((max_side, max_side), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def _b64_image(data: str) -> Image.Image:
    if "," in data[:80]:
        data = data.split(",", 1)[1]
    return Image.open(io.BytesIO(base64.b64decode(data))).convert("RGBA")


def _fetch_image(url: str) -> Image.Image:
    req = urllib.request.Request(url, headers={"User-Agent": "FM27FaceStudio"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return Image.open(io.BytesIO(r.read())).convert("RGBA")


def _images_response(j: dict) -> Image.Image:
    for item in j.get("data") or []:
        if item.get("b64_json"):
            return _b64_image(item["b64_json"])
        if item.get("url"):
            return _fetch_image(item["url"])
    raise ProviderError("이미지가 오지 않았어요: " + json.dumps(j, ensure_ascii=False)[:300])


# ------------------------------------------------------------------ 자동 방식들
def _photos(photo) -> list:
    if photo is None:
        return []
    return [p for p in (photo if isinstance(photo, (list, tuple)) else [photo]) if p is not None]


def gen_openai(cfg: dict, prompt: str, photo) -> Image.Image:
    key = cfg.get("key", "").strip()
    if not key:
        raise ProviderError("need_key")
    model = cfg.get("model") or DEFAULT_MODELS["openai"]
    headers = {"Authorization": f"Bearer {key}"}
    photos = _photos(photo)
    if photos:
        body, ctype = _multipart({"model": model, "prompt": prompt, "size": "1024x1024"},
                                 [("image[]", f"ref{i}.png", _png_bytes(ph), "image/png") for i, ph in enumerate(photos)])
        headers["Content-Type"] = ctype
        return _images_response(_http("https://api.openai.com/v1/images/edits", body, headers))
    headers["Content-Type"] = "application/json"
    body = json.dumps({"model": model, "prompt": prompt, "size": "1024x1024"}).encode()
    return _images_response(_http("https://api.openai.com/v1/images/generations", body, headers))


def gen_xai(cfg: dict, prompt: str, photo: Image.Image | None) -> Image.Image:
    key = cfg.get("key", "").strip()
    if not key:
        raise ProviderError("need_key")
    body = json.dumps({"model": cfg.get("model") or DEFAULT_MODELS["xai"], "prompt": prompt,
                       "response_format": "b64_json", "aspect_ratio": "1:1"}).encode()
    return _images_response(_http("https://api.x.ai/v1/images/generations", body,
                                  {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}))


def gen_gemini(cfg: dict, prompt: str, photo: Image.Image | None) -> Image.Image:
    key = cfg.get("key", "").strip()
    if not key:
        raise ProviderError("need_key")
    try:
        return gemini.generate(key, cfg.get("model") or DEFAULT_MODELS["gemini"], prompt, photo, size=str(cfg.get("size") or ""))
    except gemini.GeminiError as e:
        msg = str(e)
        if "429" in msg or "quota" in msg.lower():
            msg += "\n\n무료 키로는 제미나이 이미지 생성이 안 돼요. 결제를 등록하거나 '제미나이 웹'을 써 주세요."
        raise ProviderError(msg) from None


def codex_path() -> str | None:
    return shutil.which("codex") or shutil.which("codex.cmd")


def gen_codex(cfg: dict, prompt: str, photo) -> Image.Image:
    exe = codex_path()
    if not exe:
        raise ProviderError("Codex CLI를 찾지 못했어요. 'npm i -g @openai/codex' 설치 후 'codex login'으로 로그인해 주세요.")
    work = Path(tempfile.mkdtemp(prefix="fs_codex_"))
    # "-": 프롬프트는 표준 입력으로 (한글·줄바꿈·따옴표가 codex.cmd 인자로 넘어가면 깨진다). 사진(-i)보다 앞에 둔다
    # --full-auto 는 새 Codex 에서 없어졌다 → 같은 뜻인 --sandbox workspace-write 를 쓴다
    args = [exe, "exec", "--skip-git-repo-check", "--sandbox", "workspace-write", "-C", str(work), "-"]
    for i, ph in enumerate(_photos(photo)):
        ref = work / f"reference{i}.png"
        ref.write_bytes(_png_bytes(ph))
        args += ["-i", str(ref)]
    task = ("Use $imagegen to create one square image for this request, then save the final PNG as "
            f"result.png in the current directory. Request: {prompt}")
    start = time.time()
    try:
        proc = subprocess.run(args, input=task, capture_output=True, text=True, encoding="utf-8", errors="replace",
                              timeout=420, cwd=str(work), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired:
        raise ProviderError("Codex 응답이 너무 오래 걸려요(7분 초과).") from None
    except OSError as e:
        raise ProviderError(f"Codex CLI를 실행하지 못했어요: {e}") from None
    log.info("codex 종료 코드 %s\n%s", proc.returncode, (proc.stderr or "")[-2000:])
    out = (proc.stderr or "") + (proc.stdout or "")
    if "unexpected argument '--sandbox'" in out:          # 아주 옛날 Codex
        args[args.index("--sandbox"):args.index("--sandbox") + 2] = ["--full-auto"]
        proc = subprocess.run(args, input=task, capture_output=True, text=True, encoding="utf-8", errors="replace",
                              timeout=420, cwd=str(work), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        out = (proc.stderr or "") + (proc.stdout or "")

    def _since(ps):
        res = []
        for p in ps:
            try:
                if not p.name.startswith("reference") and p.stat().st_mtime >= start - 1:
                    res.append(p)
            except OSError:
                pass
        return sorted(res, key=lambda p: p.stat().st_mtime, reverse=True)

    # 윈도우 샌드박스가 작업 폴더에 복사한 result.png 는 권한 때문에 앱이 못 열 때가 많다
    # → Codex 가 그림을 처음 저장한 원본(~/.codex/generated_images/...)을 먼저 연다
    import re as _re
    home = Path(os.environ.get("CODEX_HOME") or (Path.home() / ".codex")) / "generated_images"
    cands: list[Path] = []
    for raw in _re.findall(r"generated_images[\\/]+([^\\/'\"\s]+)[\\/]+([^\\/'\"\s]+?\.png)", out):
        p = home / raw[0] / raw[1]
        if p not in cands and p.exists():
            cands.append(p)
    cands = cands[::-1]                                   # 마지막에 말한 그림이 최종본
    m = _re.search(r"session id:\s*([0-9a-fA-F-]{16,})", out)
    if m and (home / m.group(1)).is_dir():
        cands += [p for p in _since((home / m.group(1)).rglob("*.png")) if p not in cands]
    cands += [p for p in _since(work.rglob("*.png")) if p not in cands]
    if home.is_dir():
        cands += [p for p in _since(home.rglob("*.png"))[:1] if p not in cands]
    if not cands:
        log.info("codex 그림 후보 없음 (session=%s, home=%s)", m.group(1) if m else None, home)
    err = None
    for p in cands:
        try:
            im = Image.open(p)
            im.load()
            return im.convert("RGBA")
        except OSError as e:
            err = e
            log.warning("codex 그림 열기 실패 %s: %s", p, e)
    tail = out.strip()[-500:]
    if err is not None:
        raise ProviderError(f"Codex가 그린 그림을 열지 못했어요 ({err}).\n" + tail)
    lim = codex_limit(out)
    if lim:
        raise ProviderError(lim)
    raise ProviderError("Codex가 이미지를 만들지 못했어요.\n" + tail)


def codex_limit(out: str) -> str:
    """ChatGPT 구독의 이미지 한도에 걸렸으면 언제 풀리는지 넣은 안내. 아니면 빈 문자열."""
    import re as _re
    if "usage_limit_reached" not in out and "usage limit has been reached" not in out.lower():
        return ""
    when = ""
    m = _re.search(r'resets_at[\\"]*\s*:\s*(\d{9,11})', out)
    if m:
        import datetime as _dt
        t = _dt.datetime.fromtimestamp(int(m.group(1)))
        ampm = "오전" if t.hour < 12 else "오후"
        h = t.hour % 12 or 12
        when = f" {t.month}월 {t.day}일 {ampm} {h}시 {t.minute}분쯤 다시 쓸 수 있어요."
    return "GPT 구독 그림 한도를 다 썼어요." + when + "\n그 전에 그리려면 그리기 도구를 '웹사이트(제미나이)'나 '내 PC'로 바꿔 주세요."


def drawtool_root(cfg: dict | None = None):
    from . import drawtool
    from pathlib import Path as _P
    d = (cfg or {}).get("dir") or ""
    return _P(d) if d else drawtool.default_root()


def gen_local(cfg: dict, prompt: str, photo) -> Image.Image:
    from . import drawtool
    import tempfile
    root = drawtool_root(cfg)
    dt = drawtool.DrawTool(root)
    if not dt.installed():
        raise ProviderError("그림도구가 설치되지 않았어요. 'AI로 한꺼번에 그리기'에서 설치해 주세요.")
    refs = photo if isinstance(photo, (list, tuple)) else ([photo] if photo is not None else [])
    out = (root / "tmp")
    out.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(suffix=".png", dir=str(out))
    os.close(fd)
    try:
        drawtool.runner(root).draw(prompt, [r for r in refs if r is not None], Path(name),
                                   key=str(cfg.get("model") or "std"))
        im = Image.open(name)
        im.load()
        return im.convert("RGBA")
    except RuntimeError as e:
        raise ProviderError(str(e)) from None
    finally:
        try:
            os.unlink(name)
        except OSError:
            pass


GENERATORS = {"local": gen_local, "openai": gen_openai, "xai": gen_xai,
              "gemini": gen_gemini, "codex": gen_codex}


def generate(pid: str, cfg: dict, prompt: str, photo) -> Image.Image:
    if pid not in GENERATORS:
        raise ProviderError("이 방식은 자동 생성이 아니에요.")
    if photo is not None and not BY_ID[pid]["ref"]:
        photo = None
    return GENERATORS[pid](cfg, prompt, photo)


def status(pid: str, cfg: dict) -> str:
    """설정 화면에 보일 상태 글."""
    p = BY_ID.get(pid, {})
    if p.get("group") == "free_web":
        return "바로 사용"
    if pid == "codex":
        return "설치됨" if codex_path() else "설치 안 됨"
    if pid == "local":
        from . import drawtool
        return "설치됨" if drawtool.DrawTool(drawtool_root(cfg)).installed() else "설치 필요"
    return "키 있음" if cfg.get("key") else "키 없음"


def save_reference(photo: Image.Image, name: str = "참고사진") -> Path:
    """웹 연동용: 참고 사진을 임시 파일로 저장 (사이트에 붙여넣기 쉽게)."""
    d = Path(tempfile.gettempdir()) / "FM27FaceStudio"
    d.mkdir(exist_ok=True)
    p = d / f"{name}.png"
    p.write_bytes(_png_bytes(photo, 1536))
    return p


def reveal(path: Path) -> None:
    if os.name == "nt":
        subprocess.Popen(["explorer", "/select,", str(path)])
