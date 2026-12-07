"""Перевірки програми обробки фото на штучних кадрах (справжніх фото тут немає).

    cd photo && python -m unittest discover -s tests -v
"""
import os, sys, json, tempfile, shutil, unittest
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
os.environ['AZART_LEARN'] = 'off'           # тести не читають і не пишуть справжню пам'ять прикладів
import numpy as np, cv2
from PIL import Image
import enhance as E, learn as LN, perceive as PC, runner as R, azart_io as IO, regions as RG


def scene(h=600, w=400, seed=1, gain=(1.0, 1.0, 1.0), k=1.0):
    """Штучний кадр: плавний фон, кольорові плями, сірі й білі ділянки."""
    rng = np.random.RandomState(seed)
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    lin = np.stack([0.18+0.10*np.sin(x/57.0), 0.20+0.08*np.cos(y/41.0), 0.16+0.06*np.sin((x+y)/73.0)], 2)
    for _ in range(14):
        cy, cx, r = rng.randint(0, h), rng.randint(0, w), rng.randint(15, 60)
        m = (y-cy)**2+(x-cx)**2 < r*r
        lin[m] = rng.uniform(0.02, 0.8, 3)
    lin[40:120, 40:160] = 0.75          # білий одяг / стіна
    lin[200:260, 220:330] = 0.25        # сіре
    lin = lin*np.array(gain, np.float32)*k
    return (E.l2s(lin)*255+0.5).astype(np.uint8)


class Learn(unittest.TestCase):
    def test_probe_measure(self):
        img = scene()
        pr = LN.make_probe(img)
        m = LN.measure(pr)
        for k in ('lo', 'hi', 'mid', 'fa', 'fb', 'std'): self.assertIn(k, m)
        self.assertLess(m['lo'], m['hi'])
        # ті самі точки на іншому розмірі того самого кадру — майже ті самі виміри
        big = cv2.resize(img, (800, 1200), interpolation=cv2.INTER_LINEAR)
        m2 = LN.measure(LN.resample(pr, big))
        self.assertLess(abs(m2['mid']-m['mid']), 2.0)

    def test_model_confidence(self):
        f = dict(lo=10, hi=230, mid=60, fa=0, fb=5, std=20, nf=0.0)
        ex = [dict(feat=dict(f), delta=dict(mid=5.0, hi=10.0)) for _ in range(3)]
        m = LN.Model(ex)
        near = m.predict(dict(f, mid=61))
        far = m.predict(dict(f, mid=95, lo=60, hi=150))
        self.assertGreater(near['conf'], 0.8)
        self.assertAlmostEqual(near['delta']['mid'], 5.0, places=3)
        self.assertTrue(far is None or far['conf'] < 0.1)
        # обличчя є лише в одного — не схожі
        self.assertIsNone(m.predict(dict(f, skinL=60, skin_a=10, skin_b=20)))
        # приклад самого фото не враховується
        ex[0]['key'] = 'x'
        self.assertEqual(LN.Model(ex[:1]).predict(f, skip=lambda e: e.get('key') == 'x'), None)

    def test_steer_moves_to_target(self):
        img = scene()
        pr = LN.make_probe(img)
        r = dict(temp=0.0, tint=0.0, ev=0.0, white=255.0, black=0.0, gamma=1.0)
        m0 = LN.measure(LN.render_probe(pr, r))
        target = dict(mid=m0['mid']+6, hi=min(m0['hi']+8, 250), fb=m0['fb']+3, fa=m0['fa'])
        r2 = LN.steer(r, pr, target)
        m1 = LN.measure(LN.render_probe(pr, r2))
        self.assertLess(abs(m1['mid']-target['mid']), 1.5)
        self.assertLess(abs(m1['fb']-target['fb']), 1.0)
        self.assertGreater(r2['temp'], 0)          # жовтіше — тепліше

    def test_store(self):
        d = tempfile.mkdtemp()
        try:
            p = os.path.join(d, 'learn.json')
            e = LN.example(dict(mid=50.0, lo=5.0), dict(mid=55.0, lo=3.0), 'manual', 'a.jpg', d, dict(key='k1'))
            LN.add([e], p); LN.add([dict(e, delta=dict(mid=9.0))], p)        # той самий ключ — заміна
            st = LN.load_store(p)
            self.assertEqual(len(st['examples']), 1)
            self.assertEqual(st['examples'][0]['delta']['mid'], 9.0)
            LN.set_flags(p, enabled=False, log=False)
            s = LN.summary(p)
            self.assertFalse(s['enabled']); self.assertFalse(s['log']); self.assertEqual(s['manual'], 1)
            self.assertEqual(LN.remove(lambda x: True, p), 1)
        finally:
            shutil.rmtree(d)

    def test_same_frame(self):
        a = scene()
        b = (np.clip(a.astype(np.float32)*1.2+10, 0, 255)).astype(np.uint8)     # інша яскравість — той самий кадр
        c = cv2.resize(a[60:-60, 40:-40], (a.shape[1], a.shape[0]))             # інше кадрування
        self.assertTrue(LN.same_frame(a, b))
        self.assertFalse(LN.same_frame(a, c))
        self.assertFalse(LN.same_frame(a, np.ascontiguousarray(np.rot90(a))))


