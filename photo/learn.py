"""Навчання на прикладах фотографа.

Звідки беруться приклади:
* пари «оригінал → готове фото» (папки з однаковими назвами файлів);
* ручні поправки в програмі: що фотограф змінив повзунками після автообробки.

З кожного прикладу береться не «які повзунки рухали», а якого результату хотів
фотограф: світлота шкіри, світлота кадру, глибина чорного, колір шкіри й білого.
Такі цілі не залежать від версії програми: якщо правила автообробки зміняться,
старі приклади лишаються корисними.

Як використовується: для нового фото знаходимо схожі приклади (за ознаками кадру:
яскравість, контраст, світло, обличчя, колір) і зсуваємо цілі автообробки туди,
куди їх зсував фотограф на схожих кадрах. Що менше схожих прикладів, то слабший
зсув: на незнайомих кадрах лишаються звичайні правила.

Лише numpy: працює і в зібраній програмі для Windows 7."""
import os, json, time, threading
import numpy as np, cv2
import enhance as E

VERSION = 1
FRAME_N, SKIN_N = 5000, 1500      # скільки пікселів кадру й шкіри беремо для вимірювань
# чого хотів фотограф: світлота й колір шкіри, глибина чорного, світлі місця, світлота кадру, колір кадру
OUT_KEYS = ('skinL', 'skin_a', 'skin_b', 'lo', 'hi', 'mid', 'fa', 'fb', 'face_x', 'p10', 'p25', 'p75', 'p90', 'C')
# зони кадру: наскільки фотограф зробив зону світлішою (rL) чи насиченішою (rC), ніж решту кадру
REG_KEYS = tuple('r%s_%s' % (q, k) for q in ('L', 'C') for k in ('face', 'skin', 'clothes', 'clothes_hi', 'clothes_col',
                                                                   'bg', 'bg_hi', 'bg_sh', 'bg_col'))
# ознаки кадру для пошуку схожих прикладів і їхній масштаб («наскільки відрізняються помітно»)
FEAT_SCALE = dict(skinL=5.0, skin_a=4.0, skin_b=5.0, lo=10.0, hi=12.0, mid=6.0, fa=3.0, fb=4.0,
                  std=5.0, face_w=0.12, nf=1.0)
LIMITS = dict(ev=0.8, temp=0.25, tint=0.25, white=45.0, black=20.0, sat=0.35, contrast=0.35, gamma=0.25,
              rev=0.45, rsat=0.35)

FIT_SIDE = 420
# що підбираємо, щоб відтворити готове фото (у тих самих одиницях, що й ручні поправки)
FIT_KEYS = ('ev', 'temp', 'tint', 'black', 'mid', 'contrast', 'sat')
FIT_STEP = dict(ev=0.25, temp=0.06, tint=0.06, black=4.0, mid=0.08, contrast=0.1, sat=0.1)
FIT_REG = dict(ev=0.002, temp=0.004, tint=0.004, black=0.0004, mid=0.004, contrast=0.006, sat=0.004)


# ------------------------------------------------------------------ спільне
def small(rgb8, side=FIT_SIDE):
    h, w = rgb8.shape[:2]
    k = side/max(h, w)
    if k >= 1: return rgb8
    return cv2.resize(rgb8, (max(1, round(w*k)), max(1, round(h*k))), interpolation=cv2.INTER_AREA)


def align(orig8, ref8, side=FIT_SIDE):
    """Однаковий маленький розмір для пари. Якщо пропорції різні (фото обрізане), пари немає."""
    a, b = small(orig8, side), small(ref8, side)
    ra, rb = a.shape[1]/a.shape[0], b.shape[1]/b.shape[0]
    if abs(ra-rb) > 0.02:
        if abs(ra-1/rb) < 0.02: b = np.ascontiguousarray(np.rot90(b))     # повернуте — пробуємо обидва боки
        else: return None
    if b.shape[:2] != a.shape[:2]: b = cv2.resize(b, (a.shape[1], a.shape[0]), interpolation=cv2.INTER_AREA)
    return a, b


def quick(rgb8, r):
    """Швидке відтворення без локальних масок (білий одяг, обличчя, червоні очі):
    баланс, експозиція, рівні, середні тони, контраст, насиченість, нерівне світло."""
    lut_lin, lut8 = E.channel_luts(r)
    if not (r.get('light') or abs(r.get('sat', 0)) > 1e-3):
        out = np.empty_like(rgb8)
        for c in range(3): out[..., c] = cv2.LUT(np.ascontiguousarray(rgb8[..., c]), lut8[c])
        return out
    return E._float_block(rgb8, 0, rgb8.shape[0], None, {}, dict(r, hsl=None), lut_lin)


