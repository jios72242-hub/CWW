// Preview of the three guards: otter repair station, snapping shrimp, coral breakwater. Rules, prices and
// timings come from the game's own config and simulation code; what is broken, swims past or strikes is
// SIMULATED here at a faster pace. Nothing reaches a save or a server.
import * as T from 'three'
import { BUILDINGS } from '../../src/shared/config/buildings.ts'
import { CORAL_REST_SEC, CORAL_STANDS_AT, OTTER_HEAL, OTTER_WORK, SHRIMP, SHRIMP_FLIGHT_SEC, shrimpWaveReach } from '../../src/shared/config/guard.ts'
import { WALL_DEFS } from '../../src/shared/config/walls.ts'
import { bindCoralRig, syncCoralRig } from '../../src/client/render/coralRig.ts'
import { bindOtterRig, OTTER_BEATS, syncOtterRig } from '../../src/client/render/otterRig.ts'
import { bindShrimpRig, SHRIMP_BEATS, syncShrimpRig } from '../../src/client/render/shrimpRig.ts'

/** One repair, one shot and one minute of growth take this many seconds here. */
const PACE={otter:9,shrimp:3.4,coral:12}
const share=v=>Math.round(v*100)+'%'

export const GUARD={
  otter_repair:{
    category:'防护',stock:'浮木板',
    info:'海獭从料架拖来一块浮木板，盖住破口，再一锤一锤敲钉。敲完那一刻耐久才涨。没活干时它原地张望。',
    levels:['一把木槌，慢慢修','加一台手摇台钳，每处更快','多一只小海獭，同时修两处'],
    facts:lv=>[['每次修复',OTTER_HEAL+' 点'],['每次用时',OTTER_WORK[lv].jobSec+' 秒'],['同时修',OTTER_WORK[lv].workers+' 处']]
  },
  snap_cannon:{
    category:'防护',stock:'蓄压',
    info:'大螯放平、张开，猛地夹合。气泡束扎进目标脚下的水面，一圈水浪把鱼群推开。大浪拍来前它会先朝海面打一炮。',
    levels:['一只大螯，一道聚能环','换宽口螯，推得更远','两道聚能环、两只蓄压罐，间隔最短'],
    facts:lv=>[['间隔',SHRIMP[lv].everySec+' 秒'],['射程 / 推开',SHRIMP[lv].range+' / '+SHRIMP[lv].push+' 米'],['减浪',`前方 ${2*shrimpWaveReach(lv)+1} 格 ${share(SHRIMP[lv].waveCut)}`]]
  },
  coral_wall:{
    category:'防护',stock:'耐久',
    info:'三丛活珊瑚长在钢架上，按耐久从中间开始断。断了会自己慢慢长回来，不用修；打光后只剩钢架，长回三成才重新挡浪。',
    levels:['鹿角珊瑚与脑珊瑚','中间多一片大海扇','两片海扇，钢架加铜护角'],
    facts:lv=>{const s=WALL_DEFS.coral_wall.levels[lv];return [['替甲板挡浪',share(s.waveShare)],['每分钟长回',s.regrowPerMin+' 点'],['挨打后停长',CORAL_REST_SEC+' 秒']]}
  }
}

