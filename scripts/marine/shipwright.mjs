import * as T from 'three'

// Metres, Y up, +Z is the service face. Merge each rigid assembly before compression.
const steel=0x526572, dark=0x263945, iron=0x182930, tin=0xa4b3b0, ivory=0xf0dfb5
const brass=0xe0ab5b, copper=0xc77544, oak=0x935430, teak=0x643924, straw=0xd3ad74
const red=0xc54324, blue=0x20618a, deep=0x123d58, aqua=0x32bed4, sun=0xf4ac2c, mint=0x75c398
const sides=[-1,1], TAU=Math.PI*2
const V=(...args)=>new T.Vector3(...args)

class Batch {
  constructor(name='fittings',origin=[0,0,0]) {
    this.name=name
    this.origin=origin
    this.p=[];this.n=[];this.c=[];this.i=[]
  }
  add(geo,color,x,y,z,orientation) {
    if(orientation) geo.applyQuaternion(orientation)
    const [ox,oy,oz]=this.origin
    geo.translate(x-ox,y-oy,z-oz)
    const offset=this.p.length/3, c=new T.Color(color)
    this.p.push(...geo.attributes.position.array)
    this.n.push(...geo.attributes.normal.array)
    for(let i=0;i<geo.attributes.position.count;i++) this.c.push(c.r,c.g,c.b)
    if(geo.index) for(const i of geo.index.array) this.i.push(i+offset)
    else for(let i=0;i<geo.attributes.position.count;i++) this.i.push(i+offset)
    geo.dispose()
  }
  box(c,x,y,z,w,h,d,rx=0,ry=0,rz=0) {
    this.add(new T.BoxGeometry(w,h,d),c,x,y,z,new T.Quaternion().setFromEuler(new T.Euler(rx,ry,rz)))
  }
  post(c,x,y,z,r,h,seg=10,top=r) {
    this.add(new T.CylinderGeometry(top,r,h,seg),c,x,y,z)
  }
  rod(c,a,b,r,n=6,r2=r) {
    const diff=V(...b).sub(V(...a))
    this.add(new T.CylinderGeometry(r2,r,diff.length(),n),c,...V(...a).lerp(V(...b),.5).toArray(),
      new T.Quaternion().setFromUnitVectors(V(0,1,0),diff.normalize()))
  }
  tube(c,pts,r,n=10,sides=5) {
    this.add(new T.TubeGeometry(new T.CatmullRomCurve3(pts.map(p=>V(...p))),n,r,sides,false),c,0,0,0)
  }
  ball(c,x,y,z,w,h,d,seg=7) {
    this.add(new T.SphereGeometry(1,seg,5).scale(w,h,d),c,x,y,z)
  }
  ring(c,x,y,z,r,t,axis='z',n=12) {
    const g=new T.TorusGeometry(r,t,5,n)
    if (axis==='y') g.rotateX(Math.PI/2)
    if (axis==='x') g.rotateY(Math.PI/2)
    this.add(g,c,x,y,z)
  }
  finish() {
    return {name:this.name,origin:this.origin,index:new Uint32Array(this.i),arrays:{
      POSITION:new Float32Array(this.p),NORMAL:new Float32Array(this.n),COLOR_0:new Float32Array(this.c)
    }}
  }
}
function lifeRing(b,x,y,z,r) {
  b.ring(0xf15e29,x,y,z,r,r*.27,'z',18)
  for(let i=0;i<4;i++) {
    const a=TAU*(i+.5)/4
    b.box(ivory,x+r*Math.cos(a),y+r*Math.sin(a),z,r*.57,r*.50,r*.56,0,0,a)
  }
}
function lamp(b,x,y,z,r) {
  b.post(dark,x,y-r*.64,z,r*.63,r*.19)
  b.post(0xffbf65,x,y,z,r*.52,r*1.22)
  b.post(steel,x,y+r*.78,z,r*.78,r*.45,10,r*.22)
  for(const s of sides) b.rod(iron,[x+s*r*.54,y-r*.64,z],[x+s*r*.54,y+r*.64,z],r*.063)
}
function bollard(b,x,y,z,r) {
  b.post(iron,x,y+r*.68,z,r*.70,r*1.42,8)
  b.post(steel,x,y+r*1.44,z,r,r*.29,10)
  b.post(straw,x,y+r*.54,z,r*.86,r*.51,8)
}
function dial(b,x,y,z,r) {
  b.rod(dark,[x,y,z-r*.36],[x,y,z],r,14)
  b.rod(ivory,[x,y,z],[x,y,z+.007],r*.84,14)
  b.rod(red,[x-.18*r,y-.14*r,z+.012],[x+.55*r,y+.42*r,z+.012],r*.062)
  for(let i=0;i<5;i++) {
    const a=i*Math.PI/4
    b.box(i?dark:red,x+Math.cos(a)*r*.66,y+Math.sin(a)*r*.66,z+.01,r*.19,r*.05,.009,0,0,a)
  }
}
function ports(b,kind,io) {
  const camp=kind==='camp_core'
  const depth=camp?2.29:.78
  const y=camp?.36:.37
  for(const power of [true,false]) {
    if(power?!(io.powerSource||io.powerConsumer):!(io.waterSource||io.waterConsumer)) continue
    const x=(power?1:-1)*(camp?1.15:.37),color=power?sun:0x288ecd
    b.box(dark,x,y,depth-.026,.225,.18,.098)
    b.rod(tin,[x,y,depth],[x,y,depth+.055],.085,8)
    b.rod(color,[x,y,depth+.053],[x,y,depth+.109],.069,10)
    b.rod(iron,[x,y,depth+.109],[x,y,depth+.115],.044,10)
    if(power) for(const s of sides) b.box(brass,x+.018*s,y,depth+.12,.012,.032,.012)
  }
  if (camp) return
  // Reinforced lower runners reach the walkable deck even on the round-log tile.
  for (const s of sides) {
    b.box(teak,s*.5,.111,0,.16,.114,1.50)
    b.box(steel,s*.615,.278,.754,.14,.154,.054)
    b.rod(tin,[s*.615,.28,.78],[s*.615,.28,.796],.033,6)
  }
}
function cabin(b,lv) {
  const floor=lv>1?2.31:1.45, rise=lv>1?.90:.62, peak=floor+rise
  const angle=Math.atan2(rise,1.72)
  // Standing-seam galvanized roofing with anti-lift clips, gutter and downspout.
  for(const s of sides) {
    for(let j=0;j<12;j++) {
      const z=-1.95+j*.30
      b.box(j%3?0x316d89:0x2a627f,.87*s,peak-rise*.5+.083,z,Math.hypot(1.75,rise),.053,.296,0,0,-s*angle)
      b.box(0x6994a2,.87*s,peak-rise*.5+.122,z-.143,Math.hypot(1.75,rise),.057,.031,0,0,-s*angle)
    }
    for(let k=0;k<2;k++) {
      const z=k?1.51:-2.11
      b.box(ivory,s*.895,peak-rise*.5+.049,z,Math.hypot(1.81,rise),.15,.084,0,0,-s*angle)
      b.box(deep,s*.9,peak-rise*.5-.065,z,Math.hypot(1.77,rise),.078,.088,0,0,-s*angle)
    }
    b.rod(steel,[s*1.8,floor-.045,-2.12],[s*1.8,floor-.045,1.54],.077,8)
    b.tube(0x6f969a,[[s*1.8,floor-.045,1.40],[s*1.74,floor-.25,1.40],[s*1.5,floor-.35,1.31],[s*1.51,.52,1.31],[s*1.62,.39,1.34]],.051,9,7)
    for(const z of [-1.67,-.73,.21,1.19]) b.box(iron,s*1.79,floor-.045,z,.18,.17,.046)
    for(const z of [-2.14,2.14]) {
      bollard(b,2.14*s,.341,z,.115)
      b.box(steel,2.23*s,.198,z,.19,.202,.31)
    }
    b.tube(straw,[[s*2.14,.455,-2.14],[s*2.2,.376,-1.06],[s*2.14,.59,.03],[s*2.18,.387,1.06],[s*2.14,.455,2.14]],.025,14,5)
    b.post(oak,s*2.14,.474,.03,.066,.4,6)
    b.box(teak,1.77*s,.092,0,.29,.132,4.45)
    b.box(dark,s*1.91,.26,2.29,.56,.145,.055)
  }
  b.rod(deep,[0,peak+.09,-2.2],[0,peak+.09,1.6],.125,10)
  for(const z of [-2.2,-1.47,-.56,.41,1.58]) b.rod(tin,[0,peak+.09,z-.035],[0,peak+.09,z+.035],.13,10)
  const chimney=lv===1?2.45:3.90
  b.post(iron,.82,chimney,-.70,.121,.095,10)
  b.post(tin,.82,chimney+.095,-.70,.184,.105,12,.035)
  b.post(copper,.82,peak-rise*.47+.175,-.7,.136,.095)
  // Porthole with a brass coaming on each gable.
  for (const z of [1.145,-1.75]) {
    b.rod(deep,[0,floor+rise*.45,z-.04],[0,floor+rise*.45,z+.04],.148,16)
    b.ring(brass,0,floor+rise*.45,z+(z>0?.045:-.045),.145,.033,'z',16)
    b.box(straw,0,floor+rise*.45,z+.046,.024,.272,.028)
    b.box(straw,0,floor+rise*.45,z+.046,.272,.024,.028)
  }
  const glass=0x365c66
  for(let i=0;i<(lv>1?2:1);i++) {
    const y=i?1.84:.92
    for(const s of sides) {
      for(const z of [-1.1,.29]) {
        b.box(teak,1.448*s,y,z,.072,.59,.79)
        b.box(glass,1.495*s,y,z,.045,.466,.655)
        b.box(ivory,1.53*s,y,z,.042,.489,.039)
        b.box(ivory,1.533*s,y,z,.045,.038,.68)
        b.box(straw,1.533*s,y-.26,z,.16,.056,.76)
        b.box(blue,1.55*s,y+.283,z,.226,.05,.85,0,0,-s*.23)
      }
    }
    const x=i?.55:.64
    b.box(deep,x,y+.036,1.225,.63,.427,.052)
    for(const t of [-1,0,1]) b.box(ivory,x+.294*t,y+.036,1.259,.032,.455,.032)
    b.box(straw,x,y-.194,1.25,.77,.062,.197)
    b.box(ivory,x,y+.051,1.259,.625,.031,.029)
    b.box(ivory,x,y+.264,1.248,.679,.038,.046)
  }
  // The entrance remains clear on both single and two-storey versions.
  for(let k=0;k<5;k++) b.box(k%2?0x885533:0x99603e,-.698+k*.124,.822,1.26,.117,.923,.038)
  for(const y of [.547,1.096]) b.box(iron,-.45,y,1.29,.611,.047,.027)
  b.ring(brass,-.257,.847,1.31,.061,.014)
  for(let k=0;k<3;k++) b.box(k===0?oak:teak,-.45,.43-.036*k,1.42+.18*k,.952,.093,.177)
  const h=lv>1?1.4:1.385
  for(const s of sides) {
    b.post(teak,-.45+s*.563,(h+.36)*.5,1.83,.05,h-.36,8)
    b.rod(oak,[-.45+s*.563,h-.31,1.83],[-.45+s*.563,h+.012,1.5],.035)
  }
  for(let i=0;i<9;i++) b.box(i%2?ivory:0xb04a32,-1.085+i*.159,h+.055,1.567,.158,.045,.861,.195)
  b.rod(copper,[-1.2,h-.023,1.986],[.3,h-.023,1.986],.035,8)
  lifeRing(b,1.122,.835,1.308,.211)
  for(let i=0;i<lv;i++) b.box(brass,-.45+(i-(lv-1)/2)*.105,1.22,1.29,.056,.106,.025)
  if(lv>=2) {
    for(const s of sides) b.post(dark,s*.99,1.70,1.56,.029,.55,6)
    for(const y of [1.675,1.948]) b.rod(oak,[-1.02,y,1.56],[1.02,y,1.56],.029)
    for(let i=0;i<7;i++) b.box(teak,-.75+i*.25,1.7,1.56,.028,.5,.028)
  }
  if(lv>=3) {
    // Dorsal solar array, split into individual blue cells with an alloy edge.
    for(let t=0;t<(lv>=4?2:1);t++) {
      const s=t?-1:1, a=-s*angle
      const y=peak-rise*.51+.194
      b.box(tin,.916*s,y,.496,1.28,.052,1.39,0,0,a)
      for (let j=-1;j<=1;j++) for(let i=0;i<4;i++) {
        const x=j*.395
        b.box((j+i)%2?0x204666:0x1f3950,.916*s+x*Math.cos(a)-.03*Math.sin(a),y+x*Math.sin(a)+.033,-.003+i*.335,.379,.027,.321,0,0,a)
      }
    }
  }
}
function dorm(b,lv) {
  const x=.36+.04*lv,z=[0,.38,.41,.45][lv],top=.84+lv*.12
  for(const s of sides) {
    b.box(ivory,s*(x+.07)/2,top+.13+.03*lv,z+.081,Math.hypot(x+.07,.24+.06*lv)+.07,.054,.055,0,0,-s*.55)
    b.post(teak,s*.232,.641,z+.226,.022,.528,6)
    b.rod(teak,[s*.232,.87,z+.236],[s*.232,.962,z+.036],.025)
    b.box(teak,s*.55,.676,.606,.056,.59,.056)
    b.box(steel,s*(x+.04),.72,0,.056,.268,.47)
    b.box(0xf1b455,s*(x+.078),.72,0,.036,.207,.405)
    for(let i=-lv;i<=lv;i++) b.box(teak,s*(x+.105),.72,i*.196/lv,.025,.252,.026)
  }
  b.tube(iron,[[-.55,.97,.608],[0,.873,.608],[.55,.97,.608]],.011,9,4)
  for(let i=0;i<lv;i++) b.box([0xbfd1c9,0xc25d33,0x357589][i],.27+i*.113,.819+i*.022,.609,.102,.21,.022,0,0,.062)
  b.box(0x336776,0,.93,z+.15,.533,.055,.263,.23)
  for(let i=0;i<2;i++) b.box(oak,0,.436-i*.046,z+.141+.12*i,.47,.063,.116)
  b.box(iron,.018,.703,z+.067,.233,.411,.013)
  for(let i=0;i<4;i++) b.box(i%2?oak:teak,-.066+i*.056,.703,z+.083,.05,.402,.018)
  b.ball(brass,.088,.692,z+.108,.02,.02,.02)
  lamp(b,-.415,.588,.619,.101)
}

