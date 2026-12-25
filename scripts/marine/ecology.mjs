// Preview of the three ecology buildings. Rules and prices come from the game's own config; the running
// state below is SIMULATED here at a faster pace. Nothing reaches a save or a server.
import * as T from 'three'
import { BUILDINGS, buildingStockCap } from '../../src/shared/config/buildings.ts'
import { repairEcologyStock, storeEcologyRound, takeCrabStock } from '../../src/shared/sim/ecologyOps.ts'
import { bindEcologyRig, oysterState, spongeState, syncEcologyRig } from '../../src/client/render/ecologyMotion.ts'
import { spongeStep, SPONGE_ROUND_SEC } from '../../src/client/render/spongeRig.ts'
import { crabStep, crabPoint } from '../../src/client/render/crabRig.ts'
import { oysterStep } from '../../src/client/render/oysterRig.ts'

export const ECOLOGY={
  sponge_filter:{
    pace:SPONGE_ROUND_SEC,stock:'淤泥箱',halt:'no_purifier',idle:'旁边没有净水设施',
    info:'浑水经三道滤网流到海绵上，海绵吸满泥后压板下压，泥水从侧管排进淤泥箱，海绵再弹回来。淤泥箱满了就停水升旗。',
    levels:['单块海绵，手轮螺杆压板','三层粗细海绵，配重压杆','双柱轮流工作，带反冲洗回路'],
    steps:{idle:'停水',full:'淤泥箱已满，等人收取',inflow:'浑水流入，海绵积污',press:'压板挤压',drain:'侧管排污',rebound:'海绵回弹'}
  },
  crab_salvage:{
    pace:15,stock:'废料',halt:'no_water',idle:'前面没有水面',
    info:'吊架探到海面上方，吊笼带着螃蟹下潜搜索。捞到东西后提笼回甲板，螃蟹用钳子逐件放进对应的箱子。拖鞋和破杯子只摆在架子上，不算收获。',
    levels:['单绳单滑轮，浮木和聚酯两只箱','双滑轮加磁铁，多一只铜芯箱','更高的吊架，四格旋转分拣盘'],
    steps:{rest:'在甲板上休息',full:'箱子满了，升旗等人取',dive:'入笼下潜',search:'水下搜索',haul:'提笼回甲板',sort:'蟹钳分拣废料'}
  },
  oyster_farm:{
    pace:5,stock:'珍珠',halt:'no_water',idle:'前面没有水面',
    info:'吊篮随浪摆动。长成一颗，对应的牡蛎就开壳露珠；下一只的壳缝随进度慢慢变大。收取后珍珠跳进首饰盒，壳再合上。',
    levels:['一层三只','两层六只，下层贴近海面','加一座玻璃罩，罩里的黑唇牡蛎一次结两颗'],
    steps:{idle:'停养',grow:'吊篮随浪，珍珠生长',ripe:'成熟开壳，珍珠显露',full:'全部成熟，升旗等人采',collect:'采收入盒，牡蛎合壳'}
  }
}

/** A piece of deck and a clear block of sea, because two of the buildings work beyond the edge. */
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