class Faces(unittest.TestCase):
    """«Обличчя окремо»: фотограф виділяє обличчя й освітлює лише їх."""
    BOX = (0.35, 0.3, 0.3, 0.2)            # x, y, w, h — частки кадру

    def probe(self, img):
        H, W = img.shape[:2]
        x, y, w, h = self.BOX
        yy, xx = np.mgrid[int((y+h*0.3)*H):int((y+h*0.7)*H), int((x+w*0.3)*W):int((x+w*0.7)*W)]
        return LN.make_probe(img, [(yy.ravel(), xx.ravel())], [self.BOX])

    def test_render_face_ev(self):
        img = scene()
        r = dict(temp=0.0, tint=0.0, ev=0.0, white=255.0, black=0.0, gamma=1.0, face_ev=[self.BOX+(0.5,)])
        out = E.render(img, r).astype(np.float32)
        H, W = img.shape[:2]
        x, y, w, h = self.BOX
        cy, cx = int((y+h/2.2)*H), int((x+w/2)*W)
        self.assertGreater(out[cy, cx].mean(), img[cy, cx].astype(np.float32).mean()+15)
        self.assertLess(np.abs(out[5:30, 5:30]-img[5:30, 5:30]).max(), 2)      # далеко від обличчя — без змін

    def test_face_local(self):
        img = scene()
        pr = self.probe(img)
        H, W = img.shape[:2]
        x, y, w, h = self.BOX
        face = np.zeros((H, W), np.float32)
        face[int(y*H):int((y+h)*H), int(x*W):int((x+w)*W)] = 1
        face = cv2.GaussianBlur(face, (0, 0), 5)[..., None]
        lin = E.s2l8(img)
        dodged = (E.l2s(lin*(1+0.6*face))*255+0.5).astype(np.uint8)        # лише обличчя світліше
        glob = (E.l2s(lin*1.6)*255+0.5).astype(np.uint8)                    # увесь кадр світліший
        fx_d = LN.face_local(pr, LN.resample(pr, dodged)['px'], LN.resample(pr, dodged)['skin'])
        fx_g = LN.face_local(pr, LN.resample(pr, glob)['px'], LN.resample(pr, glob)['skin'])
        self.assertGreater(fx_d, 4.0)
        self.assertLess(abs(fx_g), 1.5)

    def test_zone_on_face(self):
        img = scene()
        pr = self.probe(img)
        r = dict(temp=0.0, tint=0.0, ev=0.0, white=255.0, black=0.0, gamma=1.0)
        x, y, w, h = self.BOX
        oval = dict(shape='ellipse', x=x, y=y, w=w, h=h, feather=0.3, ev=0.5)
        big = dict(shape='rect', x=0, y=0, w=1, h=1, feather=0.0, ev=0.5)
        self.assertGreater(LN.zone_face_x(pr, r, [oval]), 3.0)
        self.assertEqual(LN.zone_face_x(pr, r, [big]), 0.0)                  # зона на весь кадр — не обличчя
        e = LN.manual_example(dict(probe=pr, feat=LN.features(LN.measure(pr), dict(boxes=[self.BOX]))), r, 'k',
                              zones=[oval], own=False)
        self.assertEqual(set(e['delta']), {'face_x'})

    def test_dodge_ev(self):
        img = scene()
        pr = self.probe(img)
        r = dict(temp=0.0, tint=0.0, ev=0.0, white=255.0, black=0.0, gamma=1.0)
        e = LN.dodge_ev(pr, r, 5.0)
        self.assertTrue(0.1 < e < 0.6)


