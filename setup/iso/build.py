"""Build an apartment model (metres) from the architect's PDFs: walls from the grey hatch layer of the architecture plan,
electrical / plumbing line-art = what those plans add on top of the architecture (vector diff), light points = ⊗ symbols."""
import sys,json,collections,subprocess,cv2,numpy as np,pdfplumber
sys.path.insert(0,'/home/claude/work/iso/tools')
from vdiff import objs,best_offset
from scipy.spatial import cKDTree
SCALE=50;MPP=25.4/72*SCALE/1000      # metres per PDF point at 1:50
def hatch_group(A):
  """the wall hatch: the non-black style with the most short 45° strokes (cross-hatching)"""
  c=collections.Counter()
  for o in A:
    if o['fill'] or o['sc'] in ('0','(0.0, 0.0, 0.0)','(1.0, 1.0, 1.0)') or len(o['pts'])!=2:continue
    (x0,y0),(x1,y1)=o['pts'];dx,dy=abs(x1-x0),abs(y1-y0)
    if 0.3<dx<6 and dy>0 and .6<dx/dy<1.6:c[(o['sc'],o['lw'])]+=1
  return c.most_common(1)[0][0] if c else None
def hatch_groups(A,n=3):
  c=collections.Counter()
  for o in A:
    if o['fill'] or o['sc'] in ('0','(0.0, 0.0, 0.0)','(1.0, 1.0, 1.0)') or len(o['pts'])!=2:continue
    (x0,y0),(x1,y1)=o['pts'];dx,dy=abs(x1-x0),abs(y1-y0)
    if 0.3<dx<6 and dy>0 and .6<dx/dy<1.6:c[(o['sc'],o['lw'])]+=1
  return [g for g,_ in c.most_common(n)]
def walls(A,sz,roi=None,g=None):
  S=4.0;g=g or hatch_group(A);H,W=int(sz[1]*S),int(sz[0]*S);im=np.zeros((H,W),np.uint8)
  for o in A:
    if (o['sc'],o['lw'])!=g:continue
    p=np.array([[x*S,y*S] for x,y in o['pts']],np.int32);cv2.polylines(im,[p],False,255,3)
  if roi:x0,y0,x1,y1=[int(v*S) for v in roi];m=np.zeros_like(im);m[y0:y1,x0:x1]=im[y0:y1,x0:x1];im=m
  im=cv2.morphologyEx(im,cv2.MORPH_CLOSE,np.ones((9,9),np.uint8));im=cv2.morphologyEx(im,cv2.MORPH_OPEN,np.ones((5,5),np.uint8))
  pxm=MPP/S;k=int(.5/pxm)|1
  wide=cv2.morphologyEx(im,cv2.MORPH_OPEN,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(k,k)))   # areas wider than a wall: hatched floors (balcony tiles)
  im=cv2.subtract(im,cv2.dilate(wide,np.ones((7,7),np.uint8)))
  n,lab,st,_=cv2.connectedComponentsWithStats(im);keep=np.zeros_like(im)
  for i in range(1,n):
    if st[i,4]<400:continue
    keep[lab==i]=255
  cs,hi=cv2.findContours(keep,cv2.RETR_CCOMP,cv2.CHAIN_APPROX_SIMPLE)
  out=[];hi=hi[0] if hi is not None else []
  cv_=lambda c:[[round(float(x)*pxm,3),round(-float(y)*pxm,3)] for x,y in cv2.approxPolyDP(c,2.5,True)[:,0,:]]
  for i,c in enumerate(cs):
    if hi[i][3]!=-1 or cv2.contourArea(c)<500:continue
    hs=[];j=hi[i][2]
    while j!=-1:
      if cv2.contourArea(cs[j])>300:hs.append(cv_(cs[j]))
      j=hi[j][0]
    out.append({'o':cv_(c),'h':hs})
  # footprint for the floor: close the walls with a 1.2 m kernel, fill holes
  k=int(1.2/pxm);fp=cv2.morphologyEx(keep,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(k,k)))
  cf,_=cv2.findContours(fp,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE);floor=[]
  clip=None
  if cf:c=max(cf,key=cv2.contourArea);floor=cv_(cv2.approxPolyDP(c,6,True));area=cv2.contourArea(c)*pxm*pxm;clip=(c.astype(np.float32)/S)
  else:area=0
  return out,floor,clip,S,area
