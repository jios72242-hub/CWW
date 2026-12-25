// Portable double-click builds. Only Three's asset manager is redirected, never window.fetch.
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'vite'

const output = path.resolve(process.argv[2] ?? 'standalone')
fs.mkdirSync(output,{recursive:true})
const assetPath = 'public/assets/'
const uris = {}
const mime = {'.glb':'model/gltf-binary','.webp':'image/webp','.json':'application/json','.wasm':'application/wasm','.js':'application/javascript'}
function add(dir, prefix) {
  for (const file of fs.readdirSync(dir,{recursive:true})) {
    const abs=path.join(dir,file)
    if (!fs.statSync(abs).isFile()) continue
    const key=prefix + file.replaceAll('\\','/')
    uris[key]='data:'+mime[path.extname(file)]+';base64,'+fs.readFileSync(abs).toString('base64')
  }
}

async function pack(gallery) {
  const entry = gallery ? 'scripts/marine/gallery.mjs' : 'src/main.ts'
  const packed = await build({
    configFile: false, publicDir:false,base:'./',logLevel:'error',
    plugins: [{
      name:'cww-embed',enforce:'pre',
      resolveId(id) {if (id==='cww:files') return '\0cww:files'},
      load(id) {
        if(id==='\0cww:files') return `
          import {DefaultLoadingManager} from 'three'
          const uris=JSON.parse(document.getElementById('files').textContent)
          document.getElementById('files').remove()
          const lookup=url=>{
            const key=(url.startsWith('./')?url.slice(2):url).split('?')[0]
            return uris[key]||uris[key.replace(/^(legacy|preview)\\/assets\\/draco\\//,'assets/draco/')]||url
          }
          DefaultLoadingManager.setURLModifier(lookup)
          globalThis.cwwAsset=lookup
        `
      },
      transform(code,id) {
        if (id.endsWith('/'+entry)) return "import 'cww:files';\n"+code
        if (id.endsWith('/comicIcons.ts')) return code.replace(/'\.\/art\/[^']+\.webp'/g,s=>'globalThis.cwwAsset('+s+')')
        if (id.endsWith('/artPreload.ts') || id.endsWith('/clientHud.ts')) {
          return code.replace(/\$\{(?:base|artBase)\}art\/ui\/\$\{file\}/g,()=> '${globalThis.cwwAsset("art/ui/"+file)}')
        }
      }
    }],
    build: {
      target:'es2022',write:false,assetsInlineLimit:0,cssCodeSplit:false,
      rollupOptions:{input:path.resolve(entry),output:{format:'es',inlineDynamicImports:true}}
    }
  })
  const files=packed.output
  const js=files.find(o=>o.type==='chunk').code
  const css=files.filter(o=>o.fileName.endsWith('.css')).map(o=>o.source).join('\n')
  const name=gallery?'CWW-gallery.html':'CWW-game.html'
  const page=gallery?fs.readFileSync('scripts/marine/gallery.html','utf8'):fs.readFileSync('index.html','utf8')
  const html=page.replace('</head>',()=>'<style>'+css+'</style></head>')
    .replace(/<script type="module" src="[^"]+"><\/script>/,()=>'<script type="application/json" id="files">'+JSON.stringify(uris)+'</script>\n<script type="module">'+js.replace(/<\/script/gi,'<\\/script')+'</script>')
  fs.writeFileSync(path.join(output,name),html)
  console.log(name, Buffer.byteLength(html))
}
add(assetPath,'assets/')
add('public/art','art/')
if (process.argv[3]!=='gallery') await pack(false)
if (process.argv[3]!=='game') {
  add('scripts/marine/original','legacy/assets/models/')
  // Samples that the game does not have yet: gallery only, never part of the published site.
  add('scripts/marine/preview','preview/assets/models/')
  await pack(true)
}