class Regions(unittest.TestCase):
    """Зони кадру: обличчя, шкіра, одяг, фон і підзони."""
    BOX = (0.35, 0.2, 0.3, 0.2)

    def seg(self, img):
        H, W = img.shape[:2]
        per = np.zeros((H, W), np.float32)
        per[int(0.15*H):, int(0.25*W):int(0.75*W)] = 1.0            # «людина» посередині
        x, y, w, h = self.BOX
        yy, xx = np.mgrid[int((y+h*0.3)*H):int((y+h*0.7)*H), int((x+w*0.3)*W):int((x+w*0.7)*W)]
        return RG.info(img, [], [self.BOX], per, [(yy.ravel(), xx.ravel())])

    def test_masks(self):
        img = scene()
        H, W = img.shape[:2]
        x, y, w, h = self.BOX
        img[int(y*H):int((y+h)*H), int(x*W):int((x+w)*W)] = (205, 150, 125)      # «шкіра» обличчя
        img[int(0.7*H):int(0.8*H), int(0.3*W):int(0.38*W)] = (200, 146, 122)     # «рука»
        sg = self.seg(img)
        ms = RG.masks(img, sg)
        self.assertEqual(set(ms), set(RG.KEYS))
        tot = sum(ms.values())
        self.assertLess(float(np.abs(tot-1).max()), 1e-3)
        cy, cx = int((y+h/2)*H), int((x+w/2)*W)
        self.assertGreater(ms['face'][cy, cx], 0.8)
        self.assertGreater(ms['skin'][int(0.75*H), int(0.34*W)], 0.5)         # рука — шкіра
        bgs = ms['bg']+ms['bg_hi']+ms['bg_sh']+ms['bg_col']
        self.assertGreater(bgs[5, 5], 0.9)                                     # кут — фон
        self.assertEqual(RG.overlay(img, sg).shape, img.shape)

    def test_render_regions(self):
        img = scene()
        sg = self.seg(img)
        r = dict(temp=0.0, tint=0.0, ev=0.0, white=255.0, black=0.0, gamma=1.0, seg=sg, regions={'bg': {'ev': 0.5}})
        out = E.render(img, r).astype(np.float32)
        H, W = img.shape[:2]
        corner = (slice(int(0.85*H), H-5), slice(5, int(0.15*W)))           # фон без підзон (тут не світле й не темне)
        mid = (slice(int(0.5*H), int(0.6*H)), slice(int(0.45*W), int(0.55*W)))   # людина
        self.assertGreater(out[corner].mean()-img[corner].astype(np.float32).mean(), 4)
        self.assertLess(abs(out[mid].mean()-img[mid].astype(np.float32).mean()), 1.5)

    def test_region_resid(self):
        img = scene()
        sg = self.seg(img)
        pr = LN.make_probe(img, None, [self.BOX], sg)
        H, W = img.shape[:2]
        bgm = cv2.GaussianBlur(1-cv2.resize(sg['person'].astype(np.float32)/255, (W, H)), (0, 0), 3)[..., None]
        lin = E.s2l8(img)
        ref = (E.l2s(lin*(1+0.5*bgm))*255+0.5).astype(np.uint8)               # світліший лише фон
        d = LN.region_resid(pr, LN.resample(pr, ref)['px'])
        self.assertGreater(d['rL_bg'], 1.0)
        self.assertLess(d['rL_clothes'], d['rL_bg'])

    def test_curve(self):
        r = dict(black=0.0, white=255.0, gamma=1.0)
        v = np.array([0.1, 0.3, 0.5, 0.9], np.float32)
        up = E.levels(v.copy(), dict(r, curve_sh=0.2)); down = E.levels(v.copy(), dict(r, curve_hi=0.2))
        self.assertTrue((up[:3] > v[:3]).all())
        self.assertLess(down[3], v[3])
        self.assertAlmostEqual(float(E.levels(np.array([0.0, 1.0], np.float32), dict(r, curve_sh=0.3, curve_hi=0.3))[1]), 1.0, 5)

    def test_steer_curve_sat(self):
        img = scene()
        pr = LN.make_probe(img)
        r = dict(temp=0.0, tint=0.0, ev=0.0, white=255.0, black=0.0, gamma=1.0)
        m0 = LN.measure(LN.render_probe(pr, r))
        tg = dict(p10=m0['p10']+6, p25=m0['p25']+4, p75=m0['p75']+1, p90=m0['p90'], C=m0['C']+4, mid=m0['mid']+2)
        r2 = LN.steer(r, pr, tg)
        m1 = LN.measure(LN.render_probe(pr, r2))
        self.assertGreater(m1['p10'], m0['p10']+3)
        self.assertGreater(m1['C'], m0['C']+2)
        self.assertGreater(r2['sat'], 0)


