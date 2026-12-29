const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const code = fs.readFileSync("docs/app.js","utf8");
const html = fs.readFileSync("docs/index.html","utf8");
function makeEnv(isDemo, hash="", savedCode="") {
  class Element {
    constructor() {this.hidden=false;this.checked=false;this.children=[];this.handlers={};this.textContent="";this.className="";this.value="";this.disabled=false;this.formValues={};}
    append(...x){this.children.push(...x);}
    replaceChildren(...x){this.children=[...x];}
    addEventListener(event, callback){this.handlers[event]=callback;}
    querySelector(){return this.button ||= new Element();}
    reset(){this.formValues = {}; elements["reminder-consent"].checked=false;}
    requestSubmit(){return this.handlers.submit({preventDefault(){},currentTarget:this});}
    async click(){return this.handlers.click();}
  }
  const elements=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map((m)=>[m[1],new Element()]));
  elements.plan.hidden=true;
  const data={intro:"Danke",wishes:[{title:"Pasta",detail:"mit Spinat"}],notes:"",contributions:[]};
  const calls=[];
  const storage=new Map();
  if(savedCode)storage.set("meal-access-code",savedCode);
  const historyCalls=[];
  const context={window:{MEAL_CONFIG:{supabaseUrl:"https://preview.supabase.co",publishableKey:"sb_publishable_test"}},location:{search:isDemo?"?demo=1":"",pathname:"/essensplan/",hash},
    history:{replaceState:(state,title,path)=>historyCalls.push(path)},
    document:{getElementById:id=>elements[id],createElement:()=>new Element()},
    URLSearchParams,Intl,Date,structuredClone,FormData:class{constructor(el){this.el=el;}get(k){return this.el.formValues[k]??null;}},
    sessionStorage:{setItem:(k,v)=>storage.set(k,v),getItem:k=>storage.get(k),removeItem:k=>storage.delete(k)},
    fetch:async (url, opts)=>{
      const body=JSON.parse(opts.body);calls.push({url,body,headers:opts.headers});
      if(body.p_code !== "richtiger-code-123")return {ok:false,json:async()=>({code:"28000"})};
      if(url.endsWith("meal_add_with_reminder"))data.contributions.push({given_name:body.p_given_name,dish:body.p_dish,meal_date:body.p_meal_date,portions:body.p_portions,message:body.p_message});
      return {ok:true,json:async()=>structuredClone(data)};
    }};
  vm.createContext(context);vm.runInContext(code,context);
  return {elements,calls,data,storage,context,historyCalls,setWishes:value=>data.wishes=value};
}
(async()=>{
  const a=makeEnv(true),d=a.elements;
  await new Promise(setImmediate);
  assert.equal(d.plan.hidden,false);assert.equal(d['demo-notice'].hidden,false);
  assert.equal(d['wishes-list'].children.length,4);
  assert.equal(d['wishes-list'].children[0].children[0].children[0].textContent,"Gemüselasagne");
  assert.match(d['wishes-list'].children[0].children[0].children[1].textContent,/Spinat/);
  d['contribution-form'].formValues={name:"Testperson",dish:"Kürbissuppe",portions:"4",date:"2027-03-10",message:"Test"};
  await d['contribution-form'].requestSubmit();
  assert.match(d['form-status'].textContent,/nicht dauerhaft/);
  assert.equal(d['contribution-list'].children[0].children[1].textContent,"Kürbissuppe");
  assert.equal(a.calls.length,0);
  const b=makeEnv(false),e=b.elements;
  e.code.value="falsch";await e['access-form'].requestSubmit();
  assert.match(e['access-status'].textContent,/ungültig/);
  e.code.value="richtiger-code-123";await e['access-form'].requestSubmit();
  assert.equal(e.plan.hidden,false);
  assert.equal(e['wishes-list'].children[0].children[0].children[0].textContent,"Pasta");
  e['contribution-form'].formValues={name:"Test",dish:"Kartoffelsuppe",date:"",portions:"",message:""};
  await e['contribution-form'].requestSubmit();
  assert.equal(b.data.contributions[0].dish,"Kartoffelsuppe");
  assert.equal(b.data.contributions[0].meal_date,null);
  assert.equal(b.data.contributions[0].portions,null);
  assert.equal(b.calls.at(-1).body.p_reminder_consent,false);
  assert.equal(b.calls.at(-1).body.p_reminder_email,null);
  assert.match(e['form-status'].textContent,/ist eingetragen/);
  assert.equal(e["reminder-email"].disabled,true);
  e["reminder-consent"].checked=true;
  e["reminder-consent"].handlers.change();
  assert.equal(e["reminder-email"].required,true);
  assert.equal(e["date"].required,true);
  const oldCount=b.calls.length;
  e['contribution-form'].formValues={name:"Test",dish:"Ohne Datum",date:"",portions:"",message:"","reminder-email":"test@example.com"};
  await e['contribution-form'].requestSubmit();
  assert.equal(b.calls.length,oldCount);
  e['contribution-form'].formValues={name:"Test",dish:"Suppe",date:"2027-03-10",portions:"4",message:"","reminder-email":"test@example.com"};
  await e['contribution-form'].requestSubmit();
  assert.equal(b.calls.at(-1).body.p_reminder_consent,true);
  assert.equal(b.calls.at(-1).body.p_reminder_email,"test@example.com");
  assert.equal(e["reminder-email"].disabled,true);
  assert.equal(e["reminder-contact"].hidden,true);
  // Die gemeinsame Antwort / Anzeige enthält keine E-Mail-Adresse.
  assert(!JSON.stringify(b.data).includes("test@example.com"));
  b.setWishes([{title:"Neue Suppe",detail:"Neue Detailinformation"}]);
  await e.refresh.click();
  assert(e['contribution-list'].children.some(x=>x.children[1].textContent==="Kartoffelsuppe"));
  assert.equal(e['wishes-list'].children[0].children[0].children[0].textContent,"Neue Suppe");
  assert.equal(e['wishes-list'].children[0].children[0].children[1].textContent,"Neue Detailinformation");
  b.setWishes([]);
  await e.refresh.click();
  assert.equal(e['wishes-list'].children[0].textContent,"Wir freuen uns über eure Vorschläge.");
  assert(e['contribution-list'].children.some(x=>x.children[1].textContent==="Kartoffelsuppe"));
  await e.logout.click();assert.equal(e.access.hidden,false);assert.equal(e.plan.hidden,true);assert.equal(b.storage.size,0);
  const c=makeEnv(false,"#code=richtiger%2Dcode%2D123","old-code");
  await new Promise(setImmediate);
  assert.equal(c.elements.plan.hidden,false);
  assert.equal(c.calls[0].body.p_code,"richtiger-code-123");
  assert.deepEqual(c.historyCalls,["/essensplan/"]);
  assert.equal(c.storage.get("meal-access-code"),"richtiger-code-123");
  const invalid=makeEnv(false,"#code=falsch","richtiger-code-123");
  await new Promise(setImmediate);
  assert.equal(invalid.elements.plan.hidden,true);
  assert.match(invalid.elements["access-status"].textContent,/ungültig/);
  assert.equal(invalid.storage.size,0);
  assert.deepEqual(invalid.historyCalls,["/essensplan/"]);
  const restore=makeEnv(false,"","richtiger-code-123");
  await new Promise(setImmediate);
  assert.equal(restore.elements.plan.hidden,false);
  assert.equal(restore.historyCalls.length,0);
  console.log("Einladungslink: Auto-Login, URL-Bereinigung, falscher Link, bestehende Sitzung OK");
  console.log("JS-Logik: Demo, falscher/richtiger Code, Eintragen, Datenübergabe, Aktualisieren, Abmelden OK (simulierte DOM/API)");
})().catch(err=>{console.error(err);process.exit(1)});
