#!/usr/bin/env python3
# zig cc, with GNU-style -march feature flags turned into clang feature switches.
import os,sys
M={'fp16':'fullfp16','dotprod':'dotprod','fp16fml':'fp16fml','bf16':'bf16','i8mm':'i8mm','sve':'sve','sve2':'sve2','svebf16':'sve,+bf16','svei8mm':'sve,+i8mm','svef32mm':'f32mm','simd':'neon','crypto':None}
prog=os.path.basename(sys.argv[0]); out=[]
for a in sys.argv[1:]:
    if a.startswith('-march='):
        base,*fs=a[7:].split('+')
        if base.startswith('armv8') and 'aarch64' in os.environ['ZT']:
            fs=[M.get(f,f) for f in fs]+({'armv8.2-a':['v8.2a'],'armv8.4-a':['v8.4a'],'armv8.6-a':['v8.6a']}.get(base,[]))
            for f in fs:
                if f: 
                    for q in f.replace('+','').split(','): out+=['-Xclang','-target-feature','-Xclang','+'+q]
        continue
    if a.startswith('-mfpu') or a.startswith('-mfloat-abi'): continue
    out.append(a)
os.execvp(sys.executable,[sys.executable,'-m','ziglang','c++' if 'xx' in prog else 'cc','-target',os.environ['ZT'],*os.environ.get('ZF','').split(),*out])
