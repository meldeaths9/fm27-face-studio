"""게임의 뉴젠 외모 코드 풀기.

플러그인이 모은 문자열(예: 'adē¡qrcaaaafac')은 글자마다 (코드값 - 97)이 숫자 하나다.
FMAX 화면과 12명을 맞춰 본 결과:
  0 성별(0 남/1 여)  1 인종(FM 순서)  2 키(cm)  3 몸무게(kg)  4 나이  5 피부색(1~20)
  6 머리 길이(1 짧음/2 중간)  7 머리색(0 검정, 2 진한 갈색, 5 밝은 갈색 …)
나머지 칸은 아직 모른다.
"""
from __future__ import annotations

ETHNIC = [
    ("북유럽계", "Northern European"), ("지중해/히스패닉계", "Mediterranean/Hispanic"),
    ("북아프리카/중동계", "North African/Middle Eastern"), ("아프리카/카리브계", "African/Caribbean"),
    ("남아시아계(인도 등)", "South Asian"), ("동남아시아계", "Southeast Asian"), ("태평양 원주민계", "Pacific Islander"),
    ("아메리카 원주민계", "Native American"), ("호주 원주민계", "Aboriginal Australian"),
    ("흑인·백인 혼혈", "mixed Black and white heritage"), ("동아시아계", "East Asian"),
]
HAIR_LEN = {0: ("민머리", "bald"), 1: ("짧은 머리", "short hair"), 2: ("중간 길이 머리", "medium-length hair"),
            3: ("긴 머리", "long hair")}
HAIR_COL = {0: ("검은", "black"), 2: ("진한 갈색", "dark brown"), 5: ("밝은 갈색", "light brown")}


def decode(code: str) -> dict | None:
    if not code or len(code) < 8:
        return None
    v = [ord(ch) - 97 for ch in code]
    d = {"female": v[0] == 1, "ethnic": v[1], "height": v[2], "weight": v[3], "age": v[4], "skin": v[5],
         "hair_len": v[6], "hair_col": v[7]}
    if not (120 <= d["height"] <= 230 and 0 <= d["skin"] <= 25):
        return None
    return d


def _skin(n: int, lang: str) -> str:
    ko = ["아주 밝은", "밝은", "밝은 올리브빛", "중간 톤의", "갈색", "진한 갈색", "아주 짙은"]
    en = ["very fair", "fair", "light olive", "medium", "brown", "dark brown", "very dark"]
    i = 0 if n <= 2 else 1 if n <= 5 else 2 if n <= 8 else 3 if n <= 11 else 4 if n <= 14 else 5 if n <= 18 else 6
    return (ko if lang == "ko" else en)[i]


def _build(d: dict, lang: str) -> str:
    try:
        bmi = d["weight"] / ((d["height"] / 100) ** 2)
    except ZeroDivisionError:
        return ""
    if bmi < 21.5:
        return "호리호리하고 마른 체형" if lang == "ko" else "a lean, slim build"
    if bmi < 25.5:
        return "탄탄한 운동선수 체형" if lang == "ko" else "an athletic build"
    return "다부지고 묵직한 체형" if lang == "ko" else "a stocky, heavy build"


def describe(code: str, lang: str = "ko") -> str:
    """프롬프트에 넣을 외모 문장. 모르는 값은 뺀다."""
    d = decode(code)
    if not d:
        return ""
    i = 1 if lang == "en" else 0
    parts = []
    if 0 <= d["ethnic"] < len(ETHNIC):
        parts.append(ETHNIC[d["ethnic"]][i])
    parts.append(f"{_skin(d['skin'], lang)} 피부(20단계 중 {d['skin']})" if lang == "ko" else f"{_skin(d['skin'], lang)} skin")
    col = HAIR_COL.get(d["hair_col"])
    ln = HAIR_LEN.get(d["hair_len"])
    if lang == "ko":
        if col or ln:
            parts.append(" ".join(x for x in ((col[0] if col else ""), (ln[0] if ln else "머리")) if x))
        parts.append(f"키 {d['height']}cm")
    else:
        if col or ln:
            parts.append(" ".join(x for x in ((col[1] if col else ""), (ln[1] if ln else "hair")) if x))
        parts.append(f"{d['height']} cm tall")
    b = _build(d, lang)
    if b:
        parts.append(b)
    return ", ".join(parts)