def layer(A,B,d,tol=.35,minlen=5,clip=None):
  """polylines (PDF points, architecture frame) that the plan B adds: no text glyphs (filled), no dimension text"""
  t=cKDTree(np.array([p for o in A for p in o['pts']]));L=[]
  for o in B:
    if o['fill'] and o['t']!='line':continue
    q=np.array(o['pts'])+d;dd,_=t.query(q)
    if (dd>tol).mean()<=.5:continue
    ext=q.max(0)-q.min(0)
    if np.linalg.norm(ext)<minlen:continue                       # text glyph strokes, ticks
    if len(q)==2 and min(ext)<.3 and max(ext)>25:continue       # dimension lines
    if clip is not None and not all(cv2.pointPolygonTest(clip,(float(x),float(y)),True)>-4 for x,y in q):continue
    L.append(q)
  return L
def rot(B,k):
  """rotate plan B by k*90° (about the origin) – some plans are plotted upside down or sideways"""
  f=[lambda x,y:(x,y),lambda x,y:(-y,x),lambda x,y:(-x,-y),lambda x,y:(y,-x)][k]
  return [{**o,'pts':[f(x,y) for x,y in o['pts']]} for o in B]
def align(A,B):
  best=None
  for k in range(4):
    Bk=rot(B,k);d,n=best_offset(A,Bk)
    if not best or n>best[2]:best=(Bk,d,n,k)
  return best
def dots(A,B,d,clip):
  """small filled circles the plan adds (pipe points, drains)"""
  t=cKDTree(np.array([p for o in A for p in o['pts']]));P=[]
  for o in B:
    if not o['fill'] or o['t']=='line':continue
    q=np.array(o['pts'])+d;ext=q.max(0)-q.min(0)
    if not(1.5<ext[0]<7 and 1.5<ext[1]<7 and .7<ext[0]/ext[1]<1.4 and len(q)>=8):continue
    c=q.mean(0)
    if t.query(c)[0]<.5:continue
    if clip is not None and cv2.pointPolygonTest(clip,(float(c[0]),float(c[1])),True)<-6:continue
    if any(np.hypot(*(c-p))<4 for p in P):continue
    P.append(c)
  return P
def to_m(L,y0=0):return [[[round(float(x)*MPP,3),round(-float(y)*MPP,3)] for x,y in q] for q in L]
def lights(arch,elec,d,A):
  DPI=150;K=DPI/72
  subprocess.run(['pdftoppm','-r',str(DPI),'-gray','-png',elec,'_e'],check=True,stderr=subprocess.DEVNULL);e=cv2.imread('_e-1.png',0)
  cs=cv2.HoughCircles(cv2.GaussianBlur(255-e,(3,3),0),cv2.HOUGH_GRADIENT,dp=1,minDist=16,param1=120,param2=16,minRadius=10,maxRadius=19)
  dk=cv2.dilate((e<170).astype(np.uint8),np.ones((3,3),np.uint8));t=cKDTree(np.array([p for o in A for p in o['pts']]));P=[]
  if cs is None:return P
  for x,y,r in cs[0]:
    ang=np.linspace(0,2*np.pi,48,endpoint=False);rx=np.clip((x+r*np.cos(ang)).astype(int),0,e.shape[1]-1);ry=np.clip((y+r*np.sin(ang)).astype(int),0,e.shape[0]-1)
    if dk[ry,rx].mean()<.8:continue
    s=np.linspace(-.55,.55,13);d1=np.mean([dk[int(y+v*r*.7),int(x+v*r*.7)] for v in s]);d2=np.mean([dk[int(y-v*r*.7),int(x+v*r*.7)] for v in s])
    # an X: both diagonals inked, and the two axes mostly blank (a letter R/F or a cross would ink them)
    a1=np.mean([dk[int(y),int(x+v*r*.8)] for v in s]);a2=np.mean([dk[int(y+v*r*.8),int(x)] for v in s])
    if d1>.8 and d2>.8 and a1<.55 and a2<.55:
      px,py=x/K+d[0],y/K+d[1]
      if t.query([px,py])[0]<1.5:continue        # also on the architecture plan: not an electrical symbol
      P.append((px,py))
  return P
