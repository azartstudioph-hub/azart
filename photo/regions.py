"""Розділення кадру на зони, як це робить фотограф виділеннями:
обличчя, інша шкіра (руки, шия), одяг і волосся (решта людини), фон.

Звідки зони:
* люди — модель сегментації людей (PP-HumanSeg), краї уточнюються по самому фото;
* обличчя — детектор облич (YuNet), м'який овал;
* шкіра — колір шкіри саме цих людей на цьому кадрі: його зразок береться з облич,
  і шукаються схожі за кольором місця на людях (руки, шия, ноги);
* одяг і волосся — решта людини;
* фон — усе, що не людина.

Усередині зон окремо діють тонові підзони (тіні, середина, світлі місця) і насичені
кольори — так правка однієї ділянки не зачіпає решту кадру.

Маски «м'які» (0..1) і в сумі дають 1: межі між зонами плавні, без ореолів.
Для обробки повного фото маски будуються на зменшеній карті й плавно розтягуються.
Лише numpy й OpenCV."""
import numpy as np, cv2
import enhance as E

# основні зони і підзони всередині одягу та фону (світле, кольорове, темне) — як окремі виділення
KEYS = ('face', 'skin', 'clothes', 'clothes_hi', 'clothes_col', 'bg', 'bg_hi', 'bg_sh', 'bg_col')
NAMES = dict(face='обличчя', skin='шкіра (руки, шия)', clothes='одяг і волосся', clothes_hi='світлий одяг',
             clothes_col='яскравий одяг', bg='фон', bg_hi='світлі місця фону (вікна, лампи, білі стіни)',
             bg_sh='темні місця фону', bg_col='кольорові об\'єкти фону (декорації)')
# кольори для показу зон на фото
COLORS = dict(face=(235, 70, 60), skin=(245, 160, 70), clothes=(70, 110, 235), clothes_hi=(150, 200, 255),
              clothes_col=(170, 80, 230), bg=(60, 170, 90), bg_hi=(250, 240, 120), bg_sh=(30, 70, 40),
              bg_col=(40, 210, 200))
PERSON_SIDE = 128           # з якою роздільністю зберігається карта людей у результаті аналізу


def info(sm, faces, boxes, person, sidx):
    """Що треба запам'ятати з аналізу, щоб потім побудувати зони на будь-якому розмірі:
    карта людей (маленька), зразок кольору шкіри (з облич), рамки облич."""
    out = dict(boxes=[tuple(round(float(v), 4) for v in b) for b in boxes or []], person=None, skin=None)
    if person is not None:
        h, w = person.shape[:2]
        k = PERSON_SIDE/float(max(h, w))
        pm = cv2.resize(person, (max(int(round(w*k)), 8), max(int(round(h*k)), 8)), interpolation=cv2.INTER_AREA)
        out['person'] = np.clip(pm*255+0.5, 0, 255).astype(np.uint8)
    ok = [i for i in (sidx or []) if i is not None and len(i[0]) >= 30]
    if ok:
        yy = np.concatenate([i[0] for i in ok]); xx = np.concatenate([i[1] for i in ok])
        px = sm[yy, xx].reshape(-1, 1, 3).astype(np.float32)/255.0
        lab = E.labf(px).reshape(-1, 3)
        ab = lab[:, 1:]
        mu = np.median(ab, 0)
        cov = np.cov((ab-mu).T)+np.eye(2)*3.0
        out['skin'] = dict(mu=[float(v) for v in mu], icov=[float(v) for v in np.linalg.inv(cov).ravel()],
                           L=[float(np.percentile(lab[:, 0], 2)), float(np.percentile(lab[:, 0], 99.5))])
    return out