function purifier(b,lv,sea,part) {
  const x=sea?-.656:.638, z=sea?.519:.493, y=.426
  const h=.492+.103*lv
  // Sight glass with a graduated backplate and an independently moving meniscus.
  b.box(deep,x,y+h*.51,z-.045,.17,h+.065,.072)
  b.post(steel,x,y,z,.108,.082,10)
  b.post(brass,x,y+h+.027,z,.104,.064,10)
  for(const s of sides) b.post(tin,x+s*.076,y+h*.5,z+.039,.012,h,5)
  for(let j=1;j<6;j++) b.box(ivory,x+.06,y+h*j/6,z+.073,j%2?.031:.065,.011,.014)
  const water=part('stock',[x,y,z])
  water.post(0x23b9d8,x,y+h*.5,z,.068,h,12)
  water.post(0x99fcff,x,y+h,z,.069,.02,12)
  if(sea) {
    const tx=lv===3?-.46:-.44,tz=.08+lv*.027
    const tx2=-.08+lv*.02, tz2=-.23
    const h1=[0,1.22,1.40,1.58][lv],h2=[0,1.5,1.74,2.02][lv]
    for(const [cx,cz,top] of [[tx,tz,h1],[tx2,tz2,h2]]) {
      b.post(steel,cx,top+.014,cz,.202,.066,12)
      b.post(copper,cx,top+.067,cz,.098,.064,10)
      for(let i=0;i<lv+1;i++) b.post(i%2?ivory:brass,cx,.746+(top-.87)*i/lv,cz,.194,.036,12)
      b.post(tin,cx-.091,(top+.626)*.5,cz+.161,.018,top-.624,6)
    }
    b.tube(copper,[[tx2,h2+.067,tz2],[tx2,h2+.248,tz2],[tx-.012,h2+.205,tz],[tx,h1+.06,tz]],.042,12,7)
    b.tube(dark,[[x,y+h+.03,z],[x-.03,y+h+.121,z-.06],[tx-.189,h1-.134,tz],[tx-.12,h1-.136,tz]],.031,8,6)
    b.tube(blue,[[tx,.669,tz+.128],[-.477,.643,.39],[-.437,.616,.584],[-.186,.558,.598]],.042,9)
    for(let i=0;i<3;i++) b.box(iron,.484,.621+i*.074,.126,.172,.029,.033)
  } else {
    const tx=.22,tz=lv===3?-.2:-.18
    const htop=[0,1.645,2.075,2.575][lv]
    // Collection lip and exterior copper cooling coil.
    const rim=[0,.30,.31,.33][lv]
    b.post(blue,tx,htop+.013,tz,rim-.007,.016,20)
    b.post(0x65c3cd,tx,htop+.024,tz,rim-.014,.011,20)
    b.ring(tin,tx,htop+.032,tz,rim,.022,'y',20)
    if(lv===1) dial(b,.20,1,.205,.081)
    if(lv===2) {
      dial(b,.10,1.46,.246,.073)
      dial(b,.29,1.42,.246,.073)
    }
    if(lv===3) {
      dial(b,.06,1.70,.239,.073)
      dial(b,.26,1.70,.239,.073)
      dial(b,.16,1.50,.239,.073)
    }
    b.tube(copper,[[x,y+h+.036,z],[x,y+h+.113,z-.044],[.635,y+h+.113,.131],[.482,1.11,.04],[.387,1.08,-.025]],.031)
    const pts=[]
    for(let j=0;j<=32;j++) {
      const a=j*TAU*(lv===1?2:3)/32
      pts.push([tx+.345*Math.cos(a),(lv===1?.645:.847)+j*(lv===1?.012:.016),tz+.345*Math.sin(a)])
    }
    b.tube(copper,pts,.022,40,5)
    b.rod(brass,[.294,.742,.383],[.294,.662,.383],.037)
    const jet=part('flow',[.294,.661,.383])
    jet.post(0x7be6f4,.294,.583,.383,.013,.164,6)
    b.tube(steel,[[-.207,.752,.71],[-.207,.806,.762],[-.325,.806,.77],[-.415,.806,.753]],.029,6)
  }
}
function planter(b,lv,part) {
  for(const s of sides) {
    b.box(iron,s*.51,.774,.6,.068,.432,.042)
    b.box(tin,s*.51,.877,.627,.047,.048,.018)
    b.rod(blue,[-.54,.998,s*.495],[.54,.998,s*.495],.024)
    for(let i=0;i<3;i++) b.rod(brass,[-.35+i*.35,.999,s*.495],[-.35+i*.35,1.045,s*.419],.019,5)
  }
  b.tube(blue,[[-.37,.38,.817],[-.442,.503,.695],[-.497,.911,.691],[-.503,1,.493]],.03,9)
  // Curled leaves have a centre ridge and bent tips, rooted at soil height.
  const crop=part('growth',[0,.97,0])
  const count=lv===1?6:lv===2?9:12
  for(let i=0;i<count;i++) {
    const cols=lv===3?4:3,x=(i%cols-(cols-1)*.5)*(lv===3?.28:.348),z=(Math.floor(i/cols)-(count/cols-1)*.5)*(lv===1?.493:.309)
    for(let j=0;j<5;j++) {
      const a=j*2.4+i*1.73, len=.115+.041*((j+i)%3),width=.052+j*.004
      const h=.146+.054*lv+.051*Math.sin(a*3)
      const points=[0,0,0,-width,h*.64,len*.42,0,h*.82,len*.45,width,h*.64,len*.42,0,h,len]
      const g=new T.BufferGeometry()
      g.setAttribute('position',new T.Float32BufferAttribute(points,3))
      g.setIndex([0,2,1,0,3,2,1,2,4,2,3,4,0,1,2,0,2,3,1,4,2,2,4,3])
      const leaf=g.toNonIndexed()
      leaf.computeVertexNormals()
      leaf.rotateY(a)
      crop.add(leaf,[0x5caa46,0x90b83d,0x27764b,0x67af55,0x36844a][(i+j)%5],x,.973,z)
    }
    if(i%2===0) crop.ball(i%4?0xe8bf44:0xe97734,x+.036,1.145,z+.067,.045,.058,.041,6)
  }
}
function net(b,lv,part) {
  // Catenary head rope, diamond mesh and a landing basket.
  for(let i=-6;i<=6;i++) for(const s of sides) {
    const a=Math.max(0,-.51-i*.162),d=Math.min(.68,.51-i*.162)
    if(d-a<.05) continue
    const x0=s*(i*.162+a), x1=s*(i*.162+d)
    b.rod(0xccac79,[x0,.522+a*1.31,-.012],[x1,.522+d*1.31,-.012],.009,4)
  }
  b.tube(straw,[[-.63,1.55,-.16],[0,1.448,-.085],[.613,1.611,-.174]],.027)
  for(let i=0;i<2;i++) {
    const x=i?.59:-.59
    b.rod(oak,[x,.414,.469],[x,1.265,-.181],.042,6)
    b.rod(straw,[x,1.177,-.154],[x,1.24,-.171],.095,8)
  }
  const x=-.168,z=.413
  for(let i=0;i<3;i++) b.box(i%2?oak:teak,x,.435+i*.083,z+.182,.714,.062,.05)
  for (const s of sides) {
    b.box(teak,x+s*.33,.521,z,.054,.247,.338)
    b.box(steel,x+s*.266,.51,z+.216,.035,.239,.012)
  }
  const haul=part('stock',[x,.546,z])
  for(let i=0;i<lv+1;i++) {
    const y=.63+i*.059
    haul.ball(i%2?mint:0x84becc,x,y,z,.223,.072,.061)
    haul.rod(blue,[x+.163,y,z],[x+.282,y+.035,z],.026,4,.071)
    haul.ball(iron,x-.142,y+.016,z+.058,.016,.016,.008,5)
  }
}
function salt(b,lv,part) {
  const top=1.5+(lv-1)*.22
  for(const x of [-.52,.52]) {
    b.tube(straw,[[x,top-.05,.011],[x,top-.236,.138],[x,.665,.452]],.016,6,4)
    b.box(steel,x,.45,.48,.12,.142,.128)
  }
  const cy=lv>=2?.534+(top-.4)*.46:.75
  for(const s of sides) {
    b.box(0xb0814d,s*.537,cy,.146,.054,.116,.572)
    b.box(oak,0,cy,.146+s*.275,1.116,.119,.058)
    b.rod(teak,[s*.53,.517,.17],[s*.53,cy-.031,.28],.031,5)
  }
  b.box(0x9dc9bc,0,cy,.144,1.02,.032,.49)
  b.tube(copper,[[-.36,.39,.802],[-.435,.529,.577],[-.447,cy+.097,.488],[-.375,cy+.133,.327]],.022,8)
  const rack=part('growth',[0,cy+.014,.145])
  for(let i=0;i<19;i++) {
    const x=Math.sin(i*7.49)*.414,z=.147+.157*Math.cos(i*2.21)
    rack.box(i%3?0xf7f3e8:0xdbeaf1,x,cy+.041,z,.104,.062+i%4*.032,.108,i*.34,i*.51,.25)
  }
}
function farm(b,lv,part) {
  for(const s of sides) {
    for(let i=-3;i<=3;i++) {
      b.rod(0x8aaba6,[i*.152,.738,s*.552],[i*.152,1.167,s*.552],.01,4)
      b.rod(0x8aaba6,[s*.552,.738,i*.152],[s*.552,1.167,i*.152],.01,4)
    }
    b.tube(straw,[[s*.598,1.385,-.564],[s*.598,1.25,0],[s*.598,1.385,.565]],.017,7,5)
  }
  b.tube(blue,[[-.37,.36,.803],[-.42,.633,.696],[-.371,1.317,.655],[-.335,1.341,.428],[-.331,1.044,.363]],.027,11)
  const flow=part('flow',[-.33,1.055,.36])
  for(let i=0;i<4;i++) flow.ball(0xb3f5f6,-.327+.047*Math.cos(i*4),1.061+i*.05,.361+.057*Math.sin(i*4),.021,.031,.021,5)
  lifeRing(b,.281,.999,.666,.131)
}
function chest(b,lv) {
  const x=[0,.52,.58,.63][lv],d=[0,.41,.45,.48][lv],top=[0,1.01,1.19,1.35][lv]
  for(const s of sides) {
    b.box(copper,x*s*.635,top-.025,0,.067,.069,d*1.974)
    for(const t of sides) {
      b.box(tin,x*s*.635,top-.174,d*t*1.037,.064,.27,.029)
      b.box(brass,x*s*.635,top-.213,d*t*1.067,.088,.115,.05)
    }
    b.tube(straw,[[s*x,.756,-.135],[s*(x+.098),.743,-.094],[s*(x+.099),.651,.067],[s*x,.756,.134]],.025,9,6)
    for(let j=0;j<lv+1;j++) b.box(0x728896,x*s*.998,.605+j*.089,0,.044,.027,d*1.427)
  }
  b.box(straw,0,top+.027,0,.442,.024,.249)
  for(let i=0;i<3;i++) b.box(teak,-.157+i*.122,top+.044,0,.05,.012,.166)
  b.ring(brass,0,top-.273,d+.103,.06,.016)
}

