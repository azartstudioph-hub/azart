"""Що за кадр перед нами: світло, експозиція, якість. Від цього залежить, які поправки
доречні, а які ні, і чи варто фотографу глянути на фото самому.

Ознаки (теги):
  dark / very_dark   — темне / дуже темне;
  bright             — пересвічене (обличчя або великі ділянки кадру вигоріли);
  backlit            — контрове світло: обличчя помітно темніші за яскравий фон;
  flash              — спалах: обличчя набагато світліші за темний фон;
  color_light        — сильне кольорове світло (сцена, гірлянди): колір не виправляємо;
  mixed              — змішане світло: різні частини кадру освітлені світлом різного кольору;
  flat               — пласке: мало контрасту (туман, «сіре» фото);
  noise              — помітний шум (особливо після освітлення темного кадру);
  blur               — обличчя нечітке (змазано або не в фокусі);
  group / portrait / no_faces — групове фото, портрет, кадр без облич.

Колір світла оцінює «комітет» простих методів (сірий світ, відтінки сірого, сіре по краях,
найсвітліші місця) — як незалежні експерти. Якщо вони погоджуються, оцінка надійна;
якщо ні — колір у кадрі складний, і програма обережніша.

Лише numpy й OpenCV."""
import numpy as np, cv2
import enhance as E

LABELS = dict(dark='темне', very_dark='дуже темне', bright='пересвічене', backlit='контрове світло',
              flash='спалах', color_light='кольорове світло', mixed='змішане світло', flat='мало контрасту',
              noise='шум', blur='нечітке обличчя', green_cast='зелений відтінок', group='групове', portrait='портрет', no_faces='без облич')
REASONS = dict(color_light='сильне кольорове світло: колір лишили як є',
               very_dark='дуже темне фото: сильне освітлення, може бути шум',
               backlit='контрове світло: обличчя освітлено сильніше звичайного',
               bright='пересвічені місця: деталей там уже немає',
               blur='обличчя нечітке',
               wb_conflict='білий одяг і шкіра підказують різний колір',
               ill_disagree='методи оцінки кольору світла не згодні між собою',
               big_change='велика поправка — краще перевірити',
               mixed='змішане світло: частина кадру іншого кольору',
               no_faces_people='люди є, а облич не знайдено (відвернулися чи дрібні)')


def _ill(v):
    """Колір світла як (log R/G, log B/G)."""
    v = np.maximum(np.asarray(v, np.float64), 1e-6)
    return np.array([np.log(v[0]/v[1]), np.log(v[2]/v[1])])


def illuminants(lin):
    """Оцінки кольору світла різними методами на лінійному кадрі (H×W×3, 0..1)."""
    px = lin.reshape(-1, 3)
    mx, mn = px.max(1), px.min(1)
    ok = (mx < 0.95) & (mn > 0.004)
    if ok.sum() < 300: return {}
    v = px[ok]
    out = dict(gray_world=_ill(v.mean(0)), shades_of_gray=_ill((v**6).mean(0)**(1/6)))
    # найсвітліші (але не пересвічені) 2 % пікселів
    y = v @ E.LUMW
    top = v[y >= np.percentile(y, 98)]
    if len(top) >= 30: out['bright'] = _ill(top.mean(0))
    # сіре по краях: різниці між сусідніми пікселями в середньому безбарвні
    g = np.abs(cv2.Sobel(lin, cv2.CV_32F, 1, 0, ksize=3))+np.abs(cv2.Sobel(lin, cv2.CV_32F, 0, 1, ksize=3))
    gm = g.reshape(-1, 3)[ok]
    out['gray_edge'] = _ill((gm**2).mean(0)**0.5)
    return out


def _planck(il):
    """Розклад кольору світла: вздовж «тепле—холодне» (лампа ↔ тінь) і поперек (зелене ↔ пурпурне)."""
    lr, lb = il
    return (lr-lb)/np.sqrt(2), -(lr+lb)/np.sqrt(2)      # тепле >0; зелене >0, пурпурне <0


