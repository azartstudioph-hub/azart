"""Стенд оцінки автообробки: наскільки результат програми близький до фото, обробленого фотографом.

    python tools/bench.py ОРИГІНАЛИ ЕТАЛОНИ ПАПКА_ЗВІТУ [--side 1600] [--code ПАПКА_З_enhance.py]

ОРИГІНАЛИ і ЕТАЛОНИ — папки з однаковими назвами файлів (еталон — ваш готовий варіант).
Фото без еталона теж обробляються: для них рахується лише «не зіпсувати» (пересвіт, шкіра).

У звіті: report.json (усі числа) і аркуші «оригінал | програма | фотограф» (sheet_*.jpg).
Головне число — ΔE2000 між програмою і фотографом (середнє по кадру): що менше, то ближче.
Орієнтири: < 2 — різниці майже не видно; 2–4 — видно поруч; > 5 — помітно.

Інструмент для розробки: у програму для Windows не входить."""
import os, sys, json, time, argparse
import numpy as np, cv2

HERE = os.path.dirname(os.path.abspath(__file__))


def de2000(lab1, lab2):
    """ΔE2000 для масивів Lab (… × 3)."""
    L1, a1, b1 = lab1[..., 0], lab1[..., 1], lab1[..., 2]
    L2, a2, b2 = lab2[..., 0], lab2[..., 1], lab2[..., 2]
    C1, C2 = np.hypot(a1, b1), np.hypot(a2, b2)
    Cm = (C1+C2)/2
    G = 0.5*(1-np.sqrt(Cm**7/(Cm**7+25.0**7)))
    a1p, a2p = (1+G)*a1, (1+G)*a2
    C1p, C2p = np.hypot(a1p, b1), np.hypot(a2p, b2)
    h1p = np.degrees(np.arctan2(b1, a1p)) % 360
    h2p = np.degrees(np.arctan2(b2, a2p)) % 360
    dLp = L2-L1
    dCp = C2p-C1p
    dh = h2p-h1p
    dh = np.where(C1p*C2p == 0, 0, np.where(dh > 180, dh-360, np.where(dh < -180, dh+360, dh)))
    dHp = 2*np.sqrt(C1p*C2p)*np.sin(np.radians(dh/2))
    Lpm = (L1+L2)/2
    Cpm = (C1p+C2p)/2
    hs = h1p+h2p
    hpm = np.where(C1p*C2p == 0, hs, np.where(np.abs(h1p-h2p) <= 180, hs/2, np.where(hs < 360, (hs+360)/2, (hs-360)/2)))
    T = (1-0.17*np.cos(np.radians(hpm-30))+0.24*np.cos(np.radians(2*hpm))
         + 0.32*np.cos(np.radians(3*hpm+6))-0.20*np.cos(np.radians(4*hpm-63)))
    dth = 30*np.exp(-((hpm-275)/25)**2)
    Rc = 2*np.sqrt(Cpm**7/(Cpm**7+25.0**7))
    Sl = 1+0.015*(Lpm-50)**2/np.sqrt(20+(Lpm-50)**2)
    Sc = 1+0.045*Cpm
    Sh = 1+0.015*Cpm*T
    Rt = -np.sin(np.radians(2*dth))*Rc
    return np.sqrt((dLp/Sl)**2+(dCp/Sc)**2+(dHp/Sh)**2+Rt*(dCp/Sc)*(dHp/Sh))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('orig'); ap.add_argument('ref'); ap.add_argument('out')
    ap.add_argument('--side', type=int, default=1600)
    ap.add_argument('--code', default=os.path.dirname(HERE))
    ap.add_argument('--sheet', type=int, default=8, help='фото на одному аркуші (0 — без аркушів)')
    ap.add_argument('--only', default='', help='лише ці назви через кому')
    ap.add_argument('--save', default='', help='зберегти результати програми (зменшені) в цю папку')
    a = ap.parse_args()
    sys.path.insert(0, a.code)
    import enhance as E, azart_io as IO, runner as R
    os.makedirs(a.out, exist_ok=True)
    names = sorted(f for f in os.listdir(a.orig) if f.lower().endswith(('.jpg', '.jpeg')))
    if a.only: names = [n for n in names if os.path.splitext(n)[0] in a.only.split(',')]
    paths = [os.path.join(a.orig, n) for n in names]
    t0 = time.time()
    rs, _ = R.scan(paths)          # як у програмі: аналіз папки разом із балансом по зйомках
    t_scan = time.time()-t0
    rows, per = [], {}
    for n, p in zip(names, paths):
        r = rs[p]
        if 'error' in r:
            print('ПОМИЛКА', n, r['error']); continue
        rgb, _ = IO.load(p, max_side=a.side)
        out = E.render(rgb, E.with_adjust(r, None), E.P) if R.wanted(r, None) else rgb
        rp = os.path.join(a.ref, n)
        ref = IO.load(rp, max_side=a.side)[0] if os.path.exists(rp) else None
        m = measure(E, rgb, out, ref)
        m.update({k: r.get(k) for k in KEEP if r.get(k) is not None})
        per[n] = m
        rows.append((n, rgb, out, ref, m))
        if a.save:
            os.makedirs(a.save, exist_ok=True)
            from PIL import Image
            Image.fromarray(out).save(os.path.join(a.save, n), quality=92)
        print(fmt(n, m))
    s = summary(per)
    s['seconds_per_photo_scan'] = round(t_scan/max(len(names), 1), 2)
    print('\nПІДСУМОК:', json.dumps(s, ensure_ascii=False))
    json.dump(dict(summary=s, photos=per), open(os.path.join(a.out, 'report.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    if a.sheet: sheets(rows, a.out, a.sheet)


# що з аналізу програми зберігаємо у звіті (для розбору й навчання)
KEEP = ('changes', 'ev', 'white', 'black', 'gamma', 'temp', 'tint', 'tags', 'conf', 'review', 'faces', 'face_w',
        'skinL', 'skinL_out', 'faceL_main', 'hist', 'wb_shift', 'wb_info', 'wb_src', 'light', 'whites_hot', 'face_hot',
        'feat', 'learned')


def lab_of(E, rgb8):
    return E.labf(rgb8.astype(np.float32)/255.0)


def measure(E, orig, out, ref):
    m = {}
    small = lambda x: cv2.resize(x, (600, int(600*x.shape[0]/x.shape[1])), interpolation=cv2.INTER_AREA)
    so, sp = small(orig), small(out)
    Lp = lab_of(E, sp)
    m['clip'] = round(100*float(np.mean((sp >= 254).any(2))), 2)
    sm, faces = E.detect_faces(ref if ref is not None else orig, 900)
    sidx = E.skin_index(sm, faces)
    idx = E._merge_idx(sidx)
    def skin(x):
        if idx is None: return None
        xs = cv2.resize(x, (sm.shape[1], sm.shape[0]), interpolation=cv2.INTER_AREA)
        l = lab_of(E, xs)[idx[0], idx[1]]
        return np.median(l, 0)
    s0 = skin(orig)
    if s0 is not None: m['skin_orig'] = [round(float(v), 1) for v in s0]
    if ref is None:
        s = skin(out)
        if s is not None: m['skin'] = [round(float(v), 1) for v in s]
        return m
    sr = small(ref)
    if sr.shape != sp.shape: sr = cv2.resize(sr, (sp.shape[1], sp.shape[0]), interpolation=cv2.INTER_AREA)
    Lr, Lo = lab_of(E, sr), lab_of(E, so)
    d = de2000(Lp, Lr); d0 = de2000(Lo, Lr)
    m['de'] = round(float(d.mean()), 2); m['de95'] = round(float(np.percentile(d, 95)), 2)
    m['de_orig'] = round(float(d0.mean()), 2)
    m['dL'] = round(float(np.median(Lp[..., 0])-np.median(Lr[..., 0])), 1)
    m['clip_ref'] = round(100*float(np.mean((sr >= 254).any(2))), 2)
    sp_, sr_ = skin(out), skin(ref)
    if sp_ is not None:
        m['skin'] = [round(float(v), 1) for v in sp_]; m['skin_ref'] = [round(float(v), 1) for v in sr_]
        m['skin_dL'] = round(float(sp_[0]-sr_[0]), 1)
        m['skin_dab'] = round(float(np.hypot(sp_[1]-sr_[1], sp_[2]-sr_[2])), 1)
    # нейтральні світлі місця на еталоні (білий одяг, стіни): чи немає в нас залишкового відтінку
    neu = (Lr[..., 0] > 72) & (np.hypot(Lr[..., 1], Lr[..., 2]) < 9)
    if neu.mean() > 0.01:
        m['white_dab'] = round(float(np.hypot(*(np.median(Lp[neu][:, 1:], 0)-np.median(Lr[neu][:, 1:], 0)))), 1)
        m['white_ab'] = [round(float(v), 1) for v in np.median(Lp[neu][:, 1:], 0)]
        m['white_ab_ref'] = [round(float(v), 1) for v in np.median(Lr[neu][:, 1:], 0)]
    return m


def fmt(n, m):
    s = '%-12s' % n
    if 'de' in m:
        s += ' ΔE %4.1f (95%% %4.1f, оригінал %4.1f)  L %+5.1f' % (m['de'], m['de95'], m['de_orig'], m['dL'])
        if 'skin_dL' in m: s += '  шкіра L %+5.1f ab %4.1f' % (m['skin_dL'], m['skin_dab'])
        if 'white_dab' in m: s += '  білі ab %4.1f' % m['white_dab']
    s += '  пересвіт %.1f%%' % m['clip']
    if m.get('tags'): s += '  [%s]' % ', '.join(m['tags'])
    return s


def summary(per):
    v = lambda k: [m[k] for m in per.values() if k in m]
    out = dict(photos=len(per), with_ref=len(v('de')))
    for k in ('de', 'de95', 'de_orig', 'skin_dab', 'white_dab', 'clip'):
        if v(k): out[k] = round(float(np.mean(v(k))), 2)
    for k in ('dL', 'skin_dL'):
        if v(k): out[k+'_abs'] = round(float(np.mean(np.abs(v(k)))), 2)
    if v('de'): out['de_worst'] = sorted(((m['de'], n) for n, m in per.items() if 'de' in m), reverse=True)[:5]
    return out


def sheets(rows, out, per_sheet):
    from PIL import Image, ImageDraw, ImageFont
    try: font = ImageFont.truetype('DejaVuSans.ttf', 18)
    except Exception: font = ImageFont.load_default()
    tw = 380
    for k in range(0, len(rows), per_sheet):
        part = rows[k:k+per_sheet]
        th = max(int(tw*r[1].shape[0]/r[1].shape[1]) for r in part)
        W, Hrow = tw*3+40, th+34
        sheet = Image.new('RGB', (W, Hrow*len(part)+10), (250, 250, 250))
        d = ImageDraw.Draw(sheet)
        for j, (n, o, p, ref, m) in enumerate(part):
            y = j*Hrow+30
            for c, img in enumerate((o, p, ref)):
                if img is None: continue
                t = Image.fromarray(img).resize((tw, int(tw*img.shape[0]/img.shape[1])), Image.LANCZOS)
                sheet.paste(t, (10+c*(tw+10), y))
            d.text((10, y-24), fmt(n, m)[:150], fill=(20, 20, 20), font=font)
        sheet.save(os.path.join(out, 'sheet_%02d.jpg' % (k//per_sheet+1)), quality=88)


if __name__ == '__main__':
    main()