function dynamo(b,lv,pedal,part) {
  if(pedal) {
    for(const x of [-.38,.40]) {
      const y=x<0?.76:.67
      for(const s of sides) b.rod(steel,[x,.356,s*.195],[x,y,s*.068],.022)
      b.rod(brass,[x,y,-.154],[x,y,.154],.036,8)
    }
    b.tube(iron,[[-.364,.754,.109],[-.239,.593,.33],[.13,.53,.472],[.346,.491,.438]],.022)
    b.box(steel,-.373,.537,.484,.498,.294,.219)
    b.box(iron,-.373,.678,.484,.526,.051,.236)
    for(let k=0;k<lv+3;k++) b.box(tin,-.569+k*.391/(lv+2),.537,.595,.028,.21,.019)
    for(const s of sides) b.post(s===1?red:dark,-.373+s*.173,.717,.485,.034,.055,8)
  } else {
    const tx=lv===1?-.26:-.28,top=[0,1.62,1.85,2.08][lv]
    for(const s of sides) {
      b.post(brass,tx+s*.244,top*.5+.371,.239,.027,top-.653,8)
      b.post(tin,tx+s*.244,top,.239,.046,.07,8)
    }
    b.tube(copper,[[tx+.246,top,.218],[.16,top-.064,.32],[.245,1.14,.314],[.496,.782,.288]],.031)
    for(let j=0;j<5;j++) b.post(j%2?steel:ivory,.511,.797+j*.056,.343,.063,.044,8)
    b.rod(copper,[.511,.655,.343],[.511,1.097,.343],.031)
    b.box(dark,.535,.547,.549,.321,.245,.169)
    dial(b,.529,.551,.658,.106)
  }
  const x=pedal?-.373:.025, y=pedal?.542:.534, z=pedal?.625:.714
  b.box(iron,x,y,z,.276,.129,.046)
  const charge=part('charge',[x-.115,y,z+.025])
  charge.box(0x52d59c,x,y,z+.026,.23,.074,.018)
}
function mast(b,lv,radar) {
  const cx=radar?.26:0,top=radar?1.537:2.177
  for(const s of sides) for(const z of [-.54,.545]) {
    const x=.536*s
    b.rod(steel,[x,.386,z],[cx,top,0],.014,5)
    b.rod(tin,[x,.383,z],[x+(cx-x)*.127,.389+.127*(top-.389),z*.873],.029,5)
    b.post(dark,x,.371,z,.074,.097,6)
  }
  if (radar) {
    b.post(steel,cx,1.486,0,.122,.116,10)
    b.tube(iron,[[.307,1.587,.052],[.39,1.175,.126],[.19,.862,.188],[-.19,.737,.073]],.029)
    b.box(steel,-.173,.588,.448,.521,.417,.269)
    b.box(iron,-.173,.596,.599,.451,.342,.07)
    b.ring(tin,-.184,.604,.648,.137,.013)
    b.rod(mint,[-.186,.603,.653],[-.126,.674,.655],.012)
    for(let j=0;j<lv;j++) b.box(sun,.014,.514+j*.052,.643,.025,.023,.016)
  } else {
    b.post(copper,0,1.468,0,.057,2.153,8)
    for(let i=0;i<lv+3;i++) b.post(i%2?ivory:copper,0,1.88+i*.068,0,.114,.049,9)
    b.post(brass,0,2.548,0,.049,.443,8,.006)
    b.tube(copper,[[0,1.238,0],[.262,.975,.328],[.336,.476,.515],[.352,.38,.761]],.032)
    for(const s of sides) b.rod(steel,[s*.347,.377,.36],[-s*.285,1.03,.262],.023)
  }
}
function bench(b,lv,oxygen,part) {
  if(oxygen) {
    b.tube(0x237783,[[.377,1.094,.216],[.506,1.388,.295],[.654,1.281,.382],[.692,.57,.479],[.255,.511,.667]],.028,12)
    const bottle=part('stock',[-.5,.437,.59])
    b.box(steel,-.363,.425,.603,.632,.109,.179)
    for(let j=0;j<lv;j++) {
      const x=-.563+j*.194
      bottle.post(0xe4eee1,x,.635,.609,.076,.359,9)
      bottle.post(blue,x,.799,.609,.078,.106,9,.038)
      bottle.post(brass,x,.871,.609,.032,.054,7)
      bottle.post(0x1c8492,x,.56,.609,.079,.046,9)
    }
  } else {
    const top=.80+.04*lv
    b.box(steel,-.082,.582,.168,.801,.343,.448)
    for(let i=0;i<3;i++) {
      b.box(i%2?0x397683:0x2f6069,-.082,.487+i*.104,.41,.761,.091,.035)
      b.box(brass,-.082,.498+i*.104,.442,.235,.021,.041)
    }
    b.box(teak,-.027,top-.028,.401,1.297,.084,.143)
    for(let i=0;i<5;i++) {
      b.rod(tin,[-.53+i*.086,top+.028,.453],[-.53+i*.086,top+.028,.279],.018)
      b.box(i%2?red:sun,-.53+i*.086,top+.028,.43,.048,.045,.107)
    }
    b.tube(dark,[[.094,top-.106,.087],[.312,.703,.482],[.56,.569,.528],[.628,.713,.36],[.549,top,.224]],.024)
    b.box(iron,.178,top-.038,.507,.299,.079,.061)
    for(let j=0;j<lv;j++) b.box(ivory,.115+j*.063,top-.038,.543,.034,.037,.007)
  }
}
function utilities(b,kind,lv) {
  if (kind==='golden_toilet') {
    // Compost can with a sealed brass lid and a feed pipe to the rear of the unit.
    b.post(0x466950,-.485,.569,.382,.148,.428,12,.17)
    b.post(steel,-.485,.797,.382,.186,.056,12)
    b.ring(brass,-.485,.678,.382,.164,.018,'y')
    b.tube(copper,[[-.485,.812,.382],[-.49,.91,.31],[-.411,.849,-.164],[-.15,.614,-.122]],.041)
    for(let i=0;i<lv;i++) b.box(mint,-.537+i*.046,.573,.544,.028,.08,.014)
  } else if(kind==='megaphone') {
    b.tube(iron,[[-.41,1.693,-.17],[-.606,1.428,-.129],[-.558,.739,.064],[-.341,.475,.268],[.129,.568,.303]],.027,12)
    for(let i=0;i<2;i++) {
      b.box(dark,-.431,.569+i*.335,.383,.341,.314,.267)
      b.rod(steel,[-.431,.568+i*.335,.514],[-.431,.568+i*.335,.537],.128,14)
      b.rod(iron,[-.431,.568+i*.335,.537],[-.431,.568+i*.335,.568],.114,14,.055)
      b.ring(i?brass:tin,-.431,.568+i*.335,.54,.117,.012)
    }
    for(let j=0;j<lv;j++) b.box(red,.16+.076*j,.457,.542,.044,.056,.042)
  } else if(kind==='respawn_beacon') {
    const h=[0,1.95,2.12,2.26][lv]
    b.ring(tin,0,h-.35,-.12,.329,.024,'y')
    b.ring(copper,0,h-.14,-.12,.32,.023,'y')
    for(let j=0;j<8;j++) {
      const a=TAU*j/8,x=.32*Math.cos(a),z=-.12+.32*Math.sin(a)
      b.post(steel,x,h-.248,z,.017,.238,5)
      b.rod(steel,[x,h-.35,z],[0,h-.561,-.12],.022,5)
    }
    for (const x of [-.605,.605]) {
      b.post(teak,x,.759,-.52,.041,.816,6)
      lamp(b,x,1.267,-.52,.125)
      b.rod(straw,[x,1.081,-.52],[0,1.28,-.12],.018)
    }
    for(let i=0;i<5;i++) b.box(i%2?red:ivory,-.414+i*.205,.305,.764,.202,.062,.038)
  } else {
    for(let j=0;j<4;j++) {
      const a=j*Math.PI/2+Math.PI/4
      b.post(steel,.867*Math.cos(a),.383,.867*Math.sin(a),.063,.075,6)
    }
  }
}
function breakwater(b,kind,lv) {
  if(kind==='barrel_wall') {
    for (const y of [2.29,2.46]) b.rod(steel,[-1.081,y,.978],[1.081,y,.978],.022,5)
    b.box(dark,0,2.525,.94,2.154,.087,.126)
    for(const s of sides) {
      b.post(iron,1.08*s,2.175,.978,.046,.56,6)
      b.rod(tin,[1.08*s,1.226,1.079],[.65*s,1.904,1.079],.035)
    }
    for(let j=0;j<7;j++) b.box(j%2?straw:iron,-.861+j*.284,1.83,1.096,.191,.151,.042,0,0,-.37)
  } else if (kind==='water_boom') {
    for(const s of sides) {
      b.rod(0xc8682c,[-.889,.007,s*.63],[.889,.007,s*.63],.119,8)
      for(const x of [-.717,-.255,.255,.717]) b.rod(ivory,[x-.053,.007,s*.63],[x+.053,.007,s*.63],.127,8)
      b.rod(straw,[s*.789,.001,-.72],[s*.789,.001,.72],.036)
    }
  } else {
    const wood=kind==='scrap_seawall'
    for(const s of sides) {
      const z=wood?.823:1.112
      b.box(wood?teak:dark,s*1.038,.771,z,.175,1.405,.145)
      for (const y of [.41,.992,1.277]) b.box(wood?straw:tin,s*1.038,y,z,.201,.069,.17)
      b.rod(steel,[s*1.038,.314,z+.101],[s*1.038,.314,z+.143],.054)
    }
    for(let i=0;i<lv;i++) b.box(wood?straw:0xc99435,(i-(lv-1)*.5)*.148,wood?.92:1.245,wood?.63:1.088,.096,.229,.073,0,0,-.28)
  }
}

export function detailParts(kind,lv,io,wall) {
  const b=new Batch(),parts=[b]
  const part=(name,pivot)=>{const sub=new Batch(name,pivot);parts.push(sub);return sub}
  if(wall) breakwater(b,kind,lv)
  else {
    ports(b,kind,io)
    switch(kind) {
      case 'camp_core': cabin(b,lv);break
      case 'dormitory': dorm(b,lv);break
      case 'water_purifier':
      case 'sea_purifier': purifier(b,lv,kind==='sea_purifier',part);break
      case 'crop_planter': planter(b,lv,part);break
      case 'fishing_net': net(b,lv,part);break
      case 'fish_farm': farm(b,lv,part);break
      case 'salt_rack': salt(b,lv,part);break
      case 'storage_chest': chest(b,lv);break
      case 'pedal_generator':
      case 'eel_generator': dynamo(b,lv,kind==='pedal_generator',part);break
      case 'wok_radar':
      case 'lightning_rod': mast(b,lv,kind==='wok_radar');break
      case 'gear_bench':
      case 'puffer_oxygen': bench(b,lv,kind==='puffer_oxygen',part);break
      default: utilities(b,kind,lv)
    }
  }
  return parts.map(p=>p.finish())
}
