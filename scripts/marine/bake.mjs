// Offline GLB production. Run with Node 24+ from the project root. No Blender or network required.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import * as T from 'three'
import { getBuildingUtilityPorts } from '../../src/shared/sim/shelterSim.ts'
import { detailParts } from './shipwright.mjs'
import { bakeOcclusion } from './occlusion.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const input = path.join(dir, 'original')
const out = path.resolve(dir, '../../public/assets/models')
const manifest = JSON.parse(fs.readFileSync(path.join(input, 'manifest.json'))).models

// Three distributes the Draco tools as UMD with a .js extension in an ESM package.
const require = createRequire(import.meta.url)
async function codec(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cww-codec-'))
  const file = path.join(dir, 'draco.cjs')
  try {
    fs.copyFileSync(require.resolve('three/addons/libs/draco/gltf/draco_' + name + '.js'), file)
    const module = require(file)()
    if (name === 'encoder') {
      await new Promise(done => module.then(() => done()))
      delete module.then
      return module
    }
    return await module
  } finally {
    fs.unlinkSync(file)
    fs.rmdirSync(dir)
  }
}
const D = await codec('decoder'), E = await codec('encoder')
const sizes = { POSITION:3, NORMAL:3, COLOR_0:3, TEXCOORD_0:2 }
const attributes = { POSITION:'POSITION', NORMAL:'NORMAL', COLOR_0:'COLOR', TEXCOORD_0:'TEX_COORD' }
function decode(data, ids) {
  const decoder = new D.Decoder(), buf = new D.DecoderBuffer(), mesh = new D.Mesh()
  buf.Init(new Int8Array(data.buffer,data.byteOffset,data.byteLength),data.length)
  const status = decoder.DecodeBufferToMesh(buf,mesh)
  if (!status.ok()) throw Error(status.error_msg())
  const arrays = {}
  for (const [key,id] of Object.entries(ids)) {
    const attr = decoder.GetAttributeByUniqueId(mesh,id)
    const arr = new D.DracoFloat32Array()
    decoder.GetAttributeFloatForAllPoints(mesh,attr,arr)
    arrays[key] = Float32Array.from({length:arr.size()},(_,i)=>arr.GetValue(i))
    D.destroy(arr)
  }
  const tri = new D.DracoInt32Array()
  const index = new Uint32Array(mesh.num_faces()*3)
  for (let i=0;i<mesh.num_faces();i++) {
    decoder.GetFaceFromMesh(mesh,i,tri)
    for (let j=0;j<3;j++) index[i*3+j]=tri.GetValue(j)
  }
  for (const x of [tri,mesh,buf,decoder]) D.destroy(x)
  return {arrays,index}
}
function encode({arrays,index}) {
  const builder = new E.MeshBuilder(), mesh = new E.Mesh(), encoder = new E.Encoder()
  const out = new E.DracoInt8Array(), ids = {}
  const count = arrays.POSITION.length/3
  builder.AddFacesToMesh(mesh,index.length/3,index)
  for (const [key,arr] of Object.entries(arrays)) {
    const type = E[attributes[key]]
    ids[key] = builder.AddFloatAttributeToMesh(mesh,type,count,sizes[key],arr)
    encoder.SetAttributeQuantization(type, { POSITION:13,NORMAL:9,COLOR_0:7,TEXCOORD_0:11 }[key])
  }
  encoder.SetSpeedOptions(3,4)
  const len = encoder.EncodeMeshToDracoBuffer(mesh,out)
  if (len<1) throw Error('Draco encoder failed')
  const data = Buffer.alloc(len)
  for (let i=0;i<len;i++) data[i]=out.GetValue(i)
  for (const x of [out,encoder,mesh,builder]) E.destroy(x)
  return {ids,data}
}

function readGlb(file) {
  const bytes = fs.readFileSync(file)
  const n = bytes.readUInt32LE(12)
  const g = JSON.parse(bytes.toString('utf8',20,20+n))
  const chunks = g.bufferViews.map(v=>bytes.subarray(28+n+(v.byteOffset||0),28+n+(v.byteOffset||0)+v.byteLength))
  return {g,chunks}
}

function saveGlb(file,g,chunks) {
  let offset=0
  const pieces=[]
  g.bufferViews=chunks.map(data=>{
    const view = {buffer:0,byteLength:data.length,byteOffset:offset}
    const padding = (4-data.length%4)%4
    pieces.push(data, Buffer.alloc(padding))
    offset+=data.length+padding
    return view
  })
  g.buffers=[{byteLength:offset}]
  const json=Buffer.from(JSON.stringify(g))
  const pad=Buffer.alloc((4-json.length%4)%4,32)
  const length=json.length+pad.length
  const header=Buffer.alloc(20)
  ;[0x46546c67,2,28+length+offset,length,0x4e4f534a].forEach((v,i)=>header.writeUInt32LE(v,i*4))
  const bin=Buffer.alloc(8)
  bin.writeUInt32LE(offset)
  bin.writeUInt32LE(0x004e4942,4)
  const bytes=Buffer.concat([header,json,pad,bin,...pieces])
  fs.writeFileSync(file,bytes)
  return bytes.length
}

