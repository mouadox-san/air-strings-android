"""Converts Google's two "lite" hand models to ncnn. They are in the mediapipe 0.10.21 wheel, as
modules/palm_detection/palm_detection_lite.tflite (rename to hand_detector.tflite) and
modules/hand_landmark/hand_landmark_lite.tflite (rename to hand_landmarks_detector.tflite).
pip install tflite numpy; python3 convert.py <folder with the .tflite files> <output folder>"""
import sys, numpy as np, tflite
from tflite import Model
OPS = {v: k for k, v in vars(tflite.BuiltinOperator).items() if isinstance(v, int)}
FP16 = 0x01306B47

def convert(src, dst):
    m = Model.GetRootAs(open(src, 'rb').read()); g = m.Subgraphs(0)
    T = [g.Tensors(i) for i in range(g.TensorsLength())]
    def const(i):
        b = m.Buffers(T[i].Buffer())
        if not b.DataLength(): return None
        dt = {0: '<f4', 1: '<f2', 2: '<i4'}[T[i].Type()]
        return b.DataAsNumpy().tobytes() and np.frombuffer(b.DataAsNumpy().tobytes(), dt).reshape(T[i].ShapeAsNumpy())
    K = {}      # constants, through DEQUANTIZE
    alias = {}  # tensor -> tensor, for reshapes that don't matter here
    layers, blob = [], bytearray()
    def weights(a):
        nonlocal blob
        blob += np.uint32(FP16).tobytes() + a.astype('<f2').tobytes()
        blob += b'\0' * (-len(blob) % 4)
    def raw(a):
        nonlocal blob
        blob += a.astype('<f4').tobytes()
    def k(i):
        if i in K: return K[i]
        c = const(i)
        if c is not None: K[i] = c
        return c
    def opt(op, cls):
        o = cls(); o.Init(op.BuiltinOptions().Bytes, op.BuiltinOptions().Pos); return o
    act = lambda a: {0: [], 1: ['9=1'], 3: ['9=3', '-23310=2,0.0,6.0']}[a]
    wanted = []
    for n in range(g.OperatorsLength()):
        op = g.Operators(n); c = m.OperatorCodes(op.OpcodeIndex())
        name = OPS[max(c.BuiltinCode(), c.DeprecatedBuiltinCode())]
        I = [alias.get(i, i) for i in op.InputsAsNumpy()]; O = op.Outputs(0)
        shape = lambda i: T[i].ShapeAsNumpy()
        if name == 'DEQUANTIZE': K[O] = k(I[0])
        elif name in ('CONV_2D', 'DEPTHWISE_CONV_2D'):
            dw = name != 'CONV_2D'; w, b = k(I[1]), k(I[2])
            o = opt(op, tflite.DepthwiseConv2DOptions if dw else tflite.Conv2DOptions)
            w = w.transpose(3, 0, 1, 2) if dw else w.transpose(0, 3, 1, 2)
            p = [f'0={len(b)}', f'1={w.shape[-1]}', f'11={w.shape[-2]}', f'3={o.StrideW()}', f'13={o.StrideH()}',
                 f'4={-233 if o.Padding() == 0 else 0}', '5=1', f'6={w.size}'] + act(o.FusedActivationFunction())
            if dw: assert o.DepthMultiplier() == 1; p.append(f'7={len(b)}')
            weights(w); raw(b); layers.append(('ConvolutionDepthWise' if dw else 'Convolution', [I[0]], O, p))
        elif name == 'PRELU':
            a = k(I[1]).reshape(-1); assert len(a) == shape(O)[-1]
            raw(a); layers.append(('PReLU', [I[0]], O, [f'0={len(a)}']))
        elif name == 'ADD':
            a = opt(op, tflite.AddOptions).FusedActivationFunction(); mid = O if not a else f'{O}_sum'
            layers.append(('BinaryOp', I, mid, ['0=0']))
            if a: layers.append(('ReLU', [mid], O, []) if a == 1 else ('Clip', [mid], O, ['0=0.0', '1=6.0']))
        elif name == 'MAX_POOL_2D':
            o = opt(op, tflite.Pool2DOptions)
            assert (o.FilterWidth(), o.StrideW(), o.FilterHeight(), o.StrideH()) == (2, 2, 2, 2)
            layers.append(('Pooling', [I[0]], O, ['0=0', '1=2', '2=2']))
        elif name == 'PAD':
            p = k(I[1]).tolist(); assert p[:3] == [[0, 0]] * 3 and p[3][0] == 0, p
            layers.append(('Padding', [I[0]], O, [f'8={p[3][1]}']))
        elif name == 'RESIZE_BILINEAR':
            o = opt(op, tflite.ResizeBilinearOptions); pass
            assert o.HalfPixelCenters() and shape(O)[1] == 2 * shape(I[0])[1]  # by scale, so any input size works
            layers.append(('Interp', [I[0]], O, ['0=2', '1=2.0', '2=2.0']))
        elif name == 'MEAN': layers.append(('Pooling', [I[0]], O, ['0=1', '4=1']))
        elif name == 'FULLY_CONNECTED':
            w, b = k(I[1]), k(I[2]); a = opt(op, tflite.FullyConnectedOptions).FusedActivationFunction()
            weights(w); raw(b); layers.append(('InnerProduct', [I[0]], O, [f'0={len(b)}', '1=1', f'2={w.size}'] + act(a)))
        elif name == 'LOGISTIC': layers.append(('Sigmoid', [I[0]], O, []))
        elif name == 'RESHAPE': alias[O] = I[0]; wanted.append((T[O].Name().decode(), I[0]))
        elif name == 'CONCATENATION': print('  concat', T[O].Name(), [(int(i), list(shape(i))) for i in I])
        else: raise SystemExit(name)
    outs = {alias.get(o, o): T[o].Name().decode() for o in g.OutputsAsNumpy()}
    # ncnn wants a Split wherever a blob is read more than once.
    uses = {}
    for _, i, _, _ in layers:
        for x in i: uses[x] = uses.get(x, 0) + 1
    seen, text, blobs = {}, [], 0
    def emit(kind, i, o, p):
        nonlocal blobs
        blobs += len(o); text.append(' '.join([kind, f'l{len(text)}', str(len(i)), str(len(o)), *map(str, i), *map(str, o), *p]))
    def split(o):
        if uses.get(o, 0) > 1: emit('Split', [o], [f'{o}_{j}' for j in range(uses[o])], [])
    def read(x):
        if uses[x] < 2: return x
        seen[x] = seen.get(x, 0) + 1; return f'{x}_{seen[x] - 1}'
    inp = g.Inputs(0); emit('Input', [], [inp], []); split(inp)
    for kind, i, o, p in layers: emit(kind, [read(x) for x in i], [o], p); split(o)
    open(dst + '.param', 'w').write(f'7767517\n{len(text)} {blobs}\n' + '\n'.join(text) + '\n')
    open(dst + '.bin', 'wb').write(blob)
    print(dst, 'in', inp, 'out', {str(a): b for a, b in outs.items() if a in {l[2] for l in layers}}, 'leaves', [(l[2], list(T[l[2]].ShapeAsNumpy())) for l in layers if l[2] not in uses])

a, b = sys.argv[1:3]
convert(f'{a}/hand_detector.tflite', f'{b}/palm'); convert(f'{a}/hand_landmarks_detector.tflite', f'{b}/hand')
