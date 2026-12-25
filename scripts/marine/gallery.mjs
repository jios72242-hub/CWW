import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { BUILDINGS, BUILDING_SUMMARY } from '../../src/shared/config/buildings.ts'
import { LAMP_LABELS, LAMP_VARIETIES, isOpenLampVariety } from '../../src/shared/config/lamps.ts'
import { WALL_DEFS, WALL_ORDER } from '../../src/shared/config/walls.ts'
import { ModelAssetManager, getBuildingAssetKey, getWallAssetKey, attachFishFarmSpeciesVisuals } from '../../src/client/render/modelLoader.ts'
import { createMaterialKit } from '../../src/client/render/proceduralTextures.ts'
import { bindBuildingAnim, syncFacilityMotion } from '../../src/client/render/facilityMotion.ts'
import { disposeObject3D } from '../../src/client/render/geometryOwnership.ts'
import { PondSchool } from '../../src/client/render/pondSchool.ts'
import { syncJellyLamp, lampClock, lampNight } from '../../src/client/render/jellyLamp.ts'
import { ECOLOGY, EcologyPreview } from './ecology.mjs'
import { GUARD, GuardPreview, guardLife } from './guard.mjs'
import { HUNT, HuntPreview } from './hunt.mjs'
import './gallery.css'

