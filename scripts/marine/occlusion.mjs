// Cosine-weighted visibility, integrated over a Fibonacci sphere. Bake in linear RGB.
// Only the rigid shell casts. Moving parts, glass and lamps stay out of the occluder set.
import * as T from 'three'
export function bakeOcclusion(parts,camp) {
  const n=parts.reduce((s,p)=>s+p.arrays.POSITION.length/3,0)
  const pos=new Float32Array(n*3),normal=new Float32Array(n*3)
  const index=[]
  let at=0
  for (const p of parts) {
    pos.set(p.arrays.POSITION,3*at)
    normal.set(p.arrays.NORMAL,3*at)
    for(const i of p.index) index.push(i+at)
    at+=p.arrays.POSITION.length/3
  }
  const dim=camp?480:288, samples=56
  const depth=new Float32Array(dim*dim)
  const u=new Float32Array(n),v=new Float32Array(n),z=new Float32Array(n)
  const sum=new Float32Array(n),open=new Float32Array(n)
  const bounds=new T.Box3().setFromArray(pos)
  const center=bounds.getCenter(new T.Vector3())
  const scale=(dim-5)/bounds.getSize(new T.Vector3()).length()
  for (let k=0;k<samples;k++) {
    const y=(k+.5)*2/samples-1,r=Math.sqrt(1-y*y),a=2.39996323*k
    const dir=new T.Vector3(r*Math.cos(a),y,r*Math.sin(a))
    const right=new T.Vector3().crossVectors(dir,new T.Vector3(0,1,0)).normalize()
    const up=new T.Vector3().crossVectors(right,dir)
    depth.fill(-Infinity)
    for (let i=0;i<n;i++) {
      const x=pos[i*3]-center.x,y=pos[i*3+1]-center.y,d=pos[i*3+2]-center.z
      u[i]=dim*.5+scale*(x*right.x+y*right.y+d*right.z)
      v[i]=dim*.5+scale*(x*up.x+y*up.y+d*up.z)
      z[i]=(x*dir.x+y*dir.y+d*dir.z)*scale
    }
    for (let j=0;j<index.length;j+=3) {
      const a=index[j],b=index[j+1],c=index[j+2]
      const x=u[a],y=v[a],bx=u[b]-x,by=v[b]-y,cx=u[c]-x,cy=v[c]-y
      const area=bx*cy-cx*by
      if (Math.abs(area)<.001) continue
      const x0=Math.ceil(Math.min(x,u[b],u[c])),x1=Math.floor(Math.max(x,u[b],u[c]))
      const y0=Math.ceil(Math.min(y,v[b],v[c])),y1=Math.floor(Math.max(y,v[b],v[c]))
      for(let py=y0;py<=y1;py++) for(let px=x0;px<=x1;px++) {
        const f=((px-x)*cy-(py-y)*cx)/area
        const h=(bx*(py-y)-by*(px-x))/area
        if(f<0||h<0||f+h>1) continue
        const d=z[a]+(z[b]-z[a])*f+(z[c]-z[a])*h
        const idx=py*dim+px
        if(d>depth[idx]) depth[idx]=d
      }
    }
    for (let i=0;i<n;i++) {
      const x=normal[i*3],y=normal[i*3+1],d=normal[i*3+2]
      const weight=(x*dir.x+y*dir.y+d*dir.z)*(.75+.25*dir.y)
      if (weight<=0) continue
      const px=Math.round(u[i]+(x*right.x+y*right.y+d*right.z)*1.15)
      const py=Math.round(v[i]+(x*up.x+y*up.y+d*up.z)*1.15)
      sum[i]+=weight
      if (depth[py*dim+px]<z[i]+1.45) open[i]+=weight
    }
  }
  at=0
  for (const p of parts) {
    const color=p.arrays.COLOR_0??new Float32Array(p.arrays.POSITION.length).fill(1)
    for (let i=0;i<color.length;i+=3,at++) {
      const vis=Math.min(1,open[at]/Math.max(.01,sum[at]))
      const shade=.26+.74*vis
      color[i]*=shade
      color[i+1]*=.025+.975*shade
      color[i+2]*=.065+.935*shade
    }
    p.arrays.COLOR_0=color
  }
}