def build(arch,elec,plmb,roi=None):
  A,sz=objs(arch);W,fl,clip,S,area=walls(A,sz,roi)
  M={'v':1,'walls':W,'floor':fl,'balc':[],'rail':[],'rooms':[],'pts':[],'plb':[],'pipes':[],'deco':{}}
  if elec:
    B,_=objs(elec);B,d,_,ke=align(A,B);M['deco']['elec']=to_m(layer(A,B,d,clip=clip))
    M['pts']=[[round(px*MPP,3),round(-py*MPP,3),2.6,'light','נקודת תאורה'] for px,py in (lights(arch,elec,d,A) if ke==0 else [])]
  if plmb:
    B,_=objs(plmb);B,d,_,kp=align(A,B);M['deco']['plmb']=to_m(layer(A,B,d,clip=clip))
    M['plb']=[[round(float(x)*MPP,3),round(-float(y)*MPP,3),'dr','נקודת אינסטלציה'] for x,y in dots(A,B,d,clip)]
  return M,area
if __name__=='__main__':
  a,e,p,out=sys.argv[1:5];roi=[float(v) for v in sys.argv[5].split(',')] if len(sys.argv)>5 else None
  M,area=build(a,e,p,roi)
  json.dump(M,open(out,'w'),ensure_ascii=False,separators=(',',':'))
  print('walls',len(M['walls']),'floor pts',len(M['floor']),'area m2 %.1f'%area,'lights',len(M['pts']),'elec lines',len(M['deco'].get('elec',[])),'plmb lines',len(M['deco'].get('plmb',[])),'plmb dots',len(M['plb']))

# ---------- raster decal: the layer's line-art, drawn exactly, as a transparent PNG laid on the floor ----------
import base64
def flat(o,n=8):
  """flatten a pdfplumber path (m/l/c/h) into polylines"""
  out=[];cur=[];p0=None
  for seg in o.get('path') or []:
    op=seg[0]
    if op=='m':
      if len(cur)>1:out.append(cur)
      cur=[seg[1]];p0=seg[1]
    elif op=='l':cur.append(seg[1])
    elif op=='c':
      a=cur[-1] if cur else seg[1];b,c2,d=seg[1],seg[2],seg[3]
      for i in range(1,n+1):
        t=i/n;mt=1-t;cur.append((mt**3*a[0]+3*mt*mt*t*b[0]+3*mt*t*t*c2[0]+t**3*d[0],mt**3*a[1]+3*mt*mt*t*b[1]+3*mt*t*t*c2[1]+t**3*d[1]))
    elif op=='h' and p0 is not None and cur:cur.append(p0)
  if len(cur)>1:out.append(cur)
  if not out:out=[o['pts']]
  return out
def objs2(f):
  p=pdfplumber.open(f).pages[0];L=[]
  for o in p.lines+p.curves+p.rects:
    if o['object_type']=='rect':pl=[[(o['x0'],o['top']),(o['x1'],o['top']),(o['x1'],o['bottom']),(o['x0'],o['bottom']),(o['x0'],o['top'])]]
    else:pl=flat(o)
    L.append(dict(pl=[[(float(x),float(y)) for x,y in q] for q in pl],fill=bool(o.get('fill')),sc=str(o.get('stroking_color')),lw=round(o.get('linewidth',0),2),t=o['object_type'],pts=[(float(x),float(y)) for x,y in o['pts']]))
  return L
def decal(A2,BL,clip,col,PPM=110,tol=.35):
  t=cKDTree(np.array([p for o in A2 for q in o['pl'] for p in q]))
  cl=clip.reshape(-1,2);x0,y0=cl.min(0)-6;x1,y1=cl.max(0)+6;S=PPM*MPP   # px per pt
  W,H=int((x1-x0)*S)+1,int((y1-y0)*S)+1;a=np.zeros((H,W),np.uint8)
  for B2,d in BL:
   for o in B2:
     pts=np.array([p for q in o['pl'] for p in q])+d
     if len(pts)==0:continue
     dd,_=t.query(pts)
     if (dd>tol).mean()<=.5:continue
     ext=pts.max(0)-pts.min(0)
     if o['fill'] and o['t']!='line':
       if not(1.2<ext[0]<7 and 1.2<ext[1]<7):continue          # filled text glyphs out, dots in
       for q in o['pl']:cv2.fillPoly(a,[np.int32((np.array(q)+d-[x0,y0])*S)],255,cv2.LINE_AA)
       continue
     for q in o['pl']:cv2.polylines(a,[np.int32((np.array(q)+d-[x0,y0])*S)],False,255,2 if o['lw']>=.7 else 1,cv2.LINE_AA)
  m=np.zeros_like(a);cv2.fillPoly(m,[np.int32((cl-[x0,y0])*S)],255);m=cv2.dilate(m,np.ones((9,9),np.uint8));a=cv2.bitwise_and(a,m)
  rgba=np.zeros((H,W,4),np.uint8);rgba[...,0],rgba[...,1],rgba[...,2]=col[2],col[1],col[0];rgba[...,3]=a
  ok,png=cv2.imencode('.png',rgba,[cv2.IMWRITE_PNG_COMPRESSION,9])
  return {'x':round(float(x0)*MPP,3),'y':round(-float(y0)*MPP,3),'w':round(W/PPM,3),'h':round(H/PPM,3),'png':'data:image/png;base64,'+base64.b64encode(png.tobytes()).decode()}