def lab(rgb8):
    return E.lab8(rgb8)


# ------------------------------------------------------------------ підбір поправок під готове фото
def _nelder_mead(f, x0, step, iters=260, tol=1e-4):
    n = len(x0)
    pts = [np.array(x0, np.float64)]
    for i in range(n):
        x = pts[0].copy(); x[i] += step[i]; pts.append(x)
    val = [f(x) for x in pts]
    for _ in range(iters):
        o = np.argsort(val); pts = [pts[i] for i in o]; val = [val[i] for i in o]
        if abs(val[-1]-val[0]) < tol*(abs(val[0])+1e-9): break
        c = np.mean(pts[:-1], 0)
        xr = c+(c-pts[-1]); fr = f(xr)
        if fr < val[0]:
            xe = c+2*(c-pts[-1]); fe = f(xe)
            if fe < fr: pts[-1], val[-1] = xe, fe
            else: pts[-1], val[-1] = xr, fr
        elif fr < val[-2]: pts[-1], val[-1] = xr, fr
        else:
            xc = c+0.5*(pts[-1]-c); fc = f(xc)
            if fc < val[-1]: pts[-1], val[-1] = xc, fc
            else:
                pts = [pts[0]]+[pts[0]+0.5*(p-pts[0]) for p in pts[1:]]
                val = [val[0]]+[f(p) for p in pts[1:]]
    i = int(np.argmin(val))
    return pts[i], val[i]


def strip_local(r):
    return dict(r, whites=0.0, whites_hi=0.0, guard=0.0, redeye=[])


def fit_adjust(orig_s, ref_s, r, keys=FIT_KEYS):
    """Ручні поправки (як із повзунків), з якими автообробка r найближча до готового фото.
    orig_s, ref_s — вирівняні маленькі кадри. Повертає (поправки, похибка до, похибка після)."""
    base = strip_local(r)
    Lr = lab(ref_s)
    w = np.ones(Lr.shape[:2], np.float32)
    # пересвічене на готовому фото не підказує, наскільки світліше треба — важить менше
    w[(ref_s >= 250).all(2)] = 0.3

    def err_of(rr):
        d = lab(quick(orig_s, rr))-Lr
        return float(np.sum(np.sqrt(np.sum(d*d, 2)+0.25)*w)/w.sum())

    def f(x):
        adj = {k: float(v) for k, v in zip(keys, x)}
        reg = sum(FIT_REG[k]*(adj[k]/FIT_STEP[k])**2*FIT_STEP[k]**0 for k in keys)
        return err_of(E.with_adjust(base, adj))+reg
    e0 = err_of(E.with_adjust(base, None))
    x, _ = _nelder_mead(f, np.zeros(len(keys)), [FIT_STEP[k] for k in keys])
    x, _ = _nelder_mead(f, x, [FIT_STEP[k]*0.3 for k in keys], iters=160)
    adj = {k: round(float(v), 3) for k, v in zip(keys, x)}
    return adj, e0, err_of(E.with_adjust(base, adj))


