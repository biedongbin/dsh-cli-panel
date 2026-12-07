import fs from 'node:fs'
let captured = null
globalThis.window = { __ModuleLoader__: { load: mod => { captured = mod } } }
new Function(fs.readFileSync(new URL('../client.js', import.meta.url),'utf8'))()

const React = {
  createElement: (t,p,...c)=>({type:t,props:p,children:c}),
  Fragment: 'Fragment', Component: class {}, useState: v => [v, ()=>{}],
  useEffect: ()=>{}, useRef: ()=>({}), useMemo: (f)=>f(), useCallback: f=>f,
}
const registrations = []
const effects = []
const ctx = {
  get: name => ({
    locale: { register: ()=>{}, bind: () => k => k },
    shortcuts: { register: def => { registrations.push('shortcut:'+def.id+':defaults='+Object.keys(def.defaults).length); return ()=>{} } },
    sessions: { list: { getSnapshot: ()=>({ids:[],byId:{}}), subscribe: ()=>()=>{} } },
    sidebarRight: { openResource: ()=>{}, openTab: ()=>{} },
    remote: { session: { modelCatalog: async ()=>({ok:false,error:{code:'x',message:'y'}}), selectModel: async ()=>({ok:true}) } },
    layout: { selectPanel: ()=>{} },
  }[name]),
  effect: (fn, label) => { effects.push(label); const d = fn(); return d },
  slots: { inject: (name, cb) => { const r = cb(); registrations.push('slot:'+name); return r }, register: (opts, comp) => { registrations.push('reg:'+opts.name+':'+(opts.key||opts.id)); return ()=>{} } },
  on: ()=>()=>{},
}
const mod = captured.factory(n => {
  if (n === 'react') return React
  throw new Error('unexpected require ' + n)
})
mod.apply(ctx)
console.log('id:', captured.id)
console.log('registrations:'); registrations.forEach(r => console.log('  ' + r))
console.log('effects:', effects.join(' | '))

// The build marker must match package.json, or a build silently mislabels itself.
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const marker = /const VERSION = '([^']+)'/.exec(fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8'))
if (marker === null) throw new Error('client.js has no VERSION constant')
if (!pkg.version.startsWith(marker[1])) {
  throw new Error(`version marker ${marker[1]} does not match package.json ${pkg.version}`)
}
console.log('version marker matches package.json:', marker[1])

// Every t('...') key must exist in the dictionaries, or the UI shows the raw key.
const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const usedKeys = new Set([
  ...source.matchAll(/(?<![A-Za-z])t\('([A-Za-z0-9_.-]+)'\)/g),
  // The registries carry labels as data; they are still translation keys.
  ...source.matchAll(/\b(?:hintKey|titleKey|labelKey): '([A-Za-z0-9_.-]+)'/g),
].map(match => match[1]))
const definedKeys = new Set([...source.matchAll(/^\s*'([A-Za-z0-9_.-]+)':/gm)].map(match => match[1]))
const missing = [...usedKeys].filter(key => !definedKeys.has(key))
if (missing.length > 0) throw new Error(`translation keys used but not defined: ${missing.join(', ')}`)
console.log('translation keys:', usedKeys.size, 'used, all defined')