class Perceive(unittest.TestCase):
    def test_colored_light(self):
        neutral = PC.committee(E.s2l8(scene()))
        purple = PC.committee(E.s2l8(scene(gain=(1.0, 0.35, 1.1))))
        blue = PC.committee(E.s2l8(scene(gain=(0.3, 0.55, 1.0))))
        green = PC.committee(E.s2l8(scene(gain=(0.6, 1.0, 0.5))))
        self.assertFalse(PC.colored(neutral))
        self.assertTrue(PC.colored(purple))
        self.assertTrue(PC.colored(blue))
        self.assertFalse(PC.colored(green))           # зелений відтінок — виправляємо, а не лишаємо

    def test_noise(self):
        g = np.full((300, 300), 0.2, np.float32)
        clean = PC.noise_level(g)
        noisy = PC.noise_level(np.clip(g+np.random.RandomState(0).normal(0, 0.03, g.shape).astype(np.float32), 0, 1))
        self.assertGreater(noisy, clean+0.005)

    def test_analyze_tags(self):
        r = E.analyze(scene(), learn=False)
        for k in ('tags', 'review', 'conf', 'feat', 'probe'): self.assertIn(k, r)
        self.assertIn('no_faces', r['tags'])
        dark = E.analyze(scene(k=0.06), learn=False)
        self.assertIn('very_dark', dark['tags'])
        stage = E.analyze(scene(gain=(1.0, 0.3, 1.1)), learn=False)
        self.assertIn('color_light', stage['tags'])
        self.assertEqual((stage['temp'], stage['tint']), (0.0, 0.0))