def masks(img, seg, shape=None):
    """Зони на кадрі img (uint8 або float 0..1, H×W×3) розміру shape (за замовчуванням — як img).
    Повертає {зона: маска 0..1}; у сумі маски дають 1."""
    if shape is None: shape = img.shape[:2]
    h, w = shape
    f = img.astype(np.float32)/255.0 if img.dtype == np.uint8 else img.astype(np.float32)
    if f.shape[:2] != (h, w): f = cv2.resize(f, (w, h), interpolation=cv2.INTER_AREA)
    g = cv2.cvtColor(f, cv2.COLOR_RGB2GRAY)
    rad = max(2, int(round(min(h, w)*0.012)))
    if seg.get('person') is not None:
        per = cv2.resize(seg['person'].astype(np.float32)/255.0, (w, h), interpolation=cv2.INTER_LINEAR)
        per = np.clip(E.guided2(g, per, rad, 2e-3), 0, 1)
    else:
        per = np.zeros((h, w), np.float32)
    boxes = seg.get('boxes') or []
    face = E.ellipse_mask((h, w), boxes, grow=(0.62, 0.8), soft=(0.7, 1.05)) if boxes else np.zeros((h, w), np.float32)
    # людина там, де модель її бачить, або де обличчя (якщо модель не впоралась)
    per = np.maximum(per, face)
    skin = np.zeros((h, w), np.float32)
    sk = seg.get('skin')
    if sk:
        lab = E.labf(f)
        d = lab[..., 1:]-np.array(sk['mu'], np.float32)
        ic = np.array(sk['icov'], np.float32).reshape(2, 2)
        m2 = d[..., 0]*d[..., 0]*ic[0, 0]+2*d[..., 0]*d[..., 1]*ic[0, 1]+d[..., 1]*d[..., 1]*ic[1, 1]
        lo, hi = sk['L']
        tone = E.ss(lab[..., 0], lo-12, lo)*(1-E.ss(lab[..., 0], hi+4, hi+12))
        # колір шкіри цих людей; бежевий одяг схожий за відтінком, тож поріг строгий
        skin = E.ss(np.exp(-0.3*m2).astype(np.float32), 0.35, 0.75)*tone
        skin = np.clip(E.guided2(g, skin, max(1, rad//2), 4e-3), 0, 1)*per
    skin = np.clip(skin-face, 0, 1)
    clothes = np.clip(per-face-skin, 0, 1)
    bg = np.clip(1.0-per, 0, 1)
    tot = face+skin+clothes+bg+1e-6
    out = dict(face=face/tot, skin=skin/tot)
    # підзони за тим, яке місце на оригіналі: світле, темне, яскраво-кольорове (згладжено, без ореолів)
    lab = E.labf(cv2.blur(f, (3, 3)))
    L, C = lab[..., 0], np.hypot(lab[..., 1], lab[..., 2])
    wh = E.ss(L, 74.0, 88.0)
    wsh = (1-E.ss(L, 18.0, 34.0))*(1-wh)
    wcol = E.ss(C, 30.0, 46.0)*(1-wh-wsh)
    for k, m in (('clothes', clothes/tot), ('bg', bg/tot)):
        hi_, col = m*wh, m*wcol
        out[k+'_hi'] = hi_; out[k+'_col'] = col
        rest = m-hi_-col
        if k == 'bg':
            out['bg_sh'] = m*wsh; rest = rest-out['bg_sh']
        out[k] = np.clip(rest, 0, 1)
    return out


def overlay(img8, seg, alpha=0.62):
    """Зони кольорами поверх приглушеного фото (для показу фотографу)."""
    ms = masks(img8, seg)
    g = cv2.cvtColor(cv2.cvtColor(img8, cv2.COLOR_RGB2GRAY), cv2.COLOR_GRAY2RGB).astype(np.float32)
    g = 70+g*0.6
    col = np.zeros_like(g)
    for k, m in ms.items(): col += m[..., None]*np.array(COLORS[k], np.float32)
    return np.clip(g*(1-alpha)+col*alpha, 0, 255).astype(np.uint8)


def tone_weights(L):
    """Тонові підзони за світлотою L* (0..100): тіні, середина, світлі місця (у сумі 1)."""
    sh = 1-E.ss(L, 22.0, 45.0)
    hi = E.ss(L, 70.0, 90.0)
    return sh, np.clip(1-sh-hi, 0, 1), hi


def apply_maps(img_small, r, shape, zm):
    """Додає до карт поправок (як від зон, намальованих вручну) поправки зон кадру з r['regions']:
    {зона: {ev, sat, temp, tint}}."""
    reg = r.get('regions') or {}
    seg = r.get('seg')
    if not reg or not seg: return zm
    ms = masks(img_small, seg, shape)
    for k, vals in reg.items():
        m = ms.get(k)
        if m is None: continue
        for p, v in vals.items():
            if abs(v) <= 1e-4 or p not in ('ev', 'sat', 'temp', 'tint'): continue
            zm[p] = zm[p]+m*float(v) if p in zm else m*float(v)
    return zm