export class GuardPreview{
  id=null
  begin(id){
    this.id=id
    this.rig=null
    this.hp=1
    this.worn=false
    this.halted=false
    this.clock=0
    this.age=99
    this.swell=0
    this.seconds=[0,3]
    this.wood=6
    this.shot=null
  }
  /** Called with a freshly cloned model; the state carries over between levels. */
  attach(root,level){
    this.level=level
    this.rig={otter_repair:bindOtterRig,snap_cannon:bindShrimpRig,coral_wall:bindCoralRig}[this.id](root)
    this.shot=null
    this.charge=.6
    this.tick(0)
  }
  faces(root){let n=0;root.traverse(o=>{if(o.isMesh) n+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3});return n}
  /** Size of the model as it stands; the jet and the rings of a shot are not part of it. */
  size(root){return new T.Box3().setFromObject(root,true).getSize(new T.Vector3())}
  get workers(){return OTTER_WORK[this.level].workers}
  step(){
    if(this.id==='coral_wall') return this.down?'只剩钢架，正在重新长':this.hp<1?'正在长回来':'完好，挡浪'
    if(this.id==='snap_cannon'){
      if(this.halted) return '前面没有开阔水面'
      const a=this.rig.age
      return a<SHRIMP_BEATS.level?'放平大螯':a<SHRIMP_BEATS.snap?'张开蓄力':a<SHRIMP_FLIGHT_SEC?'夹合，气泡束出膛':a<SHRIMP_BEATS.home?'水浪推开鱼群':'警戒'
    }
    if(this.halted) return '没有要修的东西'
    if(this.wood<=0) return '浮木不够，停手'
    const p=this.seconds[0]/PACE.otter, B=OTTER_BEATS
    return p<B.there?'去料架':p<B.back?'拖回木板':p<B.laid?'盖住破口':p<B.done?'敲钉':'修好一处'
  }
  /** Facts that change while the preview runs. */
  gauge(){return this.id==='otter_repair'?this.wood+' 块':this.id==='snap_cannon'?share(Math.min(1,this.charge)):share(this.hp)}
  controls(){
    const on=v=>`aria-pressed="${!!v}"`
    const button=(what,label,state)=>`<button data-sim="${what}" ${state===undefined?'':on(state)}>模拟：${label}</button>`
    if(this.id==='coral_wall') return button('wave','大浪打来')+button('eat','被打光')+button('grow','立刻长满')
    if(this.id==='snap_cannon') return button('fish','鱼靠近，开一炮')+button('side','朝侧面开炮')+button('halt','前面被堵住',this.halted)+button('worn','耐久过低',this.worn)
    return button('halt','没有要修的',this.halted)+button('wood','浮木用完',this.wood<=0)+button('worn','耐久过低',this.worn)
  }
  click(what){
    if(!this.rig) return
    if(what==='halt') this.halted=!this.halted
    if(what==='worn') this.worn=!this.worn
    if(what==='wood') this.wood=this.wood>0?0:6
    if(what==='fish' || what==='side') this.fire(what==='side'?1.1:0)
    if(what==='wave'){this.hit=1;this.hp=Math.max(0,this.hp-.34);this.rest=1.2}
    if(what==='eat'){this.hit=1;this.hp=0;this.rest=1.2}
    if(what==='grow') this.hp=1
  }
  fire(aim){
    if(this.halted) return
    // Two metres instead of nine or more, so that the ring stays in the picture.
    this.shot={fresh:true,x:Math.sin(aim)*2.4,z:Math.cos(aim)*2.4,ring:1.2,ageSec:0}
    this.charge=0
  }
  tick(dt){
    const r=this.rig
    if(!r) return
    this.clock+=dt
    const base={built:true,hp:this.worn?.3:1}
    if(this.id==='otter_repair'){
      const busy=!this.halted && this.wood>0
      const jobs=Array.from({length:this.workers},(_,i)=>{
        if(!busy) return null
        this.seconds[i]+=dt
        if(this.seconds[i]>=PACE.otter){this.seconds[i]=0;this.wood=this.wood>1?this.wood-1:6}
        return this.seconds[i]/PACE.otter
      })
      return syncOtterRig(r,{...base,working:busy,jobs,wood:this.wood},dt)
    }
    if(this.id==='snap_cannon'){
      if(!this.halted) this.charge+=dt/PACE.shrimp
      if(this.charge>=1.6) this.fire(.35*Math.sin(this.clock))
      syncShrimpRig(r,{...base,working:!this.halted,shot:this.shot,charge:Math.min(1,this.charge),aim:.3*Math.sin(this.clock*.5)},dt)
      this.shot=null
      return
    }
    this.hit=Math.max(0,(this.hit??0)-dt/.7)
    this.rest=Math.max(0,(this.rest??0)-dt)
    if(!this.rest) this.hp=Math.min(1,this.hp+dt/PACE.coral)
    this.down=this.hp<=0 || (this.down && this.hp<CORAL_STANDS_AT)
    syncCoralRig(r,{built:true,working:!this.down,hp:this.hp,swell:Math.sin(this.hit*Math.PI)},dt)
  }
}
export const guardLife=(id,level)=>(BUILDINGS[id]??WALL_DEFS[id]).levels[level].maxHp
