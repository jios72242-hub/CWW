// Gallery-only samples: the game has no such buildings, so there is no price, footprint or rule behind them.
// Every state below is SIMULATED here. Nothing reaches a save or a server.
import * as T from 'three'
import { bindSpongeRig, syncSpongeRig, spongeStep } from '../../src/client/render/spongeRig.ts'
import { bindCrabRig, syncCrabRig, crabStep, crabPoint } from '../../src/client/render/crabRig.ts'
import { bindOysterRig, syncOysterRig, oysterStep } from '../../src/client/render/oysterRig.ts'

export const SAMPLES={
  sponge_filter:{
    name:'海绵生物过滤器',role:'样品，还不能在游戏里建造。给净水前的浑水做预过滤。',
    info:'浑水经三道滤网流到海绵上，海绵吸满泥后压板下压，泥水从侧管排进沉淀箱，海绵再弹回来。沉淀箱满了就停水升旗。',
    levels:['单块海绵，手轮螺杆压板','三层粗细海绵，配重压杆','双柱轮流工作，带反冲洗回路'],
    steps:{idle:'停水',full:'沉淀箱已满，等人清淤',inflow:'浑水流入，海绵积污',press:'压板挤压',drain:'侧管排污',rebound:'海绵回弹'}
  },
  crab_salvage:{
    name:'螃蟹海底拾荒站',role:'样品，还不能在游戏里建造。螃蟹坐吊笼下海，把废料带回来分类。',
    info:'吊架探到海面上方，吊笼带着螃蟹下潜搜索。捞到东西后提笼回甲板，螃蟹用钳子逐件放进对应的箱子。拖鞋和破杯子只摆在架子上，不算收获。',
    levels:['单绳单滑轮，两只分类箱','双滑轮加磁铁，三只分类箱','更高的吊架，四格旋转分拣盘'],
    steps:{rest:'在甲板上休息',full:'箱子全满，升旗等人取',dive:'入笼下潜',search:'水下搜索',haul:'提笼回甲板',sort:'蟹钳分拣废料'}
  },
  oyster_farm:{
    name:'牡蛎珍珠养殖架',role:'样品，还不能在游戏里建造。牡蛎挂在海面上慢慢养珍珠。',
    info:'吊篮随浪摆动。长成一颗，对应的牡蛎就开壳露珠；下一只的壳缝随进度慢慢变大。采收后珍珠跳进首饰盒，壳再合上。',
    levels:['一层三只','两层六只，下层贴近海面','加一座玻璃罩，养黑唇牡蛎和彩珠'],
    steps:{idle:'停养',grow:'吊篮随浪，珍珠生长',ripe:'成熟开壳，珍珠显露',full:'全部成熟，升旗等人采',collect:'采收入盒，牡蛎合壳'}
  }
}
const BIN_CAP=4, TRIP_SEC=15, PEARL_SEC=5
const rand=(()=>{let n=7;return m=>(n=(n*73+41)%997)%m})()

