/* wasm-lua browser bundle */
var Rr=Object.create;var wt=Object.defineProperty;var Fr=Object.getOwnPropertyDescriptor;var Ir=Object.getOwnPropertyNames;var Dr=Object.getPrototypeOf,Pr=Object.prototype.hasOwnProperty;var Hn=(d,_,b)=>()=>{if(b)throw b[0];try{return d&&(_=d(d=0)),_}catch(O){throw b=[O],O}};var Cr=(d,_)=>()=>{try{return _||d((_={exports:{}}).exports,_),_.exports}catch(b){throw _=0,b}},qn=(d,_)=>{for(var b in _)wt(d,b,{get:_[b],enumerable:!0})},Yn=(d,_,b,O)=>{if(_&&typeof _=="object"||typeof _=="function")for(let V of Ir(_))!Pr.call(d,V)&&V!==b&&wt(d,V,{get:()=>_[V],enumerable:!(O=Fr(_,V))||O.enumerable});return d};var Nr=(d,_,b)=>(b=d!=null?Rr(Dr(d)):{},Yn(_||!d||!d.__esModule?wt(b,"default",{value:d,enumerable:!0}):b,d)),vt=d=>Yn(wt({},"__esModule",{value:!0}),d);var tt={};qn(tt,{default:()=>Br,existsSync:()=>zr,pathToFileURL:()=>jr,readFileSync:()=>Vr,statSync:()=>$r});var Ur,Br,Vr,zr,$r,jr,nt=Hn(()=>{Ur={},Br=Ur,Vr=()=>{},zr=()=>!1,$r=()=>({isFile:()=>!1,isDirectory:()=>!1}),jr=d=>String(d)});var Gn={};qn(Gn,{default:()=>Hr,existsSync:()=>Yr,pathToFileURL:()=>Kr,readFileSync:()=>qr,statSync:()=>Gr});var Wr,Hr,qr,Yr,Gr,Kr,Kn=Hn(()=>{Wr={},Hr=Wr,qr=()=>{},Yr=()=>!1,Gr=()=>({isFile:()=>!1,isDirectory:()=>!1}),Kr=d=>String(d)});var Jn=Cr((yt,Xn)=>{(function(d,_){typeof yt=="object"&&typeof Xn<"u"?_(yt):typeof define=="function"&&define.amd?define(["exports"],_):(d=typeof globalThis<"u"?globalThis:d||self,_(d.wasmoon={}))})(yt,(function(d){"use strict";var _=typeof document<"u"?document.currentScript:null;d.LuaReturn=void 0,(function(g){g[g.Ok=0]="Ok",g[g.Yield=1]="Yield",g[g.ErrorRun=2]="ErrorRun",g[g.ErrorSyntax=3]="ErrorSyntax",g[g.ErrorMem=4]="ErrorMem",g[g.ErrorErr=5]="ErrorErr",g[g.ErrorFile=6]="ErrorFile"})(d.LuaReturn||(d.LuaReturn={}));let b=4,O=-1,V=1e6,B=-V-1e3;d.LuaType=void 0,(function(g){g[g.None=-1]="None",g[g.Nil=0]="Nil",g[g.Boolean=1]="Boolean",g[g.LightUserdata=2]="LightUserdata",g[g.Number=3]="Number",g[g.String=4]="String",g[g.Table=5]="Table",g[g.Function=6]="Function",g[g.Userdata=7]="Userdata",g[g.Thread=8]="Thread"})(d.LuaType||(d.LuaType={})),d.LuaEventCodes=void 0,(function(g){g[g.Call=0]="Call",g[g.Ret=1]="Ret",g[g.Line=2]="Line",g[g.Count=3]="Count",g[g.TailCall=4]="TailCall"})(d.LuaEventCodes||(d.LuaEventCodes={})),d.LuaEventMasks=void 0,(function(g){g[g.Call=1]="Call",g[g.Ret=2]="Ret",g[g.Line=4]="Line",g[g.Count=8]="Count"})(d.LuaEventMasks||(d.LuaEventMasks={})),d.LuaLibraries=void 0,(function(g){g.Base="_G",g.Coroutine="coroutine",g.Table="table",g.IO="io",g.OS="os",g.String="string",g.UTF8="utf8",g.Math="math",g.Debug="debug",g.Package="package"})(d.LuaLibraries||(d.LuaLibraries={}));class z extends Error{}class G{constructor(n,a){this.target=n,this.options=a}}function we(g,n){return new G(g,n)}class ae extends Number{}class le extends Array{}let _e=1e3;class se{constructor(n,a,l,u){this.closed=!1,this.lua=n,this.typeExtensions=a,this.address=l,this.parent=u}newThread(){let n=this.lua.lua_newthread(this.address);if(!n)throw new Error("lua_newthread returned a null pointer");return new se(this.lua,this.typeExtensions,n,this.parent||this)}resetThread(){this.assertOk(this.lua.lua_resetthread(this.address))}loadString(n,a){let l=this.lua.module.lengthBytesUTF8(n),u=l+1,p=this.lua.module._malloc(u);try{this.lua.module.stringToUTF8(n,p,u),this.assertOk(this.lua.luaL_loadbufferx(this.address,p,l,a??p,null))}finally{this.lua.module._free(p)}}loadFile(n){this.assertOk(this.lua.luaL_loadfilex(this.address,n,null))}resume(n=0){let a=this.lua.module._malloc(b);try{return this.lua.module.setValue(a,0,"i32"),{result:this.lua.lua_resume(this.address,null,n,a),resultCount:this.lua.module.getValue(a,"i32")}}finally{this.lua.module._free(a)}}getTop(){return this.lua.lua_gettop(this.address)}setTop(n){this.lua.lua_settop(this.address,n)}remove(n){return this.lua.lua_remove(this.address,n)}setField(n,a,l){n=this.lua.lua_absindex(this.address,n),this.pushValue(l),this.lua.lua_setfield(this.address,n,a)}async run(n=0,a){let l=this.timeout;try{a?.timeout!==void 0&&this.setTimeout(Date.now()+a.timeout);let u=this.lua.module.wasmIdleResume?w=>this.lua.module.wasmIdleResume(this,w):w=>this.resume(w),p=await u(n);for(;p.result===d.LuaReturn.Yield;){if(this.timeout&&Date.now()>this.timeout)throw p.resultCount>0&&this.pop(p.resultCount),new z("thread timeout exceeded");if(p.resultCount>0){let w=this.getValue(-1);this.pop(p.resultCount),w===Promise.resolve(w)?await w:await new Promise(S=>setImmediate(S))}else await new Promise(w=>setImmediate(w));p=await u(0)}return this.assertOk(p.result),this.getStackValues()}finally{a?.timeout!==void 0&&this.setTimeout(l)}}runSync(n=0){let a=this.getTop()-n-1;return this.assertOk(this.lua.lua_pcallk(this.address,n,O,0,0,null)),this.getStackValues(a)}pop(n=1){this.lua.lua_pop(this.address,n)}call(n,...a){let l=this.lua.lua_getglobal(this.address,n);if(l!==d.LuaType.Function)throw new Error(`A function of type '${l}' was pushed, expected is ${d.LuaType.Function}`);for(let p of a)this.pushValue(p);let u=this.getTop()-a.length-1;return this.lua.lua_callk(this.address,a.length,O,0,null),this.getStackValues(u)}getStackValues(n=0){let a=this.getTop()-n,l=new le(a);for(let u=0;u<a;u++)l[u]=this.getValue(n+u+1);return l}stateToThread(n){var a;return n===((a=this.parent)===null||a===void 0?void 0:a.address)?this.parent:new se(this.lua,this.typeExtensions,n,this.parent||this)}pushValue(n,a){let l=this.getValueDecorations(n),u=l.target;if(u instanceof se){this.lua.lua_pushthread(u.address)===1||this.lua.lua_xmove(u.address,this.address,1);return}let p=this.getTop();switch(typeof u){case"undefined":this.lua.lua_pushnil(this.address);break;case"number":Number.isInteger(u)?this.lua.lua_pushinteger(this.address,BigInt(u)):this.lua.lua_pushnumber(this.address,u);break;case"string":this.lua.lua_pushstring(this.address,u);break;case"boolean":this.lua.lua_pushboolean(this.address,u?1:0);break;default:if(!this.typeExtensions.find(w=>w.extension.pushValue(this,l,a)))throw new Error(`The type '${typeof u}' is not supported by Lua`)}if(l.options.metatable&&this.setMetatable(-1,l.options.metatable),this.getTop()!==p+1)throw new Error(`pushValue expected stack size ${p+1}, got ${this.getTop()}`)}setMetatable(n,a){if(n=this.lua.lua_absindex(this.address,n),this.lua.lua_getmetatable(this.address,n)){this.pop(1);let l=this.getMetatableName(n);throw new Error(`data already has associated metatable: ${l||"unknown name"}`)}this.pushValue(a),this.lua.lua_setmetatable(this.address,n)}getMetatableName(n){let a=this.lua.luaL_getmetafield(this.address,n,"__name");if(a===d.LuaType.Nil)return;if(a!==d.LuaType.String){this.pop(1);return}let l=this.lua.lua_tolstring(this.address,-1,null);return this.pop(1),l}getValue(n,a,l){n=this.lua.lua_absindex(this.address,n);let u=a??this.lua.lua_type(this.address,n);switch(u){case d.LuaType.None:return;case d.LuaType.Nil:return null;case d.LuaType.Number:return this.lua.lua_tonumberx(this.address,n,null);case d.LuaType.String:return this.lua.lua_tolstring(this.address,n,null);case d.LuaType.Boolean:return!!this.lua.lua_toboolean(this.address,n);case d.LuaType.Thread:return this.stateToThread(this.lua.lua_tothread(this.address,n));default:{let p;(u===d.LuaType.Table||u===d.LuaType.Userdata)&&(p=this.getMetatableName(n));let w=this.typeExtensions.find(S=>S.extension.isType(this,n,u,p));return w?w.extension.getValue(this,n,l):(console.warn(`The type '${this.lua.lua_typename(this.address,u)}' returned is not supported on JS`),new ae(this.lua.lua_topointer(this.address,n)))}}}close(){this.isClosed()||(this.hookFunctionPointer&&this.lua.module.removeFunction(this.hookFunctionPointer),this.closed=!0)}setTimeout(n){n&&n>0?(this.hookFunctionPointer||(this.hookFunctionPointer=this.lua.module.addFunction(()=>{Date.now()>n&&(this.pushValue(new z("thread timeout exceeded")),this.lua.lua_error(this.address))},"vii")),this.lua.lua_sethook(this.address,this.hookFunctionPointer,d.LuaEventMasks.Count,_e),this.timeout=n):this.hookFunctionPointer&&(this.hookFunctionPointer=void 0,this.timeout=void 0,this.lua.lua_sethook(this.address,null,0,0))}getTimeout(){return this.timeout}getPointer(n){return new ae(this.lua.lua_topointer(this.address,n))}isClosed(){var n;return!this.address||this.closed||!!(!((n=this.parent)===null||n===void 0)&&n.isClosed())}indexToString(n){let a=this.lua.luaL_tolstring(this.address,n,null);return this.pop(),a}dumpStack(n=console.log){let a=this.getTop();for(let l=1;l<=a;l++){let u=this.lua.lua_type(this.address,l),p=this.lua.lua_typename(this.address,u),w=this.getPointer(l),S=this.indexToString(l),T=this.getValue(l,u);n(l,p,w,S,T)}}assertOk(n){if(n!==d.LuaReturn.Ok&&n!==d.LuaReturn.Yield){let a=d.LuaReturn[n],l=new Error(`Lua Error(${a}/${n})`);if(this.getTop()>0)if(n===d.LuaReturn.ErrorMem)l.message=this.lua.lua_tolstring(this.address,-1,null);else{let u=this.getValue(-1);u instanceof Error&&(l.stack=u.stack),l.message=this.indexToString(-1)}if(n!==d.LuaReturn.ErrorMem)try{this.lua.luaL_traceback(this.address,this.address,null,1);let u=this.lua.lua_tolstring(this.address,-1,null);u.trim()!=="stack traceback:"&&(l.message=`${l.message}
${u}`),this.pop(1)}catch(u){console.warn("Failed to generate stack trace",u)}throw l}}getValueDecorations(n){return n instanceof G?n:new G(n,{})}}class Oe extends se{constructor(n,a){if(a){let l={memoryUsed:0},u=n.module.addFunction((w,S,T,C)=>{if(C===0)return S&&(l.memoryUsed-=T,n.module._free(S)),0;let P=S?C-T:C,U=l.memoryUsed+P;if(C>T&&l.memoryMax&&U>l.memoryMax)return 0;let W=n.module._realloc(S,C);return W&&(l.memoryUsed=U),W},"iiiii"),p=n.lua_newstate(u,null);if(!p)throw n.module.removeFunction(u),new Error("lua_newstate returned a null pointer");super(n,[],p),this.memoryStats=l,this.allocatorFunctionPointer=u}else super(n,[],n.luaL_newstate());if(this.isClosed())throw new Error("Global state could not be created (probably due to lack of memory)")}close(){if(!this.isClosed()){super.close(),this.lua.lua_close(this.address),this.allocatorFunctionPointer&&this.lua.module.removeFunction(this.allocatorFunctionPointer);for(let n of this.typeExtensions)n.extension.close()}}registerTypeExtension(n,a){this.typeExtensions.push({extension:a,priority:n}),this.typeExtensions.sort((l,u)=>u.priority-l.priority)}loadLibrary(n){switch(n){case d.LuaLibraries.Base:this.lua.luaopen_base(this.address);break;case d.LuaLibraries.Coroutine:this.lua.luaopen_coroutine(this.address);break;case d.LuaLibraries.Table:this.lua.luaopen_table(this.address);break;case d.LuaLibraries.IO:this.lua.luaopen_io(this.address);break;case d.LuaLibraries.OS:this.lua.luaopen_os(this.address);break;case d.LuaLibraries.String:this.lua.luaopen_string(this.address);break;case d.LuaLibraries.UTF8:this.lua.luaopen_string(this.address);break;case d.LuaLibraries.Math:this.lua.luaopen_math(this.address);break;case d.LuaLibraries.Debug:this.lua.luaopen_debug(this.address);break;case d.LuaLibraries.Package:this.lua.luaopen_package(this.address);break}this.lua.lua_setglobal(this.address,n)}get(n){let a=this.lua.lua_getglobal(this.address,n),l=this.getValue(-1,a);return this.pop(),l}set(n,a){this.pushValue(a),this.lua.lua_setglobal(this.address,n)}getTable(n,a){let l=this.getTop(),u=this.lua.lua_getglobal(this.address,n);try{if(u!==d.LuaType.Table)throw new TypeError(`Unexpected type in ${n}. Expected ${d.LuaType[d.LuaType.Table]}. Got ${d.LuaType[u]}.`);a(l+1)}finally{this.getTop()!==l+1&&console.warn(`getTable: expected stack size ${l} got ${this.getTop()}`),this.setTop(l)}}getMemoryUsed(){return this.getMemoryStatsRef().memoryUsed}getMemoryMax(){return this.getMemoryStatsRef().memoryMax}setMemoryMax(n){this.getMemoryStatsRef().memoryMax=n}getMemoryStatsRef(){if(!this.memoryStats)throw new Error("Memory allocations is not being traced, please build engine with { traceAllocations: true }");return this.memoryStats}}class K{constructor(n,a){this.thread=n,this.name=a}isType(n,a,l,u){return l===d.LuaType.Userdata&&u===this.name}getValue(n,a,l){let u=n.lua.luaL_testudata(n.address,a,this.name);if(!u)throw new Error(`data does not have the expected metatable: ${this.name}`);let p=n.lua.module.getValue(u,"*");return n.lua.getRef(p)}pushValue(n,a,l){let{target:u}=a,p=n.lua.ref(u),w=n.lua.lua_newuserdatauv(n.address,b,0);if(n.lua.module.setValue(w,p,"*"),d.LuaType.Nil===n.lua.luaL_getmetatable(n.address,this.name))throw n.pop(2),new Error(`metatable not found: ${this.name}`);return n.lua.lua_setmetatable(n.address,-2),!0}}class ce extends K{constructor(n,a){if(super(n,"js_error"),this.gcPointer=n.lua.module.addFunction(l=>{let u=n.lua.luaL_checkudata(l,1,this.name),p=n.lua.module.getValue(u,"*");return n.lua.unref(p),d.LuaReturn.Ok},"ii"),n.lua.luaL_newmetatable(n.address,this.name)){let l=n.lua.lua_gettop(n.address);n.lua.lua_pushstring(n.address,"protected metatable"),n.lua.lua_setfield(n.address,l,"__metatable"),n.lua.lua_pushcclosure(n.address,this.gcPointer,0),n.lua.lua_setfield(n.address,l,"__gc"),n.pushValue((u,p)=>p==="message"?u.message:null),n.lua.lua_setfield(n.address,l,"__index"),n.pushValue(u=>u.message),n.lua.lua_setfield(n.address,l,"__tostring")}n.lua.lua_pop(n.address,1),a&&n.set("Error",{create:l=>{if(l&&typeof l!="string")throw new Error("message must be a string");return new Error(l)}})}pushValue(n,a){return a.target instanceof Error?super.pushValue(n,a):!1}close(){this.thread.lua.module.removeFunction(this.gcPointer)}}function at(g,n){return new ce(g,n)}class Me{constructor(n){this.count=n}}function ve(g,n){return new G(g,n)}class Lt extends K{constructor(n,a){super(n,"js_function"),this.functionRegistry=typeof FinalizationRegistry<"u"?new FinalizationRegistry(l=>{this.thread.isClosed()||this.thread.lua.luaL_unref(this.thread.address,B,l)}):void 0,this.options=a,this.callbackContext=n.newThread(),this.callbackContextIndex=this.thread.lua.luaL_ref(n.address,B),this.functionRegistry||console.warn("FunctionTypeExtension: FinalizationRegistry not found. Memory leaks likely."),this.gcPointer=n.lua.module.addFunction(l=>{n.lua.luaL_checkudata(l,1,this.name);let u=n.lua.luaL_checkudata(l,1,this.name),p=n.lua.module.getValue(u,"*");return n.lua.unref(p),d.LuaReturn.Ok},"ii"),n.lua.luaL_newmetatable(n.address,this.name)&&(n.lua.lua_pushstring(n.address,"__gc"),n.lua.lua_pushcclosure(n.address,this.gcPointer,0),n.lua.lua_settable(n.address,-3),n.lua.lua_pushstring(n.address,"__metatable"),n.lua.lua_pushstring(n.address,"protected metatable"),n.lua.lua_settable(n.address,-3)),n.lua.lua_pop(n.address,1),this.functionWrapper=n.lua.module.addFunction(l=>{let u=n.stateToThread(l),p=n.lua.luaL_checkudata(l,n.lua.lua_upvalueindex(1),this.name),w=n.lua.module.getValue(p,"*"),{target:S,options:T}=n.lua.getRef(w),C=u.getTop(),P=[];if(T.receiveThread&&P.push(u),T.receiveArgsQuantity)P.push(C);else for(let U=1;U<=C;U++){let W=u.getValue(U);(U!==1||!T?.self||W!==T.self)&&P.push(W)}try{let U=S.apply(T?.self,P);if(U===void 0)return 0;if(U instanceof Me)return U.count;if(U instanceof le){for(let W of U)u.pushValue(W);return U.length}else return u.pushValue(U),1}catch(U){if(U===1/0)throw U;return u.pushValue(U),u.lua.lua_error(u.address)}},"ii")}close(){this.thread.lua.module.removeFunction(this.gcPointer),this.thread.lua.module.removeFunction(this.functionWrapper),this.callbackContext.close(),this.callbackContext.lua.luaL_unref(this.callbackContext.address,B,this.callbackContextIndex)}isType(n,a,l){return l===d.LuaType.Function}pushValue(n,a){if(typeof a.target!="function")return!1;let l=n.lua.ref(a),u=n.lua.lua_newuserdatauv(n.address,b,0);if(n.lua.module.setValue(u,l,"*"),d.LuaType.Nil===n.lua.luaL_getmetatable(n.address,this.name))throw n.pop(1),n.lua.unref(l),new Error(`metatable not found: ${this.name}`);return n.lua.lua_setmetatable(n.address,-2),n.lua.lua_pushcclosure(n.address,this.functionWrapper,1),!0}getValue(n,a){var l;n.lua.lua_pushvalue(n.address,a);let u=n.lua.luaL_ref(n.address,B),p=(...w)=>{var S;if(this.callbackContext.isClosed()){console.warn("Tried to call a function after closing lua state");return}let T=this.callbackContext.newThread();try{let C=T.lua.lua_rawgeti(T.address,B,BigInt(u));if(C!==d.LuaType.Function){let U=T.lua.luaL_getmetafield(T.address,-1,"__call");if(T.pop(),U!==d.LuaType.Function)throw new Error(`A value of type '${C}' was pushed but it is not callable`)}for(let U of w)T.pushValue(U);!((S=this.options)===null||S===void 0)&&S.functionTimeout&&T.setTimeout(Date.now()+this.options.functionTimeout);let P=T.lua.lua_pcallk(T.address,w.length,1,0,0,null);if(P===d.LuaReturn.Yield)throw new Error("cannot yield in callbacks from javascript");return T.assertOk(P),T.getTop()>0?T.getValue(-1):void 0}finally{T.close(),this.callbackContext.pop()}};return(l=this.functionRegistry)===null||l===void 0||l.register(p,u),p}}function st(g,n){return new Lt(g,n)}class Tt extends K{constructor(n){if(super(n,"js_null"),this.gcPointer=n.lua.module.addFunction(a=>{let l=n.lua.luaL_checkudata(a,1,this.name),u=n.lua.module.getValue(l,"*");return n.lua.unref(u),d.LuaReturn.Ok},"ii"),n.lua.luaL_newmetatable(n.address,this.name)){let a=n.lua.lua_gettop(n.address);n.lua.lua_pushstring(n.address,"protected metatable"),n.lua.lua_setfield(n.address,a,"__metatable"),n.lua.lua_pushcclosure(n.address,this.gcPointer,0),n.lua.lua_setfield(n.address,a,"__gc"),n.pushValue(()=>null),n.lua.lua_setfield(n.address,a,"__index"),n.pushValue(()=>"null"),n.lua.lua_setfield(n.address,a,"__tostring"),n.pushValue((l,u)=>l===u),n.lua.lua_setfield(n.address,a,"__eq")}n.lua.lua_pop(n.address,1),super.pushValue(n,new G({},{})),n.lua.lua_setglobal(n.address,"null")}getValue(n,a){if(!n.lua.luaL_testudata(n.address,a,this.name))throw new Error(`data does not have the expected metatable: ${this.name}`);return null}pushValue(n,a){return a?.target!==null?!1:(n.lua.lua_getglobal(n.address,"null"),!0)}close(){this.thread.lua.module.removeFunction(this.gcPointer)}}function ot(g){return new Tt(g)}class it extends K{constructor(n,a){if(super(n,"js_promise"),this.gcPointer=n.lua.module.addFunction(l=>{let u=n.lua.luaL_checkudata(l,1,this.name),p=n.lua.module.getValue(u,"*");return n.lua.unref(p),d.LuaReturn.Ok},"ii"),n.lua.luaL_newmetatable(n.address,this.name)){let l=n.lua.lua_gettop(n.address);n.lua.lua_pushstring(n.address,"protected metatable"),n.lua.lua_setfield(n.address,l,"__metatable"),n.lua.lua_pushcclosure(n.address,this.gcPointer,0),n.lua.lua_setfield(n.address,l,"__gc");let u=p=>{if(Promise.resolve(p)!==p&&typeof p.then!="function")throw new Error("promise method called without self instance");return!0};n.pushValue({next:(p,...w)=>u(p)&&p.then(...w),catch:(p,...w)=>u(p)&&p.catch(...w),finally:(p,...w)=>u(p)&&p.finally(...w),await:ve((p,w)=>{if(u(w),p.address===n.address)throw new Error("cannot await in the main thread");let S,T=w.then(P=>{S={status:"fulfilled",value:P}}).catch(P=>{S={status:"rejected",value:P}}),C=this.thread.lua.module.addFunction(P=>{if(!S)return n.lua.lua_yieldk(p.address,0,0,C);this.thread.lua.module.removeFunction(C);let U=n.stateToThread(P);if(S.status==="rejected")return U.pushValue(S.value||new Error("promise rejected with no error")),this.thread.lua.lua_error(P);if(S.value instanceof Me)return S.value.count;if(S.value instanceof le){for(let W of S.value)U.pushValue(W);return S.value.length}else return U.pushValue(S.value),1},"iiii");return p.pushValue(T),new Me(n.lua.lua_yieldk(p.address,1,0,C))},{receiveThread:!0})}),n.lua.lua_setfield(n.address,l,"__index"),n.pushValue((p,w)=>p===w),n.lua.lua_setfield(n.address,l,"__eq")}n.lua.lua_pop(n.address,1),a&&n.set("Promise",{create:l=>new Promise(l),all:l=>{if(!Array.isArray(l))throw new Error("argument must be an array of promises");return Promise.all(l.map(u=>Promise.resolve(u)))},resolve:l=>Promise.resolve(l)})}close(){this.thread.lua.module.removeFunction(this.gcPointer)}pushValue(n,a){return Promise.resolve(a.target)!==a.target&&typeof a.target.then!="function"?!1:super.pushValue(n,a)}}function xt(g,n){return new it(g,n)}function We(g,n){return new G(g,n||{})}class R extends K{constructor(n){if(super(n,"js_proxy"),this.gcPointer=n.lua.module.addFunction(a=>{let l=n.lua.luaL_checkudata(a,1,this.name),u=n.lua.module.getValue(l,"*");return n.lua.unref(u),d.LuaReturn.Ok},"ii"),n.lua.luaL_newmetatable(n.address,this.name)){let a=n.lua.lua_gettop(n.address);n.lua.lua_pushstring(n.address,"protected metatable"),n.lua.lua_setfield(n.address,a,"__metatable"),n.lua.lua_pushcclosure(n.address,this.gcPointer,0),n.lua.lua_setfield(n.address,a,"__gc"),n.pushValue((l,u)=>{switch(typeof u){case"number":u=u-1;case"string":break;default:throw new Error("Only strings or numbers can index js objects")}let p=l[u];return typeof p=="function"?ve(p,{self:l}):p}),n.lua.lua_setfield(n.address,a,"__index"),n.pushValue((l,u,p)=>{switch(typeof u){case"number":u=u-1;case"string":break;default:throw new Error("Only strings or numbers can index js objects")}l[u]=p}),n.lua.lua_setfield(n.address,a,"__newindex"),n.pushValue(l=>{var u,p;return(p=(u=l.toString)===null||u===void 0?void 0:u.call(l))!==null&&p!==void 0?p:typeof l}),n.lua.lua_setfield(n.address,a,"__tostring"),n.pushValue(l=>l.length||0),n.lua.lua_setfield(n.address,a,"__len"),n.pushValue(l=>{let u=Object.getOwnPropertyNames(l),p=0;return le.of(()=>{let w=le.of(u[p],l[u[p]]);return p++,w},l,null)}),n.lua.lua_setfield(n.address,a,"__pairs"),n.pushValue((l,u)=>l===u),n.lua.lua_setfield(n.address,a,"__eq"),n.pushValue((l,...u)=>(u[0]===l&&u.shift(),l(...u))),n.lua.lua_setfield(n.address,a,"__call")}n.lua.lua_pop(n.address,1)}isType(n,a,l,u){return l===d.LuaType.Userdata&&u===this.name}getValue(n,a){let l=n.lua.lua_touserdata(n.address,a),u=n.lua.module.getValue(l,"*");return n.lua.getRef(u)}pushValue(n,a){var l;let{target:u,options:p}=a;if(p.proxy===void 0){if(u==null||typeof u!="object"&&!(typeof u=="function"&&((l=u.prototype)===null||l===void 0?void 0:l.constructor)===u&&u.toString().startsWith("class "))||Promise.resolve(u)===u||typeof u.then=="function")return!1}else if(p.proxy===!1)return!1;return p.metatable&&!(p.metatable instanceof G)?(a.options.metatable=We(p.metatable,{proxy:!1}),!1):super.pushValue(n,a)}close(){this.thread.lua.module.removeFunction(this.gcPointer)}}function X(g){return new R(g)}class ee extends K{constructor(n){super(n,"js_table")}close(){}isType(n,a,l){return l===d.LuaType.Table}getValue(n,a,l){let u=l||new Map,p=n.lua.lua_topointer(n.address,a),w=u.get(p);if(!w){let S=this.readTableKeys(n,a);w=S.length>0&&S.every((C,P)=>C===String(P+1))?[]:{},u.set(p,w),this.readTableValues(n,a,u,w)}return w}pushValue(n,{target:a},l){if(typeof a!="object"||a===null)return!1;let u=l||new Map,p=u.get(a);if(p!==void 0)return n.lua.lua_rawgeti(n.address,B,BigInt(p)),!0;try{let w=n.getTop()+1,S=(T,C)=>{n.lua.lua_createtable(n.address,T,C);let P=n.lua.luaL_ref(n.address,B);u.set(a,P),n.lua.lua_rawgeti(n.address,B,BigInt(P))};if(Array.isArray(a)){S(a.length,0);for(let T=0;T<a.length;T++)n.pushValue(T+1,u),n.pushValue(a[T],u),n.lua.lua_settable(n.address,w)}else{S(0,Object.getOwnPropertyNames(a).length);for(let T in a)n.pushValue(T,u),n.pushValue(a[T],u),n.lua.lua_settable(n.address,w)}}finally{if(l===void 0)for(let w of u.values())n.lua.luaL_unref(n.address,B,w)}return!0}readTableKeys(n,a){let l=[];for(n.lua.lua_pushnil(n.address);n.lua.lua_next(n.address,a);){let u=n.indexToString(-2);l.push(u),n.pop()}return l}readTableValues(n,a,l,u){let p=Array.isArray(u);for(n.lua.lua_pushnil(n.address);n.lua.lua_next(n.address,a);){let w=n.indexToString(-2),S=n.getValue(-1,void 0,l);p?u.push(S):u[w]=S,n.pop()}}}function de(g){return new ee(g)}function He(g){return new G(g,{reference:!0})}class ye extends K{constructor(n){if(super(n,"js_userdata"),this.gcPointer=n.lua.module.addFunction(a=>{let l=n.lua.luaL_checkudata(a,1,this.name),u=n.lua.module.getValue(l,"*");return n.lua.unref(u),d.LuaReturn.Ok},"ii"),n.lua.luaL_newmetatable(n.address,this.name)){let a=n.lua.lua_gettop(n.address);n.lua.lua_pushstring(n.address,"protected metatable"),n.lua.lua_setfield(n.address,a,"__metatable"),n.lua.lua_pushcclosure(n.address,this.gcPointer,0),n.lua.lua_setfield(n.address,a,"__gc")}n.lua.lua_pop(n.address,1)}isType(n,a,l,u){return l===d.LuaType.Userdata&&u===this.name}getValue(n,a){let l=n.lua.lua_touserdata(n.address,a),u=n.lua.module.getValue(l,"*");return n.lua.getRef(u)}pushValue(n,a){return a.options.reference?super.pushValue(n,a):!1}close(){this.thread.lua.module.removeFunction(this.gcPointer)}}function Re(g){return new ye(g)}class qe{constructor(n,{openStandardLibs:a=!0,injectObjects:l=!1,enableProxy:u=!0,traceAllocations:p=!1,functionTimeout:w=void 0}={}){this.cmodule=n,this.global=new Oe(this.cmodule,p),this.global.registerTypeExtension(0,de(this.global)),this.global.registerTypeExtension(0,st(this.global,{functionTimeout:w})),this.global.registerTypeExtension(1,xt(this.global,l)),l&&this.global.registerTypeExtension(5,ot(this.global)),u?this.global.registerTypeExtension(3,X(this.global)):this.global.registerTypeExtension(1,at(this.global,l)),this.global.registerTypeExtension(4,Re(this.global)),a&&this.cmodule.luaL_openlibs(this.global.address)}doString(n){return this.callByteCode(a=>a.loadString(n))}doFile(n){return this.callByteCode(a=>a.loadFile(n))}doStringSync(n){return this.global.loadString(n),this.global.runSync()[0]}doFileSync(n){return this.global.loadFile(n),this.global.runSync()[0]}async callByteCode(n){let a=this.global.newThread(),l=this.global.getTop();try{n(a);let u=await a.run(0);return u.length>0?(this.cmodule.lua_xmove(a.address,this.global.address,u.length),this.global.getValue(this.global.getTop()-u.length+1)):void 0}finally{this.global.remove(l)}}}var ur=(()=>{var g=typeof document>"u"&&typeof location>"u"?(nt(),vt(tt)).pathToFileURL(__filename).href:typeof document>"u"?location.href:_&&_.src||new URL("index.js",document.baseURI).href;return(async function(n={}){var a=n,l,u;a.ready=new Promise((e,t)=>{l=e,u=t}),"_malloc _free _realloc _luaL_checkversion_ _luaL_getmetafield _luaL_callmeta _luaL_tolstring _luaL_argerror _luaL_typeerror _luaL_checklstring _luaL_optlstring _luaL_checknumber _luaL_optnumber _luaL_checkinteger _luaL_optinteger _luaL_checkstack _luaL_checktype _luaL_checkany _luaL_newmetatable _luaL_setmetatable _luaL_testudata _luaL_checkudata _luaL_where _luaL_fileresult _luaL_execresult _luaL_ref _luaL_unref _luaL_loadfilex _luaL_loadbufferx _luaL_loadstring _luaL_newstate _luaL_len _luaL_addgsub _luaL_gsub _luaL_setfuncs _luaL_getsubtable _luaL_traceback _luaL_requiref _luaL_buffinit _luaL_prepbuffsize _luaL_addlstring _luaL_addstring _luaL_addvalue _luaL_pushresult _luaL_pushresultsize _luaL_buffinitsize _lua_newstate _lua_close _lua_newthread _lua_resetthread _lua_atpanic _lua_version _lua_absindex _lua_gettop _lua_settop _lua_pushvalue _lua_rotate _lua_copy _lua_checkstack _lua_xmove _lua_isnumber _lua_isstring _lua_iscfunction _lua_isinteger _lua_isuserdata _lua_type _lua_typename _lua_tonumberx _lua_tointegerx _lua_toboolean _lua_tolstring _lua_rawlen _lua_tocfunction _lua_touserdata _lua_tothread _lua_topointer _lua_arith _lua_rawequal _lua_compare _lua_pushnil _lua_pushnumber _lua_pushinteger _lua_pushlstring _lua_pushstring _lua_pushcclosure _lua_pushboolean _lua_pushlightuserdata _lua_pushthread _lua_getglobal _lua_gettable _lua_getfield _lua_geti _lua_rawget _lua_rawgeti _lua_rawgetp _lua_createtable _lua_newuserdatauv _lua_getmetatable _lua_getiuservalue _lua_setglobal _lua_settable _lua_setfield _lua_seti _lua_rawset _lua_rawseti _lua_rawsetp _lua_setmetatable _lua_setiuservalue _lua_callk _lua_pcallk _lua_load _lua_dump _lua_yieldk _lua_resume _lua_status _lua_isyieldable _lua_setwarnf _lua_warning _lua_error _lua_next _lua_concat _lua_len _lua_stringtonumber _lua_getallocf _lua_setallocf _lua_toclose _lua_closeslot _lua_getstack _lua_getinfo _lua_getlocal _lua_setlocal _lua_getupvalue _lua_setupvalue _lua_upvalueid _lua_upvaluejoin _lua_sethook _lua_gethook _lua_gethookmask _lua_gethookcount _lua_setcstacklimit _luaopen_base _luaopen_coroutine _luaopen_table _luaopen_io _luaopen_os _luaopen_string _luaopen_utf8 _luaopen_math _luaopen_debug _luaopen_package _luaL_openlibs _memory ___indirect_function_table _fflush onRuntimeInitialized".split(" ").forEach(e=>{Object.getOwnPropertyDescriptor(a.ready,e)||Object.defineProperty(a.ready,e,{get:()=>H("You are getting "+e+" on the Promise object, instead of the instance. Use .then() to get called back with the instance, see the MODULARIZE docs in src/settings.js"),set:()=>H("You are setting "+e+" on the Promise object, instead of the instance. Use .then() to get called back with the instance, see the MODULARIZE docs in src/settings.js")})});var p=Object.assign({},a),w="./this.program",S=(e,t)=>{throw t},T=typeof window=="object",C=typeof importScripts=="function",P=typeof process=="object"&&typeof process.versions=="object"&&typeof process.versions.node=="string",U=!T&&!P&&!C;if(a.ENVIRONMENT)throw Error("Module.ENVIRONMENT has been deprecated. To force the environment, use the ENVIRONMENT compile-time option (for example, -sENVIRONMENT=web or -sENVIRONMENT=node)");var W="",Fe,Ie,De;if(P){if(typeof process>"u"||!process.release||process.release.name!=="node")throw Error("not compiled for this environment (did you build to HTML and try to run it not on the web, or set ENVIRONMENT to something - like node - and run it someplace else - like on the web?)");var an=process.versions.node,Ye=an.split(".").slice(0,3);if(Ye=1e4*Ye[0]+100*Ye[1]+1*Ye[2].split("-")[0],16e4>Ye)throw Error("This emscripten-generated code requires node v16.0.0 (detected v"+an+")");let{createRequire:e}=await Promise.resolve().then(()=>(Kn(),Gn));var Pe=e(typeof document>"u"&&typeof location>"u"?(nt(),vt(tt)).pathToFileURL(__filename).href:typeof document>"u"?location.href:_&&_.src||new URL("index.js",document.baseURI).href),St=Pe("fs"),At=Pe("path");C?W=At.dirname(W)+"/":W=Pe("url").fileURLToPath(new URL("./",typeof document>"u"&&typeof location>"u"?(nt(),vt(tt)).pathToFileURL(__filename).href:typeof document>"u"?location.href:_&&_.src||new URL("index.js",document.baseURI).href)),Fe=(t,r)=>(t=Ze(t)?new URL(t):At.normalize(t),St.readFileSync(t,r?void 0:"utf8")),De=t=>(t=Fe(t,!0),t.buffer||(t=new Uint8Array(t)),v(t.buffer),t),Ie=(t,r,s,i=!0)=>{t=Ze(t)?new URL(t):At.normalize(t),St.readFile(t,i?void 0:"utf8",(c,h)=>{c?s(c):r(i?h.buffer:h)})},!a.thisProgram&&1<process.argv.length&&(w=process.argv[1].replace(/\\/g,"/")),process.argv.slice(2),S=(t,r)=>{throw process.exitCode=t,r},a.inspect=()=>"[Emscripten Module object]"}else if(U){if(typeof process=="object"&&typeof Pe=="function"||typeof window=="object"||typeof importScripts=="function")throw Error("not compiled for this environment (did you build to HTML and try to run it not on the web, or set ENVIRONMENT to something - like node - and run it someplace else - like on the web?)");typeof read<"u"&&(Fe=read),De=e=>typeof readbuffer=="function"?new Uint8Array(readbuffer(e)):(e=read(e,"binary"),v(typeof e=="object"),e),Ie=(e,t)=>{setTimeout(()=>t(De(e)))},typeof clearTimeout>"u"&&(globalThis.clearTimeout=()=>{}),typeof setTimeout>"u"&&(globalThis.setTimeout=e=>typeof e=="function"?e():H()),typeof quit=="function"&&(S=(e,t)=>{throw setTimeout(()=>{if(!(t instanceof bn)){let r=t;t&&typeof t=="object"&&t.stack&&(r=[t,t.stack]),q(`exiting due to exception: ${r}`)}quit(e)}),t}),typeof print<"u"&&(typeof console>"u"&&(console={}),console.log=print,console.warn=console.error=typeof printErr<"u"?printErr:print)}else if(T||C){if(C?W=self.location.href:typeof document<"u"&&document.currentScript&&(W=document.currentScript.src),g&&(W=g),W.indexOf("blob:")!==0?W=W.substr(0,W.replace(/[?#].*/,"").lastIndexOf("/")+1):W="",typeof window!="object"&&typeof importScripts!="function")throw Error("not compiled for this environment (did you build to HTML and try to run it not on the web, or set ENVIRONMENT to something - like node - and run it someplace else - like on the web?)");Fe=e=>{var t=new XMLHttpRequest;return t.open("GET",e,!1),t.send(null),t.responseText},C&&(De=e=>{var t=new XMLHttpRequest;return t.open("GET",e,!1),t.responseType="arraybuffer",t.send(null),new Uint8Array(t.response)}),Ie=(e,t,r)=>{var s=new XMLHttpRequest;s.open("GET",e,!0),s.responseType="arraybuffer",s.onload=()=>{s.status==200||s.status==0&&s.response?t(s.response):r()},s.onerror=r,s.send(null)}}else throw Error("environment detection error");var Ce=console.log.bind(console),q=console.error.bind(console);Object.assign(a,p),p=null,x("ENVIRONMENT"),x("GL_MAX_TEXTURE_IMAGE_UNITS"),x("SDL_canPlayWithWebAudio"),x("SDL_numSimultaneouslyQueuedBuffers"),x("INITIAL_MEMORY"),x("wasmMemory"),x("arguments"),x("buffer"),x("canvas"),x("doNotCaptureKeyboard"),x("dynamicLibraries"),x("elementPointerLock"),x("extraStackTrace"),x("forcedAspectRatio"),x("instantiateWasm"),x("keyboardListeningElement"),x("freePreloadedMediaOnUse"),x("loadSplitModule"),x("logReadFiles"),x("mainScriptUrlOrBlob"),x("mem"),x("monitorRunDependencies"),x("noExitRuntime"),x("noInitialRun"),x("onAbort"),x("onCustomMessage"),x("onExit"),x("onFree"),x("onFullScreen"),x("onMalloc"),x("onRealloc"),x("onRuntimeInitialized"),x("postMainLoop"),x("postRun"),x("preInit"),x("preMainLoop"),x("preinitializedWebGLContext"),x("memoryInitializerRequest"),x("preloadPlugins"),x("print"),x("printErr"),x("quit"),x("setStatus"),x("statusMessage"),x("stderr"),x("stdin"),x("stdout"),x("thisProgram"),x("wasm"),x("wasmBinary"),x("websocket"),x("fetchSettings"),fe("arguments","arguments_"),fe("thisProgram","thisProgram"),fe("quit","quit_"),v(typeof a.memoryInitializerPrefixURL>"u","Module.memoryInitializerPrefixURL option was removed, use Module.locateFile instead"),v(typeof a.pthreadMainPrefixURL>"u","Module.pthreadMainPrefixURL option was removed, use Module.locateFile instead"),v(typeof a.cdInitializerPrefixURL>"u","Module.cdInitializerPrefixURL option was removed, use Module.locateFile instead"),v(typeof a.filePackagePrefixURL>"u","Module.filePackagePrefixURL option was removed, use Module.locateFile instead"),v(typeof a.read>"u","Module.read option was removed (modify read_ in JS)"),v(typeof a.readAsync>"u","Module.readAsync option was removed (modify readAsync in JS)"),v(typeof a.readBinary>"u","Module.readBinary option was removed (modify readBinary in JS)"),v(typeof a.setWindowTitle>"u","Module.setWindowTitle option was removed (modify emscripten_set_window_title in JS)"),v(typeof a.TOTAL_MEMORY>"u","Module.TOTAL_MEMORY has been renamed Module.INITIAL_MEMORY"),fe("asm","wasmExports"),fe("read","read_"),fe("readAsync","readAsync"),fe("readBinary","readBinary"),fe("setWindowTitle","setWindowTitle"),v(!U,"shell environment detected but not enabled at build time.  Add 'shell' to `-sENVIRONMENT` to enable."),fe("wasmBinary","wasmBinary"),typeof WebAssembly!="object"&&H("no native wasm support detected");var Ge,Ke=!1;function v(e,t){e||H("Assertion failed"+(t?": "+t:""))}var J,ut,Ne,E,j,Ot,ct,Mt;function sn(){var e=Ge.buffer;a.HEAP8=J=new Int8Array(e),a.HEAP16=Ne=new Int16Array(e),a.HEAPU8=ut=new Uint8Array(e),a.HEAPU16=new Uint16Array(e),a.HEAP32=E=new Int32Array(e),a.HEAPU32=j=new Uint32Array(e),a.HEAPF32=Ot=new Float32Array(e),a.HEAPF64=Mt=new Float64Array(e),a.HEAP64=ct=new BigInt64Array(e),a.HEAPU64=new BigUint64Array(e)}v(!a.STACK_SIZE,"STACK_SIZE can no longer be set at runtime.  Use -sSTACK_SIZE at link time"),v(typeof Int32Array<"u"&&typeof Float64Array<"u"&&Int32Array.prototype.subarray!=null&&Int32Array.prototype.set!=null,"JS engine does not provide full typed array support"),v(!a.wasmMemory,"Use of `wasmMemory` detected.  Use -sIMPORTED_MEMORY to define wasmMemory externally"),v(!a.INITIAL_MEMORY,"Detected runtime INITIAL_MEMORY setting.  Use -sIMPORTED_MEMORY to define wasmMemory dynamically");function Rt(){if(!Ke){var e=Qt();e==0&&(e+=4);var t=j[e>>2],r=j[e+4>>2];t==34821223&&r==2310721022||H(`Stack overflow! Stack cookie has been overwritten at ${Qe(e)}, expected hex dwords 0x89BACDFE and 0x2135467, but received ${Qe(r)} ${Qe(t)}`),j[0]!=1668509029&&H("Runtime error: The application has corrupted its heap memory area (address zero)!")}}var on=new Int16Array(1),ln=new Int8Array(on.buffer);if(on[0]=25459,ln[0]!==115||ln[1]!==99)throw"Runtime error: expected the system to be little-endian! (Run with -sSUPPORT_BIG_ENDIAN to bypass)";var Ft=[],It=[],un=[],Dt=!1;v(Math.imul,"This browser does not support Math.imul(), build with LEGACY_VM_SUPPORT or POLYFILL_OLD_MATH_FUNCTIONS to add in a polyfill"),v(Math.fround,"This browser does not support Math.fround(), build with LEGACY_VM_SUPPORT or POLYFILL_OLD_MATH_FUNCTIONS to add in a polyfill"),v(Math.clz32,"This browser does not support Math.clz32(), build with LEGACY_VM_SUPPORT or POLYFILL_OLD_MATH_FUNCTIONS to add in a polyfill"),v(Math.trunc,"This browser does not support Math.trunc(), build with LEGACY_VM_SUPPORT or POLYFILL_OLD_MATH_FUNCTIONS to add in a polyfill");var Xe=0,ke=null,Je=null,Ue={};function cn(e){for(var t=e;;){if(!Ue[e])return e;e=t+Math.random()}}function Pt(e){Xe++,e?(v(!Ue[e]),Ue[e]=1,ke===null&&typeof setInterval<"u"&&(ke=setInterval(()=>{if(Ke)clearInterval(ke),ke=null;else{var t=!1,r;for(r in Ue)t||(t=!0,q("still waiting on run dependencies:")),q(`dependency: ${r}`);t&&q("(end of list)")}},1e4))):q("warning: run dependency added without ID")}function dt(e){Xe--,e?(v(Ue[e]),delete Ue[e]):q("warning: run dependency removed without ID"),Xe==0&&(ke!==null&&(clearInterval(ke),ke=null),Je&&(e=Je,Je=null,e()))}function H(e){throw e="Aborted("+e+")",q(e),Ke=!0,e=new WebAssembly.RuntimeError(e),u(e),e}var dn=e=>e.startsWith("data:application/octet-stream;base64,"),Ze=e=>e.startsWith("file://");function f(e){return function(){v(Dt,`native function \`${e}\` called before runtime initialization`);var t=ge[e];return v(t,`exported native function \`${e}\` not found`),t.apply(null,arguments)}}var be;if(a.locateFile){if(be="glue.wasm",!dn(be)){var fn=be;be=a.locateFile?a.locateFile(fn,W):W+fn}}else be=new URL("glue.wasm",typeof document>"u"&&typeof location>"u"?(nt(),vt(tt)).pathToFileURL(__filename).href:typeof document>"u"?location.href:_&&_.src||new URL("index.js",document.baseURI).href).href;function mn(e){if(De)return De(e);throw"both async and sync fetching of the wasm failed"}function fr(e){if(T||C){if(typeof fetch=="function"&&!Ze(e))return fetch(e,{credentials:"same-origin"}).then(t=>{if(!t.ok)throw"failed to load wasm binary file at '"+e+"'";return t.arrayBuffer()}).catch(()=>mn(e));if(Ie)return new Promise((t,r)=>{Ie(e,s=>t(new Uint8Array(s)),r)})}return Promise.resolve().then(()=>mn(e))}function hn(e,t,r){return fr(e).then(s=>WebAssembly.instantiate(s,t)).then(s=>s).then(r,s=>{q(`failed to asynchronously prepare wasm: ${s}`),Ze(be)&&q(`warning: Loading from a file URI (${be}) is not supported in most browsers. See https://emscripten.org/docs/getting_started/FAQ.html#how-do-i-run-a-local-webserver-for-testing-why-does-my-program-stall-in-downloading-or-preparing`),H(s)})}function mr(e,t){if(a.wasmIdleBinary)return WebAssembly.instantiate(a.wasmIdleBinary,e).then(t);var r=be;return typeof WebAssembly.instantiateStreaming!="function"||dn(r)||Ze(r)||P||typeof fetch!="function"?hn(r,e,t):fetch(r,{credentials:"same-origin"}).then(s=>WebAssembly.instantiateStreaming(s,e).then(t,function(i){return q(`wasm streaming compile failed: ${i}`),q("falling back to ArrayBuffer instantiation"),hn(r,e,t)}))}function fe(e,t){Object.getOwnPropertyDescriptor(a,e)||Object.defineProperty(a,e,{configurable:!0,get(){H(`\`Module.${e}\` has been replaced by \`${t}\` (the initial value can be provided on Module, but after startup the value is only looked for on a local variable of that name)`)}})}function x(e){Object.getOwnPropertyDescriptor(a,e)&&H(`\`Module.${e}\` was supplied but \`${e}\` not included in INCOMING_MODULE_JS_API`)}function pn(e){return e==="FS_createPath"||e==="FS_createDataFile"||e==="FS_createPreloadedFile"||e==="FS_unlink"||e==="addRunDependency"||e==="FS_createLazyFile"||e==="FS_createDevice"||e==="removeRunDependency"}function gn(e,t){typeof globalThis<"u"&&Object.defineProperty(globalThis,e,{configurable:!0,get(){Be(`\`${e}\` is not longer defined by emscripten. ${t}`)}})}gn("buffer","Please use HEAP8.buffer or wasmMemory.buffer"),gn("asm","Please use wasmExports instead");function _n(e){Object.getOwnPropertyDescriptor(a,e)||Object.defineProperty(a,e,{configurable:!0,get(){var t=`'${e}' was not exported. add it to EXPORTED_RUNTIME_METHODS (see the Emscripten FAQ)`;pn(e)&&(t+=". Alternatively, forcing filesystem support (-sFORCE_FILESYSTEM) can export this for you"),H(t)}})}function bn(e){this.name="ExitStatus",this.message=`Program terminated with exit(${e})`,this.status=e}var Qe=e=>(v(typeof e=="number"),"0x"+(e>>>0).toString(16).padStart(8,"0")),Be=e=>{Ct||={},Ct[e]||(Ct[e]=1,P&&(e="warning: "+e),q(e))},Ct,wn=(e,t)=>{for(var r=0,s=e.length-1;0<=s;s--){var i=e[s];i==="."?e.splice(s,1):i===".."?(e.splice(s,1),r++):r&&(e.splice(s,1),r--)}if(t)for(;r;r--)e.unshift("..");return e},me=e=>{var t=e.charAt(0)==="/",r=e.substr(-1)==="/";return(e=wn(e.split("/").filter(s=>!!s),!t).join("/"))||t||(e="."),e&&r&&(e+="/"),(t?"/":"")+e},Nt=e=>{var t=/^(\/?|)([\s\S]*?)((?:\.{1,2}|[^\/]+?|)(\.[^.\/]*|))(?:[\/]*)$/.exec(e).slice(1);return e=t[0],t=t[1],!e&&!t?".":(t&&=t.substr(0,t.length-1),e+t)},Ee=e=>{if(e==="/")return"/";e=me(e),e=e.replace(/\/$/,"");var t=e.lastIndexOf("/");return t===-1?e:e.substr(t+1)},hr=(e,t)=>me(e+"/"+t),pr=()=>{if(typeof crypto=="object"&&typeof crypto.getRandomValues=="function")return r=>crypto.getRandomValues(r);if(P)try{var e=Pe("crypto");if(e.randomFillSync)return r=>e.randomFillSync(r);var t=e.randomBytes;return r=>(r.set(t(r.byteLength)),r)}catch{}H("no cryptographic support found for randomDevice. consider polyfilling it if you want to use something insecure like Math.random(), e.g. put this in a --pre-js: var crypto = { getRandomValues: (array) => { for (var i = 0; i < array.length; i++) array[i] = (Math.random()*256)|0 } };")},vn=e=>(vn=pr())(e);function Le(){for(var e="",t=!1,r=arguments.length-1;-1<=r&&!t;r--){if(t=0<=r?arguments[r]:o.cwd(),typeof t!="string")throw new TypeError("Arguments to path.resolve must be strings");if(!t)return"";e=t+"/"+e,t=t.charAt(0)==="/"}return e=wn(e.split("/").filter(s=>!!s),!t).join("/"),(t?"/":"")+e||"."}var yn=(e,t)=>{function r(h){for(var y=0;y<h.length&&h[y]==="";y++);for(var I=h.length-1;0<=I&&h[I]==="";I--);return y>I?[]:h.slice(y,I-y+1)}e=Le(e).substr(1),t=Le(t).substr(1),e=r(e.split("/")),t=r(t.split("/"));for(var s=Math.min(e.length,t.length),i=s,c=0;c<s;c++)if(e[c]!==t[c]){i=c;break}for(s=[],c=i;c<e.length;c++)s.push("..");return s=s.concat(t.slice(i)),s.join("/")},kn=typeof TextDecoder<"u"?new TextDecoder("utf8"):void 0,Ve=(e,t)=>{for(var r=t+NaN,s=t;e[s]&&!(s>=r);)++s;if(16<s-t&&e.buffer&&kn)return kn.decode(e.subarray(t,s));for(r="";t<s;){var i=e[t++];if(i&128){var c=e[t++]&63;if((i&224)==192)r+=String.fromCharCode((i&31)<<6|c);else{var h=e[t++]&63;(i&240)==224?i=(i&15)<<12|c<<6|h:((i&248)!=240&&Be("Invalid UTF-8 leading byte "+Qe(i)+" encountered when deserializing a UTF-8 string in wasm memory to a JS string!"),i=(i&7)<<18|c<<12|h<<6|e[t++]&63),65536>i?r+=String.fromCharCode(i):(i-=65536,r+=String.fromCharCode(55296|i>>10,56320|i&1023))}}else r+=String.fromCharCode(i)}return r},Ut=[],ze=e=>{for(var t=0,r=0;r<e.length;++r){var s=e.charCodeAt(r);127>=s?t++:2047>=s?t+=2:55296<=s&&57343>=s?(t+=4,++r):t+=3}return t},Bt=(e,t,r,s)=>{if(v(typeof e=="string",`stringToUTF8Array expects a string (got ${typeof e})`),!(0<s))return 0;var i=r;s=r+s-1;for(var c=0;c<e.length;++c){var h=e.charCodeAt(c);if(55296<=h&&57343>=h){var y=e.charCodeAt(++c);h=65536+((h&1023)<<10)|y&1023}if(127>=h){if(r>=s)break;t[r++]=h}else{if(2047>=h){if(r+1>=s)break;t[r++]=192|h>>6}else{if(65535>=h){if(r+2>=s)break;t[r++]=224|h>>12}else{if(r+3>=s)break;1114111<h&&Be("Invalid Unicode code point "+Qe(h)+" encountered when serializing a JS string to a UTF-8 string in wasm memory! (Valid unicode code points should be in range 0-0x10FFFF)."),t[r++]=240|h>>18,t[r++]=128|h>>12&63}t[r++]=128|h>>6&63}t[r++]=128|h&63}}return t[r]=0,r-i};function ft(e,t){var r=Array(ze(e)+1);return e=Bt(e,r,0,r.length),t&&(r.length=e),r}var Vt=[];function En(e,t){Vt[e]={input:[],output:[],K:t},$t(e,gr)}var gr={open(e){var t=Vt[e.node.rdev];if(!t)throw new o.g(43);e.tty=t,e.seekable=!1},close(e){e.tty.K.fsync(e.tty)},fsync(e){e.tty.K.fsync(e.tty)},read(e,t,r,s){if(!e.tty||!e.tty.K.ra)throw new o.g(60);for(var i=0,c=0;c<s;c++){try{var h=e.tty.K.ra(e.tty)}catch{throw new o.g(29)}if(h===void 0&&i===0)throw new o.g(6);if(h==null)break;i++,t[r+c]=h}return i&&(e.node.timestamp=Date.now()),i},write(e,t,r,s){if(!e.tty||!e.tty.K.ia)throw new o.g(60);try{for(var i=0;i<s;i++)e.tty.K.ia(e.tty,t[r+i])}catch{throw new o.g(29)}return s&&(e.node.timestamp=Date.now()),i}},_r={ra(){e:{if(!Ut.length){var e=null;if(P){var t=Buffer.alloc(256),r=0,s=process.stdin.fd;try{r=St.readSync(s,t)}catch(i){if(i.toString().includes("EOF"))r=0;else throw i}0<r?e=t.slice(0,r).toString("utf-8"):e=null}else typeof window<"u"&&typeof window.prompt=="function"?(e=window.prompt("Input: "),e!==null&&(e+=`
`)):typeof readline=="function"&&(e=readline(),e!==null&&(e+=`
`));if(!e){e=null;break e}Ut=ft(e,!0)}e=Ut.shift()}return e},ia(e,t){t===null||t===10?(Ce(Ve(e.output,0)),e.output=[]):t!=0&&e.output.push(t)},fsync(e){e.output&&0<e.output.length&&(Ce(Ve(e.output,0)),e.output=[])},Ia(){return{ab:25856,cb:5,$a:191,bb:35387,Za:[3,28,127,21,4,0,1,0,17,19,26,0,18,15,23,22,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]}},Ja(){return 0},Ka(){return[24,80]}},br={ia(e,t){t===null||t===10?(q(Ve(e.output,0)),e.output=[]):t!=0&&e.output.push(t)},fsync(e){e.output&&0<e.output.length&&(q(Ve(e.output,0)),e.output=[])}},Ln=()=>{H("internal error: mmapAlloc called but `emscripten_builtin_memalign` native symbol not exported")};function Tn(e,t){var r=e.m?e.m.length:0;r>=t||(t=Math.max(t,r*(1048576>r?2:1.125)>>>0),r!=0&&(t=Math.max(t,256)),r=e.m,e.m=new Uint8Array(t),0<e.o&&e.m.set(r.subarray(0,e.o),0))}var D={G:null,s(){return D.createNode(null,"/",16895,0)},createNode(e,t,r,s){if((r&61440)===24576||o.isFIFO(r))throw new o.g(63);return D.G||(D.G={dir:{node:{C:D.h.C,v:D.h.v,lookup:D.h.lookup,J:D.h.J,rename:D.h.rename,unlink:D.h.unlink,rmdir:D.h.rmdir,readdir:D.h.readdir,symlink:D.h.symlink},stream:{D:D.l.D}},file:{node:{C:D.h.C,v:D.h.v},stream:{D:D.l.D,read:D.l.read,write:D.l.write,T:D.l.T,S:D.l.S,V:D.l.V}},link:{node:{C:D.h.C,v:D.h.v,readlink:D.h.readlink},stream:{}},na:{node:{C:D.h.C,v:D.h.v},stream:o.Da}}),r=o.createNode(e,t,r,s),Q(r.mode)?(r.h=D.G.dir.node,r.l=D.G.dir.stream,r.m={}):o.isFile(r.mode)?(r.h=D.G.file.node,r.l=D.G.file.stream,r.o=0,r.m=null):(r.mode&61440)===40960?(r.h=D.G.link.node,r.l=D.G.link.stream):(r.mode&61440)===8192&&(r.h=D.G.na.node,r.l=D.G.na.stream),r.timestamp=Date.now(),e&&(e.m[t]=r,e.timestamp=r.timestamp),r},lb(e){return e.m?e.m.subarray?e.m.subarray(0,e.o):new Uint8Array(e.m):new Uint8Array(0)},h:{C(e){var t={};return t.dev=(e.mode&61440)===8192?e.id:1,t.ino=e.id,t.mode=e.mode,t.nlink=1,t.uid=0,t.gid=0,t.rdev=e.rdev,Q(e.mode)?t.size=4096:o.isFile(e.mode)?t.size=e.o:(e.mode&61440)===40960?t.size=e.link.length:t.size=0,t.atime=new Date(e.timestamp),t.mtime=new Date(e.timestamp),t.ctime=new Date(e.timestamp),t.Ba=4096,t.blocks=Math.ceil(t.size/t.Ba),t},v(e,t){if(t.mode!==void 0&&(e.mode=t.mode),t.timestamp!==void 0&&(e.timestamp=t.timestamp),t.size!==void 0&&(t=t.size,e.o!=t))if(t==0)e.m=null,e.o=0;else{var r=e.m;e.m=new Uint8Array(t),r&&e.m.set(r.subarray(0,Math.min(t,e.o))),e.o=t}},lookup(){throw o.da[44]},J(e,t,r,s){return D.createNode(e,t,r,s)},rename(e,t,r){if(Q(e.mode)){try{var s=he(t,r)}catch{}if(s)for(var i in s.m)throw new o.g(55)}delete e.parent.m[e.name],e.parent.timestamp=Date.now(),e.name=r,t.m[r]=e,t.timestamp=e.parent.timestamp,e.parent=t},unlink(e,t){delete e.m[t],e.timestamp=Date.now()},rmdir(e,t){var r=he(e,t),s;for(s in r.m)throw new o.g(55);delete e.m[t],e.timestamp=Date.now()},readdir(e){var t=[".",".."],r;for(r in e.m)e.m.hasOwnProperty(r)&&t.push(r);return t},symlink(e,t,r){return e=D.createNode(e,t,41471,0),e.link=r,e},readlink(e){if((e.mode&61440)!==40960)throw new o.g(28);return e.link}},l:{read(e,t,r,s,i){var c=e.node.m;if(i>=e.node.o)return 0;if(e=Math.min(e.node.o-i,s),v(0<=e),8<e&&c.subarray)t.set(c.subarray(i,i+e),r);else for(s=0;s<e;s++)t[r+s]=c[i+s];return e},write(e,t,r,s,i,c){if(v(!(t instanceof ArrayBuffer)),t.buffer===J.buffer&&(c=!1),!s)return 0;if(e=e.node,e.timestamp=Date.now(),t.subarray&&(!e.m||e.m.subarray)){if(c)return v(i===0,"canOwn must imply no weird position inside the file"),e.m=t.subarray(r,r+s),e.o=s;if(e.o===0&&i===0)return e.m=t.slice(r,r+s),e.o=s;if(i+s<=e.o)return e.m.set(t.subarray(r,r+s),i),s}if(Tn(e,i+s),e.m.subarray&&t.subarray)e.m.set(t.subarray(r,r+s),i);else for(c=0;c<s;c++)e.m[i+c]=t[r+c];return e.o=Math.max(e.o,i+s),s},D(e,t,r){if(r===1?t+=e.position:r===2&&o.isFile(e.node.mode)&&(t+=e.node.o),0>t)throw new o.g(28);return t},T(e,t,r){Tn(e.node,t+r),e.node.o=Math.max(e.node.o,t+r)},S(e,t,r,s,i){if(!o.isFile(e.node.mode))throw new o.g(43);if(e=e.node.m,i&2||e.buffer!==J.buffer){if((0<r||r+t<e.length)&&(e.subarray?e=e.subarray(r,r+t):e=Array.prototype.slice.call(e,r,r+t)),r=!0,t=Ln(),!t)throw new o.g(48);J.set(e,t)}else r=!1,t=e.byteOffset;return{Ra:t,Aa:r}},V(e,t,r,s){return D.l.write(e,t,0,s,r,!1),0}}},wr=(e,t,r)=>{var s=cn(`al ${e}`);Ie(e,i=>{v(i,`Loading data file "${e}" failed (no arrayBuffer).`),t(new Uint8Array(i)),s&&dt(s)},()=>{if(r)r();else throw`Loading data file "${e}" failed.`}),s&&Pt(s)},vr=[],yr=(e,t,r,s)=>{typeof Browser<"u"&&Browser.R();var i=!1;return vr.forEach(c=>{!i&&c.canHandle(t)&&(c.handle(e,t,r,s),i=!0)}),i},zt=(e,t)=>{var r=0;return e&&(r|=365),t&&(r|=146),r},kr={0:"Success",1:"Arg list too long",2:"Permission denied",3:"Address already in use",4:"Address not available",5:"Address family not supported by protocol family",6:"No more processes",7:"Socket already connected",8:"Bad file number",9:"Trying to read unreadable message",10:"Mount device busy",11:"Operation canceled",12:"No children",13:"Connection aborted",14:"Connection refused",15:"Connection reset by peer",16:"File locking deadlock error",17:"Destination address required",18:"Math arg out of domain of func",19:"Quota exceeded",20:"File exists",21:"Bad address",22:"File too large",23:"Host is unreachable",24:"Identifier removed",25:"Illegal byte sequence",26:"Connection already in progress",27:"Interrupted system call",28:"Invalid argument",29:"I/O error",30:"Socket is already connected",31:"Is a directory",32:"Too many symbolic links",33:"Too many open files",34:"Too many links",35:"Message too long",36:"Multihop attempted",37:"File or path name too long",38:"Network interface is not configured",39:"Connection reset by network",40:"Network is unreachable",41:"Too many open files in system",42:"No buffer space available",43:"No such device",44:"No such file or directory",45:"Exec format error",46:"No record locks available",47:"The link has been severed",48:"Not enough core",49:"No message of desired type",50:"Protocol not available",51:"No space left on device",52:"Function not implemented",53:"Socket is not connected",54:"Not a directory",55:"Directory not empty",56:"State not recoverable",57:"Socket operation on non-socket",59:"Not a typewriter",60:"No such device or address",61:"Value too large for defined data type",62:"Previous owner died",63:"Not super-user",64:"Broken pipe",65:"Protocol error",66:"Unknown protocol",67:"Protocol wrong type for socket",68:"Math result not representable",69:"Read only file system",70:"Illegal seek",71:"No such process",72:"Stale file handle",73:"Connection timed out",74:"Text file busy",75:"Cross-device link",100:"Device not a stream",101:"Bad font file fmt",102:"Invalid slot",103:"Invalid request code",104:"No anode",105:"Block device required",106:"Channel number out of range",107:"Level 3 halted",108:"Level 3 reset",109:"Link number out of range",110:"Protocol driver not attached",111:"No CSI structure available",112:"Level 2 halted",113:"Invalid exchange",114:"Invalid request descriptor",115:"Exchange full",116:"No data (for no delay io)",117:"Timer expired",118:"Out of streams resources",119:"Machine is not on the network",120:"Package not installed",121:"The object is remote",122:"Advertise error",123:"Srmount error",124:"Communication error on send",125:"Cross mount point (not really error)",126:"Given log. name not unique",127:"f.d. invalid for this operation",128:"Remote address changed",129:"Can   access a needed shared lib",130:"Accessing a corrupted shared lib",131:".lib section in a.out corrupted",132:"Attempting to link in too many libs",133:"Attempting to exec a shared library",135:"Streams pipe error",136:"Too many users",137:"Socket type not supported",138:"Not supported",139:"Protocol family not supported",140:"Can't send after socket shutdown",141:"Too many references",142:"Host is down",148:"No medium (in tape drive)",156:"Level 2 not synchronized"},xn={EPERM:63,ENOENT:44,ESRCH:71,EINTR:27,EIO:29,ENXIO:60,E2BIG:1,ENOEXEC:45,EBADF:8,ECHILD:12,EAGAIN:6,EWOULDBLOCK:6,ENOMEM:48,EACCES:2,EFAULT:21,ENOTBLK:105,EBUSY:10,EEXIST:20,EXDEV:75,ENODEV:43,ENOTDIR:54,EISDIR:31,EINVAL:28,ENFILE:41,EMFILE:33,ENOTTY:59,ETXTBSY:74,EFBIG:22,ENOSPC:51,ESPIPE:70,EROFS:69,EMLINK:34,EPIPE:64,EDOM:18,ERANGE:68,ENOMSG:49,EIDRM:24,ECHRNG:106,EL2NSYNC:156,EL3HLT:107,EL3RST:108,ELNRNG:109,EUNATCH:110,ENOCSI:111,EL2HLT:112,EDEADLK:16,ENOLCK:46,EBADE:113,EBADR:114,EXFULL:115,ENOANO:104,EBADRQC:103,EBADSLT:102,EDEADLOCK:16,EBFONT:101,ENOSTR:100,ENODATA:116,ETIME:117,ENOSR:118,ENONET:119,ENOPKG:120,EREMOTE:121,ENOLINK:47,EADV:122,ESRMNT:123,ECOMM:124,EPROTO:65,EMULTIHOP:36,EDOTDOT:125,EBADMSG:9,ENOTUNIQ:126,EBADFD:127,EREMCHG:128,ELIBACC:129,ELIBBAD:130,ELIBSCN:131,ELIBMAX:132,ELIBEXEC:133,ENOSYS:52,ENOTEMPTY:55,ENAMETOOLONG:37,ELOOP:32,EOPNOTSUPP:138,EPFNOSUPPORT:139,ECONNRESET:15,ENOBUFS:42,EAFNOSUPPORT:5,EPROTOTYPE:67,ENOTSOCK:57,ENOPROTOOPT:50,ESHUTDOWN:140,ECONNREFUSED:14,EADDRINUSE:3,ECONNABORTED:13,ENETUNREACH:40,ENETDOWN:38,ETIMEDOUT:73,EHOSTDOWN:142,EHOSTUNREACH:23,EINPROGRESS:26,EALREADY:7,EDESTADDRREQ:17,EMSGSIZE:35,EPROTONOSUPPORT:66,ESOCKTNOSUPPORT:137,EADDRNOTAVAIL:4,ENETRESET:39,EISCONN:30,ENOTCONN:53,ETOOMANYREFS:141,EUSERS:136,EDQUOT:19,ESTALE:72,ENOTSUP:138,ENOMEDIUM:148,EILSEQ:25,EOVERFLOW:61,ECANCELED:11,ENOTRECOVERABLE:56,EOWNERDEAD:62,ESTRPIPE:135},Er=e=>e.replace(/\b_Z[\w\d_]+/g,function(t){return Be("warning: build with -sDEMANGLE_SUPPORT to link in libcxxabi demangling"),t===t?t:t+" ["+t+"]"});function $t(e,t){o.pa[e]={l:t}}function Q(e){return(e&61440)===16384}function he(e,t){var r;if(r=(r=xe(e,"x"))?r:e.h.lookup?0:2)throw new o.g(r,e);for(r=o.F[jt(e.id,t)];r;r=r.N){var s=r.name;if(r.parent.id===e.id&&s===t)return r}return o.lookup(e,t)}function Y(e,t={}){if(e=Le(e),!e)return{path:"",node:null};if(t=Object.assign({ba:!0,ka:0},t),8<t.ka)throw new o.g(32);e=e.split("/").filter(h=>!!h);for(var r=o.root,s="/",i=0;i<e.length;i++){var c=i===e.length-1;if(c&&t.parent)break;if(r=he(r,e[i]),s=me(s+"/"+e[i]),r.A&&(!c||c&&t.ba)&&(r=r.A.root),!c||t.B){for(c=0;(r.mode&61440)===40960;)if(r=o.readlink(s),s=Le(Nt(s),r),r=Y(s,{ka:t.ka+1}).node,40<c++)throw new o.g(32)}}return{path:s,node:r}}function Te(e){for(var t;;){if(o.Z(e))return e=e.s.ua,t?e[e.length-1]!=="/"?`${e}/${t}`:e+t:e;t=t?`${e.name}/${t}`:e.name,e=e.parent}}function jt(e,t){for(var r=0,s=0;s<t.length;s++)r=(r<<5)-r+t.charCodeAt(s)|0;return(e+r>>>0)%o.F.length}function Sn(e){var t=jt(e.parent.id,e.name);e.N=o.F[t],o.F[t]=e}function mt(e){var t=jt(e.parent.id,e.name);if(o.F[t]===e)o.F[t]=e.N;else for(t=o.F[t];t;){if(t.N===e){t.N=e.N;break}t=t.N}}function An(e){var t=["r","w","rw"][e&3];return e&512&&(t+="w"),t}function xe(e,t){if(o.ta)return 0;if(!t.includes("r")||e.mode&292){if(t.includes("w")&&!(e.mode&146)||t.includes("x")&&!(e.mode&73))return 2}else return 2;return 0}function Wt(e,t){try{return he(e,t),20}catch{}return xe(e,"wx")}function ht(e,t,r){try{var s=he(e,t)}catch(i){return i.u}if(e=xe(e,"wx"))return e;if(r){if(!Q(s.mode))return 54;if(o.Z(s)||Te(s)===o.cwd())return 10}else if(Q(s.mode))return 31;return 0}function Lr(){for(var e=0;e<=o.xa;e++)if(!o.streams[e])return e;throw new o.g(33)}function re(e){if(e=o.qa(e),!e)throw new o.g(8);return e}function Ht(e,t=-1){return o.X||(o.X=function(){this.I={}},o.X.prototype={},Object.defineProperties(o.X.prototype,{object:{get(){return this.node},set(r){this.node=r}},flags:{get(){return this.I.flags},set(r){this.I.flags=r}},position:{get(){return this.I.position},set(r){this.I.position=r}}})),e=Object.assign(new o.X,e),t==-1&&(t=Lr()),e.fd=t,o.streams[t]=e}function On(e){var t=[];for(e=[e];e.length;){var r=e.pop();t.push(r),e.push.apply(e,r.U)}return t}function pt(e,t,r){return typeof r>"u"&&(r=t,t=438),o.J(e,t|8192,r)}function Mn(){o.g||(o.g=function(e,t){this.name="ErrnoError",this.node=t,this.Sa=function(r){this.u=r;for(var s in xn)if(xn[s]===r){this.code=s;break}},this.Sa(e),this.message=kr[e],this.stack&&(Object.defineProperty(this,"stack",{value:Error().stack,writable:!0}),this.stack=Er(this.stack))},o.g.prototype=Error(),o.g.prototype.constructor=o.g,[44].forEach(e=>{o.da[e]=new o.g(e),o.da[e].stack="<generic error, no stack>"}))}function Rn(e,t){try{var r=Y(e,{B:!t});e=r.path}catch{}var s={Z:!1,exists:!1,error:0,name:null,path:null,object:null,Oa:!1,Qa:null,Pa:null};try{r=Y(e,{parent:!0}),s.Oa=!0,s.Qa=r.path,s.Pa=r.node,s.name=Ee(e),r=Y(e,{B:!t}),s.exists=!0,s.path=r.path,s.object=r.node,s.name=r.node.name,s.Z=r.path==="/"}catch(i){s.error=i.u}return s}function Tr(e,t,r,s){return e=typeof e=="string"?e:Te(e),t=me(e+"/"+t),o.create(t,zt(r,s))}function qt(e){if(!(e.La||e.Ma||e.link||e.m)){if(typeof XMLHttpRequest<"u")throw Error("Lazy loading should have been performed (contents set) in createLazyFile, but it was not. Lazy loading only works in web workers. Use --embed-file or --preload-file in emcc on the main thread.");if(Fe)try{e.m=ft(Fe(e.url),!0),e.o=e.m.length}catch{throw new o.g(29)}else throw Error("Cannot load without read() or XMLHttpRequest.")}}var o={root:null,U:[],pa:{},streams:[],Na:1,F:null,oa:"/",Y:!1,ta:!0,g:null,da:{},Fa:null,W:0,createNode(e,t,r,s){return v(typeof e=="object"),e=new o.wa(e,t,r,s),Sn(e),e},Z(e){return e===e.parent},isFile(e){return(e&61440)===32768},isFIFO(e){return(e&61440)===4096},isSocket(e){return(e&49152)===49152},xa:4096,qa:e=>o.streams[e],Da:{open(e){e.l=o.Ga(e.node.rdev).l,e.l.open&&e.l.open(e)},D(){throw new o.g(70)}},ha:e=>e>>8,nb:e=>e&255,M:(e,t)=>e<<8|t,Ga:e=>o.pa[e],va(e,t){function r(h){return v(0<o.W),o.W--,t(h)}function s(h){if(h){if(!s.Ea)return s.Ea=!0,r(h)}else++c>=i.length&&r(null)}typeof e=="function"&&(t=e,e=!1),o.W++,1<o.W&&q(`warning: ${o.W} FS.syncfs operations in flight at once, probably just doing extra work`);var i=On(o.root.s),c=0;i.forEach(h=>{if(!h.type.va)return s(null);h.type.va(h,e,s)})},s(e,t,r){if(typeof e=="string")throw e;var s=r==="/",i=!r;if(s&&o.root)throw new o.g(10);if(!s&&!i){var c=Y(r,{ba:!1});if(r=c.path,c=c.node,c.A)throw new o.g(10);if(!Q(c.mode))throw new o.g(54)}return t={type:e,rb:t,ua:r,U:[]},e=e.s(t),e.s=t,t.root=e,s?o.root=e:c&&(c.A=t,c.s&&c.s.U.push(t)),e},xb(e){if(e=Y(e,{ba:!1}),!e.node.A)throw new o.g(28);e=e.node;var t=e.A,r=On(t);Object.keys(o.F).forEach(s=>{for(s=o.F[s];s;){var i=s.N;r.includes(s.s)&&mt(s),s=i}}),e.A=null,t=e.s.U.indexOf(t),v(t!==-1),e.s.U.splice(t,1)},lookup(e,t){return e.h.lookup(e,t)},J(e,t,r){var s=Y(e,{parent:!0}).node;if(e=Ee(e),!e||e==="."||e==="..")throw new o.g(28);var i=Wt(s,e);if(i)throw new o.g(i);if(!s.h.J)throw new o.g(63);return s.h.J(s,e,t,r)},create(e,t){return o.J(e,(t!==void 0?t:438)&4095|32768,0)},mkdir(e,t){return o.J(e,(t!==void 0?t:511)&1023|16384,0)},ob(e,t){e=e.split("/");for(var r="",s=0;s<e.length;++s)if(e[s]){r+="/"+e[s];try{o.mkdir(r,t)}catch(i){if(i.u!=20)throw i}}},symlink(e,t){if(!Le(e))throw new o.g(44);var r=Y(t,{parent:!0}).node;if(!r)throw new o.g(44);t=Ee(t);var s=Wt(r,t);if(s)throw new o.g(s);if(!r.h.symlink)throw new o.g(63);return r.h.symlink(r,t,e)},rename(e,t){var r=Nt(e),s=Nt(t),i=Ee(e),c=Ee(t),h=Y(e,{parent:!0}),y=h.node;if(h=Y(t,{parent:!0}),h=h.node,!y||!h)throw new o.g(44);if(y.s!==h.s)throw new o.g(75);var I=he(y,i);if(e=yn(e,s),e.charAt(0)!==".")throw new o.g(28);if(e=yn(t,r),e.charAt(0)!==".")throw new o.g(55);try{var k=he(h,c)}catch{}if(I!==k){if(t=Q(I.mode),i=ht(y,i,t))throw new o.g(i);if(i=k?ht(h,c,t):Wt(h,c))throw new o.g(i);if(!y.h.rename)throw new o.g(63);if(I.A||k&&k.A)throw new o.g(10);if(h!==y&&(i=xe(y,"w")))throw new o.g(i);mt(I);try{y.h.rename(I,h,c)}catch(F){throw F}finally{Sn(I)}}},rmdir(e){var t=Y(e,{parent:!0}).node;e=Ee(e);var r=he(t,e),s=ht(t,e,!0);if(s)throw new o.g(s);if(!t.h.rmdir)throw new o.g(63);if(r.A)throw new o.g(10);t.h.rmdir(t,e),mt(r)},readdir(e){if(e=Y(e,{B:!0}).node,!e.h.readdir)throw new o.g(54);return e.h.readdir(e)},unlink(e){var t=Y(e,{parent:!0}).node;if(!t)throw new o.g(44);e=Ee(e);var r=he(t,e),s=ht(t,e,!1);if(s)throw new o.g(s);if(!t.h.unlink)throw new o.g(63);if(r.A)throw new o.g(10);t.h.unlink(t,e),mt(r)},readlink(e){if(e=Y(e).node,!e)throw new o.g(44);if(!e.h.readlink)throw new o.g(28);return Le(Te(e.parent),e.h.readlink(e))},stat(e,t){if(e=Y(e,{B:!t}).node,!e)throw new o.g(44);if(!e.h.C)throw new o.g(63);return e.h.C(e)},lstat(e){return o.stat(e,!0)},chmod(e,t,r){if(e=typeof e=="string"?Y(e,{B:!r}).node:e,!e.h.v)throw new o.g(63);e.h.v(e,{mode:t&4095|e.mode&-4096,timestamp:Date.now()})},lchmod(e,t){o.chmod(e,t,!0)},fchmod(e,t){e=re(e),o.chmod(e.node,t)},chown(e,t,r,s){if(e=typeof e=="string"?Y(e,{B:!s}).node:e,!e.h.v)throw new o.g(63);e.h.v(e,{timestamp:Date.now()})},lchown(e,t,r){o.chown(e,t,r,!0)},fchown(e,t,r){e=re(e),o.chown(e.node,t,r)},truncate(e,t){if(0>t)throw new o.g(28);if(e=typeof e=="string"?Y(e,{B:!0}).node:e,!e.h.v)throw new o.g(63);if(Q(e.mode))throw new o.g(31);if(!o.isFile(e.mode))throw new o.g(28);var r=xe(e,"w");if(r)throw new o.g(r);e.h.v(e,{size:t,timestamp:Date.now()})},kb(e,t){if(e=re(e),(e.flags&2097155)===0)throw new o.g(28);o.truncate(e.node,t)},yb(e,t,r){e=Y(e,{B:!0}).node,e.h.v(e,{timestamp:Math.max(t,r)})},open(e,t,r){if(e==="")throw new o.g(44);if(typeof t=="string"){var s={r:0,"r+":2,w:577,"w+":578,a:1089,"a+":1090}[t];if(typeof s>"u")throw Error(`Unknown file open mode: ${t}`);t=s}if(r=t&64?(typeof r>"u"?438:r)&4095|32768:0,typeof e=="object")var i=e;else{e=me(e);try{i=Y(e,{B:!(t&131072)}).node}catch{}}if(s=!1,t&64)if(i){if(t&128)throw new o.g(20)}else i=o.J(e,r,0),s=!0;if(!i)throw new o.g(44);if((i.mode&61440)===8192&&(t&=-513),t&65536&&!Q(i.mode))throw new o.g(54);if(!s&&(r=i?(i.mode&61440)===40960?32:Q(i.mode)&&(An(t)!=="r"||t&512)?31:xe(i,An(t)):44))throw new o.g(r);return t&512&&!s&&o.truncate(i,0),t&=-131713,i=Ht({node:i,path:Te(i),flags:t,seekable:!0,position:0,l:i.l,Xa:[],error:!1}),i.l.open&&i.l.open(i),!a.logReadFiles||t&1||(o.ja||(o.ja={}),e in o.ja||(o.ja[e]=1)),i},close(e){if(e.fd===null)throw new o.g(8);e.ea&&(e.ea=null);try{e.l.close&&e.l.close(e)}catch(t){throw t}finally{o.streams[e.fd]=null}e.fd=null},D(e,t,r){if(e.fd===null)throw new o.g(8);if(!e.seekable||!e.l.D)throw new o.g(70);if(r!=0&&r!=1&&r!=2)throw new o.g(28);return e.position=e.l.D(e,t,r),e.Xa=[],e.position},read(e,t,r,s,i){if(v(0<=r),0>s||0>i)throw new o.g(28);if(e.fd===null)throw new o.g(8);if((e.flags&2097155)===1)throw new o.g(8);if(Q(e.node.mode))throw new o.g(31);if(!e.l.read)throw new o.g(28);var c=typeof i<"u";if(!c)i=e.position;else if(!e.seekable)throw new o.g(70);return t=e.l.read(e,t,r,s,i),c||(e.position+=t),t},write(e,t,r,s,i,c){if(v(0<=r),0>s||0>i)throw new o.g(28);if(e.fd===null)throw new o.g(8);if((e.flags&2097155)===0)throw new o.g(8);if(Q(e.node.mode))throw new o.g(31);if(!e.l.write)throw new o.g(28);e.seekable&&e.flags&1024&&o.D(e,0,2);var h=typeof i<"u";if(!h)i=e.position;else if(!e.seekable)throw new o.g(70);return t=e.l.write(e,t,r,s,i,c),h||(e.position+=t),t},T(e,t,r){if(e.fd===null)throw new o.g(8);if(0>t||0>=r)throw new o.g(28);if((e.flags&2097155)===0)throw new o.g(8);if(!o.isFile(e.node.mode)&&!Q(e.node.mode))throw new o.g(43);if(!e.l.T)throw new o.g(138);e.l.T(e,t,r)},S(e,t,r,s,i){if((s&2)!==0&&(i&2)===0&&(e.flags&2097155)!==2)throw new o.g(2);if((e.flags&2097155)===1)throw new o.g(2);if(!e.l.S)throw new o.g(43);return e.l.S(e,t,r,s,i)},V(e,t,r,s,i){return v(0<=r),e.l.V?e.l.V(e,t,r,s,i):0},qb:()=>0,fa(e,t,r){if(!e.l.fa)throw new o.g(59);return e.l.fa(e,t,r)},readFile(e,t={}){if(t.flags=t.flags||0,t.encoding=t.encoding||"binary",t.encoding!=="utf8"&&t.encoding!=="binary")throw Error(`Invalid encoding type "${t.encoding}"`);var r,s=o.open(e,t.flags);e=o.stat(e).size;var i=new Uint8Array(e);return o.read(s,i,0,e,0),t.encoding==="utf8"?r=Ve(i,0):t.encoding==="binary"&&(r=i),o.close(s),r},writeFile(e,t,r={}){if(r.flags=r.flags||577,e=o.open(e,r.flags,r.mode),typeof t=="string"){var s=new Uint8Array(ze(t)+1);t=Bt(t,s,0,s.length),o.write(e,s,0,t,void 0,r.Ca)}else if(ArrayBuffer.isView(t))o.write(e,t,0,t.byteLength,void 0,r.Ca);else throw Error("Unsupported data type");o.close(e)},cwd:()=>o.oa,chdir(e){if(e=Y(e,{B:!0}),e.node===null)throw new o.g(44);if(!Q(e.node.mode))throw new o.g(54);var t=xe(e.node,"x");if(t)throw new o.g(t);o.oa=e.path},R(e,t,r){v(!o.R.Y,"FS.init was previously called. If you want to initialize later with custom parameters, remove any earlier calls (note that one is automatically added to the generated code)"),o.R.Y=!0,Mn(),a.stdin=e||a.stdin,a.stdout=t||a.stdout,a.stderr=r||a.stderr,a.stdin?o.L("/dev","stdin",a.stdin):o.symlink("/dev/tty","/dev/stdin"),a.stdout?o.L("/dev","stdout",null,a.stdout):o.symlink("/dev/tty","/dev/stdout"),a.stderr?o.L("/dev","stderr",null,a.stderr):o.symlink("/dev/tty1","/dev/stderr"),e=o.open("/dev/stdin",0),t=o.open("/dev/stdout",1),r=o.open("/dev/stderr",1),v(e.fd===0,`invalid handle for stdin (${e.fd})`),v(t.fd===1,`invalid handle for stdout (${t.fd})`),v(r.fd===2,`invalid handle for stderr (${r.fd})`)},sb(){o.R.Y=!1,Bn(0);for(var e=0;e<o.streams.length;e++){var t=o.streams[e];t&&o.close(t)}},jb(e,t){return e=Rn(e,t),e.exists?e.object:null},hb(e,t){for(e=typeof e=="string"?e:Te(e),t=t.split("/").reverse();t.length;){var r=t.pop();if(r){var s=me(e+"/"+r);try{o.mkdir(s)}catch{}e=s}}return s},L(e,t,r,s){e=hr(typeof e=="string"?e:Te(e),t),t=zt(!!r,!!s),o.L.ha||(o.L.ha=64);var i=o.M(o.L.ha++,0);return $t(i,{open(c){c.seekable=!1},close(){s&&s.buffer&&s.buffer.length&&s(10)},read(c,h,y,I){for(var k=0,F=0;F<I;F++){try{var L=r()}catch{throw new o.g(29)}if(L===void 0&&k===0)throw new o.g(6);if(L==null)break;k++,h[y+F]=L}return k&&(c.node.timestamp=Date.now()),k},write(c,h,y,I){for(var k=0;k<I;k++)try{s(h[y+k])}catch{throw new o.g(29)}return I&&(c.node.timestamp=Date.now()),k}}),pt(e,t,i)},fb(e,t,r,s,i){function c(){this.ga=!1,this.I=[]}function h(L,$,m,M,A){if(L=L.node.m,A>=L.length)return 0;if(M=Math.min(L.length-A,M),v(0<=M),L.slice)for(var N=0;N<M;N++)$[m+N]=L[A+N];else for(N=0;N<M;N++)$[m+N]=L.get(A+N);return M}if(c.prototype.get=function(L){if(!(L>this.length-1||0>L)){var $=L%this.chunkSize;return this.sa(L/this.chunkSize|0)[$]}},c.prototype.Ha=function(L){this.sa=L},c.prototype.ma=function(){var L=new XMLHttpRequest;if(L.open("HEAD",r,!1),L.send(null),!(200<=L.status&&300>L.status||L.status===304))throw Error("Couldn't load "+r+". Status: "+L.status);var $=Number(L.getResponseHeader("Content-length")),m,M=(m=L.getResponseHeader("Accept-Ranges"))&&m==="bytes";L=(m=L.getResponseHeader("Content-Encoding"))&&m==="gzip";var A=1048576;M||(A=$);var N=this;N.Ha(Z=>{var oe=Z*A,ie=(Z+1)*A-1;if(ie=Math.min(ie,$-1),typeof N.I[Z]>"u"){var en=N.I;if(oe>ie)throw Error("invalid range ("+oe+", "+ie+") or no bytes requested!");if(ie>$-1)throw Error("only "+$+" bytes available! programmer error!");var ne=new XMLHttpRequest;if(ne.open("GET",r,!1),$!==A&&ne.setRequestHeader("Range","bytes="+oe+"-"+ie),ne.responseType="arraybuffer",ne.overrideMimeType&&ne.overrideMimeType("text/plain; charset=x-user-defined"),ne.send(null),!(200<=ne.status&&300>ne.status||ne.status===304))throw Error("Couldn't load "+r+". Status: "+ne.status);oe=ne.response!==void 0?new Uint8Array(ne.response||[]):ft(ne.responseText||"",!0),en[Z]=oe}if(typeof N.I[Z]>"u")throw Error("doXHR failed!");return N.I[Z]}),(L||!$)&&(A=$=1,A=$=this.sa(0).length,Ce("LazyFiles on gzip forces download of the whole file when length is accessed")),this.za=$,this.ya=A,this.ga=!0},typeof XMLHttpRequest<"u"){if(!C)throw"Cannot do synchronous binary XHRs outside webworkers in modern browsers. Use --embed-file or --preload-file in emcc";var y=new c;Object.defineProperties(y,{length:{get:function(){return this.ga||this.ma(),this.za}},chunkSize:{get:function(){return this.ga||this.ma(),this.ya}}});var I=void 0}else I=r,y=void 0;var k=Tr(e,t,s,i);y?k.m=y:I&&(k.m=null,k.url=I),Object.defineProperties(k,{o:{get:function(){return this.m.length}}});var F={};return Object.keys(k.l).forEach(L=>{var $=k.l[L];F[L]=function(){return qt(k),$.apply(null,arguments)}}),F.read=(L,$,m,M,A)=>(qt(k),h(L,$,m,M,A)),F.S=(L,$,m)=>{qt(k);var M=Ln();if(!M)throw new o.g(48);return h(L,J,M,$,m),{Ra:M,Aa:!0}},k.l=F,k},Ya(){H("FS.absolutePath has been removed; use PATH_FS.resolve instead")},eb(){H("FS.createFolder has been removed; use FS.mkdir instead")},gb(){H("FS.createLink has been removed; use FS.symlink instead")},mb(){H("FS.joinPath has been removed; use PATH.join instead")},pb(){H("FS.mmapAlloc has been replaced by the top level function mmapAlloc")},vb(){H("FS.standardizePath has been removed; use PATH.normalize instead")}},ue=e=>(v(typeof e=="number",`UTF8ToString expects a number (got ${typeof e})`),e?Ve(ut,e):"");function et(e,t){if(t.charAt(0)==="/")return t;if(e=e===-100?o.cwd():re(e).path,t.length==0)throw new o.g(44);return me(e+"/"+t)}var $e=void 0;function pe(){v($e!=null);var e=E[+$e>>2];return $e+=4,e}var gt=(e,t,r)=>(v(typeof r=="number","stringToUTF8(str, outPtr, maxBytesToWrite) is missing the third parameter that specifies the length of the output buffer!"),Bt(e,ut,t,r)),je=e=>e%4===0&&(e%100!==0||e%400===0),Fn=[0,31,60,91,121,152,182,213,244,274,305,335],In=[0,31,59,90,120,151,181,212,243,273,304,334],Yt=e=>{var t=ze(e)+1,r=Sr(t);return r&&gt(e,r,t),r},_t={},Dn=()=>{if(!Gt){var e={USER:"web_user",LOGNAME:"web_user",PATH:"/",PWD:"/",HOME:"/home/web_user",LANG:(typeof navigator=="object"&&navigator.languages&&navigator.languages[0]||"C").replace("-","_")+".UTF-8",_:w||"./this.program"},t;for(t in _t)_t[t]===void 0?delete e[t]:e[t]=_t[t];var r=[];for(t in e)r.push(`${t}=${e[t]}`);Gt=r}return Gt},Gt,Pn=[31,29,31,30,31,30,31,31,30,31,30,31],Cn=[31,28,31,30,31,30,31,31,30,31,30,31],Nn=(e,t)=>{v(0<=e.length,"writeArrayToMemory array must have a length (should be an array or typed array)"),J.set(e,t)},Se=[],te,Kt=e=>{var t=Se[e];return t||(e>=Se.length&&(Se.length=e+1),Se[e]=t=te.get(e)),v(te.get(e)==t,"JavaScript-side Wasm function table mirror is out of date!"),t},xr=e=>{var t=a["_"+e];return v(t,"Cannot call unknown function "+e+", make sure it is exported"),t},Ae,Xt=[];function Un(e,t,r,s){e||=this,this.parent=e,this.s=e.s,this.A=null,this.id=o.Na++,this.name=t,this.mode=r,this.h={},this.l={},this.rdev=s}Object.defineProperties(Un.prototype,{read:{get:function(){return(this.mode&365)===365},set:function(e){e?this.mode|=365:this.mode&=-366}},write:{get:function(){return(this.mode&146)===146},set:function(e){e?this.mode|=146:this.mode&=-147}},Ma:{get:function(){return Q(this.mode)}},La:{get:function(){return(this.mode&61440)===8192}}}),o.wa=Un,o.ib=(e,t,r,s,i,c,h,y,I,k)=>{function F(m){function M(A){if(k&&k(),!y){var N=e,Z=t;if(N&&(N=typeof N=="string"?N:Te(N),Z=t?me(N+"/"+t):N),N=zt(s,i),Z=o.create(Z,N),A){if(typeof A=="string"){for(var oe=Array(A.length),ie=0,en=A.length;ie<en;++ie)oe[ie]=A.charCodeAt(ie);A=oe}o.chmod(Z,N|146),oe=o.open(Z,577),o.write(oe,A,0,A.length,0,I),o.close(oe),o.chmod(Z,N)}}c&&c(),dt($)}yr(m,L,M,()=>{h&&h(),dt($)})||M(m)}var L=t?Le(me(e+"/"+t)):e,$=cn(`cp ${L}`);Pt($),typeof r=="string"?wr(r,m=>F(m),h):F(r)},Mn(),o.F=Array(4096),o.s(D,{},"/"),o.mkdir("/tmp"),o.mkdir("/home"),o.mkdir("/home/web_user"),(function(){o.mkdir("/dev"),$t(o.M(1,3),{read:()=>0,write:(s,i,c,h)=>h}),pt("/dev/null",o.M(1,3)),En(o.M(5,0),_r),En(o.M(6,0),br),pt("/dev/tty",o.M(5,0)),pt("/dev/tty1",o.M(6,0));var e=new Uint8Array(1024),t=0,r=()=>(t===0&&(t=vn(e).byteLength),e[--t]);o.L("/dev","random",r),o.L("/dev","urandom",r),o.mkdir("/dev/shm"),o.mkdir("/dev/shm/tmp")})(),(function(){o.mkdir("/proc");var e=o.mkdir("/proc/self");o.mkdir("/proc/self/fd"),o.s({s(){var t=o.createNode(e,"fd",16895,73);return t.h={lookup(r,s){var i=re(+s);return r={parent:null,s:{ua:"fake"},h:{readlink:()=>i.path}},r.parent=r}},t}},{},"/proc/self/fd")})(),o.Fa={MEMFS:D};var Jt={__syscall_dup3:function(e,t,r){try{var s=re(e);if(v(!r),s.fd===t)return-28;var i=o.qa(t);return i&&o.close(i),Ht(s,t).fd}catch(c){if(typeof o>"u"||c.name!=="ErrnoError")throw c;return-c.u}},__syscall_fcntl64:function(e,t,r){$e=r;try{var s=re(e);switch(t){case 0:var i=pe();if(0>i)return-28;for(;o.streams[i];)i++;return Ht(s,i).fd;case 1:case 2:return 0;case 3:return s.flags;case 4:return i=pe(),s.flags|=i,0;case 5:return i=pe(),Ne[i+0>>1]=2,0;case 6:case 7:return 0;case 16:case 8:return-28;case 9:return E[Zt()>>2]=28,-1;default:return-28}}catch(c){if(typeof o>"u"||c.name!=="ErrnoError")throw c;return-c.u}},__syscall_ioctl:function(e,t,r){$e=r;try{var s=re(e);switch(t){case 21509:return s.tty?0:-59;case 21505:if(!s.tty)return-59;if(s.tty.K.Ia){e=[3,28,127,21,4,0,1,0,17,19,26,0,18,15,23,22,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];var i=pe();E[i>>2]=25856,E[i+4>>2]=5,E[i+8>>2]=191,E[i+12>>2]=35387;for(var c=0;32>c;c++)J[i+c+17>>0]=e[c]||0}return 0;case 21510:case 21511:case 21512:return s.tty?0:-59;case 21506:case 21507:case 21508:if(!s.tty)return-59;if(s.tty.K.Ja)for(i=pe(),e=[],c=0;32>c;c++)e.push(J[i+c+17>>0]);return 0;case 21519:return s.tty?(i=pe(),E[i>>2]=0):-59;case 21520:return s.tty?-28:-59;case 21531:return i=pe(),o.fa(s,t,i);case 21523:return s.tty?(s.tty.K.Ka&&(c=[24,80],i=pe(),Ne[i>>1]=c[0],Ne[i+2>>1]=c[1]),0):-59;case 21524:return s.tty?0:-59;case 21515:return s.tty?0:-59;default:return-28}}catch(h){if(typeof o>"u"||h.name!=="ErrnoError")throw h;return-h.u}},__syscall_openat:function(e,t,r,s){$e=s;try{t=ue(t),t=et(e,t);var i=s?pe():0;return o.open(t,r,i).fd}catch(c){if(typeof o>"u"||c.name!=="ErrnoError")throw c;return-c.u}},__syscall_readlinkat:function(e,t,r,s){try{if(t=ue(t),t=et(e,t),0>=s)return-28;var i=o.readlink(t),c=Math.min(s,ze(i)),h=J[r+c];return gt(i,r,s+1),J[r+c]=h,c}catch(y){if(typeof o>"u"||y.name!=="ErrnoError")throw y;return-y.u}},__syscall_renameat:function(e,t,r,s){try{return t=ue(t),s=ue(s),t=et(e,t),s=et(r,s),o.rename(t,s),0}catch(i){if(typeof o>"u"||i.name!=="ErrnoError")throw i;return-i.u}},__syscall_rmdir:function(e){try{return e=ue(e),o.rmdir(e),0}catch(t){if(typeof o>"u"||t.name!=="ErrnoError")throw t;return-t.u}},__syscall_unlinkat:function(e,t,r){try{return t=ue(t),t=et(e,t),r===0?o.unlink(t):r===512?o.rmdir(t):H("Invalid flags passed to unlinkat"),0}catch(s){if(typeof o>"u"||s.name!=="ErrnoError")throw s;return-s.u}},_emscripten_get_now_is_monotonic:()=>1,_emscripten_throw_longjmp:()=>{throw 1/0},_gmtime_js:function(e,t){e=-9007199254740992>e||9007199254740992<e?NaN:Number(e),e=new Date(1e3*e),E[t>>2]=e.getUTCSeconds(),E[t+4>>2]=e.getUTCMinutes(),E[t+8>>2]=e.getUTCHours(),E[t+12>>2]=e.getUTCDate(),E[t+16>>2]=e.getUTCMonth(),E[t+20>>2]=e.getUTCFullYear()-1900,E[t+24>>2]=e.getUTCDay(),E[t+28>>2]=(e.getTime()-Date.UTC(e.getUTCFullYear(),0,1,0,0,0,0))/864e5|0},_localtime_js:function(e,t){e=-9007199254740992>e||9007199254740992<e?NaN:Number(e),e=new Date(1e3*e),E[t>>2]=e.getSeconds(),E[t+4>>2]=e.getMinutes(),E[t+8>>2]=e.getHours(),E[t+12>>2]=e.getDate(),E[t+16>>2]=e.getMonth(),E[t+20>>2]=e.getFullYear()-1900,E[t+24>>2]=e.getDay(),E[t+28>>2]=(je(e.getFullYear())?Fn:In)[e.getMonth()]+e.getDate()-1|0,E[t+36>>2]=-(60*e.getTimezoneOffset());var r=new Date(e.getFullYear(),6,1).getTimezoneOffset(),s=new Date(e.getFullYear(),0,1).getTimezoneOffset();E[t+32>>2]=(r!=s&&e.getTimezoneOffset()==Math.min(s,r))|0},_mktime_js:function(e){var t=new Date(E[e+20>>2]+1900,E[e+16>>2],E[e+12>>2],E[e+8>>2],E[e+4>>2],E[e>>2],0),r=E[e+32>>2],s=t.getTimezoneOffset(),i=new Date(t.getFullYear(),6,1).getTimezoneOffset(),c=new Date(t.getFullYear(),0,1).getTimezoneOffset(),h=Math.min(c,i);return 0>r?E[e+32>>2]=+(i!=c&&h==s):0<r!=(h==s)&&(i=Math.max(c,i),t.setTime(t.getTime()+6e4*((0<r?h:i)-s))),E[e+24>>2]=t.getDay(),E[e+28>>2]=(je(t.getFullYear())?Fn:In)[t.getMonth()]+t.getDate()-1|0,E[e>>2]=t.getSeconds(),E[e+4>>2]=t.getMinutes(),E[e+8>>2]=t.getHours(),E[e+12>>2]=t.getDate(),E[e+16>>2]=t.getMonth(),E[e+20>>2]=t.getYear(),e=t.getTime(),isNaN(e)?(E[Zt()>>2]=61,e=-1):e/=1e3,BigInt(e)},_tzset_js:(e,t,r)=>{function s(I){return(I=I.toTimeString().match(/\(([A-Za-z ]+)\)$/))?I[1]:"GMT"}var i=new Date().getFullYear(),c=new Date(i,0,1),h=new Date(i,6,1);i=c.getTimezoneOffset();var y=h.getTimezoneOffset();j[e>>2]=60*Math.max(i,y),E[t>>2]=+(i!=y),e=s(c),t=s(h),e=Yt(e),t=Yt(t),y<i?(j[r>>2]=e,j[r+4>>2]=t):(j[r>>2]=t,j[r+4>>2]=e)},abort:()=>{H("native code called abort()")},emscripten_date_now:()=>Date.now(),emscripten_get_now:()=>performance.now(),emscripten_resize_heap:e=>{var t=ut.length;if(e>>>=0,v(e>t),2147483648<e)return q(`Cannot enlarge memory, requested ${e} bytes, but the limit is ${2147483648} bytes!`),!1;for(var r=1;4>=r;r*=2){var s=t*(1+.2/r);s=Math.min(s,e+100663296);var i=Math;s=Math.max(e,s),i=i.min.call(i,2147483648,s+(65536-s%65536)%65536);e:{s=i;var c=Ge.buffer,h=(s-c.byteLength+65535)/65536;try{Ge.grow(h),sn();var y=1;break e}catch(I){q(`growMemory: Attempted to grow heap from ${c.byteLength} bytes to ${s} bytes, but got error: ${I}`)}y=void 0}if(y)return!0}return q(`Failed to grow the heap from ${t} bytes to ${i} bytes, not enough memory!`),!1},environ_get:(e,t)=>{var r=0;return Dn().forEach((s,i)=>{var c=t+r;for(i=j[e+4*i>>2]=c,c=0;c<s.length;++c)v(s.charCodeAt(c)===(s.charCodeAt(c)&255)),J[i++>>0]=s.charCodeAt(c);J[i>>0]=0,r+=s.length+1}),0},environ_sizes_get:(e,t)=>{var r=Dn();j[e>>2]=r.length;var s=0;return r.forEach(i=>s+=i.length+1),j[t>>2]=s,0},exit:e=>{Mr(),Ke=!0,S(e,new bn(e))},fd_close:function(e){try{var t=re(e);return o.close(t),0}catch(r){if(typeof o>"u"||r.name!=="ErrnoError")throw r;return r.u}},fd_read:function(e,t,r,s){try{e:{var i=re(e);e=t;for(var c,h=t=0;h<r;h++){var y=j[e>>2],I=j[e+4>>2];e+=8;var k=o.read(i,J,y,I,c);if(0>k){var F=-1;break e}if(t+=k,k<I)break;typeof c<"u"&&(c+=k)}F=t}return j[s>>2]=F,0}catch(L){if(typeof o>"u"||L.name!=="ErrnoError")throw L;return L.u}},fd_seek:function(e,t,r,s){t=-9007199254740992>t||9007199254740992<t?NaN:Number(t);try{if(isNaN(t))return 61;var i=re(e);return o.D(i,t,r),ct[s>>3]=BigInt(i.position),i.ea&&t===0&&r===0&&(i.ea=null),0}catch(c){if(typeof o>"u"||c.name!=="ErrnoError")throw c;return c.u}},fd_write:function(e,t,r,s){try{e:{var i=re(e);e=t;for(var c,h=t=0;h<r;h++){var y=j[e>>2],I=j[e+4>>2];e+=8;var k=o.write(i,J,y,I,c);if(0>k){var F=-1;break e}t+=k,typeof c<"u"&&(c+=k)}F=t}return j[s>>2]=F,0}catch(L){if(typeof o>"u"||L.name!=="ErrnoError")throw L;return L.u}},invoke_vii:Or,strftime:(e,t,r,s)=>{function i(m,M,A){for(m=typeof m=="number"?m.toString():m||"";m.length<M;)m=A[0]+m;return m}function c(m,M){return i(m,M,"0")}function h(m,M){function A(Z){return 0>Z?-1:0<Z?1:0}var N;return(N=A(m.getFullYear()-M.getFullYear()))===0&&(N=A(m.getMonth()-M.getMonth()))===0&&(N=A(m.getDate()-M.getDate())),N}function y(m){switch(m.getDay()){case 0:return new Date(m.getFullYear()-1,11,29);case 1:return m;case 2:return new Date(m.getFullYear(),0,3);case 3:return new Date(m.getFullYear(),0,2);case 4:return new Date(m.getFullYear(),0,1);case 5:return new Date(m.getFullYear()-1,11,31);case 6:return new Date(m.getFullYear()-1,11,30)}}function I(m){var M=m.O;for(m=new Date(new Date(m.P+1900,0,1).getTime());0<M;){var A=m.getMonth(),N=(je(m.getFullYear())?Pn:Cn)[A];if(M>N-m.getDate())M-=N-m.getDate()+1,m.setDate(1),11>A?m.setMonth(A+1):(m.setMonth(0),m.setFullYear(m.getFullYear()+1));else{m.setDate(m.getDate()+M);break}}return A=new Date(m.getFullYear()+1,0,4),M=y(new Date(m.getFullYear(),0,4)),A=y(A),0>=h(M,m)?0>=h(A,m)?m.getFullYear()+1:m.getFullYear():m.getFullYear()-1}var k=j[s+40>>2];s={Va:E[s>>2],Ua:E[s+4>>2],$:E[s+8>>2],la:E[s+12>>2],aa:E[s+16>>2],P:E[s+20>>2],H:E[s+24>>2],O:E[s+28>>2],wb:E[s+32>>2],Ta:E[s+36>>2],Wa:k?ue(k):""},r=ue(r),k={"%c":"%a %b %d %H:%M:%S %Y","%D":"%m/%d/%y","%F":"%Y-%m-%d","%h":"%b","%r":"%I:%M:%S %p","%R":"%H:%M","%T":"%H:%M:%S","%x":"%m/%d/%y","%X":"%H:%M:%S","%Ec":"%c","%EC":"%C","%Ex":"%m/%d/%y","%EX":"%H:%M:%S","%Ey":"%y","%EY":"%Y","%Od":"%d","%Oe":"%e","%OH":"%H","%OI":"%I","%Om":"%m","%OM":"%M","%OS":"%S","%Ou":"%u","%OU":"%U","%OV":"%V","%Ow":"%w","%OW":"%W","%Oy":"%y"};for(var F in k)r=r.replace(new RegExp(F,"g"),k[F]);var L="Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(" "),$="January February March April May June July August September October November December".split(" ");k={"%a":m=>L[m.H].substring(0,3),"%A":m=>L[m.H],"%b":m=>$[m.aa].substring(0,3),"%B":m=>$[m.aa],"%C":m=>c((m.P+1900)/100|0,2),"%d":m=>c(m.la,2),"%e":m=>i(m.la,2," "),"%g":m=>I(m).toString().substring(2),"%G":m=>I(m),"%H":m=>c(m.$,2),"%I":m=>(m=m.$,m==0?m=12:12<m&&(m-=12),c(m,2)),"%j":m=>{for(var M=0,A=0;A<=m.aa-1;M+=(je(m.P+1900)?Pn:Cn)[A++]);return c(m.la+M,3)},"%m":m=>c(m.aa+1,2),"%M":m=>c(m.Ua,2),"%n":()=>`
`,"%p":m=>0<=m.$&&12>m.$?"AM":"PM","%S":m=>c(m.Va,2),"%t":()=>"	","%u":m=>m.H||7,"%U":m=>c(Math.floor((m.O+7-m.H)/7),2),"%V":m=>{var M=Math.floor((m.O+7-(m.H+6)%7)/7);if(2>=(m.H+371-m.O-2)%7&&M++,M)M==53&&(A=(m.H+371-m.O)%7,A==4||A==3&&je(m.P)||(M=1));else{M=52;var A=(m.H+7-m.O-1)%7;(A==4||A==5&&je(m.P%400-1))&&M++}return c(M,2)},"%w":m=>m.H,"%W":m=>c(Math.floor((m.O+7-(m.H+6)%7)/7),2),"%y":m=>(m.P+1900).toString().substring(2),"%Y":m=>m.P+1900,"%z":m=>{m=m.Ta;var M=0<=m;return m=Math.abs(m)/60,(M?"+":"-")+("0000"+(m/60*100+m%60)).slice(-4)},"%Z":m=>m.Wa,"%%":()=>"%"},r=r.replace(/%%/g,"\0\0");for(F in k)r.includes(F)&&(r=r.replace(new RegExp(F,"g"),k[F](s)));return r=r.replace(/\0\0/g,"%"),F=ft(r,!1),F.length>t?0:(Nn(F,e),F.length-1)},system:e=>{if(P){if(!e)return 1;if(e=ue(e),!e.length)return 0;e=Pe("child_process").ub(e,[],{tb:!0,stdio:"inherit"});var t=(r,s)=>r<<8|s;return e.status===null?t(0,(r=>{switch(r){case"SIGHUP":return 1;case"SIGQUIT":return 3;case"SIGFPE":return 8;case"SIGKILL":return 9;case"SIGALRM":return 14;case"SIGTERM":return 15}return 2})(e.signal)):e.status<<8|0}return e?(E[Zt()>>2]=52,-1):0}},ge=(function(){a.wasmIdleIo&&a.wasmIdleIo.link(Jt,()=>ge);var e={env:Jt,wasi_snapshot_preview1:Jt};Pt("wasm-instantiate");var t=a;return mr(e,function(r){v(a===t,"the Module object should not be replaced during async compilation - perhaps the order of HTML elements is wrong?"),t=null,ge=r.instance.exports,a.wasmIdleIo&&(a.wasmIdleResume=a.wasmIdleIo.bindResume(ge.lua_resume)),Ge=ge.memory,v(Ge,"memory not found in wasm exports"),sn(),te=ge.__indirect_function_table,v(te,"table not found in wasm exports"),It.unshift(ge.__wasm_call_ctors),dt("wasm-instantiate")}).catch(u),{}})();a._lua_checkstack=f("lua_checkstack"),a._lua_xmove=f("lua_xmove"),a._lua_atpanic=f("lua_atpanic"),a._lua_version=f("lua_version"),a._lua_absindex=f("lua_absindex"),a._lua_gettop=f("lua_gettop"),a._lua_settop=f("lua_settop"),a._lua_closeslot=f("lua_closeslot"),a._lua_rotate=f("lua_rotate"),a._lua_copy=f("lua_copy"),a._lua_pushvalue=f("lua_pushvalue"),a._lua_type=f("lua_type"),a._lua_typename=f("lua_typename"),a._lua_iscfunction=f("lua_iscfunction"),a._lua_isinteger=f("lua_isinteger"),a._lua_isnumber=f("lua_isnumber"),a._lua_isstring=f("lua_isstring"),a._lua_isuserdata=f("lua_isuserdata"),a._lua_rawequal=f("lua_rawequal"),a._lua_arith=f("lua_arith"),a._lua_compare=f("lua_compare"),a._lua_stringtonumber=f("lua_stringtonumber"),a._lua_tonumberx=f("lua_tonumberx"),a._lua_tointegerx=f("lua_tointegerx"),a._lua_toboolean=f("lua_toboolean"),a._lua_tolstring=f("lua_tolstring"),a._lua_rawlen=f("lua_rawlen"),a._lua_tocfunction=f("lua_tocfunction"),a._lua_touserdata=f("lua_touserdata"),a._lua_tothread=f("lua_tothread"),a._lua_topointer=f("lua_topointer"),a._lua_pushnil=f("lua_pushnil"),a._lua_pushnumber=f("lua_pushnumber"),a._lua_pushinteger=f("lua_pushinteger"),a._lua_pushlstring=f("lua_pushlstring"),a._lua_pushstring=f("lua_pushstring"),a._lua_pushcclosure=f("lua_pushcclosure"),a._lua_pushboolean=f("lua_pushboolean"),a._lua_pushlightuserdata=f("lua_pushlightuserdata"),a._lua_pushthread=f("lua_pushthread"),a._lua_getglobal=f("lua_getglobal"),a._lua_gettable=f("lua_gettable"),a._lua_getfield=f("lua_getfield"),a._lua_geti=f("lua_geti"),a._lua_rawget=f("lua_rawget"),a._lua_rawgeti=f("lua_rawgeti"),a._lua_rawgetp=f("lua_rawgetp"),a._lua_createtable=f("lua_createtable"),a._lua_getmetatable=f("lua_getmetatable"),a._lua_getiuservalue=f("lua_getiuservalue"),a._lua_setglobal=f("lua_setglobal"),a._lua_settable=f("lua_settable"),a._lua_setfield=f("lua_setfield"),a._lua_seti=f("lua_seti"),a._lua_rawset=f("lua_rawset"),a._lua_rawsetp=f("lua_rawsetp"),a._lua_rawseti=f("lua_rawseti"),a._lua_setmetatable=f("lua_setmetatable"),a._lua_setiuservalue=f("lua_setiuservalue"),a._lua_callk=f("lua_callk"),a._lua_pcallk=f("lua_pcallk"),a._lua_load=f("lua_load"),a._lua_dump=f("lua_dump"),a._lua_status=f("lua_status"),a._lua_error=f("lua_error"),a._lua_next=f("lua_next"),a._lua_toclose=f("lua_toclose"),a._lua_concat=f("lua_concat"),a._lua_len=f("lua_len"),a._lua_getallocf=f("lua_getallocf"),a._lua_setallocf=f("lua_setallocf"),a._lua_setwarnf=f("lua_setwarnf"),a._lua_warning=f("lua_warning"),a._lua_newuserdatauv=f("lua_newuserdatauv"),a._lua_getupvalue=f("lua_getupvalue"),a._lua_setupvalue=f("lua_setupvalue"),a._lua_upvalueid=f("lua_upvalueid"),a._lua_upvaluejoin=f("lua_upvaluejoin"),a._luaL_traceback=f("luaL_traceback"),a._lua_getstack=f("lua_getstack"),a._lua_getinfo=f("lua_getinfo"),a._luaL_buffinit=f("luaL_buffinit"),a._luaL_addstring=f("luaL_addstring"),a._luaL_prepbuffsize=f("luaL_prepbuffsize"),a._luaL_addvalue=f("luaL_addvalue"),a._luaL_pushresult=f("luaL_pushresult"),a._luaL_argerror=f("luaL_argerror"),a._luaL_typeerror=f("luaL_typeerror"),a._luaL_getmetafield=f("luaL_getmetafield"),a._luaL_where=f("luaL_where"),a._luaL_fileresult=f("luaL_fileresult");var Zt=f("__errno_location");a._luaL_execresult=f("luaL_execresult"),a._luaL_newmetatable=f("luaL_newmetatable"),a._luaL_setmetatable=f("luaL_setmetatable"),a._luaL_testudata=f("luaL_testudata"),a._luaL_checkudata=f("luaL_checkudata"),a._luaL_optlstring=f("luaL_optlstring"),a._luaL_checklstring=f("luaL_checklstring"),a._luaL_checkstack=f("luaL_checkstack"),a._luaL_checktype=f("luaL_checktype"),a._luaL_checkany=f("luaL_checkany"),a._luaL_checknumber=f("luaL_checknumber"),a._luaL_optnumber=f("luaL_optnumber"),a._luaL_checkinteger=f("luaL_checkinteger"),a._luaL_optinteger=f("luaL_optinteger"),a._luaL_setfuncs=f("luaL_setfuncs"),a._luaL_addlstring=f("luaL_addlstring"),a._luaL_pushresultsize=f("luaL_pushresultsize"),a._luaL_buffinitsize=f("luaL_buffinitsize"),a._luaL_ref=f("luaL_ref"),a._luaL_unref=f("luaL_unref"),a._luaL_loadfilex=f("luaL_loadfilex"),a._luaL_loadbufferx=f("luaL_loadbufferx"),a._luaL_loadstring=f("luaL_loadstring"),a._luaL_callmeta=f("luaL_callmeta"),a._luaL_len=f("luaL_len"),a._luaL_tolstring=f("luaL_tolstring"),a._luaL_getsubtable=f("luaL_getsubtable"),a._luaL_requiref=f("luaL_requiref"),a._luaL_addgsub=f("luaL_addgsub"),a._luaL_gsub=f("luaL_gsub"),a._luaL_newstate=f("luaL_newstate"),a._lua_newstate=f("lua_newstate"),a._free=f("free"),a._realloc=f("realloc");var Bn=a._fflush=f("fflush");a._luaL_checkversion_=f("luaL_checkversion_"),a._luaopen_base=f("luaopen_base"),a._luaopen_coroutine=f("luaopen_coroutine"),a._lua_newthread=f("lua_newthread"),a._lua_yieldk=f("lua_yieldk"),a._lua_isyieldable=f("lua_isyieldable"),a._lua_resetthread=f("lua_resetthread"),a._lua_resume=f("lua_resume"),a._luaopen_debug=f("luaopen_debug"),a._lua_gethookmask=f("lua_gethookmask"),a._lua_gethook=f("lua_gethook"),a._lua_gethookcount=f("lua_gethookcount"),a._lua_getlocal=f("lua_getlocal"),a._lua_sethook=f("lua_sethook"),a._lua_setlocal=f("lua_setlocal"),a._lua_setcstacklimit=f("lua_setcstacklimit");var Sr=a._malloc=f("malloc");a._luaL_openlibs=f("luaL_openlibs"),a._luaopen_package=f("luaopen_package"),a._luaopen_table=f("luaopen_table"),a._luaopen_io=f("luaopen_io"),a._luaopen_os=f("luaopen_os"),a._luaopen_string=f("luaopen_string"),a._luaopen_math=f("luaopen_math"),a._luaopen_utf8=f("luaopen_utf8"),a._lua_close=f("lua_close");var Ar=f("setThrew"),Vn=()=>(Vn=ge.emscripten_stack_init)(),Qt=()=>(Qt=ge.emscripten_stack_get_end)(),zn=f("stackSave"),$n=f("stackRestore"),jn=f("stackAlloc");function Or(e,t,r){var s=zn();try{Kt(e)(t,r)}catch(i){if($n(s),i!==i+0)throw i;Ar(1,0)}}a.ENV=_t,a.ccall=(e,t,r,s)=>{var i={string:k=>{var F=0;if(k!=null&&k!==0){F=ze(k)+1;var L=jn(F);gt(k,L,F),F=L}return F},array:k=>{var F=jn(k.length);return Nn(k,F),F}};e=xr(e);var c=[],h=0;if(v(t!=="array",'Return type should not be "array".'),s)for(var y=0;y<s.length;y++){var I=i[r[y]];I?(h===0&&(h=zn()),c[y]=I(s[y])):c[y]=s[y]}return r=e.apply(null,c),r=(function(k){return h!==0&&$n(h),t==="string"?ue(k):t==="boolean"?!!k:k})(r)},a.addFunction=(e,t)=>{if(v(typeof e<"u"),!Ae){Ae=new WeakMap;var r=te.length;if(Ae)for(var s=0;s<0+r;s++){var i=Kt(s);i&&Ae.set(i,s)}}if(r=Ae.get(e)||0)return r;if(Xt.length)r=Xt.pop();else{try{te.grow(1)}catch(y){throw y instanceof RangeError?"Unable to grow wasm table. Set ALLOW_TABLE_GROWTH.":y}r=te.length-1}try{s=r,te.set(s,e),Se[s]=te.get(s)}catch(y){if(!(y instanceof TypeError))throw y;if(v(typeof t<"u","Missing signature argument to addFunction: "+e),typeof WebAssembly.Function=="function"){s=WebAssembly.Function,i={i:"i32",j:"i64",f:"f32",d:"f64",e:"externref",p:"i32"};for(var c={parameters:[],results:t[0]=="v"?[]:[i[t[0]]]},h=1;h<t.length;++h)v(t[h]in i,"invalid signature char: "+t[h]),c.parameters.push(i[t[h]]);t=new s(c,e)}else{for(s=[1],i=t.slice(0,1),t=t.slice(1),c={i:127,p:127,j:126,f:125,d:124,e:111},s.push(96),h=t.length,v(16384>h),128>h?s.push(h):s.push(h%128|128,h>>7),h=0;h<t.length;++h)v(t[h]in c,"invalid signature char: "+t[h]),s.push(c[t[h]]);i=="v"?s.push(0):s.push(1,c[i]),t=[0,97,115,109,1,0,0,0,1],i=s.length,v(16384>i),128>i?t.push(i):t.push(i%128|128,i>>7),t.push.apply(t,s),t.push(2,7,1,1,101,1,102,0,0,7,5,1,1,102,0,0),t=new WebAssembly.Module(new Uint8Array(t)),t=new WebAssembly.Instance(t,{e:{f:e}}).exports.f}s=r,te.set(s,t),Se[s]=te.get(s)}return Ae.set(e,r),r},a.removeFunction=e=>{Ae.delete(Kt(e)),te.set(e,null),Se[e]=te.get(e),Xt.push(e)},a.setValue=function(e,t,r="i8"){switch(r.endsWith("*")&&(r="*"),r){case"i1":J[e>>0]=t;break;case"i8":J[e>>0]=t;break;case"i16":Ne[e>>1]=t;break;case"i32":E[e>>2]=t;break;case"i64":ct[e>>3]=BigInt(t);break;case"float":Ot[e>>2]=t;break;case"double":Mt[e>>3]=t;break;case"*":j[e>>2]=t;break;default:H(`invalid type for setValue: ${r}`)}},a.getValue=function(e,t="i8"){switch(t.endsWith("*")&&(t="*"),t){case"i1":return J[e>>0];case"i8":return J[e>>0];case"i16":return Ne[e>>1];case"i32":return E[e>>2];case"i64":return ct[e>>3];case"float":return Ot[e>>2];case"double":return Mt[e>>3];case"*":return j[e>>2];default:H(`invalid type for getValue: ${t}`)}},a.stringToUTF8=gt,a.lengthBytesUTF8=ze,a.stringToNewUTF8=Yt,a.FS=o,"writeI53ToI64 writeI53ToI64Clamped writeI53ToI64Signaling writeI53ToU64Clamped writeI53ToU64Signaling readI53FromI64 readI53FromU64 convertI32PairToI53 convertI32PairToI53Checked convertU32PairToI53 inetPton4 inetNtop4 inetPton6 inetNtop6 readSockaddr writeSockaddr getHostByName getCallstack emscriptenLog convertPCtoSourceLocation readEmAsmArgs jstoi_q jstoi_s listenOnce autoResumeAudioContext getDynCaller dynCall handleException runtimeKeepalivePush runtimeKeepalivePop callUserCallback maybeExit asmjsMangle handleAllocatorInit HandleAllocator getNativeTypeSize STACK_SIZE STACK_ALIGN POINTER_SIZE ASSERTIONS cwrap reallyNegative unSign strLen reSign formatString intArrayToString AsciiToString UTF16ToString stringToUTF16 lengthBytesUTF16 UTF32ToString stringToUTF32 lengthBytesUTF32 registerKeyEventCallback maybeCStringToJsString findEventTarget findCanvasEventTarget getBoundingClientRect fillMouseEventData registerMouseEventCallback registerWheelEventCallback registerUiEventCallback registerFocusEventCallback fillDeviceOrientationEventData registerDeviceOrientationEventCallback fillDeviceMotionEventData registerDeviceMotionEventCallback screenOrientation fillOrientationChangeEventData registerOrientationChangeEventCallback fillFullscreenChangeEventData registerFullscreenChangeEventCallback JSEvents_requestFullscreen JSEvents_resizeCanvasForFullscreen registerRestoreOldStyle hideEverythingExceptGivenElement restoreHiddenElements setLetterbox softFullscreenResizeWebGLRenderTarget doRequestFullscreen fillPointerlockChangeEventData registerPointerlockChangeEventCallback registerPointerlockErrorEventCallback requestPointerLock fillVisibilityChangeEventData registerVisibilityChangeEventCallback registerTouchEventCallback fillGamepadEventData registerGamepadEventCallback registerBeforeUnloadEventCallback fillBatteryEventData battery registerBatteryEventCallback setCanvasElementSize getCanvasElementSize jsStackTrace stackTrace checkWasiClock wasiRightsToMuslOFlags wasiOFlagsToMuslOFlags createDyncallWrapper safeSetTimeout setImmediateWrapped clearImmediateWrapped polyfillSetImmediate getPromise makePromise idsToPromises makePromiseCallback setMainLoop getSocketFromFD getSocketAddress FS_unlink FS_mkdirTree _setNetworkCallback".split(" ").forEach(function(e){typeof globalThis>"u"||Object.getOwnPropertyDescriptor(globalThis,e)||Object.defineProperty(globalThis,e,{configurable:!0,get(){var t=`\`${e}\` is a library symbol and not included by default; add it to your library.js __deps or to DEFAULT_LIBRARY_FUNCS_TO_INCLUDE on the command line`,r=e;r.startsWith("_")||(r="$"+e),t+=` (e.g. -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE='${r}')`,pn(e)&&(t+=". Alternatively, forcing filesystem support (-sFORCE_FILESYSTEM) can export this for you"),Be(t)}}),_n(e)}),"run addOnPreRun addOnInit addOnPreMain addOnExit addOnPostRun addRunDependency removeRunDependency FS_createFolder FS_createPath FS_createLazyFile FS_createLink FS_createDevice FS_readFile out err callMain abort wasmMemory wasmExports stackAlloc stackSave stackRestore getTempRet0 setTempRet0 writeStackCookie checkStackCookie MAX_INT53 MIN_INT53 bigintToI53Checked ptrToString zeroMemory exitJS getHeapMax growMemory MONTH_DAYS_REGULAR MONTH_DAYS_LEAP MONTH_DAYS_REGULAR_CUMULATIVE MONTH_DAYS_LEAP_CUMULATIVE isLeapYear ydayFromDate arraySum addDays ERRNO_CODES ERRNO_MESSAGES setErrNo DNS Protocols Sockets initRandomFill randomFill timers warnOnce UNWIND_CACHE readEmAsmArgsArray getExecutableName keepRuntimeAlive asyncLoad alignMemory mmapAlloc wasmTable noExitRuntime getCFunc uleb128Encode sigToWasmTypes generateFuncType convertJsFunctionToWasm freeTableIndexes functionsInTableMap getEmptyTableSlot updateTableMap getFunctionAddress PATH PATH_FS UTF8Decoder UTF8ArrayToString UTF8ToString stringToUTF8Array intArrayFromString stringToAscii UTF16Decoder stringToUTF8OnStack writeArrayToMemory JSEvents specialHTMLTargets currentFullscreenStrategy restoreOldWindowedStyle demangle demangleAll ExitStatus getEnvStrings doReadv doWritev promiseMap Browser wget SYSCALLS preloadPlugins FS_createPreloadedFile FS_modeStringToFlags FS_getMode FS_stdin_getChar_buffer FS_stdin_getChar FS_createDataFile MEMFS TTY PIPEFS SOCKFS".split(" ").forEach(_n);var bt;Je=function e(){bt||Wn(),bt||(Je=e)};function Wn(){if(!(0<Xe)){Vn();var e=Qt();if(v((e&3)==0),e==0&&(e+=4),j[e>>2]=34821223,j[e+4>>2]=2310721022,j[0]=1668509029,a.preRun)for(typeof a.preRun=="function"&&(a.preRun=[a.preRun]);a.preRun.length;)e=a.preRun.shift(),Ft.unshift(e);for(;0<Ft.length;)Ft.shift()(a);if(!(0<Xe)){if(!bt&&(bt=!0,a.calledRun=!0,!Ke)){for(v(!Dt),Dt=!0,Rt(),a.noFSInit||o.R.Y||o.R(),o.ta=!1;0<It.length;)It.shift()(a);for(l(a),v(!a._main,'compiled without a main, but one is present. if you added it from JS, use Module["onRuntimeInitialized"]'),Rt();0<un.length;)un.shift()(a)}Rt()}}}function Mr(){var e=Ce,t=q,r=!1;Ce=q=()=>{r=!0};try{Bn(0),["stdout","stderr"].forEach(function(s){(s=Rn("/dev/"+s))&&(s=Vt[s.object.rdev])&&s.output&&s.output.length&&(r=!0)})}catch{}Ce=e,q=t,r&&Be("stdio streams had content in them that was not flushed. you should set EXIT_RUNTIME to 1 (see the Emscripten FAQ), or make sure to emit a newline when you printf etc.")}return Wn(),n.ready})})();class lt{static async initialize(n,a,l){let u=await ur({wasmIdleIo:l?.io,wasmIdleBinary:await l?.binary,locateFile:(p,w)=>n||w+p,preRun:p=>{typeof a=="object"&&Object.entries(a).forEach(([w,S])=>p.ENV[w]=S)}});return new lt(u)}constructor(n){this.referenceTracker=new WeakMap,this.referenceMap=new Map,this.availableReferences=[],this.module=n,this.luaL_checkversion_=this.cwrap("luaL_checkversion_",null,["number","number","number"]),this.luaL_getmetafield=this.cwrap("luaL_getmetafield","number",["number","number","string"]),this.luaL_callmeta=this.cwrap("luaL_callmeta","number",["number","number","string"]),this.luaL_tolstring=this.cwrap("luaL_tolstring","string",["number","number","number"]),this.luaL_argerror=this.cwrap("luaL_argerror","number",["number","number","string"]),this.luaL_typeerror=this.cwrap("luaL_typeerror","number",["number","number","string"]),this.luaL_checklstring=this.cwrap("luaL_checklstring","string",["number","number","number"]),this.luaL_optlstring=this.cwrap("luaL_optlstring","string",["number","number","string","number"]),this.luaL_checknumber=this.cwrap("luaL_checknumber","number",["number","number"]),this.luaL_optnumber=this.cwrap("luaL_optnumber","number",["number","number","number"]),this.luaL_checkinteger=this.cwrap("luaL_checkinteger","number",["number","number"]),this.luaL_optinteger=this.cwrap("luaL_optinteger","number",["number","number","number"]),this.luaL_checkstack=this.cwrap("luaL_checkstack",null,["number","number","string"]),this.luaL_checktype=this.cwrap("luaL_checktype",null,["number","number","number"]),this.luaL_checkany=this.cwrap("luaL_checkany",null,["number","number"]),this.luaL_newmetatable=this.cwrap("luaL_newmetatable","number",["number","string"]),this.luaL_setmetatable=this.cwrap("luaL_setmetatable",null,["number","string"]),this.luaL_testudata=this.cwrap("luaL_testudata","number",["number","number","string"]),this.luaL_checkudata=this.cwrap("luaL_checkudata","number",["number","number","string"]),this.luaL_where=this.cwrap("luaL_where",null,["number","number"]),this.luaL_fileresult=this.cwrap("luaL_fileresult","number",["number","number","string"]),this.luaL_execresult=this.cwrap("luaL_execresult","number",["number","number"]),this.luaL_ref=this.cwrap("luaL_ref","number",["number","number"]),this.luaL_unref=this.cwrap("luaL_unref",null,["number","number","number"]),this.luaL_loadfilex=this.cwrap("luaL_loadfilex","number",["number","string","string"]),this.luaL_loadbufferx=this.cwrap("luaL_loadbufferx","number",["number","string|number","number","string|number","string"]),this.luaL_loadstring=this.cwrap("luaL_loadstring","number",["number","string"]),this.luaL_newstate=this.cwrap("luaL_newstate","number",[]),this.luaL_len=this.cwrap("luaL_len","number",["number","number"]),this.luaL_addgsub=this.cwrap("luaL_addgsub",null,["number","string","string","string"]),this.luaL_gsub=this.cwrap("luaL_gsub","string",["number","string","string","string"]),this.luaL_setfuncs=this.cwrap("luaL_setfuncs",null,["number","number","number"]),this.luaL_getsubtable=this.cwrap("luaL_getsubtable","number",["number","number","string"]),this.luaL_traceback=this.cwrap("luaL_traceback",null,["number","number","string","number"]),this.luaL_requiref=this.cwrap("luaL_requiref",null,["number","string","number","number"]),this.luaL_buffinit=this.cwrap("luaL_buffinit",null,["number","number"]),this.luaL_prepbuffsize=this.cwrap("luaL_prepbuffsize","string",["number","number"]),this.luaL_addlstring=this.cwrap("luaL_addlstring",null,["number","string","number"]),this.luaL_addstring=this.cwrap("luaL_addstring",null,["number","string"]),this.luaL_addvalue=this.cwrap("luaL_addvalue",null,["number"]),this.luaL_pushresult=this.cwrap("luaL_pushresult",null,["number"]),this.luaL_pushresultsize=this.cwrap("luaL_pushresultsize",null,["number","number"]),this.luaL_buffinitsize=this.cwrap("luaL_buffinitsize","string",["number","number","number"]),this.lua_newstate=this.cwrap("lua_newstate","number",["number","number"]),this.lua_close=this.cwrap("lua_close",null,["number"]),this.lua_newthread=this.cwrap("lua_newthread","number",["number"]),this.lua_resetthread=this.cwrap("lua_resetthread","number",["number"]),this.lua_atpanic=this.cwrap("lua_atpanic","number",["number","number"]),this.lua_version=this.cwrap("lua_version","number",["number"]),this.lua_absindex=this.cwrap("lua_absindex","number",["number","number"]),this.lua_gettop=this.cwrap("lua_gettop","number",["number"]),this.lua_settop=this.cwrap("lua_settop",null,["number","number"]),this.lua_pushvalue=this.cwrap("lua_pushvalue",null,["number","number"]),this.lua_rotate=this.cwrap("lua_rotate",null,["number","number","number"]),this.lua_copy=this.cwrap("lua_copy",null,["number","number","number"]),this.lua_checkstack=this.cwrap("lua_checkstack","number",["number","number"]),this.lua_xmove=this.cwrap("lua_xmove",null,["number","number","number"]),this.lua_isnumber=this.cwrap("lua_isnumber","number",["number","number"]),this.lua_isstring=this.cwrap("lua_isstring","number",["number","number"]),this.lua_iscfunction=this.cwrap("lua_iscfunction","number",["number","number"]),this.lua_isinteger=this.cwrap("lua_isinteger","number",["number","number"]),this.lua_isuserdata=this.cwrap("lua_isuserdata","number",["number","number"]),this.lua_type=this.cwrap("lua_type","number",["number","number"]),this.lua_typename=this.cwrap("lua_typename","string",["number","number"]),this.lua_tonumberx=this.cwrap("lua_tonumberx","number",["number","number","number"]),this.lua_tointegerx=this.cwrap("lua_tointegerx","number",["number","number","number"]),this.lua_toboolean=this.cwrap("lua_toboolean","number",["number","number"]),this.lua_tolstring=this.cwrap("lua_tolstring","string",["number","number","number"]),this.lua_rawlen=this.cwrap("lua_rawlen","number",["number","number"]),this.lua_tocfunction=this.cwrap("lua_tocfunction","number",["number","number"]),this.lua_touserdata=this.cwrap("lua_touserdata","number",["number","number"]),this.lua_tothread=this.cwrap("lua_tothread","number",["number","number"]),this.lua_topointer=this.cwrap("lua_topointer","number",["number","number"]),this.lua_arith=this.cwrap("lua_arith",null,["number","number"]),this.lua_rawequal=this.cwrap("lua_rawequal","number",["number","number","number"]),this.lua_compare=this.cwrap("lua_compare","number",["number","number","number","number"]),this.lua_pushnil=this.cwrap("lua_pushnil",null,["number"]),this.lua_pushnumber=this.cwrap("lua_pushnumber",null,["number","number"]),this.lua_pushinteger=this.cwrap("lua_pushinteger",null,["number","number"]),this.lua_pushlstring=this.cwrap("lua_pushlstring","string",["number","string|number","number"]),this.lua_pushstring=this.cwrap("lua_pushstring","string",["number","string|number"]),this.lua_pushcclosure=this.cwrap("lua_pushcclosure",null,["number","number","number"]),this.lua_pushboolean=this.cwrap("lua_pushboolean",null,["number","number"]),this.lua_pushlightuserdata=this.cwrap("lua_pushlightuserdata",null,["number","number"]),this.lua_pushthread=this.cwrap("lua_pushthread","number",["number"]),this.lua_getglobal=this.cwrap("lua_getglobal","number",["number","string"]),this.lua_gettable=this.cwrap("lua_gettable","number",["number","number"]),this.lua_getfield=this.cwrap("lua_getfield","number",["number","number","string"]),this.lua_geti=this.cwrap("lua_geti","number",["number","number","number"]),this.lua_rawget=this.cwrap("lua_rawget","number",["number","number"]),this.lua_rawgeti=this.cwrap("lua_rawgeti","number",["number","number","number"]),this.lua_rawgetp=this.cwrap("lua_rawgetp","number",["number","number","number"]),this.lua_createtable=this.cwrap("lua_createtable",null,["number","number","number"]),this.lua_newuserdatauv=this.cwrap("lua_newuserdatauv","number",["number","number","number"]),this.lua_getmetatable=this.cwrap("lua_getmetatable","number",["number","number"]),this.lua_getiuservalue=this.cwrap("lua_getiuservalue","number",["number","number","number"]),this.lua_setglobal=this.cwrap("lua_setglobal",null,["number","string"]),this.lua_settable=this.cwrap("lua_settable",null,["number","number"]),this.lua_setfield=this.cwrap("lua_setfield",null,["number","number","string"]),this.lua_seti=this.cwrap("lua_seti",null,["number","number","number"]),this.lua_rawset=this.cwrap("lua_rawset",null,["number","number"]),this.lua_rawseti=this.cwrap("lua_rawseti",null,["number","number","number"]),this.lua_rawsetp=this.cwrap("lua_rawsetp",null,["number","number","number"]),this.lua_setmetatable=this.cwrap("lua_setmetatable","number",["number","number"]),this.lua_setiuservalue=this.cwrap("lua_setiuservalue","number",["number","number","number"]),this.lua_callk=this.cwrap("lua_callk",null,["number","number","number","number","number"]),this.lua_pcallk=this.cwrap("lua_pcallk","number",["number","number","number","number","number","number"]),this.lua_load=this.cwrap("lua_load","number",["number","number","number","string","string"]),this.lua_dump=this.cwrap("lua_dump","number",["number","number","number","number"]),this.lua_yieldk=this.cwrap("lua_yieldk","number",["number","number","number","number"]),this.lua_resume=this.cwrap("lua_resume","number",["number","number","number","number"]),this.lua_status=this.cwrap("lua_status","number",["number"]),this.lua_isyieldable=this.cwrap("lua_isyieldable","number",["number"]),this.lua_setwarnf=this.cwrap("lua_setwarnf",null,["number","number","number"]),this.lua_warning=this.cwrap("lua_warning",null,["number","string","number"]),this.lua_error=this.cwrap("lua_error","number",["number"]),this.lua_next=this.cwrap("lua_next","number",["number","number"]),this.lua_concat=this.cwrap("lua_concat",null,["number","number"]),this.lua_len=this.cwrap("lua_len",null,["number","number"]),this.lua_stringtonumber=this.cwrap("lua_stringtonumber","number",["number","string"]),this.lua_getallocf=this.cwrap("lua_getallocf","number",["number","number"]),this.lua_setallocf=this.cwrap("lua_setallocf",null,["number","number","number"]),this.lua_toclose=this.cwrap("lua_toclose",null,["number","number"]),this.lua_closeslot=this.cwrap("lua_closeslot",null,["number","number"]),this.lua_getstack=this.cwrap("lua_getstack","number",["number","number","number"]),this.lua_getinfo=this.cwrap("lua_getinfo","number",["number","string","number"]),this.lua_getlocal=this.cwrap("lua_getlocal","string",["number","number","number"]),this.lua_setlocal=this.cwrap("lua_setlocal","string",["number","number","number"]),this.lua_getupvalue=this.cwrap("lua_getupvalue","string",["number","number","number"]),this.lua_setupvalue=this.cwrap("lua_setupvalue","string",["number","number","number"]),this.lua_upvalueid=this.cwrap("lua_upvalueid","number",["number","number","number"]),this.lua_upvaluejoin=this.cwrap("lua_upvaluejoin",null,["number","number","number","number","number"]),this.lua_sethook=this.cwrap("lua_sethook",null,["number","number","number","number"]),this.lua_gethook=this.cwrap("lua_gethook","number",["number"]),this.lua_gethookmask=this.cwrap("lua_gethookmask","number",["number"]),this.lua_gethookcount=this.cwrap("lua_gethookcount","number",["number"]),this.lua_setcstacklimit=this.cwrap("lua_setcstacklimit","number",["number","number"]),this.luaopen_base=this.cwrap("luaopen_base","number",["number"]),this.luaopen_coroutine=this.cwrap("luaopen_coroutine","number",["number"]),this.luaopen_table=this.cwrap("luaopen_table","number",["number"]),this.luaopen_io=this.cwrap("luaopen_io","number",["number"]),this.luaopen_os=this.cwrap("luaopen_os","number",["number"]),this.luaopen_string=this.cwrap("luaopen_string","number",["number"]),this.luaopen_utf8=this.cwrap("luaopen_utf8","number",["number"]),this.luaopen_math=this.cwrap("luaopen_math","number",["number"]),this.luaopen_debug=this.cwrap("luaopen_debug","number",["number"]),this.luaopen_package=this.cwrap("luaopen_package","number",["number"]),this.luaL_openlibs=this.cwrap("luaL_openlibs",null,["number"])}lua_remove(n,a){this.lua_rotate(n,a,-1),this.lua_pop(n,1)}lua_pop(n,a){this.lua_settop(n,-a-1)}luaL_getmetatable(n,a){return this.lua_getfield(n,B,a)}lua_yield(n,a){return this.lua_yieldk(n,a,0,null)}lua_upvalueindex(n){return B-n}ref(n){let a=this.referenceTracker.get(n);if(a)return a.refCount++,a.index;let l=this.availableReferences.pop(),u=l===void 0?this.referenceMap.size+1:l;return this.referenceMap.set(u,n),this.referenceTracker.set(n,{refCount:1,index:u}),this.lastRefIndex=u,u}unref(n){let a=this.referenceMap.get(n);if(a===void 0)return;let l=this.referenceTracker.get(a);if(l===void 0){this.referenceTracker.delete(a),this.availableReferences.push(n);return}l.refCount--,l.refCount<=0&&(this.referenceTracker.delete(a),this.referenceMap.delete(n),this.availableReferences.push(n))}getRef(n){return this.referenceMap.get(n)}getLastRefIndex(){return this.lastRefIndex}printRefs(){for(let[n,a]of this.referenceMap.entries())console.log(n,a)}cwrap(n,a,l){return l.some(p=>p==="string|number")?(...p)=>{let w=[],S=l.map((T,C)=>{var P;if(T==="string|number"){if(typeof p[C]=="number")return"number";if(((P=p[C])===null||P===void 0?void 0:P.length)>1024){let U=this.module.stringToNewUTF8(p[C]);return p[C]=U,w.push(U),"number"}else return"string"}return T});try{return this.module.ccall(n,a,S,p)}finally{for(let T of w)this.module._free(T)}}:(...p)=>this.module.ccall(n,a,l,p)}}var cr="1.16.0";class dr{constructor(n,a,l){var u;n===void 0&&(typeof window=="object"&&typeof window.document<"u"||typeof self=="object"&&((u=self?.constructor)===null||u===void 0?void 0:u.name)==="DedicatedWorkerGlobalScope")&&(n=`https://unpkg.com/wasmoon@${cr}/dist/glue.wasm`),this.luaWasmPromise=lt.initialize(n,a,l)}async mountFile(n,a){this.mountFileSync(await this.getLuaModule(),n,a)}mountFileSync(n,a,l){let u=a.lastIndexOf("/"),p=a.substring(u+1),w=a.substring(0,a.length-p.length-1);if(w.length>0){let S=w.split("/").reverse(),T="";for(;S.length;){let C=S.pop();if(!C)continue;let P=`${T}/${C}`;try{n.module.FS.mkdir(P)}catch{}T=P}}n.module.FS.writeFile(a,l)}async createEngine(n={}){return new qe(await this.getLuaModule(),n)}async getLuaModule(){return this.luaWasmPromise}}d.Decoration=G,d.LUAI_MAXSTACK=V,d.LUA_MULTRET=O,d.LUA_REGISTRYINDEX=B,d.LuaEngine=qe,d.LuaFactory=dr,d.LuaGlobal=Oe,d.LuaMultiReturn=le,d.LuaRawResult=Me,d.LuaThread=se,d.LuaTimeoutError=z,d.LuaTypeExtension=K,d.LuaWasm=lt,d.PointerSize=b,d.decorate=we,d.decorateFunction=ve,d.decorateProxy=We,d.decorateUserdata=He}))});var nr=Nr(Jn(),1),Et=WebAssembly,tn=typeof Et.Suspending=="function"&&typeof Et.promising=="function";function Zn(d){return new WebAssembly.Module(Uint8Array.from(atob(d),_=>_.charCodeAt(0)))}var Qn,er,rt=class{constructor(_){this.provider=_}provider;bytes=new Uint8Array;cursor=0;eof=!1;accept(_){_===null?this.eof=!0:(this.bytes=new TextEncoder().encode(_),this.cursor=0)}ready(_=!0){for(;!this.eof&&this.cursor===this.bytes.length;){let b=this.provider?.()??null;if(typeof b=="object"&&b!==null){if(!_)throw Promise.resolve(b).catch(()=>{}),new Error("Asynchronous Lua stdin requires JSPI.");return Promise.resolve(b).then(O=>(this.accept(O),this.ready()))}this.accept(b)}}take(_){let b=this.bytes.subarray(this.cursor,this.cursor+_);return this.cursor+=b.length,b}};function rr(d){return{link(_,b){er??=Zn("AGFzbQEAAAABFwVgAn9/AGABfwBgAAF/YAAAYAN/f38AAjkEBGhvc3QHcmVzb2x2ZQABBGhvc3QEc2F2ZQACBGhvc3QHcmVzdG9yZQABBGhvc3QGY2F1Z2h0AAMDAwIDBAQEAXAAAQ0DAQADBx0DBmNhbGxlZQEAB2xvbmdqbXAABAZpbnZva2UABQouAgQACAALJwEBfxABIQMGQCAAEAAgASACQQARAAAHACADEAIQAxkgAxACCQALCw==");let O=new WebAssembly.Instance(er,{host:{resolve(z){O.exports.callee.set(0,b().__indirect_function_table.get(z))},save:()=>b().stackSave(),restore:z=>b().stackRestore(z),caught:()=>b().setThrew(1,0)}});_.invoke_vii=O.exports.invoke,_._emscripten_throw_longjmp=O.exports.longjmp;let V=_.fd_read;Qn??=Zn("AGFzbQEAAAABDgJgBH9/f38Bf2ABfwF/AikDAmlvC2ludGVyYWN0aXZlAAECaW8Ec3luYwAAAmlvB3N1c3BlbmQAAAMCAQAHCwEHZmRfcmVhZAADCiABHgAgABAABH8gACABIAIgAxACBSAAIAEgAiADEAELCw==");let B=new Et.Suspending(async(z,G,we,ae)=>{let le=new DataView(b().memory.buffer);for(let _e=0;_e<we>>>0;_e++)if(le.getUint32((G>>>0)+_e*8+4,!0)){await d(z).ready();break}return V(z,G,we,ae)});_.fd_read=new WebAssembly.Instance(Qn,{io:{interactive:z=>+!!d(z),sync:V,suspend:B}}).exports.fd_read},bindResume(_){let b=Et.promising(_);return async(O,V)=>{let B=O.lua.module,z=B._malloc(4);try{return{result:await b(O.address,0,V,z),resultCount:B.getValue(z,"i32")}}finally{B._free(z)}}}}}var kt=new Map;function Xr(){return/\/src\/wasmoon\.ts(?:$|\?)/u.test(import.meta.url)?new URL("../dist/glue.wasm",import.meta.url).href:new URL("./glue.wasm",import.meta.url).href}function ar(d){return d&&d.trim()?d.trim():Xr()}var tr;async function Jr(){let d=new URL("./glue.wasm.gz",import.meta.url);d.searchParams.set("v","95f3f19ddb740125883bc41d5ec670cd0828e7b58c8bdad385323cbff497b55c".slice(0,16));let _=await fetch(d);if(_.status===404||_.status===410||_.headers.get("content-type")?.includes("text/html"))return;if(!_.ok)throw new Error("Unable to fetch Lua Wasm: "+_.status);let b=new Uint8Array(await _.arrayBuffer()),O=b[0]===31&&b[1]===139?new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()):b,V=new Uint8Array(await crypto.subtle.digest("SHA-256",O));if(Array.from(V,B=>B.toString(16).padStart(2,"0")).join("")!=="95f3f19ddb740125883bc41d5ec670cd0828e7b58c8bdad385323cbff497b55c")throw new Error("Bundled Lua Wasm digest mismatch.");return O}function nn(d,_){let b=nr.LuaFactory,O=!d&&/^https?:/u.test(import.meta.url)?tr??=Jr().catch(V=>{throw tr=void 0,V}):void 0;return new b(ar(d),void 0,{io:_,binary:O})}async function rn(d){let _=ar(d),b=kt.get(_);b||(b=nn(d),kt.set(_,b));try{await b.getLuaModule()}catch(O){throw kt.get(_)===b&&kt.delete(_),O}return b}var sr=`--
-- MobDebug -- Lua remote debugger
-- Copyright 2011-23 Paul Kulchenko
-- Based on RemDebug 1.0 Copyright Kepler Project 2005
--

-- use loaded modules or load explicitly on those systems that require that
local require = require
local io = io or require "io"
local table = table or require "table"
local string = string or require "string"
local coroutine = coroutine or require "coroutine"
local debug = require "debug"
-- protect require "os" as it may fail on embedded systems without os module
local os = os or (function(module)
  local ok, res = pcall(require, module)
  return ok and res or nil
end)("os")

local mobdebug = {
  _NAME = "mobdebug",
  _VERSION = "0.805",
  _COPYRIGHT = "Paul Kulchenko",
  _DESCRIPTION = "Mobile Remote Debugger for the Lua programming language",
  port = os and os.getenv and tonumber((os.getenv("MOBDEBUG_PORT"))) or 8172,
  checkcount = 200,
  yieldtimeout = 0.02, -- yield timeout (s)
  connecttimeout = 2, -- connect timeout (s)
}

local HOOKMASK = "lcr"
local error = error
local getfenv = getfenv
local setfenv = setfenv
local loadstring = loadstring or load -- "load" replaced "loadstring" in Lua 5.2
local pairs = pairs
local setmetatable = setmetatable
local tonumber = tonumber
local unpack = table.unpack or unpack
local rawget = rawget
local gsub, sub, find = string.gsub, string.sub, string.find

-- if strict.lua is used, then need to avoid referencing some global
-- variables, as they can be undefined;
-- use rawget to avoid complaints from strict.lua at run-time.
-- it's safe to do the initialization here as all these variables
-- should get defined values (if any) before the debugging starts.
-- there is also global 'wx' variable, which is checked as part of
-- the debug loop as 'wx' can be loaded at any time during debugging.
local genv = _G or _ENV
local jit = rawget(genv, "jit")
local MOAICoroutine = rawget(genv, "MOAICoroutine")

-- ngx_lua/Openresty requires special handling as its coroutine.*
-- methods use a different mechanism that doesn't allow resume calls
-- from debug hook handlers.
-- Instead, the "original" coroutine.* methods are used.
-- \`rawget\` needs to be used to protect against \`strict\` checks
local ngx = rawget(genv, "ngx")
if not ngx then
  -- "older" versions of ngx_lua (0.10.x at least) hide ngx table in metatable,
  -- so need to use that
  local metagindex = getmetatable(genv) and getmetatable(genv).__index
  ngx = type(metagindex) == "table" and metagindex.rawget and metagindex:rawget("ngx") or nil
end
local corocreate = ngx and coroutine._create or coroutine.create
local cororesume = ngx and coroutine._resume or coroutine.resume
local coroyield = ngx and coroutine._yield or coroutine.yield
local corostatus = ngx and coroutine._status or coroutine.status
local corowrap = coroutine.wrap

if not setfenv then -- Lua 5.2+
  -- based on http://lua-users.org/lists/lua-l/2010-06/msg00314.html
  -- this assumes f is a function
  local function findenv(f)
    if not debug.getupvalue then return nil end
    local level = 1
    repeat
      local name, value = debug.getupvalue(f, level)
      if name == '_ENV' then return level, value end
      level = level + 1
    until name == nil
    return nil end
  getfenv = function (f) return(select(2, findenv(f)) or _G) end
  setfenv = function (f, t)
    local level = findenv(f)
    if level then debug.setupvalue(f, level, t) end
    return f end
end

-- check for OS and convert file names to lower case on windows
-- (its file system is case insensitive, but case preserving), as setting a
-- breakpoint on x:\\Foo.lua will not work if the file was loaded as X:\\foo.lua.
-- OSX and Windows behave the same way (case insensitive, but case preserving).
-- OSX can be configured to be case-sensitive, so check for that. This doesn't
-- handle the case of different partitions having different case-sensitivity.
local win = os and os.getenv and (os.getenv('WINDIR') or (os.getenv('OS') or ''):match('[Ww]indows')) and true or false
local mac = not win and (os and os.getenv and os.getenv('DYLD_LIBRARY_PATH') or not io.open("/proc")) and true or false
local iscasepreserving = win or (mac and io.open('/library') ~= nil)

-- turn jit off based on Mike Pall's comment in this discussion:
-- http://www.freelists.org/post/luajit/Debug-hooks-and-JIT,2
-- "You need to turn it off at the start if you plan to receive
-- reliable hook calls at any later point in time."
if jit and jit.off then jit.off() end

local socket = require "socket"
local coro_debugger
local coro_debugee
local coroutines = {}; setmetatable(coroutines, {__mode = "k"}) -- "weak" keys
local events = { BREAK = 1, WATCH = 2, RESTART = 3, STACK = 4 }
local breakpoints = {}
local watches = {}
local lastsource
local lastfile
local watchescnt = 0
local abort -- default value is nil; this is used in start/loop distinction
local seen_hook = false
local checkcount = 0
local step_into = false
local step_over = false
local step_level = 0
local stack_level = 0
local SAFEWS = "\\012" -- "safe" whitespace value
local server
local buf
local outputs = {}
local iobase = {print = print}
local basedir = ""
local deferror = "execution aborted at default debugee"
local debugee = function ()
  local a = 1
  for _ = 1, 10 do a = a + 1 end
  error(deferror)
end
local function q(s) return string.gsub(s, '([%(%)%.%%%+%-%*%?%[%^%$%]])','%%%1') end

local serpent = (function() ---- include Serpent module for serialization
local n, v = "serpent", "0.302" -- (C) 2012-18 Paul Kulchenko; MIT License
local c, d = "Paul Kulchenko", "Lua serializer and pretty printer"
local snum = {[tostring(1/0)]='1/0 --[[math.huge]]',[tostring(-1/0)]='-1/0 --[[-math.huge]]',[tostring(0/0)]='0/0'}
local badtype = {thread = true, userdata = true, cdata = true}
local getmetatable = debug and debug.getmetatable or getmetatable
local pairs = function(t) return next, t end -- avoid using __pairs in Lua 5.2+
local keyword, globals, G = {}, {}, (_G or _ENV)
for _,k in ipairs({'and', 'break', 'do', 'else', 'elseif', 'end', 'false',
  'for', 'function', 'goto', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat',
  'return', 'then', 'true', 'until', 'while'}) do keyword[k] = true end
for k,v in pairs(G) do globals[v] = k end -- build func to name mapping
for _,g in ipairs({'coroutine', 'debug', 'io', 'math', 'string', 'table', 'os'}) do
  for k,v in pairs(type(G[g]) == 'table' and G[g] or {}) do globals[v] = g..'.'..k end end

local function s(t, opts)
  local name, indent, fatal, maxnum = opts.name, opts.indent, opts.fatal, opts.maxnum
  local sparse, custom, huge = opts.sparse, opts.custom, not opts.nohuge
  local space, maxl = (opts.compact and '' or ' '), (opts.maxlevel or math.huge)
  local maxlen, metatostring = tonumber(opts.maxlength), opts.metatostring
  local iname, comm = '_'..(name or ''), opts.comment and (tonumber(opts.comment) or math.huge)
  local numformat = opts.numformat or "%.17g"
  local seen, sref, syms, symn = {}, {'local '..iname..'={}'}, {}, 0
  local function gensym(val) return '_'..(tostring(tostring(val)):gsub("[^%w]",""):gsub("(%d%w+)",
    -- tostring(val) is needed because __tostring may return a non-string value
    function(s) if not syms[s] then symn = symn+1; syms[s] = symn end return tostring(syms[s]) end)) end
  local function safestr(s) return type(s) == "number" and tostring(huge and snum[tostring(s)] or numformat:format(s))
    or type(s) ~= "string" and tostring(s) -- escape NEWLINE/010 and EOF/026
    or ("%q"):format(s):gsub("\\010","n"):gsub("\\026","\\\\026") end
  local function comment(s,l) return comm and (l or 0) < comm and ' --[['..select(2, pcall(tostring, s))..']]' or '' end
  local function globerr(s,l) return globals[s] and globals[s]..comment(s,l) or not fatal
    and safestr(select(2, pcall(tostring, s))) or error("Can't serialize "..tostring(s)) end
  local function safename(path, name) -- generates foo.bar, foo[3], or foo['b a r']
    local n = name == nil and '' or name
    local plain = type(n) == "string" and n:match("^[%l%u_][%w_]*$") and not keyword[n]
    local safe = plain and n or '['..safestr(n)..']'
    return (path or '')..(plain and path and '.' or '')..safe, safe end
  local alphanumsort = type(opts.sortkeys) == 'function' and opts.sortkeys or function(k, o, n) -- k=keys, o=originaltable, n=padding
    local maxn, to = tonumber(n) or 12, {number = 'a', string = 'b'}
    local function padnum(d) return ("%0"..tostring(maxn).."d"):format(tonumber(d)) end
    table.sort(k, function(a,b)
      -- sort numeric keys first: k[key] is not nil for numerical keys
      return (k[a] ~= nil and 0 or to[type(a)] or 'z')..(tostring(a):gsub("%d+",padnum))
           < (k[b] ~= nil and 0 or to[type(b)] or 'z')..(tostring(b):gsub("%d+",padnum)) end) end
  local function val2str(t, name, indent, insref, path, plainindex, level)
    local ttype, level, mt = type(t), (level or 0), getmetatable(t)
    local spath, sname = safename(path, name)
    local tag = plainindex and
      ((type(name) == "number") and '' or name..space..'='..space) or
      (name ~= nil and sname..space..'='..space or '')
    if seen[t] then -- already seen this element
      sref[#sref+1] = spath..space..'='..space..seen[t]
      return tag..'nil'..comment('ref', level) end
    -- protect from those cases where __tostring may fail
    if type(mt) == 'table' and metatostring ~= false then
      local to, tr = pcall(function() return mt.__tostring(t) end)
      local so, sr = pcall(function() return mt.__serialize(t) end)
      if (to or so) then -- knows how to serialize itself
        seen[t] = insref or spath
        t = so and sr or tr
        ttype = type(t)
      end -- new value falls through to be serialized
    end
    if ttype == "table" then
      if level >= maxl then return tag..'{}'..comment('maxlvl', level) end
      seen[t] = insref or spath
      if next(t) == nil then return tag..'{}'..comment(t, level) end -- table empty
      if maxlen and maxlen < 0 then return tag..'{}'..comment('maxlen', level) end
      local maxn, o, out = math.min(#t, maxnum or #t), {}, {}
      for key = 1, maxn do o[key] = key end
      if not maxnum or #o < maxnum then
        local n = #o -- n = n + 1; o[n] is much faster than o[#o+1] on large tables
        for key in pairs(t) do if o[key] ~= key then n = n + 1; o[n] = key end end end
      if maxnum and #o > maxnum then o[maxnum+1] = nil end
      if opts.sortkeys and #o > maxn then alphanumsort(o, t, opts.sortkeys) end
      local sparse = sparse and #o > maxn -- disable sparsness if only numeric keys (shorter output)
      for n, key in ipairs(o) do
        local value, ktype, plainindex = t[key], type(key), n <= maxn and not sparse
        if opts.valignore and opts.valignore[value] -- skip ignored values; do nothing
        or opts.keyallow and not opts.keyallow[key]
        or opts.keyignore and opts.keyignore[key]
        or opts.valtypeignore and opts.valtypeignore[type(value)] -- skipping ignored value types
        or sparse and value == nil then -- skipping nils; do nothing
        elseif ktype == 'table' or ktype == 'function' or badtype[ktype] then
          if not seen[key] and not globals[key] then
            sref[#sref+1] = 'placeholder'
            local sname = safename(iname, gensym(key)) -- iname is table for local variables
            sref[#sref] = val2str(key,sname,indent,sname,iname,true) end
          sref[#sref+1] = 'placeholder'
          local path = seen[t]..'['..tostring(seen[key] or globals[key] or gensym(key))..']'
          sref[#sref] = path..space..'='..space..tostring(seen[value] or val2str(value,nil,indent,path))
        else
          out[#out+1] = val2str(value,key,indent,nil,seen[t],plainindex,level+1)
          if maxlen then
            maxlen = maxlen - #out[#out]
            if maxlen < 0 then break end
          end
        end
      end
      local prefix = string.rep(indent or '', level)
      local head = indent and '{\\n'..prefix..indent or '{'
      local body = table.concat(out, ','..(indent and '\\n'..prefix..indent or space))
      local tail = indent and "\\n"..prefix..'}' or '}'
      return (custom and custom(tag,head,body,tail,level) or tag..head..body..tail)..comment(t, level)
    elseif badtype[ttype] then
      seen[t] = insref or spath
      return tag..globerr(t, level)
    elseif ttype == 'function' then
      seen[t] = insref or spath
      if opts.nocode then return tag.."function() --[[..skipped..]] end"..comment(t, level) end
      local ok, res = pcall(string.dump, t)
      local func = ok and "((loadstring or load)("..safestr(res)..",'@serialized'))"..comment(t, level)
      return tag..(func or globerr(t, level))
    else return tag..safestr(t) end -- handle all other types
  end
  local sepr = indent and "\\n" or ";"..space
  local body = val2str(t, name, indent) -- this call also populates sref
  local tail = #sref>1 and table.concat(sref, sepr)..sepr or ''
  local warn = opts.comment and #sref>1 and space.."--[[incomplete output with shared/self-references skipped]]" or ''
  return not name and body..warn or "do local "..body..sepr..tail.."return "..name..sepr.."end"
end

local function deserialize(data, opts)
  local env = (opts and opts.safe == false) and G
    or setmetatable({}, {
        __index = function(t,k) return t end,
        __call = function(t,...) error("cannot call functions") end
      })
  local f, res = (loadstring or load)('return '..data, nil, nil, env)
  if not f then f, res = (loadstring or load)(data, nil, nil, env) end
  if not f then return f, res end
  if setfenv then setfenv(f, env) end
  return pcall(f)
end

local function merge(a, b) if b then for k,v in pairs(b) do a[k] = v end end; return a; end
return { _NAME = n, _COPYRIGHT = c, _DESCRIPTION = d, _VERSION = v, serialize = s,
  load = deserialize,
  dump = function(a, opts) return s(a, merge({name = '_', compact = true, sparse = true}, opts)) end,
  line = function(a, opts) return s(a, merge({sortkeys = true, comment = true}, opts)) end,
  block = function(a, opts) return s(a, merge({indent = '  ', sortkeys = true, comment = true}, opts)) end }
end)() ---- end of Serpent module

mobdebug.line = serpent.line
mobdebug.dump = serpent.dump
mobdebug.linemap = nil
mobdebug.loadstring = loadstring

local function removebasedir(path, basedir)
  if iscasepreserving then
    -- check if the lowercased path matches the basedir
    -- if so, return substring of the original path (to not lowercase it)
    return path:lower():find('^'..q(basedir:lower()))
      and path:sub(#basedir+1) or path
  else
    return string.gsub(path, '^'..q(basedir), '')
  end
end

local function stack(start)
  local function vars(f)
    local func = debug.getinfo(f, "f").func
    local i = 1
    local locals = {}
    -- get locals
    while true do
      local name, value = debug.getlocal(f, i)
      if not name then break end
      if string.sub(name, 1, 1) ~= '(' then
        locals[name] = {value, select(2,pcall(tostring,value))}
      end
      i = i + 1
    end
    -- get varargs (these use negative indices)
    i = 1
    while true do
      local name, value = debug.getlocal(f, -i)
      if not name then break end
      locals[name:gsub("%)$"," "..i..")")] = {value, select(2,pcall(tostring,value))}
      i = i + 1
    end
    -- get upvalues
    i = 1
    local ups = {}
    while func and debug.getupvalue do -- check for func as it may be nil for tail calls
      local name, value = debug.getupvalue(func, i)
      if not name then break end
      ups[name] = {value, select(2,pcall(tostring,value))}
      i = i + 1
    end
    return locals, ups
  end

  local stack = {}
  local linemap = mobdebug.linemap
  for i = (start or 0), 100 do
    local source = debug.getinfo(i, "Snl")
    if not source then break end

    local src = source.source
    if src:find("@") == 1 then
      src = src:sub(2):gsub("\\\\", "/")
      if src:find("%./") == 1 then src = src:sub(3) end
    end

    table.insert(stack, { -- remove basedir from source
      {source.name, removebasedir(src, basedir),
       linemap and linemap(source.linedefined, source.source) or source.linedefined,
       linemap and linemap(source.currentline, source.source) or source.currentline,
       source.what, source.namewhat, source.short_src},
      vars(i+1)})
  end
  return stack
end

local function set_breakpoint(file, line)
  if file == '-' and lastfile then file = lastfile
  elseif iscasepreserving then file = string.lower(file) end
  if not breakpoints[line] then breakpoints[line] = {} end
  breakpoints[line][file] = true
end

local function remove_breakpoint(file, line)
  if file == '-' and lastfile then file = lastfile
  elseif file == '*' and line == 0 then breakpoints = {}
  elseif iscasepreserving then file = string.lower(file) end
  if breakpoints[line] then breakpoints[line][file] = nil end
end

local function has_breakpoint(file, line)
  return breakpoints[line]
     and breakpoints[line][iscasepreserving and string.lower(file) or file]
end

local function restore_vars(vars)
  if type(vars) ~= 'table' then return end

  -- locals need to be processed in the reverse order, starting from
  -- the inner block out, to make sure that the localized variables
  -- are correctly updated with only the closest variable with
  -- the same name being changed
  -- first loop find how many local variables there is, while
  -- the second loop processes them from i to 1
  local i = 1
  while true do
    local name = debug.getlocal(3, i)
    if not name then break end
    i = i + 1
  end
  i = i - 1
  local written_vars = {}
  while i > 0 do
    local name = debug.getlocal(3, i)
    if not written_vars[name] then
      if string.sub(name, 1, 1) ~= '(' then
        debug.setlocal(3, i, rawget(vars, name))
      end
      written_vars[name] = true
    end
    i = i - 1
  end

  i = 1
  local func = debug.getinfo(3, "f").func
  while debug.getupvalue do
    local name = debug.getupvalue(func, i)
    if not name then break end
    if not written_vars[name] then
      if string.sub(name, 1, 1) ~= '(' then
        debug.setupvalue(func, i, rawget(vars, name))
      end
      written_vars[name] = true
    end
    i = i + 1
  end
end

local function capture_vars(level, thread)
  level = (level or 0)+2 -- add two levels for this and debug calls
  local func = (thread and debug.getinfo(thread, level, "f") or debug.getinfo(level, "f") or {}).func
  if not func then return {} end

  local vars = {['...'] = {}}
  local i = 1
  while debug.getupvalue do
    local name, value = debug.getupvalue(func, i)
    if not name then break end
    if string.sub(name, 1, 1) ~= '(' then vars[name] = value end
    i = i + 1
  end
  i = 1
  while true do
    local name, value
    if thread then
      name, value = debug.getlocal(thread, level, i)
    else
      name, value = debug.getlocal(level, i)
    end
    if not name then break end
    if string.sub(name, 1, 1) ~= '(' then vars[name] = value end
    i = i + 1
  end
  -- get varargs (these use negative indices)
  i = 1
  while true do
    local name, value
    if thread then
      name, value = debug.getlocal(thread, level, -i)
    else
      name, value = debug.getlocal(level, -i)
    end
    if not name then break end
    vars['...'][i] = value
    i = i + 1
  end
  -- returned 'vars' table plays a dual role: (1) it captures local values
  -- and upvalues to be restored later (in case they are modified in "eval"),
  -- and (2) it provides an environment for evaluated chunks.
  -- getfenv(func) is needed to provide proper environment for functions,
  -- including access to globals, but this causes vars[name] to fail in
  -- restore_vars on local variables or upvalues with \`nil\` values when
  -- 'strict' is in effect. To avoid this \`rawget\` is used in restore_vars.
  setmetatable(vars, { __index = getfenv(func), __newindex = getfenv(func), __mode = "v" })
  return vars
end

local function stack_depth(start_depth)
  for i = start_depth, 0, -1 do
    if debug.getinfo(i, "l") then return i+1 end
  end
  return start_depth
end

local function is_safe(stack_level)
  -- the stack grows up: 0 is getinfo, 1 is is_safe, 2 is debug_hook, 3 is user function
  if stack_level == 3 then return true end
  for i = 3, stack_level do
    -- return if it is not safe to abort
    local info = debug.getinfo(i, "S")
    if not info then return true end
    if info.what == "C" then return false end
  end
  return true
end

local function in_debugger()
  local this = debug.getinfo(1, "S").source
  -- only need to check few frames as mobdebug frames should be close
  for i = 3, 7 do
    local info = debug.getinfo(i, "S")
    if not info then return false end
    if info.source == this then return true end
  end
  return false
end

local function is_pending(peer)
  -- if there is something already in the buffer, skip check
  if not buf and checkcount >= mobdebug.checkcount then
    peer:settimeout(0) -- non-blocking
    buf = peer:receive(1)
    peer:settimeout() -- back to blocking
    checkcount = 0
  end
  return buf
end

local function readnext(peer, num)
  peer:settimeout(0) -- non-blocking
  local res, err, partial = peer:receive(num)
  peer:settimeout() -- back to blocking
  return res or partial or '', err
end

local function handle_breakpoint(peer)
  -- check if the buffer has the beginning of SETB/DELB command;
  -- this is to avoid reading the entire line for commands that
  -- don't need to be handled here.
  if not buf or not (buf:sub(1,1) == 'S' or buf:sub(1,1) == 'D') then return end

  -- check second character to avoid reading STEP or other S* and D* commands
  if #buf == 1 then buf = buf .. readnext(peer, 1) end
  if buf:sub(2,2) ~= 'E' then return end

  -- need to read few more characters
  buf = buf .. readnext(peer, 5-#buf)
  if buf ~= 'SETB ' and buf ~= 'DELB ' then return end

  local res, _, partial = peer:receive("*l") -- get the rest of the line; blocking
  if not res then
    if partial then buf = buf .. partial end
    return
  end

  local _, _, cmd, file, line = (buf..res):find("^([A-Z]+)%s+(.-)%s+(%d+)%s*$")
  if cmd == 'SETB' then set_breakpoint(file, tonumber(line))
  elseif cmd == 'DELB' then remove_breakpoint(file, tonumber(line))
  else
    -- this looks like a breakpoint command, but something went wrong;
    -- return here to let the "normal" processing to handle,
    -- although this is likely to not go well.
    return
  end

  buf = nil
end

local function normalize_path(file)
  local n
  repeat
    file, n = file:gsub("/+%.?/+","/") -- remove all \`//\` and \`/./\` references
  until n == 0
  -- collapse all up-dir references: this will clobber UNC prefix (\\\\?\\)
  -- and disk on Windows when there are too many up-dir references: \`D:\\foo\\..\\..\\bar\`;
  -- handle the case of multiple up-dir references: \`foo/bar/baz/../../../more\`;
  -- only remove one at a time as otherwise \`../../\` could be removed;
  repeat
    file, n = file:gsub("[^/]+/%.%./", "", 1)
  until n == 0
  -- there may still be a leading up-dir reference left (as \`/../\` or \`../\`); remove it
  return (file:gsub("^(/?)%.%./", "%1"))
end

local function debug_hook(event, line)
  -- (1) LuaJIT needs special treatment. Because debug_hook is set for
  -- *all* coroutines, and not just the one being debugged as in regular Lua
  -- (http://lua-users.org/lists/lua-l/2011-06/msg00513.html),
  -- need to avoid debugging mobdebug's own code as LuaJIT doesn't
  -- always correctly generate call/return hook events (there are more
  -- calls than returns, which breaks stack depth calculation and
  -- 'step' and 'step over' commands stop working; possibly because
  -- 'tail return' events are not generated by LuaJIT).
  -- the next line checks if the debugger is run under LuaJIT and if
  -- one of debugger methods is present in the stack, it simply returns.
  -- ngx_lua/Openresty requires a slightly different handling, as it
  -- creates a coroutine wrapper, so this processing needs to be skipped.
  if jit and not (ngx and type(ngx) == "table" and ngx.say) then
    -- when luajit is compiled with LUAJIT_ENABLE_LUA52COMPAT,
    -- coroutine.running() returns non-nil for the main thread.
    local coro, main = coroutine.running()
    if not coro or main then coro = 'main' end
    local disabled = coroutines[coro] == false
      or coroutines[coro] == nil and coro ~= (coro_debugee or 'main')
    if coro_debugee and disabled or not coro_debugee and (disabled or in_debugger()) then
      return
    end
  end

  -- (2) check if abort has been requested and it's safe to abort
  if abort and is_safe(stack_level) then error(abort) end

  -- (3) also check if this debug hook has not been visited for any reason.
  -- this check is needed to avoid stepping in too early
  -- (for example, when coroutine.resume() is executed inside start()).
  if not seen_hook and in_debugger() then return end

  if event == "call" then
    stack_level = stack_level + 1
  elseif event == "return" or event == "tail return" then
    stack_level = stack_level - 1
  elseif event == "line" then
    if mobdebug.linemap then
      local ok, mappedline = pcall(mobdebug.linemap, line, debug.getinfo(2, "S").source)
      if ok then line = mappedline end
      if not line then return end
    end

    -- may need to fall through because of the following:
    -- (1) step_into
    -- (2) step_over and stack_level <= step_level (need stack_level)
    -- (3) breakpoint; check for line first as it's known; then for file
    -- (4) socket call (only do every Xth check)
    -- (5) at least one watch is registered
    if not (
      step_into or step_over or breakpoints[line] or watchescnt > 0
      or is_pending(server)
    ) then checkcount = checkcount + 1; return end

    checkcount = mobdebug.checkcount -- force check on the next command

    -- this is needed to check if the stack got shorter or longer.
    -- unfortunately counting call/return calls is not reliable.
    -- the discrepancy may happen when "pcall(load, '')" call is made
    -- or when "error()" is called in a function.
    -- in either case there are more "call" than "return" events reported.
    -- this validation is done for every "line" event, but should be "cheap"
    -- as it checks for the stack to get shorter (or longer by one call).
    -- start from one level higher just in case we need to grow the stack.
    -- this may happen after coroutine.resume call to a function that doesn't
    -- have any other instructions to execute. it triggers three returns:
    -- "return, tail return, return", which needs to be accounted for.
    stack_level = stack_depth(stack_level+1)

    local caller = debug.getinfo(2, "S")

    -- grab the filename and fix it if needed
    local file = lastfile
    if (lastsource ~= caller.source) then
      file, lastsource = caller.source, caller.source
      -- technically, users can supply names that may not use '@',
      -- for example when they call loadstring('...', 'filename.lua').
      -- Unfortunately, there is no reliable/quick way to figure out
      -- what is the filename and what is the source code.
      -- If the name doesn't start with \`@\`, assume it's a file name if it's all on one line.
      if find(file, "^@") or not find(file, "[\\r\\n]") then
        file = gsub(gsub(file, "^@", ""), "\\\\", "/")
        -- normalize paths that may include up-dir or same-dir references
        -- if the path starts from the up-dir or reference,
        -- prepend \`basedir\` to generate absolute path to keep breakpoints working.
        -- ignore qualified relative path (\`D:../\`) and UNC paths (\`\\\\?\\\`)
        if find(file, "^%.%./") then file = basedir..file end
        if find(file, "/%.%.?/") then file = normalize_path(file) end
        -- need this conversion to be applied to relative and absolute
        -- file names as you may write "require 'Foo'" to
        -- load "foo.lua" (on a case insensitive file system) and breakpoints
        -- set on foo.lua will not work if not converted to the same case.
        if iscasepreserving then file = string.lower(file) end
        if find(file, "^%./") then file = sub(file, 3) end
        -- remove basedir, so that breakpoints are checked properly
        file = gsub(file, "^"..q(basedir), "")
        -- some file systems allow newlines in file names; remove these.
        file = gsub(file, "\\n", ' ')
      else
        file = mobdebug.line(file)
      end

      -- set to true if we got here; this only needs to be done once per
      -- session, so do it here to at least avoid setting it for every line.
      seen_hook = true
      lastfile = file
    end

    if is_pending(server) then handle_breakpoint(server) end

    local vars, status, res
    if (watchescnt > 0) then
      vars = capture_vars(1)
      for index, value in pairs(watches) do
        setfenv(value, vars)
        local ok, fired = pcall(value)
        if ok and fired then
          status, res = cororesume(coro_debugger, events.WATCH, vars, file, line, index)
          break -- any one watch is enough; don't check multiple times
        end
      end
    end

    -- need to get into the "regular" debug handler, but only if there was
    -- no watch that was fired. If there was a watch, handle its result.
    local getin = (status == nil) and
      (step_into
      -- when coroutine.running() return \`nil\` (main thread in Lua 5.1),
      -- step_over will equal 'main', so need to check for that explicitly.
      or (step_over and step_over == (coroutine.running() or 'main') and stack_level <= step_level)
      or has_breakpoint(file, line)
      or is_pending(server))

    if getin then
      vars = vars or capture_vars(1)
      step_into = false
      step_over = false
      status, res = cororesume(coro_debugger, events.BREAK, vars, file, line)
    end

    -- handle 'stack' command that provides stack() information to the debugger
    while status and res == 'stack' do
      -- resume with the stack trace and variables
      if vars then restore_vars(vars) end -- restore vars so they are reflected in stack values
      status, res = cororesume(coro_debugger, events.STACK, stack(3), file, line)
    end

    -- need to recheck once more as resume after 'stack' command may
    -- return something else (for example, 'exit'), which needs to be handled
    if status and res and res ~= 'stack' then
      if not abort and res == "exit" then mobdebug.onexit(1, true); return end
      if not abort and res == "done" then mobdebug.done(); return end
      abort = res
      -- only abort if safe; if not, there is another (earlier) check inside
      -- debug_hook, which will abort execution at the first safe opportunity
      if is_safe(stack_level) then error(abort) end
    elseif not status and res then
      error(res, 2) -- report any other (internal) errors back to the application
    end

    if vars then restore_vars(vars) end

    -- last command requested Step Over/Out; store the current thread
    if step_over == true then step_over = coroutine.running() or 'main' end
  end
end

local function stringify_results(params, status, ...)
  if not status then return status, ... end -- on error report as it

  params = params or {}
  if params.nocode == nil then params.nocode = true end
  if params.comment == nil then params.comment = 1 end

  local t = {}
  for i = 1, select('#', ...) do -- stringify each of the returned values
    local ok, res = pcall(mobdebug.line, select(i, ...), params)
    t[i] = ok and res or ("%q"):format(res):gsub("\\010","n"):gsub("\\026","\\\\026")
  end
  -- stringify table with all returned values
  -- this is done to allow each returned value to be used (serialized or not)
  -- intependently and to preserve "original" comments
  return pcall(mobdebug.dump, t, {sparse = false})
end

local function isrunning()
  return coro_debugger and (corostatus(coro_debugger) == 'suspended' or corostatus(coro_debugger) == 'running')
end

-- this is a function that removes all hooks and closes the socket to
-- report back to the controller that the debugging is done.
-- the script that called \`done\` can still continue.
local function done()
  if not (isrunning() and server) then return end

  if not jit then
    for co, debugged in pairs(coroutines) do
      if debugged then debug.sethook(co) end
    end
  end

  debug.sethook()
  server:close()

  coro_debugger = nil -- to make sure isrunning() returns \`false\`
  seen_hook = nil -- to make sure that the next start() call works
  abort = nil -- to make sure that callback calls use proper "abort" value
  basedir = "" -- to reset basedir in case the same module/state is reused
end

local function debugger_loop(sev, svars, sfile, sline)
  local command
  local eval_env = svars or {}
  local function emptyWatch () return false end
  local loaded = {}
  for k in pairs(package.loaded) do loaded[k] = true end

  while true do
    local line, err
    if mobdebug.yield and server.settimeout then server:settimeout(mobdebug.yieldtimeout) end
    while true do
      line, err = server:receive("*l")
      if not line then
        if err == "timeout" then
          if mobdebug.yield then mobdebug.yield() end
        elseif err == "closed" then
          error("Debugger connection closed", 0)
        else
          error(("Unexpected socket error: %s"):format(err), 0)
        end
      else
        -- if there is something in the pending buffer, prepend it to the line
        if buf then line = buf .. line; buf = nil end
        break
      end
    end
    if server.settimeout then server:settimeout() end -- back to blocking
    command = string.sub(line, string.find(line, "^[A-Z]+"))
    if command == "SETB" then
      local _, _, _, file, line = string.find(line, "^([A-Z]+)%s+(.-)%s+(%d+)%s*$")
      if file and line then
        set_breakpoint(file, tonumber(line))
        server:send("200 OK\\n")
      else
        server:send("400 Bad Request\\n")
      end
    elseif command == "DELB" then
      local _, _, _, file, line = string.find(line, "^([A-Z]+)%s+(.-)%s+(%d+)%s*$")
      if file and line then
        remove_breakpoint(file, tonumber(line))
        server:send("200 OK\\n")
      else
        server:send("400 Bad Request\\n")
      end
    elseif command == "EXEC" then
      -- extract any optional parameters
      local params = string.match(line, "--%s*(%b{})%s*$")
      local _, _, chunk = string.find(line, "^[A-Z]+%s+(.+)$")
      if chunk then
        -- \\r is optional, as it may be stripped by some luasocket versions, like the one in LOVE2d
        chunk = chunk:gsub("\\r?"..SAFEWS, "\\n") -- convert safe whitespace back to new line
        local func, res = mobdebug.loadstring(chunk)
        local status
        if func then
          local pfunc = params and loadstring("return "..params) -- use internal function
          params = pfunc and pfunc()
          params = (type(params) == "table" and params or {})
          local stack = tonumber(params.stack)
          -- if the requested stack frame is not the current one, then use a new capture
          -- with a specific stack frame: \`capture_vars(0, coro_debugee)\`
          local env = stack and coro_debugee and capture_vars(stack-1, coro_debugee) or eval_env
          setfenv(func, env)
          status, res = stringify_results(params, pcall(func, unpack(rawget(env,'...') or {})))
        end
        if status then
          if mobdebug.onscratch then mobdebug.onscratch(res) end
          server:send("200 OK " .. tostring(#res) .. "\\n")
          server:send(res)
        else
          -- fix error if not set (for example, when loadstring is not present)
          if not res then res = "Unknown error" end
          server:send("401 Error in Expression " .. tostring(#res) .. "\\n")
          server:send(res)
        end
      else
        server:send("400 Bad Request\\n")
      end
    elseif command == "LOAD" then
      local _, _, size, name = string.find(line, "^[A-Z]+%s+(%d+)%s+(%S.-)%s*$")
      size = tonumber(size)

      if abort == nil then -- no LOAD/RELOAD allowed inside start()
        if size > 0 then server:receive(size) end
        if sfile and sline then
          server:send("201 Started " .. sfile .. " " .. tostring(sline) .. "\\n")
        else
          server:send("200 OK 0\\n")
        end
      else
        -- reset environment to allow required modules to load again
        -- remove those packages that weren't loaded when debugger started
        for k in pairs(package.loaded) do
          if not loaded[k] then package.loaded[k] = nil end
        end

        if size == 0 and name == '-' then -- RELOAD the current script being debugged
          server:send("200 OK 0\\n")
          coroyield("load")
        else
          -- receiving 0 bytes blocks (at least in luasocket 2.0.2), so skip reading
          local chunk = size == 0 and "" or server:receive(size)
          if chunk then -- LOAD a new script for debugging
            local func, res = mobdebug.loadstring(chunk, "@"..name)
            if func then
              server:send("200 OK 0\\n")
              debugee = func
              coroyield("load")
            else
              server:send("401 Error in Expression " .. tostring(#res) .. "\\n")
              server:send(res)
            end
          else
            server:send("400 Bad Request\\n")
          end
        end
      end
    elseif command == "SETW" then
      local _, _, exp = string.find(line, "^[A-Z]+%s+(.+)%s*$")
      if exp then
        local func, res = mobdebug.loadstring("return(" .. exp .. ")")
        if func then
          watchescnt = watchescnt + 1
          local newidx = #watches + 1
          watches[newidx] = func
          server:send("200 OK " .. tostring(newidx) .. "\\n")
        else
          server:send("401 Error in Expression " .. tostring(#res) .. "\\n")
          server:send(res)
        end
      else
        server:send("400 Bad Request\\n")
      end
    elseif command == "DELW" then
      local _, _, index = string.find(line, "^[A-Z]+%s+(%d+)%s*$")
      index = tonumber(index)
      if index > 0 and index <= #watches then
        watchescnt = watchescnt - (watches[index] ~= emptyWatch and 1 or 0)
        watches[index] = emptyWatch
        server:send("200 OK\\n")
      else
        server:send("400 Bad Request\\n")
      end
    elseif command == "RUN" then
      server:send("200 OK\\n")

      local ev, vars, file, line, idx_watch = coroyield()
      eval_env = vars
      if ev == events.BREAK then
        server:send("202 Paused " .. file .. " " .. tostring(line) .. "\\n")
      elseif ev == events.WATCH then
        server:send("203 Paused " .. file .. " " .. tostring(line) .. " " .. tostring(idx_watch) .. "\\n")
      elseif ev == events.RESTART then
        -- nothing to do
      else
        server:send("401 Error in Execution " .. tostring(#file) .. "\\n")
        server:send(file)
      end
    elseif command == "STEP" then
      server:send("200 OK\\n")
      step_into = true

      local ev, vars, file, line, idx_watch = coroyield()
      eval_env = vars
      if ev == events.BREAK then
        server:send("202 Paused " .. file .. " " .. tostring(line) .. "\\n")
      elseif ev == events.WATCH then
        server:send("203 Paused " .. file .. " " .. tostring(line) .. " " .. tostring(idx_watch) .. "\\n")
      elseif ev == events.RESTART then
        -- nothing to do
      else
        server:send("401 Error in Execution " .. tostring(#file) .. "\\n")
        server:send(file)
      end
    elseif command == "OVER" or command == "OUT" then
      server:send("200 OK\\n")
      step_over = true

      -- OVER and OUT are very similar except for
      -- the stack level value at which to stop
      if command == "OUT" then step_level = stack_level - 1
      else step_level = stack_level end

      local ev, vars, file, line, idx_watch = coroyield()
      eval_env = vars
      if ev == events.BREAK then
        server:send("202 Paused " .. file .. " " .. tostring(line) .. "\\n")
      elseif ev == events.WATCH then
        server:send("203 Paused " .. file .. " " .. tostring(line) .. " " .. tostring(idx_watch) .. "\\n")
      elseif ev == events.RESTART then
        -- nothing to do
      else
        server:send("401 Error in Execution " .. tostring(#file) .. "\\n")
        server:send(file)
      end
    elseif command == "BASEDIR" then
      local _, _, dir = string.find(line, "^[A-Z]+%s+(.+)%s*$")
      if dir then
        basedir = iscasepreserving and string.lower(dir) or dir
        -- reset cached source as it may change with basedir
        lastsource = nil
        server:send("200 OK\\n")
      else
        server:send("400 Bad Request\\n")
      end
    elseif command == "SUSPEND" then
      -- do nothing; it already fulfilled its role
    elseif command == "DONE" then
      coroyield("done")
      return -- done with all the debugging
    elseif command == "STACK" then
      -- first check if we can execute the stack command
      -- as it requires yielding back to debug_hook it cannot be executed
      -- if we have not seen the hook yet as happens after start().
      -- in this case we simply return an empty result
      local vars, ev = {}
      if seen_hook then
        ev, vars = coroyield("stack")
      end
      if ev and ev ~= events.STACK then
        server:send("401 Error in Execution " .. tostring(#vars) .. "\\n")
        server:send(vars)
      else
        local params = string.match(line, "--%s*(%b{})%s*$")
        local pfunc = params and loadstring("return "..params) -- use internal function
        params = pfunc and pfunc()
        params = (type(params) == "table" and params or {})
        if params.nocode == nil then params.nocode = true end
        if params.sparse == nil then params.sparse = false end
        -- take into account additional levels for the stack frames and data management
        if tonumber(params.maxlevel) then params.maxlevel = tonumber(params.maxlevel)+4 end

        local ok, res = pcall(mobdebug.dump, vars, params)
        if ok then
          server:send("200 OK " .. tostring(res) .. "\\n")
        else
          server:send("401 Error in Execution " .. tostring(#res) .. "\\n")
          server:send(res)
        end
      end
    elseif command == "OUTPUT" then
      local _, _, stream, mode = string.find(line, "^[A-Z]+%s+(%w+)%s+([dcr])%s*$")
      if stream and mode and stream == "stdout" then
        -- assign "print" in the global environment
        local default = mode == 'd'
        genv.print = default and iobase.print or corowrap(function()
          -- wrapping into coroutine.wrap protects this function from
          -- being stepped through in the debugger.
          -- don't use vararg (...) as it adds a reference for its values,
          -- which may affect how they are garbage collected
          while true do
            local tbl = {coroutine.yield()}
            if mode == 'c' then iobase.print(unpack(tbl)) end
            for n = 1, #tbl do
              tbl[n] = select(2, pcall(mobdebug.line, tbl[n], {nocode = true, comment = false})) end
            local file = table.concat(tbl, "\\t").."\\n"
            server:send("204 Output " .. stream .. " " .. tostring(#file) .. "\\n" .. file)
          end
        end)
        if not default then genv.print() end -- "fake" print to start printing loop
        server:send("200 OK\\n")
      else
        server:send("400 Bad Request\\n")
      end
    elseif command == "EXIT" then
      server:send("200 OK\\n")
      coroyield("exit")
    else
      server:send("400 Bad Request\\n")
    end
  end
end

local function output(stream, data)
  if server then return server:send("204 Output "..stream.." "..tostring(#data).."\\n"..data) end
end

local function connect(controller_host, controller_port)
  local sock, err = socket.tcp()
  if not sock then return nil, err end

  if sock.settimeout then sock:settimeout(mobdebug.connecttimeout) end
  local res, err = sock:connect(controller_host, tostring(controller_port))
  if sock.settimeout then sock:settimeout() end

  if not res then return nil, err end
  return sock
end

local lasthost, lastport

-- Starts a debug session by connecting to a controller
local function start(controller_host, controller_port)
  -- only one debugging session can be run (as there is only one debug hook)
  if isrunning() then return end

  lasthost = controller_host or lasthost
  lastport = controller_port or lastport

  controller_host = lasthost or "localhost"
  controller_port = lastport or mobdebug.port

  local err
  server, err = mobdebug.connect(controller_host, controller_port)
  if server then
    -- correct stack depth which already has some calls on it
    -- so it doesn't go into negative when those calls return
    -- as this breaks subsequence checks in stack_depth().
    -- start from 16th frame, which is sufficiently large for this check.
    stack_level = stack_depth(16)

    coro_debugger = corocreate(debugger_loop)
    debug.sethook(debug_hook, HOOKMASK)
    seen_hook = nil -- reset in case the last start() call was refused
    step_into = true -- start with step command
    return true
  else
    print(("Could not connect to %s:%s: %s")
      :format(controller_host, controller_port, err or "unknown error"))
  end
end

local function controller(controller_host, controller_port, scratchpad)
  -- only one debugging session can be run (as there is only one debug hook)
  if isrunning() then return end

  lasthost = controller_host or lasthost
  lastport = controller_port or lastport

  controller_host = lasthost or "localhost"
  controller_port = lastport or mobdebug.port

  local exitonerror = not scratchpad
  local err
  server, err = mobdebug.connect(controller_host, controller_port)
  if server then
    local function report(trace, err)
      local msg = err .. "\\n" .. trace
      server:send("401 Error in Execution " .. tostring(#msg) .. "\\n")
      server:send(msg)
      return err
    end

    seen_hook = true -- allow to accept all commands
    coro_debugger = corocreate(debugger_loop)

    while true do
      step_into = true -- start with step command
      abort = false -- reset abort flag from the previous loop
      if scratchpad then checkcount = mobdebug.checkcount end -- force suspend right away

      coro_debugee = corocreate(debugee)
      debug.sethook(coro_debugee, debug_hook, HOOKMASK)
      local status, err = cororesume(coro_debugee, unpack(arg or {}))

      -- was there an error or is the script done?
      -- 'abort' state is allowed here; ignore it
      if abort then
        if tostring(abort) == 'exit' then break end
      else
        if status then -- no errors
          if corostatus(coro_debugee) == "suspended" then
            -- the script called \`coroutine.yield\` in the "main" thread
            error("attempt to yield from the main thread", 3)
          end
          break -- normal execution is done
        elseif err and not string.find(tostring(err), deferror) then
          -- report the error back
          -- err is not necessarily a string, so convert to string to report
          report(debug.traceback(coro_debugee), tostring(err))
          if exitonerror then break end
          -- check if the debugging is done (coro_debugger is nil)
          if not coro_debugger then break end
          -- resume once more to clear the response the debugger wants to send
          -- need to use capture_vars(0) to capture only two (default) levels,
          -- as even though there is controller() call, because of the tail call,
          -- the caller may not exist for it;
          -- This is not entirely safe as the user may see the local
          -- variable from console, but they will be reset anyway.
          -- This functionality is used when scratchpad is paused to
          -- gain access to remote console to modify global variables.
          local status, err = cororesume(coro_debugger, events.RESTART, capture_vars(0))
          if not status or status and err == "exit" then break end
        end
      end
    end
  else
    print(("Could not connect to %s:%s: %s")
      :format(controller_host, controller_port, err or "unknown error"))
    return false
  end
  return true
end

local function scratchpad(controller_host, controller_port)
  return controller(controller_host, controller_port, true)
end

local function loop(controller_host, controller_port)
  return controller(controller_host, controller_port, false)
end

local function on()
  if not (isrunning() and server) then return end

  -- main is set to true under Lua5.2 for the "main" chunk.
  -- Lua5.1 returns co as \`nil\` in that case.
  local co, main = coroutine.running()
  if main then co = nil end
  if co then
    coroutines[co] = true
    debug.sethook(co, debug_hook, HOOKMASK)
  else
    if jit then coroutines.main = true end
    debug.sethook(debug_hook, HOOKMASK)
  end
end

local function off()
  if not (isrunning() and server) then return end

  -- main is set to true under Lua5.2 for the "main" chunk.
  -- Lua5.1 returns co as \`nil\` in that case.
  local co, main = coroutine.running()
  if main then co = nil end

  -- don't remove coroutine hook under LuaJIT as there is only one (global) hook
  if co then
    coroutines[co] = false
    if not jit then debug.sethook(co) end
  else
    if jit then coroutines.main = false end
    if not jit then debug.sethook() end
  end

  -- check if there is any thread that is still being debugged under LuaJIT;
  -- if not, turn the debugging off
  if jit then
    local remove = true
    for _, debugged in pairs(coroutines) do
      if debugged then remove = false; break end
    end
    if remove then debug.sethook() end
  end
end

-- Handles server debugging commands
local function handle(params, client, options)
  -- when \`options.verbose\` is not provided, use normal \`print\`; verbose output can be
  -- disabled (\`options.verbose == false\`) or redirected (\`options.verbose == function()...end\`)
  local verbose = not options or options.verbose ~= nil and options.verbose
  local print = verbose and (type(verbose) == "function" and verbose or print) or function() end
  local file, line, watch_idx
  local _, _, command = string.find(params, "^([a-z]+)")
  if command == "run" or command == "step" or command == "out"
  or command == "over" or command == "exit" then
    client:send(string.upper(command) .. "\\n")
    client:receive("*l") -- this should consume the first '200 OK' response
    while true do
      local done = true
      local breakpoint = client:receive("*l")
      if not breakpoint then
        print("Program finished")
        return nil, nil, false
      end
      local _, _, status = string.find(breakpoint, "^(%d+)")
      if status == "200" then
        -- don't need to do anything
      elseif status == "202" then
        _, _, file, line = string.find(breakpoint, "^202 Paused%s+(.-)%s+(%d+)%s*$")
        if file and line then
          print("Paused at file " .. file .. " line " .. line)
        end
      elseif status == "203" then
        _, _, file, line, watch_idx = string.find(breakpoint, "^203 Paused%s+(.-)%s+(%d+)%s+(%d+)%s*$")
        if file and line and watch_idx then
          print("Paused at file " .. file .. " line " .. line .. " (watch expression " .. watch_idx .. ": [" .. watches[watch_idx] .. "])")
        end
      elseif status == "204" then
        local _, _, stream, size = string.find(breakpoint, "^204 Output (%w+) (%d+)$")
        if stream and size then
          local size = tonumber(size)
          local msg = size > 0 and client:receive(size) or ""
          print(msg)
          if outputs[stream] then outputs[stream](msg) end
          -- this was just the output, so go back reading the response
          done = false
        end
      elseif status == "401" then
        local _, _, size = string.find(breakpoint, "^401 Error in Execution (%d+)$")
        if size then
          local msg = client:receive(tonumber(size))
          print("Error in remote application: " .. msg)
          return nil, nil, msg
        end
      else
        print("Unknown error")
        return nil, nil, "Debugger error: unexpected response '" .. breakpoint .. "'"
      end
      if done then break end
    end
  elseif command == "done" then
    client:send(string.upper(command) .. "\\n")
    -- no response is expected
  elseif command == "setb" or command == "asetb" then
    _, _, _, file, line = string.find(params, "^([a-z]+)%s+(.-)%s+(%d+)%s*$")
    if file and line then
      -- if this is a file name, and not a file source
      if not file:find('^".*"$') then
        file = string.gsub(file, "\\\\", "/") -- convert slash
        file = removebasedir(file, basedir)
      end
      client:send("SETB " .. file .. " " .. line .. "\\n")
      if command == "asetb" or client:receive("*l") == "200 OK" then
        set_breakpoint(file, line)
      else
        print("Error: breakpoint not inserted")
      end
    else
      print("Invalid command")
    end
  elseif command == "setw" then
    local _, _, exp = string.find(params, "^[a-z]+%s+(.+)$")
    if exp then
      client:send("SETW " .. exp .. "\\n")
      local answer = client:receive("*l")
      local _, _, watch_idx = string.find(answer, "^200 OK (%d+)%s*$")
      if watch_idx then
        watches[watch_idx] = exp
        print("Inserted watch exp no. " .. watch_idx)
      else
        local _, _, size = string.find(answer, "^401 Error in Expression (%d+)$")
        if size then
          local err = client:receive(tonumber(size)):gsub(".-:%d+:%s*","")
          print("Error: watch expression not set: " .. err)
        else
          print("Error: watch expression not set")
        end
      end
    else
      print("Invalid command")
    end
  elseif command == "delb" or command == "adelb" then
    _, _, _, file, line = string.find(params, "^([a-z]+)%s+(.-)%s+(%d+)%s*$")
    if file and line then
      -- if this is a file name, and not a file source
      if not file:find('^".*"$') then
        file = string.gsub(file, "\\\\", "/") -- convert slash
        file = removebasedir(file, basedir)
      end
      client:send("DELB " .. file .. " " .. line .. "\\n")
      if command == "adelb" or client:receive("*l") == "200 OK" then
        remove_breakpoint(file, line)
      else
        print("Error: breakpoint not removed")
      end
    else
      print("Invalid command")
    end
  elseif command == "delallb" then
    local file, line = "*", 0
    client:send("DELB " .. file .. " " .. tostring(line) .. "\\n")
    if client:receive("*l") == "200 OK" then
      remove_breakpoint(file, line)
    else
      print("Error: all breakpoints not removed")
    end
  elseif command == "delw" then
    local _, _, index = string.find(params, "^[a-z]+%s+(%d+)%s*$")
    if index then
      client:send("DELW " .. index .. "\\n")
      if client:receive("*l") == "200 OK" then
        watches[index] = nil
      else
        print("Error: watch expression not removed")
      end
    else
      print("Invalid command")
    end
  elseif command == "delallw" then
    for index, exp in pairs(watches) do
      client:send("DELW " .. index .. "\\n")
      if client:receive("*l") == "200 OK" then
        watches[index] = nil
      else
        print("Error: watch expression at index " .. index .. " [" .. exp .. "] not removed")
      end
    end
  elseif command == "eval" or command == "exec"
      or command == "load" or command == "loadstring"
      or command == "reload" then
    local _, _, exp = string.find(params, "^[a-z]+%s+(.+)$")
    if exp or (command == "reload") then
      if command == "eval" or command == "exec" then
        exp = exp:gsub("\\r?\\n", "\\r"..SAFEWS) -- convert new lines, so the fragment can be passed as one line
        if command == "eval" then exp = "return " .. exp end
        client:send("EXEC " .. exp .. "\\n")
      elseif command == "reload" then
        client:send("LOAD 0 -\\n")
      elseif command == "loadstring" then
        local _, _, _, file, lines = string.find(exp, "^([\\"'])(.-)%1%s(.+)")
        if not file then
           _, _, file, lines = string.find(exp, "^(%S+)%s(.+)")
        end
        client:send("LOAD " .. tostring(#lines) .. " " .. file .. "\\n")
        client:send(lines)
      else
        local file = io.open(exp, "r")
        if not file and pcall(require, "winapi") then
          -- if file is not open and winapi is there, try with a short path;
          -- this may be needed for unicode paths on windows
          winapi.set_encoding(winapi.CP_UTF8)
          local shortp = winapi.short_path(exp)
          file = shortp and io.open(shortp, "r")
        end
        if not file then return nil, nil, "Cannot open file " .. exp end
        -- read the file and remove the shebang line as it causes a compilation error
        local lines = file:read("*all"):gsub("^#!.-\\n", "\\n")
        file:close()

        local fname = string.gsub(exp, "\\\\", "/") -- convert slash
        fname = removebasedir(fname, basedir)
        client:send("LOAD " .. tostring(#lines) .. " " .. fname .. "\\n")
        if #lines > 0 then client:send(lines) end
      end
      while true do
        local params, err = client:receive("*l")
        if not params then
          return nil, nil, "Debugger connection " .. (err or "error")
        end
        local done = true
        local _, _, status, len = string.find(params, "^(%d+).-%s+(%d+)%s*$")
        if status == "200" then
          len = tonumber(len)
          if len > 0 then
            local status, res
            local str = client:receive(len)
            -- handle serialized table with results
            local func, err = loadstring(str)
            if func then
              status, res = pcall(func)
              if not status then err = res
              elseif type(res) ~= "table" then
                err = "received "..type(res).." instead of expected 'table'"
              end
            end
            if err then
              print("Error in processing results: " .. err)
              return nil, nil, "Error in processing results: " .. err
            end
            print(unpack(res))
            return res[1], res
          end
        elseif status == "201" then
          _, _, file, line = string.find(params, "^201 Started%s+(.-)%s+(%d+)%s*$")
        elseif status == "202" or params == "200 OK" then
          -- do nothing; this only happens when RE/LOAD command gets the response
          -- that was for the original command that was aborted
        elseif status == "204" then
          local _, _, stream, size = string.find(params, "^204 Output (%w+) (%d+)$")
          if stream and size then
            local size = tonumber(size)
            local msg = size > 0 and client:receive(size) or ""
            print(msg)
            if outputs[stream] then outputs[stream](msg) end
            -- this was just the output, so go back reading the response
            done = false
          end
        elseif status == "401" then
          len = tonumber(len)
          local res = client:receive(len)
          print("Error in expression: " .. res)
          return nil, nil, res
        else
          print("Unknown error")
          return nil, nil, "Debugger error: unexpected response after EXEC/LOAD '" .. params .. "'"
        end
        if done then break end
      end
    else
      print("Invalid command")
    end
  elseif command == "listb" then
    for l, v in pairs(breakpoints) do
      for f in pairs(v) do
        print(f .. ": " .. l)
      end
    end
  elseif command == "listw" then
    for i, v in pairs(watches) do
      print("Watch exp. " .. i .. ": " .. v)
    end
  elseif command == "suspend" then
    client:send("SUSPEND\\n")
  elseif command == "stack" then
    local opts = string.match(params, "^[a-z]+%s+(.+)$")
    client:send("STACK" .. (opts and " "..opts or "") .."\\n")
    local resp = client:receive("*l")
    local _, _, status, res = string.find(resp, "^(%d+)%s+%w+%s+(.+)%s*$")
    if status == "200" then
      local func, err = loadstring(res)
      if func == nil then
        print("Error in stack information: " .. err)
        return nil, nil, err
      end
      local ok, stack = pcall(func)
      if not ok then
        print("Error in stack information: " .. stack)
        return nil, nil, stack
      end
      for _,frame in ipairs(stack) do
        print(mobdebug.line(frame[1], {comment = false}))
      end
      return stack
    elseif status == "401" then
      local _, _, len = string.find(resp, "%s+(%d+)%s*$")
      len = tonumber(len)
      local res = len > 0 and client:receive(len) or "Invalid stack information."
      print("Error in expression: " .. res)
      return nil, nil, res
    else
      print("Unknown error")
      return nil, nil, "Debugger error: unexpected response after STACK"
    end
  elseif command == "output" then
    local _, _, stream, mode = string.find(params, "^[a-z]+%s+(%w+)%s+([dcr])%s*$")
    if stream and mode then
      client:send("OUTPUT "..stream.." "..mode.."\\n")
      local resp, err = client:receive("*l")
      if not resp then
        print("Unknown error: "..err)
        return nil, nil, "Debugger connection error: "..err
      end
      local _, _, status = string.find(resp, "^(%d+)%s+%w+%s*$")
      if status == "200" then
        print("Stream "..stream.." redirected")
        outputs[stream] = type(options) == 'table' and options.handler or nil
      -- the client knows when she is doing, so install the handler
      elseif type(options) == 'table' and options.handler then
        outputs[stream] = options.handler
      else
        print("Unknown error")
        return nil, nil, "Debugger error: can't redirect "..stream
      end
    else
      print("Invalid command")
    end
  elseif command == "basedir" then
    local _, _, dir = string.find(params, "^[a-z]+%s+(.+)$")
    if dir then
      dir = string.gsub(dir, "\\\\", "/") -- convert slash
      if not string.find(dir, "/$") then dir = dir .. "/" end

      local remdir = dir:match("\\t(.+)")
      if remdir then dir = dir:gsub("/?\\t.+", "/") end
      basedir = dir

      client:send("BASEDIR "..(remdir or dir).."\\n")
      local resp, err = client:receive("*l")
      if not resp then
        print("Unknown error: "..err)
        return nil, nil, "Debugger connection error: "..err
      end
      local _, _, status = string.find(resp, "^(%d+)%s+%w+%s*$")
      if status == "200" then
        print("New base directory is " .. basedir)
      else
        print("Unknown error")
        return nil, nil, "Debugger error: unexpected response after BASEDIR"
      end
    else
      print(basedir)
    end
  elseif command == "help" then
    print("setb <file> <line>    -- sets a breakpoint")
    print("delb <file> <line>    -- removes a breakpoint")
    print("delallb               -- removes all breakpoints")
    print("setw <exp>            -- adds a new watch expression")
    print("delw <index>          -- removes the watch expression at index")
    print("delallw               -- removes all watch expressions")
    print("run                   -- runs until next breakpoint")
    print("step                  -- runs until next line, stepping into function calls")
    print("over                  -- runs until next line, stepping over function calls")
    print("out                   -- runs until line after returning from current function")
    print("listb                 -- lists breakpoints")
    print("listw                 -- lists watch expressions")
    print("eval <exp>            -- evaluates expression on the current context and returns its value")
    print("exec <stmt>           -- executes statement on the current context")
    print("load <file>           -- loads a local file for debugging")
    print("reload                -- restarts the current debugging session")
    print("stack                 -- reports stack trace")
    print("output stdout <d|c|r> -- capture and redirect io stream (default|copy|redirect)")
    print("basedir [<path>]      -- sets the base path of the remote application, or shows the current one")
    print("done                  -- stops the debugger and continues application execution")
    print("exit                  -- exits debugger and the application")
  else
    local _, _, spaces = string.find(params, "^(%s*)$")
    if spaces then
      return nil, nil, "Empty command"
    else
      print("Invalid command")
      return nil, nil, "Invalid command"
    end
  end
  return file, line
end

-- Starts debugging server
local function listen(host, port)
  host = host or "*"
  port = port or mobdebug.port

  local socket = require "socket"

  print("Lua Remote Debugger")
  print("Run the program you wish to debug")

  local server = socket.bind(host, port)
  local client = server:accept()

  client:send("STEP\\n")
  client:receive("*l")

  local breakpoint = client:receive("*l")
  local _, _, file, line = string.find(breakpoint, "^202 Paused%s+(.-)%s+(%d+)%s*$")
  if file and line then
    print("Paused at file " .. file )
    print("Type 'help' for commands")
  else
    local _, _, size = string.find(breakpoint, "^401 Error in Execution (%d+)%s*$")
    if size then
      print("Error in remote application: ")
      print(client:receive(size))
    end
  end

  while true do
    io.write("> ")
    local file, _, err = handle(io.read("*line"), client)
    if not file and err == false then break end -- completed debugging
  end

  client:close()
end

local cocreate
local function coro()
  if cocreate then return end -- only set once
  cocreate = cocreate or coroutine.create
  coroutine.create = function(f, ...)
    return cocreate(function(...)
      mobdebug.on()
      return f(...)
    end, ...)
  end
end

local moconew
local function moai()
  if moconew then return end -- only set once
  moconew = moconew or (MOAICoroutine and MOAICoroutine.new)
  if not moconew then return end
  MOAICoroutine.new = function(...)
    local thread = moconew(...)
    -- need to support both thread.run and getmetatable(thread).run, which
    -- was used in earlier MOAI versions
    local mt = thread.run and thread or getmetatable(thread)
    local patched = mt.run
    mt.run = function(self, f, ...)
      return patched(self,  function(...)
        mobdebug.on()
        return f(...)
      end, ...)
    end
    return thread
  end
end

-- make public functions available
mobdebug.setbreakpoint = set_breakpoint
mobdebug.removebreakpoint = remove_breakpoint
mobdebug.listen = listen
mobdebug.loop = loop
mobdebug.scratchpad = scratchpad
mobdebug.handle = handle
mobdebug.connect = connect
mobdebug.start = start
mobdebug.on = on
mobdebug.off = off
mobdebug.moai = moai
mobdebug.coro = coro
mobdebug.done = done
mobdebug.pause = function() step_into = true end
mobdebug.yield = nil -- callback
mobdebug.output = output
mobdebug.onexit = os and os.exit or done
mobdebug.onscratch = nil -- callback
mobdebug.basedir = function(b) if b then basedir = b end return basedir end

return mobdebug
`;var or=`-- Host adaptation for the unmodified, pinned MobDebug engine.
-- User source is loaded as a named chunk without rewriting its text.
local source, filename = __wasm_idle_debug_source, __wasm_idle_debug_file
local emit, read = __wasm_idle_debug_event, __wasm_idle_debug_read
if __wasm_idle_debug_device then
  local wake = assert(io.open(__wasm_idle_debug_device, 'rb'))
  local should_wait, poll = __wasm_idle_debug_should_wait, read
  read = function(blocking)
    local command = poll(false)
    if command == '' and should_wait(blocking) then
      if not wake:read(1) then return nil end
      command = poll(false)
    end
    return command
  end
end
local pause_at_entry = __wasm_idle_debug_entry
local initial_breakpoints = __wasm_idle_debug_breakpoints
local mobdebug_source = __wasm_idle_mobdebug_source
local original_tostring = tostring
local function safe_tostring(value)
  local kind = type(value)
  if kind == 'table' or kind == 'userdata' then return '<' .. kind .. '>' end
  return original_tostring(value)
end
local function quote(value)
  return '"' .. value:gsub('[%z\\1-\\31\\\\"]', function(char)
    if char == '"' then return '\\\\"' end
    if char == '\\\\' then return '\\\\\\\\' end
    return string.format('\\\\u%04x', string.byte(char))
  end) .. '"'
end
local function bounded(value, limit)
  value = safe_tostring(value)
  return #value > limit and value:sub(1, limit) .. '\u2026' or value
end
local queue, received = {'LOAD 0 -\\n'}, ''
local nonblocking, closed = false, false
local current_file, current_line, current_reason = filename, 1, 'entry'
local next_reason, stack_requested, eval_id = 'step', false, nil
local breakpoints = {}
for line in initial_breakpoints:gmatch('%d+') do breakpoints[tonumber(line)] = true end
local pending_error, error_size
local peer = {}
function peer:settimeout(timeout) nonblocking = timeout == 0 end
function peer:close() closed = true end
function peer:connect() return true end
function peer:receive(pattern)
  while true do
    local ending = pattern == '*l' and received:find('\\n', 1, true)
      or type(pattern) == 'number' and #received >= pattern and pattern
    if ending then
      local value = received:sub(1, pattern == '*l' and ending - 1 or ending)
      received = received:sub(ending + 1)
      if pattern == '*l' then
        stack_requested = value:match('^STACK') ~= nil
        local command, file, line = value:match('^(%u+)%s+(.-)%s+(%d+)%s*$')
        if command == 'DELB' and file == '*' and line == '0' then breakpoints = {} end
        if command == 'SETB' and file == filename then breakpoints[tonumber(line)] = true end
        if command == 'DELB' and file == filename then breakpoints[tonumber(line)] = nil end
        if value == 'STEP' then next_reason = 'step'
        elseif value == 'OVER' then next_reason = 'nextLine'
        elseif value == 'OUT' then next_reason = 'stepOut' end
        if value:match('^EXEC ') then
          local parameters = value:match('%-%-(%b{})%s*$')
          eval_id = parameters and tonumber(parameters:match('requestId=(%d+)')) or nil
        end
      end
      return value
    end
    if closed then return nil, 'closed' end
    local chunk
    if #queue > 0 then chunk = table.remove(queue, 1) else chunk = read(not nonblocking) end
    if chunk == nil then closed = true; return nil, 'closed' end
    if chunk == '' then return nil, 'timeout' end
    received = received .. chunk
  end
end
local function request_stack()
  queue[#queue + 1] = 'STACK --{maxlevel=4,maxnum=50,metatostring=false}\\n'
end
function peer:send(message)
  if pending_error then
    pending_error = pending_error .. message
    if #pending_error >= error_size then
      if eval_id then
        emit('{"type":"evaluate","id":' .. eval_id .. ',"error":' .. quote(bounded(pending_error, 4096)) .. '}')
        eval_id = nil
      end
      pending_error = nil
    end
    return #message
  end
  local started_file, started_line = message:match('^201 Started%s+(.-)%s+(%d+)\\n$')
  local paused_file, paused_line = message:match('^202 Paused%s+(.-)%s+(%d+)\\n$')
  if started_file or paused_file then
    current_file, current_line = started_file or paused_file, tonumber(started_line or paused_line)
    current_reason = started_file and 'entry' or breakpoints[current_line] and 'breakpoint' or next_reason
    if started_file and not pause_at_entry and not breakpoints[current_line] then
      queue[#queue + 1] = 'RUN\\n'
    else
      request_stack()
    end
  elseif message:match('^401 ') then
    error_size = tonumber(message:match('(%d+)\\n$')) or 0
    pending_error = ''
  end
  return #message
end
local saved_socket = package.loaded.socket
package.loaded.socket = {tcp = function() return peer end}
local environment = setmetatable({tostring = safe_tostring}, {__index = _G})
local mobdebug = assert(load(mobdebug_source, '@__wasm_idle_mobdebug.lua', 't', environment))()
package.loaded.socket = saved_socket
mobdebug.connect = function() return peer end
mobdebug.onexit = function() error('Lua debugger stopped', 0) end
local original_dump = mobdebug.dump
local function preview(value)
  local ok, text = pcall(mobdebug.line, value, {
    nocode = true, comment = false, metatostring = false,
    maxlevel = 2, maxnum = 25, maxlength = 512
  })
  return ok and bounded(text, 1024) or '<unavailable>'
end
local preview_budget = 0
local function variables(values, existing)
  local entries, names = {}, {}
  for name in next, values or {} do
    if type(name) == 'string' and name ~= '_ENV' and not name:match('^%(') then
      names[#names + 1] = name
    end
  end
  table.sort(names)
  for _, name in ipairs(names) do
    if #entries >= 100 then break end
    if not existing[name] then
      existing[name] = true
      if preview_budget <= 0 then break end
      local value = rawget(rawget(values, name), 1)
      local entry = '{"name":' .. quote(bounded(name, 256))
        .. ',"type":' .. quote(type(value)) .. ',"value":' .. quote(preview(value)) .. '}'
      if #entry > preview_budget then break end
      entries[#entries + 1] = entry
      preview_budget = preview_budget - #entry
    end
  end
  return entries
end
mobdebug.dump = function(value, parameters)
  if stack_requested then
    stack_requested = false
    preview_budget = 131072
    local frames = {}
    for _, frame in ipairs(value) do
      local info = frame[1]
      local file, line = info[2], info[4]
      if file == filename and line > 0 then
        local names = {}
        local entries = variables(frame[2], names)
        for _, item in ipairs(variables(frame[3], names)) do entries[#entries + 1] = item end
        frames[#frames + 1] = '{"functionName":' .. quote(bounded(info[1] or '<main>', 256))
          .. ',"sourcePath":' .. quote(file) .. ',"line":' .. line
          .. ',"locals":[' .. table.concat(entries, ',') .. ']}'
        if #frames >= 64 then break end
      end
    end
    emit('{"type":"pause","sourcePath":' .. quote(current_file) .. ',"line":' .. current_line
      .. ',"reason":' .. quote(current_reason) .. ',"frames":[' .. table.concat(frames, ',') .. ']}')
    return 'nil'
  elseif eval_id then
    emit('{"type":"evaluate","id":' .. eval_id .. ',"value":' .. quote(bounded(value[1] or 'nil', 4096)) .. '}')
    eval_id = nil
    return ''
  end
  return original_dump(value, parameters)
end
for line in pairs(breakpoints) do mobdebug.setbreakpoint(filename, line) end
mobdebug.coro()
local program = assert(load(source, '@' .. filename))
local ok, result = pcall(function() mobdebug.start(); program(table.unpack(arg, 1, #arg)); mobdebug.done() end)
mobdebug.done()
if not ok then error(result, 0) end
`;async function ir(d,_,b,O,V,B){if(!b||/[\r\n\0]/u.test(b))throw new Error("Lua debugging requires a source filename without control characters.");if(d.global.set("__wasm_idle_mobdebug_source",sr),d.global.set("__wasm_idle_debug_source",_),d.global.set("__wasm_idle_debug_file",b),d.global.set("__wasm_idle_debug_entry",O.pauseOnEntry!==!1),d.global.set("__wasm_idle_debug_breakpoints",(O.breakpoints??[]).filter(z=>Number.isSafeInteger(z)&&z>0).slice(0,1024).join(",")),d.global.set("__wasm_idle_debug_read",O.readCommand),V){d.global.set("__wasm_idle_debug_device",V);let z=0;d.global.set("__wasm_idle_debug_should_wait",G=>!G&&performance.now()<z?!1:(z=performance.now()+30,B(G),!0))}d.global.set("__wasm_idle_debug_event",z=>{O.onEvent(JSON.parse(z))}),await d.doString(or)}function ea(d,_){let b=d instanceof Error?d.message:String(d),O=b.replace(/^Error:\s*/u,"").trim(),V=O.startsWith(_+":")?O.slice(_.length+1):O.replace(/^.+?:(?=\d+:\s)/u,""),B=/^(\d+):\s*([\s\S]*)$/u.exec(V);return{fileName:_,lineNumber:Number(B?.[1]||1),severity:"error",message:(B?.[2]||O||b).trim()}}function lr(d){return`"${d.replace(/\\/gu,"\\\\").replace(/"/gu,'\\"').replace(/\n/gu,"\\n").replace(/\r/gu,"\\r").replace(/\t/gu,"\\t")}"`}function ta(d,_){let b=[`[0] = ${lr(d)}`];for(let[O,V]of _.entries())b.push(`[${O+1}] = ${lr(V)}`);return`arg = { ${b.join(", ")} }`}async function na(d){let _=d.fileName||"main.lua",O=await(await rn(d.wasmUrl)).createEngine();try{return O.global.set("__wasm_idle_source",d.code),O.global.set("__wasm_idle_chunk_name",`@${_}`),await O.doString(`
local chunk, err = load(__wasm_idle_source, __wasm_idle_chunk_name)
if not chunk then
  error(err, 0)
end
`),{success:!0,artifact:{source:d.code,fileName:_},diagnostics:[],stdout:"",stderr:""}}catch(V){let B=ea(V,_);return{success:!1,diagnostics:[B],stdout:"",stderr:B.message}}finally{O.global.close()}}async function ra(d={}){let _=typeof d=="string"?d:d.wasmUrl;return await rn(_),{compile:b=>na({...b,wasmUrl:b.wasmUrl||_})}}async function ma(d,_={}){let b=[],O=[],V=R=>{b.push(R),_.stdout?.(R)},B=R=>{O.push(R),_.stderr?.(R)},z=tn;if(_.debug?.waitForCommand&&!z)throw new Error("Asynchronous Lua debugging requires JSPI.");let G=new rt(_.stdin),we=!1,ae=_.debug?.waitForCommand?"/.wasm-idle-debug-"+crypto.randomUUID():void 0,le=ae?new rt(async()=>(await _.debug.waitForCommand(we),"x")):void 0,_e=()=>{},se=nn(_.wasmUrl,z?rr(R=>_e(R)):void 0),Oe=await se.getLuaModule(),K=Oe.module.FS;K.mkdir("/workspace"),K.chdir("/workspace");for(let R of _.workspaceFiles??[]){if(R.path.split("/").some(ee=>!ee||ee==="."||ee===".."||ee.includes("\0")))throw new Error("Invalid Lua workspace path: "+R.path);se.mountFileSync(Oe,"/workspace/"+R.path,R.content)}ae&&se.mountFileSync(Oe,ae,"");let ce=await se.createEngine(),{streams:at}=K,[Me,ve,Lt]=at,st=R=>R===Me?G:ae&&R?.path===ae?le:void 0;_e=R=>st(at[R]);let Tt=K.read.bind(K);K.read=(R,X,ee,de,He)=>{let ye=st(R);if(!ye)return Tt(R,X,ee,de,He);if(!de)return 0;z||ye.ready(!1);let Re=ye.take(de);return new Uint8Array(X.buffer,X.byteOffset+ee,Re.length).set(Re),Re.length};let ot=new TextDecoder("utf-8",{ignoreBOM:!0}),it=new TextDecoder("utf-8",{ignoreBOM:!0}),xt=K.write.bind(K);K.write=(R,X,ee,de,...He)=>{if(R!==ve&&R!==Lt)return xt(R,X,ee,de,...He);let ye=new Uint8Array(X.buffer,X.byteOffset+ee,de),qe=(R===ve?ot:it).decode(ye,{stream:!0});return qe&&(R===ve?V:B)(qe),de};let We=0;try{if(await ce.doString('io.stdout:setvbuf("no"); io.stderr:setvbuf("no")'),await ce.doString(String.raw`
local output, write = io.stdout, io.stdout.write
local stringify, concat, select = tostring, table.concat, select
function print(...)
  local values = {}
  for i = 1, select("#", ...) do
    values[i] = stringify((select(i, ...)))
  end
  write(output, concat(values, "\t") .. "\n")
end
`),await ce.doString(ta(d.fileName,_.args||[])),_.onReady?.(),_.debug)await ir(ce,d.source,d.fileName,_.debug,ae,R=>{we=R});else{let R=ce.global.newThread();try{R.loadString(d.source,"@"+d.fileName);let X=_.args??[];for(let ee of X)R.pushValue(ee);await R.run(X.length)}finally{ce.global.pop(1)}}}catch(R){We=1;let X=R instanceof Error?R.message:String(R);B(X+`
`)}finally{ce.global.close();let R=ot.decode(),X=it.decode();R&&V(R),X&&B(X)}return{exitCode:We,stdout:b.join(""),stderr:O.join("")}}var ha=ra;export{na as compileLua,ra as createLuaCompiler,ha as default,ma as executeBrowserLuaArtifact,tn as supportsLuaMessageInput};