def walls_raster(pdf,A,sz):
  """older drafting style: walls = dense hatching in the rendered plan (within the hatch layer's extent)"""
  g=hatch_group(A);P=np.array([p for o in A if (o['sc'],o['lw'])==g for p in o['pts']])
  x0,y0=P.min(0)-60;x1,y1=P.max(0)+60;S=200/72
  subprocess.run(['pdftoppm','-r','200','-gray','-png',pdf,'_w'],check=True,stderr=subprocess.DEVNULL);im=cv2.imread('_w-1.png',0)
  den=cv2.blur((im<245).astype(np.float32),(19,19));m=(den>.20).astype(np.uint8)*255
  roi=np.zeros_like(m);roi[int(max(0,y0*S)):int(y1*S),int(max(0,x0*S)):int(x1*S)]=255;m=cv2.bitwise_and(m,roi)
  m=cv2.morphologyEx(m,cv2.MORPH_OPEN,np.ones((15,15),np.uint8))
  k=int(.5/(MPP/S))|1;wide=cv2.morphologyEx(m,cv2.MORPH_OPEN,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(k,k)));m=cv2.subtract(m,cv2.dilate(wide,np.ones((7,7),np.uint8)))
  n,lab,st,_=cv2.connectedComponentsWithStats(m);keep=np.zeros_like(m)
  for i in range(1,n):
    if st[i,4]>1500 and max(st[i,2],st[i,3])>60:keep[lab==i]=255
  return keep,S
def contours(keep,S):
  pxm=MPP/S;cs,hi=cv2.findContours(keep,cv2.RETR_CCOMP,cv2.CHAIN_APPROX_SIMPLE);out=[];hi=hi[0] if hi is not None else []
  cv_=lambda c:[[round(float(x)*pxm,3),round(-float(y)*pxm,3)] for x,y in cv2.approxPolyDP(c,2.5,True)[:,0,:]]
  for i,c in enumerate(cs):
    if hi[i][3]!=-1 or cv2.contourArea(c)<500:continue
    hs=[];j=hi[i][2]
    while j!=-1:
      if cv2.contourArea(cs[j])>300:hs.append(cv_(cs[j]))
      j=hi[j][0]
    out.append({'o':cv_(c),'h':hs})
  k=int(1.2/pxm);fp=cv2.morphologyEx(keep,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(k,k)))
  cf,_=cv2.findContours(fp,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE);c=max(cf,key=cv2.contourArea)
  return out,cv_(cv2.approxPolyDP(c,6,True)),c.astype(np.float32)/S,cv2.contourArea(c)*pxm*pxm
def build2(arch,elec,plmb,roi=None):
  A,sz=objs(arch);A2=objs2(arch)
  best=None
  for g in hatch_groups(A):
    r=walls(A,sz,roi,g)
    if r[4]<160 and (not best or r[4]>best[4]):best=r
  W,fl,clip,S,area=best if best else ([],[],None,4,0)
  if area<40:
    keep,S=walls_raster(arch,A,sz);W,fl,clip,area=contours(keep,S);print('  raster walls')
  M={'v':1,'walls':W,'floor':fl,'balc':[],'rail':[],'rooms':[],'pts':[],'plb':[],'pipes':[],'deco':{}}
  for k,fs,col in [('elec',elec,(16,144,224)),('plmb',plmb,(10,95,176))]:
    if not fs:continue
    if isinstance(fs,str):fs=[fs]
    BL=[]
    for f in fs:
      B,_=objs(f);d,n=best_offset(A,B);print(' ',k,f,'matches',n);BL.append((objs2(f),d))
    M['deco'][k]=decal(A2,BL,clip,col)
  return M,area