/** A piece of deck and a clear block of sea, because two of the samples work beyond the edge. */
function surroundings(id){
  const g=new T.Group(), deep=id==='crab_salvage'
  const wood=[0x9c6238,0x8d5731,0xa86d40].map(color=>new T.MeshStandardMaterial({color,roughness:.85}))
  const add=(size,at,mat)=>{const m=new T.Mesh(new T.BoxGeometry(...size),mat);m.position.set(...at);m.castShadow=m.receiveShadow=!mat.transparent;g.add(m);return m}
  for(let i=0;i<8;i++) add([1.9,.10,.295],[0,.15,-.83+i*.302],wood[i%3])
  const bottom=deep?-1.12:-.62
  for(const x of [-.8,.8]) for(const z of [-.8,1.25]) add([.15,.10-bottom,.15],[x,(bottom+.10)/2,z],wood[1])
  for(const z of [-.8,1.25]) add([1.86,.10,.12],[0,.05,z],wood[1])
  const sea=new T.MeshStandardMaterial({color:0x2aa3ad,roughness:.2,transparent:true,opacity:.30,depthWrite:false})
  const top=new T.MeshStandardMaterial({color:0x7fe0df,roughness:.15,transparent:true,opacity:.34,depthWrite:false})
  const [x0,x1]=deep?[-.62,.62]:[-.95,.95], z0=1.44, z1=2.42
  const block=add([x1-x0,-.255-bottom,z1-z0],[(x0+x1)/2,(bottom-.255)/2,(z0+z1)/2],sea)
  block.renderOrder=3
  const face=new T.Mesh(new T.PlaneGeometry(x1-x0,z1-z0,10,8),top)
  face.rotation.x=-Math.PI/2
  face.position.set((x0+x1)/2,-.25,(z0+z1)/2)
  face.renderOrder=4
  g.add(face)
  const rings=Array.from({length:3},()=>{
    const m=new T.Mesh(new T.RingGeometry(.86,1,28),new T.MeshBasicMaterial({color:0xf0fffd,transparent:true,depthWrite:false}))
    m.rotation.x=-Math.PI/2
    m.visible=false
    m.renderOrder=5
    g.add(m)
    m.scale.setScalar(.2)
    return {mesh:m,age:9}
  })
  return {group:g,face,rings}
}

