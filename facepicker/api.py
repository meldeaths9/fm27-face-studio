"""화면(HTML)에서 부르는 기능 모음. pywebview가 window.pywebview.api 로 노출한다.

주의: pywebview는 공개 속성을 모두 화면에 노출하려고 훑기 때문에, 내부 상태는 전부 _로 시작.
"""
from __future__ import annotations

import shutil
import base64
import io
import json
import logging
import os
import sys
import threading
import time
import traceback
import uuid
import webbrowser
from pathlib import Path

from PIL import Image, ImageOps

from . import updater, ai_models, appearance, clipboard, faceindex, gamesetup, imaging, prompts, providers, savedata
from .pack import FaceEntry, FacePack, find_conflicts, fm_running, looks_like_newgen
from .people import People, plain
from .settings import Settings, app_data_dir
from .style import STYLE_LABELS, Deco, decorate

VERSION = "2.0.19"
DISPLAY_MAX = 1600   # 화면에 보낼 편집용 사진 최대 크기
log = logging.getLogger("api")


def _data_url(im: Image.Image, fmt: str = "PNG", quality: int = 90) -> str:
    buf = io.BytesIO()
    if fmt == "JPEG":
        im.convert("RGB").save(buf, "JPEG", quality=quality)
        mime = "image/jpeg"
    elif fmt == "WEBP":           # 작은 미리보기: PNG보다 5~10배 작고 투명도 유지
        im.save(buf, "WEBP", quality=quality, method=4)
        mime = "image/webp"
    else:
        im.save(buf, "PNG")
        mime = "image/png"
    return f"data:{mime};base64," + base64.b64encode(buf.getvalue()).decode()


def _from_data_url(data: str) -> Image.Image:
    if "," in data[:100]:
        data = data.split(",", 1)[1]
    im = Image.open(io.BytesIO(base64.b64decode(data)))
    return ImageOps.exif_transpose(im).convert("RGBA")


def _thumb_url(path: Path, size: int = 96) -> str:
    try:
        return _data_url(imaging.thumbnail(Image.open(path), size), "WEBP", 86)
    except Exception:
        return ""



def _extra(prompt: str, meta: dict) -> str:
    """대량 그리기의 '모두에게 덧붙일 말'."""
    ex = str(meta.get("extra") or "").strip()
    return f"{prompt}\n{ex}" if ex else prompt


def _build_no() -> int:
    try:
        from . import buildinfo
        return int(buildinfo.BUILD)
    except Exception:  # noqa: BLE001
        return 0


def _desktop_dir() -> Path:
    """진짜 바탕화면 (OneDrive로 옮긴 PC 포함)."""
    if sys.platform == "win32":
        try:
            import ctypes
            from ctypes import wintypes
            buf = ctypes.create_unicode_buffer(wintypes.MAX_PATH)
            if ctypes.windll.shell32.SHGetFolderPathW(None, 0x0010, None, 0, buf) == 0 and buf.value:   # CSIDL_DESKTOPDIRECTORY
                return Path(buf.value)
        except Exception:  # noqa: BLE001
            pass
    return Path(os.path.expanduser("~")) / "Desktop"

def _clean_uid(raw) -> tuple[str, bool]:
    """'r-2002042946' 같은 입력 → ('2002042946', True)."""
    s = str(raw or "").strip().lower().replace(" ", "")
    prefixed = s.startswith("r-")
    if prefixed:
        s = s[2:]
    return "".join(c for c in s if c.isdigit()), prefixed


# graphics 폴더에 쓰는 일들. 여기서 '파일 없음·권한 없음'이 나면 대부분 Windows 랜섬웨어 방지(제어된 폴더 액세스)다
_WRITE_FNS = {"apply_all", "open_pack_dir", "applied_remove", "applied_remove_later"}
WRITE_BLOCKED = ("문서 폴더에 사진을 쓰지 못했어요. Windows 보안의 '랜섬웨어 방지'가 막고 있을 수 있어요.\n\n"
                 "Windows 보안 → 바이러스 및 위협 방지 → 랜섬웨어 방지 관리 → "
                 "'제어된 폴더 액세스를 통해 앱 허용' → 허용되는 앱 추가 → 최근에 차단된 앱에서 FM Face Studio를 골라 주세요.\n"
                 "그다음 다시 눌러 주세요.")


def _write_blocked(e: Exception) -> bool:
    if not isinstance(e, (FileNotFoundError, PermissionError)):
        return False
    f = str(getattr(e, "filename", "") or "")
    return "graphics" in f.lower() or "sports interactive" in f.lower()


def _safe(fn):
    """예외를 {'error': ...}로 바꿔 화면에 전달."""
    def wrap(self, *a, **k):
        try:
            return plain(fn(self, *a, **k))
        except providers.ProviderError as e:
            return {"error": str(e)}
        except Exception as e:  # noqa: BLE001
            if fn.__name__ in _WRITE_FNS and _write_blocked(e):
                g = Path(getattr(getattr(self, "_cfg", None), "graphics_dir", "") or ".")
                if not g.parent.is_dir():          # 폴더가 아예 없으면 랜섬웨어가 아니라 경로 문제
                    return {"error": f"graphics 폴더를 찾지 못했어요:\n{g}\n\n설정 → 일반 → graphics 폴더에서 FM27 사용자 폴더 안의 graphics를 골라 주세요.", "blocked": True}
                log.error("%s 실패 (문서 폴더 쓰기 막힘?): %s", fn.__name__, e)
                return {"error": WRITE_BLOCKED, "blocked": True}
            log.error("%s 실패\n%s", fn.__name__, traceback.format_exc())
            return {"error": f"{type(e).__name__}: {e}"}
    wrap.__name__ = fn.__name__
    return wrap


BROWSE_MAX = 50       # 첫 화면에 한 번에 보여 줄 최대 인원



import re as _re_name
import unicodedata as _ud_name


def name_key(s) -> str:
    """파일 이름/목록 이름 공통 정리: 확장자·뒤 번호 떼고 공백 하나로."""
    s = _ud_name.normalize("NFC", str(s or "")).strip()
    s = _re_name.sub(r"\.(png|jpe?g|webp|bmp|gif)$", "", s, flags=_re_name.I)
    s = _re_name.sub(r"[\s_]*(\(\d{1,3}\)|\d{1,3})$", "", s)       # 김민재1, 김민재 2, 김민재(2), 김민재 (2)
    return " ".join(s.replace("_", " ").split())


def loose_key(s) -> str:
    s = _ud_name.normalize("NFKD", s.lower())
    s = "".join(c for c in s if not _ud_name.combining(c))
    s = _re_name.sub(r"[-‐'’`.·]", "", s)
    return " ".join(s.split())


def order_key(s) -> str:
    return " ".join(sorted(loose_key(s).split()))


