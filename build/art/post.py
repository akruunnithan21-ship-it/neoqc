import sys,json,numpy as np
from PIL import Image,ImageFilter
f,out=sys.argv[1:3];o=json.load(open(f+'.json'));W,H=o['W'],o['H'];a=np.fromfile(f,np.float32).reshape(H,W,4)[::-1];c=a[...,:3]/np.maximum(a[...,3:],1)
# fireflies: a pixel far above its neighbours comes down to them
p=np.pad(c,((1,1),(1,1),(0,0)),'edge');nb=np.stack([p[1+j:1+j+H,1+i:1+i+W] for j in(-1,0,1) for i in(-1,0,1) if i or j]);m=np.sort(nb,0)[-2];c=np.where(c>m*1.6+.03,m,c)
def blur(x,s):
    k=max(1,int(s/3));h=[np.asarray(Image.fromarray(x[...,i].astype(np.float32),'F').resize((W//k,H//k),Image.BOX).filter(ImageFilter.BoxBlur(0)) if False else Image.fromarray(x[...,i].astype(np.float32),'F').resize((W//k,H//k),Image.BOX)) for i in range(3)];z=np.stack(h,-1);r=s/k;n=int(r*3);g=np.exp(-.5*(np.arange(-n,n+1)/r)**2);g/=g.sum()
    for ax in(0,1): z=np.apply_along_axis(lambda v:np.convolve(np.pad(v,n,'edge'),g,'valid'),ax,z)
    return np.stack([np.asarray(Image.fromarray(z[...,i].astype(np.float32),'F').resize((W,H),Image.BICUBIC)) for i in range(3)],-1)
q=W/1640;b=np.maximum(c-.7,0);c=c+.16*blur(b,5*q)+.13*blur(b,18*q)+.11*blur(b,60*q)
c*=1.18;c=(c*(2.51*c+.03))/(c*(2.43*c+.59)+.14)
c=np.clip(c,0,1)**(1/2.2)
rng=np.random.default_rng(1);c+=rng.normal(0,.006,(H,W,1));Image.fromarray((np.clip(c,0,1)*255+.5).astype(np.uint8)).save(out)