const categories = {
  '营地':['camp_core','dormitory','storage_chest','gear_bench','respawn_beacon'],
  '生产':['water_purifier','sea_purifier','crop_planter','fishing_net','fish_farm','salt_rack','puffer_oxygen','golden_toilet','sponge_filter','crab_salvage','oyster_farm'],
  '动力':['pedal_generator','eel_generator','lightning_rod','wok_radar','megaphone'],
  '防护':['defense_turret','otter_repair','snap_cannon',...WALL_ORDER],
  '装饰':['jellyfish_lamp'],
  '样品':Object.keys(HUNT)
}
// Night, wind and distance are preview switches. The game does not offer the abyssal variety.
const LAMPS={
  moon:['银白','圆罩灯。半透明贝壳穹顶罩住上半球，罩沿一圈亮边。'],
  aurora:['蓝绿','双环灯。两个亮环斜着交叉，远看像一个 X 形的结。'],
  nebula:['蓝紫','星点长穗灯。细铜枝挑着十颗亮星，球底垂下长穗。'],
  sun:['琥珀','宽檐灯。大帽檐翻在球下面，把光接成一个圆盘。'],
  abyss:['暗红','窄长护笼灯。玻璃球拉长，外面是六根竖条的铁笼。']
}
const notes={
  camp_core:'蓝色立缝屋面、铜边舷窗和条纹雨棚。升到二级增加上层，三级可见屋顶光伏板。',
  dormitory:'低檐木屋加装床边暖窗、晾衣绳和门灯。升级后屋顶抬高，居住空间扩大。',
  storage_chest:'箱盖增加跨顶钢带、侧提绳和铜扣。随等级提高，箱体逐渐加深。',
  gear_bench:'铆接钢板做的机械河豚就是压力鼓，右眼表盘是自己装备的耐久。维修或升级成功后，夹具夹住、鼓身抬起、软管传压、工具加工、松开、嘴部短喷蒸汽。一级手动虎钳和弹簧锤，二级导轨铆钉枪，三级双臂和四工位转台。',
  respawn_beacon:'三联电鳗舱经铜导体和螺旋电缆把能量送到塔顶。平时慢扫，有队员出海时亮起光束，安全撤离后播放一次归航脉冲。一级信号杆，二级木塔，三级完整灯塔。',
  water_purifier:'启动后滤筒转动，阀口出水。侧面的量筒显示待收取水量，停机和满仓时停止出水。',
  sea_purifier:'铜质管路连通分级滤柱，侧面的量筒随存水量变化。通电可加快生产。',
  crop_planter:'沿箱边敷设灌溉管。海蔬随生产进度长高，靠近黄金马桶可获得肥力加成。',
  fishing_net:'需建在临海格。有新鱼入库时绞盘收绳，网升出水面、移到箱口上方倾倒，再放回海里。箱里有几条鱼就是几份库存，满十份升旗停网。二级双滑轮、加宽网口，三级分舱鱼箱、饵灯挂架。',
  fish_farm:'开放水池里小群游动、错开转向，鱼篓里有几条就是几份库存。连上造氧机后充氧头冒泡，供水后有水流，通电后水泵转动。一级单网箱，二级分区循环水，三级多层生态池和孵化槽。',
  salt_rack:'上层吊盘与下层浅盘分开。结晶随生产进度堆积，接入供水可加快晒盐。',
  puffer_oxygen:'河豚鼓气推动风箱和横梁，瓶架逐瓶显示库存，满十瓶停机升旗。二级加装稳压罐，三级把瓶架升成瓶塔。',
  golden_toilet:'带盖肥料桶与后部管线相连。与菜圃相邻时，菜圃生长速度提高 100%。',
  pedal_generator:'切换人力与空转，观察轮组速度。绿色电量表显示共用电网的蓄电量。',
  eel_generator:'电鳗在卧式水槽里绕游，到电极前蜷身放电，电流依次经过铜绕组、电容和端子。表盘和绿条是全岛电量，右前小叶轮转动表示正在供电；满电时叶轮停下，电鳗缓游。绕组有几组就是几级。',
  lightning_rod:'高塔增加拉索、绝缘节与接线端。暴风雨天气可将雷击转化为电网电量。',
  wok_radar:'锅盖天线持续扫描，显示仪、馈线和支撑索分层布置。',
  megaphone:'箱式音响与高音喇叭分开布置。靠近脚踏发电机可提升发电效率。',
  defense_turret:'三个等级分别保留投石、强风和电弧主题外形。底座电源口随甲板方向固定。',
  scrap_seawall:'整格木墙保留轮胎与浮木，增加绑带和加固立柱。',
  barrel_wall:'油桶与铁皮形成半格围墙。顶部框架连接立柱，升级后保留原有电网特效。',
  spike_fortress:'外侧半格采用厚金属护面和加固支柱。蓝色浮筒位于水线旁。',
  water_boom:'仅占外侧水格，橙白浮筒标出漂浮区域。绑绳与交叉木料形成整体。'
}
const all=Object.values(categories).flat()
const $=id=>document.getElementById(id)
const number=id=>String(all.indexOf(id)+1).padStart(2,'0')
const kit=createMaterialKit()
const versions=[new ModelAssetManager('legacy/'),new ModelAssetManager('./')]
// Samples the game does not have: their models lie beside the gallery, not in the published site.
const samples=new ModelAssetManager('preview/')
const previews=[new EcologyPreview(),new GuardPreview(),new HuntPreview()]
const sampleOf=id=>ECOLOGY[id]??GUARD[id]??HUNT[id]
let preview=previews[0]
const manifest=(await (await fetch(globalThis.cwwAsset('assets/models/manifest.json'))).json()).models
Object.assign(manifest,(await (await fetch(globalThis.cwwAsset('preview/assets/models/manifest.json'))).json()).models)
const stage=$('stage')
const render=new T.WebGLRenderer({antialias:true,alpha:true,powerPreference:'high-performance'})
render.setPixelRatio(Math.min(2,devicePixelRatio||1))
stage.appendChild(render.domElement)
render.shadowMap.enabled=true
render.shadowMap.type=T.PCFSoftShadowMap
render.shadowMap.autoUpdate=false
const scene=new T.Scene()
const camera=new T.PerspectiveCamera(28,1,.05,80)
const orbit=new OrbitControls(camera,render.domElement)
orbit.enablePan=false
orbit.enableDamping=true
orbit.dampingFactor=.12
orbit.autoRotateSpeed=.85
orbit.minPolarAngle=.12
orbit.maxPolarAngle=Math.PI*.489
orbit.minDistance=2
orbit.maxDistance=15
const baseView=new T.Vector3(.53,.50,1).normalize()
const sun=new T.DirectionalLight(0xfff1d4,2.01)
sun.position.set(4,7,4)
sun.castShadow=true
sun.shadow.mapSize.set(1024,1024)
sun.shadow.bias=-.00038
sun.shadow.normalBias=.009
sun.shadow.radius=2
Object.assign(sun.shadow.camera,{left:-2,right:2,top:2,bottom:-2,near:.1,far:24})
sun.shadow.camera.updateProjectionMatrix()
const hemi=new T.HemisphereLight(0xe8f4fa,0x889ba2,1.48)
const rim=new T.DirectionalLight(0xaadffc,1.12)
rim.position.set(-3,2,-5)
const fill=new T.DirectionalLight(0xffecd3,.49)
fill.position.set(-3,2,3)
scene.add(sun,hemi,rim,fill)
const floor=new T.Mesh(new T.PlaneGeometry(45,45),new T.ShadowMaterial({color:0x1d4c51,opacity:.215,depthWrite:false}))
floor.rotation.x=-Math.PI/2
floor.receiveShadow=true
const softCanvas=document.createElement('canvas')
softCanvas.width=softCanvas.height=128
const ctx=softCanvas.getContext('2d')
const grad=ctx.createRadialGradient(64,64,0,64,64,64)
grad.addColorStop(0,'rgba(9,37,48,.46)')
grad.addColorStop(.59,'rgba(9,37,48,.28)')
grad.addColorStop(1,'rgba(9,37,48,0)')
ctx.fillStyle=grad
ctx.fillRect(0,0,128,128)
const foot=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({map:new T.CanvasTexture(softCanvas),transparent:true,depthWrite:false}))
foot.rotation.x=-Math.PI/2
const ticks=[]
for(let i=0;i<120;i++){
  const a=i*Math.PI/60,start=i%10?1.4:1.359
  ticks.push(Math.cos(a)*start,0,Math.sin(a)*start,Math.cos(a)*1.422,0,Math.sin(a)*1.422)
}
const ring=new T.LineSegments(new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute(ticks,3)),new T.LineBasicMaterial({color:0x527d80,transparent:true,opacity:.47,depthWrite:false}))
scene.add(floor,foot,ring)
let kind='camp_core',level=3,version=1,worker=false,night=false,group='全部',fillQty=7,active=true,strain=false,worn=false
const links={oxygen:false,powered:false,watered:false}
let species='striped_bream',folded=false
// Preview only: none of these reach a save or a server.
const raft={away:0,homeAge:Infinity,charge:0,night:0,work:null,workAge:Infinity,gauge:.7}
const JOBS={repair:'维修',weapon:'武器',hook:'钩爪',oxygen:'气瓶',securePod:'安全箱',boat:'小艇'}
let channel=0
let variety='moon',lampRig=null,lampFaces=0,gale=false,far=false,gust=0
const ponds=new PondSchool(versions[1],kit)
scene.add(ponds.group)
let root, anim, building, seq=0, extent=1.7
function home(distanceOnly=false){
  const portrait=camera.aspect<1.15
  const span=Math.max(extent*1.31, portrait?2.55:2.20)/Math.min(1,camera.aspect*1.14)
  const distance=span/(2*Math.tan(T.MathUtils.degToRad(14)))+.28
  const dir=distanceOnly?camera.position.clone().sub(orbit.target).normalize():baseView
  orbit.target.set(0,portrait?.034:-.135,0)
  camera.position.copy(dir).multiplyScalar(distance).add(orbit.target)
  orbit.update()
}
function fit(){
  const w=stage.clientWidth,h=stage.clientHeight
  render.setSize(w,h)
  camera.aspect=w/h
  camera.updateProjectionMatrix()
  home(true)
}
camera.position.copy(baseView).multiplyScalar(5)
new ResizeObserver(fit).observe(stage)
const pressed=(a,b)=>String(a===b)
function list(){
  $('groups').innerHTML=['全部',...Object.keys(categories)].map(s=>`<button aria-pressed="${pressed(s,group)}" data-group="${s}">${s}</button>`).join('')
  const ids=categories[group]??all
  $('count').textContent=String(ids.length).padStart(2,'0')+' / '+all.length
  $('list').innerHTML=ids.map(id=>`<button data-id="${id}" aria-pressed="${pressed(id,kind)}"><span>${number(id)}</span>${(BUILDINGS[id]||WALL_DEFS[id]||HUNT[id]).name}</button>`).join('')
}
function lampPanel() {
  const [colour,about]=LAMPS[variety], open=isOpenLampVariety(variety)
  $('category').textContent=number(kind)+'　/　装饰'
  $('title').textContent=BUILDINGS[kind].name+' · '+LAMP_LABELS[variety].name
  $('role').textContent=BUILDING_SUMMARY[kind]
  $('info').textContent=about+'水母收缩时光略暗，放松时变亮，触须越靠末端回落越晚。'
  $('levelLabel').textContent='品种'
  $('levels').innerHTML=LAMP_VARIETIES.map(v=>`<button data-variety="${v}" aria-pressed="${pressed(v,variety)}">${LAMP_LABELS[v].name}</button>`).join('')
  $('facts').innerHTML=[['主色',colour],['状态',open?'可建造':'样品，未开放']].map(([label,n])=>`<div><span>${label}</span><b>${n}</b></div>`).join('')
  $('extra').innerHTML=`<button data-gale aria-pressed="${gale}">模拟：大风</button><button data-far aria-pressed="${far}">模拟：远景</button>`
  $('compare').hidden=true
  for(const btn of $('list').children) btn.setAttribute('aria-pressed',pressed(btn.dataset.id,kind))
}
function samplePanel() {
  const def=sampleOf(kind), only=!!HUNT[kind], own=BUILDINGS[kind]??WALL_DEFS[kind]??def, spec=own.levels[level]
  $('category').textContent=number(kind)+'　/　'+(only?'样品':def.category??'生产')
  $('title').textContent=own.name
  $('role').textContent=BUILDING_SUMMARY[kind]??own.description??def.role
  $('info').textContent=`Lv.${level}：${def.levels[level-1]}。`+def.info
  $('levelLabel').textContent=only?'样品等级':'建筑等级'
  $('levels').innerHTML=def.levels.map((_,i)=>`<button data-lv="${i+1}" aria-pressed="${pressed(level,i+1)}">Lv.${i+1}</button>`).join('')
  const rules=only?[['状态','样品，不能建造']]:[['占地',own.footprint?'水面一格':'1 × 1'],['基础耐久',def.facts?guardLife(kind,level):spec.maxHp],...(def.facts?.(level)??[['基础产出',spec.outputQty+' 份 / '+spec.productionIntervalSec+' 秒']])]
  const facts=[...rules,['模拟'+def.stock,'','fact0'],['正在','','fact1']]
  $('facts').innerHTML=facts.map(([label,n,id])=>`<div><span>${label}</span><b${id?` id="${id}"`:''}>${n}</b></div>`).join('')
  $('extra').innerHTML=preview.controls()
  $('compare').hidden=true
  for(const btn of $('list').children) btn.setAttribute('aria-pressed',pressed(btn.dataset.id,kind))
}
function panel() {
  if(kind==='jellyfish_lamp') return lampPanel()
  if(sampleOf(kind)) return samplePanel()
  $('compare').hidden=false
  const camp=kind==='camp_core', wall=!!WALL_DEFS[kind]
  const def=wall?WALL_DEFS[kind]:BUILDINGS[kind]
  const spec=def.levels[Math.min(3,level)]
  const cat=Object.entries(categories).find(([,arr])=>arr.includes(kind))[0]
  $('category').textContent=number(kind)+'　/　'+cat
  $('title').textContent=def.name
  $('role').textContent=kind==='camp_core'?'升级大本营可以提高全岛产量和俘虏人口上限。':BUILDING_SUMMARY[kind]||def.description
  $('info').textContent=version?notes[kind]:'当前显示原版模型。切换到写实版可查看结构和材质变化。'
  $('levelLabel').textContent=camp?'营地阶段':'建筑等级'
  $('levels').innerHTML=Array.from({length:camp?5:3},(_,i)=>`<button data-lv="${i+1}" aria-pressed="${pressed(level,i+1)}">Lv.${i+1}</button>`).join('')
  const footprint=camp?'2 × 2':({deck_half:'外侧半格',water_cell:'水面一格',deck_full:'整格'})[def.footprint]??'1 × 1'
  const facts=[['占地',footprint]]
  if(camp) facts.push(['全局增产','+'+(level-1)*8+'%'])
  else facts.push(['基础耐久',spec.maxHp])
  if(spec.productionIntervalSec) facts.push(['基础产出',spec.outputQty+' 份 / '+spec.productionIntervalSec+' 秒'])
  else if(spec.storageBonusSlots) facts.push(['仓库','+'+spec.storageBonusSlots+' 格'])
  else if(spec.powerPerSec) facts.push(['基础发电',spec.powerPerSec+' / 秒'])
  $('facts').innerHTML=facts.map(([label,n])=>`<div><span>${label}</span><b>${n}</b></div>`).join('')
  let extra=''
  if(kind==='pedal_generator') extra+=`<button data-worker aria-pressed="${worker}">${worker?'有人骑行':'无人空转'}</button>`
  if(version && kind==='water_purifier') extra+=`<button data-run aria-pressed="${active}" ${fillQty===10?'disabled':''}>${fillQty===10?'已满':active?'停机':'启动'}</button>`
  if(version && (spec.productionIntervalSec || spec.powerPerSec)) {
    const label=spec.powerPerSec?'电量':kind==='crop_planter'?'生长':kind==='salt_rack'?'结晶':'库存'
    if (label) extra+=`<label>${label}<input aria-label="${label}" type="range" min="0" max="10" step="1" value="${fillQty}"><span>${label==='库存'?fillQty+'/10':fillQty*10+'%'}</span></label>`
  }
  if(version && kind==='eel_generator') extra+=`<button data-strain aria-pressed="${strain}">模拟：电网超载</button><button data-worn aria-pressed="${worn}">模拟：耐久过低</button>`
  if(version && kind==='fishing_net') extra+=`<button data-haul>模拟：新鱼入库</button><button data-fold aria-pressed="${folded}">模拟：没有开放水面</button>`
  if(version && kind==='fish_farm') {
    extra+=[['oxygen','富氧'],['watered','供水'],['powered','通电']].map(([k,label])=>`<button data-link="${k}" aria-pressed="${links[k]}">模拟：${label}</button>`).join('')
    extra+=`<button data-species>模拟鱼种：${({striped_bream:'普通鱼',golden_koi_king:'黄金锦鲤王',bulb_angler:'灯泡鮟鱇',volt_eel:'雷鳗'})[species]}</button>`
  }
  if(version && kind==='respawn_beacon') extra+=`<button data-away aria-pressed="${raft.away>0}">模拟：有人出海</button><button data-channel aria-pressed="${channel>0}">模拟：${channel?'取消撤离':'撤离读条'}</button><button data-home>模拟：安全返航</button>`
  if(version && kind==='gear_bench') extra+=Object.entries(JOBS).map(([k,label])=>`<button data-job="${k}">模拟：${label}</button>`).join('')
  $('extra').innerHTML=extra
  for(const btn of $('compare').children) btn.setAttribute('aria-pressed',pressed(+btn.dataset.v,version))
  for(const btn of $('list').children) btn.setAttribute('aria-pressed',pressed(btn.dataset.id,kind))
}
async function show(keepAngle=false) {
  const token=++seq
  // Neither the lamp nor the living buildings have an older model to compare with.
  const ecology=!!sampleOf(kind), only=ecology||kind==='jellyfish_lamp', sample=!!HUNT[kind]
  const lv=Math.min(BUILDINGS[kind]?.maxLevel??3,level)
  const key=sample?`${kind}:lv${lv}`:WALL_DEFS[kind]?getWallAssetKey(kind,lv):getBuildingAssetKey(kind,lv,{worker,campStage:level})
  panel()
  $('loading').hidden=false
  const template=await (sample?samples:versions[only?1:version]).tryLoadGlb(key,kit)
  if (token!==seq) return
  if(!template) { $('loading').textContent='模型加载失败，请重新选择';return }
  if(root) {scene.remove(root);disposeObject3D(root,new Set(Object.values(kit)))}
  root=template.clone(true)
  const net=root.getObjectByName('shoreNet')
  if(net) net.removeFromParent()
  if(kind==='fish_farm' && root.userData.farmRevision!==1) attachFishFarmSpeciesVisuals(root,kit,lv)
  root.traverse(obj=>{
    if(obj.isMesh && !obj.userData.isOutline && !obj.material.transparent){
      obj.castShadow=true
      obj.receiveShadow=!!version
    }
  })
  anim=ecology?null:bindBuildingAnim(kind,root,variety)
  lampRig=anim?.lamp
  if(ecology) preview.attach(root,lv)
  lampFaces=ecology?preview.faces(root):0
  if(lampRig) root.traverse(o=>{if(o.isMesh) lampFaces+=o.geometry.index.count/3})
  building={kind,level:lv,hp:100,gx:0,gz:0}
  // The light sheets are no part of the lamp's size.
  const sheets=lampRig?[lampRig.pool,lampRig.halo]:[]
  const homes=sheets.map(o=>o.parent)
  for(const o of sheets) o.removeFromParent()
  const box=new T.Box3().setFromObject(root,true)
  sheets.forEach((o,i)=>homes[i].add(o))
  const size=box.getSize(new T.Vector3()), own=ecology?preview.size(root):size
  const scale=(ecology?1.9:1.72)/Math.max(size.y,size.x,size.z,size.x*.76+size.z*.54)
  root.scale.setScalar(scale)
  root.position.copy(box.getCenter(new T.Vector3())).multiplyScalar(-scale)
  scene.add(root)
  extent=scale*(size.y*.95+Math.max(size.x,size.z)*.45)
  floor.position.y=-size.y*scale*.5-.005
  foot.scale.set(size.x*scale*1.56,size.z*scale*1.58,1)
  foot.position.y=floor.position.y+.003
  ring.position.y=floor.position.y
  render.shadowMap.needsUpdate=true
  home(keepAngle)
  const file=manifest[key]
  const uri=globalThis.cwwAsset((sample?'preview/':version||only?'':'legacy/')+'assets/models/'+file)
  $('download').href=uri
  $('download').download=(version||only?'CWW-':'Original-')+file
  $('size').textContent=[own.x,own.z,own.y].map(v=>v.toFixed(2)).join(' × ')+' m'
  $('loading').hidden=true
  stage.dataset.model=lampRig?key+':'+variety:key
  stage.dataset.version=version
}
function select(id){
  kind=id
  level=Math.min(kind==='camp_core'?5:3,level)
  worker=false
  fillQty=7
  active=true
  strain=worn=folded=false
  Object.assign(links,{oxygen:false,powered:false,watered:false})
  species='striped_bream'
  gale=far=false
  channel=0
  Object.assign(raft,{away:0,homeAge:Infinity,charge:0,work:null,workAge:Infinity,gauge:.7})
  if(sampleOf(id)) {preview=previews[HUNT[id]?2:GUARD[id]?1:0];preview.begin(id)}
  show()
}
$('groups').onclick=e=>{
  const btn=e.target.closest('button')
  if(!btn)return
  group=btn.dataset.group
  const ids=categories[group]??all
  list()
  if(!ids.includes(kind)) select(ids[0])
  $('list').scrollTo(0,0)
}
$('list').onclick=e=>{
  const btn=e.target.closest('button')
  if(btn){select(btn.dataset.id);btn.scrollIntoView({block:'nearest',inline:'nearest'})}
}
$('levels').onclick=e=>{if(e.target.dataset.variety){variety=e.target.dataset.variety;show(true)}if(e.target.dataset.lv){level=+e.target.dataset.lv;show(true)}}
$('compare').onclick=e=>{if(e.target.dataset.v){version=+e.target.dataset.v;show(true)}}
$('extra').onclick=e=>{
  if(e.target.dataset.sim) {preview.click(e.target.dataset.sim);panel()}
  if(e.target.hasAttribute('data-worker')) {worker=!worker;show(true)}
  if(e.target.hasAttribute('data-run')) {active=!active;panel()}
  if(e.target.hasAttribute('data-strain')) {strain=!strain;panel()}
  if(e.target.hasAttribute('data-gale')) {gale=!gale;panel()}
  if(e.target.hasAttribute('data-far')) {far=!far;panel()}
  if(e.target.hasAttribute('data-worn')) {worn=!worn;panel()}
  if(e.target.hasAttribute('data-haul')) {fillQty=fillQty>=10?1:fillQty+1;panel()}
  if(e.target.hasAttribute('data-fold')) {folded=!folded;panel()}
  if(e.target.hasAttribute('data-away')) {raft.away=raft.away?0:1;panel()}
  if(e.target.hasAttribute('data-channel')) {channel=channel?0:1;panel()}
  if(e.target.hasAttribute('data-home')) {channel=raft.charge=raft.away=0;raft.homeAge=0;panel()}
  if(e.target.dataset.job) {raft.work=e.target.dataset.job;raft.workAge=0;raft.gauge=raft.work==='repair'?1:.7}
  if(e.target.dataset.link) {links[e.target.dataset.link]=!links[e.target.dataset.link];panel()}
  if(e.target.hasAttribute('data-species')) {
    const order=['striped_bream','golden_koi_king','bulb_angler','volt_eel']
    species=order[(order.indexOf(species)+1)%order.length]
    panel()
  }
}
$('extra').oninput=e=>{
  fillQty=+e.target.value
  const run=$('extra').querySelector('[data-run]')
  if (run) {
    run.disabled=fillQty===10
    run.textContent=fillQty===10?'已满':active?'停机':'启动'
  }
  e.target.nextElementSibling.textContent=e.target.ariaLabel==='库存'?fillQty+'/10':fillQty*10+'%'
}
$('reset').onclick=()=>home()
$('spin').onclick=()=>{
  orbit.autoRotate=!orbit.autoRotate
  $('spin').setAttribute('aria-pressed',orbit.autoRotate)
}
$('light').onclick=()=>{
  night=!night
  document.querySelector('section').classList.toggle('night',night)
  $('light').setAttribute('aria-pressed',night)
  $('light').textContent=night?'夜景':'日景'
  hemi.intensity=night?.54:1.48
  hemi.color.setHex(night?0x9bc7fa:0xe8f4fa)
  sun.intensity=night?.54:2.01
  sun.color.setHex(night?0xb0d7ff:0xfff1d4)
  fill.intensity=night?.19:.49
  rim.intensity=night?1.66:1.12
}
let time=0,prev=0
const origin=new T.Vector3()
function renderFrame(ms){
  requestAnimationFrame(renderFrame)
  if (!root || document.hidden || ms-prev<1000/50) return
  const dt=Math.min(.08,(ms-prev)*.001)
  prev=ms
  time+=dt
  if(sampleOf(building.kind)){
    preview.tick(dt)
    render.shadowMap.needsUpdate=true
    if(sampleOf(kind) && preview.rig) for(const [id,text] of [['fact0',preview.gauge()],['fact1',preview.step()]]) if($(id).textContent!==text) $(id).textContent=text
  } else if(lampRig){
    lampClock.value=time
    lampNight.value+=((night?1:0)-lampNight.value)*(1-Math.exp(-4*dt))
    gust+=((gale?1:0)-gust)*(1-Math.exp(-1.5*dt))
    syncJellyLamp(lampRig,{wind:gust,near:!far},0,0,dt)
  } else if(!WALL_DEFS[building.kind]){
    const spec=BUILDINGS[building.kind].levels[building.level]
    const progress=['crop_planter','salt_rack'].includes(building.kind)
    building.runState=fillQty===10?'OUTPUT_FULL':active?'RUNNING':'OFF'
    building.readyQty=progress?0:fillQty
    building.progressSec=fillQty*.1*(spec.productionIntervalSec||0)
    building.maxHp=100
    building.hp=worn?50:100
    if(anim.pond) Object.assign(anim.pond.links,links)
    raft.homeAge+=dt
    raft.workAge+=dt
    raft.night=night?1:0
    raft.charge=channel?Math.min(1,raft.charge+dt/5):0
    // 0 is the front (+Z) edge: the preview has no deck, so the open side is simulated.
    syncFacilityMotion(anim,building,{charge:fillQty*10,overload:strain},time,dt,1,folded?null:0,raft)
    ponds.begin()
    if(anim.pond) {
      ponds.group.scale.setScalar(root.scale.x)
      ponds.group.position.copy(root.position)
      ponds.sync('preview',anim.pond.layout,building.level,species,origin,anim.pond.progress,night?1:0,anim.pond.collected,false,dt)
    }
    ponds.end()
  }
  orbit.update(dt)
  render.render(scene,camera)
  // The lamp hides parts by day and far away, two ecology buildings stand in a piece of sea: the panel counts the model.
  const triangles=lampRig||sampleOf(building.kind)?lampFaces:render.info.render.triangles-4
  const label=triangles.toLocaleString('en-US')+' 三角面'
  if($('stats').textContent!==label) $('stats').textContent=label
}
list()
fit()
await show()
requestAnimationFrame(renderFrame)
