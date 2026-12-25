// Gallery-only samples: cuttlefish smoke station, anglerfish lure, algae fuel station, shark patrol.
// The game has no such buildings, so there is no price, output or rule behind them. Every state below is
// SIMULATED here. Nothing reaches a save or a server.
import * as T from 'three'
import { bindAlgaeRig, syncAlgaeRig } from '../../src/client/render/algaeRig.ts'
import { ANGLER_BEATS, bindAnglerRig, syncAnglerRig } from '../../src/client/render/anglerRig.ts'
import { bindInkRig, INK_BEATS, syncInkRig } from '../../src/client/render/inkRig.ts'
import { bindSharkRig, syncSharkRig } from '../../src/client/render/sharkRig.ts'

export const HUNT={
  ink_smoker:{
    name:'墨鱼烟幕站',stock:'烟幕弹',role:'样品，还不能在游戏里建造。出海前装好烟幕弹，被追时放掉。',
    info:'墨鱼把墨挤进玻璃瓶，塞上瓶塞，用长触手拎到架上。每装好一发，喷口试喷一小口。架子满了就停手。',
    levels:['一个喷口，架上放一发','两个墨罐，架上放两发','三个喷口，烟更大更久']
  },
  angler_lure:{
    name:'鮟鱇鱼诱捕器',stock:'鱼舱',role:'样品，还不能在游戏里建造。只在夜里开工，用灯引来荧光鱼。',
    info:'灯垂到海面上引鱼，再往回一甩，鱼跟着跳进嘴里。侧面的舷窗越亮，舱里越满。天亮后灯灭，它闭眼睡觉。',
    levels:['一盏诱灯，靠嘴接','多一只吊笼','第二盏灯，两边轮流引']
  },
  algae_fuel:{
    name:'海藻燃料站',stock:'满油桶',role:'样品，还不能在游戏里建造。把海草炼成藻油，给小艇冲刺用。',
    info:'海草从料斗进藻管，滤轮把藻捞起送去压榨，油一滴滴落进桶里，桶上的油标跟着升。全部灌满或没有海草就停轮。',
    levels:['四根藻管，一只油桶','五根藻管，两只油桶','六根藻管，三只油桶']
  },
  shark_patrol:{
    name:'鲨鱼巡防站',stock:'生鱼',role:'样品，还不能在游戏里建造。喂饱自家鲨鱼，让它绕筏巡逻。',
    info:'铃一响，鱼饵放下，戴黄项圈的鲨鱼跃起吃掉，出栏巡一圈再回来。每出去一趟吃一条鱼，没有鱼就留在栏里。',
    levels:['一头鲨鱼，浮筒绳拦门','加一道落闸','第二头鲨鱼和警示灯，两边轮流巡']
  }
}
/** Seconds one round takes here. The game has no figure for it yet. */
const PACE={ink_smoker:9,angler_lure:7.6,algae_fuel:8}
const RIGS={
  ink_smoker:[bindInkRig,syncInkRig],
  angler_lure:[bindAnglerRig,syncAnglerRig],
  algae_fuel:[bindAlgaeRig,syncAlgaeRig],
  shark_patrol:[bindSharkRig,syncSharkRig]
}
const FULL_BOX=4

/** The edge of the raft and the water in front of it, for the two samples that work beyond the deck. */
function surroundings(id,level){
  const g=new T.Group()
  const wood=[0x9c6238,0x8d5731,0xa86d40].map(color=>new T.MeshStandardMaterial({color,roughness:.85}))
  for(let i=0;i<9;i++){
    const plank=new T.Mesh(new T.BoxGeometry(2.96,.10,.32),wood[i%3])
    plank.position.set(0,.215,-1.32+i*.33)
    plank.castShadow=plank.receiveShadow=true
    g.add(plank)
  }
  // Sharks swim a wide round, to one side with one shark and to both with two.
  const shark=id==='shark_patrol'
  const x1=shark?4.9:1.48, x0=shark && level<3?-1.6:-x1, z1=shark?7.9:3.1, z0=1.5
  const face=new T.Mesh(
    new T.PlaneGeometry(x1-x0,z1-z0,24,18),
    new T.MeshStandardMaterial({color:0x4fb9bd,roughness:.2,transparent:true,opacity:.42,depthWrite:false})
  )
  face.rotation.x=-Math.PI/2
  face.position.set((x0+x1)/2,-.25,(z0+z1)/2)
  face.renderOrder=3
  g.add(face)
  return {group:g,face}
}