# ------------------------------------------------------------------ зонд: невелика вибірка пікселів кадру й шкіри
def make_probe(sm, sidx=None, boxes=None, seg=None, frame_n=FRAME_N, skin_n=SKIN_N):
    """Невелика вибірка пікселів: рівна сітка по кадру і шкіра головних облич.
    Зберігає й координати шкіри, щоб узяти ті самі точки на готовому фото фотографа,
    і які точки сітки лежать на обличчях (щоб відрізнити правку облич від правки всього кадру)."""
    H, W = sm.shape[:2]
    step = max(1, int(np.sqrt(H*W/float(frame_n))))
    pr = dict(shape=(H, W), step=step, px=np.ascontiguousarray(sm[step//2::step, step//2::step].reshape(-1, 3)),
              sy=None, sx=None, skin=None, onface=None, boxes=[tuple(b) for b in boxes or []], reg=None)
    if boxes:
        gy, gx = np.mgrid[step//2:H:step, step//2:W:step]
        m = E.ellipse_mask((H, W), list(boxes), grow=(1.0, 1.25), soft=(1.0, 1.01)) > 0.5
        pr['onface'] = m[gy, gx].ravel()
    if seg is not None:
        import regions as RG
        k = min(1.0, 480.0/max(H, W))
        hs, ws = max(int(H*k), 8), max(int(W*k), 8)
        ms = RG.masks(cv2.resize(sm, (ws, hs), interpolation=cv2.INTER_AREA), seg)
        gy, gx = np.mgrid[step//2:H:step, step//2:W:step]
        yy = np.minimum((gy.ravel()*k).astype(np.int32), hs-1); xx = np.minimum((gx.ravel()*k).astype(np.int32), ws-1)
        pr['reg'] = np.stack([ms[q][yy, xx] for q in RG.KEYS], 1).astype(np.float16)
    ok = [i for i in (sidx or []) if i is not None and len(i[0])]
    if ok:
        yy = np.concatenate([i[0] for i in ok]); xx = np.concatenate([i[1] for i in ok])
        k = max(1, len(yy)//skin_n)
        pr['sy'], pr['sx'] = yy[::k].astype(np.int16), xx[::k].astype(np.int16)
        pr['skin'] = np.ascontiguousarray(sm[pr['sy'], pr['sx']])
    return pr


def resample(pr, img8):
    """Ті самі точки зонда на іншому зображенні (тих самих пропорцій, будь-якого розміру)."""
    H, W = pr['shape']; h, w = img8.shape[:2]
    if (h, w) != (H, W): img8 = cv2.resize(img8, (W, H), interpolation=cv2.INTER_AREA)
    st = pr['step']
    out = dict(pr, px=np.ascontiguousarray(img8[st//2::st, st//2::st].reshape(-1, 3)), skin=None)
    if pr.get('sy') is not None: out['skin'] = np.ascontiguousarray(img8[pr['sy'], pr['sx']])
    return out


def _lab_px(px8):
    return E.labf(px8.reshape(-1, 1, 3).astype(np.float32)/255.0).reshape(-1, 3)


def measure(pr):
    """Що бачить людина: глибина чорного й світлі місця (яскравість 0..255), світлота кадру,
    колір кадру (малонасичені середні тони), світлота й колір шкіри."""
    px = pr['px']
    Y = px.astype(np.float32) @ E.LUMA8
    lo, hi = np.percentile(Y, [0.5, 99.5])
    lab = _lab_px(px)
    L = lab[:, 0]
    m = {'lo': float(lo), 'hi': float(hi), 'mid': float(np.median(L)), 'std': float(np.std(L))}
    # форма тонової кривої: світлота на 10, 25, 75, 90 % кадру
    for q, v in zip((10, 25, 75, 90), np.percentile(L, (10, 25, 75, 90))): m['p%d' % q] = float(v)
    # насиченість кольорових місць (не сірих, не пересвічених і не чорних)
    C = np.hypot(lab[:, 1], lab[:, 2])
    col = (C > 12) & (L > 15) & (L < 95)
    m['C'] = float(np.mean(C[col])) if col.sum() >= 50 else 0.0
    sel = (L > 15) & (L < 92) & (np.hypot(lab[:, 1], lab[:, 2]) < 25)
    if sel.sum() < 50: sel = (L > 5)
    m['fa'], m['fb'] = (float(v) for v in np.median(lab[sel, 1:], 0))
    if pr.get('skin') is not None and len(pr['skin']) >= 30:
        med = np.median(pr['skin'].astype(np.float32), 0).reshape(1, 1, 3)
        m['skinL'], m['skin_a'], m['skin_b'] = (float(v) for v in E.labf(med/255.0)[0, 0])
    return m


def _curves(o, t, bins=32):
    """Монотонні криві «оригінал → готове» для кожного каналу (медіани за кошиками)."""
    xs = (np.arange(bins)+0.5)*256.0/bins
    cs = []
    for c in range(3):
        q = np.minimum((o[:, c].astype(np.int32)*bins)//256, bins-1)
        med = np.full(bins, np.nan)
        for b in np.unique(q):
            v = t[q == b, c]
            if len(v) >= 4: med[b] = np.median(v)
        ok = ~np.isnan(med)
        if ok.sum() < 4: return None
        y = np.interp(xs, xs[ok], med[ok])
        cs.append(np.maximum.accumulate(y))
    return xs, cs


def face_local(pr, ref_px, ref_skin):
    """Наскільки обличчя на готовому фото світліші (ΔL*), ніж дала б зміна всього кадру:
    криві «оригінал → готове» будуються за пікселями поза обличчями й застосовуються до шкіри."""
    if pr.get('skin') is None or ref_skin is None or pr.get('onface') is None: return None
    out = ~pr['onface']
    if out.sum() < 300: return None
    cv = _curves(pr['px'][out], ref_px[out].astype(np.float32))
    if cv is None: return None
    xs, cs = cv
    pred = np.stack([np.interp(pr['skin'][:, c].astype(np.float32), xs, cs[c]) for c in range(3)], 1)
    lab = lambda a: float(E.labf(np.median(a.astype(np.float32), 0).reshape(1, 1, 3)/255.0)[0, 0, 0])
    return lab(ref_skin)-lab(pred)


def region_stats(pr, px=None, min_w=0.5):
    """Світлота (медіана L*) і насиченість (середня C*) кожної зони на точках сітки."""
    if pr.get('reg') is None: return {}
    import regions as RG
    lab = _lab_px(pr['px'] if px is None else px)
    C = np.hypot(lab[:, 1], lab[:, 2])
    out = {}
    w = pr['reg'].astype(np.float32)
    for i, k in enumerate(RG.KEYS):
        m = w[:, i] >= min_w
        if m.sum() < 40: continue
        out[k] = (float(np.median(lab[m, 0])), float(np.mean(C[m])), float(m.mean()))
    return out


def region_resid(pr, ref_px):
    """Наскільки кожна зона на готовому фото світліша (rL) і насиченіша (rC), ніж дала б загальна
    зміна кадру (монотонні криві кожного каналу за всім кадром). Відносно решти кадру:
    середнє за площею віднімається, бо загальну світлоту й насиченість підбирає загальна обробка."""
    if pr.get('reg') is None: return {}
    cv = _curves(pr['px'], ref_px.astype(np.float32))
    if cv is None: return {}
    xs, cs = cv
    pred = np.stack([np.interp(pr['px'][:, c].astype(np.float32), xs, cs[c]) for c in range(3)], 1)
    pred = np.clip(pred+0.5, 0, 255).astype(np.uint8)
    a = region_stats(pr, ref_px); b = region_stats(pr, pred)
    keys = [k for k in a if k in b]
    if len(keys) < 2: return {}
    area = np.array([a[k][2] for k in keys]); area = area/area.sum()
    dL = np.array([a[k][0]-b[k][0] for k in keys]); dC = np.array([a[k][1]-b[k][1] for k in keys])
    dL -= float(np.sum(area*dL)); dC -= float(np.sum(area*dC))
    out = {}
    for k, l, c in zip(keys, dL, dC):
        out['rL_'+k] = round(float(np.clip(l, -8, 8)), 2)
        out['rC_'+k] = round(float(np.clip(c, -10, 10)), 2)
    return out


def region_steer(pr, r, target):
    """Поправки зон {зона: {ev, sat}}, щоб зони стали світлішими/насиченішими на цілі rL_*, rC_*
    (відносно того, що дає загальна обробка)."""
    if pr.get('reg') is None: return {}
    import regions as RG
    base = render_probe(pr, r)
    st0 = region_stats(pr, base['px'])
    w = pr['reg'].astype(np.float32)
    out = {}
    for i, k in enumerate(RG.KEYS):
        if k not in st0: continue
        m = w[:, i] >= 0.5
        sub = dict(pr, px=pr['px'][m], skin=None)
        vals = {}
        tL = target.get('rL_'+k)
        if tL is not None and abs(tL) >= 0.6 and k != 'face':
            L0 = float(np.median(_lab_px(render_probe(sub, r)['px'])[:, 0]))
            f = lambda e: float(np.median(_lab_px(render_probe(sub, dict(r, ev=r.get('ev', 0.0)+e))['px'])[:, 0]))
            e = _bisect(f, -LIMITS['rev'], LIMITS['rev'], L0+tL, True, n=9)
            if abs(e) >= 0.03: vals['ev'] = round(e, 3)
        tC = target.get('rC_'+k)
        if tC is not None and abs(tC) >= 0.8:
            sv = float(np.clip(tC/max(st0[k][1], 6.0), -LIMITS['rsat'], LIMITS['rsat']))
            if abs(sv) >= 0.02: vals['sat'] = round(sv, 3)
        if vals: out[k] = vals
    return out


def dodge_ev(pr, r, dL, cap=0.6):
    """EV для облич, щоб шкіра стала світлішою на dL (L*) — лише обличчя, решта кадру як була."""
    if pr.get('skin') is None: return 0.0
    base = measure(render_probe(pr, r)).get('skinL')
    if base is None: return 0.0
    f = lambda e: measure(render_probe(dict(pr, px=pr['px'][:50]), dict(r, ev=r.get('ev', 0.0)+e)))['skinL']
    return _bisect(f, 0.0, cap, base+dL, True, n=10)


def render_probe(pr, r):
    """Зонд після глобальних поправок r (таблиці каналів, як у звичайній обробці)."""
    lut8 = E.channel_luts(r)[1]
    s = float(r.get('sat', 0.0))
    def go(a):
        if a is None: return None
        o = np.empty_like(a)
        for c in range(3): o[:, c] = lut8[c][a[:, c]]
        if abs(s) > 1e-3:
            f = o.astype(np.float32)/255.0
            k = 1+s*(1-E.ss(f.max(1), 0.85, 0.99))
            yl = (f @ E.LUMA8)[:, None]
            o = np.clip((yl+(f-yl)*k[:, None])*255+0.5, 0, 255).astype(np.uint8)
        return o
    return dict(pr, px=go(pr['px']), skin=go(pr.get('skin')))


def features(m0, r):
    """Ознаки кадру до обробки: виміри оригіналу, розмір і кількість облич."""
    f = {k: round(v, 2) for k, v in m0.items()}
    ws = None
    boxes = r.get('boxes') or []
    if boxes: f['face_w'] = round(max(b[2] for b in boxes), 4)
    f['nf'] = round(float(np.log2(1+len(boxes))), 3)
    return f


# ------------------------------------------------------------------ приклади
def example(feat, m_final, src, name='', folder='', extra=None):
    d = {k: round(m_final[k]-feat[k], 2) for k in OUT_KEYS if k in m_final and k in feat}
    if m_final.get('face_x') is not None: d['face_x'] = round(m_final['face_x'], 2)     # в оригіналі 0
    e = dict(v=VERSION, src=src, name=name, folder=folder, t=round(time.time()), feat=feat, delta=d)
    if extra: e.update(extra)
    return e


def _dist2(a, b):
    """Середній квадрат різниці ознак у їхніх масштабах. Обличчя є лише в одного — не схожі."""
    if ('skinL' in a) != ('skinL' in b): return None
    keys = [k for k in FEAT_SCALE if k in a and k in b]
    if not keys: return None
    return sum(((a[k]-b[k])/FEAT_SCALE[k])**2 for k in keys)/len(keys)


class Model:
    """Пам'ять прикладів фотографа: для нового кадру — куди зсунути результат і наскільки впевнено."""
    def __init__(self, examples, lam=0.5, h=0.4, same_folder=2.0):
        self.ex = [e for e in examples if e.get('feat') and e.get('delta')]
        self.lam, self.h, self.same = lam, h, same_folder

    def __len__(self): return len(self.ex)

    def predict(self, feat, folder=None, skip=None):
        ws, ds = [], []
        for e in self.ex:
            if skip is not None and skip(e): continue
            d2 = _dist2(feat, e['feat'])
            if d2 is None: continue
            w = float(np.exp(-0.5*d2/self.h**2))
            if folder and e.get('folder') == folder: w *= self.same
            if w < 1e-4: continue
            ws.append(w); ds.append(e['delta'])
        if not ws: return None
        W = sum(ws)
        keys = set().union(*ds)
        mean = {}
        for k in keys:
            num = [(w, d[k]) for w, d in zip(ws, ds) if k in d]
            if num: mean[k] = sum(w*v for w, v in num)/sum(w for w, _ in num)
        return dict(delta=mean, conf=W/(W+self.lam), n=len(ws), mass=round(W, 3))


# ------------------------------------------------------------------ застосування до автообробки
def _bisect(f, lo, hi, target, inc, n=12):
    """Значення x на [lo, hi], за якого f(x) ≈ target; inc — чи f зростає з x."""
    flo, fhi = f(lo), f(hi)
    if inc and target <= flo or not inc and target >= flo: return lo
    if inc and target >= fhi or not inc and target <= fhi: return hi
    for _ in range(n):
        mid = (lo+hi)/2
        if (f(mid) < target) == inc: lo = mid
        else: hi = mid
    return (lo+hi)/2


def steer(r, pr, target, p=E.P):
    """Змінює баланс білого, рівні й експозицію r так, щоб виміри зонда наблизились до цілей."""
    r = dict(r)
    meas = lambda rr: measure(render_probe(pr, rr))
    has_skin = 'skinL' in target and pr.get('skin') is not None
    ka, kb = ('skin_a', 'skin_b') if has_skin else ('fa', 'fb')
    t0, n0, ev0 = r['temp'], r['tint'], r.get('ev', 0.0)
    w0, b0 = float(r.get('white', 255.0)), float(r.get('black', 0.0))
    c0, g0, s0 = float(r.get('contrast', 0.0)), float(r.get('gamma', 1.0)), float(r.get('sat', 0.0))
    for _ in range(2):
        # колір
        if ka in target and kb in target:
            for _ in range(3):
                m = meas(r)
                da, db = target[ka]-m[ka], target[kb]-m[kb]
                if abs(da) < 0.3 and abs(db) < 0.3: break
                refL = m.get('skinL', 65.0) if has_skin else 70.0
                lv = dict(white=r['white'], black=r['black'], gamma=1.0)
                dt, dn = E.gains_for_shift(refL, m[ka], m[kb], da, db, lv)
                r['temp'] = float(np.clip(r['temp']+dt, t0-LIMITS['temp'], t0+LIMITS['temp']))
                r['tint'] = float(np.clip(r['tint']+dn, n0-LIMITS['tint'], n0+LIMITS['tint']))
        # чорне
        if 'lo' in target:
            r['black'] = _bisect(lambda b: meas(dict(r, black=b))['lo'], 0.0, min(b0+LIMITS['black'], 45.0),
                                 float(np.clip(target['lo'], 0.0, 60.0)), False)
        # світлі місця (ціль понад 253 недосяжна без пересвіту — не женемося за нею)
        if 'hi' in target:
            r['white'] = _bisect(lambda w: meas(dict(r, white=w))['hi'], max(150.0, w0-LIMITS['white']), 255.0,
                                 float(np.clip(target['hi'], 120.0, 253.0)), False)
        # світлота: шкіра, а без облич — кадр
        key = 'skinL' if has_skin else 'mid'
        if key in target:
            r['ev'] = _bisect(lambda e: meas(dict(r, ev=e))[key], ev0-LIMITS['ev'], ev0+LIMITS['ev'], target[key], True)
    # форма кривої (тіні, середина, світлі) і насиченість — разом, бо впливають одне на одне
    keys_t = [k for k in ('p10', 'p25', 'p75', 'p90', 'C') if k in target]
    if keys_t:
        key = 'skinL' if has_skin else 'mid'
        names = ('ev', 'gamma', 'curve_sh', 'curve_hi', 'sat')
        x0 = np.array([r.get('ev', 0.0), r.get('gamma', 1.0), r.get('curve_sh', 0.0), r.get('curve_hi', 0.0), r.get('sat', 0.0)])
        sc = np.array([0.15, 0.08, 0.15, 0.15, 0.1])
        lim_lo = np.array([ev0-LIMITS['ev'], 0.7, -0.15, -0.15, -0.3]); lim_hi = np.array([ev0+LIMITS['ev'], 1.3, 0.5, 0.4, 0.45])
        wts = dict(p10=1.0, p25=1.0, p75=1.0, p90=1.0, C=0.6, mid=1.0, skinL=2.0)

        def cost(x):
            x = np.clip(x, lim_lo, lim_hi)
            m = meas(dict(r, **{k: float(v) for k, v in zip(names, x)}))
            e = sum(wts[k]*(m[k]-target[k])**2 for k in keys_t+[key] if k in m and k in target)
            return e+0.5*float(np.sum(((x-x0)/sc)**2))*0.2
        x, _ = _nelder_mead(cost, x0, sc, iters=140, tol=1e-3)
        x = np.clip(x, lim_lo, lim_hi)
        for k, v in zip(names, x): r[k] = float(v)
    r['temp'], r['tint'] = round(r['temp'], 3), round(r['tint'], 3)
    r['black'], r['white'], r['ev'] = round(r['black'], 1), round(r['white'], 1), round(r['ev'], 2)
    for k in ('contrast', 'gamma', 'sat', 'curve_sh', 'curve_hi'):
        if k in r: r[k] = round(float(r[k]), 3)
    r['ev'] = round(r['ev'], 2)
    if r['black'] < p['black_min']: r['black'] = 0.0
    if abs(r['ev']) < 0.03: r['ev'] = 0.0
    return r


def prior_guide(r, pr, feat, prior, conf):
    """Звичка фотографа в середньому (без схожих прикладів): зсуває форму кривої й насиченість
    на частку conf від його середньої зміни."""
    if not prior or conf <= 0: return r, None
    ma = measure(render_probe(pr, r))
    target = {k: ma[k]+conf*(feat[k]+d-ma[k]) for k, d in prior.items() if k in ma and k in feat}
    if not target: return r, None
    return steer(r, pr, target), dict(conf=round(conf, 2), n=0, prior=True, target={k: round(v, 1) for k, v in target.items()})


def guide(r, pr, feat, model, folder=None, min_conf=0.12, skip=None):
    """Автообробка r з урахуванням прикладів фотографа. Повертає (r, пояснення або None)."""
    if model is None or not len(model): return r, None
    pred = model.predict(feat, folder, skip)
    if not pred or pred['conf'] < min_conf: return r, None
    ma = measure(render_probe(pr, r))
    c = pred['conf']
    target = {}
    for k, d in pred['delta'].items():
        if k in ma and k in feat: target[k] = ma[k]+c*(feat[k]+d-ma[k])
    if 'face_x' in pred['delta'] and pr.get('skin') is not None:
        target['face_x'] = c*pred['delta']['face_x']
    for k in REG_KEYS:
        if k in pred['delta']: target[k] = c*pred['delta'][k]
    r2 = steer(r, pr, {k: v for k, v in target.items() if k != 'face_x' and k not in REG_KEYS})
    info = dict(conf=round(c, 2), n=pred['n'], target={k: round(v, 1) for k, v in target.items()})
    return r2, info


# ------------------------------------------------------------------ сховище прикладів на цьому комп'ютері
_LOCK = threading.Lock()
_CACHE = {}
MAX_EXAMPLES = 5000


def store_path():
    return os.environ.get('AZART_LEARN_FILE') or os.path.join(os.path.expanduser('~'), '.azart-learn.json')


def _blank():
    return dict(v=VERSION, enabled=True, log=True, examples=[])


def _read(path, tries=20):
    """Вміст сховища; None — файлу ще немає. Якщо файл саме переписує інший процес
    (у Windows його тоді не відкрити), пробуємо ще раз; зіпсований файл — помилка,
    щоб випадково не записати поверх нього порожнє сховище."""
    for k in range(tries):
        try:
            with open(path, encoding='utf-8') as fh: d = json.load(fh)
            if isinstance(d, dict) and isinstance(d.get('examples'), list): return d
            raise ValueError('не те сховище')
        except FileNotFoundError:
            return None
        except (PermissionError, ValueError):
            if k == tries-1: raise
            time.sleep(0.05)


def load_store(path=None):
    """Для читання: за будь-якої помилки — порожнє сховище (автообробка просто без прикладів)."""
    try: return _read(path or store_path()) or _blank()
    except Exception: return _blank()


def save_store(d, path=None):
    path = path or store_path()
    tmp = '%s.%d.tmp' % (path, os.getpid())
    with open(tmp, 'w', encoding='utf-8') as fh: json.dump(d, fh, ensure_ascii=False, separators=(',', ':'))
    for k in range(40):
        try:
            os.replace(tmp, path); break
        except PermissionError:          # Windows: файл саме читає інший процес
            if k == 39: raise
            time.sleep(0.05)
    _CACHE.clear()


def _edit(path):
    """Для змін: справжній вміст або порожнє, лише якщо файлу ще немає."""
    return _read(path or store_path()) or _blank()


def active():
    """Пам'ять прикладів для автообробки (None — вимкнено або порожньо). Перечитується, коли файл змінився."""
    if os.environ.get('AZART_LEARN') == 'off': return None
    path = store_path()
    try: mt = os.path.getmtime(path)
    except OSError: return None
    c = _CACHE.get(path)
    if c and c[0] == mt: return c[1]
    d = load_store(path)
    m = Model(d['examples']) if d.get('enabled', True) and d['examples'] else None
    _CACHE[path] = (mt, m)
    return m


def add(examples, path=None):
    """Додає приклади; приклад із тим самим ключем (те саме фото) замінює старий."""
    if not examples: return 0
    with _LOCK:
        d = _edit(path)
        keys = {e.get('key') for e in examples if e.get('key')}
        d['examples'] = [e for e in d['examples'] if e.get('key') not in keys]+list(examples)
        d['examples'] = d['examples'][-MAX_EXAMPLES:]
        save_store(d, path)
    return len(examples)


def remove(pred, path=None):
    with _LOCK:
        d = _edit(path)
        n = len(d['examples'])
        d['examples'] = [e for e in d['examples'] if not pred(e)]
        save_store(d, path)
        return n-len(d['examples'])


def set_flags(path=None, **kw):
    """enabled — враховувати приклади при автообробці; log — запам'ятовувати ручні поправки."""
    with _LOCK:
        d = _edit(path)
        for k, v in kw.items():
            if k in ('enabled', 'log') and v is not None: d[k] = bool(v)
        save_store(d, path)


def flag(name, path=None):
    return bool(load_store(path).get(name, True))


def stamp(path=None):
    """Позначка стану пам'яті: змінилася — автообробку фото без ручних поправок треба перерахувати."""
    try: return os.path.getmtime(path or store_path())
    except OSError: return None


def summary(path=None):
    d = load_store(path)
    ex = d['examples']
    return dict(enabled=d.get('enabled', True), log=d.get('log', True), n=len(ex),
                pairs=sum(1 for e in ex if e.get('src') == 'pair'),
                manual=sum(1 for e in ex if e.get('src') == 'manual'),
                folders=len({e.get('folder') for e in ex if e.get('folder')}))


# ------------------------------------------------------------------ приклади з пар і з ручних поправок
def same_frame(a8, b8, thr=0.55):
    """Чи це той самий кадр (без іншого кадрування й ретуші композиції): збіг контурів
    зменшених копій. Колір і яскравість можуть бути будь-якими."""
    ra, rb = a8.shape[1]/a8.shape[0], b8.shape[1]/b8.shape[0]
    if abs(ra-rb) > 0.02: return False
    def edges(x):
        g = cv2.cvtColor(cv2.resize(x, (96, max(int(96/ra), 8)), interpolation=cv2.INTER_AREA), cv2.COLOR_RGB2GRAY).astype(np.float32)
        e = np.hypot(cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1))
        return (e-e.mean())/(e.std()+1e-6)
    return float(np.mean(edges(a8)*edges(b8))) >= thr



def pair_example(r, ref8, name='', folder=''):
    """Приклад із пари: r — аналіз оригіналу (з зондом), ref8 — готове фото фотографа."""
    pr = r.get('probe'); feat = r.get('feat')
    if pr is None or feat is None: return None
    H, W = pr['shape']; h, w = ref8.shape[:2]
    if abs(W/H-w/h) > 0.02: return None              # обрізане чи інше фото — не пара
    rp = resample(pr, ref8)
    m1 = measure(rp)
    # обличчя, освітлені окремо (виділенням): ця частина — не зміна всього кадру
    fx = face_local(pr, rp['px'], rp.get('skin'))
    if fx is not None and 'skinL' in m1:
        fx = float(np.clip(fx, -6.0, 12.0))
        if abs(fx) < 0.8: fx = 0.0
        m1['skinL'] -= fx
        m1['face_x'] = max(fx, 0.0)
    e = example(feat, m1, 'pair', name, folder, dict(key='pair:%s/%s' % (folder, name)))
    e['delta'].update(region_resid(pr, rp['px']))       # в оригіналі зони «як решта кадру» — це й є зміна
    return e


def zone_face_x(pr, r_final, zones):
    """Наскільки зони, намальовані в програмі, освітлюють саме обличчя (ΔL* шкіри),
    порівняно з рештою кадру. 0 — зон на обличчях немає."""
    if not zones or pr.get('sy') is None or pr.get('onface') is None: return 0.0
    zm = E.zone_maps(zones, pr['shape'])
    ev = zm.get('ev')
    if ev is None: return 0.0
    st = pr['step']
    on = float(np.mean(ev[pr['sy'].astype(np.int32), pr['sx'].astype(np.int32)]))
    grid = ev[st//2::st, st//2::st].ravel()[:len(pr['onface'])]
    rest = grid[~pr['onface'][:len(grid)]]
    d = on-(float(np.mean(rest)) if len(rest) else 0.0)
    if d < 0.05: return 0.0
    base = measure(render_probe(dict(pr, px=pr['px'][:50]), r_final)).get('skinL')
    up = measure(render_probe(dict(pr, px=pr['px'][:50]), dict(r_final, ev=r_final.get('ev', 0.0)+d))).get('skinL')
    return 0.0 if base is None or up is None else max(up-base, 0.0)


def manual_example(r, final_r, key, name='', folder='', zones=None, own=True):
    """Приклад із ручних поправок: що вийшло після повзунків фотографа (own — повзунки всього
    кадру рухали) і чи освітлював він обличчя зонами. key — ключ фото."""
    pr = r.get('probe'); feat = r.get('feat')
    if pr is None or feat is None: return None
    m1 = measure(render_probe(pr, final_r))
    fx = zone_face_x(pr, final_r, zones)
    if not own:
        # лише зони: про загальну обробку цей приклад нічого не каже
        if fx < 0.8: return None
        m1 = {}
    if pr.get('skin') is not None and (fx >= 0.8 or own): m1['face_x'] = round(fx if fx >= 0.8 else 0.0, 2)
    return example(feat, m1, 'manual', name, folder, dict(key=key))
