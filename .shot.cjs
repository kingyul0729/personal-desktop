const {chromium}=require('playwright');const fs=require('fs');
(async()=>{const P=JSON.parse(fs.readFileSync('pages.json'));const b=await chromium.launch();
for(const [k,[l,p]] of Object.entries(P)){for(const [tag,[W,H,html]] of [['L',l],['P',p]]){
const pg=await b.newPage({viewport:{width:W,height:H}});await pg.setContent(html);await pg.screenshot({path:`${k}-${tag}.png`});await pg.close();}}
await b.close();})();
