"""Compares the converted models with the originals: python3 check_models.py <tflite folder> <ncnn folder>"""
import sys, warnings, ncnn, numpy as np
from ai_edge_litert.interpreter import Interpreter
warnings.simplefilter('ignore'); rng = np.random.default_rng(0)
for f, p, s in [('hand_detector', 'palm', 192), ('hand_landmarks_detector', 'hand', 224)]:
    x = np.cumsum(np.cumsum(rng.random((1, s, s, 3)) - .5, 1), 2); x = ((x - x.min()) / (x.max() - x.min())).astype('f4')
    it = Interpreter(f'{sys.argv[1]}/{f}.tflite', experimental_preserve_all_tensors=True); it.allocate_tensors()
    it.set_tensor(it.get_input_details()[0]['index'], x); it.invoke()
    net = ncnn.Net(); net.opt.use_fp16_arithmetic = False; net.load_param(f'{sys.argv[2]}/{p}.param'); net.load_model(f'{sys.argv[2]}/{p}.bin')
    lines = open(f'{sys.argv[2]}/{p}.param').read().split('\n')[2:-1]; ins, outs = set(), []
    for l in lines:
        q = l.split(); a, b = int(q[2]), int(q[3]); ins |= set(q[4:4 + a]); outs += q[4 + a:4 + a + b]
    chw = np.ascontiguousarray(x[0].transpose(2, 0, 1)); ex = net.create_extractor(); mat = ncnn.Mat(chw).clone(); ex.input(lines[0].split()[4], mat)
    for o in outs if '-v' in sys.argv else [o for o in outs if o not in ins]:
        if not o.isdigit(): continue
        m = np.array(ex.extract(o)[1]); t = it.get_tensor(int(o))[0]; t = t.transpose(2, 0, 1) if t.ndim == 3 else t
        print(p, o, m.shape, 'max error', abs(m.reshape(-1) - t.reshape(-1)).max(), 'largest value', abs(t).max())
