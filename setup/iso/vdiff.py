import pdfplumber,numpy as np,collections,cv2
def objs(f):
  p=pdfplumber.open(f).pages[0];L=[]
  for o in p.lines+p.curves+p.rects:
    pts=o.get('pts') or [(o['x0'],o['top']),(o['x1'],o['bottom'])]
    L.append(dict(pts=[(float(x),float(y)) for x,y in pts],fill=bool(o.get('fill')),sc=str(o.get('stroking_color')),lw=round(o.get('linewidth',0),2),t=o['object_type']))
  return L,(p.width,p.height)
def offset(A,B):
  # vote translation B->A using hatch (gray) objects' first point
  a=[o['pts'][0] for o in A if o['sc'].startswith('(0.725')];b=[o['pts'][0] for o in B if o['sc'].startswith('(0.725')]
  a=np.array(a[:4000]);b=np.array(b[:4000]);c=collections.Counter()
  idx=np.random.default_rng(0).choice(len(b),min(400,len(b)),replace=False)
  for i in idx:
    d=a-b[i];
    for dx,dy in np.round(d,0):c[(dx,dy)]+=1
  (dx,dy),n=c.most_common(1)[0]
  # refine
  return dx,dy,n
def key(o,dx=0,dy=0,r=0.5):
  return tuple((round((x+dx)/r),round((y+dy)/r)) for x,y in o['pts'][:6])+(len(o['pts']),)
def only(A,B,dx,dy):
  ka=set(key(o) for o in A)
  return [o for o in B if key(o,dx,dy) not in ka]
def only2(A,B,d,tol=0.35):
  from scipy.spatial import cKDTree
  t=cKDTree(np.array([p for o in A for p in o['pts']]))
  out=[]
  for o in B:
    q=np.array(o['pts'])+d;dd,_=t.query(q)
    if (dd>tol).mean()>0.5:out.append(o)
  return out
def best_offset(A,B):
  a=np.array([o['pts'][0] for o in A]);b=np.array([o['pts'][0] for o in B]);sa=set(map(tuple,np.round(a,1)));c=collections.Counter()
  for i in range(0,len(b),7):
    for j in np.random.default_rng(i).choice(len(a),60,replace=False):c[tuple(np.round(a[j]-b[i],1))]+=1
  best=max(((d,sum(tuple(np.round(p+d,1)) in sa for p in b)) for d,_ in c.most_common(30)),key=lambda x:x[1])
  return np.array(best[0]),best[1]
def render(A,O,d,sz,S,crop=None):
  im=np.full((int(sz[1]*S),int(sz[0]*S)),255,np.uint8)
  for o in A:
    p=np.array([[x*S,y*S] for x,y in o['pts']],np.int32);cv2.polylines(im,[p],False,220,1)
  for o in O:
    p=np.array([[(x+d[0])*S,(y+d[1])*S] for x,y in o['pts']],np.int32)
    if o['fill'] and o['t']!='line':cv2.fillPoly(im,[p],0)
    else:cv2.polylines(im,[p],False,0,2)
  return im