// Prune obsolete cosmetic RGB blocks completely. Every reference is remapped before writing.
function compact(g,chunks) {
  const remap=(list,refs)=>{
    const keep=new Set(refs.flatMap(obj=>Object.values(obj)))
    const map=new Map()
    const filtered=list.filter((obj,i)=>{
      if (!keep.has(i)) return false
      map.set(i,map.size)
      return true
    })
    for (const obj of refs) for (const k of Object.keys(obj)) obj[k]=map.get(obj[k])
    return filtered
  }
  function field(list,key) {
    return list.filter(x=>x[key]!==undefined).map(x=>({get i(){return x[key]},set i(v){x[key]=v}}))
  }
  g.nodes=remap(g.nodes,[g.scenes[0].nodes,...g.nodes.filter(n=>n.children).map(n=>n.children)])
  g.meshes=remap(g.meshes,field(g.nodes,'mesh'))
  const ps=g.meshes.flatMap(m=>m.primitives)
  g.materials=remap(g.materials,field(ps,'material'))
  g.accessors=remap(g.accessors,[...field(ps,'indices'),...ps.map(p=>p.attributes)])
  return remap(chunks,field([...g.images,...ps.map(p=>p.extensions.KHR_draco_mesh_compression)],'bufferView'))
}

function bake(key,file) {
  const {g,chunks}=readGlb(path.join(input,file))
  const kind=key.split(':')[0], lv=+file.match(/lv(\d)/)[1]
  const scene=g.scenes[0]
  scene.extras={marineRevision:1}
  const wall=/^(barrel_wall|scrap_seawall|spike_fortress|water_boom)$/.test(kind)
  if (!wall) scene.nodes=scene.nodes.filter(i=>!g.nodes[i].name.includes('_mat_port_'))
  const solid=g.nodes.find(n=>n.name.endsWith('_static_atlas'))
  if (!solid) throw Error(file)
  const src=g.meshes[solid.mesh].primitives[0]
  const draco=src.extensions.KHR_draco_mesh_compression
  const body=decode(chunks[draco.bufferView],draco.attributes)
  const pieces=detailParts(kind,lv,getBuildingUtilityPorts(kind),wall)
  const staticParts=pieces.filter(p=>p.name==='fittings')
  bakeOcclusion([body,...staticParts],kind==='camp_core')
  const write=(part,prim,bufferView)=>{
    const {ids,data}=encode(part)
    chunks[bufferView]=data
    prim.extensions={KHR_draco_mesh_compression:{bufferView,attributes:ids}}
    for (const [attr,arr] of Object.entries(part.arrays)) {
      if (prim.attributes[attr]===undefined) {
        prim.attributes[attr]=g.accessors.push({componentType:5126,type:'VEC'+sizes[attr],count:arr.length/sizes[attr]})-1
      }
      const a=g.accessors[prim.attributes[attr]]
      if (attr==='POSITION') {
        const box=new T.Box3().setFromArray(arr)
        a.min=box.min.toArray()
        a.max=box.max.toArray()
      }
    }
    if (prim.indices===undefined) prim.indices=g.accessors.push({componentType:5123,type:'SCALAR',count:part.index.length})-1
  }
  write(body,src,draco.bufferView)
  const mat=g.materials.push({name:'marine_fittings',pbrMetallicRoughness:{roughnessFactor:.56,metallicFactor:.13}})-1
  for (const p of pieces) {
    const prim={attributes:{},material:mat,mode:4}
    write(p,prim,chunks.length)
    const mesh=g.meshes.push({name:p.name,primitives:[prim]})-1
    scene.nodes.push(g.nodes.push({mesh,name:p.name,translation:p.origin})-1)
  }
  for (const m of g.materials) {
    if (m.name==='mat_cww_atlas') m.pbrMetallicRoughness.roughnessFactor=.68
    if (m.name.startsWith('mat_glass_')) m.pbrMetallicRoughness.baseColorFactor=[.16,.68,.81,.38]
  }
  const buffers=compact(g,chunks)
  const tris=g.meshes.flatMap(m=>m.primitives).reduce((s,p)=>s+g.accessors[p.indices].count/3,0)
  const bytes=saveGlb(path.join(out,file),g,buffers)
  return {key,tris,bytes}
}
const stats=[]
for (const [key,file] of Object.entries(manifest)) {
  // These are authored in Blender on their own. Running the
  // legacy fitting pass on them would silently restore the old models.
  if (['puffer_oxygen:','eel_generator:','fishing_net:','fish_farm:','respawn_beacon:','gear_bench:','defense_turret:','jellyfish_lamp:','sponge_filter:','crab_salvage:','oyster_farm:','otter_repair:','coral_wall:','snap_cannon:'].some(own=>key.startsWith(own))) continue
  if (!process.argv[2] || key.includes(process.argv[2])) stats.push(bake(key,file))
}
console.log('models',stats.length,'bytes',stats.reduce((s,r)=>s+r.bytes,0),'tris',stats.reduce((s,r)=>s+r.tris,0))
console.log(stats.filter(s=>s.tris>(s.key.startsWith('camp')?10000:5000)))