export class SamplePreview{
  id=null
  constructor(){this.point=new T.Vector3()}
  /** Fresh simulated state for one sample. */
  begin(id){
    this.id=id
    this.rig=null
    this.state={
      sponge_filter:{built:true,working:true,hp:1,sediment:.3,clean:.4},
      crab_salvage:{built:true,working:true,hp:1,progress:.2,bins:[1,0,1,0],binCap:BIN_CAP,souvenirs:0},
      oyster_farm:{built:true,working:true,hp:1,ready:1,progress:.5,swell:0}
    }[id]
    this.trips=0
    this.last=0
  }
  /** Called with a freshly cloned model; the state carries over between levels. */
  attach(root,level){
    this.level=level
    this.rig=({sponge_filter:bindSpongeRig,crab_salvage:bindCrabRig,oyster_farm:bindOysterRig})[this.id](root)
    this.sea=this.id==='sponge_filter'?null:surroundings(this.id)
    if(this.sea) root.add(this.sea.group)
    if(this.id==='oyster_farm') this.state.ready=Math.min(this.state.ready,this.rig.shells.length)
    this.tick(0)
  }
  faces(root){let n=0;root.traverse(o=>{if(o.isMesh && !this.inSea(o)) n+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3});return n}
  /** Size of the model itself, without the piece of deck and sea. */
  size(root){this.sea?.group.removeFromParent();const v=new T.Box3().setFromObject(root,true).getSize(new T.Vector3());if(this.sea) root.add(this.sea.group);return v}
  inSea(o){for(;o;o=o.parent) if(o===this.sea?.group) return true;return false}
  /** Another load of scrap: as many pieces as the level, only where a bin has room. */
  deliver(){
    const s=this.state,n=this.rig.bins.length
    for(let i=0;i<this.level;i++){
      const open=s.bins.slice(0,n).concat(Array(Math.max(0,n-s.bins.length)).fill(0)).map((q,k)=>q<BIN_CAP?k:-1).filter(k=>k>=0)
      if(!open.length) break
      const k=open[rand(open.length)]
      s.bins[k]=(s.bins[k]??0)+1
    }
    if(++this.trips%3===0) s.souvenirs=Math.min(2,s.souvenirs+1)
    s.progress=0
  }
  step(){
    const {id,rig,state}=this
    return SAMPLES[id].steps[id==='sponge_filter'?spongeStep(rig,state):id==='crab_salvage'?crabStep(rig):oysterStep(rig,state)]
  }
  /** Facts that change while the sample runs. */
  gauge(){
    const {id,rig,state:s}=this
    if(id==='sponge_filter') return ['沉淀箱',Math.round(s.sediment*100)+'%']
    if(id==='crab_salvage') return ['废料',s.bins.slice(0,rig.bins.length).reduce((a,b)=>a+(b??0),0)+' / '+rig.bins.length*BIN_CAP]
    return ['成熟',s.ready+' / '+rig.shells.length]
  }
  controls(){
    const {id,state:s}=this, on=v=>`aria-pressed="${!!v}"`
    const worn=`<button data-sim="worn" ${on(s.hp<1)}>模拟：耐久过低</button>`
    if(id==='sponge_filter') return `<button data-sim="work" ${on(s.working)}>模拟：供浑水</button><button data-sim="mud">模拟：沉淀箱装满</button><button data-sim="clear">模拟：清淤取水</button>`+worn
    if(id==='crab_salvage') return `<button data-sim="haul">模拟：捞到废料</button><button data-sim="gift">模拟：捞到纪念品</button><button data-sim="fill">模拟：箱子全满</button><button data-sim="clear">模拟：取走废料</button>`+worn
    return `<button data-sim="ripe">模拟：长成一颗</button><button data-sim="fill">模拟：全部成熟</button><button data-sim="clear">模拟：采收</button><button data-sim="swell" ${on(s.swell)}>模拟：大浪</button>`+worn
  }
  click(what){
    const s=this.state,r=this.rig
    if(!r) return
    if(what==='worn') s.hp=s.hp<1?1:.3
    if(what==='work') s.working=!s.working
    if(what==='mud') s.sediment=1
    if(what==='swell') s.swell=s.swell?0:1
    if(what==='haul') this.deliver()
    if(what==='gift') {s.souvenirs=s.souvenirs>=2?1:s.souvenirs+1;s.progress=0}
    if(what==='ripe') {s.ready=Math.min(r.shells.length,s.ready+1);s.progress=0}
    if(what==='fill') {if(r.bins) s.bins=r.bins.map(()=>BIN_CAP);else s.ready=r.shells.length}
    if(what==='clear') {
      if(r.columns) s.sediment=s.clean=0
      else if(r.bins) {s.bins=r.bins.map(()=>0);s.progress=0}
      else {s.ready=0;s.progress=0}
    }
  }
  tick(dt){
    const {id,rig:r,state:s}=this
    if(!r) return
    if(id==='sponge_filter'){
      syncSpongeRig(r,s,dt)
      // One squeeze adds a tenth to the box and to the glass.
      const pressed=r.columns.reduce((n,c)=>n+(c.at>.77?1:0),0)
      if(dt && pressed>this.last) {s.sediment=Math.min(1,Math.round(s.sediment*10+1)/10);s.clean=Math.min(1,s.clean+.1)}
      this.last=pressed
    } else if(id==='crab_salvage'){
      if(!r.returning && r.notices.raised<.5) s.progress+=dt/TRIP_SEC
      if(s.progress>=1) this.deliver()
      syncCrabRig(r,s,dt)
    } else {
      if(s.ready<r.shells.length) s.progress+=dt/PEARL_SEC
      if(s.progress>=1) {s.progress=0;s.ready++}
      syncOysterRig(r,s,dt)
    }
    if(!this.sea) return
    const wave=(s.swell??0)*.045+.012, at=this.sea.face.geometry.attributes.position
    for(let i=0;i<at.count;i++) at.setZ(i,Math.sin(at.getX(i)*5+r.clock*2.1)*wave+Math.sin(at.getY(i)*4-r.clock*1.6)*wave*.7)
    at.needsUpdate=true
    if(r.splash) {const ring=this.sea.rings.reduce((a,b)=>a.age>b.age?a:b);ring.age=0;crabPoint(r,this.point);ring.mesh.position.set(0,this.point.y+.03,this.point.z)}
    for(const ring of this.sea.rings){
      ring.age+=dt
      ring.mesh.visible=ring.age<1.1
      if(!ring.mesh.visible) continue
      ring.mesh.scale.setScalar(.18+ring.age*.28)
      ring.mesh.material.opacity=.8*Math.max(0,1-ring.age/1.1)
    }
  }
}
