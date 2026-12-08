function e(){if(typeof WebAssembly>`u`)return;let e=WebAssembly;if(typeof e.Suspending==`function`&&typeof e.promising==`function`)return e}function t(){return e()!==void 0}new TextEncoder;const n=new TextDecoder,r=Symbol.for(`wasm-idle.sync-worker-channel.v1`);function i(){return{channels:/* @__PURE__ */ new Map,bufferOwners:new FinalizationRegistry(e=>v(e)),ownerPorts:/* @__PURE__ */ new Map,listeners:/* @__PURE__ */ new Set,endpoint:void 0,connected:!1,NativeXHR:globalThis.XMLHttpRequest}}const a=globalThis,o=a[r]??=i(),{channels:s,bufferOwners:c,ownerPorts:l,listeners:u,NativeXHR:d}=o;function f(){try{return globalThis.navigator?.serviceWorker}catch{return}}function p(e){if(e!==o.endpoint){o.endpoint=e;for(let e of u)e(!!o.endpoint)}}function m(e){if(e.data?.type!==`wasm-idle:read-sync-io`||e.source!==f()?.controller)return;let t=e.ports[0];if(!t)return;let n=new URL(e.data.url).searchParams.get(`owner`),r=n&&l.get(n);if(r){r.postMessage(e.data,[t]);return}h(e.data,t)}function h(e,t){let n=s.get(e.url),r=e=>{t.postMessage(e),t.close()};if(!n)return r({status:410});let i=n.queued.shift();if(i!==void 0)return r({status:200,value:i});if(n.eof)return r({status:410});if(e.poll)return r({status:204});if(n.reader)return r({status:409});let a=setTimeout(()=>n.reader?.({status:204}),8e3);n.reader=e=>{clearTimeout(a),n.reader=void 0,r(e)}}const g=typeof window>`u`?void 0:f();if(!o.connected&&g){o.connected=!0,g.addEventListener(`message`,m);let e=()=>{p();let e=g.controller;if(!e)return;let{port1:t,port2:n}=new MessageChannel,r=setTimeout(()=>t.close(),5e3);t.onmessage=({data:n})=>{if(clearTimeout(r),t.close(),g.controller!==e||typeof n?.clientId!=`string`)return;let i=new URL(`__wasm_idle_io__`,n.scope);i.origin===window.location.origin&&(i.searchParams.set(`client`,n.clientId),p(i.href))},e.postMessage({type:`wasm-idle:connect-sync-io`},[n])};g.addEventListener(`controllerchange`,e),e()}function _(e){if(!(e instanceof ArrayBuffer)||e.byteLength<8)return;let t=new DataView(e);if(t.getUint32(0)!==1464422193)return;let r=t.getUint32(4);if(!(r>e.byteLength-8))return n.decode(new Uint8Array(e,8,r))}function v(e){let t=typeof e==`string`?e:_(e);if(!t)return;typeof e!=`string`&&(c.unregister(e),new DataView(e).setUint32(0,0));let n=s.get(t);s.delete(t),n?.reader?.({status:410})}function y(e,t){let n=typeof e==`string`?e:_(e),r=n&&s.get(n);r&&!r.eof&&(t===null&&(r.eof=!0),r.reader?r.reader(t===null?{status:410}:{status:200,value:t}):t!==null&&r.queued.push(t))}function b(e,t=!0){let n=new URL(e);for(t||n.searchParams.set(`poll`,`1`);;){let e=new d;if(e.open(`POST`,n.href,!1),e.send(),e.getResponseHeader(`X-Wasm-Idle-IO`)!==`1`)throw Error(`Worker input requires the active wasm-idle service worker (HTTP ${e.status})`);if(e.status===200)return JSON.parse(e.responseText);if(e.status===410)return null;if(e.status!==204)throw Error(`Worker input read failed (HTTP ${e.status})`);if(!t)return``}}const x=e=>typeof globalThis.SharedArrayBuffer==`function`&&e instanceof SharedArrayBuffer,S=e=>x(e?.buffer),C=Int32Array.BYTES_PER_ELEMENT*2,w=new TextEncoder,T=new TextDecoder(`utf-8`,{ignoreBOM:!0}),E=e=>e instanceof Int32Array?e:new Int32Array(e),D=e=>new Uint8Array(e.buffer,e.byteOffset+C,e.byteLength-C),ee=(e,t)=>{let n=new Uint8Array(t),{read:r,written:i}=w.encodeInto(e,n);if(e.length>0&&r===0)throw RangeError(`Stdin buffer payload cannot fit the next UTF-8 character`);return{bytes:n.subarray(0,i),rest:e.slice(r)}},te=(e,t)=>{if(!e.length)return!1;let n=E(t),r=_(n.buffer);if(r)return y(r,e.shift()),!0;let i=D(n),a=e[0],{bytes:o,rest:s}=ee(a,i.length);return i.fill(0),i.set(o),Atomics.store(n,1,o.length),Atomics.add(n,0,1),Atomics.notify(n,0),s?e[0]=s:e.shift(),!0},ne=e=>{let t=E(e),n=Atomics.load(t,1);if(n===-1)return null;let r=D(t);return T.decode(r.slice(0,n))},re=(e,t)=>{if(!e)return null;if(!S(e)){let n=_(e.buffer);return n?(t(),b(n)):null}let n=Atomics.load(e,0);for(t();;)if(Atomics.wait(e,0,n,100)===`not-equal`)return ne(e)};function O(e){return e.reason===void 0?new DOMException(`Runtime asset load aborted`,`AbortError`):e.reason}var k=class extends Error{code;phase;runtimeId;profileId;recoverable;constructor(e,t){super(e,{cause:t.cause}),this.name=`WasmIdleError`,this.code=t.code,this.phase=t.phase,this.runtimeId=t.runtimeId,this.profileId=t.profileId,this.recoverable=t.recoverable??!1}},A=class extends k{constructor(e,t={}){super(e,{...t,code:`runtime-configuration`,phase:t.phase??`configuration`,recoverable:t.recoverable??!1}),this.name=`RuntimeConfigurationError`}},j=class extends k{constructor(e,t={}){super(e,{...t,code:`asset-integrity`,phase:t.phase??`asset`,recoverable:t.recoverable??!1}),this.name=`AssetIntegrityError`}},ie=class extends k{limit;actual;constructor(e,t){super(e,{...t,code:`output-limit`,phase:t.phase??`execute`,recoverable:t.recoverable??!0}),this.name=`OutputLimitError`,this.limit=t.limit,this.actual=t.actual}},M=class extends k{constructor(e,t={}){super(e,{...t,code:`protocol`,phase:t.phase??`protocol`,recoverable:t.recoverable??!1}),this.name=`ProtocolError`}};const ae=/* @__PURE__ */ new Set([`application/javascript`,`text/javascript`]);async function N(e){let t=e.stage??`compressed`,n={runtimeId:e.runtimeId,profileId:e.profileId};if(!e.asset||e.asset.includes(`\0`))throw new j(`Runtime asset identity must be a non-empty safe string`,n);if(!ArrayBuffer.isView(e.bytes)||Object.prototype.toString.call(e.bytes)!==`[object Uint8Array]`)throw new j(`Runtime asset ${e.asset} did not provide byte data`,n);let r,i,a;if(typeof e.expected==`string`){if(t===`uncompressed`)throw new j(`Runtime asset ${e.asset} is missing uncompressed integrity metadata`,n);r=e.expected}else if(e.expected&&typeof e.expected==`object`){if(t===`compressed`)r=e.expected.sha256,i=e.expected.bytes,e.expected.uncompressedSha256===void 0&&e.expected.uncompressedBytes===void 0&&(a=e.expected.mediaType);else{if(e.expected.uncompressedSha256===void 0||e.expected.uncompressedBytes===void 0)throw new j(`Runtime asset ${e.asset} is missing uncompressed integrity metadata`,n);r=e.expected.uncompressedSha256,i=e.expected.uncompressedBytes,a=e.expected.mediaType}}else throw new j(`Runtime asset ${e.asset} has invalid integrity metadata`,n);if(!/^[a-f0-9]{64}$/u.test(r))throw new j(`Runtime asset ${e.asset} has an invalid expected ${t} SHA-256 digest`,n);if(i!==void 0&&(!Number.isSafeInteger(i)||i<0))throw new j(`Runtime asset ${e.asset} has an invalid expected ${t} byte size`,n);if(i!==void 0&&e.bytes.byteLength!==i)throw new j(`Runtime asset ${e.asset} ${t} size mismatch: expected ${i} bytes, received ${e.bytes.byteLength}`,n);if(a!==void 0){if(!a.includes(`/`))throw new j(`Runtime asset ${e.asset} has an invalid expected MIME type`,n);let t=e.mimeType?.split(`;`,1)[0]?.trim().toLowerCase()||`missing`,r=a.trim().toLowerCase();if(t!==r&&!(ae.has(t)&&ae.has(r)))throw new j(`Runtime asset ${e.asset} MIME type mismatch: expected ${r}, received ${t}`,n)}if(!globalThis.crypto?.subtle)throw new j(`Web Crypto SHA-256 is unavailable`,n);let o=e.bytes.byteOffset===0&&e.bytes.byteLength===e.bytes.buffer.byteLength&&e.bytes.buffer instanceof ArrayBuffer?e.bytes.buffer:Uint8Array.from(e.bytes).buffer,s=new Uint8Array(await globalThis.crypto.subtle.digest(`SHA-256`,o)),c=Array.from(s,e=>e.toString(16).padStart(2,`0`)).join(``);if(c!==r)throw new j(`Runtime asset ${e.asset} ${t} SHA-256 mismatch: expected ${r}, received ${c}`,n);return Object.freeze({asset:e.asset,stage:t,sha256:c,bytes:e.bytes.byteLength,mediaType:a?e.mimeType?.split(`;`,1)[0]?.trim().toLowerCase():void 0})}const oe=67108864;function se(e){let t=Object.freeze(ue(e)),n=async e=>{if(!(!t.enabled||typeof e!=`string`||!e||e.length>65536))try{let n=await crypto.subtle.digest(`SHA-256`,new TextEncoder().encode(e)),r=Array.from(new Uint8Array(n),e=>e.toString(16).padStart(2,`0`)).join(``);return{url:`https://wasm-idle.invalid/.generated-assets/${t.namespace}/${r}`,validationKey:`generated-v1:${r}`}}catch{return}},r=(e,t)=>e.references.some(e=>e.url===t.url&&e.validationKey===t.validationKey);return Object.freeze({async read(e,i){I(i);let a=await n(e);if(a)return B(t,i,async(e,n,i)=>{let o=(await ye(n)).find(e=>r(e,a));if(!o||o.bytes>Math.min(t.maxEntryBytes,t.maxBytes,oe))return;let s=await e.match(L(t,o.sha256));try{if(!s)throw Error(`Generated artifact body is missing`);let e=await Se(s,o.bytes,i);await R(N({asset:a.url,bytes:e,expected:o}),i),I(i);try{_e(o,{...a,sha256:o.sha256,bytes:o.bytes},t),await z(n,`readwrite`,e=>e.put(o))}catch{}return e}catch{I(i),await be(e,n,t,o);return}})},async write(e,i,a){if(I(a),!he(t)||!i.byteLength||i.byteLength>Math.min(t.maxBytes,t.maxEntryBytes,oe))return!1;let o=await n(e);if(!o)return!1;let s=Uint8Array.from(i),c;try{c=Array.from(new Uint8Array(await crypto.subtle.digest(`SHA-256`,s)),e=>e.toString(16).padStart(2,`0`)).join(``)}catch{return!1}return await B(t,a,async(e,n)=>{let i=await ye(n),l=new Set(i.map(e=>L(t,e.sha256)));for(let t of await e.keys())l.has(t.url)||await e.delete(t);for(let a of i)a.sha256!==c&&r(a,o)&&(a.references=a.references.filter(e=>e.url!==o.url||e.validationKey!==o.validationKey),a.references.length?await z(n,`readwrite`,e=>e.put(a)):await be(e,n,t,a));i=await ye(n);let u=i.find(e=>e.sha256===c),d=u??{sha256:c,bytes:s.byteLength,lastUsed:0,references:[]};if(d.bytes!==s.byteLength||(_e(d,{...o,sha256:c,bytes:s.byteLength},t),!await we(e,n,t,i,u?0:s.byteLength,+!u,c)))return!1;I(a),await e.put(L(t,c),new Response(s,{headers:{"Content-Type":`application/octet-stream`,"Content-Length":String(s.byteLength)}}));try{await z(n,`readwrite`,e=>e.put(d))}catch(n){throw u||await e.delete(L(t,c)),n}return!0})??!1},async remove(e,i){let a=await n(e);a&&await B(t,i,async(e,n)=>{for(let i of await ye(n))r(i,a)&&(i.references=i.references.filter(e=>e.url!==a.url||e.validationKey!==a.validationKey),i.references.length?await z(n,`readwrite`,e=>e.put(i)):await be(e,n,t,i))})}})}const P=Object.freeze({enabled:!0,maxBytes:536870912,maxEntryBytes:536870912,maxEntries:4096,storageReserveBytes:67108864,eviction:`lru`,namespace:`wasm-idle`,version:`1.6.0`}),ce=3e3,le=/* @__PURE__ */ new Set;let F={};function ue(...e){return de([F,...e])}function de(e){let t={...P};for(let n of e)if(n===!1)t.enabled=!1;else if(n)for(let[e,r]of Object.entries(n))r!==void 0&&Object.hasOwn(P,e)&&(t[e]=r);for(let e of[`maxBytes`,`maxEntryBytes`,`maxEntries`,`storageReserveBytes`])if(!Number.isSafeInteger(t[e])||t[e]<0)throw TypeError(`Invalid asset cache ${e}`);if(typeof t.enabled!=`boolean`||![`lru`,`none`].includes(t.eviction))throw TypeError(`Invalid asset cache policy`);if(typeof t.namespace!=`string`||!/^[a-zA-Z0-9._-]{1,100}$/u.test(t.namespace))throw TypeError(`Invalid asset cache namespace`);if(typeof t.version!=`string`||!t.version||t.version.length>256)throw TypeError(`Invalid asset cache version`);return t}function I(e){if(e?.aborted)throw e.reason===void 0?new DOMException(`Aborted`,`AbortError`):e.reason}function fe(e){return typeof e.url==`string`&&e.url.length>0&&e.url.length<=8192&&!e.url.includes(`\0`)&&typeof e.sha256==`string`&&/^[a-f0-9]{64}$/u.test(e.sha256)&&(e.bytes===void 0||Number.isSafeInteger(e.bytes)&&e.bytes>=0)&&(e.validationKey===void 0||typeof e.validationKey==`string`&&e.validationKey.length<=8192)&&(e.version===void 0||typeof e.version==`string`&&e.version.length>0&&e.version.length<=256)}function pe(e){let t={...e};if(!fe(t))throw TypeError(`Invalid runtime asset integrity identity`);return t}function me(e){return`wasm-idle-assets-v1:${e.namespace}`}function L(e,t){return`https://wasm-idle.invalid/.runtime-assets/${e.namespace}/${t}`}function he(e){try{return e.enabled&&e.maxBytes>0&&e.maxEntryBytes>0&&e.maxEntries>0&&globalThis.caches!==void 0&&globalThis.indexedDB!==void 0&&typeof globalThis.navigator?.locks?.request==`function`}catch{return!1}}function R(e,t){return new Promise((n,r)=>{let i=()=>{t.removeEventListener(`abort`,i),r(t.reason)};e.then(e=>{t.removeEventListener(`abort`,i),t.aborted?r(t.reason):n(e)},e=>{t.removeEventListener(`abort`,i),r(e)}),t.aborted?i():t.addEventListener(`abort`,i,{once:!0})})}function ge(e,t){return I(t),new Promise((n,r)=>{let i=!1,a=indexedDB.open(e,1),o=()=>{i=!0,t.removeEventListener(`abort`,o),r(t.reason)};t.addEventListener(`abort`,o,{once:!0}),a.onupgradeneeded=()=>{i?a.transaction?.abort():a.result.createObjectStore(`assets`,{keyPath:`sha256`})},a.onsuccess=()=>{t.removeEventListener(`abort`,o),i?a.result.close():(i=!0,n(a.result))},a.onerror=()=>{t.removeEventListener(`abort`,o),i=!0,r(a.error)}})}function z(e,t,n){return I(e.signal),new Promise((r,i)=>{let a=e.connection.transaction(`assets`,t),o=()=>{try{a.abort()}catch{}},s=setTimeout(o,ce);e.signal.addEventListener(`abort`,o,{once:!0});let c=()=>{clearTimeout(s),e.signal.removeEventListener(`abort`,o)},l;try{l=n(a.objectStore(`assets`))}catch(e){c();try{a.abort()}catch{}i(e);return}a.oncomplete=()=>{c(),e.signal.aborted?i(e.signal.reason):r(l.result)},a.onabort=()=>{c(),i(e.signal.aborted?e.signal.reason:a.error??/* @__PURE__ */ Error(`Asset cache database transaction failed`))}})}async function B(e,t,n,r=`exclusive`){if(I(t),!he(e))return;let i=new AbortController,a=()=>i.abort(t?.reason);t?.addEventListener(`abort`,a,{once:!0});let o=me(e),s=setTimeout(()=>{le.add(o),i.abort(/* @__PURE__ */ Error(`Asset cache lock timed out`))},le.has(o)?ce:3e4);try{return await R(navigator.locks.request(o,{signal:i.signal,mode:r},async()=>{let t=i.signal;le.delete(o),I(t),clearTimeout(s),s=setTimeout(()=>i.abort(/* @__PURE__ */ Error(`Asset cache operation timed out`)),ce);let r=await ge(me(e),t);try{I(t);let i=await R(caches.open(me(e)),t);I(t);let a=await n({match:(...e)=>(I(t),R(i.match(...e),t)),keys:(...e)=>(I(t),R(i.keys(...e),t)),put:async(...e)=>{I(t),await i.put(...e),I(t)},delete:async(...e)=>{I(t);let n=await i.delete(...e);return I(t),n}},{connection:r,signal:t},t);return I(t),a}finally{r.close()}}),i.signal)}catch{I(t);return}finally{clearTimeout(s),t?.removeEventListener(`abort`,a)}}function _e(e,t,n){let r=t.version??n.version;if(!e.references.some(e=>e.version===r&&e.url===t.url&&e.validationKey===t.validationKey)){if(e.references.length>=4096)throw Error(`Asset cache reference limit reached`);e.references.push({version:r,url:t.url,validationKey:t.validationKey})}e.lastUsed=Date.now()}function ve(e){return!!e&&/^[a-f0-9]{64}$/u.test(e.sha256)&&Number.isSafeInteger(e.bytes)&&e.bytes>=0&&Number.isFinite(e.lastUsed)&&Array.isArray(e.references)&&e.references.length<=4096&&e.references.every(e=>typeof e?.version==`string`&&typeof e.url==`string`&&(e.validationKey===void 0||typeof e.validationKey==`string`))}async function ye(e){let t=await z(e,`readonly`,e=>e.getAll());for(let n of t)ve(n)||await z(e,`readwrite`,e=>e.delete(n.sha256));return t.filter(ve)}async function be(e,t,n,r){await e.delete(L(n,r.sha256)),await z(t,`readwrite`,e=>e.delete(r.sha256))}async function xe(e){try{return I(e),await R(Promise.resolve(navigator.storage?.estimate?.()),e)}catch{I(e);return}}async function Se(e,t,n){I(n);let r=e.body?.getReader();if(!r)return/* @__PURE__ */ new Uint8Array;let i=[],a=0;try{for(;;){I(n);let{done:e,value:o}=await R(r.read(),n);if(e)break;if(a+=o.byteLength,a>t)throw Error(`Cached asset exceeds expected size`);i.push(o)}}catch(e){throw r.cancel().catch(()=>{}),e}finally{r.releaseLock()}let o=new Uint8Array(a),s=0;for(let e of i)o.set(e,s),s+=e.byteLength;return o}async function Ce(e,t,n){let r=await xe(n);return typeof r?.quota!=`number`||typeof r.usage!=`number`||!Number.isFinite(r.quota)||!Number.isFinite(r.usage)?e.maxBytes:Math.max(0,Math.min(e.maxBytes,r.quota-r.usage+t-e.storageReserveBytes))}async function we(e,t,n,r,i,a,o){let s=r.reduce((e,t)=>e+t.bytes,0),c=r.length,l=await Ce(n,s,t.signal);if(i>l||a>n.maxEntries)return!1;let u=()=>s+i<=l&&c+a<=n.maxEntries;if(u())return!0;if(n.eviction===`none`)return!1;for(let i of[...r].sort((e,t)=>e.lastUsed-t.lastUsed||e.sha256.localeCompare(t.sha256)))if(i.sha256!==o&&(await be(e,t,n,i),s-=i.bytes,c--,u()))return!0;return u()}async function Te(e){e={...e,identity:pe(e.identity)};let t=ue(e.cache);if(I(e.signal),!t.enabled||e.identity.bytes!==void 0&&e.identity.bytes>Math.min(t.maxBytes,t.maxEntryBytes))return;let n=Symbol(`invalid cached asset body`),r=r=>async(i,a,o)=>{let s=await z(a,`readonly`,t=>t.get(e.identity.sha256));if(!s||!ve(s)||s.sha256!==e.identity.sha256||s.bytes>Math.min(t.maxBytes,t.maxEntryBytes)||e.identity.bytes!==void 0&&e.identity.bytes!==s.bytes||e.identity.validationKey!==void 0&&!s.references.some(t=>t.url===e.identity.url&&t.validationKey===e.identity.validationKey))return;let c=await i.match(L(t,e.identity.sha256));if(!c){if(!r)return n;await z(a,`readwrite`,e=>e.delete(s.sha256));return}let l;try{l=await Se(c,Math.min(s.bytes,t.maxBytes,t.maxEntryBytes),o),await R(N({asset:e.identity.url,bytes:l,expected:{sha256:e.identity.sha256,bytes:e.identity.bytes??s.bytes}}),o)}catch{if(I(o),!r)return n;await be(i,a,t,s);return}I(e.signal);try{await z(a,`readwrite`,n=>{let r=n.get(s.sha256);return r.onsuccess=()=>{try{let i=r.result;if(!i||!ve(i))return;_e(i,e.identity,t),n.put(i)}catch{try{n.transaction.abort()}catch{}}},r})}catch{}return l},i=await B(t,e.signal,r(!1),`shared`);if(i!==n)return i;let a=await B(t,e.signal,r(!0));return a===n?void 0:a}async function Ee(e){e={...e,identity:pe(e.identity)};let t=ue(e.cache);if(I(e.signal),!t.enabled||!he(t)||e.bytes.byteLength>Math.min(t.maxBytes,t.maxEntryBytes))return!1;let n=Uint8Array.from(e.bytes);return await N({asset:e.identity.url,bytes:n,expected:{sha256:e.identity.sha256,bytes:e.identity.bytes}}),I(e.signal),await B(t,e.signal,async(r,i)=>{let a=await ye(i),o=new Set(a.map(e=>L(t,e.sha256)));for(let e of await r.keys())o.has(e.url)||await r.delete(e);let s=a.find(t=>t.sha256===e.identity.sha256),c=s??{sha256:e.identity.sha256,bytes:n.byteLength,lastUsed:0,references:[]};if(c.bytes!==n.byteLength||(_e(c,e.identity,t),!await we(r,i,t,a,s?0:n.byteLength,+!s,c.sha256)))return!1;I(e.signal),await r.put(L(t,c.sha256),new Response(n,{headers:{"Content-Type":`application/octet-stream`,"Content-Length":String(n.byteLength)}}));try{await z(i,`readwrite`,e=>e.put(c))}catch(e){throw s||await r.delete(L(t,c.sha256)),e}return!0})??!1}var V=class extends Error{code;path;limit;actual;constructor(e,t,n={}){super(t),this.name=`WorkspaceValidationError`,this.code=e,this.path=n.path,this.limit=n.limit,this.actual=n.actual}};const De=Object.freeze({maxFiles:256,maxFileBytes:2097152,maxTotalBytes:8388608,maxPathBytes:1024,caseSensitive:!1}),Oe=new TextEncoder,ke=/^[a-z][a-z0-9+.-]*:/iu,Ae=/[\u0000-\u001f\u007f]/u,je=Object.getPrototypeOf(Uint8Array.prototype),Me=Object.getOwnPropertyDescriptor(je,Symbol.toStringTag).get,Ne=Object.getOwnPropertyDescriptor(je,`byteLength`).get,Pe=Object.getOwnPropertyDescriptor(je,`byteOffset`).get,Fe=Object.getOwnPropertyDescriptor(je,`buffer`).get;function Ie(e){let t={maxFiles:e.maxFiles??De.maxFiles,maxFileBytes:e.maxFileBytes??De.maxFileBytes,maxTotalBytes:e.maxTotalBytes??De.maxTotalBytes,maxPathBytes:e.maxPathBytes??De.maxPathBytes,caseSensitive:e.caseSensitive??De.caseSensitive};for(let e of[`maxFiles`,`maxFileBytes`,`maxTotalBytes`,`maxPathBytes`]){let n=t[e];if(!Number.isSafeInteger(n)||n<0)throw new V(`invalid-limit`,`Workspace limit ${e} must be a non-negative safe integer`)}if(typeof t.caseSensitive!=`boolean`)throw new V(`invalid-limit`,`Workspace limit caseSensitive must be a boolean`);return t}function Le(e,t=`portable`){if(typeof e!=`string`||e.length===0||e.startsWith(`/`)||(t===`posix`?e.includes(`\0`):e.startsWith(`\\`)||ke.test(e)||Ae.test(e)))throw new V(`invalid-path`,`Invalid workspace path: ${e}`,{path:e});let n=t===`posix`?e:e.replaceAll(`\\`,`/`);if(n.split(`/`).some(e=>e.length===0||e===`.`||e===`..`))throw new V(`invalid-path`,`Invalid workspace path: ${e}`,{path:e});return n}function Re(e,t={},n=`portable`){let r=Ie(t);if(e.length>r.maxFiles)throw new V(`file-count-limit`,`Workspace contains ${e.length} files; limit is ${r.maxFiles}`,{limit:r.maxFiles,actual:e.length});let i=/* @__PURE__ */ new Set,a=/* @__PURE__ */ new Map,o=/* @__PURE__ */ new Map,s=/* @__PURE__ */ new Map,c=0;return e.map(e=>{let t=Le(e.path,n),l=Oe.encode(t).byteLength;if(l>r.maxPathBytes)throw new V(`path-size-limit`,`Workspace path ${t} is ${l} bytes; limit is ${r.maxPathBytes}`,{path:t,limit:r.maxPathBytes,actual:l});if(i.has(t))throw new V(`duplicate-path`,`Duplicate workspace path: ${t}`,{path:t});if(i.add(t),!r.caseSensitive){let e=t.toLowerCase(),n=a.get(e);if(n&&n!==t)throw new V(`case-collision`,`Workspace paths differ only by case: ${n} and ${t}`,{path:t});a.set(e,t)}let u=r.caseSensitive?t:t.toLowerCase(),d=s.get(u);if(d)throw new V(`path-prefix-collision`,`Workspace path ${t} is both a file and a parent directory of ${d}`,{path:t});let f=u.indexOf(`/`);for(;f!==-1;){let e=u.slice(0,f),n=o.get(e);if(n)throw new V(`path-prefix-collision`,`Workspace path ${n} is both a file and a parent directory of ${t}`,{path:t});s.has(e)||s.set(e,t),f=u.indexOf(`/`,f+1)}o.set(u,t);let p=e.content,m,h;if(typeof p==`string`)m=Oe.encode(p).byteLength;else if(ArrayBuffer.isView(p)&&Me.call(p)===`Uint8Array`)m=Ne.call(p),h={buffer:Fe.call(p),byteOffset:Pe.call(p)};else throw new V(`invalid-content`,`Workspace file ${e.path} must contain a string or Uint8Array`,{path:e.path});if(m>r.maxFileBytes)throw new V(`file-size-limit`,`Workspace file ${t} is ${m} bytes; limit is ${r.maxFileBytes}`,{path:t,limit:r.maxFileBytes,actual:m});if(c+=m,c>r.maxTotalBytes)throw new V(`total-size-limit`,`Workspace is ${c} bytes; limit is ${r.maxTotalBytes}`,{limit:r.maxTotalBytes,actual:c});return{...e,path:t,content:typeof p==`string`?p:new Uint8Array(new Uint8Array(h.buffer,h.byteOffset,m))}})}const ze=new TextDecoder(`utf-8`,{fatal:!0}),Be=/^[A-Za-z0-9][A-Za-z0-9._+-]*\.(?:whl|tar|zip)$/u;function Ve(e){let t;try{t=JSON.parse(ze.decode(e))}catch{throw new M(`Python runtime lock file is not valid UTF-8 JSON`,{phase:`asset`,runtimeId:`python`})}if(typeof t!=`object`||!t||!(`packages`in t)||typeof t.packages!=`object`||t.packages===null||Array.isArray(t.packages))throw new M(`Python runtime lock file has an invalid packages map`,{phase:`asset`,runtimeId:`python`});let n=Object.values(t.packages);if(n.length>4096)throw new M(`Python runtime lock file has too many package assets`,{phase:`asset`,runtimeId:`python`});let r=/* @__PURE__ */ new Set;for(let e of n){if(typeof e!=`object`||!e||!(`file_name`in e))throw new M(`Python runtime lock file has an invalid package entry`,{phase:`asset`,runtimeId:`python`});let t=e.file_name;if(typeof t!=`string`||t.length>1024||!Be.test(t))throw new M(`Python runtime lock file has an unsafe package asset name`,{phase:`asset`,runtimeId:`python`});r.add(t)}return{lock:t,packageAssets:r}}const He=Object.freeze([Object.freeze({fileName:`apecode-0.1.0-py3-none-any.whl`,bytes:7484,sha256:`30aecb8eeff9a40cd55bb5fe5c18104f6c8308bdba9e71ac0b95d077badae30c`})]),Ue=e=>e.byteLength>=2&&e[0]===31&&e[1]===139;function We(e,t,n,r,i){let a=t+n.byteLength;if(a>e.byteLength){let n=new Uint8Array(Math.min(r,Math.max(a,e.byteLength*2,i)));t>0&&n.set(e.subarray(0,t)),e=n}return e.set(n,t),e}async function Ge(e,t,n,r,i=0){let a=e.getReader(),o=r,s=!1;if(o?.aborted){s=!0;let e=O(o);try{Promise.resolve(a.cancel(e)).catch(()=>{})}catch{}try{a.releaseLock()}catch{}throw e}let c,l=o?new Promise((e,t)=>{c=()=>{if(s)return;s=!0;let e=O(o);try{Promise.resolve(a.cancel(e)).catch(()=>{})}catch{}t(e)},o.addEventListener(`abort`,c,{once:!0})}):void 0,u=new Uint8Array(i?0:Math.min(65536,n)),d=0,f=!1,p,m;try{for(Ke(o);;){let e=a.read(),{done:r,value:s}=l?await Promise.race([e,l]):await e;if(Ke(o),r)break;if(!s)continue;let c=d+s.byteLength;if(c>n)throw Error(`Runtime asset ${t} decompressed size exceeds the ${n} byte limit`);u=We(u,d,s,n,i),d=c}Ke(o),p=u.subarray(0,d),f=!0}catch(e){if(o?.aborted)throw O(o);if(!s){s=!0;try{Promise.resolve(a.cancel(e)).catch(()=>{})}catch{}}throw e}finally{c&&o?.removeEventListener(`abort`,c);try{a.releaseLock()}catch(e){f&&(m={error:e})}}if(m)throw m.error;return p}function Ke(e){if(e?.aborted)throw O(e)}async function qe(e,t=`runtime asset`,n=134217728,r){if(!Number.isSafeInteger(n)||n<0)throw Error(`Runtime asset decompression limit must be a non-negative safe integer`);if(Ke(r),!Ue(e)){if(e.byteLength>n)throw Error(`Runtime asset ${t} decompressed size exceeds the ${n} byte limit`);return e}if(typeof DecompressionStream!=`function`)throw Error(`Failed to decompress runtime asset ${t}: DecompressionStream('gzip') is unavailable`);try{let i=Uint8Array.from(e),a=new ReadableStream({start(e){e.enqueue(i),e.close()}}),o=new DecompressionStream(`gzip`);return await Ge(a.pipeThrough({readable:o.readable,writable:o.writable}),t,n,r)}catch(e){throw r?.aborted?O(r):Error(`Failed to decompress runtime asset ${t}: ${e instanceof Error?e.message:String(e)}`)}}const H=e=>e.reason??new DOMException(`Runtime asset load aborted`,`AbortError`),Je=(e,t)=>{try{Promise.resolve(e.cancel(t)).catch(()=>void 0)}catch{}};async function Ye(e,{asset:t,maxAssetBytes:n,total:r,signal:i,onProgress:a}){let o=()=>/* @__PURE__ */ Error(`Runtime asset ${t} exceeds the ${n} byte limit`);try{if(!Number.isSafeInteger(n)||n<=0)throw TypeError(`Runtime asset maxAssetBytes must be a positive safe integer`);if(r!==void 0&&(!Number.isSafeInteger(r)||r<0))throw TypeError(`Runtime asset total must be a non-negative safe integer`);if(r!==void 0&&r>n)throw o();if(i?.aborted)throw H(i)}catch(t){throw e.body&&Je(e.body,t),t}let s=e.headers.get(`content-type`),c={status:200,headers:s?{"Content-Type":s}:void 0};if(!e.body){let t,s=i?new Promise((e,n)=>{t=()=>n(H(i)),i.addEventListener(`abort`,t,{once:!0})}):void 0;try{let t=e.arrayBuffer(),l=s?await Promise.race([t,s]):await t;if(i?.aborted)throw H(i);if(l.byteLength>n)throw o();if(a?.(l.byteLength,r??l.byteLength),i?.aborted)throw H(i);return new Response(l,c)}finally{t&&i?.removeEventListener(`abort`,t)}}let l=e.body.getReader(),u=!1,d=!1,f=0,p,m=()=>{d||(d=!0,l.releaseLock())},h=()=>i?.removeEventListener(`abort`,v),g=e=>{if(!u){u=!0,h(),Je(l,e);try{m()}catch{}}},_=e=>{u||(g(e),p.error(e))},v=()=>{i&&_(H(i))},y=new ReadableStream({start(e){p=e,i?.addEventListener(`abort`,v,{once:!0}),i?.aborted&&v()},async pull(e){if(!u)try{let{done:t,value:s}=await l.read();if(u)return;if(i?.aborted)throw H(i);if(t){if(m(),a?.(f,r??f),u)return;u=!0,h(),e.close();return}if(!s)return;let c=f+s.byteLength;if(!Number.isSafeInteger(c)||c>n)throw o();f=c,a?.(f,r),u||e.enqueue(s)}catch(e){_(i?.aborted?H(i):e)}},cancel(e){g(e)}},{highWaterMark:0});return new Response(y,c)}const Xe=new TextDecoder,Ze=/^[A-Za-z0-9][A-Za-z0-9._+-]*$/u,Qe=globalThis.fetch.bind(globalThis),$e=globalThis.XMLHttpRequest;let U=null,W=null,et=/* @__PURE__ */ new Map,tt=!1,nt=0;const rt=/* @__PURE__ */ new Map,G=/* @__PURE__ */ new Map,K=(e,t)=>{try{Promise.resolve(e.body?.cancel(t)).catch(()=>void 0)}catch{}},it=()=>{if(!U)return null;let e=globalThis.location?.origin,t=globalThis.location?.href,n=e&&e!==`null`?`${e}/`:t?.startsWith(`blob:`)?t.slice(5):t||`http://localhost/`,r;try{r=new URL(U.baseUrl,n)}catch{throw Error(`Runtime asset base URL is invalid: ${U.baseUrl}`)}if(r.protocol!==`http:`&&r.protocol!==`https:`)throw Error(`Runtime asset base URL must use HTTP(S): ${U.baseUrl}`);if(r.username||r.password||r.hash||r.search)throw Error(`Runtime asset base URL must not include credentials, a query, or a fragment: ${U.baseUrl}`);return r.pathname.endsWith(`/`)||(r.pathname+=`/`),r},at=e=>{let t=e.buffer;return e.byteOffset===0&&e.byteLength===t.byteLength?t:t.slice(e.byteOffset,e.byteOffset+e.byteLength)},ot=e=>{let t=it();if(!t)return null;try{return typeof e==`string`?new URL(e,t).href:e instanceof URL?e.href:e.url}catch{return null}},st=e=>{if(!W)return!1;let t;try{t=new URL(e)}catch{return!1}return t.protocol===W.protocol&&t.origin===W.origin&&t.pathname.startsWith(W.pathname)},ct=e=>{let t=it();if(!t)return null;let n;try{n=new URL(e,t)}catch{return null}return n.protocol!==`http:`&&n.protocol!==`https:`||n.username||n.password||n.hash||/%2f|%5c/iu.test(n.pathname)?null:et.get(n.href)||(st(n.href)||n.origin!==t.origin||!n.pathname.startsWith(t.pathname)?null:`${n.pathname.slice(t.pathname.length)}${n.search}`)},lt=e=>ct(e)!==null,ut=async e=>{let t=++nt;return await new Promise((n,r)=>{rt.set(t,{resolve:n,reject:r}),self.postMessage({assetRequest:{id:t,asset:e}})})},dt=async(e,t,n,r)=>{let i=ot(e);if(!i||ct(i)!==t||!U)throw Error(`Untracked runtime asset request`);let a=U.maxAssetBytes??134217728;r?.throwIfAborted();let o=await Qe(i,{credentials:`omit`,redirect:`error`,referrerPolicy:`no-referrer`,...n?{integrity:n}:{},...r?{signal:r}:{}});if(r?.aborted&&(K(o,r.reason),r.throwIfAborted()),o.url){let e;try{e=new URL(o.url)}catch{let e=/* @__PURE__ */ Error(`Runtime asset response URL is invalid: ${o.url}`);throw K(o,e),e}if(e.href!==i){let t=/* @__PURE__ */ Error(`Runtime asset response URL mismatch: expected ${i}, received ${e.href}`);throw K(o,t),t}}if(!o.ok){let e=/* @__PURE__ */ Error(`Failed to load ${t}: ${o.status}`);throw K(o,e),e}let s=o.headers.get(`content-length`),c;if(s!==null){let e=Number(s);if(!/^\d+$/u.test(s.trim())||!Number.isSafeInteger(e)){let e=/* @__PURE__ */ Error(`Runtime asset ${t} has an invalid Content-Length`);throw K(o,e),e}c=e||void 0}if(c!==void 0&&c>a){let e=/* @__PURE__ */ Error(`Runtime asset ${t} exceeds the ${a} byte limit`);throw K(o,e),e}let l=o.headers.get(`content-type`)||void 0;return{response:o,maxAssetBytes:a,total:c,mimeType:l}},ft=async(e,t,n)=>{let{response:r,maxAssetBytes:i,total:a,mimeType:o}=await dt(e,t,n);if(!r.body){let e=new Uint8Array(await r.arrayBuffer());if(e.byteLength>i)throw Error(`Runtime asset ${t} exceeds the ${i} byte limit`);return self.postMessage({assetProgress:{asset:t,loaded:e.byteLength,total:a??e.byteLength}}),{bytes:e,mimeType:o}}let s=r.body.getReader(),c=!1,l=e=>{if(!c){c=!0;try{Promise.resolve(s.cancel(e)).catch(()=>void 0)}catch{}}},u=0,d,f;try{for(d=new Uint8Array(a||Math.min(65536,i));;){let{done:e,value:n}=await s.read();if(e)break;if(!n)continue;let r=u+n.byteLength;if(r>i){let e=/* @__PURE__ */ Error(`Runtime asset ${t} exceeds the ${i} byte limit`);throw l(e),e}if(r>d.byteLength){let e=Math.min(i,Math.max(r,d.byteLength*2)),t=new Uint8Array(e);t.set(d.subarray(0,u)),d=t}d.set(n,u),u=r,self.postMessage({assetProgress:{asset:t,loaded:u,total:a}})}}catch(e){throw l(e),e}finally{try{s.releaseLock()}catch(e){f={error:e}}}if(f)throw f.error;return u!==d.byteLength&&(d=d.slice(0,u)),self.postMessage({assetProgress:{asset:t,loaded:u,total:a??u}}),{bytes:d,mimeType:o}};async function pt(e,t){let n=ct(e);if(!n||!U)throw Error(`Untracked runtime asset request`);return U.useAssetBridge?await ut(n):await ft(e,n,t)}function mt(e){return new Response(at(e.bytes),{status:200,headers:e.mimeType?{"Content-Type":e.mimeType}:void 0})}function ht(){if($e===void 0)return;class e{responseType=``;response=null;responseText=``;readyState=0;status=0;statusText=``;timeout=0;withCredentials=!1;onload=null;onerror=null;onprogress=null;onreadystatechange=null;native=null;url=``;open(e,t){let n=ot(t);if(!n||!lt(n)){if(n&&st(n))throw Error(`Untracked runtime asset request`);let r=n||(t instanceof URL?t.href:String(t));this.native=new $e,this.native.responseType=this.responseType,this.native.timeout=this.timeout,this.native.withCredentials=this.withCredentials,this.native.onload=e=>{this.response=this.native?.response,this.responseText=this.native?.responseText||``,this.readyState=this.native?.readyState||0,this.status=this.native?.status||0,this.statusText=this.native?.statusText||``,this.onreadystatechange?.call(this,e),this.onload?.call(this,e)},this.native.onerror=e=>{this.readyState=this.native?.readyState||4,this.status=this.native?.status||0,this.statusText=this.native?.statusText||``,this.onreadystatechange?.call(this,e),this.onerror?.call(this,e)},this.native.onprogress=e=>{this.onprogress?.call(this,e)},this.native.onreadystatechange=e=>{this.readyState=this.native?.readyState||0,this.onreadystatechange?.call(this,e)},this.native.open(e,r);return}this.url=n,this.readyState=1,this.onreadystatechange?.call(this,new ProgressEvent(`readystatechange`))}setRequestHeader(e,t){this.native?.setRequestHeader(e,t)}async send(e){if(this.native){this.native.send(e);return}try{let e=await pt(this.url),t=at(e.bytes);if(this.status=200,this.statusText=`OK`,this.readyState=4,this.responseType===`arraybuffer`)this.response=t;else if(this.responseType===`blob`)this.response=new Blob([t],{type:e.mimeType||`application/octet-stream`});else{let t=Xe.decode(e.bytes);this.responseText=t,this.response=t}let n=new ProgressEvent(`progress`,{lengthComputable:!0,loaded:e.bytes.byteLength,total:e.bytes.byteLength});this.onprogress?.call(this,n),this.onreadystatechange?.call(this,new ProgressEvent(`readystatechange`)),this.onload?.call(this,new ProgressEvent(`load`))}catch(e){this.readyState=4,this.status=0,this.statusText=e instanceof Error?e.message:String(e),this.onreadystatechange?.call(this,new ProgressEvent(`readystatechange`)),this.onerror?.call(this,new ProgressEvent(`error`))}}abort(){this.native?.abort()}getAllResponseHeaders(){return this.native?.getAllResponseHeaders()||``}getResponseHeader(e){return this.native?.getResponseHeader(e)||null}}globalThis.XMLHttpRequest=e}function gt(){tt||(tt=!0,globalThis.fetch=(async(e,t)=>{let n=ot(e);if(!n||!lt(n)){if(n&&st(n))throw Error(`Untracked runtime asset request`);return Qe(e,t)}let r=typeof Request<`u`&&e instanceof Request?e:void 0,i=t?.integrity??r?.integrity,a=typeof i==`string`?i:void 0,o=(t?.method??r?.method??`GET`).toUpperCase();if(U?.useAssetBridge===!1&&o===`GET`&&new URL(n).pathname.endsWith(`.wasm`)){let e=ct(n),i=(t?.signal===void 0?r?.signal:t.signal)??void 0,{response:o,maxAssetBytes:s,total:c}=await dt(n,e,a,i);return Ye(o,{asset:e,maxAssetBytes:s,total:c,signal:i,onProgress:(t,n)=>self.postMessage({assetProgress:{asset:e,loaded:t,total:n}})})}return mt(await pt(n,a))}),ht())}function _t(e){if(e?.maxAssetBytes!==void 0&&(!Number.isSafeInteger(e.maxAssetBytes)||e.maxAssetBytes<=0))throw TypeError(`Runtime asset maxAssetBytes must be a positive safe integer`);for(let e of G.values())e.reject(/* @__PURE__ */ Error(`Runtime module configuration changed`));G.clear(),W=null,et=/* @__PURE__ */ new Map,U=e,gt()}function vt(e){if(!U)throw Error(`Runtime asset config unavailable`);if(U.useAssetBridge)throw Error(`Direct runtime asset allowlists require direct asset loading`);if(e===null){W=null,et=/* @__PURE__ */ new Map;return}if(!Array.isArray(e.assets))throw TypeError(`Direct runtime asset allowlist must be an array`);if(e.assets.length>4096)throw Error(`Direct runtime asset allowlist has too many entries`);let t=e.runtimeAssets??[];if(!Array.isArray(t))throw TypeError(`Direct core runtime asset allowlist must be an array`);if(t.length>64)throw Error(`Direct core runtime asset allowlist has too many entries`);let n;try{n=new URL(e.baseUrl)}catch{throw Error(`Direct runtime asset base URL is invalid: ${e.baseUrl}`)}if(n.protocol!==`http:`&&n.protocol!==`https:`)throw Error(`Direct runtime asset base URL must use HTTP(S): ${e.baseUrl}`);if(n.username||n.password||n.hash||n.search)throw Error(`Direct runtime asset base URL must not include credentials, a query, or a fragment: ${e.baseUrl}`);n.pathname.endsWith(`/`)||(n.pathname+=`/`);let r=(e,t,n)=>{for(let r of t){if(typeof r!=`string`||r.length>1024||!Ze.test(r))throw Error(`Direct runtime asset name is unsafe: ${String(r)}`);e.set(new URL(r,n).href,r)}},i=/* @__PURE__ */ new Map;r(i,e.assets,n);let a=it();if(!a)throw Error(`Runtime asset config unavailable`);r(i,t,a),W=n,et=i}function yt(e){let t=e?.assetResponse;if(!t)return!1;let n=G.get(t.id);if(n)return G.delete(t.id),t.ok?t.module instanceof WebAssembly.Module?n.resolve(t.module):n.reject(/* @__PURE__ */ Error(`Runtime module response is invalid`)):n.reject(Error(t.error||`Runtime module request failed`)),!0;let r=rt.get(t.id);return!r||(rt.delete(t.id),t.ok?(r.resolve({bytes:new Uint8Array(t.bytes),mimeType:t.mimeType||void 0}),!0):(r.reject(Error(t.error||`Runtime asset request failed`)),!0))}async function bt(e){if(!U)throw Error(`Runtime asset config unavailable`);let t=ot(e);if(!t||!lt(t))throw Error(`Untracked runtime asset request`);return await pt(t)}function xt(){return U?.useAssetBridge===!0||U?.useModuleBridge===!0}async function St(e){if(!xt())throw Error(`Runtime module bridge unavailable`);let t=ot(e);if(!t||!lt(t))throw Error(`Untracked runtime module request`);let n=++nt;return await new Promise((t,r)=>{G.set(n,{resolve:t,reject:r});try{self.postMessage({assetRequest:{id:n,asset:e,module:!0}})}catch(e){G.delete(n),r(e)}})}async function Ct(e){if(xt())return await St(e);let{bytes:t}=await bt(e),n=t[0]===31&&t[1]===139?await qe(t):t;return await WebAssembly.compile(n.slice().buffer)}async function wt(e,t,n={}){let r=new URL(`pyodide.asm.wasm`,e).href,i=new URL(`python_stdlib.zip`,e).href,a=n.module??Ct(`pyodide.asm.wasm`),o=a.then(()=>new Promise(()=>{}));o.catch(()=>void 0);let s=n.standardLibrary,c=globalThis.fetch,l=WebAssembly.instantiateStreaming,u=/* @__PURE__ */ new WeakSet,d=async(t,n)=>{let a=t instanceof Request?t.url:new URL(String(t),e).href;if(s&&a===i)return new Response(s,{headers:{"content-type":`application/zip`}});if(a!==r)return await c(t,n);let o=new Response(null,{headers:{"content-type":`application/wasm`}});return u.add(o),o},f=async(e,t)=>{let n=await e;if(!u.has(n))return await l(n,t);let r=await a;return{module:r,instance:await WebAssembly.instantiate(r,t)}};globalThis.fetch=d,WebAssembly.instantiateStreaming=f;try{let e=t();return e.catch(()=>void 0),await Promise.race([e,o])}finally{globalThis.fetch===d&&(globalThis.fetch=c),WebAssembly.instantiateStreaming===f&&(WebAssembly.instantiateStreaming=l)}}const Tt=268435456,Et=e=>Array.from(new Uint8Array(e),e=>e.toString(16).padStart(2,`0`)).join(``);async function Dt(e,t){let n=async e=>Et(await crypto.subtle.digest(`SHA-256`,Uint8Array.from(e)));return JSON.stringify([`wasm-idle-pyodide-memory-snapshot-v1`,e,await n(t.entry),await n(t.emscripten),await n(t.standardLibrary)])}async function Ot(e,t){let n=e.getReader(),r=[],i=0;try{for(;;){let{done:e,value:a}=await n.read();if(e)break;if(i+=a.byteLength,i>t)throw Error(`Python snapshot exceeds its size limit`);r.push(a)}}catch(e){throw n.cancel(e).catch(()=>void 0),e}let a=new Uint8Array(i),o=0;for(let e of r)a.set(e,o),o+=e.byteLength;return a}async function kt(e,t){if(typeof DecompressionStream!=`function`)return;let n=await e.read(t).catch(()=>void 0);if(n?.byteLength)try{let e=await Ot(new Response(n).body.pipeThrough(new DecompressionStream(`gzip`)),Tt);return e.byteLength?e:void 0}catch{await e.remove(t).catch(()=>void 0);return}}async function At(e,t,n){if(typeof CompressionStream!=`function`||!n.byteLength||n.byteLength>268435456)return!1;let r=await Ot(new Response(n).body.pipeThrough(new CompressionStream(`gzip`)),Tt);return await e.write(t,r).catch(()=>!1)}const jt=String.raw`
def __wasm_idle_make_script_process():
    import atexit
    import os
    import sys
    import sysconfig
    import traceback
    import warnings
    from contextlib import contextmanager

    # Python and installed packages remain loaded between runs. Their shutdown
    # hooks (including weakref.finalize's lazy dispatcher) belong to the interpreter.
    paths = sysconfig.get_paths()
    libraries = {paths[key] for key in ("stdlib", "platstdlib", "purelib", "platlib")}
    if getattr(sys, "_stdlib_dir", None):
        libraries.add(sys._stdlib_dir)  # Pyodide ships its standard library in a zip.
    prefixes = tuple(os.path.realpath(path) + os.sep for path in libraries)

    def interpreter_module(namespace):
        origin = getattr(namespace.get("__spec__"), "origin", None)
        return origin in ("built-in", "frozen") or (
            isinstance(origin, str) and os.path.realpath(origin).startswith(prefixes)
        )

    @contextmanager
    def script_exit_callbacks():
        # Pyodide keeps the interpreter alive. Its own native atexit callbacks
        # must survive completion of the individual script.
        callbacks = []
        previous_register, previous_unregister = atexit.register, atexit.unregister

        def register(callback, /, *args, **kwargs):
            if interpreter_module(sys._getframe(1).f_globals):
                return previous_register(callback, *args, **kwargs)
            if atexit.register is not register:
                # An imported module may retain this function across runs.
                return atexit.register(callback, *args, **kwargs)
            if not callable(callback):
                raise TypeError("the first argument must be callable")
            callbacks.append((callback, args, kwargs))
            return callback

        def unregister(callback, /):
            if interpreter_module(sys._getframe(1).f_globals):
                return previous_unregister(callback)
            if atexit.unregister is not unregister:
                return atexit.unregister(callback)
            callbacks[:] = [entry for entry in callbacks if entry[0] != callback]

        atexit.register, atexit.unregister = register, unregister
        try:
            yield
        finally:
            try:
                while callbacks:
                    callback, args, kwargs = callbacks.pop()
                    try:
                        callback(*args, **kwargs)
                    except BaseException as error:
                        # Callback failures do not cancel the remaining handlers
                        # or replace the process's exit status.
                        try:
                            sys.stderr.write(f"Exception ignored in atexit callback {callback!r}:\n")
                            traceback.print_exception(error)
                        except BaseException:
                            pass
            finally:
                atexit.register, atexit.unregister = previous_register, previous_unregister

    @contextmanager
    def script_process(filename):
        previous_argv, previous_cwd = sys.argv, os.getcwd()
        environment = os.environ
        previous_environment = environment.copy()
        status = [0]
        sys.argv = [filename]
        try:
            with warnings.catch_warnings(), script_exit_callbacks():
                try:
                    yield status
                except SystemExit as stop:
                    code = stop.code
                    if isinstance(code, int):
                        value = int.__index__(code)
                        status[0] = value & 255 if -(1 << 63) <= value < (1 << 63) else 255
                    elif code is not None:
                        sys.stderr.write(str(code) + "\n")
                        status[0] = 1
        finally:
            sys.argv = previous_argv
            os.environ = environment
            for name in environment.keys() - previous_environment.keys():
                del environment[name]
            for name, value in previous_environment.items():
                if environment.get(name) != value:
                    environment[name] = value
            os.chdir(previous_cwd)
    return script_process

__wasm_idle_script_process = __wasm_idle_make_script_process()
`,Mt=jt+String.raw`
def __wasm_idle_make_execution_helpers(image_source, max_entries=8, max_bytes=4194304,
                                        max_import_entries=32, max_import_bytes=2097152):
    import ast
    import builtins
    import inspect
    from importlib.machinery import SourceFileLoader
    import marshal
    import os
    import sys
    import types
    from collections import OrderedDict
    from pyodide.code import find_imports

    compile_source = builtins.compile
    evaluate = builtins.eval
    execute = builtins.exec
    image_scope = globals()
    image_code = compile_source(image_source, "<wasm-idle-image-hook>", "exec", dont_inherit=True)
    flags = ast.PyCF_ALLOW_TOP_LEVEL_AWAIT

    class BoundedCache:
        def __init__(self, entries, budget):
            self.entries, self.budget = max(0, entries), max(0, budget)
            self.values = OrderedDict()
            self.bytes = self.hits = self.misses = 0

        def get(self, key):
            entry = self.values.get(key)
            if entry is None:
                self.misses += 1
                return None
            self.values.move_to_end(key)
            self.hits += 1
            return entry[0]

        def put(self, key, value, weight):
            old = self.values.pop(key, None)
            if old is not None:
                self.bytes -= old[1]
            if self.entries == 0 or weight > self.budget:
                return
            while self.values and (len(self.values) >= self.entries or self.bytes + weight > self.budget):
                _, (_, size) = self.values.popitem(last=False)
                self.bytes -= size
            self.values[key] = (value, weight)
            self.bytes += weight

        def info(self):
            return {"entries": len(self.values), "accountedBytes": self.bytes,
                    "hits": self.hits, "misses": self.misses}

    code_cache = BoundedCache(max_entries, max_bytes)
    import_cache = BoundedCache(max_import_entries, max_import_bytes)

    def imports(source):
        cached = import_cache.get(source)
        if cached is not None:
            return cached
        # Use Pyodide's parser, including its syntax-error and dotted-import behavior.
        stub = "\n".join("import " + name for name in find_imports(source))
        import_cache.put(source, stub, sys.getsizeof(source) + sys.getsizeof(stub))
        return stub

    async def run(source, filename, ready, input_bridge=None, output_bridge=None):
        previous_input, previous_print = builtins.input, builtins.print
        missing_main = object()
        previous_main = sys.modules.get("__main__", missing_main)
        previous_path = sys.path
        def input_wrapper(prompt=""):
            value = input_bridge(prompt)
            if value is None:
                raise EOFError
            if value.endswith("\r\n"):
                return value[:-2]
            if value.endswith("\n") or value.endswith("\r"):
                return value[:-1]
            return value
        # Native streams remain installed by the worker. Explicit bridges are
        # retained for callers that supply them, without overriding native I/O.
        if input_bridge is not None:
            builtins.input = input_wrapper
        if output_bridge is not None:
            builtins.print = output_bridge
        try:
            # Execute the original guard in the same namespace as the legacy debug/Hy path.
            # The fixed image hook is compiled only once, not parsed with every user run.
            execute(image_code, image_scope, image_scope)
            absolute_filename = os.path.abspath(filename)
            key = (source, absolute_filename, flags, -1)
            compiled = code_cache.get(key)
            if compiled is None:
                compiled = compile_source(source, absolute_filename, "exec", flags=flags, dont_inherit=True)
                # This budget accounts source strings and serialized code, not total Wasm heap.
                weight = sys.getsizeof(source) + sys.getsizeof(filename) + len(marshal.dumps(compiled))
                code_cache.put(key, compiled, weight)
            main_module = types.ModuleType("__main__")
            main_module.__file__ = os.path.abspath(filename)
            main_module.__loader__ = SourceFileLoader("__main__", main_module.__file__)
            scope = main_module.__dict__
            sys.modules["__main__"] = main_module
            # Script siblings take precedence; shared workspace-root modules follow.
            run_paths = list(dict.fromkeys((os.path.dirname(os.path.abspath(filename)), os.getcwd())))
            sys.path = run_paths + [path for path in previous_path if path not in run_paths]
            with __wasm_idle_script_process(filename) as status:
                ready()
                result = evaluate(compiled, scope, scope)
                if inspect.isawaitable(result):
                    await result
            return status[0]
        finally:
            sys.path = previous_path
            if previous_main is missing_main:
                sys.modules.pop("__main__", None)
            else:
                sys.modules["__main__"] = previous_main
            sys.settrace(None)
            builtins.input, builtins.print = previous_input, previous_print

    return {"run": run, "imports": imports,
            "info": lambda: {"code": code_cache.info(), "imports": import_cache.info()}}

__wasm_idle_make_execution_helpers
`;function Nt(e,t){let n=e.runPython(Mt),r;try{r=n(t)}finally{n.destroy()}let i,a,o;try{i=r.get(`run`),a=r.get(`imports`),o=e.runPython(`dict`)}catch(e){throw i?.destroy(),a?.destroy(),o?.destroy(),e}finally{r.destroy()}let s=!1,c=()=>{if(s)throw Error(`Python execution helpers are disposed`)};return{importSource(e){return c(),String(a(e))},async run(t,n,r,a,s){c();let l=o();try{l.set(`runner`,i),l.set(`source`,t),l.set(`filename`,n),l.set(`ready`,r),a&&l.set(`input_bridge`,a),s&&l.set(`output_bridge`,s);let o=a||s?`await runner(source, filename, ready, ${a?`input_bridge`:`None`}, ${s?`output_bridge`:`None`})`:`await runner(source, filename, ready)`;return await e.runPythonAsync(o,{globals:l})}finally{l.destroy()}},dispose(){s||(s=!0,i.destroy(),a.destroy(),o.destroy())}}}function Pt(e){let t=e.invalidationMode===void 0?`checked-hash`:e.invalidationMode;if(![`checked-hash`,`unchecked-hash`,`timestamp`,`normalized`].includes(t))throw new A(`Python invalidationMode must be checked-hash, unchecked-hash, timestamp, or normalized`);if(t!==`timestamp`){if(e.timestamp!==void 0)throw new A(`Python timestamp requires timestamp invalidation mode`);return{invalidationMode:t,timestamp:void 0}}let n=e.timestamp===void 0?0:e.timestamp;if(!Number.isInteger(n)||n<0||n>4294967295)throw new A(`Python timestamp must be an integer Unix time from 0 to 4294967295 seconds`);return{invalidationMode:t,timestamp:n}}const Ft=String.raw`
def compile_bytecode(source, filename, optimization, byte_limit, invalidation_mode, timestamp):
    import codecs
    import importlib.util
    import io
    import os
    import platform
    import py_compile
    import sys
    import tempfile
    import tokenize

    source_text = source.removeprefix("\ufeff")
    encoding = "utf-8"
    # Read only the coding-cookie metadata. detect_encoding also validates
    # header bytes, which do not yet exist in the declared encoding.
    # Universal newlines apply only to this scan, preserving the source hash.
    with io.StringIO(source_text, newline=None) as lines:
        for _ in range(2):
            header = lines.readline().encode("ascii", "replace")
            cookie = tokenize.cookie_re.match(header)
            if cookie:
                encoding = tokenize._get_normal_name(cookie.group(1).decode("ascii"))
                try:
                    codecs.lookup(encoding)
                except LookupError:
                    raise SyntaxError("unknown encoding: " + encoding) from None
                break
            if not tokenize.blank_re.match(header):
                break
    if source.startswith("\ufeff"):
        if encoding != "utf-8":
            raise SyntaxError("encoding problem: utf-8")
        encoding = "utf-8-sig"
    # Encode the original text; py_compile validates the actual source bytes.
    encoded_source = source_text.encode(encoding)
    mode = {
        "checked-hash": py_compile.PycInvalidationMode.CHECKED_HASH,
        "unchecked-hash": py_compile.PycInvalidationMode.UNCHECKED_HASH,
        "timestamp": py_compile.PycInvalidationMode.TIMESTAMP,
        "normalized": py_compile.PycInvalidationMode.CHECKED_HASH,
    }[invalidation_mode]

    with tempfile.TemporaryDirectory(prefix="wasm-idle-pyc-") as directory:
        source_path = os.path.join(directory, "main.py")
        output_path = os.path.join(directory, "output.pyc")
        with open(source_path, "wb") as source_file:
            source_file.write(encoded_source)
        if invalidation_mode == "timestamp":
            os.utime(source_path, (timestamp, timestamp))
        py_compile.compile(
            source_path,
            cfile=output_path,
            dfile=filename,
            doraise=True,
            optimize=optimization,
            invalidation_mode=mode,
        )
        size = os.path.getsize(output_path)
        if size > byte_limit:
            return {"byteLimitExceeded": size}
        with open(output_path, "rb") as output_file:
            data = output_file.read()
    if invalidation_mode == "normalized":
        # Preserve the runtime magic and complete code object, but remove the
        # source hash, flags, timestamp and source size for source-free artifacts.
        data = data[:4] + bytes(12) + data[16:]
    return {
        "data": data,
        "pythonVersion": platform.python_version(),
        "cacheTag": sys.implementation.cache_tag,
        "magicNumber": importlib.util.MAGIC_NUMBER.hex(),
    }

compile_bytecode(source, filename, optimization, byte_limit, invalidation_mode, timestamp)
`;function It(e,t,n,r,i,a={}){if(typeof t!=`string`)throw TypeError(`Python source must be a string`);if(typeof n!=`string`||!/\.py$/i.test(n))throw TypeError(`Python source file name must end in .py`);if(![0,1,2].includes(r))throw TypeError(`Python optimization must be 0, 1, or 2`);if(!Number.isSafeInteger(i)||i<=0)throw TypeError(`Python artifact byte limit must be a positive safe integer`);let{invalidationMode:o,timestamp:s}=Pt(a),c=e.toPy({source:t,filename:n,optimization:r,byte_limit:i,invalidation_mode:o,timestamp:s??0});try{let t=e.runPython(Ft,{globals:c});try{let e=t.toJs({dict_converter:Object.fromEntries,create_pyproxies:!1});if(`byteLimitExceeded`in e)throw new ie(`Python bytecode is ${e.byteLimitExceeded} bytes; limit is ${i}`,{runtimeId:`PYTHON3`,phase:`compile`,actual:e.byteLimitExceeded,limit:i});return{...e,path:n.replace(/\.py$/i,`.pyc`),data:Uint8Array.from(e.data)}}finally{t.destroy()}}finally{c.destroy()}}const Lt=String.raw`
def __wasm_idle_make_workspace_imports():
    import importlib
    import importlib.machinery
    import importlib.util
    import json
    import linecache
    import os
    import sys

    previous_sources = set()
    previous_paths = set()
    imported_modules = {}
    imported_cache_paths = set()

    class WorkspaceLoader:
        def __init__(self, loader, cache_path):
            self.loader = loader
            self.cache_path = cache_path

        def create_module(self, spec):
            return self.loader.create_module(spec)

        def exec_module(self, module):
            # Remember ownership before user code can remove or retarget its
            # alias, including code executing inside the imported module.
            imported_modules[id(module)] = module
            if self.cache_path is not None:
                imported_cache_paths.add(self.cache_path)
            return self.loader.exec_module(module)

        def __getattr__(self, name):
            return getattr(self.loader, name)

    class WorkspaceFinder:
        def find_spec(self, fullname, path=None, target=None):
            spec = importlib.machinery.PathFinder.find_spec(fullname, path, target)
            if spec is None or not isinstance(spec.loader, (
                importlib.machinery.SourceFileLoader,
                importlib.machinery.SourcelessFileLoader,
            )):
                return spec
            filename = spec.origin
            if not isinstance(filename, str):
                return spec
            if filename.endswith(".pyc"):
                try:
                    filename = importlib.util.source_from_cache(filename)
                except ValueError:
                    return spec
            filename = os.path.abspath(filename)
            if filename in previous_sources or os.path.realpath(filename) in previous_paths:
                # Resolve the cache while the alias still names this source.
                # Resolving it at cleanup could delete another directory's cache.
                cache_path = os.path.realpath(spec.cached) if spec.cached else None
                spec.loader = WorkspaceLoader(spec.loader, cache_path)
            return spec

    # Preserve custom finders ahead of normal filesystem imports. The wrapper
    # delegates the standard file loader's resource and source APIs unchanged.
    for index, finder in enumerate(sys.meta_path):
        if finder is importlib.machinery.PathFinder:
            sys.meta_path.insert(index, WorkspaceFinder())
            break

    def invalidate(paths_json):
        nonlocal previous_sources, previous_paths
        current_sources = {os.path.abspath(path) for path in json.loads(paths_json)}
        current_paths = {os.path.realpath(path) for path in current_sources}
        # Retain both identities so a removed or renamed supplied symlink still
        # owns its lexical imports and the physical source it pointed to.
        workspace_sources = previous_sources | current_sources
        workspace_paths = previous_paths | current_paths
        cache_sources = workspace_sources | workspace_paths
        # Warnings and inspect retain source text separately from the import caches.
        for filename in list(linecache.cache):
            if os.path.abspath(filename) in workspace_sources or os.path.realpath(filename) in workspace_paths:
                linecache.cache.pop(filename, None)
        # Only modules backed by supplied workspace files belong to this run.
        # Keep interpreter, standard-library and installed-package state intact.
        for name, module in list(sys.modules.items()):
            if module is None or imported_modules.get(id(module)) is not module:
                filename = getattr(module, "__file__", None)
                if not isinstance(filename, str):
                    continue
                if filename.endswith(".pyc"):
                    try:
                        filename = importlib.util.source_from_cache(filename)
                    except ValueError:
                        continue
                filename = os.path.abspath(filename)
                if filename not in workspace_sources and os.path.realpath(filename) not in workspace_paths:
                    continue
                # Handle modules loaded before this workspace boundary as well.
                cache_sources.add(filename)
            sys.modules.pop(name, None)
            parent_name, _, child_name = name.rpartition(".")
            parent = sys.modules.get(parent_name)
            if parent is not None and getattr(parent, child_name, None) is module:
                delattr(parent, child_name)
        # Rewrites can have the same size and timestamp; invalidate their bytecode,
        # too, so removing sys.modules cannot reload an obsolete cached source.
        cache_paths = imported_cache_paths | {
            importlib.util.cache_from_source(filename)
            for filename in cache_sources if filename.endswith(".py")
        }
        for cache_path in cache_paths:
            try:
                os.unlink(cache_path)
            except (FileNotFoundError, NotADirectoryError):
                # Python imports also tolerate an unavailable cache parent.
                pass
        importlib.invalidate_caches()
        imported_modules.clear()
        imported_cache_paths.clear()
        previous_sources = current_sources
        previous_paths = current_paths

    return invalidate

__wasm_idle_make_workspace_imports
`;function Rt(e){let t=e.runPython(Lt),n;try{n=t()}finally{t.destroy()}return e=>n(JSON.stringify(e))}function zt(e){let t=e,n=/* @__PURE__ */ new Set,r=/* @__PURE__ */ new Map;return i=>{let a=e.cwd().replace(/\/$/,``),o=new Set(i.map(e=>`${a}/${e.path}`));for(let r of n)o.has(r)||(t.analyzePath(r).exists&&!e.isDir(e.lstat(r).mode)&&e.unlink(r),n.delete(r));let s=/* @__PURE__ */ new Set;for(let e of i){let t=a;for(let n of e.path.split(`/`).slice(0,-1))t+=`/${n}`,s.add(t)}for(let n of[...r.keys()].sort((e,t)=>t.length-e.length))!t.analyzePath(n).exists||e.lstat(n).ino!==r.get(n)?r.delete(n):n!==a&&!s.has(n)&&e.readdir(n).length===2&&(e.rmdir(n),r.delete(n));for(let n of s)t.analyzePath(n).exists||(e.mkdir(n),r.set(n,e.lstat(n).ino));for(let t of i)e.writeFile(t.path,t.content),n.add(`${a}/${t.path}`)}}const Bt=String.raw`
def __wasm_idle_debug_preview(value, depth = 0):
    if depth >= 2:
        return "..."
    kind = type(value)
    if value is None:
        return "None"
    if kind is bool:
        return "True" if value else "False"
    if kind is int:
        bits = value.bit_length()
        return repr(value) if bits <= 256 else "<int: " + str(bits) + " bits>"
    if kind in (float, complex):
        return repr(value)
    if kind in (bytes, bytearray, str):
        prefix = value[:32]
        text = repr(bytes(prefix) if kind is bytearray else prefix)
        if len(value) > 32:
            text += "..."
        return text if len(text) <= 80 else text[:77] + "..."
    if kind in (list, tuple):
        items = [__wasm_idle_debug_preview(item, depth + 1) for item in value[:8]]
        if len(value) > 8:
            items.append("...")
        if kind is tuple:
            if len(value) == 1:
                return "(" + items[0] + ",)"
            return "(" + ", ".join(items) + ")"
        return "[" + ", ".join(items) + "]"
    if kind is dict:
        from itertools import islice
        items = [__wasm_idle_debug_preview(key, depth + 1) + ": " + __wasm_idle_debug_preview(item, depth + 1)
                 for key, item in islice(value.items(), 6)]
        if len(value) > 6:
            items.append("...")
        return "{" + ", ".join(items) + "}"
    if kind in (set, frozenset):
        from itertools import islice
        if not value:
            return "set()" if kind is set else "frozenset()"
        # Set iteration order is intentionally retained: sorting would inspect every element.
        items = [__wasm_idle_debug_preview(item, depth + 1) for item in islice(value, 6)]
        if len(value) > 6:
            items.append("...")
        text = "{" + ", ".join(items) + "}"
        return text if kind is set else "frozenset(" + text + ")"
    # Automatic locals must not execute arbitrary user __repr__/container overrides.
    # Explicit watch expressions remain available for user-requested evaluation.
    try:
        name = type.__getattribute__(kind, "__name__")[:64]
        return "<" + name + " object>"
    except Exception:
        return "<object>"
`,Vt=String.raw`
import os as __wasm_idle_debug_os
def __wasm_idle_debug_run_sync(awaitable):
    from pyodide.ffi import run_sync
    return run_sync(awaitable)

__wasm_idle_debug_breakpoint_state = __wasm_idle_debug_bridge.state

# Direct compilation uses relative paths; imported modules use absolute paths.
# Capture both identities before user code can change the working directory.
__wasm_idle_debug_source_filenames = {
    __wasm_idle_debug_filename,
    __wasm_idle_debug_os.path.abspath(__wasm_idle_debug_filename),
}
__wasm_idle_debug_breakpoints = set(json.loads(__wasm_idle_debug_breakpoints_json))
__wasm_idle_debug_breakpoint_version = -1
__wasm_idle_debug_pause_on_entry = __wasm_idle_debug_initial_pause
__wasm_idle_debug_step_mode = None
__wasm_idle_debug_next_depth = None
__wasm_idle_debug_step_out_depth = None

def __wasm_idle_debug_refresh_breakpoints():
    global __wasm_idle_debug_breakpoints
    global __wasm_idle_debug_breakpoint_version
    if __wasm_idle_debug_breakpoint_state.version == __wasm_idle_debug_breakpoint_version:
        return
    payload = __wasm_idle_debug_bridge.readBreakpoints(__wasm_idle_debug_breakpoint_version)
    if hasattr(payload, "__await__"):
        payload = __wasm_idle_debug_run_sync(payload)
    # JavaScript null crosses Pyodide as JsNull rather than Python None.
    if not isinstance(payload, str):
        return
    snapshot = json.loads(payload)
    version = int(snapshot.get("version", -1))
    if version == __wasm_idle_debug_breakpoint_version:
        return
    __wasm_idle_debug_breakpoint_version = version
    __wasm_idle_debug_breakpoints = set(int(line) for line in snapshot.get("lines", []) if int(line) > 0)

def __wasm_idle_debug_depth(frame):
    depth = 0
    current = frame
    while current is not None:
        if current.f_code.co_filename in __wasm_idle_debug_source_filenames:
            depth += 1
        current = current.f_back
    return depth

${Bt}

def __wasm_idle_debug_locals(frame, start=0, count=50):
    locals_preview = []
    index = 0
    for name, value in frame.f_locals.items():
        if name == "__builtins__" or name.startswith("__wasm_idle_") or name.startswith("."):
            continue
        if index >= start:
            preview = __wasm_idle_debug_preview(value)
            if len(preview) > 200:
                preview = preview[:197] + "..."
            suffix = "… [" + str(index) + "]"
            display_name = name if len(name) <= 256 else name[:256-len(suffix)] + suffix
            locals_preview.append({"name": display_name, "value": preview})
            if len(locals_preview) >= count:
                break
        index += 1
    return locals_preview

def __wasm_idle_debug_stack(frame):
    stack = []
    current = frame
    while current is not None:
        if current.f_code.co_filename in __wasm_idle_debug_source_filenames:
            stack.append({"functionName": current.f_code.co_name, "line": current.f_lineno})
        current = current.f_back
    return stack

def __wasm_idle_debug_trace(frame, event, arg):
    global __wasm_idle_debug_pause_on_entry
    global __wasm_idle_debug_step_mode
    global __wasm_idle_debug_next_depth
    global __wasm_idle_debug_step_out_depth

    if frame.f_code.co_filename not in __wasm_idle_debug_source_filenames:
        return None
    if event != "line":
        return __wasm_idle_debug_trace

    # Poll atomically on every user line, but enter the snapshot helper only on change.
    if __wasm_idle_debug_breakpoint_state.version != __wasm_idle_debug_breakpoint_version:
        __wasm_idle_debug_refresh_breakpoints()
    # Returning from a trace callback executes this event; a later event on the same
    # line is another loop iteration, not a replay of the previous stop.
    needs_depth = __wasm_idle_debug_step_mode in ("next", "out")
    depth = __wasm_idle_debug_depth(frame) if needs_depth else None
    line = frame.f_lineno

    reason = None
    if __wasm_idle_debug_pause_on_entry:
        reason = "entry"
    elif line in __wasm_idle_debug_breakpoints:
        reason = "breakpoint"
    elif __wasm_idle_debug_step_mode == "step":
        reason = "step"
    elif __wasm_idle_debug_step_mode == "next" and __wasm_idle_debug_next_depth is not None and depth <= __wasm_idle_debug_next_depth:
        reason = "nextLine"
    elif __wasm_idle_debug_step_mode == "out" and __wasm_idle_debug_step_out_depth is not None and depth <= __wasm_idle_debug_step_out_depth:
        reason = "stepOut"

    if reason is None:
        return __wasm_idle_debug_trace

    if depth is None:
        depth = __wasm_idle_debug_depth(frame)
    __wasm_idle_debug_pause_on_entry = False
    __wasm_idle_debug_step_mode = None
    __wasm_idle_debug_next_depth = None
    __wasm_idle_debug_step_out_depth = None

    sys.stdout.flush()
    sys.stderr.flush()
    pause_reference = __wasm_idle_debug_bridge.pause(line, reason, json.dumps(__wasm_idle_debug_locals(frame)), json.dumps(__wasm_idle_debug_stack(frame)))
    while True:
        command = __wasm_idle_debug_bridge.wait()
        if not isinstance(command, int):
            command = __wasm_idle_debug_run_sync(command)
        if command < 0:
            raise KeyboardInterrupt()
        if command == 6:
            try:
                request = json.loads(__wasm_idle_debug_bridge.readWatch())
                start = max(0, int(request.get("start", 0)))
                count = max(1, min(50, int(request.get("count", 50))))
                page = __wasm_idle_debug_locals(frame, start, count) if request.get("reference") == pause_reference else []
                __wasm_idle_debug_bridge.writeWatch(json.dumps(page))
            except Exception:
                __wasm_idle_debug_bridge.writeWatch("[]")
            continue
        if command != 5:
            break
        try:
            expression = __wasm_idle_debug_bridge.readWatch()
            result = __wasm_idle_debug_preview(eval(expression, frame.f_globals, frame.f_locals))
        except Exception as error:
            result = "?" if error.__class__.__name__ == "NameError" else "error"
        __wasm_idle_debug_bridge.writeWatch(result)
    if command == 2:
        __wasm_idle_debug_step_mode = "step"
    elif command == 3:
        __wasm_idle_debug_step_mode = "next"
        __wasm_idle_debug_next_depth = depth
    elif command == 4:
        __wasm_idle_debug_step_mode = "out"
        __wasm_idle_debug_step_out_depth = max(0, depth - 1)
    return __wasm_idle_debug_trace

`,Ht=String.raw`
def __wasm_idle_compile_debug_helpers(trace_source, image_source):
    import builtins
    import json
    import sys

    compile_source, execute = builtins.compile, builtins.exec
    trace_code = compile_source(trace_source, "<wasm-idle-debug-trace>", "exec", dont_inherit=True)
    image_code = compile_source(image_source, "<wasm-idle-image-hook>", "exec", dont_inherit=True)
    image_scope = globals()

    def make_trace(filename, breakpoints_json, pause_on_entry, bridge):
        # Keep the existing image-hook guard and namespace shared with ordinary runs.
        execute(image_code, image_scope, image_scope)
        scope = {
            "sys": sys, "json": json,
            "__wasm_idle_debug_filename": filename,
            "__wasm_idle_debug_breakpoints_json": breakpoints_json,
            "__wasm_idle_debug_initial_pause": pause_on_entry,
            "__wasm_idle_debug_bridge": bridge,
        }
        execute(trace_code, scope, scope)
        return scope["__wasm_idle_debug_trace"]

    return make_trace

__wasm_idle_compile_debug_helpers
`;function Ut(e,t){let n=0,r=t,i=0,a=performance.now(),o=!1,s=new ReadableStream({start(t){e.onmessage=({data:e})=>{Array.isArray(e.lines)?(r=e.lines,n++):t.enqueue(e)}}}).getReader(),c;return{state:{get version(){return++i%256==0&&performance.now()-a>=16&&(o=!0),o?-2:n}},readBreakpoints(e){let t=()=>e===n?null:JSON.stringify({version:n,lines:r});return o?(o=!1,a=performance.now(),new Promise(e=>setTimeout(()=>e(t()),0))):t()},async wait(){let{value:e}=await s.read();return c=e,e?.command??-1},readWatch:()=>c?.expression??``,writeWatch(e){c?.reply?.postMessage(e),c?.reply?.close(),c=void 0},close(){e.close()}}}function Wt(e,t){let n=e.runPython(Ht),r;try{r=n(Vt,t)}finally{n.destroy()}let i=!1;return{createTrace(e,t,n,a){if(i)throw Error(`Python debug helpers are disposed`);return r(e,t,n,a)},dispose(){i||(i=!0,r.destroy())}}}function Gt(e,t){let n=t.maxChars??16384,r=t.maxDelayMs??16;if(!Number.isSafeInteger(n)||n<2||!Number.isFinite(r)||r<0)throw RangeError(`Invalid Python output batch limits`);let i=t.now??(()=>performance.now()),a=[new TextDecoder(`utf-8`,{ignoreBOM:!0}),new TextDecoder(`utf-8`,{ignoreBOM:!0})],o=new TextEncoder,s=[],c=0,l=!1,u=i(),d,f=!1,p=!0,m=t.separateStreams===!0,h=0,g=t.initialInput,_=typeof g==`string`,v=!1,y=/* @__PURE__ */ new Uint8Array,b=0;function x(){if(d!==void 0&&clearTimeout(d),d=void 0,u=i(),!c)return;let e=s.join(``);s.length=0,c=0,l=!0,t.emit(e,h===1?`stderr`:`stdout`)}function S(e){let t=0;for(;t<e.length;){let r=Math.min(n-c,e.length-t),i=e.charCodeAt(t+r-1),a=e.charCodeAt(t+r);if(i>=55296&&i<=56319&&a>=56320&&a<=57343&&r--,!r){x();continue}s.push(e.slice(t,t+r)),c+=r,t+=r,(c===n||s.length>=256)&&x()}c&&(!l||!p||i()-u>=r?x():d===void 0&&(d=setTimeout(x,r)))}function C(e){m&&e!==h&&(c&&x(),h=e)}function w(e,t){if(f)return t.length;C(e);for(let n=0;n<t.length;n+=16384)S(a[e].decode(t.subarray(n,n+16384),{stream:!0}));return t.length}function T(){if(x(),v)return null;let e;return _?(e=g??null,g=void 0):e=t.readInput(),e===null&&(v=!0),e}return e.setStdin({read:e=>{if(!e.length)return 0;for(;b===y.length;){let e=T();if(e===null)return 0;y=o.encode(e),b=0}let t=Math.min(e.length,y.length-b);return e.set(y.subarray(b,b+t)),b+=t,t},isatty:!1}),e.setStdout({write:e=>w(0,e)}),e.setStderr({write:e=>w(1,e)}),{flush:x,prompt(e=``){return C(0),S(e),T()},disableBatching(){p=!1,x()},close(){if(!f)try{for(let e of[0,1]){let t=a[e].decode();t&&C(e),S(t)}x()}finally{f=!0,d!==void 0&&clearTimeout(d),d=void 0,e.setStdin({error:!0}),e.setStdout({write:e=>e.length}),e.setStderr({write:e=>e.length})}}}}const Kt=String.raw`
def __wasm_idle_make_flush_installer():
    import builtins
    import sys
    original_input, original_print = builtins.input, builtins.print
    original_open = builtins.open
    stdin, stdout, stderr = sys.stdin, sys.stdout, sys.stderr
    output_configurations = [
        {name: getattr(stream, name) for name in
         ("encoding", "errors", "line_buffering", "write_through") if hasattr(stream, name)}
        for stream in (stdout, stderr)
    ]

    def recover_output(stream, descriptor, configuration):
        # Native stdio descriptors belong to the runtime. A closed Python wrapper
        # can be replaced without closing or replacing the underlying descriptor.
        if stream.closed:
            stream = original_open(descriptor, "w", buffering=1, closefd=False,
                                   encoding=configuration.get("encoding", "utf-8"),
                                   errors=configuration.get("errors", "strict"))
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            # Native runtime text streams start with the platform newline policy.
            reconfigure(newline=None, **configuration)
        return stream

    def install(drain, request_input=None):
        builtins.input, builtins.print = original_input, original_print
        # setStdin changes the device callback, but Python's buffered reader can
        # still contain bytes from the previous run. Give each run its own reader.
        if request_input is None:
            run_stdin = original_open(0, "r", encoding=stdin.encoding, errors=stdin.errors, closefd=False)
        else:
            import io
            from pyodide.ffi import run_sync

            class MessageInput(io.RawIOBase):
                name = "<stdin>"
                mode = "rb"

                def __init__(self):
                    self.pending = memoryview(b"")
                    self.eof = False

                def readable(self):
                    return True

                def fileno(self):
                    return 0

                def readinto(self, dest):
                    if not len(dest):
                        return 0
                    if not self.pending and not self.eof:
                        drain()
                        chunk = run_sync(request_input())
                        self.pending = memoryview(chunk.encode("utf-8"))
                        self.eof = not self.pending
                    n = min(len(dest), len(self.pending))
                    dest[:n] = self.pending[:n]
                    self.pending = self.pending[n:]
                    return n

            run_stdin = io.TextIOWrapper(io.BufferedReader(MessageInput()), encoding=stdin.encoding,
                                         errors=stdin.errors)
        sys.stdin, sys.stdout, sys.stderr = run_stdin, stdout, stderr
        patches = []
        writing = [0]
        restored = [False]

        def patch(stream, name, replacement):
            namespace = vars(stream)
            patches.append((stream, name, name in namespace, namespace.get(name)))
            setattr(stream, name, replacement)

        def undo():
            nonlocal stdout, stderr
            for stream, name, existed, value in reversed(patches):
                if existed:
                    setattr(stream, name, value)
                else:
                    try:
                        delattr(stream, name)
                    except AttributeError:
                        pass
            try:
                run_stdin.close()
            finally:
                try:
                    previous_stdout, previous_stderr = stdout, stderr
                    stdout = recover_output(stdout, 1, output_configurations[0])
                    stderr = recover_output(stderr, 2, output_configurations[1])
                    if sys.__stdout__ is previous_stdout:
                        sys.__stdout__ = stdout
                    if sys.__stderr__ is previous_stderr:
                        sys.__stderr__ = stderr
                finally:
                    sys.stdin, sys.stdout, sys.stderr = stdin, stdout, stderr
                    builtins.input, builtins.print = original_input, original_print

        def guarded_write(original):
            def write(*args, **kwargs):
                writing[0] += 1
                try:
                    return original(*args, **kwargs)
                finally:
                    writing[0] -= 1
            return write

        def observed_flush(original):
            def flush():
                try:
                    return original()
                finally:
                    # TextIO's implicit line-buffer flush is not an explicit user flush.
                    if writing[0] == 0:
                        drain()
            return flush

        try:
            seen = set()
            for stream in (stdout, stderr):
                patch(stream, "write", guarded_write(stream.write))
                patch(stream, "writelines", guarded_write(stream.writelines))
                current = stream
                while current is not None and id(current) not in seen:
                    seen.add(id(current))
                    patch(current, "flush", observed_flush(current.flush))
                    current = getattr(current, "buffer", getattr(current, "raw", None))
        except BaseException:
            undo()
            raise

        def restore():
            if restored[0]:
                return
            restored[0] = True
            try:
                try:
                    if not stdout.closed:
                        stdout.flush()
                finally:
                    if not stderr.closed:
                        stderr.flush()
            finally:
                undo()
        return restore
    return install

__wasm_idle_flush_installer = __wasm_idle_make_flush_installer()
del __wasm_idle_make_flush_installer
__wasm_idle_flush_installer
`,qt=String.raw`
def __wasm_idle_make_session(emit, start):
    import ast
    import asyncio
    import base64
    import builtins
    import inspect
    import io
    import json
    import linecache
    import os
    import sys
    import traceback
    import types
    import warnings
    from collections import deque
    from pyodide.code import should_quiet

    compile_source, evaluate = builtins.compile, builtins.eval
    dump_json = json.dumps
    flags = ast.PyCF_ALLOW_TOP_LEVEL_AWAIT
    main_module = types.ModuleType("__main__")
    scope = main_module.__dict__
    missing = object()
    marker = object()
    cell_names = deque()
    state = types.SimpleNamespace(active=False, task=None, cancelled=False, limit=0, shown={})
    repr_methods = (
        ("_repr_html_", "text/html"),
        ("_repr_markdown_", "text/markdown"),
        ("_repr_svg_", "image/svg+xml"),
        ("_repr_png_", "image/png"),
        ("_repr_jpeg_", "image/jpeg"),
        ("_repr_latex_", "text/latex"),
        ("_repr_json_", "application/json"),
    )

    # Figures are rendered to PNG; the default browser backends need a DOM.
    os.environ.setdefault("MPLBACKEND", "Agg")

    def flush_streams():
        # Stream text written before a display must reach the host first.
        for stream in (sys.stdout, sys.stderr):
            try:
                stream.flush()
            except Exception:
                pass

    def encode(value):
        if isinstance(value, str):
            return value
        if isinstance(value, (bytes, bytearray, memoryview)):
            return base64.b64encode(value).decode("ascii")
        # Structured values such as application/json travel as JSON text.
        return json.dumps(value, default=str)

    def display_json(value):
        return dump_json(value, default=str, separators=(",", ":"))

    def bound(kind, data, metadata):
        # JSON escapes non-ASCII, so the serialized length is its wire byte length.
        limit = state.limit
        prefix = '{"type":' + display_json(kind) + ',"data":{'
        separator = '},"metadata":'
        available = limit - len(prefix) - len(separator) - 1
        if available < len("{}"):
            return None

        def entry(mime, value):
            return display_json({mime: value})[1:-1]

        values = {mime: encode(value) for mime, value in data.items()
                  if isinstance(mime, str) and value is not None}
        entries = {mime: entry(mime, value) for mime, value in values.items()}
        # Count one comma per entry, with no comma after the last one.
        used = sum(len(value) + 1 for value in entries.values())
        details = display_json(metadata)

        def fits(metadata_json):
            return max(0, used - 1) + len(metadata_json) <= available

        if not fits(details):
            omitted = {}
            marker = {"truncated": True, "limit": limit, "omitted": omitted}
            details = display_json({"wasm_idle": marker})
            if len(details) > available:
                details = "{}"
            # Drop caller metadata, then the largest rich representations in wire bytes.
            rich = (mime for mime in entries if mime != "text/plain")
            for mime in sorted(rich, key=lambda mime: len(entries[mime]), reverse=True):
                if fits(details):
                    break
                used -= len(entries.pop(mime)) + 1
                omitted[mime] = len(values[mime].encode("utf-8", "surrogatepass"))
            expanded = display_json({"wasm_idle": marker})
            if fits(expanded) or (not fits(details) and len(expanded) <= available):
                details = expanded

            if "text/plain" in entries and not fits(details):
                used -= len(entries.pop("text/plain")) + 1
                remaining = available - len(details) - used
                plain = values["text/plain"]
                size = len(plain.encode("utf-8", "surrogatepass"))
                note = f"\n... [truncated: {size} bytes exceed the {limit} byte display limit]"
                if len(entry("text/plain", note)) > remaining:
                    note = ""
                if len(entry("text/plain", note)) <= remaining:
                    low, high = 0, min(len(plain), remaining)
                    while low < high:
                        mid = (low + high + 1) // 2
                        if len(entry("text/plain", plain[:mid] + note)) <= remaining:
                            low = mid
                        else:
                            high = mid - 1
                    entries["text/plain"] = entry("text/plain", plain[:low] + note)
            elif "text/plain" not in entries and omitted:
                remaining = available - len(details) - used
                names = ", ".join(f"{mime} ({count} bytes)" for mime, count in omitted.items())
                note = entry("text/plain", f"[output omitted: {names} exceeds the {limit} byte display limit]")
                if len(note) > remaining:
                    note = entry("text/plain", "[output omitted]")
                if len(note) <= remaining:
                    entries["text/plain"] = note

        return prefix + ",".join(entries.values()) + separator + details + "}"

    def send(kind, data, metadata=None):
        if not isinstance(data, dict):
            raise TypeError("a MIME bundle must be a dict that maps MIME types to values")
        if metadata is not None and not isinstance(metadata, dict):
            raise TypeError("display metadata must be a dict or None")
        if not state.active:
            # Output published outside an execute has no cell to belong to.
            return
        payload = bound(kind, data, metadata or {})
        if payload is None:
            return
        flush_streams()
        emit(payload)

    def repr_method(value, name):
        if isinstance(value, type):
            return None
        try:
            # Objects that answer every attribute (mocks, proxies) have no real repr methods.
            if getattr(value, "_ipython_canary_method_should_not_exist_", None) is not None:
                return None
            method = getattr(value, name, None)
        except Exception:
            return None
        return method if callable(method) else None

    def call_repr(method, *args, **kwargs):
        try:
            return method(*args, **kwargs)
        except Exception:
            # Like IPython: a failing representation is reported and skipped.
            traceback.print_exc()
            return None

    def figure_png(figure):
        # Like IPython's inline backend: an empty figure has no image.
        if not figure.axes and not figure.lines:
            return None
        buffer = io.BytesIO()
        with warnings.catch_warnings():
            # Deprecations inside matplotlib's own renderer are not the cell's output.
            warnings.simplefilter("ignore", DeprecationWarning)
            figure.savefig(buffer, format="png", bbox_inches="tight")
        return buffer.getvalue()

    def format_object(value, include=None, exclude=None):
        data, metadata, detailed = {}, {}, set()
        try:
            data["text/plain"] = repr(value)
        except Exception as error:
            data["text/plain"] = f"<{type(value).__name__} object (repr raised {type(error).__name__})>"
        method = repr_method(value, "_repr_mimebundle_")
        if method is not None:
            result = call_repr(method, include=include, exclude=exclude)
            if isinstance(result, tuple) and len(result) == 2:
                result, details = result
                if isinstance(details, dict):
                    metadata.update(details)
            if isinstance(result, dict):
                data.update({mime: item for mime, item in result.items() if item is not None})
        for name, mime in repr_methods:
            method = None if mime in data else repr_method(value, name)
            if method is None:
                continue
            result = call_repr(method)
            if isinstance(result, tuple) and len(result) == 2:
                result, details = result
                if isinstance(details, dict) and result is not None:
                    metadata[mime] = details
                    detailed.add(mime)
            if result is not None:
                data[mime] = result
        figure_type = getattr(sys.modules.get("matplotlib.figure"), "Figure", None)
        if isinstance(figure_type, type) and isinstance(value, figure_type):
            if "image/png" not in data:
                image = call_repr(figure_png, value)
                if image:
                    data["image/png"] = image
            # The end of the execute must not publish this figure a second time.
            state.shown[id(value)] = value
        if include:
            data = {mime: item for mime, item in data.items() if mime in include}
        if exclude:
            data = {mime: item for mime, item in data.items() if mime not in exclude}
        for mime in detailed - data.keys():
            del metadata[mime]
        return data, metadata

    def display(*values, include=None, exclude=None, metadata=None, raw=False, **_ignored):
        """Publish each object as a MIME bundle built from its _repr_*_ methods."""
        for value in values:
            if raw:
                send("display_data", value, metadata)
                continue
            data, details = format_object(value, include, exclude)
            if metadata:
                details.update(metadata)
            send("display_data", data, details)

    def publish(bundle, metadata=None):
        """Publish a MIME bundle: a dict that maps MIME types to str, bytes or JSON values."""
        send("display_data", bundle, metadata)

    display.__wasm_idle_session__ = marker

    def show_figure(figure):
        if id(figure) in state.shown:
            return
        data, metadata = format_object(figure)
        if "image/png" in data:
            send("display_data", data, metadata)

    def flush_figures():
        pyplot = sys.modules.get("matplotlib.pyplot")
        if pyplot is None:
            return
        patch_pyplot(pyplot)
        numbers = list(pyplot.get_fignums())
        for number in numbers:
            show_figure(pyplot.figure(number))
        if numbers:
            pyplot.close("all")

    def patch_pyplot(pyplot):
        if getattr(getattr(pyplot, "show", None), "__wasm_idle_session__", None) is not marker:
            def show(*args, **kwargs):
                flush_figures()
            show.__wasm_idle_session__ = marker
            pyplot.show = show
        figure_type = getattr(sys.modules.get("matplotlib.figure"), "Figure", None)
        if isinstance(figure_type, type) and (
            getattr(getattr(figure_type, "show", None), "__wasm_idle_session__", None) is not marker
        ):
            def show_one(self, *args, **kwargs):
                show_figure(self)
            show_one.__wasm_idle_session__ = marker
            figure_type.show = show_one

    def patch_ipython(functions):
        original = getattr(functions, "display", None)
        if getattr(original, "__wasm_idle_session__", None) is marker:
            return

        def publish_display_data(data, metadata=None, *args, **kwargs):
            send("display_data", data, metadata)

        functions.display = display
        functions.publish_display_data = publish_display_data
        # Rebind re-exports made before the session saw this module.
        for name in ("IPython.display", "IPython.core.display", "IPython"):
            module = sys.modules.get(name)
            if module is not None and original is not None and getattr(module, "display", None) is original:
                module.display = display

    import_hooks = {
        "matplotlib.pyplot": patch_pyplot,
        "IPython.core.display_functions": patch_ipython,
    }

    class PostImportLoader:
        def __init__(self, loader, hook):
            self.loader = loader
            self.hook = hook

        def create_module(self, spec):
            return self.loader.create_module(spec)

        def exec_module(self, module):
            self.loader.exec_module(module)
            try:
                self.hook(module)
            except Exception:
                pass

        def __getattr__(self, name):
            return getattr(self.loader, name)

    class PostImportFinder:
        # Patch a hooked module as soon as its import completes, so the code that
        # imports it for the first time already sees the session's functions.
        def __init__(self):
            self.finding = set()

        def find_spec(self, fullname, path=None, target=None):
            hook = import_hooks.get(fullname)
            if hook is None or fullname in self.finding:
                return None
            self.finding.add(fullname)
            try:
                spec = None
                for finder in list(sys.meta_path):
                    find = None if finder is self else getattr(finder, "find_spec", None)
                    if find is None:
                        continue
                    spec = find(fullname, path, target)
                    if spec is not None:
                        break
            finally:
                self.finding.discard(fullname)
            if spec is not None and hasattr(spec.loader, "exec_module"):
                spec.loader = PostImportLoader(spec.loader, hook)
            return spec

    finder = PostImportFinder()
    sys.meta_path.insert(0, finder)

    def ensure_patched():
        # Covers modules imported before the session existed or without the finder.
        for name, hook in import_hooks.items():
            module = sys.modules.get(name)
            if module is not None:
                try:
                    hook(module)
                except Exception:
                    pass

    display_module = types.ModuleType("wasm_idle_display", "Rich output for wasm-idle Python sessions.")
    display_module.display = display
    display_module.publish = publish
    display_module.__all__ = ["display", "publish"]
    sys.modules["wasm_idle_display"] = display_module
    # Notebook code calls display() without importing it.
    scope["display"] = display

    def remember_source(filename, source):
        # Tracebacks and inspect read cell sources from linecache; keep a bounded history.
        linecache.cache[filename] = (len(source), None, source.splitlines(True), filename)
        cell_names.append(filename)
        while len(cell_names) > 256:
            linecache.cache.pop(cell_names.popleft(), None)

    def compile_cell(source, filename):
        try:
            tree = ast.parse(source, filename, "exec")
            result = None
            # A trailing semicolon suppresses the result, as in IPython.
            if tree.body and isinstance(tree.body[-1], ast.Expr) and not should_quiet(source):
                result = ast.Expression(tree.body.pop().value)
            return (
                compile_source(tree, filename, "exec", flags=flags, dont_inherit=True) if tree.body else None,
                None if result is None
                else compile_source(result, filename, "eval", flags=flags, dont_inherit=True),
            )
        except SyntaxError as error:
            # The cell never ran: the compiler's own frames say nothing about it.
            raise error.with_traceback(None)

    async def run_cell(source, filename):
        body, result = compile_cell(source, filename)
        if body is not None:
            pending = evaluate(body, scope)
            if body.co_flags & inspect.CO_COROUTINE:
                await pending
        if result is not None:
            value = evaluate(result, scope)
            if result.co_flags & inspect.CO_COROUTINE:
                value = await value
            if value is not None:
                data, metadata = format_object(value)
                send("execute_result", data, metadata)

    async def execute(source, count, limit):
        filename = f"<cell-{count}>"
        state.active, state.cancelled, state.limit = True, False, limit
        state.task = asyncio.current_task()
        previous_main = sys.modules.get("__main__", missing)
        sys.modules["__main__"] = main_module
        status, error = "ok", None
        try:
            # A host may signal immediately after receiving this notification.
            # Enter the cell's interrupt handler before exposing its start.
            if not start():
                return json.dumps({"status": "interrupted"})
            try:
                remember_source(filename, source)
                ensure_patched()
                await run_cell(source, filename)
            finally:
                # Inline-backend behaviour: figures left open are published and closed.
                try:
                    flush_figures()
                except Exception:
                    traceback.print_exc()
        except KeyboardInterrupt as stop:
            status, error = "interrupted", describe(stop)
        except asyncio.CancelledError as stop:
            status, error = "interrupted" if state.cancelled else "error", describe(stop)
        except BaseException as failure:
            status, error = "error", describe(failure)
        finally:
            state.active, state.task = False, None
            state.shown.clear()
            if previous_main is missing:
                sys.modules.pop("__main__", None)
            else:
                sys.modules["__main__"] = previous_main
        return json.dumps({"status": status, "error": error})

    session_code = {compile_cell.__code__, run_cell.__code__, execute.__code__}

    def describe(error):
        frames = error.__traceback__
        while frames is not None and frames.tb_frame.f_code in session_code:
            frames = frames.tb_next
        try:
            lines = "".join(traceback.format_exception(type(error), error, frames)).splitlines()
        except Exception:
            lines = [type(error).__name__]
        try:
            message = str(error)
        except Exception:
            message = ""
        return {"ename": type(error).__name__, "evalue": message, "traceback": lines}

    def cancel():
        # Only code suspended in an await can be reached this way; running code is
        # stopped by the interrupt buffer instead.
        task = state.task
        if task is None or task.done():
            return False
        state.cancelled = True
        task.cancel()
        return True

    def dispose():
        if finder in sys.meta_path:
            sys.meta_path.remove(finder)
        if sys.modules.get("wasm_idle_display") is display_module:
            del sys.modules["wasm_idle_display"]
        scope.clear()

    return {"execute": execute, "cancel": cancel, "dispose": dispose}

__wasm_idle_make_session
`,Jt=e=>e===void 0||e===``||e===`.`;function Yt(e,t={}){let n=e.FS,r,i=!1,a=e=>{let t=r?.request;t&&t.onDisplay(JSON.parse(e))},o=()=>{let e=r;return!e||e.cancelled?!1:(e.running=!0,e.request.onStart?.(),!0)},s=e.runPython(qt),c;try{c=s(a,o)}finally{s.destroy()}let l,u,d;try{l=c.get(`execute`),u=c.get(`cancel`),d=c.get(`dispose`)}catch(e){throw l?.destroy(),u?.destroy(),d?.destroy(),e}finally{c.destroy()}let f=()=>{if(i)throw Error(`Python session kernel is disposed`)},p=e=>{let t=Le(e);if(!n.analyzePath(t).exists)throw Error(`No such file or directory: ${t}`);return t};return{async execute(n){if(f(),r)throw Error(`Python session is already executing`);let i={cancelled:!1,running:!1,request:n};r=i;try{try{await n.prepare?.()}catch(e){if(i.cancelled||e?.type===`KeyboardInterrupt`)return{status:`interrupted`};throw e}if(i.cancelled)return{status:`interrupted`};let r=Gt(e,{initialInput:n.stdin??``,readInput:()=>null,emit:(e,t)=>n.onStream(t,e),separateStreams:!0}),a;try{try{if(!t.installFlushHooks)throw Error(`Python flush hooks are unavailable`);a=t.installFlushHooks(r.flush)}catch{r.disableBatching()}let e=l(n.code,n.executionCount,n.maxDisplayBytes);try{return JSON.parse(await e)}finally{e.destroy()}}catch(e){if(e?.type===`KeyboardInterrupt`)return{status:`interrupted`};throw e}finally{i.running=!1;try{a?.()}finally{try{a?.destroy()}finally{r.close()}}}}finally{r=void 0}},cancel(){return!r||i?!1:(r.cancelled=!0,!r.running||!!u())},readFile(e,t){f();let r=p(e),i=n.stat(r);if(!n.isFile(i.mode))throw Error(`Not a regular file: ${r}`);if(i.size>t)throw Error(`File ${r} is ${i.size} bytes; limit is ${t}`);return n.readFile(r)},listFiles(e,t){f();let r=Jt(e)?``:Le(e);if(r){let e=``;for(let t of r.split(`/`))if(e=e?`${e}/${t}`:t,!n.isDir(n.lstat(e).mode))throw Error(`Not a directory: ${e}`)}let i=[],a=[r],o=!1;for(;a.length&&!o;){let e=a.shift(),r=n.readdir(e||`.`).filter(e=>e!==`.`&&e!==`..`).sort();for(let s of r){if(i.length>=t.maxEntries){o=!0;break}let r=e?`${e}/${s}`:s,c=n.lstat(r),l=n.isLink(c.mode)?`symlink`:n.isDir(c.mode)?`directory`:n.isFile(c.mode)?`file`:`other`;i.push({path:r,type:l,size:l===`file`?c.size:0}),l===`directory`&&t.recursive&&a.push(r)}}return i.sort((e,t)=>e.path<t.path?-1:+(e.path>t.path)),{entries:i,truncated:o}},writeFiles(e,t){f();for(let r of Re(e,t)){let e=r.path.slice(0,Math.max(0,r.path.lastIndexOf(`/`)));e&&n.mkdirTree(e),n.writeFile(r.path,r.content)}},dispose(){if(!i){i=!0;try{d()}finally{l.destroy(),u.destroy(),d.destroy()}}}}}function Xt(e,t){let n;try{n=new URL(e)}catch{throw Error(`${t} URL is invalid: ${e}`)}if(n.protocol!==`http:`&&n.protocol!==`https:`)throw Error(`${t} URL must use HTTP(S): ${e}`);if(n.username||n.password||n.hash)throw Error(`${t} URL must not include credentials or a fragment: ${e}`);if(/%2f|%5c/iu.test(n.pathname))throw Error(`${t} URL must not include encoded path separators: ${e}`);return n}function Zt(e,t){try{Promise.resolve(e.body?.cancel(t)).catch(()=>void 0)}catch{}}function Qt(e){let t=e.reason;return t===void 0?new DOMException(`The runtime asset download was aborted`,`AbortError`):t}async function $t(e){if(!e.expected)return en(e);let t=e.maxAssetBytes??134217728;if(!Number.isSafeInteger(t)||t<=0)throw TypeError(`Runtime asset maxAssetBytes must be a positive safe integer`);let n=Xt(e.url,e.label).href,r=ue(e.persistentCache),i={...e.expected},a=[{sha256:i.sha256,bytes:i.bytes}];i.uncompressedSha256!==void 0&&i.uncompressedBytes!==void 0&&a.push({sha256:i.uncompressedSha256,bytes:i.uncompressedBytes});let o=JSON.stringify([`worker-asset-fetch-v1`,`exact-url`,`redirect-error`,`mime-unchecked`,t]);for(let i of a){if(i.bytes!==void 0&&i.bytes>t)continue;let a=await Te({identity:{url:n,...i,validationKey:o},cache:r,signal:e.signal});if(a){if(a.byteLength>t)throw Error(`${e.label} exceeds the ${t} byte limit`);if(await e.verify?.(a),e.onProgress?.({loaded:a.byteLength,total:a.byteLength}),e.signal?.aborted)throw Qt(e.signal);return Uint8Array.from(a)}}let s=await en(e),c=(s[0]!==31||s[1]!==139)&&a.length>1?a[1]:a[0];if(e.verify?await e.verify(s):await N({asset:n,...e.integrityContext,bytes:s,expected:c}),await Ee({identity:{url:n,...c,validationKey:o},cache:r,signal:e.signal,bytes:s}),e.signal?.aborted)throw Qt(e.signal);return s}async function en({fetch:e=globalThis.fetch,url:t,label:n,cache:r,maxAssetBytes:i=134217728,onProgress:a,signal:o}){if(!Number.isSafeInteger(i)||i<=0)throw TypeError(`Runtime asset maxAssetBytes must be a positive safe integer`);let s,c,l,u=!1,d=!1,f,p,m=o?new Promise((e,t)=>{f=t}):void 0;m&&m.catch(()=>void 0);let h=e=>{if(u)return;u=!0,s=e,c={reason:e};let t=p;p=void 0;try{t?.(e)}catch{}f?.(c)},g=()=>{if(u||d||!o)return;d=!0;let e;try{e=Qt(o)}catch(t){e=t}finally{d=!1}h(e)},_=()=>{if(u)throw c;if(!o)return;let e;try{e=o.aborted}catch(e){throw u||h(e),c}if(e&&g(),u)throw c},v=!1;try{if(o){v=!0;try{o.addEventListener(`abort`,g,{once:!0})}catch(e){throw _(),e}_()}let d=Xt(t,n),f={credentials:`omit`,redirect:`error`,referrerPolicy:`no-referrer`};r&&(f.cache=r),o&&(f.signal=o);let h;try{h=Promise.resolve(e(d.href,f))}catch(e){throw _(),e}let y;try{_(),y=m?await Promise.race([h,m]):await h}catch(e){if(u&&e===c){let e=s;h.then(t=>Zt(t,e),()=>void 0)}throw e}p=e=>Zt(y,e),_();let b,x;try{if(y.url){let e;try{e=new URL(y.url)}catch{throw Error(`${n} response URL is invalid: ${y.url}`)}if(e.href!==d.href)throw Error(`${n} response URL mismatch: expected ${d.href}, received ${e.href}`)}if(!y.ok)throw Error(`failed to load ${n} from ${d.href}: ${y.status}`);let e=y.headers.get(`content-length`);if(e!==null){let t=e.trim(),r=Number(t);if(!/^\d+$/u.test(t)||!Number.isSafeInteger(r))throw Error(`${n} has an invalid Content-Length`);b=r}if(b!==void 0&&b>i)throw Error(`${n} exceeds the ${i} byte limit`);x=y.body}catch(e){throw _(),e}if(_(),!x){_();let e;try{e=y.arrayBuffer()}catch(e){throw _(),e}e.catch(()=>void 0),_();let t=m?await Promise.race([e,m]):await e;_();let r=new Uint8Array(t);if(r.byteLength>i)throw Error(`${n} exceeds the ${i} byte limit`);try{a?.({loaded:r.byteLength,total:b??r.byteLength})}catch(e){throw _(),e}if(_(),p=void 0,o&&v){v=!1;try{o.removeEventListener(`abort`,g)}catch{}_()}return r}let S;try{S=x.getReader()}catch(e){throw _(),e}let C=!1;p=e=>{if(!C){C=!0;try{Promise.resolve(S.cancel(e)).catch(()=>void 0)}catch{}}};let w=0,T,E;try{for(_(),T=new Uint8Array(Math.min(i,b??65536));;){_();let e;try{e=S.read()}catch(e){throw _(),e}e.catch(()=>void 0),_();let{done:t,value:r}=m?await Promise.race([e,m]):await e;if(_(),t)break;if(!r)continue;let o=w+r.byteLength;if(o>i)throw Error(`${n} exceeds the ${i} byte limit`);if(o>T.byteLength){let e=Math.min(i,Math.max(o,T.byteLength*2)),t=new Uint8Array(e);t.set(T.subarray(0,w)),T=t}T.set(r,w),w=o;try{a?.({loaded:w,total:b})}catch(e){throw _(),e}_()}}catch(e){let t=u&&e===c?s:e,n=p;p=void 0;try{n?.(t)}catch{}l={reason:t}}finally{try{S.releaseLock()}catch(e){u||(E={error:e})}}if(l)throw l;if(_(),E)throw E.error;w!==T.byteLength&&(T=T.slice(0,w));try{a?.({loaded:w,total:b??w})}catch(e){throw _(),e}if(_(),p=void 0,o&&v){v=!1;try{o.removeEventListener(`abort`,g)}catch{}_()}return T}catch(e){let t=l&&e===l?l.reason:u&&e===c?s:e,n=p;p=void 0;try{n?.(t)}catch{}throw t}finally{if(o&&v)try{o.removeEventListener(`abort`,g)}catch{}}}self.document={querySelector(){return null},querySelectorAll(){return[]}};let tn,q,nn,rn,J,Y,X=``,an=!1,Z,Q,on,sn,cn,ln,un,dn,fn,pn,mn,hn=0;function gn(){let{port1:e,port2:t}=new MessageChannel;return new Promise(n=>{e.onmessage=({data:t})=>{e.close(),n(t??``)},self.postMessage({buffer:!0,stdinPort:t},[t])})}let _n,vn;const yn={hy:{label:`Hy`,readyLabel:`Compiling Hy core`,importSource:`import importlib
importlib.invalidate_caches()
import hy
import hy.compiler
hy.__version__`},aheui:{label:`Aheui`,readyLabel:`Loading Aheui interpreter`,importSource:`import importlib
importlib.invalidate_caches()
from aheui.version import VERSION
VERSION`},apecode:{label:`APECode`,readyLabel:`Loading APECode interpreter`,importSource:`import importlib
importlib.invalidate_caches()
import apecode
from apecode.cli import run_source
apecode.__version__`}},bn=/^[A-Za-z0-9][A-Za-z0-9._+-]*\.whl$/u,xn=/^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$/u;function Sn(e,t){let{label:n}=yn[t],r=e;if(!r||r.language!==t||typeof r.version!=`string`||!xn.test(r.version)||t===`apecode`&&r.version!==`0.1.0`||!Array.isArray(r.wheels)||r.wheels.length===0||r.wheels.length>8)throw Error(`${n} runtime configuration is invalid`);if(t===`apecode`&&r.wheels.length!==He.length)throw Error(`${n} runtime wheel receipt is invalid`);let i=r.wheels.map((e,r)=>{let i=t===`apecode`?He[r]:void 0;if(!e||typeof e.url!=`string`||typeof e.fileName!=`string`||!bn.test(e.fileName)||!Number.isSafeInteger(e.bytes)||e.bytes<=0||typeof e.sha256!=`string`||!/^[a-f0-9]{64}$/u.test(e.sha256)||i!==void 0&&(e.fileName!==i.fileName||e.bytes!==i.bytes||e.sha256!==i.sha256))throw Error(`${n} runtime wheel receipt is invalid`);return e});return{version:r.version,wheels:i}}async function Cn(e,t){let{label:n,readyLabel:r,importSource:i}=yn[t],{version:a,wheels:o}=Sn(e,t),s={hy:cn,aheui:ln,apecode:un},c=s[t];if(c===a)return;if(c!==void 0)throw Error(`${n} runtime version changed`);if(Object.entries(s).some(([e,n])=>e!==t&&n!==void 0))throw Error(`Python runtime extension language changed`);let l=String(Y.runPython(`import sysconfig
sysconfig.get_path("purelib")`));for(let[e,r]of o.entries()){$(60+Math.floor(e*30/o.length),`Loading ${r.fileName}`);let i=await $t({url:new URL(r.url,globalThis.location?.href).href,label:`${n} wheel ${r.fileName}`,cache:`force-cache`,expected:{bytes:r.bytes,sha256:r.sha256},maxAssetBytes:Math.min(sn??r.bytes,r.bytes),integrityContext:{asset:r.fileName,runtimeId:t.toUpperCase()}});Y.unpackArchive(i,`whl`,{extractDir:l})}$(92,r);let u=String(Y.runPython(i));if(u!==a)throw Error(`${n} runtime version mismatch: expected ${a}, loaded ${u}`);t===`hy`?cn=a:t===`aheui`?ln=a:un=a}const wn=`
if not globals().get("__wasm_idle_img_inited__", False):
    globals()["__wasm_idle_img_inited__"] = True
    import base64, io, time
    try:
        from js import postMessage
    except Exception:
        postMessage = None
    _MAX_WIDTH = 1280
    _MAX_HEIGHT = 720
    _WEBP_QUALITY = 85
    try:
        from PIL import Image
        _RESAMPLE = Image.Resampling.LANCZOS if hasattr(Image, "Resampling") else Image.LANCZOS
    except Exception:
        Image = None
        _RESAMPLE = None

    def __wasm_idle_rasterize_svg(raw):
        try:
            import cairosvg
            return cairosvg.svg2png(bytestring=raw)
        except Exception:
            return None

    def __wasm_idle_to_webp(raw):
        if Image is None or _RESAMPLE is None:
            return None
        try:
            img = Image.open(io.BytesIO(raw))
            img.load()
            if _MAX_WIDTH > 0 and _MAX_HEIGHT > 0:
                img.thumbnail((_MAX_WIDTH, _MAX_HEIGHT), _RESAMPLE)
            if img.mode not in ("RGB", "RGBA"):
                img = img.convert("RGBA" if "A" in img.mode else "RGB")
            buf = io.BytesIO()
            img.save(buf, format="WEBP", quality=_WEBP_QUALITY, method=6)
            return buf.getvalue()
        except Exception:
            return None

    def __wasm_idle_send_img(mime, raw):
        try:
            if postMessage is None:
                return
            if raw is None:
                return
            if isinstance(raw, str):
                raw_bytes = raw.encode("utf-8")
            else:
                raw_bytes = raw
            if mime == "image/svg+xml":
                raster = __wasm_idle_rasterize_svg(raw_bytes)
                if raster:
                    raw_bytes = raster
                    mime = "image/png"
            webp = __wasm_idle_to_webp(raw_bytes)
            if webp:
                raw_bytes = webp
                mime = "image/webp"
            b64 = base64.b64encode(raw_bytes).decode("ascii")
            ts = int(time.time() * 1000)
            postMessage({"type": "img", "data": {"mime": mime, "b64": b64, "ts": ts}})
        except Exception:
            pass

    def __wasm_idle_capture_fig(fig):
        try:
            buf = io.BytesIO()
            fig.savefig(buf, format="png", bbox_inches="tight")
            __wasm_idle_send_img("image/png", buf.getvalue())
            buf.close()
        except Exception:
            pass

    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        from matplotlib.figure import Figure
        _orig_show = plt.show

        def _show(*args, **kwargs):
            try:
                figs = [plt.figure(num) for num in plt.get_fignums()]
                if not figs:
                    figs = [plt.gcf()]
                for fig in figs:
                    __wasm_idle_capture_fig(fig)
                plt.close("all")
            except Exception:
                pass
            try:
                return _orig_show(*args, **kwargs)
            except Exception:
                return None

        plt.show = _show

        _orig_fig_show = Figure.show

        def _fig_show(self, *args, **kwargs):
            try:
                __wasm_idle_capture_fig(self)
            except Exception:
                pass
            try:
                return _orig_fig_show(self, *args, **kwargs)
            except Exception:
                return None

        Figure.show = _fig_show
    except Exception:
        pass

    try:
        from IPython import display as _ip_display
        _orig_display = _ip_display.display

        def _display(*objs, **kwargs):
            for obj in objs:
                try:
                    if hasattr(obj, "_repr_png_"):
                        data = obj._repr_png_()
                        if data:
                            __wasm_idle_send_img("image/png", data)
                            continue
                    if hasattr(obj, "_repr_svg_"):
                        data = obj._repr_svg_()
                        if data:
                            __wasm_idle_send_img("image/svg+xml", data)
                            continue
                except Exception:
                    pass
            try:
                return _orig_display(*objs, **kwargs)
            except Exception:
                return None

        _ip_display.display = _display
    except Exception:
        pass
`,Tn=/^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}(?:[A-Za-z0-9._+-]{0,64})?$/u,En=[`pyodide.mjs`,`pyodide.asm.mjs`,`pyodide-lock.json`,`pyodide.asm.wasm`,`python_stdlib.zip`],Dn=e=>{if(typeof e!=`string`||!Tn.test(e))throw Error(`Pyodide runtime version is invalid`);return new URL(`v${encodeURIComponent(e)}/full/`,`https://cdn.jsdelivr.net/pyodide/`).href};function $(e,t){self.postMessage({progress:{percent:e,stage:t}})}async function On(e){let t=URL.createObjectURL(new Blob([e.bytes.slice().buffer],{type:e.mimeType||`text/javascript`}));try{return await import(
/* @vite-ignore */
t)}finally{URL.revokeObjectURL(t)}}async function kn(e,t=`run`){if(Y)return;let n=e.endsWith(`/`)?e:`${e}/`,r=Ct(`pyodide.asm.wasm`);r.catch(()=>void 0);let[i,a,o,s]=await Promise.all([bt(`pyodide.asm.mjs`),bt(`pyodide.mjs`),an?void 0:bt(`pyodide-lock.json`),bt(`python_stdlib.zip`)]),{default:c}=await On(i);if(typeof c!=`function`)throw Error(`Pyodide module factory is unavailable`);let l=await On(a),u=n,d;if(!an){if(u=Dn(l.version),!o)throw Error(`Python runtime lock file is unavailable`);let e=Ve(o.bytes);vt({baseUrl:u,assets:[...e.packageAssets],runtimeAssets:En}),d=e.lock}let{loadPyodide:f}=l,p=(t={})=>wt(n,()=>f({indexURL:e,createPyodideModule:c,packageBaseUrl:u,...d?{lockFileContents:d}:{},...t}),{module:r,standardLibrary:s.bytes}),m=Q?await Dt(l.version,{entry:a.bytes,emscripten:i.bytes,standardLibrary:s.bytes}).catch(()=>void 0):void 0;if(t===`snapshot`){if(!m)throw Error(`Python snapshots require the persistent runtime cache`);Y=await p({_makeSnapshot:!0}),on={key:m,restored:!1};return}let h=m&&Q?await kt(Q,m):void 0,g=!1;if(m&&h)try{let e=await p({_loadSnapshot:h});if(e.runPython(`def __wasm_idle_snapshot_restored():
    globals().pop("__wasm_idle_snapshot_restored", None)
    import sys
    random = sys.modules.get("random")
    if random is not None:
        random.seed()
    time = sys.modules.get("time")
    if time is not None and hasattr(time, "tzset"):
        time.tzset()
    return 1 + 1
__wasm_idle_snapshot_restored()
`)!==2)throw Error(`Restored Python snapshot failed its self-check`);Y=e,g=!0}catch{await Q?.remove(m).catch(()=>void 0)}Y||=await p(),on=m?{key:m,restored:g}:void 0,_n=Y.runPython(Kt)}function An(e){Q=e&&typeof e==`object`&&e.enabled===!0&&typeof crypto?.subtle?.digest==`function`?se(e):void 0}function jn(){return dn??=Nt(Y,wn)}async function Mn(e,t=[]){let n=jn(),r=[...new Set([e,...t.flatMap(({content:e})=>typeof e==`string`?[e]:[])].map(e=>n.importSource(e)))].filter(Boolean).join(`
`);r&&await Y.loadPackagesFromImports(r)}function Nn(e,t,n=[]){return JSON.stringify([e,t??null,n.filter(({content:e})=>typeof e==`string`).map(({path:e,content:t})=>[e,t])])}function Pn(e){return e.replaceAll(`\\`,`/`).split(`/`).filter(e=>e&&e!==`.`&&e!==`..`).join(`/`)}function Fn(e=[],t){let n=Y.FS;if(t){let r=e.map(e=>({...e,path:Pn(e.path)})).filter(e=>e.path&&e.path!==t.path);r.push(t),fn??=Rt(Y),fn(r.map(e=>e.path)),pn??=zt(n),pn(r);return}for(let t of e){let e=Pn(t.path);if(!e)continue;let r=e.split(`/`).slice(0,-1).join(`/`);r&&n.mkdirTree(r),n.writeFile(e,t.content,{encoding:`utf8`})}}async function In(e,t,n,r,i){let a=Y.FS,o=r===`aheui`?`main.aheui`:`main.ape`,s=`/tmp/__wasm_idle_${r}__/${Pn(t||``)||o}`,c=new TextEncoder,l=new TextDecoder(`utf-8`,{ignoreBOM:!0}),u=new TextDecoder(`utf-8`,{ignoreBOM:!0}),d=typeof n==`string`,f=d?n:null,p=!1,m=e=>{e&&postMessage({output:e})};Y.setStdin({stdin:()=>{if(p)return null;let e;return d?(e=f,f=null):e=re(tn,()=>postMessage({buffer:!0})),e===null?(p=!0,null):c.encode(e)},autoEOF:!1,isatty:!1}),Y.setStdout({write:e=>(m(l.decode(e,{stream:!0})),e.length)}),Y.setStderr({write:e=>(m(u.decode(e,{stream:!0})),e.length)});try{a.mkdirTree(s.slice(0,s.lastIndexOf(`/`))),a.writeFile(s,e,{encoding:`utf8`}),postMessage({progress:{kind:`ready`,state:`running`,reason:`started`,label:`${yn[r].label} program started`}}),await i(s)}finally{m(l.decode()),m(u.decode()),Y.setStdin({error:!0}),Y.setStdout({write:e=>e.length}),Y.setStderr({write:e=>e.length}),a.analyzePath(s).exists&&a.unlink(s)}}async function Ln(e,t,n){await In(e,t,n,`aheui`,e=>Y.runPythonAsync(`import importlib
import aheui.aheui as __wasm_idle_aheui
__wasm_idle_aheui = importlib.reload(__wasm_idle_aheui)
__wasm_idle_aheui.entry_point(["aheui", "--no-c", "--warning-limit=0", ${JSON.stringify(e)}])
None
`))}async function Rn(e,t,n){await In(e,t,n,`apecode`,e=>Y.runPythonAsync(`import sys
from apecode.cli import run_source as __wasm_idle_apecode_run_source
with open(${JSON.stringify(e)}, "r", encoding="utf-8") as __wasm_idle_apecode_source:
    try:
        __wasm_idle_apecode_status = __wasm_idle_apecode_run_source(
            __wasm_idle_apecode_source.read(), sys.stdin, sys.stdout, sys.stderr)
    finally:
        sys.stdout.flush()
        sys.stderr.flush()
if __wasm_idle_apecode_status != 0:
    raise RuntimeError(f"APECode interpreter exited with status {__wasm_idle_apecode_status}")
None
`))}async function zn(e){let{id:t,type:n}=e,r=(e,n=[])=>self.postMessage({session:{id:t,...e}},n);if(n===`interrupt`){S(J)&&(J[0]=0),vn?.cancel();return}try{await kn(X);let t=vn??=Yt(Y,{installFlushHooks:_n});if(n===`execute`){let{code:n,workspaceFiles:i}=e;J=new Uint8Array(e.interrupt);let a=S(J);a&&Y.setInterruptBuffer(J),r({done:await t.execute({code:n,executionCount:e.executionCount,stdin:e.stdin,maxDisplayBytes:e.maxDisplayBytes,prepare:async()=>{let t=[];if(i){let n=Re(i,e.workspaceLimits);fn??=Rt(Y),fn(n.map(e=>e.path)),pn??=zt(Y.FS),pn(n),t=n.filter(e=>/\.py$/i.test(e.path))}await Mn(n,t)},onStart:()=>r({event:`started`}),onStream:(e,t)=>r({event:`stream`,name:e,text:t}),onDisplay:e=>r({event:`display`,...e})}).finally(()=>{a&&(J[0]=0,Y.setInterruptBuffer())})})}else if(n===`readFile`){let n=t.readFile(e.path,e.maxBytes);r({done:n},[n.buffer])}else if(n===`listFiles`)r({done:t.listFiles(e.directory,{recursive:e.recursive===!0,maxEntries:e.maxEntries})});else if(n===`writeFiles`)t.writeFiles(e.files,e.workspaceLimits),r({done:!0});else throw Error(`Unknown Python session request`)}catch(e){r({failed:e?.message||`Unknown error`})}}self.onmessage=async e=>{if(yt(e.data))return;if(e.data?.session){await zn(e.data.session);return}let{code:n,buffer:r,debugBuffer:i,watchBuffer:a,watchResultBuffer:o,load:s,interrupt:c,assets:l,compile:u,fileName:d,optimize:f,invalidationMode:p,timestamp:m,maxArtifactBytes:h,prepare:g,stdin:_,debug:v=!1,breakpoints:y=[],pauseOnEntry:b=!1,activePath:x,debugPath:C,workspaceFiles:w,language:T=`python`,extension:E}=e.data,D=T===`hy`,ee=T===`aheui`,O=T===`apecode`,k=ee||O,A=!D&&!k,j=O?`APECode`:`Aheui`,ie=Pn(x||``)||(D?`__wasm_idle_user__.hy`:`__wasm_idle_user__.py`),M=A&&typeof n==`string`?{path:ie,content:n}:void 0;if(s){Z=void 0;try{let n=l;X=n?.baseUrl||X,an=n?.useAssetBridge===!0,sn=n?.maxAssetBytes,_t(n||null),An(e.data.persistentCache),$(2,`Loading Pyodide module`),await kn(X);let r=on&&!on.restored?on.key:void 0;E!==void 0&&await Cn(E,E?.language===`aheui`?`aheui`:E?.language===`apecode`?`apecode`:`hy`),$(100,`Pyodide runtime ready`),postMessage({load:!0,...r?{pythonSnapshotKey:r}:{},...t()?{jspi:!0}:{}})}catch(e){self.postMessage({error:e.message||`Unknown error`})}}else if(e.data.buildSnapshot)try{let t=l;X=t?.baseUrl||X,an=t?.useAssetBridge===!0,sn=t?.maxAssetBytes,_t(t||null),An(e.data.persistentCache),await kn(X,`snapshot`);let n=on?.key;if(!n||n!==e.data.buildSnapshot||!Q)throw Error(`Python snapshot runtime does not match the request`);let r=Y.makeMemorySnapshot(),i=await At(Q,n,r);self.postMessage({pythonSnapshot:{stored:i}})}catch(e){self.postMessage({pythonSnapshot:{stored:!1,error:e?.message||`Unknown error`}})}else if(u)try{if(T!==`python`)throw Error(`Bytecode compilation is supported only for Python`);await kn(X),$(10,`Compiling Python bytecode`);let e=It(Y,n,d,f,h,{invalidationMode:p,timestamp:m});$(100,`Python bytecode ready`),self.postMessage({compiled:e},[e.data.buffer])}catch(e){self.postMessage({error:e.message||`Unknown error`,...e.code===`output-limit`?{outputLimit:{actual:e.actual,limit:e.limit}}:{}})}else if(g){Z=void 0;try{if(ee&&ln===void 0)throw Error(`Aheui runtime is not installed`);if(O&&un===void 0)throw Error(`APECode runtime is not installed`);if(k&&v)throw Error(`${j} debugging is not supported`);$(5,k?`Preparing ${j} source`:`Preparing Python workspace`);let e=Nn(n,x,w);await kn(X),k||Fn(w,M),A&&($(15,`Resolving Python imports`),await Mn(n,w)),Z=e,k?$(100,`${j} source ready`):$(100,`Python packages ready`),self.postMessage({results:!0})}catch(e){Z=void 0,self.postMessage({error:e.message||`Unknown error`})}}else if(typeof n==`string`){let s=Z;Z=void 0;try{if(await kn(X),k||Fn(w,M),D&&cn===void 0)throw Error(`Hy runtime is not installed`);if(ee&&ln===void 0)throw Error(`Aheui runtime is not installed`);if(O&&un===void 0)throw Error(`APECode runtime is not installed`);if(D&&v)throw Error(`Hy debugging is not supported`);if(k&&v)throw Error(`${j} debugging is not supported`);A&&s!==Nn(n,x,w)&&await Mn(n,w)}catch(e){self.postMessage({error:e.message||`Unknown error`});return}let l=Date.now();tn=new Int32Array(r),q=new Int32Array(i),nn=new Int32Array(a),rn=new Int32Array(o),J=new Uint8Array(c);let u=v&&e.data.debugPort?Ut(e.data.debugPort,y??[]):void 0;if(v&&!u&&!S(q)){self.postMessage({error:`Python debugging requires SharedArrayBuffer.`});return}if(S(J)&&Y.setInterruptBuffer(J),k){try{ee?await Ln(n,x,_):await Rn(n,x,_),self.postMessage({results:!0})}catch(e){self.postMessage({error:e.message||`Unknown error`})}return}let d=Gt(Y,{initialInput:typeof _==`string`?_:void 0,readInput:()=>re(tn,()=>postMessage({buffer:!0})),emit:e=>postMessage({output:e})});self.prompt=d.prompt;let f,p=!1,m=()=>{if(!p){p=!0;try{f?.()}finally{try{f?.destroy()}finally{d.close(),delete self.prompt}}}},h,g=`__wasm_idle_python_debug_trace_${l}`,T=`__wasm_idle_python_debug_pause_${l}`,E=`__wasm_idle_python_debug_wait_${l}`,ae=`__wasm_idle_python_debug_watch_read_${l}`,N=`__wasm_idle_python_debug_watch_write_${l}`,oe=`__wasm_idle_python_debug_breakpoints_${l}`,se=`__wasm_idle_python_debug_breakpoint_state_${l}`,P=`__wasm_idle_python_execution_ready_${l}`,ce=!1;self[P]=()=>{ce||(ce=!0,delete self[P],postMessage({progress:{kind:`ready`,state:`running`,reason:`started`,label:`Python program started`}}))},self[T]=(e,t,n,r)=>{d.flush();let i,a;try{i=JSON.parse(n)}catch{i=[]}try{a=JSON.parse(r)}catch{a=[]}return postMessage({debugEvent:{type:`pause`,line:Number(e),reason:t,locals:i,callStack:a,scopes:[{name:`Locals`,presentationHint:`locals`,variablesReference:++hn,expensive:!1,variables:i}]}}),hn},self[E]=()=>{let e=Atomics.load(q,0);for(;;){if(J?.[0]===2||(Atomics.wait(q,0,e,100),J?.[0]===2))return-1;let t=Atomics.exchange(q,1,0);if(t)return t}},self[ae]=()=>ne(nn)||``,self[N]=e=>{te([e],rn)},self[oe]=e=>{let t=Atomics.load(q,2);if(t===e)return null;let n=Math.max(0,Math.min(Atomics.load(q,3),q.length-4)),r=[];for(let e=0;e<n;e+=1){let t=Atomics.load(q,4+e);Number.isInteger(t)&&t>0&&r.push(t)}return JSON.stringify({version:t,lines:r})},self[se]={get version(){return Atomics.load(q,2)}};let le=Pn(C||``)||ie,F=JSON.stringify(ie),ue=JSON.stringify([...Array.isArray(y)?y:[]].map(e=>Number(e)).filter(e=>Number.isInteger(e)&&e>0));try{let e=typeof _!=`string`&&t();try{if(!_n)throw Error(`Python flush hooks are unavailable`);f=e?_n(d.flush,gn):_n(d.flush)}catch(t){if(e&&!S(tn))throw t;d.disableBatching()}let r;if(A&&!v)r=await jn().run(n,ie,self[P]);else{v&&(mn??=Wt(Y,wn),h=mn.createTrace(le,ue,!!b,{state:self[se],readBreakpoints:self[oe],pause:self[T],wait:self[E],readWatch:self[ae],writeWatch:self[N],...u??{}}),self[g]=h);let e=await Y.runPythonAsync(`import ast
import builtins
import inspect
import json
import os
import sys
import types
from js import ${P} as __wasm_idle_execution_ready
${v?`from js import ${g} as __wasm_idle_debug_trace`:``}

${v?`sys.settrace(__wasm_idle_debug_trace)`:wn}

${D?`
try:
    import types
    import hy
    import hy.compiler
    __wasm_idle_module = types.ModuleType("__main__")
    __wasm_idle_module.__file__ = ${F}
    __wasm_idle_source = ${JSON.stringify(n)}
    __wasm_idle_compiled = compile(
        hy.compiler.hy_compile(
            hy.read_many(__wasm_idle_source, filename = ${F}),
            __wasm_idle_module,
            filename = ${F},
            source = __wasm_idle_source,
        ),
        ${F},
        "exec",
    )
    __wasm_idle_execution_ready()
    exec(__wasm_idle_compiled, __wasm_idle_module.__dict__)
finally:
    del __wasm_idle_execution_ready
`:`
${jt}
__wasm_idle_missing_main = object()
__wasm_idle_previous_main = sys.modules.get("__main__", __wasm_idle_missing_main)
__wasm_idle_previous_path = sys.path
try:
    __wasm_idle_module = types.ModuleType("__main__")
    __wasm_idle_module.__file__ = os.path.abspath(${F})
    __wasm_idle_globals = __wasm_idle_module.__dict__
    __wasm_idle_globals.update({
        ${JSON.stringify(P)}: __wasm_idle_execution_ready,
    })
    __wasm_idle_compiled = compile(
        ${JSON.stringify(n)},
        ${F},
        "exec",
        flags = ast.PyCF_ALLOW_TOP_LEVEL_AWAIT,
    )
    sys.modules["__main__"] = __wasm_idle_module
    __wasm_idle_run_paths = list(dict.fromkeys((
        os.path.dirname(os.path.abspath(${F})), os.getcwd()
    )))
    sys.path = __wasm_idle_run_paths + [path for path in __wasm_idle_previous_path if path not in __wasm_idle_run_paths]
    with __wasm_idle_script_process(${F}) as __wasm_idle_status:
        __wasm_idle_globals.pop(${JSON.stringify(P)})()
        __wasm_idle_result = eval(
            __wasm_idle_compiled,
            __wasm_idle_globals,
            __wasm_idle_globals,
        )
        if inspect.isawaitable(__wasm_idle_result):
            await __wasm_idle_result
finally:
    sys.path = __wasm_idle_previous_path
    if __wasm_idle_previous_main is __wasm_idle_missing_main:
        sys.modules.pop("__main__", None)
    else:
        sys.modules["__main__"] = __wasm_idle_previous_main
    __wasm_idle_globals.pop(${JSON.stringify(P)}, None)
    del __wasm_idle_execution_ready
    sys.settrace(None)
    ${v?`del __wasm_idle_debug_trace`:``}
__wasm_idle_status[0]
`}
`);A&&typeof e==`number`&&(r=e)}m(),self.postMessage(r?{results:!1,exitCode:r}:{results:!0})}catch(e){try{m()}catch{}self.postMessage({error:e.message||`Unknown error`})}finally{delete self[`__pyodide__input_`+l],delete self[`__pyodide__output_`+l],delete self.prompt,delete self[P],delete self[T],delete self[E],delete self[ae],delete self[N],delete self[oe],delete self[se],delete self[g],u?.close(),h?.destroy()}}};