class Api:
    def __init__(self) -> None:
        self._cfg = Settings()
        if self._cfg.ai_provider not in providers.BY_ID:      # 목록에 없는 AI를 골라 뒀으면 제미나이로
            self._cfg.ai_provider = "web_gemini"
        self._people = People()
        self._people.club_map = self._club_map()
        self._people.set(savedata.load_cache(self._cfg.last_save) if self._cfg.last_save else None)
        self._lock = threading.Lock()
        self._qlock = threading.RLock()      # 대기열은 한 번에 한 요청만 고친다
        self._orig: Image.Image | None = None
        self._work: Image.Image | None = None
        self._nobg: Image.Image | None = None
        self._kit: Image.Image | None = None      # 유니폼 참고 사진
        self._progress = {"task": "", "done": 0, "total": 0}
        self._window = None
        self._qdir = app_data_dir() / "queue"
        self._qdir.mkdir(exist_ok=True)
        self._queue: list[dict] = self._load_queue()
        self._reading = {"active": False, "path": "", "started": 0.0, "error": ""}
        self._last_check = 0.0
        self._started = __import__("time").time()     # 이 시각 이후에 저장된 세이브만 자동으로 읽는다
        self._index = faceindex.FaceIndex()
        self._thumbs: dict[str, str] = {}
        try:
            self._pack_moved = self._cfg.migrate_pack_dir()
            if self._pack_moved:
                log.info("우리 폴더 옮기기(맨 뒤 이름으로): %s", self._pack_moved)
        except Exception as e:  # noqa: BLE001
            self._pack_moved = ""
            log.warning("우리 폴더 옮기기 실패: %s", e)
        try:
            if self._pack().repair():
                log.info("config.xml: 20억 이상 번호에 r- 없는 줄도 추가")
        except Exception as e:  # noqa: BLE001
            log.warning("config.xml 고치기 실패: %s", e)
        try:                                     # 예전 플러그인이 모은 뉴젠 게임 얼굴 (이제 안 씀)
            shutil.rmtree(gamesetup.bridge_dir() / "newgen", ignore_errors=True)
        except Exception:  # noqa: BLE001
            pass
        self._index.ours_name = self._cfg.pack_name
        self._index.load_cached(self._cfg.graphics_dir)

        def _later_index():          # 화면이 먼저 뜨고 업데이트 확인이 끝난 뒤에 색인 (켤 때 렉 줄이기)
            import time as _t
            _t.sleep(2.5)
            self._index.build(self._cfg.graphics_dir)
        threading.Thread(target=_later_index, daemon=True).start()
        threading.Thread(target=self._maybe_reload, daemon=True).start()

    def _set_window(self, w) -> None:
        self._window = w
        self._maxed = False
        try:
            w.events.maximized += lambda *a: setattr(self, "_maxed", True)
            w.events.restored += lambda *a: setattr(self, "_maxed", False)
            w.events.shown += lambda *a: self._fit_work_area()
            w.events.moved += lambda *a: self._fit_work_area()
        except Exception:  # noqa: BLE001
            pass

    # ---------------------------------------------------------------- 창 (제목줄을 직접 그린다)
    def win_state(self) -> dict:
        w = self._window
        if not w:
            return {"maximized": False, "width": 1440, "height": 900}
        return {"maximized": bool(getattr(self, "_maxed", False)), "width": int(w.width), "height": int(w.height)}

    def win_min(self) -> bool:
        if self._window:
            self._window.minimize()
        return True

    def win_toggle_max(self) -> bool:
        w = self._window
        if not w:
            return False
        if getattr(self, "_maxed", False):
            w.restore()
            self._maxed = False
        else:
            self._fit_work_area()
            w.maximize()
            self._maxed = True
        return self._maxed

    def _fit_work_area(self) -> None:
        """제목줄 없는 창은 최대화하면 작업표시줄까지 덮는다 → 최대화 크기를 작업 영역(작업표시줄 뺀 곳)으로 묶는다."""
        try:
            form = self._window.native
            from System import Func, Type  # type: ignore
            from System.Windows.Forms import Screen  # type: ignore
            from System.Drawing import Rectangle  # type: ignore

            def _set():
                scr = Screen.FromHandle(form.Handle)
                wa, b = scr.WorkingArea, scr.Bounds
                form.MaximizedBounds = Rectangle(wa.X - b.X, wa.Y - b.Y, wa.Width, wa.Height)

            if form.InvokeRequired:
                form.Invoke(Func[Type](_set))
            else:
                _set()
        except Exception as e:  # noqa: BLE001
            log.debug("작업 영역 맞추기 실패: %s", e)

    def win_resize(self, width: int, height: int, edge: str = "rb") -> bool:
        """edge: 잡은 가장자리(l/r/t/b 조합). 반대쪽 모서리를 고정하고 크기를 바꾼다."""
        if self._window and not getattr(self, "_maxed", False):
            from webview.window import FixPoint
            fix = (FixPoint.EAST if "l" in edge else FixPoint.WEST) | (FixPoint.SOUTH if "t" in edge else FixPoint.NORTH)
            self._window.resize(max(1240, int(width)), max(760, int(height)), fix)
        return True

    def win_close(self) -> bool:
        if self._window:
            self._window.destroy()
        return True

    @_safe
    def pack_folder_info(self) -> dict:
        """graphics 안 폴더들을 FM이 읽는 순서대로 (내 폴더가 몇 번째인지)."""
        from .settings import pack_sort_key
        g = Path(self._cfg.graphics_dir)
        try:
            names = sorted((d.name for d in g.iterdir() if d.is_dir()), key=pack_sort_key)
        except OSError:
            names = []
        return {"name": self._cfg.pack_name, "folders": names}

    @_safe
    def rename_pack_folder(self, new: str) -> dict:
        """내 폴더 이름 바꾸기 (안의 사진·config.xml도 함께 옮겨짐)."""
        from .settings import valid_pack_name, PACK_FOLDER_NAME
        new = str(new or "").strip() or PACK_FOLDER_NAME
        if not valid_pack_name(new):
            return {"error": '폴더 이름에 \\ / : * ? " < > | 는 쓸 수 없고, 60자 이하여야 해요.'}
        old_dir = self._cfg.pack_dir
        new_dir = Path(self._cfg.graphics_dir) / new
        if new_dir.resolve() == old_dir.resolve():
            return {"ok": True, "name": new}
        if new_dir.exists():
            return {"error": f"graphics 안에 '{new}' 폴더가 이미 있어요. 다른 이름을 써 주세요."}
        if old_dir.exists():
            try:
                old_dir.rename(new_dir)
            except OSError as e:
                return {"error": f"폴더 이름을 바꾸지 못했어요. FM27을 끄고 다시 해 주세요.\n({e})"}
        self._cfg.pack_folder = new
        self._cfg.save()
        self._index.ours_name = new
        threading.Thread(target=lambda: self._index.build(self._cfg.graphics_dir, force=True), daemon=True).start()
        return {"ok": True, "name": new}

    # ---------------------------------------------------------------- 자동 업데이트 (GitHub 릴리스)
    @_safe
    def check_update(self, manual: bool = False) -> dict:
        """최신 릴리스 버전만 묻는다. 보내는 정보 없음 (GitHub에 일반 접속만)."""
        if not manual and not self._cfg.check_updates:
            return {"available": False, "off": True}
        if not getattr(sys, "frozen", False) and not manual:
            return {"available": False}
        rel = updater.latest(beta=bool(getattr(self._cfg, "beta_updates", False)))
        if not rel:
            return {"available": False, "error": "업데이트 정보를 못 받았어요." if manual else ""}
        local = f"{VERSION}.{_build_no()}"
        newer = updater.is_newer(rel["version"], local)
        skipped = not manual and rel["version"] == self._cfg.skip_version
        self._update = rel if newer else None
        return {"available": newer and not skipped, "version": rel["version"], "label": rel.get("label", rel["version"]),
                "current": local, "notes": rel.get("notes", "")[:1500], "url": rel.get("page", "")}

    @_safe
    def whats_new(self, all: bool = False) -> dict:
        """업데이트하고 처음 켰을 때 그 사이 바뀐 점. all=True면 최근 것들 (설정에서 보기)."""
        c = self._cfg
        if not all:
            seen = str(getattr(c, "seen_version", "") or "")
            if seen == VERSION:
                return {"show": False}
            if getattr(c, "_fresh", False):      # 새로 설치한 사람에겐 안 띄움
                c.seen_version = VERSION; c.save()
                return {"show": False}
        beta = bool(getattr(c, "beta_updates", False))
        items = updater.history("" if all else str(getattr(c, "seen_version", "") or ""), VERSION, beta=True if all else beta,
                                limit=10 if all else 8)
        if items is None:
            return {"show": False, "error": "바뀐 점을 못 받았어요. 인터넷 연결을 확인해 주세요." if all else ""}
        if not all:
            if not getattr(c, "seen_version", ""):    # 2.0.8 전부터 쓰던 사람: 이번 버전 것만
                items = items[:1]
            c.seen_version = VERSION; c.save()
        return {"show": bool(items), "version": VERSION, "items": items}

    @_safe
    def do_update(self) -> dict:
        rel = getattr(self, "_update", None)
        if not rel or not rel.get("setup"):
            return {"error": "받을 설치 파일이 없어요."}
        def prog(done, total):
            self._progress = {"task": f"새 버전 {rel['version']} 받는 중", "done": done, "total": total}
        try:
            path = updater.download(rel["setup"], rel.get("size", 0), prog)
        finally:
            self._progress = {"task": "", "done": 0, "total": 0}
        try:      # 업데이트로 꺼지는 건 정상 종료 → 다음에 켤 때 "제대로 안 꺼졌어요"를 묻지 않게 표시를 미리 지운다
            (app_data_dir() / "running.flag").unlink(missing_ok=True)
        except OSError:
            pass
        updater.run_installer(path)
        threading.Timer(2.5, lambda: self._window and self._window.destroy()).start()
        return {"ok": True}

    # ---------------------------------------------------------------- 상태
    def _pack(self) -> FacePack:
        return FacePack(self._cfg.pack_dir)

    def _people_info(self) -> dict:
        return {"loaded": bool(self._people.items), "count": len(self._people.items),
                "save": self._people.save, "save_name": Path(self._people.save).stem if self._people.save else "",
                "my_clubs": [c["name"] for c in self._people.my_clubs]}

    def _ai_view(self) -> list[dict]:
        out = []
        for p in providers.PROVIDERS:
            cfg = self._cfg.ai_cfg.get(p["id"], {})
            out.append({**p, "status": providers.status(p["id"], cfg),
                        "key": cfg.get("key", ""), "account": cfg.get("account", ""), "size": cfg.get("size", ""),
                        "model": cfg.get("model", ""), "default_model": providers.DEFAULT_MODELS.get(p["id"], ""),
                        "models": [{**m, "won": round(m["usd"] * 1450)} for m in providers.MODEL_CHOICES.get(p["id"], [])]})
        return out

    @_safe
    def get_state(self) -> dict:
        c = self._cfg
        return {
            "version": VERSION, "pack_moved": getattr(self, "_pack_moved", ""),
            "settings": {
                "graphics_dir": c.graphics_dir, "output_size": c.output_size, "check_updates": c.check_updates, "beta_updates": bool(getattr(c, "beta_updates", False)), "pack_folder": c.pack_name, "bulk_crop": c.bulk_crop, "bulk_deco": c.bulk_deco, "pause_on_fm": bool(getattr(c, "pause_on_fm", False)), "tours_seen": list(c.tours_seen or []), "ab_deco": dict(c.ab_deco or {}),
                "prompt_template": c.prompt_template, "send_photo": c.send_photo,
                "ai_provider": c.ai_provider if c.ai_provider in providers.BY_ID else "web_gemini", "deco": c.deco, "prompt_lang": c.prompt_lang,
                "expression": c.expression, "manager_outfit": c.manager_outfit, "ref_mode": c.ref_mode, "club_hints": c.club_hints,
            },
            "ai": self._ai_view(),
            "styles": STYLE_LABELS,
            "default_prompt": prompts.FACE["ko"],
            "default_prompt_en": prompts.FACE["en"],
            "expressions": prompts.EXPRESSION_LABELS,
            "squads": list(savedata.SQUADS),
            "people": self._people_info(),
            "queue": self._queue_view(),
            "face_ai": ai_models.face_available(),
            "bg_ready": ai_models.bg_ready(),
            "pack_dir": str(c.pack_dir),
        }

    @_safe
    def save_settings(self, s: dict) -> dict:
        c = self._cfg
        if "graphics_dir" in s:
            from .settings import graphics_root
            c.graphics_dir = graphics_root(str(s["graphics_dir"]).strip()) or c.graphics_dir
        if "output_size" in s:
            try:
                c.output_size = max(128, min(1024, int(s["output_size"])))
            except (TypeError, ValueError):
                c.output_size = 512
        if "prompt_template" in s:
            t = str(s["prompt_template"]).strip()
            c.prompt_template = "" if t in (prompts.FACE["ko"].strip(), prompts.FACE["en"].strip()) else t
        if s.get("prompt_lang") in ("ko", "en"):
            c.prompt_lang = s["prompt_lang"]
        if s.get("expression") in prompts.EXPRESSION_LABELS:
            c.expression = s["expression"]
        if s.get("ref_mode") in ("game", "photo"):
            c.ref_mode = s["ref_mode"]
        if s.get("manager_outfit") in ("suit", "training"):
            c.manager_outfit = s["manager_outfit"]
        if "send_photo" in s:
            c.send_photo = bool(s["send_photo"])
        if s.get("ai_provider") in providers.BY_ID:
            c.ai_provider = s["ai_provider"]
        if isinstance(s.get("ai_cfg"), dict):
            for pid, v in s["ai_cfg"].items():
                if pid in providers.BY_ID and isinstance(v, dict):
                    c.ai_cfg[pid] = {k: str(v.get(k, "")).strip() for k in ("key", "model", "account", "size")}
            c.ai_cfg.setdefault("local", {})["dir"] = c.drawtool_dir
        if isinstance(s.get("deco"), dict):
            d = Deco.from_dict(s["deco"]).to_dict()
            d.pop("text", None)          # 글자는 인물마다 다르므로 저장하지 않음
            c.deco = d
        c.save()
        return self.get_state()

    @_safe
    def pick_folder(self, initial: str = "") -> str | None:
        if not self._window:
            return None
        import webview
        r = self._window.create_file_dialog(webview.FileDialog.FOLDER, directory=initial or "")
        return r[0] if r else None

    @_safe
    def open_pack_dir(self) -> bool:
        d = self._cfg.pack_dir
        d.mkdir(parents=True, exist_ok=True)
        if sys.platform == "win32":
            os.startfile(d)  # type: ignore[attr-defined]
        return True

    @_safe
    def open_url(self, url: str) -> bool:
        if str(url).startswith("https://"):
            webbrowser.open(url)
        return True

    @_safe
    def progress(self) -> dict:
        return dict(self._progress)

    # ---------------------------------------------------------------- 세이브 자동 연결
    def _target_save(self) -> str:
        if self._cfg.follow_save:
            return savedata.last_saved_game() or self._cfg.last_save
        return self._cfg.last_save

    def _maybe_reload(self, force: bool = False, path: str = "", reread: bool = False) -> None:
        """현재 세이브(게임이 마지막으로 저장/불러온 것)에 연결하고, 바뀌었으면 백그라운드로 다시 읽는다."""
        import time as _t
        if self._reading["active"]:
            return
        self._last_check = _t.time()
        try:
            target = path or self._target_save()
        except Exception:  # noqa: BLE001
            return
        if not target or not Path(target).exists():
            return
        p = Path(target)
        try:
            if not force and _t.time() - p.stat().st_mtime < 4:      # 게임이 아직 저장 중일 수 있음
                return
        except OSError:
            return
        cache = None if reread else savedata.load_cache(p)
        if cache is not None:
            if self._people.save != str(p) or not self._people.items:
                self._people.set(cache)
                self._cfg.last_save = str(p)
                if self._cfg.graphics_from_save():
                    log.info("graphics 폴더를 세이브 옆으로 맞춤: %s", self._cfg.graphics_dir)
                self._cfg.save()
            return
        try:
            stamp = (str(p), p.stat().st_size, p.stat().st_mtime)
        except OSError:
            return
        if not force:
            if not self._cfg.follow_save:
                return      # 자동 읽기는 끔: 사용자가 버튼을 누를 때만 읽는다
            # '최근 세이브 따라가기'를 켰으면 프로그램을 켜기 전에 저장한 세이브도 읽는다.
            # 다만 읽다 실패한 그 세이브(같은 크기·시각)는 게임에서 다시 저장할 때까지 5초마다 되풀이하지 않는다.
            if stamp == getattr(self, "_failed_save", None):
                return
        self._reading = {"active": True, "path": str(p), "started": _t.time(), "error": ""}
        try:
            data = self._read_save(p)
            self._people.set(data)
            self._cfg.last_save = str(p)
            if self._cfg.graphics_from_save():
                log.info("graphics 폴더를 세이브 옆으로 맞춤: %s", self._cfg.graphics_dir)
            self._cfg.save()
            self._reading["error"] = ""
            self._failed_save = None
        except Exception as e:  # noqa: BLE001
            log.error("세이브 자동 읽기 실패: %s\n%s", p, traceback.format_exc())
            self._reading["error"] = f"{type(e).__name__}: {e}"
            self._failed_save = stamp
        finally:
            self._reading["active"] = False

    @staticmethod
    def _read_save(p) -> dict:
        """세이브 읽기는 일꾼 프로세스에서 (앱 메모리가 불어나지 않게). 안 되면 여기서 직접."""
        from . import worker
        if worker.run(["save", str(p)], timeout=900):
            data = savedata.load_cache(p)
            if data is not None:
                return data
        # 큰 세이브를 앱 안에서 다시 읽으면 메모리가 모자라 앱이 같이 꺼질 수 있다 → 작은 세이브만 여기서 다시
        try:
            size = Path(p).stat().st_size
        except OSError:
            size = 0
        if size > 120 * 1024 * 1024:
            raise RuntimeError("세이브를 읽지 못했어요. 게임에서 다시 저장한 뒤 '세이브 다시 읽기'를 눌러 주세요. "
                               "계속 안 되면 ⚠ 문제 해결로 보내 주세요.")
        return savedata.read_save(p)

    @_safe
    def read_save_now(self, which: str = "current") -> dict:
        """버튼으로만 세이브를 읽는다. current: 게임이 마지막으로 쓴 세이브, reload: 지금 세이브 다시 읽기."""
        if self._reading["active"]:
            return {"started": True, "path": self._reading["path"]}
        if which == "reload":
            path = self._cfg.last_save
        else:
            path = savedata.last_saved_game() or self._cfg.last_save
        if not path or not Path(path).exists():
            return {"error": "읽을 세이브를 찾지 못했어요. FM27에서 세이브를 한 번 저장하거나 '세이브 직접 고르기'를 눌러 주세요."}
        self._reading = {"active": True, "path": str(path), "started": __import__("time").time(), "error": ""}
        def run():
            self._reading["active"] = False
            self._maybe_reload(force=True, path=str(path), reread=(which == "reload"))
        threading.Thread(target=run, daemon=True).start()
        return {"started": True, "path": str(path)}

    # ---------------------------------------------------------------- 첫 화면 (선수 카드)
    def _face_thumb(self, path: str, size: int = 200) -> str:
        try:
            st = os.stat(path)
        except OSError:
            return ""
        key = f"{path}|{st.st_mtime}|{size}"
        if key in self._thumbs:
            return self._thumbs[key]
        try:
            im = Image.open(path)
            im.draft("RGB", (size * 2, size * 2))
            url = _data_url(imaging.thumbnail(im.convert("RGBA"), size), "WEBP", 86)
        except Exception:
            url = ""
        if len(self._thumbs) > 400:
            self._thumbs.clear()
        self._thumbs[key] = url
        return url

    @_safe
    def clubs(self, team: str) -> list[dict]:
        return self._people.clubs(team)

    # ---------------------------------------------------------------- 생성 구단 등록
    # clubs.json = {"reg": [{id, name, uid, kit}], "map": {"t:<팀번호>"|"p:<선수UID>": {"reg": id}, "c:<구단UID>": {"name"}}}
    @staticmethod
    def _clubs_raw() -> dict:
        try:
            d = json.loads((app_data_dir() / "clubs.json").read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            d = {}
        if "map" not in d and "reg" not in d:            # 예전 모양 (바로 키들만)
            d = {"map": d, "reg": []}
        d.setdefault("map", {})
        d.setdefault("reg", [])
        return d

    @classmethod
    def _club_map(cls, d: dict | None = None) -> dict:
        """People 에 줄 실제 덮어쓰기 표 (등록 구단을 이름·UID로 풀어서)."""
        d = d or cls._clubs_raw()
        regs = {r["id"]: r for r in d["reg"]}
        out = {}
        for k, v in d["map"].items():
            if v.get("reg"):
                r = regs.get(v["reg"])
                if r:
                    out[k] = {"name": r.get("name", ""), "uid": r.get("uid", "")}
            else:
                out[k] = v
        return out

    def _clubs_save(self, d: dict) -> None:
        (app_data_dir() / "clubs.json").write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
        n = self._people.apply_clubs(self._club_map(d))
        self._thumbs.clear()
        log.info("생성 구단 적용: %d명", n)

    def _reg_kit_file(self, person: dict) -> str:
        """이 사람 구단이 내 사진 유니폼으로 등록된 생성 구단이면 그 파일."""
        cu, club = str(person.get("cuid") or ""), str(person.get("club") or "")
        for r in self._clubs_raw()["reg"]:
            if r.get("kit") and ((r.get("uid") and r["uid"] == cu) or (not r.get("uid") and r.get("name") == club)):
                if Path(r["kit"]).exists():
                    return r["kit"]
        return ""

    @_safe
    def club_info(self) -> dict:
        pp = self._people
        d = self._clubs_raw()
        orig = getattr(pp, "_orig", {}) or {}
        groups: dict = {}
        known: set = set()
        for p in pp.items:
            o = orig.get(p)
            base = o[1] if o else p.cuid
            if base is not None:
                known.add(int(base))
                continue
            if p.tid is None or p.get("kind") != "player":
                continue
            g = groups.setdefault(p.tid, {"tid": p.tid, "count": 0, "names": []})
            g["count"] += 1
            if len(g["names"]) < 4:
                g["names"].append(p.get("name", ""))
        gl = [g for g in sorted(groups.values(), key=lambda g: -g["count"]) if g["count"] >= 3]
        for g in gl:
            g["reg"] = (d["map"].get(f"t:{g['tid']}") or {}).get("reg", "")
        regs = []
        for r in d["reg"]:
            kit, src = "", ""
            if r.get("kit") and Path(r["kit"]).exists():
                kit, src = _thumb_url(Path(r["kit"]), 110), "file"
            elif r.get("uid"):
                kf = gamesetup.kit_files(r["uid"])
                if kf:
                    kit, src = _thumb_url(Path(kf.get("home") or next(iter(kf.values()))), 110), "game"
            links = [k for k, v in d["map"].items() if v.get("reg") == r["id"]]
            n = sum(next((g["count"] for g in groups.values() if f"t:{g['tid']}" == k), 0) for k in links if k.startswith("t:"))
            n += sum(1 for k in links if k.startswith("p:"))
            people_ = []
            for k in links:
                if k.startswith("p:"):
                    pr = pp.by_uid(k[2:])
                    people_.append({"key": k, "name": (pr or {}).get("name", k[2:])})
            regs.append({**r, "kit_thumb": kit, "kit_src": src, "players": n, "people": people_,
                         "groups": [k for k in links if k.startswith("t:")]})
        cands = []
        for c in pp.my_clubs:
            u = c.get("uid")
            if u is None:
                continue
            kf = gamesetup.kit_files(str(u))
            cands.append({"uid": str(u), "name": c.get("name") or "", "why": "내가 맡은 구단",
                          "kit": _thumb_url(Path(kf.get("home") or next(iter(kf.values()))), 96) if kf else ""})
        seen = {c["uid"] for c in cands}
        for num in gamesetup.kit_nums():
            if num in seen or int(num) in known or gamesetup.kit_owner(num, self._cfg.kit_aliases) != num:
                continue
            kf = gamesetup.kit_files(num)
            if kf:
                cands.append({"uid": num, "name": "", "why": "주인 모르는 유니폼",
                              "kit": _thumb_url(Path(kf.get("home") or next(iter(kf.values()))), 96)})
            if len(cands) >= 40:            # 생성 리그면 구단이 여럿일 수 있다
                break
        renames = [{"key": k, "uid": k[2:], "name": v.get("name", "")} for k, v in d["map"].items() if k.startswith("c:")]
        return {"reg": regs, "groups": gl, "cands": cands, "renames": renames,
                "unknown": sum(g["count"] for g in gl if not g["reg"])}

    @_safe
    def club_reg_save(self, rid: str, name: str, uid: str = "", kit: str = "") -> dict:
        name, uid, rid = str(name or "").strip()[:60], str(uid or "").strip(), str(rid or "")
        if not name:
            return {"error": "구단 이름을 넣어 주세요."}
        if uid and not uid.isdigit():
            return {"error": "UID는 숫자만 넣어 주세요."}
        d = self._clubs_raw()
        r = next((x for x in d["reg"] if x["id"] == rid), None)
        if r is None:
            rid = "r" + str(int(time.time() * 1000))
            r = {"id": rid}
            d["reg"].append(r)
        r.update(name=name, uid=uid, kit=str(kit or ""))
        self._clubs_save(d)
        return {"ok": True, "id": rid}

    @_safe
    def club_kit_set(self, cuid, name: str, kit: str) -> dict:
        """내 유니폼 사진을 이 구단 유니폼으로 기억한다 (게임에서 유니폼 그림을 못 모으는 구단용)."""
        cu, name, kit = str(cuid or "").strip(), str(name or "").strip()[:60], str(kit or "")
        if not cu.isdigit() or not kit or not Path(kit).exists():
            return {"error": "구단이나 유니폼 사진을 찾지 못했어요."}
        d = self._clubs_raw()
        r = next((x for x in d["reg"] if str(x.get("uid") or "") == cu), None)
        if r is None:
            r = {"id": "r" + str(int(time.time() * 1000)), "name": name or cu, "uid": cu}
            d["reg"].append(r)
        r["kit"] = kit
        self._clubs_save(d)
        return {"ok": True}

    @_safe
    def club_reg_del(self, rid: str) -> dict:
        d = self._clubs_raw()
        d["reg"] = [x for x in d["reg"] if x["id"] != rid]
        d["map"] = {k: v for k, v in d["map"].items() if v.get("reg") != rid}
        self._clubs_save(d)
        return {"ok": True}

    @_safe
    def club_link(self, key: str, rid: str) -> dict:
        """'t:<팀번호>'(구단 모르는 묶음) 또는 'p:<선수UID>'를 등록 구단에 잇는다."""
        key = str(key)
        if not (key.startswith("t:") or key.startswith("p:")):
            return {"error": "잘못된 연결이에요."}
        d = self._clubs_raw()
        if not any(x["id"] == rid for x in d["reg"]):
            return {"error": "등록된 구단이 아니에요."}
        if key.startswith("p:"):
            key = "p:" + key[2:].removeprefix("r-")
        d["map"][key] = {"reg": rid}
        self._clubs_save(d)
        return {"ok": True}

    @_safe
    def club_unlink(self, key: str) -> dict:
        d = self._clubs_raw()
        d["map"].pop(str(key), None)
        self._clubs_save(d)
        return {"ok": True}

    @_safe
    def club_rename(self, cuid: str, name: str) -> dict:
        cuid, name = str(cuid or "").strip(), str(name or "").strip()[:60]
        if not cuid.isdigit() or not name:
            return {"error": "바꿀 이름을 넣어 주세요."}
        d = self._clubs_raw()
        d["map"]["c:" + cuid] = {"name": name}
        self._clubs_save(d)
        return {"ok": True}

    @_safe
    def club_find_people(self, q: str) -> list:
        q = str(q or "").strip()
        if len(q) < 2:
            return []
        return [{"uid": str(p["uid"]).removeprefix("r-"), "name": p.get("name", ""), "club": p.get("club", ""),
                 "age": p.get("age", "")} for p in self._people.search(q, "", "player", limit=8)]

    @_safe
    def browse(self, name: str, team: str, kind: str, filt: str = "all", offset: int = 0, limit: int = 50,
               squad: str = "", club: str = "") -> dict:
        idx = self._index
        limit = min(int(limit), BROWSE_MAX)
        offset = 0
        items = self._people.search(name, team, kind, limit=100000, mine_if_empty=True, squad=squad, club=club)
        def face_of(p):
            return idx.get(p["uid"])
        if filt == "none":
            items = [p for p in items if not face_of(p)]
        elif filt == "has":
            items = [p for p in items if face_of(p)]
        elif filt == "ours":
            items = [p for p in items if (face_of(p) or {}).get("ours")]
        page = []
        queued = {it["uid"]: it for it in self._queue}
        pins = self._pinned_people(kind)
        pin_ids = {p["uid"] for p in pins}
        rows = [p for p in items[int(offset):int(offset) + int(limit)]]
        for p in pins + rows:
            f = face_of(p)
            d = dict(p)
            d["face"] = self._face_thumb(f["path"]) if f else ""
            d["face_state"] = "ours" if f and f.get("ours") else "has" if f else "none"
            d["pack"] = f["pack"] if f else ""
            q = queued.get(str(p.get("uid", "")).removeprefix("r-"))
            if q:
                d["queued"] = True
                d["face"] = _thumb_url(Path(q["png"]), 160)
            d["pinned"] = p["uid"] in pin_ids
            page.append(d)
        pinned_cards = page[:len(pins)]
        page = page[len(pins):]
        return {"total": len(items), "items": page, "pinned": pinned_cards, "offset": 0, "max": BROWSE_MAX,
                "index": {"building": idx.building, "count": len(idx.map), "configs": idx.configs},
                "empty_query": not (name.strip() or team.strip())}

    @_safe
    def copy_text(self, text: str) -> dict:
        try:
            return {"ok": clipboard.set_files_and_text([], str(text or ""))}
        except Exception as e:  # noqa: BLE001
            log.warning("글자 복사 실패: %s", e)
            return {"ok": False}

    @_safe
    def paste_text(self) -> dict:
        try:
            return {"text": clipboard.get_text()}
        except Exception as e:  # noqa: BLE001
            log.warning("글자 붙여넣기 실패: %s", e)
            return {"text": ""}

    @_safe
    def find_uid(self, uid: str) -> dict:
        """UID로 세이브 속 사람 찾기 (첫 화면 UID 칸)."""
        clean, _ = _clean_uid(uid)
        p = self._people.by_uid(clean)
        return {"person": dict(p) if p else None, "uid": clean}

    @_safe
    def current_face(self, uid: str) -> dict:
        clean, _ = _clean_uid(uid)
        f = self._index.get(clean)
        look = appearance.summary(self._look(clean))
        if not f:
            return {"face": "", "pack": "", "ours": False, "look": look}
        return {"face": self._face_thumb(f["path"], 300), "pack": f["pack"], "ours": f.get("ours", False), "look": look}

    @_safe
    def load_existing(self, uid: str) -> dict:
        clean, _ = _clean_uid(uid)
        f = self._index.get(clean)
        if not f:
            return {"error": "지금 쓰이는 사진이 없어요."}
        return self.load_image_path(f["path"])

    @_safe
    def rebuild_index(self) -> dict:
        threading.Thread(target=lambda: self._index.build(self._cfg.graphics_dir, force=True), daemon=True).start()
        return {"ok": True}

    # ---------------------------------------------------------------- 상태 배지
    @_safe
    def status_all(self) -> dict:
        c = self._cfg
        game = gamesetup.find_game(c.game_dir)
        if game and game != c.game_dir:
            c.game_dir = game
            c.save()
        g = gamesetup.status(game)
        save = {"loaded": bool(self._people.items), "path": self._people.save,
                "name": Path(self._people.save).stem if self._people.save else "",
                "count": len(self._people.items), "changed": False, "exists": False,
                "counts": {}, "read_at": 0}
        if self._people.save:
            sp = Path(self._people.save)
            save["exists"] = sp.exists()
            cache = savedata.load_cache()
            if cache and save["exists"]:
                try:
                    save["changed"] = abs(sp.stat().st_mtime - float(cache.get("mtime", 0))) > 1
                except OSError:
                    pass
                save["read_at"] = cache.get("read_at", 0)
                save["game"] = cache.get("game", "")
            kinds = {}
            for p in self._people.items:
                kinds[p.get("kind", "")] = kinds.get(p.get("kind", ""), 0) + 1
            save["counts"] = kinds
        import time as _t
        if not self._reading["active"] and _t.time() - self._last_check > 5:
            self._sync_manager()
            threading.Thread(target=self._maybe_reload, daemon=True).start()
        save["reading"] = dict(self._reading)
        save["index"] = {"building": self._index.building, "count": len(self._index.map)}
        save["follow"] = c.follow_save
        save["version"] = getattr(self._people, "version", 0)
        return {"save": save, "game": g, "graphics_dir": c.graphics_dir, "auto_refresh": c.auto_refresh,
                "bepinex_url": gamesetup.BEPINEX_URL}

    @_safe
    def install_plugin(self) -> dict:
        game = gamesetup.find_game(self._cfg.game_dir)
        if not game:
            return {"error": "FM27 설치 폴더를 찾지 못했어요. 설정에서 게임 폴더를 지정해 주세요."}
        done = gamesetup.install_any(game)
        return {"done": done, "status": gamesetup.status(game)}

    @_safe
    def launch_game(self) -> bool:
        gamesetup.launch_game()
        return True

    @_safe
    def open_game_folder(self) -> bool:
        game = gamesetup.find_game(self._cfg.game_dir)
        if game and sys.platform == "win32":
            os.startfile(game)  # type: ignore[attr-defined]
        return True

    @_safe
    def plugin_refresh(self) -> dict:
        return gamesetup.command("refresh", timeout=30)

    @_safe
    def plugin_diag(self, seconds: int = 120) -> dict:
        return gamesetup.command("diag", timeout=10, seconds=int(seconds))

    @_safe
    def plugin_diag_stop(self) -> dict:
        return gamesetup.command("diag_stop", timeout=10)

    REPORT_HOOK = ("https://discord.com/api/webhooks/1576295510296236253/"
                   "URhxbrc-T6cP75a09HiNHpLonJiMCROdAUgQpeYcQzaJ_XHbaWkvUQkHmvhW-y7uij0R")

    def _report_text(self, prev: bool = False, rid: str = "") -> str:
        """개발자에게 보낼 오류 보고 내용. API 키·세이브·사진은 넣지 않는다."""
        import datetime
        import platform

        def tail(path: Path, n: int = 300) -> str:
            try:
                lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
                return "\n".join(lines[-n:]) or "(비어 있음)"
            except OSError:
                return "(없음)"

        out = []
        now = datetime.datetime.now()
        out.append(f"FM Face Studio 오류 보고  {now:%Y-%m-%d %H:%M:%S}" + (f"  · 보고 번호 {rid}" if rid else ""))
        out.append(f"버전 {VERSION} · {platform.platform()} · Python {platform.python_version()}")
        c = self._cfg
        safe = {k: v for k, v in c.__dict__.items() if not k.startswith("_") and k not in ("ai_cfg", "club_hints", "pinned", "prompt_tpls", "report_ids", "replies_seen")}
        safe["ai_cfg"] = {pid: {"model": (v or {}).get("model", ""), "has_key": bool((v or {}).get("key"))}
                          for pid, v in (c.ai_cfg or {}).items()}
        try:
            ix = self._index
            out.append(f"기존 사진 색인: {len(ix.map)}장 · 찾는 중 {ix.building} · config {getattr(ix, 'configs', '?')}개")
        except Exception:  # noqa: BLE001
            pass
        try:
            g = Path(c.graphics_dir)
            t = g / ".fs_write_test"
            t.write_text("ok", encoding="utf-8")
            t.unlink()
            out.append("graphics 폴더 쓰기: 됨")
        except Exception as e:  # noqa: BLE001
            why = "graphics 폴더가 없음 — 경로 확인" if not Path(c.graphics_dir).is_dir() else "랜섬웨어 방지(제어된 폴더 액세스) 의심"
            out.append(f"graphics 폴더 쓰기: 안 됨 ({type(e).__name__}) — {why}")
        out.append("\n== 설정 (API 키 제외) ==\n" + json.dumps(safe, ensure_ascii=False, indent=1, default=str))
        try:
            st = gamesetup.status(c.game_dir)
            out.append("\n== 게임·플러그인 상태 ==\n" + json.dumps(st, ensure_ascii=False, indent=1, default=str))
        except Exception as e:  # noqa: BLE001
            out.append(f"\n== 게임·플러그인 상태 ==\n(읽기 실패: {e})")
        out.append(f"\n== 세이브 ==\n인물 {len(self._people.items)}명 · 읽는 중 {self._reading.get('active')}")
        ad = app_data_dir()
        if prev or (ad / "last_crash.flag").exists():
            out.append("\n== 지난번(제대로 안 꺼진) app.log 끝 400줄 ==\n" + tail(ad / "app_prev.log", 400))
            out.append("\n== 지난번 crash.log ==\n" + tail(ad / "crash_prev.log", 200))
        out.append("\n== 이번 app.log (끝 300줄) ==\n" + tail(ad / "app.log"))
        out.append("\n== 이번 crash.log ==\n" + tail(ad / "crash.log", 200))
        out.append("\n== worker.log (세이브 읽기·사진 찾기, 끝 60줄) ==\n" + tail(ad / "worker.log", 60))
        try:
            dt = self._drawtool()
            if (dt.root / "draw.log").exists():
                out.append("\n== 그림도구 draw.log (끝 120줄) ==\n" + tail(dt.root / "draw.log", 120))
            if (dt.root / "install.log").exists():
                out.append("\n== 그림도구 install.log (끝 80줄) ==\n" + tail(dt.root / "install.log", 80))
        except Exception:  # noqa: BLE001
            pass
        out.append("\n== 플러그인 status.json ==\n" + tail(gamesetup.bridge_dir() / "status.json", 50))
        if c.game_dir:
            try:      # 설치 폴더 구성 (게임패스 등 BepInEx 인식 문제 확인용, 파일 이름만)
                gd = Path(c.game_dir)
                top = sorted(x.name + ("/" if x.is_dir() else "") for x in gd.iterdir())
                bep = sorted(str(x.relative_to(gd)) for x in (gd / "BepInEx").glob("*/*"))[:60] if (gd / "BepInEx").is_dir() else []
                out.append("\n== 게임 폴더 ==\n" + "\n".join(top[:80]) + "\n-- BepInEx --\n" + "\n".join(bep))
            except OSError as e:
                out.append(f"\n== 게임 폴더 == 못 읽음: {e}")
            out.append("\n== BepInEx LogOutput.log (끝 200줄) ==\n" + tail(Path(c.game_dir) / "BepInEx" / "LogOutput.log", 200))
        text = "\n".join(out)
        home = str(Path.home())
        if home and len(home) > 3:                              # 윈도우 사용자 이름 가리기 (설정 json 은 \\ 로 적혀 있음)
            for h in (home, home.replace("\\", "\\\\"), home.replace("\\", "/")):
                text = text.replace(h, "%USERPROFILE%")
        return text

    @_safe
    def report_pending(self) -> dict:
        """지난번에 앱이 제대로 안 꺼졌는지 (켤 때 한 번 묻기)."""
        return {"crash": (app_data_dir() / "last_crash.flag").exists()}

    @_safe
    def report_dismiss(self) -> dict:
        (app_data_dir() / "last_crash.flag").unlink(missing_ok=True)
        return {"ok": True}

    @_safe
    def send_report(self, note: str = "") -> dict:
        """오류 보고를 개발자 디스코드로 보낸다 (내용 + txt 파일)."""
        import urllib.request
        import uuid as _uuid
        now = time.time()
        if now - getattr(self, "_report_at", 0) < 60:
            return {"error": "방금 보냈어요. 1분 뒤에 다시 보낼 수 있어요."}
        crash = (app_data_dir() / "last_crash.flag").exists()
        rid = self._new_rid()
        text = self._report_text(rid=rid)
        if len(text) > 6_000_000:
            text = text[-6_000_000:]
        note = str(note or "").strip()[:900]
        head = f"**오류 보고 {rid}** · v{VERSION}" + (" · ⚠ 지난번에 제대로 안 꺼짐" if crash else "")
        content = head + ("\n> " + note.replace("\n", "\n> ") if note else "")
        b = "----fmfs" + _uuid.uuid4().hex
        body = []
        body.append(f'--{b}\r\nContent-Disposition: form-data; name="payload_json"\r\nContent-Type: application/json\r\n\r\n'.encode())
        body.append(json.dumps({"content": content[:1900], "username": "FM Face Studio",
                                "allowed_mentions": {"parse": []}}, ensure_ascii=False).encode("utf-8"))
        fname = time.strftime("report_%Y%m%d-%H%M%S.txt")
        body.append(f'\r\n--{b}\r\nContent-Disposition: form-data; name="files[0]"; filename="{fname}"\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n'.encode())
        body.append(text.encode("utf-8"))
        body.append(f"\r\n--{b}--\r\n".encode())
        req = urllib.request.Request(self.REPORT_HOOK, data=b"".join(body), method="POST",
                                     headers={"Content-Type": f"multipart/form-data; boundary={b}",
                                              "User-Agent": f"FMFaceStudio/{VERSION}"})
        try:
            with urllib.request.urlopen(req, timeout=40) as r:
                r.read()
        except Exception as e:  # noqa: BLE001
            log.warning("오류 보고 보내기 실패: %s", e)
            return {"error": "보내지 못했어요. 인터넷 연결을 확인해 주세요. (" + str(e)[:120] + ")"}
        self._report_at = now
        (app_data_dir() / "last_crash.flag").unlink(missing_ok=True)
        log.info("오류 보고 보냄 %s (%d자)", rid, len(text))
        self._keep_rid(rid)
        return {"ok": True, "rid": rid}

    @staticmethod
    def _new_rid() -> str:
        import secrets
        abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"         # 헷갈리는 0·O·1·I 빼고
        return "R-" + "".join(secrets.choice(abc) for _ in range(5))

    def _keep_rid(self, rid: str) -> None:
        c = self._cfg
        ids = [x for x in (getattr(c, "report_ids", None) or []) if x != rid] + [rid]
        c.report_ids = ids[-30:]
        c.save()

    REPLIES_URL = "https://raw.githubusercontent.com/meldeaths9/fm27-face-studio/main/replies.json"

    @_safe
    def report_replies(self) -> dict:
        """내가 보낸 오류 보고에 온 개발자 답장 전부 (최신 먼저) + 아직 안 본 번호. 본 것으로 표시하진 않는다."""
        import urllib.request
        c = self._cfg
        ids = list(getattr(c, "report_ids", None) or [])
        if not ids:
            return {"items": [], "unread": [], "sent": 0}
        try:
            req = urllib.request.Request(self.REPLIES_URL + f"?t={int(time.time() // 60)}", headers={"User-Agent": f"FMFaceStudio/{VERSION}"})
            with urllib.request.urlopen(req, timeout=8, context=updater._ctx()) as r:
                data = json.loads(r.read().decode("utf-8"))
        except Exception as e:  # noqa: BLE001
            log.info("답장 확인 실패: %s", e)
            return {"items": [], "unread": [], "sent": len(ids), "error": "답장을 확인하지 못했어요. 인터넷 연결을 확인해 주세요."}
        seen = set(getattr(c, "replies_seen", None) or [])
        items = []
        for rid in reversed(ids):
            x = (data or {}).get(rid)
            if not x:
                continue
            x = x if isinstance(x, dict) else {"text": str(x)}
            items.append({"rid": rid, "text": str(x.get("text", ""))[:3000], "date": str(x.get("date", ""))[:10]})
        return {"items": items, "unread": [i["rid"] for i in items if i["rid"] not in seen], "sent": len(ids)}

    @_safe
    def report_replies_read(self, rids: list) -> dict:
        c = self._cfg
        c.replies_seen = sorted(set(getattr(c, "replies_seen", None) or []) | {str(x) for x in rids or []})[-60:]
        c.save()
        return {"ok": True}

    @_safe
    def make_report(self) -> dict:
        """보내기가 안 될 때: 같은 내용을 바탕화면 txt로."""
        desk = _desktop_dir()
        if not desk.exists():
            desk = app_data_dir()
        f = desk / time.strftime("FMFaceStudio_오류보고_%Y%m%d-%H%M.txt")
        rid = self._new_rid()
        f.write_text(self._report_text(rid=rid), encoding="utf-8")
        self._keep_rid(rid)
        if sys.platform == "win32":
            providers.reveal(f)
        return {"ok": True, "path": str(f)}

    @_safe
    def plugin_collect(self, seconds: int = 120) -> dict:
        return gamesetup.command("collect", timeout=10, seconds=int(seconds))

    @_safe
    def plugin_collect_stop(self) -> dict:
        r = gamesetup.command("collect_stop", timeout=10)
        self._convert_collected()
        return r

    def _convert_collected(self) -> Path | None:
        """플러그인이 모은 raw 그림을 png로 (가장 최근 폴더)."""
        import struct
        dirs = sorted(gamesetup.diag_dir().glob("images-*"))
        if not dirs:
            return None
        d = dirs[-1]
        for f in sorted(d.glob("*.raw")):
            out = f.with_suffix(".png")
            if out.exists():
                continue
            try:
                b = f.read_bytes()
                w, h = struct.unpack("<ii", b[:8])
                im = Image.frombytes("RGBA", (w, h), b[8:8 + w * h * 4]).transpose(Image.FLIP_TOP_BOTTOM)
                im.save(out)
                f.unlink()
            except Exception as e:  # noqa: BLE001
                log.warning("수집 그림 변환 실패 %s: %s", f.name, e)
        return d

    @_safe
    def open_diag_folder(self) -> bool:
        d = gamesetup.diag_dir()
        img = self._convert_collected()
        if img and sys.platform == "win32" and (not list(d.glob("diag-*.txt")) or img.stat().st_mtime > max(x.stat().st_mtime for x in d.glob("diag-*.txt"))):
            os.startfile(img)  # type: ignore[attr-defined]
            return True
        if sys.platform == "win32":
            files = sorted(d.glob("diag-*.txt"))
            if files:
                providers.reveal(files[-1])
            else:
                os.startfile(d)  # type: ignore[attr-defined]
        return True

    @_safe
    def set_club_hint(self, club: str, hint: str) -> bool:
        club = str(club or "").strip()
        if not club:
            return False
        hint = str(hint or "").strip()
        if hint:
            self._cfg.club_hints[club] = hint
        else:
            self._cfg.club_hints.pop(club, None)
        self._cfg.save()
        return True

    @_safe
    def set_option(self, key: str, value) -> bool:
        if key == "auto_refresh":
            self._cfg.auto_refresh = bool(value)
        elif key == "bulk_crop" and value in ("face", "keep"):
            self._cfg.bulk_crop = value
        elif key == "bulk_deco" and value in ("follow", "none"):
            self._cfg.bulk_deco = value
        elif key == "ab_deco" and isinstance(value, dict):
            self._cfg.ab_deco = {k: value.get(k) for k in ("caption", "style", "rounded", "border") if k in value}
        elif key == "pause_on_fm":
            self._cfg.pause_on_fm = bool(value)
        elif key == "tours_seen" and isinstance(value, list):
            self._cfg.tours_seen = [str(x) for x in value][:40]
        elif key == "check_updates":
            self._cfg.check_updates = bool(value)
        elif key == "beta_updates":
            self._cfg.beta_updates = bool(value)
        elif key == "skip_version":
            self._cfg.skip_version = str(value or "")
        elif key == "follow_save":
            self._cfg.follow_save = bool(value)
            if value:
                threading.Thread(target=self._maybe_reload, daemon=True).start()
        elif key == "game_dir":
            g = gamesetup.normalize_game_dir(str(value or ""))
            if not g:
                return {"error": "FM27 설치 폴더가 아니에요. fm.exe(게임패스는 GameAssembly.dll)가 들어 있는 폴더를 골라 주세요.\n게임패스는 보통 C:\\XboxGames\\Football Manager 27\\Content 예요."}
            self._cfg.game_dir = g
        else:
            return False
        self._cfg.save()
        return True

    # ---------------------------------------------------------------- 세이브
    @_safe
    def pick_save(self) -> dict | None:
        if not self._window:
            return {"error": "창이 준비되지 않았어요."}
        import webview
        start = Path(self._cfg.last_save).parent if self._cfg.last_save else savedata.default_games_dir()
        r = self._window.create_file_dialog(webview.FileDialog.OPEN, directory=str(start) if start.exists() else "",
                                            file_types=("FM 세이브 (*.fm)", "모든 파일 (*.*)"))
        if not r:
            return None
        return self.load_save(r[0])

    @_safe
    def load_save(self, path: str) -> dict:
        p = Path(path)
        if not p.exists():
            return {"error": f"세이브 파일이 없어요: {p}"}
        data = savedata.load_cache(p)
        cached = data is not None
        if data is None:
            data = self._read_save(p)
        self._people.set(data)
        self._cfg.last_save = str(p)
        if self._cfg.graphics_from_save():
            log.info("graphics 폴더를 세이브 옆으로 맞춤: %s", self._cfg.graphics_dir)
        current = savedata.last_saved_game()
        if current and Path(current) != p:
            self._cfg.follow_save = False     # 게임의 현재 세이브와 다른 걸 직접 골랐음
        self._cfg.save()
        info = self._people_info()
        info["cached"] = cached
        info["seconds"] = data.get("read_seconds")
        return info

    @_safe
    def reload_save(self) -> dict:
        if not self._cfg.last_save:
            return {"error": "먼저 세이브를 불러와 주세요."}
        p = Path(self._cfg.last_save)
        if not p.exists():
            return {"error": f"세이브 파일이 없어요: {p}"}
        self._people.set(self._read_save(p))
        return self._people_info()

    @_safe
    def search(self, name: str, team: str, kind: str) -> list[dict]:
        pack = self._pack()
        applied = {e.uid for e in pack.entries()}
        res = []
        for p in self._people.search(name, team, kind):
            d = dict(p)
            d["face"] = _thumb_url(pack.image_path(p["uid"]), 72) if p["uid"] in applied else ""
            res.append(d)
        return res

    @_safe
    def guess_newgen(self, uid: str) -> bool:
        clean, prefixed = _clean_uid(uid)
        return prefixed or looks_like_newgen(clean)

    # ---------------------------------------------------------------- 사진
    def _src(self) -> Image.Image | None:
        return self._nobg if self._nobg is not None else self._work

    def _photo_payload(self, with_box: bool = True) -> dict:
        src = self._src()
        disp = src.copy()
        disp.thumbnail((DISPLAY_MAX, DISPLAY_MAX), Image.LANCZOS)
        transparent = self._nobg is not None
        out = {
            "url": _data_url(disp) if transparent else _data_url(disp, "JPEG", 90),
            "w": src.width, "h": src.height, "nobg": transparent,
            "is_original": self._work is self._orig,
        }
        if with_box:
            out["box"] = list(imaging.auto_box(self._work))
        return out

    def _set_photo(self, im: Image.Image, original: bool) -> dict:
        with self._lock:
            if original or self._orig is None:
                self._orig = im
            self._work = im
            self._nobg = None
        return self._photo_payload()

    @_safe
    def load_image(self, data_url: str) -> dict:
        return self._set_photo(_from_data_url(data_url), original=True)

    @_safe
    def load_image_path(self, path: str) -> dict:
        return self._set_photo(imaging.load_image(path), original=True)

    @_safe
    def paste_clipboard(self) -> dict:
        from PIL import ImageGrab
        data = ImageGrab.grabclipboard()
        if isinstance(data, Image.Image):
            return self._set_photo(data.convert("RGBA"), original=True)
        if isinstance(data, list) and data:
            return self.load_image_path(data[0])
        return {"error": "클립보드에 사진이 없어요."}

    @_safe
    def revert_original(self) -> dict:
        if self._orig is None:
            return {"error": "원본 사진이 없어요."}
        return self._set_photo(self._orig, original=True)

    @_safe
    def auto_box(self) -> list:
        if self._work is None:
            return {"error": "사진이 없어요."}
        return list(imaging.auto_box(self._work))

    @_safe
    def set_nobg(self, on: bool) -> dict:
        if self._work is None:
            return {"error": "사진이 없어요."}
        if on and self._nobg is None:
            if not ai_models.bg_ready():
                self._progress = {"task": "배경 제거 모델 내려받는 중", "done": 0, "total": 0}

                def prog(done, total):
                    self._progress = {"task": "배경 제거 모델 내려받는 중", "done": done, "total": total}
                try:
                    ai_models.download_bg_model(prog)
                finally:
                    self._progress = {"task": "", "done": 0, "total": 0}
            work = self._work
            out = ai_models.remove_background(work)
            if work is self._work:
                self._nobg = out
        elif not on:
            self._nobg = None
        return self._photo_payload(with_box=False)

    @_safe
    def preview(self, box: list, deco: dict, size: int = 300) -> str:
        src = self._src()
        if src is None:
            return ""
        im = imaging.render(src, tuple(float(v) for v in box), int(size))
        return _data_url(decorate(im, Deco.from_dict(deco)))

    # ---------------------------------------------------------------- 여러 명 꾸미기
    def _cur_photo(self, uid: str):
        f = self._index.get(str(uid).removeprefix("r-"))
        if not f:
            return None
        try:
            return imaging.load_image(f["path"])
        except Exception:  # noqa: BLE001
            return None

    @staticmethod
    def _full_box(im):
        w, h = im.size
        side = float(min(w, h))
        return (w / 2, side / 2 if h > w else h / 2, side)

    @_safe
    def multi_deco_preview(self, people: list, deco: dict, size: int = 200) -> dict:
        """고른 사람들의 지금 사진에 꾸미기를 입혀 본 미리보기 (이름띠가 이미 있어도 그대로 덧입힘)."""
        out, none = {}, []
        for p in (people or [])[:300]:
            uid = str(p.get("uid", "")).removeprefix("r-")
            im = self._cur_photo(uid)
            if im is None:
                none.append(uid)
                continue
            d = dict(deco or {})
            d["text"] = str(p.get("name", "")).strip()
            out[uid] = _data_url(decorate(imaging.render(im, self._full_box(im), int(size)), Deco.from_dict(d)))
        return {"thumbs": out, "none": none}

    @_safe
    def multi_deco_apply(self, people: list, deco: dict) -> dict:
        n, skipped = 0, 0
        for p in people or []:
            uid, prefixed = _clean_uid(p.get("uid"))
            im = self._cur_photo(uid) if uid else None
            if im is None:
                skipped += 1
                continue
            d = dict(deco or {})
            d["text"] = str(p.get("name", "")).strip()
            self._queue_put(p, uid, prefixed, im, self._full_box(im), d)
            n += 1
        return {"count": n, "skipped": skipped, "queue": self._queue_view()}

    # ---------------------------------------------------------------- AI
    def _club_names(self) -> dict:
        key = (id(self._people.items), getattr(self._people, "version", 0))
        if getattr(self, "_cn_key", None) != key:
            m = {}
            for p in self._people.items:
                c = p.get("cuid")
                if c and p.get("club") and str(c) not in m:
                    m[str(c)] = (p["club"], p.get("alt", ""))
            self._cn, self._cn_key = m, key
        return self._cn

    @_safe
    def kit_thumbs(self, clubs: list, kind: str = "home") -> dict:
        """구단 번호들 → 그 구단 유니폼 작은 그림 (없으면 빈 글자)."""
        out = {}
        for c in list(dict.fromkeys(str(x) for x in clubs or []))[:6]:
            imgs = gamesetup.kit_images(c, self._cfg.kit_aliases) if c else {}
            f = imgs.get(kind) or imgs.get("home") or self._reg_kit_file({"cuid": c})
            out[c] = _thumb_url(Path(f), 260) if f else ""
        return {"items": out}

    @_safe
    def kit_list(self, query: str = "") -> dict:
        """모인 게임 유니폼 전부 (검색). 구단 이름은 세이브 목록에서."""
        names = self._club_names()
        q = "".join(str(query or "").lower().split())
        out = []
        hidden = set(map(str, self._cfg.kit_hidden or []))
        for num in gamesetup.kit_nums():
            if num in hidden:
                continue
            owner = gamesetup.kit_owner(num, self._cfg.kit_aliases)
            name, alt = names.get(owner, ("", ""))
            label = name or f"유니폼 {num}번"
            if q and q not in "".join(label.lower().split()) and q not in num:
                continue
            files = gamesetup.kit_files(num)
            if not files:
                continue
            if not hasattr(self, "_kthumb"):
                self._kthumb = {}
            thumbs = {}
            for k, pth in files.items():
                key = (str(pth), pth.stat().st_mtime)
                if key not in self._kthumb:
                    self._kthumb[key] = _thumb_url(pth, 110)
                thumbs[k] = self._kthumb[key]
            out.append({"num": num, "club": owner, "name": name, "alt": alt, "known": bool(name),
                        "user": num in (self._cfg.kit_aliases or {}), "kits": thumbs})
        regs = self._clubs_raw()["reg"]
        reg_uid = {r["uid"]: r for r in regs if r.get("uid")}
        for x in out:                         # 등록한 생성 구단 이름으로
            r = reg_uid.get(str(x["club"]))
            if r:
                x["name"], x["known"], x["reg"] = r["name"], True, True
        for r in regs:                        # 내 사진 유니폼으로 등록한 구단
            if r.get("kit") and Path(r["kit"]).exists():
                label = r["name"]
                if q and q not in "".join(label.lower().split()):
                    continue
                out.append({"num": "reg:" + r["id"], "club": r.get("uid", ""), "name": label, "alt": "", "known": True,
                            "user": False, "reg": True, "file": r["kit"], "kits": {"home": _thumb_url(Path(r["kit"]), 110)}})
        out.sort(key=lambda x: (not x.get("reg"), not x["known"], x["name"] or "", int(x["num"]) if str(x["num"]).isdigit() else 0))
        return {"items": out[:80], "total": len(out), "hidden": len(hidden)}

    @_safe
    def hide_kit(self, num: str, hide: bool = True) -> dict:
        h = [str(x) for x in (self._cfg.kit_hidden or []) if str(x) != str(num)]
        if hide:
            h.append(str(num))
        self._cfg.kit_hidden = h
        self._cfg.save()
        return {"ok": True}

    @_safe
    def unhide_kits(self) -> dict:
        self._cfg.kit_hidden = []
        self._cfg.save()
        return {"ok": True}

    def _hint(self, person: dict) -> str:
        return self._cfg.club_hints.get(str(person.get("club", "")).strip(), "")

    @_safe
    def _look(self, uid: str, person: dict | None = None) -> str:
        """플러그인이 모은 외모. 외모 속 키가 세이브의 키와 3cm 넘게 다르면 남의 것이 잘못 짝지어진 것 → 버린다."""
        code = gamesetup.appearance(uid)
        if not code:
            return ""
        d = appearance.decode(code)
        h = (person or {}).get("h")
        if not h:
            pp = self._people.by_uid(uid)
            h = pp.get("h") if pp else None
        try:
            if d and h and abs(int(d["height"]) - int(h)) > 3:
                log.info("외모 자료 키가 안 맞아 버림: %s (외모 %s, 세이브 %s)", uid, d["height"], h)
                return ""
        except (TypeError, ValueError):
            pass
        return code

    # ---------------------------------------------------------------- 외모 고치기
    def _look_edits(self) -> dict:
        m = getattr(self, "_lookm", None)
        if m is None:
            try:
                m = json.loads((app_data_dir() / "look_edits.json").read_text(encoding="utf-8"))
            except Exception:  # noqa: BLE001
                m = {}
            self._lookm = m
        return m

    @_safe
    def look_get(self, uid: str) -> dict:
        clean = str(uid).removeprefix("r-")
        p = self._people.by_uid(clean) or {}
        code = self._look(clean, p)
        edit = self._look_edits().get(clean) or {}
        return {"now": appearance.merged(code, edit), "known": bool(code), "edited": bool(edit),
                "opts": appearance.options()}

    @_safe
    def look_set(self, uids: list, edit: dict | None) -> dict:
        """edit 안의 값만 덮어쓴다. edit 가 None 이면 그 사람들의 고친 값을 지운다."""
        m = self._look_edits()
        out = {}
        for u in uids or []:
            clean = str(u).removeprefix("r-")
            if edit is None:
                m.pop(clean, None)
            else:
                cur = dict(m.get(clean) or {})
                for k in appearance.EDIT_KEYS:
                    if k in edit:
                        cur[k] = edit[k]
                m[clean] = cur
            p = self._people.by_uid(clean) or {}
            out[str(u)] = {"look": appearance.short(self._look(clean, p), m.get(clean)), "look_ed": clean in m}
        try:
            f = app_data_dir() / "look_edits.json"
            f.write_text(json.dumps(m, ensure_ascii=False), encoding="utf-8")
        except Exception as e:  # noqa: BLE001
            log.warning("외모 고친 값 저장 실패: %s", e)
        return {"items": out}

    def _qfile(self) -> Path:
        return self._qdir / "queue.json"

    def _load_queue(self) -> list[dict]:
        try:
            items = json.loads(self._qfile().read_text(encoding="utf-8"))
        except Exception:
            return []
        return [it for it in items if Path(it.get("png", "")).exists()]

    def _save_queue(self) -> None:
        self._qfile().write_text(json.dumps(self._queue, ensure_ascii=False, indent=1, default=plain), encoding="utf-8")

    def _queue_view(self) -> list[dict]:
        out = []
        for it in self._queue:
            d = {k: it.get(k) for k in ("id", "uid", "name", "club", "kind", "newgen")}
            d["thumb"] = _thumb_url(Path(it["png"]), 72)
            out.append(d)
        return out

    @_safe
    def add_to_queue(self, person: dict, box: list, deco: dict, replace: bool = False) -> dict:
        uid, prefixed = _clean_uid(person.get("uid"))
        if not uid:
            return {"error": "UID(숫자)를 입력하거나 검색 결과에서 인물을 선택해 주세요."}
        src = self._src()
        if src is None:
            return {"error": "먼저 사진을 불러오거나 AI로 만들어 주세요."}
        dup = [it for it in self._queue if it["uid"] == uid]
        if dup and not replace:
            return {"confirm": "duplicate"}
        b = imaging.clamp_box(src, *(float(v) for v in box))
        self._queue_put(person, uid, prefixed, src, b, deco)
        return {"queue": self._queue_view()}

    def _queue_put(self, person: dict, uid: str, prefixed: bool, src, box, deco: dict) -> dict:
        """사진 하나를 잘라 꾸며서 대기열에 넣는다 (같은 사람이 있으면 바꾼다)."""
        with self._qlock:
            return self._queue_put_locked(person, uid, prefixed, src, box, deco)

    def _queue_put_locked(self, person: dict, uid: str, prefixed: bool, src, box, deco: dict) -> dict:
        for it in [i for i in self._queue if i["uid"] == uid]:
            self._drop_files(it)
            self._queue.remove(it)
        out = decorate(imaging.render(src, box, int(self._cfg.output_size or 512)), Deco.from_dict(deco))
        iid = uuid.uuid4().hex
        png = self._qdir / f"{iid}.png"
        out.save(png, "PNG", optimize=True)
        srcf = self._qdir / f"{iid}_src.png"
        try:      # 대기 중인 사람을 다시 열면 자르기 전 사진부터 이어서 고칠 수 있게
            src.save(srcf, "PNG", compress_level=1)
        except Exception:  # noqa: BLE001
            srcf = None
        self._queue.append({
            "id": iid, "uid": uid, "name": str(person.get("name", "")).strip(),
            "club": str(person.get("club", "")).strip(), "kind": person.get("kind", "player"),
            "newgen": bool(person.get("newgen")) or prefixed, "png": str(png),
            "src": str(srcf) if srcf else "", "box": [float(v) for v in box],
        })
        if person.get("me") and uid != self._cfg.manager_uid:
            self._cfg.manager_uid = uid
            self._cfg.save()
        self._save_queue()
        return self._queue[-1]

    @staticmethod
    def _drop_files(it: dict) -> None:
        for k in ("png", "src"):
            if it.get(k):
                Path(it[k]).unlink(missing_ok=True)

    @_safe
    def load_queued(self, uid: str) -> dict:
        """대기열에 있는 사람: 대기열에 넣었던 사진(자르기 전)과 자른 틀을 편집기로."""
        clean, _ = _clean_uid(uid)
        it = next((i for i in reversed(self._queue) if i["uid"] == clean), None)
        if not it:
            return {"error": "대기열에 없어요."}
        if it.get("src") and Path(it["src"]).exists():
            im = imaging.load_image(it["src"])
            out = self._set_photo(im, original=True)
            if im.mode == "RGBA" and im.getchannel("A").getextrema()[0] < 255:   # 배경 지운 사진이었다
                with self._lock:
                    self._nobg = im
                out = self._photo_payload()
            if it.get("box") and isinstance(out, dict):
                out["box"] = list(it["box"])
        else:      # 예전 대기열(원본을 안 남김) → 완성 사진이라도
            out = self._set_photo(imaging.load_image(it["png"]), original=True)
        if isinstance(out, dict):
            out["queued"] = True
        return out

    def _quick_args(self, src, person: dict):
        """대량 바꾸기·카드에 끌어다 놓기: 자르기와 꾸미기 설정대로."""
        if self._cfg.bulk_crop == "keep":
            w, h = src.size
            side = float(min(w, h))
            box = (w / 2, side / 2 if h > w else h / 2, side)       # 세로 사진은 위쪽(머리)에 맞춘다
        else:
            box = imaging.auto_box(src)
        deco = dict(self._cfg.deco or {}) if self._cfg.bulk_deco == "follow" else {}
        deco["text"] = str(person.get("name", "")).strip()
        return box, deco

    @_safe
    def quick_add(self, person: dict, data_url: str) -> dict:
        """카드에 사진을 끌어다 놓았을 때: 얼굴 맞춤으로 자르고 지금 꾸미기 설정으로 바로 대기열에."""
        uid, prefixed = _clean_uid(person.get("uid"))
        if not uid:
            return {"error": "이 사람의 UID를 알 수 없어요."}
        src = _from_data_url(data_url)
        box, deco = self._quick_args(src, person)
        it = self._queue_put(person, uid, prefixed, src, box, deco)
        return {"queue": self._queue_view(), "thumb": _thumb_url(Path(it["png"]), 160), "uid": uid}

    # ---------------------------------------------------------------- 대량 사진 바꾸기
    _IMG_EXT = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"}

    def _match_name(self, stem: str) -> dict:
        """파일 이름 → 사람. 규칙은 하나: 목록에 보이는 이름 그대로.
        뒤 번호(1, (2))는 떼고, ① 똑같은 이름 → ② 악센트·대소문자·하이픈 무시 → ③ 순서 무시 순으로
        앞 단계에서 못 찾았을 때만 다음 단계로 넘어간다 (순서만 다른 다른 사람이 섞이지 않게)."""
        name = name_key(stem)
        if not name or not self._people.items:
            return {"status": "none", "how": "", "candidates": [], "key": ""}
        k1, k2, k3 = name, loose_key(name), order_key(name)
        idx = self._name_index()
        hit, how = list(idx[0].get(k1, [])), "exact"
        if not hit:
            hit, how = list(idx[1].get(k2, [])), "loose"
        if not hit:
            hit, how = list(idx[2].get(k3, [])), "order"
        if not hit:
            return {"status": "none", "how": "", "candidates": [], "key": k3}
        hit.sort(key=lambda p: (not p.get("me"), not p.get("mine"), bool(p.get("alt")), p.get("kind") != "player"))
        cands = [self._cand(p) for p in hit[:12]]
        status = "ok" if len(hit) == 1 and how != "order" else "multi"
        return {"status": status, "how": how, "candidates": cands, "key": k3}

    def _name_index(self):
        """이름 → 사람 목록 (세 단계용). 세이브를 새로 읽으면 다시 만든다."""
        items = self._people.items
        key = (id(items), len(items))
        if getattr(self, "_nidx_key", None) != key:
            a, b, c = {}, {}, {}
            for p in items:
                n = name_key(p.get("name"))
                if not n:
                    continue
                a.setdefault(n, []).append(p)
                b.setdefault(loose_key(n), []).append(p)
                c.setdefault(order_key(n), []).append(p)
            self._nidx, self._nidx_key = (a, b, c), key
        return self._nidx

    @staticmethod
    def _cand(p: dict) -> dict:
        return {k: p.get(k, "") for k in ("uid", "name", "club", "age", "kind", "newgen", "me", "alt", "squad")}

    @_safe
    def bulk_match(self, names: list) -> dict:
        """파일 이름 목록을 사람과 짝짓는다 (끌어다 놓은 파일용)."""
        return {"rows": [{"file": n, **self._match_name(Path(str(n)).stem)} for n in names],
                "loaded": bool(self._people.items)}

    @_safe
    def bulk_pick_folder(self) -> dict:
        """폴더를 고르면 안의 사진 파일을 모두 짝지어 돌려준다."""
        if not self._window:
            return {"error": "창이 없어요."}
        import webview
        r = self._window.create_file_dialog(webview.FileDialog.FOLDER)
        if not r:
            return {"cancel": True}
        return self.bulk_scan(str(r[0] if isinstance(r, (list, tuple)) else r))

    @_safe
    def bulk_scan(self, folder: str) -> dict:
        """폴더 안 사진을 (다시) 읽어 짝짓는다. 파일 이름을 고친 뒤 '다시 읽기'에도 쓴다."""
        folder = Path(folder)
        if not folder.is_dir():
            return {"error": f"폴더를 찾을 수 없어요: {folder}"}
        files = sorted((p for p in folder.iterdir() if p.suffix.lower() in self._IMG_EXT), key=lambda p: p.name.lower())[:1000]
        rows = []
        for f in files:
            row = {"file": f.name, "path": str(f), **self._match_name(f.stem)}
            try:
                row["thumb"] = _thumb_url(f, 72)
            except Exception:  # noqa: BLE001
                row["thumb"] = ""
            rows.append(row)
        return {"rows": rows, "folder": str(folder), "loaded": bool(self._people.items)}

    @_safe
    def bulk_add_one(self, person: dict, path: str = "", data_url: str = "") -> dict:
        """대량 바꾸기의 한 줄: 얼굴 맞춤으로 자르고 지금 꾸미기로 대기열에."""
        uid, prefixed = _clean_uid(person.get("uid"))
        if not uid:
            return {"error": "UID가 없어요."}
        src = imaging.load_image(path) if path else _from_data_url(data_url)
        box, deco = self._quick_args(src, person)
        self._queue_put(person, uid, prefixed, src, box, deco)
        return {"ok": True, "count": len(self._queue)}

    # ---------------------------------------------------------------- AI로 한꺼번에 그리기
    BATCH_MAX = 500

    def _batch(self):
        if getattr(self, "_batch_obj", None) is None:
            from .batch import Batch
            self._batch_obj = Batch(self._qdir.parent / "batch")
        return self._batch_obj

    @_safe
    def toggle_pin(self, uid: str, name: str = "") -> dict:
        u = str(uid).removeprefix("r-")
        if u in self._cfg.pinned:
            self._cfg.pinned.pop(u)
            on = False
        else:
            self._cfg.pinned[u] = str(name or "")
            on = True
        self._cfg.save()
        return {"pinned": on, "count": len(self._cfg.pinned)}

    def _pinned_people(self, kind: str = "") -> list:
        if not self._cfg.pinned:
            return []
        out = [p for p in (self._people.by_uid(u) for u in self._cfg.pinned) if p]
        if kind:
            out = [p for p in out if p.get("kind", "player") == kind]
        return out

    @_safe
    def batch_people(self, name: str, team: str, kind: str, filt: str = "all", squad: str = "", club: str = "",
                     extra: list | None = None) -> dict:
        """지금 목록 조건 그대로 사람들을 (최대 500명) 돌려준다."""
        idx = self._index
        items = self._people.search(name, team, kind, limit=100000, mine_if_empty=True, squad=squad, club=club)
        if filt == "none":
            items = [p for p in items if not idx.get(p["uid"])]
        elif filt == "has":
            items = [p for p in items if idx.get(p["uid"])]
        elif filt == "ours":
            items = [p for p in items if (idx.get(p["uid"]) or {}).get("ours")]
        pins = self._pinned_people(kind)
        real_pins = {p["uid"] for p in pins}
        if extra:                                # 첫 화면에서 고른 사람 (다른 팀이어도)
            want = {str(u).removeprefix("r-") for u in extra}
            have = {p["uid"] for p in pins}
            pins = [p for p in (self._people.by_uid(u) for u in want) if p and p["uid"] not in have] + pins
        seen = {p["uid"] for p in items}
        items = [p for p in pins if p["uid"] not in seen] + items     # 고정한 선수는 맨 위에
        pin_ids = real_pins
        total = len(items)
        out = []
        for p in items[:self.BATCH_MAX]:
            f = idx.get(p["uid"])
            d = {k: p.get(k, "") for k in ("uid", "name", "club", "cuid", "age", "nationality", "kind", "newgen", "me", "alt", "squad", "pos")}
            d["face"] = self._face_thumb(f["path"], 72) if f else ""
            d["has_face"] = bool(f)
            d["pinned"] = p["uid"] in pin_ids
            clean = str(p["uid"]).removeprefix("r-")
            edit = self._look_edits().get(clean)
            try:
                d["look"] = appearance.short(self._look(clean, p), edit)
            except Exception as e:  # noqa: BLE001  (외모 한 줄 때문에 목록 전체가 안 뜨면 안 된다)
                log.warning("외모 줄 만들기 실패 %s: %s", clean, e)
                d["look"] = ""
            d["look_ed"] = bool(edit)
            d["kits"] = bool(gamesetup.kit_images(str(p.get("cuid", "")), self._cfg.kit_aliases)) if p.get("cuid") else False
            out.append(d)
        return {"items": out, "total": total, "max": self.BATCH_MAX}

    # ---------------------------------------------------------------- 내 PC 그림도구
    def _drawtool(self):
        from . import drawtool
        root = Path(self._cfg.drawtool_dir) if self._cfg.drawtool_dir else drawtool.default_root()
        dt = getattr(self, "_dt", None)
        if dt is None or dt.root != root:
            if dt is not None and dt.task.get("active"):
                return dt
            self._dt = drawtool.DrawTool(root)
        return self._dt

    @_safe
    def drawtool_status(self, with_gpu: bool = False) -> dict:
        from . import drawtool
        st = self._drawtool().status()
        from . import drawtool as _d
        r = _d._RUNNERS.get(str(self._drawtool().root))
        st["runner"] = r.view() if r else {"state": "off", "progress": {}}
        b = self._batch()
        st["batch_busy"] = bool(b.running and not b._stop)
        if with_gpu or not hasattr(self, "_gpu"):
            self._gpu = drawtool.gpu_info()
        st["gpu"] = self._gpu
        st["default"] = not bool(self._cfg.drawtool_dir)
        return st

    @_safe
    def drawtool_pick_dir(self) -> dict:
        from . import drawtool
        dt = self._drawtool()
        if dt.installed() or dt.task.get("active"):
            return {"error": "설치된 뒤에는 폴더를 바꿀 수 없어요. 지우고 다시 설치해 주세요."}
        r = self.pick_folder("")
        if not r:
            return {"cancel": True}
        p = Path(r)
        if p.name != drawtool.FOLDER_NAME:
            p = p / drawtool.FOLDER_NAME
        self._cfg.drawtool_dir = str(p)
        self._cfg.ai_cfg.setdefault("local", {})["dir"] = str(p)
        self._cfg.save()
        return self.drawtool_status()

    @_safe
    def drawtool_install(self, keys: list) -> dict:
        from . import drawtool
        gpu = drawtool.gpu_info()
        if not gpu.get("ok"):
            return {"error": gpu.get("reason") or "그래픽카드를 확인하지 못했어요."}
        dt = self._drawtool()
        self._cfg.ai_cfg.setdefault("local", {})["dir"] = str(dt.root)
        self._cfg.save()
        r = dt.start_install([str(k) for k in keys or []])
        return r if r.get("error") else self.drawtool_status()

    @_safe
    def drawtool_stop(self, force: bool = False) -> dict:
        from . import drawtool
        r = drawtool._RUNNERS.get(str(self._drawtool().root))
        if not r or r.state == "off":
            return {"ok": True}
        b = self._batch()
        if b.running and not b._stop:
            return {"error": "그리는 중이에요. '멈추기'를 먼저 눌러 주세요."}
        if r.busy() and not force:
            cur = next((i["person"].get("name", "") for i in b.items if i.get("status") == "running"), "")
            return {"ask": True, "name": cur}
        if force:
            b.stop()
        r.stop(force=force)
        if not force:
            return {"ok": True, "stopped": True}
        return {"ok": True, "stopped": True, "dropped": True}

    @_safe
    def drawtool_cancel(self) -> dict:
        self._drawtool().cancel()
        return {"ok": True}

    @_safe
    def drawtool_uninstall(self, key: str = "") -> dict:
        """key 가 있으면 그 모델만 (일반=std, 고급=adv). 남은 모델이 없으면 통째로."""
        dt = self._drawtool()
        return dt.remove_model(key) if key else dt.uninstall()

    @_safe
    def drawtool_open_log(self, which: str = "install") -> dict:
        p = self._drawtool().root / ("draw.log" if which == "draw" else "install.log")
        if p.exists() and sys.platform == "win32":
            os.startfile(p)  # type: ignore[attr-defined]
        return {"ok": p.exists()}

    @_safe
    def batch_price(self, engine: str) -> dict:
        from .batch import price_of, WON_PER_USD
        cfg = self._cfg.ai_cfg.get(engine, {})
        pr = price_of(engine, cfg.get("model", ""), str(cfg.get("size") or ""))
        return {**pr, "won": round(pr["usd"] * WON_PER_USD), "model": cfg.get("model") or providers.DEFAULT_MODELS.get(engine, ""),
                "ready": providers.status(engine, cfg) in ("키 있음", "설치됨")}

    # ---------------------------------------------------------------- 내 유니폼 사진
    def _kit_mine_save(self, im) -> dict:
        d = app_data_dir() / "my_kits"
        d.mkdir(parents=True, exist_ok=True)
        f = d / time.strftime("kit_%Y%m%d-%H%M%S.png")
        im.convert("RGBA").save(f)
        return {"path": str(f), "thumb": _thumb_url(f, 260)}

    @_safe
    def kit_mine_pick(self) -> dict | None:
        if not self._window:
            return {"error": "창이 준비되지 않았어요."}
        import webview
        r = self._window.create_file_dialog(webview.FileDialog.OPEN,
                                            file_types=("사진 (*.png;*.jpg;*.jpeg;*.webp;*.bmp)", "모든 파일 (*.*)"))
        if not r:
            return None
        return self._kit_mine_save(imaging.load_image(r[0]))

    @_safe
    def kit_mine_paste(self) -> dict:
        from PIL import ImageGrab
        data = ImageGrab.grabclipboard()
        if isinstance(data, Image.Image):
            return self._kit_mine_save(data)
        if isinstance(data, list) and data:
            return self._kit_mine_save(imaging.load_image(data[0]))
        return {"error": "클립보드에 사진이 없어요. 유니폼 사진을 복사한 뒤 눌러 주세요."}

    @_safe
    def kit_mine_data(self, data: str) -> dict:
        return self._kit_mine_save(_from_data_url(data))

    def _batch_kit(self, person: dict, kind: str, meta: dict | None = None):
        meta = meta or {}
        if meta.get("kit_file") and Path(meta["kit_file"]).exists():   # 내 컴퓨터의 유니폼 사진을 모두에게
            pth = meta["kit_file"]
        elif meta.get("kit_num"):                  # 다른 유니폼 하나를 모두에게
            kits = gamesetup.kit_files(str(meta["kit_num"]))
            pth = kits.get(meta.get("kit_num_kind") or "home") or next(iter(kits.values()), None)
        else:
            cuid = str(person.get("cuid", "") or "")
            kits = gamesetup.kit_images(cuid, self._cfg.kit_aliases) if cuid else {}
            pth = kits.get(kind) or kits.get("home") or self._reg_kit_file(person) or None
        if not pth:
            return None
        im = imaging.load_image(str(pth))
        bg = Image.new("RGB", im.size, (235, 235, 235))
        bg.paste(im, mask=im.getchannel("A") if im.mode == "RGBA" else None)
        return bg

    def _batch_face(self, person: dict, crop_banner: bool = True):
        """지금 쓰이는 사진. 내가 넣은 사진은 아래 이름띠가 있을 수 있어 아래쪽을 잘라서 보낸다."""
        f = self._index.get(str(person.get("uid", "")).removeprefix("r-"))
        if not f:
            return None
        try:
            im = imaging.load_image(f["path"])
        except Exception:  # noqa: BLE001
            return None
        if im.mode == "RGBA":          # 투명 배경 → 밝은 회색
            bg = Image.new("RGB", im.size, (225, 225, 225))
            bg.paste(im, mask=im.getchannel("A"))
            im = bg
        im = im.convert("RGB")
        if crop_banner and f.get("ours"):
            w, h = im.size
            im = im.crop((0, 0, w, int(h * 0.78)))
        return im


    def _batch_job(self, it: dict, meta: dict):
        """사람 하나 → (프롬프트, 참고 사진들)."""
        person = dict(it["person"])
        task = meta.get("task", "face")
        lang = "en" if self._cfg.prompt_lang == "en" or meta.get("engine") == "local" else "ko"
        kit = self._batch_kit(person, meta.get("kit_kind", "home"), meta) if meta.get("use_kit", True) else None
        hint = self._hint(person)
        if task == "kit":
            face = self._batch_face(person)
            if face is None:
                raise RuntimeError("지금 쓰이는 사진이 없어서 유니폼만 바꿀 수 없어요.")
            if meta.get("engine") == "local":
                prompt, _ = prompts.local_prompt(person, task="kit", has_ref=True, ref_mode="photo",
                                                 has_kit=kit is not None, club_hint=hint, template=self._tpl("local_kit"))
            else:
                prompt = prompts.uniform_prompt(person, lang=lang, has_kit=kit is not None, club_hint=hint,
                                                template=self._tpl("api_kit"))
            return _extra(prompt, meta), [face] + ([kit] if kit is not None else [])
        clean = str(person.get("uid", "")).removeprefix("r-")
        if clean and not person.get("look"):
            person["look"] = self._look(clean, person)
        if clean:
            person["look_edit"] = self._look_edits().get(clean) or None
        ref, ref_mode = None, "photo"
        if meta.get("ref"):
            ref = self._batch_face(person)
        if not providers.BY_ID.get(meta.get("engine"), {}).get("ref"):
            ref, kit = None, None
        if meta.get("engine") == "local" and (meta.get("cfg") or {}).get("model") == "adv":
            ref, kit = None, None                # 실사 고급은 글로만 그린다 (참고 사진을 못 봄)
        if ref is None and not person.get("look") and not person.get("look_edit"):
            # 게임 외모 정보가 없고 사진도 못 보내면: 지금 사진에서 피부·머리 색이라도 읽어서 글로 넣는다
            src = self._batch_face(person)
            if src is not None:
                person["look_guess"] = appearance.guess_from_image(src)
        photos = ([ref] if ref is not None else []) + ([kit] if kit is not None else [])
        if meta.get("engine") == "local":        # 그림도구는 짧게, 중요한 것부터
            prompt, _ = prompts.local_prompt(person, task=task, has_ref=ref is not None, ref_mode=ref_mode,
                                             has_kit=kit is not None, action=meta.get("action", "auto"),
                                             expression=meta.get("expression") or self._cfg.expression, club_hint=hint,
                                             template=self._tpl("local_" + task))
            return _extra(prompt, meta), photos
        if task == "gunzo":
            prompt, _ = prompts.gunzo_prompt(person, lang=lang, has_ref=ref is not None, ref_mode=ref_mode,
                                             has_kit=kit is not None, action=meta.get("action", "auto"), club_hint=hint,
                                             local=meta.get("engine") == "local", template=self._tpl("api_gunzo"))
            return _extra(prompt, meta), photos
        prompt, _ = prompts.face_prompt(
            person, lang=lang, template=self._cfg.prompt_template, has_ref=ref is not None, has_kit=kit is not None,
            expression=meta.get("expression") or self._cfg.expression, club_hint=hint,
            manager_outfit=self._cfg.manager_outfit, ref_mode=ref_mode)
        photos = ([ref] if ref is not None else []) + ([kit] if kit is not None else [])
        return _extra(prompt, meta), photos

    @_safe
    def batch_start(self, people: list, task: str, opts: dict) -> dict:
        from .batch import AUTO_ENGINES
        b = self._batch()
        if b.running:
            return {"error": "이미 그리는 중이에요."}
        engine = str(opts.get("engine") or "gemini")
        if engine == "web":                      # 웹사이트: 앱은 준비만, 그리는 건 사람이 사이트에서
            return self._batch_web_start(people, task, opts)
        if engine not in AUTO_ENGINES:
            return {"error": "이 방식은 한꺼번에 그릴 수 없어요."}
        if engine == "local":
            if not self._drawtool().installed():
                return {"error": "먼저 아래 칸에서 그림도구를 설치해 주세요."}
        cfg = self._cfg.ai_cfg.get(engine, {})
        if engine == "local":
            want = str(opts.get("local_model") or "std")
            if want not in self._drawtool().models_ready():
                want = "std"
            cfg = dict(cfg, dir=str(self._drawtool().root), model=want)
            if want == "adv" and task == "kit":
                return {"error": "실사 고급은 사진을 보고 고치지 못해서 '유니폼만'은 안 돼요. 실사 표준을 골라 주세요."}
        if providers.status(engine, cfg) not in ("키 있음", "설치됨"):
            return {"error": "need_key", "engine": engine}
        if task == "kit" and not providers.BY_ID[engine]["ref"]:
            return {"error": "이 방식은 사진을 보낼 수 없어서 유니폼만 바꾸기를 못 해요. 제미나이 API를 골라 주세요."}
        people = [p for p in (people or []) if isinstance(p, dict) and p.get("uid")][:self.BATCH_MAX]
        skipped = 0
        if task == "kit":
            keep = [p for p in people if self._index.get(str(p["uid"]).removeprefix("r-"))]
            skipped, people = len(people) - len(keep), keep
        if not people:
            return {"error": "그릴 사람이 없어요." + (" 유니폼만 바꾸기는 지금 사진이 있는 사람만 돼요." if skipped else "")}
        meta = {"task": task, "engine": engine, "cfg": cfg, "kit_kind": opts.get("kit_kind", "home"),
                "use_kit": bool(opts.get("use_kit", True)), "ref": bool(opts.get("ref")),
                "expression": opts.get("expression", ""), "extra": str(opts.get("extra") or "").strip()[:500],
                "action": str(opts.get("action") or "auto"), "banner": str(opts.get("banner") or "none"),
                "deco": dict(opts.get("deco") or {}), "kit_num": str(opts.get("kit_num") or ""),
                "kit_num_kind": str(opts.get("kit_num_kind") or "home"),
                "kit_file": str(opts.get("kit_file") or ""),
                "started": time.time()}
        pr = self.batch_price(engine)
        meta["won"] = pr.get("won", 0) if isinstance(pr, dict) and pr.get("kind") == "paid" else 0
        b.reset(people, meta)
        b.pause_check = (lambda: bool(getattr(self._cfg, "pause_on_fm", False)) and fm_running()) if engine == "local" else None
        b.start(self._batch_job, workers=1 if engine == "local" else int(opts.get("workers") or 2), post=self._batch_post)
        return {"ok": True, "count": len(people), "skipped": skipped}

    def _batch_web_start(self, people: list, task: str, opts: dict) -> dict:
        b = self._batch()
        site = str(opts.get("site") or "web_gemini")
        if providers.BY_ID.get(site, {}).get("group") != "free_web":
            site = "web_gemini"
        people = [p for p in (people or []) if isinstance(p, dict) and p.get("uid")][:self.BATCH_MAX]
        skipped = 0
        if task == "kit":
            keep = [p for p in people if self._index.get(str(p["uid"]).removeprefix("r-"))]
            skipped, people = len(people) - len(keep), keep
        if not people:
            return {"error": "그릴 사람이 없어요." + (" 유니폼만 바꾸기는 지금 사진이 있는 사람만 돼요." if skipped else "")}
        meta = {"task": task, "engine": site, "web": True, "cfg": {}, "kit_kind": opts.get("kit_kind", "home"),
                "use_kit": bool(opts.get("use_kit", True)), "ref": bool(opts.get("ref")),
                "expression": opts.get("expression", ""), "extra": str(opts.get("extra") or "").strip()[:500],
                "action": str(opts.get("action") or "auto"), "banner": "none", "deco": {},
                "kit_num": str(opts.get("kit_num") or ""), "kit_num_kind": str(opts.get("kit_num_kind") or "home"),
                "kit_file": str(opts.get("kit_file") or ""),
                "started": time.time(), "won": 0}
        b.reset(people, meta)
        return {"ok": True, "count": len(people), "skipped": skipped, "web": True}

    def _web_job(self, iid: str):
        b = self._batch()
        it = b.find(str(iid))
        if not it:
            raise RuntimeError("목록에 없는 사람이에요.")
        if not it.get("web_prompt"):
            prompt, photos = self._batch_job(it, b.meta)
            names = ["참고사진", "유니폼"] if b.meta.get("task") != "kit" else ["선수사진", "유니폼"]
            files = []
            for k, ph in enumerate(photos):
                files.append(str(providers.save_reference(ph, f"{names[min(k, 1)]}_{it['uid']}")))
            if not files:
                prompt = prompts.strip_ref(prompt)
            with b.lock:
                it["web_prompt"], it["web_files"] = prompt, files
            b.save()
        return it

    @_safe
    def batch_web_info(self, iid: str) -> dict:
        it = self._web_job(iid)
        thumbs = []
        for f in it.get("web_files") or []:
            try:
                thumbs.append(_thumb_url(Path(f), 200))
            except Exception:  # noqa: BLE001
                pass
        site = providers.BY_ID.get(self._batch().meta.get("engine"), {})
        return {"prompt": it["web_prompt"], "thumbs": thumbs, "files": len(it.get("web_files") or []),
                "site": site.get("name", ""), "url": site.get("url", "")}

    @_safe
    def batch_web_copy_photo(self, iid: str) -> dict:
        it = self._web_job(iid)
        files = it.get("web_files") or []
        if not files:
            return {"files": 0}
        ok = False
        try:
            ok = clipboard.set_files_and_text(files, "")
        except Exception as e:  # noqa: BLE001
            log.warning("클립보드 실패: %s", e)
        if not ok:
            providers.reveal(Path(files[0]))
        return {"files": len(files), "clip": ok}

    @_safe
    def batch_web_open(self) -> dict:
        site = providers.BY_ID.get(self._batch().meta.get("engine"), {})
        if site.get("url"):
            webbrowser.open(site["url"])
        return {"ok": True}

    @_safe
    def batch_web_set_prompt(self, iid: str, prompt: str) -> dict:
        b = self._batch()
        it = self._web_job(iid)
        with b.lock:
            it["web_prompt"] = str(prompt or "")[:4000]
        b.save()
        return {"ok": True}

    @_safe
    def batch_web_paste(self, iid: str, data_url: str = "") -> dict:
        """사이트에서 나온 그림을 받아서 그 사람 결과로 저장."""
        b = self._batch()
        it = b.find(str(iid))
        if not it:
            return {"error": "목록에 없는 사람이에요."}
        im = None
        if data_url and "," in data_url:
            im = Image.open(io.BytesIO(base64.b64decode(data_url.split(",", 1)[1])))
        else:
            from PIL import ImageGrab
            data = ImageGrab.grabclipboard()
            if isinstance(data, Image.Image):
                im = data
            elif isinstance(data, list) and data:
                im = imaging.load_image(str(data[0]))
        if im is None:
            return {"error": "클립보드에 그림이 없어요. 사이트에서 그림을 오른쪽 클릭 → 이미지 복사 해 주세요."}
        from .batch import _square
        im = _square(im.convert("RGB"))
        png = b.dir / f"{it['id']}_{int(time.time())}.png"
        im.save(png, "PNG")
        with b.lock:
            b._drop(it)
            it.update(status="done", png=str(png), err="", prompt=it.get("web_prompt", ""))
        b.save()
        return {"ok": True, "thumb": _thumb_url(png, 300), **self.batch_status()}

    def _tpl(self, key: str) -> str:
        if key == "api_face":
            return self._cfg.prompt_template or ""
        return str((self._cfg.prompt_tpls or {}).get(key, "") or "")

    @_safe
    def prompt_tpl(self, key: str) -> dict:
        """화면에서 고칠 틀: 지금 값, 처음 값, 쓸 수 있는 칸."""
        if key not in prompts.TPL_VARS:
            return {"error": "모르는 틀이에요."}
        lang = "en" if key.startswith("local") else self._cfg.prompt_lang
        d = prompts.default_tpl(key, lang)
        return {"text": self._tpl(key) or d, "default": d,
                "vars": [[v, prompts.VAR_HELP.get(v, v)] for v in prompts.TPL_VARS[key]]}

    @_safe
    def prompt_tpl_set(self, key: str, text: str) -> dict:
        if key not in prompts.TPL_VARS:
            return {"error": "모르는 틀이에요."}
        lang = "en" if key.startswith("local") else self._cfg.prompt_lang
        t = str(text or "").strip()
        if t == prompts.default_tpl(key, lang).strip() or t in (prompts.default_tpl(key, "ko").strip(), prompts.default_tpl(key, "en").strip()):
            t = ""
        if key == "api_face":
            self._cfg.prompt_template = t
        else:
            tp = dict(self._cfg.prompt_tpls or {})
            if t:
                tp[key] = t
            else:
                tp.pop(key, None)
            self._cfg.prompt_tpls = tp
        self._cfg.save()
        return {"ok": True}

    @_safe
    def prompt_default(self) -> dict:
        return {"ko": prompts.FACE["ko"], "template": self._cfg.prompt_template or ""}

    @_safe
    def batch_status(self) -> dict:
        b = self._batch()
        with b.lock:
            items = [{"id": i["id"], "uid": i["uid"], "name": i["person"].get("name", ""), "club": i["person"].get("club", ""),
                      "status": i["status"], "err": i.get("err", ""), "ver": Path(i["png"]).name if i.get("png") else ""}
                     for i in b.items]
            meta = {k: b.meta.get(k) for k in ("task", "engine", "kit_kind", "spent", "ref", "banner", "won", "web")}
        if meta.get("engine") == "local":
            from . import drawtool
            r = drawtool._RUNNERS.get(str(self._drawtool().root))
            v = r.view() if r else {"state": "off", "progress": {}}
            meta["local_state"], meta["local_progress"] = v["state"], v["progress"]
        return {"items": items, "running": b.running, "stopping": bool(b.running and b._stop), "counts": b.counts(), "meta": meta,
                "paused": bool(getattr(b, "paused", False))}

    @_safe
    def batch_thumbs(self, ids: list) -> dict:
        b = self._batch()
        out = {}
        for iid in ids or []:
            it = b.find(str(iid))
            if it and it.get("png"):
                out[it["id"]] = _thumb_url(Path(it["png"]), 220)
        return {"thumbs": out}

    @_safe
    def batch_big(self, iid: str) -> dict:
        it = self._batch().find(str(iid))
        if not it or not it.get("png"):
            return {"error": "그림이 없어요."}
        f = self._batch_face(it["person"], crop_banner=False)
        before = ""
        if f is not None:
            t = f.copy()
            t.thumbnail((420, 420))
            before = _data_url(t)
        return {"img": _thumb_url(Path(it["png"]), 520), "before": before, "prompt": it.get("prompt", ""),
                "name": it["person"].get("name", "")}

    @_safe
    def batch_again(self, ids: list) -> dict:
        b = self._batch()
        b.again([str(i) for i in ids or []])
        if not b.running and not b.meta.get("web"):
            b.start(self._batch_job, workers=2)
        return self.batch_status()

    @_safe
    def batch_drop(self, ids: list) -> dict:
        self._batch().drop([str(i) for i in ids or []])
        return self.batch_status()

    @_safe
    def batch_stop(self) -> dict:
        self._batch().stop()
        return {"ok": True}

    @_safe
    def batch_resume(self) -> dict:
        b = self._batch()
        if not b.running and not b.meta.get("web") and b.counts().get("wait"):
            b.start(self._batch_job, workers=2)
        return self.batch_status()

    @staticmethod
    def _batch_post(im, it: dict, meta: dict):
        """그림도구 건조: 전신으로 그려도 얼굴 기준으로 머리~허리만 남긴다 (다리·손 실수가 잘려 나감)."""
        if meta.get("task") == "gunzo" and meta.get("engine") == "local":
            box = imaging.waist_box(im)
            if box:
                im = imaging.crop_square(im, box).resize((1024, 1024), Image.LANCZOS)
        return im

    def _gunzo_args(self, src, person: dict, meta: dict):
        """건조: 사진은 자르지 않고 통째로, 이름띠는 고른 대로."""
        w, h = src.size
        side = float(min(w, h))
        box = (w / 2, h / 2, side)
        if h > w:
            box = (w / 2, side / 2, side)
        dd = meta.get("deco") or {}
        if dd.get("caption") or dd.get("rounded") or dd.get("border"):     # 그리기 창에서 고른 꾸미기
            base = dict(self._cfg.deco or {})
            deco = {**base, "caption": bool(dd.get("caption")), "style": dd.get("style") or base.get("style", "gold"),
                    "rounded": bool(dd.get("rounded")), "border": bool(dd.get("border"))}
            deco["text"] = str(person.get("name", "")).strip()
            return box, deco
        if meta.get("banner") == "follow":
            deco = dict(self._cfg.deco or {})
            deco["text"] = str(person.get("name", "")).strip()
            return box, deco
        return box, {}

    @_safe
    def batch_to_queue(self, ids: list) -> dict:
        """다 그린 것들을 지금 자르기·꾸미기 설정대로 대기열에 넣는다."""
        b = self._batch()
        ids = {str(i) for i in ids or []}
        moved = []
        for it in list(b.items):
            if it["id"] not in ids or it["status"] != "done" or not it.get("png"):
                continue
            person = it["person"]
            uid, prefixed = _clean_uid(person.get("uid"))
            if not uid:
                continue
            src = imaging.load_image(it["png"])
            if b.meta.get("task") == "gunzo":
                box, deco = self._gunzo_args(src, person, b.meta)
            else:
                box, _ = self._quick_args(src, person)
                deco = self._gunzo_args(src, person, b.meta)[1]      # 꾸미기는 그리기 창에서 고른 대로
            self._queue_put(person, uid, prefixed, src, box, deco)
            moved.append(it["id"])
        b.drop(moved)
        return {"count": len(moved), "queue": self._queue_view(), **self.batch_status()}

    @_safe
    def queue_view(self) -> dict:
        return {"queue": self._queue_view()}

    @_safe
    def queue_remove(self, ids: list[str]) -> dict:
        ids = set(ids)
        with self._qlock:
            for it in [i for i in self._queue if i["id"] in ids]:
                self._drop_files(it)
                self._queue.remove(it)
            self._save_queue()
        return {"queue": self._queue_view()}

    @_safe
    def queue_clear(self) -> dict:
        return self.queue_remove([i["id"] for i in self._queue])

    @_safe
    def apply_all(self, force: bool = False) -> dict:
        if not self._queue:
            return {"error": "대기열이 비어 있어요."}
        gdir = Path(self._cfg.graphics_dir)
        if not gdir.parent.exists():
            return {"error": f"FM27 사용자 폴더를 찾지 못했어요: {gdir.parent}\n설정에서 graphics 폴더를 지정해 주세요."}
        hb = gamesetup.heartbeat()
        live = bool(hb and hb.get("alive"))
        if not force and not live and fm_running():
            return {"confirm": "fm_running"}
        items = list(self._queue)
        pairs = [(FaceEntry(it["uid"], bool(it["newgen"]), it.get("name", ""), it.get("club", ""),
                            it.get("kind", "player")), Path(it["png"])) for it in items]
        self._pack().apply(pairs)
        conflicts = find_conflicts(gdir, self._cfg.pack_dir, {it["uid"] for it in items})
        pack = self._pack()
        for it in items:
            self._index.map[it["uid"]] = {"path": str(pack.image_path(it["uid"])), "pack": pack.dir.name,
                                          "ours": True, "regen": bool(it["newgen"])}
        names = {it["uid"]: it.get("name") or it["uid"] for it in items}
        for it in items:
            self._drop_files(it)
        done = {it["id"] for it in items}
        with self._qlock:
            self._queue = [i for i in self._queue if i["id"] not in done]
            self._save_queue()
        self._sync_manager()
        refresh = None
        if self._cfg.auto_refresh and gamesetup.heartbeat() and gamesetup.heartbeat().get("alive"):
            refresh = gamesetup.command("refresh", timeout=30)
        return {
            "count": len(items), "queue": self._queue_view(), "refresh": refresh,
            "conflicts": self._conflict_view(conflicts, names),
        }

    # ---------------------------------------------------------------- 내 감독 사진 (플러그인)
    def _manager_uid(self) -> str | None:
        for p in getattr(self._people, "items", []) or []:
            if p.get("me"):
                return str(p.get("uid")).removeprefix("r-")
        return self._cfg.manager_uid or None

    def _sync_manager(self) -> None:
        """내 감독 사진이 적용돼 있으면 플러그인용 파일을 맞춰 둔다. 감독 사진은 config.xml로는 안 바뀐다."""
        try:
            uid = self._manager_uid()
            raw = gamesetup.manager_photo_path()
            img = self._pack().image_path(uid) if uid else None
            if img is not None and img.exists():
                if not raw.exists() or raw.stat().st_mtime < img.stat().st_mtime:
                    gamesetup.write_manager_photo(img)
            elif uid and raw.exists():
                gamesetup.clear_manager_photo()
        except Exception as e:  # noqa: BLE001
            log.warning("감독 사진 동기화 실패: %s", e)

    # ---------------------------------------------------------------- 적용된 얼굴
    @_safe
    def applied_list(self) -> list[dict]:
        pack = self._pack()
        res = []
        for e in sorted(pack.entries(), key=lambda x: (x.name or "~", x.uid)):
            res.append({"uid": e.uid, "name": e.name, "club": e.club, "kind": e.kind, "newgen": e.newgen,
                        "thumb": _thumb_url(pack.image_path(e.uid), 120)})
        return res

    # 한 장씩 지우기: 바로 지우지 않고 몇 초 기다렸다가 지운다 (그 사이 되돌리기 가능)
    @_safe
    def applied_remove_later(self, uid: str, seconds: float = 6) -> dict:
        import time as _t
        with self._lock:
            if not hasattr(self, "_pend"):
                self._pend = {}
                threading.Thread(target=self._pend_loop, daemon=True).start()
            self._pend[str(uid)] = _t.time() + float(seconds)
        return {"ok": True}

    @_safe
    def applied_undo(self, uid: str) -> dict:
        with self._lock:
            ok = getattr(self, "_pend", {}).pop(str(uid), None) is not None
        return {"ok": ok}

    def _pend_loop(self) -> None:
        import time as _t
        while True:
            _t.sleep(0.3)
            try:
                with self._lock:
                    now = _t.time()
                    due = [u for u, t in self._pend.items() if t <= now]
                    for u in due:
                        self._pend.pop(u, None)
                    more = bool(self._pend)
                if due:
                    self._remove_now(due)
                    if not more:
                        self._refresh_game()
            except Exception as e:  # noqa: BLE001
                log.warning("삭제 처리 실패: %s", e)

    def flush_deletes(self) -> None:
        with self._lock:
            due = list(getattr(self, "_pend", {}))
            if hasattr(self, "_pend"):
                self._pend.clear()
        if due:
            self._remove_now(due, rebuild=False)

    def _refresh_game(self) -> None:
        hb = gamesetup.heartbeat()
        if self._cfg.auto_refresh and hb and hb.get("alive"):
            gamesetup.command("refresh", timeout=30)

    def _remove_now(self, uids: list[str], rebuild: bool = True) -> None:
        self._pack().remove([str(u) for u in uids])
        for u in uids:
            if (self._index.map.get(str(u)) or {}).get("ours"):
                self._index.map.pop(str(u), None)
        if rebuild:
            threading.Thread(target=lambda: self._index.build(self._cfg.graphics_dir, force=True), daemon=True).start()
        self._sync_manager()

    @_safe
    def applied_remove(self, uids: list[str]) -> list[dict]:
        self._pack().remove([str(u) for u in uids])
        for u in uids:
            if (self._index.map.get(str(u)) or {}).get("ours"):
                self._index.map.pop(str(u), None)
        threading.Thread(target=lambda: self._index.build(self._cfg.graphics_dir, force=True), daemon=True).start()
        self._sync_manager()
        return self.applied_list()

    @_safe
    def applied_edit(self, uid: str) -> dict:
        pack = self._pack()
        e = next((x for x in pack.entries() if x.uid == str(uid)), None)
        if not e:
            return {"error": "찾을 수 없어요."}
        payload = {"person": {"uid": e.uid, "name": e.name, "club": e.club, "kind": e.kind,
                              "newgen": e.newgen, "age": "", "nationality": ""}}
        img = pack.image_path(e.uid)
        if img.exists():
            payload["photo"] = self.load_image_path(str(img))
        return payload

    @_safe
    def check_conflicts(self) -> list[dict]:
        pack = self._pack()
        entries = {e.uid: e for e in pack.entries()}
        found = find_conflicts(Path(self._cfg.graphics_dir), self._cfg.pack_dir, set(entries))
        return self._conflict_view(found, {u: e.name or u for u, e in entries.items()})

    @_safe
    def conflict_report(self) -> dict:
        """내 사진과 같은 사람을 지정한 다른 팩을 모두 찾아, 팩별로 이김/짐을 묶는다."""
        from .settings import pack_sort_key
        root = Path(self._cfg.graphics_dir)
        pack = self._pack()
        mine = {e.uid: e for e in pack.entries()}
        if not mine:
            return {"total": 0, "groups": []}
        ours_dir = pack.dir.resolve()
        ours_key = pack_sort_key(pack.dir.name)
        groups: dict[str, dict] = {}
        cfgs = faceindex.FaceIndex._configs(root)
        for cfg, uid, ent in faceindex.iter_records(root, cfgs):
            if uid not in mine or cfg.parent.resolve() == ours_dir:
                continue
            top = faceindex.top_folder(root, cfg)
            g = groups.setdefault(top, {"pack": top, "dir": str(root / top), "win": pack_sort_key(top) <= ours_key,
                                        "items": [], "_seen": set()})
            if uid in g["_seen"]:
                continue
            g["_seen"].add(uid)
            g["items"].append({"uid": uid, "name": mine[uid].name or uid, "other": ent["path"],
                               "mine": str(pack.image_path(uid))})
        out = []
        for g in groups.values():
            g.pop("_seen")
            g["items"].sort(key=lambda x: x["name"])
            out.append(g)
        out.sort(key=lambda g: (g["win"], -len(g["items"])))
        hit = {i["uid"] for g in out for i in g["items"]}
        lost = {i["uid"] for g in out if not g["win"] for i in g["items"]}
        return {"total": len(mine), "overlap": len(hit), "lost": len(lost), "groups": out, "ours": pack.dir.name}

    @_safe
    def thumbs(self, paths: list[str]) -> dict:
        """작은 미리보기 (graphics 폴더 안 파일만)."""
        g = Path(self._cfg.graphics_dir).resolve()
        out = {}
        for p in paths[:200]:
            try:
                rp = Path(p).resolve()
                if g in rp.parents:
                    out[p] = _thumb_url(rp, 64)
            except Exception:  # noqa: BLE001
                out[p] = ""
        return out

    def _conflict_view(self, found: dict, names: dict) -> list[dict]:
        g = Path(self._cfg.graphics_dir)

        def rel(p):
            try:
                return str(Path(p).relative_to(g))
            except ValueError:
                return str(p)
        return [{"uid": u, "name": names.get(u, u), "packs": [rel(p) for p in ps], "dirs": list(ps)}
                for u, ps in found.items()]

    @_safe
    def open_dir(self, path: str) -> bool:
        """겹치는 페이스팩 폴더 열기 (graphics 폴더 안만)."""
        d = Path(path)
        g = Path(self._cfg.graphics_dir).resolve()
        if d.is_dir() and (d.resolve() == g or g in d.resolve().parents) and sys.platform == "win32":
            os.startfile(d)  # type: ignore[attr-defined]
            return True
        return False