export class EcologyPreview{
  id=null
  constructor(){this.point=new T.Vector3()}
  /** Fresh simulated building of one kind. */
  begin(id){
    this.id=id
    this.rig=null
    this.halted=false
    this.building={uid:'preview',kind:id,gx:0,gz:0,level:1,rotation:0,progressSec:0,readyQty:id==='oyster_farm'?1:3,hp:1,maxHp:1}
    if(id==='crab_salvage') Object.assign(this.building,{crabStock:[2,1,0,0],crabTrips:2})
    this.signals={halt:null,yaw:0,clean:.4,swell:0}
  }
  /** Called with a freshly cloned model; the state carries over between levels. */
  attach(root,level){
    const b=this.building
    b.level=level
    b.progressSec=0
    repairEcologyStock(b,b)
    this.rig=bindEcologyRig(this.id,root)
    this.sea=this.id==='sponge_filter'?null:surroundings(this.id)
    if(this.sea) root.add(this.sea.group)
    this.tick(0)
  }
  get cap(){return buildingStockCap(this.id,this.building.level)}
  faces(root){let n=0;root.traverse(o=>{if(o.isMesh && !this.inSea(o)) n+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3});return n}
  /** Size of the model itself, without the piece of deck and sea. */
  size(root){this.sea?.group.removeFromParent();const v=new T.Box3().setFromObject(root,true).getSize(new T.Vector3());if(this.sea) root.add(this.sea.group);return v}
  inSea(o){for(;o;o=o.parent) if(o===this.sea?.group) return true;return false}
  /** One finished round, with the game's own odds and limits. */
  finish(){
    storeEcologyRound(this.building,Math.random)
    this.building.progressSec=0
  }
  step(){
    const {id,rig,building:b,signals:s}=this
    if(this.halted) return ECOLOGY[id].idle
    return ECOLOGY[id].steps[rig.sponge?spongeStep(rig.sponge,spongeState(b,s)):rig.crab?crabStep(rig.crab):oysterStep(rig.oyster,oysterState(b,s))]
  }
  /** Facts that change while the preview runs. */
  gauge(){return this.building.readyQty+' / '+this.cap}
  controls(){
    const {id,building:b,signals:s}=this, on=v=>`aria-pressed="${!!v}"`
    const button=(what,label,state)=>`<button data-sim="${what}" ${state===undefined?'':on(state)}>模拟：${label}</button>`
    const own=id==='sponge_filter'?button('fill','淤泥箱装满')+button('clear','收取聚酯')
      :id==='crab_salvage'?button('round','捞到废料')+button('gift','带回纪念品')+button('fill','箱子装满')+button('clear','收取废料')
      :button('round','长成一颗')+button('fill','全部成熟')+button('clear','收取珍珠')+button('swell','大浪',s.swell)
    return own+button('halt',ECOLOGY[id].idle,this.halted)+button('worn','耐久过低',b.hp<1)
  }
  click(what){
    const b=this.building
    if(!this.rig) return
    if(what==='worn') b.hp=b.hp<1?1:.3
    if(what==='halt') this.halted=!this.halted
    if(what==='swell') this.signals.swell=this.signals.swell?0:1
    if(what==='round') this.finish()
    if(what==='gift') b.crabTrips=(Math.floor((b.crabTrips??0)/4)+1)*4
    if(what==='fill') while(b.readyQty<this.cap) this.finish()
    if(what==='clear') {if(this.id==='crab_salvage') takeCrabStock(b);else b.readyQty=0;b.progressSec=0}
  }
  tick(dt){
    const {id,rig:r,building:b,signals:s}=this
    if(!r) return
    s.halt=this.halted?ECOLOGY[id].halt:b.readyQty>=this.cap?'full':null
    const interval=BUILDINGS[id].levels[b.level].productionIntervalSec
    // A trip lasts seconds here, so the next one waits until the crab has sorted everything.
    if(!s.halt && !r.crab?.returning) b.progressSec+=dt*interval/ECOLOGY[id].pace
    if(b.progressSec>=interval) this.finish()
    if(!s.halt) s.clean=(s.clean+dt/12)%1
    syncEcologyRig(r,b,s,dt)
    if(!this.sea) return
    const clock=(r.crab??r.oyster).clock
    const wave=s.swell*.045+.012, at=this.sea.face.geometry.attributes.position
    for(let i=0;i<at.count;i++) at.setZ(i,Math.sin(at.getX(i)*5+clock*2.1)*wave+Math.sin(at.getY(i)*4-clock*1.6)*wave*.7)
    at.needsUpdate=true
    if(r.crab?.splash) {const ring=this.sea.rings.reduce((a,b)=>a.age>b.age?a:b);ring.age=0;crabPoint(r.crab,this.point);ring.mesh.position.set(0,this.point.y+.03,this.point.z)}
    for(const ring of this.sea.rings){
      ring.age+=dt
      ring.mesh.visible=ring.age<1.1
      if(!ring.mesh.visible) continue
      ring.mesh.scale.setScalar(.18+ring.age*.28)
      ring.mesh.material.opacity=.8*Math.max(0,1-ring.age/1.1)
    }
  }
}