def summary(code: str) -> str:
    """앱 화면용 짧은 표시."""
    d = decode(code)
    if not d:
        return ""
    eth = ETHNIC[d["ethnic"]][0] if 0 <= d["ethnic"] < len(ETHNIC) else "?"
    col = HAIR_COL.get(d["hair_col"], ("?",))[0]
    ln = HAIR_LEN.get(d["hair_len"], ("?",))[0]
    return f"{eth} · 피부 {d['skin']}/20 · {col} {ln} · {d['height']}cm · {_build(d, 'ko')}"


# ------------------------------------------------------------------ 사진에서 피부·머리 색 짐작
def guess_from_image(im) -> str:
    """게임 3D 얼굴(또는 사진)에서 피부색·머리색을 영어 한 마디로. 못 하면 빈 글자.
    게임에 외모 정보가 없는 뉴젠을 사진 없이 그릴 때 쓴다."""
    try:
        import colorsys
        from PIL import Image
        im = im.convert("RGBA").resize((128, 128), Image.BILINEAR)
        px = im.load()

        def region(x0, x1, y0, y1):
            out = []
            for y in range(int(y0 * 128), int(y1 * 128)):
                for x in range(int(x0 * 128), int(x1 * 128)):
                    r, g, b, a = px[x, y]
                    if a > 200 and not (abs(r - g) < 6 and abs(g - b) < 6 and r > 200):   # 투명·회색 배경 빼기
                        out.append((r, g, b))
            return out

        def median(cs):
            cs = sorted(cs, key=lambda c: sum(c))
            return cs[len(cs) // 2]

        skin = region(0.38, 0.62, 0.50, 0.64)          # 볼·코
        if len(skin) < 40:
            return ""
        r, g, b = median(skin)
        lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
        # 게임 3D 얼굴은 조명 때문에 실제보다 조금 어둡게 나온다
        skin_t = ("very fair" if lum > 0.72 else "fair" if lum > 0.60 else "light olive" if lum > 0.53
                  else "tan" if lum > 0.50 else "dark brown" if lum > 0.40 else "very dark brown")
        hair = region(0.30, 0.70, 0.05, 0.20)          # 이마 위
        hair_t = "a shaved head"
        if len(hair) > 120:
            hr, hg, hb = median(hair)
            # 머리 자리 색이 피부와 비슷하면 민머리
            if abs(hr - r) + abs(hg - g) + abs(hb - b) > 60:
                h, s, v = colorsys.rgb_to_hsv(hr / 255, hg / 255, hb / 255)
                if v < 0.16:
                    c = "black"
                elif s < 0.18 and v > 0.55:
                    c = "grey"
                elif (h < 0.07 or h > 0.95) and s > 0.45 and v > 0.3:
                    c = "ginger red"
                elif 0.07 <= h < 0.17 and v > 0.55 and s < 0.55:
                    c = "blonde"
                elif 0.05 <= h < 0.17 and v > 0.42:
                    c = "light brown"
                elif v < 0.3:
                    c = "dark brown"
                else:
                    c = "brown"
                hair_t = f"{c} hair"
        return f"{skin_t} skin, {hair_t}"
    except Exception:  # noqa: BLE001
        return ""


# ------------------------------------------------------------------ 사용자가 고친 외모
# 고친 값은 앱 쪽 키로 저장한다 (게임 숫자와 따로). 고르기 칸: (키, 한국어, 영어)
HAIR_LENS = [("bald", "민머리", "a shaved head"), ("short", "짧음", "short"), ("medium", "중간", "medium-length"),
             ("long", "긴 머리", "long")]
HAIR_COLS = [("black", "검정", "black"), ("dkbrown", "진한 갈색", "dark brown"), ("ltbrown", "밝은 갈색", "light brown"),
             ("blond", "금발", "blond"), ("red", "빨강", "ginger red"), ("grey", "회색", "grey")]
HAIR_STYLES = [("plain", "보통", ""), ("curly", "곱슬", "curly"), ("afro", "아프로", "afro"),
               ("dreads", "드레드", "dreadlocks"), ("braids", "땋은 머리", "braided cornrows")]
BEARDS = [("none", "없음", "clean-shaven"), ("stubble", "짧게", "light stubble"), ("full", "덥수룩", "a full beard")]
SKIN7 = [2, 4, 7, 10, 13, 16, 20]          # 피부 색 칸 7개가 가리키는 20단계 값
_LEN_FROM_GAME = {0: "bald", 1: "short", 2: "medium", 3: "long"}
_COL_FROM_GAME = {0: "black", 2: "dkbrown", 5: "ltbrown"}
EDIT_KEYS = ("ethnic", "skin", "hair_len", "hair_col", "hair_style", "beard")


def options() -> dict:
    return {"ethnic": [[i, e[0]] for i, e in enumerate(ETHNIC)], "skin": SKIN7,
            "hair_len": [[k, ko] for k, ko, _ in HAIR_LENS], "hair_col": [[k, ko] for k, ko, _ in HAIR_COLS],
            "hair_style": [[k, ko] for k, ko, _ in HAIR_STYLES], "beard": [[k, ko] for k, ko, _ in BEARDS]}


def base(code: str) -> dict:
    """게임 외모 코드 → 고치기 화면과 같은 키. 모르면 빈 dict."""
    d = decode(code)
    if not d:
        return {}
    out = {"skin": d["skin"], "height": d["height"], "weight": d["weight"]}
    if 0 <= d["ethnic"] < len(ETHNIC):
        out["ethnic"] = d["ethnic"]
    if d["hair_len"] in _LEN_FROM_GAME:
        out["hair_len"] = _LEN_FROM_GAME[d["hair_len"]]
    if d["hair_col"] in _COL_FROM_GAME:
        out["hair_col"] = _COL_FROM_GAME[d["hair_col"]]
    return out


def merged(code: str, edit: dict | None) -> dict:
    out = base(code)
    for k in EDIT_KEYS:
        if (edit or {}).get(k) not in (None, ""):
            out[k] = edit[k]
    return out


def _pick(table, key, i):
    for row in table:
        if row[0] == key:
            return row[i]
    return ""


def describe_look(d: dict, lang: str = "en") -> str:
    i = 2 if lang == "en" else 1
    parts = []
    eth = d.get("ethnic")
    if isinstance(eth, int) and 0 <= eth < len(ETHNIC):
        parts.append(ETHNIC[eth][1 if lang == "en" else 0])
    if d.get("skin") not in (None, ""):
        sk = _skin(int(d["skin"]), lang)
        parts.append(f"{sk} skin" if lang == "en" else f"{sk} 피부")
    ln, col, sty = d.get("hair_len"), d.get("hair_col"), d.get("hair_style")
    if ln == "bald":
        parts.append(_pick(HAIR_LENS, "bald", i))
    elif ln or col or (sty and sty != "plain"):
        words = [_pick(HAIR_LENS, ln, i) if ln else "", _pick(HAIR_COLS, col, i) if col else "",
                 _pick(HAIR_STYLES, sty, i) if sty and sty != "plain" else ""]
        w = " ".join(x for x in words if x)
        parts.append(f"{w} hair" if lang == "en" else f"{w} 머리")
    if d.get("beard"):
        parts.append(_pick(BEARDS, d["beard"], i) if lang == "en" else "수염 " + _pick(BEARDS, d["beard"], i))
    if d.get("height"):
        parts.append(f"{d['height']} cm tall" if lang == "en" else f"키 {d['height']}cm")
        if d.get("weight"):
            b = _build(d, lang)
            if b:
                parts.append(b)
    return ", ".join(p for p in parts if p)


def look_text(person: dict, lang: str = "en") -> str:
    """프롬프트에 넣을 외모 문장. 사용자가 고친 값이 있으면 그걸 섞는다."""
    code, edit = str(person.get("look", "") or ""), person.get("look_edit")
    if edit:
        return describe_look(merged(code, edit), lang)
    return describe(code, lang)


def short(code: str, edit: dict | None) -> str:
    """사람 카드에 보일 짧은 한 줄. 아무것도 모르면 빈 글자."""
    d = merged(code, edit)
    parts = []
    eth = d.get("ethnic")
    if isinstance(eth, int) and 0 <= eth < len(ETHNIC):
        parts.append(ETHNIC[eth][0].split("(")[0])
    if d.get("skin") not in (None, ""):
        parts.append(_skin(int(d["skin"]), "ko").removesuffix("의") + " 피부")
    hair = d.get("hair_len")
    if hair == "bald":
        parts.append("민머리")
    else:
        w = " ".join(x for x in (_pick(HAIR_COLS, d.get("hair_col"), 1), _pick(HAIR_STYLES, d.get("hair_style"), 1)
                                 if d.get("hair_style") not in (None, "", "plain") else "",
                                 _pick(HAIR_LENS, hair, 1) if hair else "") if x)
        if w:
            parts.append(w)
    if d.get("beard") and d["beard"] != "none":
        parts.append("수염 " + _pick(BEARDS, d["beard"], 1))
    return " · ".join(parts)