export class HuntPreview{
  id=null
  /** Fresh simulated state for one sample. */
  begin(id){
    this.id=id
    this.rig=null
    this.halted=false
    this.clock=0
    this.state={built:true,working:true,hp:1,progress:.1,ready:0,stock:.2,feed:1,food:FULL_BOX}
  }
  /** Called with a freshly cloned model; the state carries over between levels. */
  attach(root,level){
    this.level=level
    this.rig=RIGS[this.id][0](root)
    this.sea=['angler_lure','shark_patrol'].includes(this.id)?surroundings(this.id,level):null
    this.state.ready=Math.min(this.state.ready,this.cap)
    this.fed=0
    this.tick(0)
  }
  /** What is drawn at rest: smoke, splashes and jumping fish come and go. */
  faces(root){
    let n=0
    root.traverseVisible(o=>{if(o.isMesh) n+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3})
    return n
  }
  /** Size of the model. The water joins only after it was measured, so that it does not shrink the picture. */
  size(root){
    const v=new T.Box3().setFromObject(root,true).getSize(new T.Vector3())
    if(this.sea) root.add(this.sea.group)
    return v
  }
  /** Flasks on the rack or cans under the taps. */
  get cap(){return this.id==='ink_smoker'?this.rig.slots.length:this.id==='algae_fuel'?this.rig.cans.length:0}
  step(){
    const {id,rig:r,state:s}=this, p=s.progress
    if(id==='ink_smoker'){
      if(s.ready && r.age<2.4) return '试喷一小口'
      if(s.ready>=this.cap) return '架子满了，停手'
      if(!s.working) return '没有墨料，歇着'
      const B=INK_BEATS
      return p<B.fill?'回到龙头':p<B.full?'灌墨':p<B.cork?'塞上瓶塞':p<B.down?'触手拎到架上':'挂好'
    }
    if(id==='angler_lure'){
      if(!s.working) return this.halted?'天亮了，睡觉':'鱼舱满了，睡觉'
      const B=ANGLER_BEATS
      return p<B.rise?'灯引荧光鱼':p<B.bite?'灯往回甩，鱼跟着跳':p<B.gulp?'合嘴，嚼':'灯放回海面'
    }
    if(id==='algae_fuel') return s.ready>=this.cap?'全部灌满，停轮':s.working?'压榨，灌第 '+(s.ready+1)+' 桶':'没有海草，停轮'
    if(r.sharks.some(k=>k.hold>0)) return '跃起吃鱼'
    if(r.sharks.some(k=>k.out)) return '在外面巡逻'
    return s.working?'在栏里等开饭':'没有鱼，留在栏里'
  }
  /** Facts that change while the preview runs. */
  gauge(){
    const {id,state:s}=this
    return id==='angler_lure'?Math.round(s.stock*100)+'%':id==='shark_patrol'?s.food+' / '+FULL_BOX:s.ready+' / '+this.cap
  }
  controls(){
    const button=(what,label,on)=>`<button data-sim="${what}" ${on===undefined?'':`aria-pressed="${!!on}"`}>模拟：${label}</button>`
    const worn=button('worn','耐久过低',this.state.hp<1)
    if(this.id==='ink_smoker') return button('fill','装好一发')+button('take','取走烟幕弹')+button('halt','没有墨料',this.halted)+worn
    if(this.id==='angler_lure') return button('halt','天亮',this.halted)+button('take','取走鱼')+worn
    if(this.id==='algae_fuel') return button('fill','灌满一桶')+button('take','提走油桶')+button('feed','加海草')+button('halt','没有海草',this.halted)+worn
    return button('feed','加满生鱼')+button('halt','没有生鱼',this.halted)+worn
  }
  click(what){
    const s=this.state
    if(!this.rig) return
    if(what==='worn') s.hp=s.hp<1?1:.2
    if(what==='halt') this.halted=!this.halted
    if(what==='fill') this.finish()
    if(what==='take') s.ready=s.stock=0
    if(what==='feed') {s.feed=1;s.food=FULL_BOX;this.halted=false}
  }
  finish(){
    const s=this.state
    if(s.ready>=this.cap) return
    s.ready++
    s.progress=0
  }
  tick(dt){
    const {id,rig:r,state:s}=this
    if(!r) return
    this.clock+=dt
    const share=dt/(PACE[id]??1)
    if(id==='ink_smoker'){
      s.working=!this.halted
      if(s.working && s.ready<this.cap) s.progress+=share
      if(s.progress>=1) this.finish()
    } else if(id==='angler_lure'){
      s.working=!this.halted && s.stock<1
      const before=s.progress
      if(s.working) s.progress=(s.progress+share)%1
      if(before<ANGLER_BEATS.gulp && s.progress>=ANGLER_BEATS.gulp) s.stock=Math.min(1,s.stock+.2)
    } else if(id==='algae_fuel'){
      if(this.halted) s.feed=0
      s.working=s.feed>0
      if(s.working && s.ready<this.cap){s.progress+=share;s.feed=Math.max(0,s.feed-share*.3)}
      if(s.progress>=1) this.finish()
    } else s.working=!this.halted && s.food>0
    // An empty box is only shown empty: the fish come back when the switch is released.
    RIGS[id][1](r,id==='shark_patrol' && this.halted?{...s,food:0}:s,dt)
    if(id==='shark_patrol'){
      const fed=r.sharks.filter(k=>k.hold>0 && k.fed).length
      if(fed>this.fed) s.food=Math.max(0,s.food-1)
      this.fed=fed
    }
    if(!this.sea) return
    const at=this.sea.face.geometry.attributes.position
    for(let i=0;i<at.count;i++) at.setZ(i,Math.sin(at.getX(i)*2.6+this.clock*1.7)*.012+Math.sin(at.getY(i)*2.2-this.clock*1.3)*.009)
    at.needsUpdate=true
  }
}