class Analyze(unittest.TestCase):
    def test_learner_changes_result(self):
        img = scene()
        r0 = E.analyze(img, learn=False)
        f = r0['feat']
        ex = [dict(feat=dict(f), delta=dict(mid=8.0, lo=-2.0)) for _ in range(4)]
        r1 = E.analyze(img, learn=LN.Model(ex))
        self.assertTrue(r1.get('learned'))
        self.assertIn('learned', r1['changes'])
        m0 = LN.measure(LN.render_probe(r0['probe'], r0)); m1 = LN.measure(LN.render_probe(r1['probe'], r1))
        self.assertGreater(m1['mid'], m0['mid']+3)
        # вимкнено для фото — без прикладів
        r2 = E.analyze(img, learn=LN.Model(ex), off=('learned',))
        self.assertFalse(r2.get('learned'))

    def test_freeze(self):
        d = tempfile.mkdtemp()
        try:
            p = os.path.join(d, 'a.jpg')
            Image.fromarray(scene()).save(p, quality=92)
            rgb, _ = IO.load(p)
            fz = dict(temp=0.05, tint=-0.02, ev=0.3, white=230.0, black=4.0, face_ev=[[0.3, 0.3, 0.2, 0.2, 0.25]])
            r = R.analyze_for(rgb, p, adjust={'ev': 0.1}, freeze=fz)
            self.assertTrue(r.get('frozen'))
            self.assertEqual(r['ev'], 0.3); self.assertEqual(r['white'], 230.0)
            self.assertEqual(r['face_ev'], [(0.3, 0.3, 0.2, 0.2, 0.25)])
            self.assertEqual(R.freeze_of(dict(r, face_ev=[(0.1, 0.1, 0.1, 0.1, 0.2)]))['face_ev'], [[0.1, 0.1, 0.1, 0.1, 0.2]])
            r = R.analyze_for(rgb, p, adjust={}, freeze=fz)          # без поправок заморожене не діє
            self.assertFalse(r.get('frozen'))
            self.assertTrue(R.own_adjust({'temp': 0.01})); self.assertFalse(R.own_adjust({'hsl_red_s': 0.3}))
        finally:
            shutil.rmtree(d)


class Files(unittest.TestCase):
    def test_save_quality_and_mark(self):
        d = tempfile.mkdtemp()
        try:
            src = os.path.join(d, 'src.jpg')
            Image.fromarray(scene()).save(src, quality=85, subsampling=2)
            a, meta = IO.load(src)
            self.assertEqual(meta.get('sub'), 2)
            self.assertTrue(80 <= meta.get('q', 0) <= 90)
            out = os.path.join(d, 'out.jpg')
            IO.save(a, out, meta)
            self.assertTrue(IO.has_mark(out))
            self.assertFalse(IO.has_mark(src))
            with open(out, 'rb') as fh: self.assertIn(b'azart:Processed', fh.read(200000))
            self.assertLess(os.path.getsize(out), 2.0*os.path.getsize(src))
            # коментар загубився (інша програма перезберегла) — позначка лишається в XMP
            with open(out, 'rb') as fh: data = fh.read()
            i = data.find(b'\xff\xfe')
            if i > 0:
                L = int.from_bytes(data[i+2:i+4], 'big')
                with open(out, 'wb') as fh: fh.write(data[:i]+data[i+2+L:])
            self.assertTrue(IO.has_mark(out))
            Image.open(out).load()
        finally:
            shutil.rmtree(d)

    def test_match_pairs(self):
        d = tempfile.mkdtemp()
        try:
            o, g = os.path.join(d, 'orig'), os.path.join(d, 'orig', 'готові')
            os.makedirs(os.path.join(o, 'група1')); os.makedirs(os.path.join(g, 'група1'))
            img = Image.fromarray(scene())
            for n in ('a.jpg', 'b.jpg', os.path.join('група1', 'c.jpg')): img.save(os.path.join(o, n))
            for n in ('A.JPG', os.path.join('група1', 'c.jpg'), 'zzz.jpg'): img.save(os.path.join(g, n))
            pairs, no, ng = R.match_pairs(o, g)
            names = sorted(os.path.relpath(a, o) for a, _ in pairs)
            self.assertEqual(names, sorted(['a.jpg', os.path.join('група1', 'c.jpg')]))
            self.assertEqual(no, 3)            # папка з готовими всередині — не оригінали
            ex = R.pair_one((pairs[0][0], pairs[0][1], o))
            self.assertIsInstance(ex, dict)
            self.assertIn('delta', ex)
        finally:
            shutil.rmtree(d)


if __name__ == '__main__':
    unittest.main()