def committee(lin):
    """Спільна думка методів: медіанний колір світла, наскільки вони згодні, наскільки світло кольорове."""
    ests = illuminants(lin)
    if not ests: return None
    a = np.array(list(ests.values()))
    med = np.median(a, 0)
    spread = float(np.median(np.linalg.norm(a-med, axis=1)))
    warm, green = _planck(med)
    return dict(ill=[round(float(x), 3) for x in med], spread=round(spread, 3),
                warm=round(float(warm), 3), green=round(float(green), 3),
                each={k: [round(float(x), 3) for x in v] for k, v in ests.items()})


def colored(com, p=None):
    """Сильне кольорове світло, яке фотограф лишає як задум: синє, пурпурне, глибоко червоне.
    Зелений відтінок (лампи денного світла) — не задум, його виправляємо."""
    p = p or E.P
    if not com: return False
    strong = max(-com['warm'], -com['green'], com['warm']-p['cl_warm']+p['cl_blue']) > p['cl_blue']
    return bool(strong and max(abs(com['warm']), abs(com['green'])) > 2*com['spread'])


def _quadrant_ill(lin):
    """Колір світла в чотирьох частинах кадру — для змішаного світла (лише малонасичені пікселі)."""
    H, W = lin.shape[:2]
    res = []
    for ys in (slice(0, H//2), slice(H//2, H)):
        for xs in (slice(0, W//2), slice(W//2, W)):
            q = lin[ys, xs].reshape(-1, 3)
            mx, mn = q.max(1), q.min(1)
            ok = (mx < 0.95) & (mn > 0.01) & ((mx-mn)/np.maximum(mx, 1e-6) < 0.35)
            if ok.sum() >= 200: res.append(_ill((q[ok]**4).mean(0)**0.25))
    return res


def noise_level(gray):
    """Шум: розкид дрібних деталей у рівних темних місцях (0..1, як sRGB)."""
    g = gray.astype(np.float32)
    lap = cv2.Laplacian(g, cv2.CV_32F, ksize=3)
    flat = cv2.blur(np.abs(lap), (7, 7))
    dark = (g > 0.04) & (g < 0.35)
    if dark.sum() < 500: return 0.0
    calm = dark & (flat <= np.percentile(flat[dark], 40))
    if calm.sum() < 200: return 0.0
    return float(1.4826*np.median(np.abs(lap[calm]-np.median(lap[calm])))/np.sqrt(20))


def face_sharpness(sm, faces):
    """Чіткість облич: частка найдрібніших деталей серед середніх (масштаб — від розміру обличчя),
    тож не залежить від яскравості й контрасту. Береться найчіткіше з достатньо великих облич:
    фото в фокусі, якщо в фокусі хоч хтось із головних (розмитий малюк на передньому плані — не біда)."""
    best = None
    for f in faces or []:
        x, y, w, h = (int(round(v)) for v in f['sbox'])
        if w < 90: continue          # дрібне обличчя: про чіткість судити не можна
        roi = sm[max(y+h//5, 0):y+h*4//5, max(x+w//6, 0):x+w*5//6]
        if roi.size == 0: continue
        g = cv2.cvtColor(np.ascontiguousarray(roi), cv2.COLOR_RGB2GRAY).astype(np.float32)/255.0
        k = w/150.0
        b1 = cv2.GaussianBlur(g, (0, 0), 1.0*k); b3 = cv2.GaussianBlur(g, (0, 0), 3.0*k)
        v = float(np.var(g-b1)/(np.var(b1-b3)+1e-7))
        best = v if best is None else max(best, v)
    return best


def assess(sm, faces, r, person=None, p=None):
    """Теги кадру, причини глянути самому і впевненість програми (0..1).
    sm — кадр аналізу (uint8), r — результат аналізу (до кінцевих поправок)."""
    p = p or {}
    small = E.small_for_mask(sm.astype(np.float32)/255.0, dict(E.P, mask_side=360))
    lin = E.s2l(small)
    feat = r.get('feat') or {}
    tags, why = [], []
    com = committee(lin)
    L = cv2.cvtColor(small, cv2.COLOR_RGB2Lab)[..., 0]
    mid = float(np.median(L)); clip = float(np.mean((small >= 0.985).all(2)))
    skin = feat.get('skinL')
    nf = int(r.get('faces') or 0)
    # експозиція
    if (skin is not None and skin < 38) or (skin is None and mid < 22): tags.append('very_dark')
    elif (skin is not None and skin < 50) or (skin is None and mid < 35): tags.append('dark')
    if clip > 0.04 or (skin is not None and skin > 82) or float(r.get('face_hot') or 0) >= 6: tags.append('bright')
    # світло на обличчях відносно фону
    if skin is not None and r.get('boxes'):
        H, W = small.shape[:2]
        fm = E.ellipse_mask((H, W), r['boxes'], grow=(0.9, 1.1), soft=(1.0, 1.2)) > 0.2
        bg = L[~fm] if (~fm).sum() > 100 else L.ravel()
        bgL = float(np.percentile(bg, 60))
        if skin < bgL-15 and np.percentile(bg, 90) > 88: tags.append('backlit')
        if skin > bgL+18 and bgL < 45: tags.append('flash')
    # колір світла
    if com:
        if colored(com): tags.append('color_light')
        elif com['green'] > E.P['cl_green']: tags.append('green_cast')
        # методи не згодні, а колір ми таки змінили — варто глянути
        if com['spread'] > 0.3 and np.hypot(*(r.get('wb_shift') or (0, 0))) >= 4: why.append('ill_disagree')
        q = _quadrant_ill(lin)
        if len(q) >= 3:
            qa = np.array(q)
            if float(np.max(np.linalg.norm(qa-np.median(qa, 0), axis=1))) > 0.35: tags.append('mixed')
    # контраст
    Ls = L.astype(np.float32)/2.55
    if 30 < mid/2.55 < 85 and float(np.percentile(Ls, 95)-np.percentile(Ls, 5)) < 38: tags.append('flat')
    # шум: що сильніше освітлюємо, то помітніший
    gain = 2.0**float(r.get('ev') or 0)*255.0/max(float(r.get('white') or 255), 1)
    nz = noise_level(cv2.cvtColor(sm, cv2.COLOR_RGB2GRAY).astype(np.float32)/255.0)*gain
    if nz > 0.016: tags.append('noise')
    shp = face_sharpness(sm, faces)
    if shp is not None and shp < E.P['blur_thr']: tags.append('blur')
    # хто в кадрі
    if nf >= 3: tags.append('group')
    elif nf and max(b[2] for b in r['boxes']) >= 0.16: tags.append('portrait')
    if not nf: tags.append('no_faces')
    # що варто перевірити
    for t in ('color_light', 'very_dark', 'backlit', 'blur', 'mixed'):
        if t in tags: why.append(t)
    if 'bright' in tags and clip > 0.08: why.append('bright')
    wi = r.get('wb_info') or {}
    if wi.get('conflict'): why.append('wb_conflict')
    if abs(float(r.get('ev') or 0)) >= 0.6: why.append('big_change')
    if not nf and person is not None and float(np.mean(person > 0.5)) > 0.2: why.append('no_faces_people')
    why = list(dict.fromkeys(why))
    sev = dict(color_light=0.35, very_dark=0.3, backlit=0.2, blur=0.25, mixed=0.2, bright=0.2, wb_conflict=0.25,
               ill_disagree=0.15, big_change=0.15, no_faces_people=0.1)
    conf = float(np.prod([1-sev.get(w, 0.1) for w in why])) if why else 1.0
    return dict(tags=tags, review=why, conf=round(conf, 2), ill=com, noise=round(nz, 4),
                sharp=None if shp is None else round(shp, 2))
