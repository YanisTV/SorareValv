import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const host='127.0.0.1';
const port=Number(process.env.PORT||3210);
const redirectUri=process.env.SORARE_REDIRECT_URI||`http://localhost:${port}/callback`;
const clientId=process.env.SORARE_CLIENT_ID;
const clientSecret=process.env.SORARE_CLIENT_SECRET;
let pendingState=null;
const SCORE_QUERY=`query RecentPlayerScores($slug:String!,$first:Int!,$after:String){anyPlayer(slug:$slug){__typename slug displayName scores:allPlayerGameScores(first:$first,after:$after){edges{cursor node{__typename score scoreStatus ... on PlayerGameScore{allAroundScore decisiveScore{totalScore}} ... on BasketballPlayerGameScore{detailedScore{stat totalScore}}}} pageInfo{endCursor hasNextPage}}}}`;

function esc(value=''){return String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
const html=(title,body)=>`<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font:16px system-ui;max-width:760px;margin:10vh auto;padding:0 24px;color:#182033}h1{font-size:28px}h2{font-size:19px}a,button{background:#7557f6;color:white;padding:12px 18px;border-radius:8px;text-decoration:none;border:0;font:inherit;cursor:pointer}small{color:#667085}.box{background:#f4f5fa;border-radius:10px;padding:18px;margin:18px 0}li{margin:8px 0}</style><h1>${esc(title)}</h1>${body}</html>`;
function send(res,status,title,body){res.writeHead(status,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});res.end(html(title,body));}
function fail(res,message){return send(res,400,'Connexion non terminée',`<p>${esc(message)}</p><p><a href="/">Recommencer</a></p>`);}

async function graphql(accessToken,query,variables){
  const response=await fetch('https://api.sorare.com/federation/graphql',{method:'POST',headers:{'content-type':'application/json','authorization':`Bearer ${accessToken}`},body:JSON.stringify({query,variables})});
  const body=await response.json().catch(()=>({}));
  if(!response.ok||body.errors?.length)throw new Error(`graphql_${response.status}`);
  return body.data;
}
async function readGallery(accessToken,sport){
  const query=`query MyCards($sport:Sport!){currentUser{slug cards(first:10,sport:$sport){totalCount nodes{slug displayRarity sport anyPlayer{slug displayName}}}}}`;
  const data=await graphql(accessToken,query,{sport});
  if(!data.currentUser)throw new Error('missing_user');
  return data.currentUser;
}
async function readScores(accessToken,player,sport){
  let after;const records=[];let calls=0;
  try{
    while(records.filter(x=>x.scoreStatus==='FINAL').length<20&&calls<16){
      const data=await graphql(accessToken,SCORE_QUERY,{slug:player.slug,first:5,after});calls++;
      const p=data.anyPlayer;if(!p)throw new Error('missing_player');
      const edges=p.scores.edges||[];records.push(...edges.map(e=>({cursor:e.cursor,...e.node})));
      const info=p.scores.pageInfo;if(!info.hasNextPage||!edges.length)break;after=info.endCursor;
    }
    const used=[];let finalCount=0;
    for(const row of records){used.push(row);if(row.scoreStatus==='FINAL')finalCount++;if(finalCount===20)break;}
    const appearances=used.filter(x=>x.scoreStatus==='FINAL');
    const last5=appearances.slice(0,5);
    const values=sport==='FOOTBALL'?last5.map(x=>x.allAroundScore):last5.map(x=>x.score);
    const l5=values.length?values.reduce((a,x)=>a+(Number(x)||0),0)/values.length:null;
    const windows=[0,1,2,3].map(i=>{
      const batch=appearances.slice(i*5,(i+1)*5);const key=sport==='FOOTBALL'?'allAroundScore':'score';
      const row={count:batch.length,average:batch.length?batch.reduce((a,x)=>a+(Number(x[key])||0),0)/batch.length:null};
      if(sport==='FOOTBALL')row.dsAverage=batch.length?batch.reduce((a,x)=>a+(Number(x.decisiveScore?.totalScore)||0),0)/batch.length:null;
      return row;
    });
    const weighted=windows.every(x=>x.count===5&&x.average!==null)?windows.reduce((sum,x,i)=>sum+x.average*[.4,.3,.2,.1][i],0):null;
    const statusCounts={};for(const row of used)if(row.scoreStatus!=='FINAL')statusCounts[row.scoreStatus]=(statusCounts[row.scoreStatus]||0)+1;
    const breakdown={};
    if(sport==='NBA'&&last5.length)for(const row of last5)for(const stat of row.detailedScore||[])breakdown[stat.stat]=(breakdown[stat.stat]||0)+(Number(stat.totalScore)||0)/last5.length;
    return {player:player.displayName,slug:player.slug,sport,metric:sport==='FOOTBALL'?'AA':'Score total',l5,countL5:last5.length,dsL5:sport==='FOOTBALL'&&last5.length?last5.reduce((a,x)=>a+(Number(x.decisiveScore?.totalScore)||0),0)/last5.length:null,weighted,windows,completed:appearances.length,nonFinal:used.length-appearances.length,statusCounts,apiCalls:calls,latestValues:values,statBreakdown:sport==='NBA'?Object.entries(breakdown).sort((a,b)=>Math.abs(b[1])-Math.abs(a[1])).slice(0,6):null};
  }catch(error){console.error('Lecture scores échouée; détail',String(error?.message||'unknown').slice(0,100));return {player:player.displayName,sport,error:'Historique inaccessible pour cet échantillon',apiCalls:calls};}
}
function galleryBlock(label,user,scoreAudit){
  const conn=user.cards||{totalCount:0,nodes:[]};const cards=conn.nodes||[];
  const list=cards.slice(0,5).map(c=>`<li>${esc(c.anyPlayer?.displayName||'Joueur inconnu')} · ${esc(c.displayRarity||'Rareté inconnue')} <small>(${esc(c.slug)})</small></li>`).join('')||'<li>Aucune carte affichée dans les 10 premières.</li>';
  let scoreHtml='<p>Aucun joueur à analyser dans cet échantillon.</p>';
  if(scoreAudit?.error)scoreHtml=`<p>${esc(scoreAudit.error)} (${scoreAudit.completed||0} apparitions terminées trouvées).</p>`;
  else if(scoreAudit){
    const weighted=scoreAudit.weighted===null?'Indice pondéré indisponible (moins de 20 apparitions terminées).':`Indice pondéré 40/30/20/10 : ${scoreAudit.weighted.toFixed(2)}`;
    const lastValues=scoreAudit.latestValues.map(x=>x===null?'—':Number(x).toFixed(1)).join(', ')||'aucun';
    const excluded=Object.entries(scoreAudit.statusCounts||{}).map(([k,v])=>`${k}: ${v}`).join(' · ')||'aucune';
    let detail=`<p>${esc(scoreAudit.metric)} moyen L5 : <b>${scoreAudit.l5===null?'—':scoreAudit.l5.toFixed(2)}</b> (${scoreAudit.countL5}/5 apparitions terminées)</p><p>${esc(weighted)}</p><p>${scoreAudit.completed} apparition(s) terminée(s) trouvée(s) au total. Scores récents : ${esc(lastValues)}.</p><p>${scoreAudit.nonFinal} entrée(s) écartée(s), statuts : ${esc(excluded)}.</p>`;
    if(scoreAudit.sport==='FOOTBALL')detail+=`<p>DS moyen L5 : <b>${scoreAudit.dsL5===null?'—':scoreAudit.dsL5.toFixed(2)}</b>.</p>`;
    if(scoreAudit.statBreakdown?.length)detail+=`<p>Statistiques NBA moyennes par apparition (L5) : ${scoreAudit.statBreakdown.map(([k,v])=>`${esc(k)} ${Number(v).toFixed(1)}`).join(' · ')}</p>`;
    scoreHtml=detail;
  }
  return `<div class="box"><h2>${label} - ${Number(conn.totalCount||0)} carte(s)</h2><ul>${list}</ul><small>Première carte du lot utilisée pour vérifier l’historique; affichage limité aux 5 premiers exemples.</small><h3>Historique de scores d’un joueur</h3>${scoreHtml}</div>`;
}

const server=createServer(async(req,res)=>{
  const url=new URL(req.url||'/',`http://${req.headers.host||'localhost'}`);
  if(req.method!=='GET')return send(res,405,'Méthode refusée','<p>Utilise uniquement le parcours de connexion.</p>');
  if(url.pathname==='/')return send(res,200,'Test de galerie Sorare',`<p>Ce prototype demande une autorisation Sorare en lecture seule. Il affiche les totaux de cartes, quelques exemples et l’historique de scores d’un joueur par sport sur cet ordinateur.</p><div class="box"><p>Le jeton reste en mémoire pendant les lectures. Il n’est ni affiché, ni écrit dans un fichier, ni envoyé au navigateur.</p><p>Le test n’effectue aucune action de marché ou de composition.</p></div><p><a href="/login">Se connecter avec Sorare</a></p><p><small>Adresse locale : ${esc(redirectUri)}</small></p>`);
  if(url.pathname==='/login'){
    if(!clientId||!clientSecret)return send(res,500,'Configuration manquante','<p>Définis SORARE_CLIENT_ID et SORARE_CLIENT_SECRET dans PowerShell, puis redémarre le prototype.</p>');
    pendingState=randomBytes(32).toString('hex');const auth=new URL('https://sorare.com/oauth/authorize');
    auth.searchParams.set('client_id',clientId);auth.searchParams.set('redirect_uri',redirectUri);auth.searchParams.set('response_type','code');auth.searchParams.set('scope','');auth.searchParams.set('state',pendingState);
    res.writeHead(302,{location:auth.toString(),'cache-control':'no-store'});return res.end();
  }
  if(url.pathname==='/callback'){
    const returnedState=url.searchParams.get('state')||'';
    if(!pendingState||returnedState.length!==pendingState.length||!timingSafeEqual(Buffer.from(returnedState),Buffer.from(pendingState)))return fail(res,'La vérification de sécurité a échoué. Recommence le parcours de connexion.');
    pendingState=null;if(url.searchParams.get('error'))return fail(res,'Sorare a refusé ou annulé la connexion. Aucune donnée n’a été lue.');
    const code=url.searchParams.get('code');if(!code)return fail(res,'Sorare n’a pas renvoyé de code de connexion.');
    try{
      const tokenResponse=await fetch('https://api.sorare.com/oauth/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,code,grant_type:'authorization_code',redirect_uri:redirectUri})});
      const tokenBody=await tokenResponse.json().catch(()=>({}));
      if(!tokenResponse.ok||!tokenBody.access_token){console.error('Échange OAuth refusé; HTTP',tokenResponse.status,'code',String(tokenBody.error||'unknown').slice(0,80));return send(res,502,'Connexion Sorare impossible','<p>Vérifie le Client ID, le secret et l’URL de retour enregistrée dans Sorare.</p><p><a href="/">Recommencer</a></p>');}
      const accessToken=tokenBody.access_token;
      const [football,nba]=await Promise.all([readGallery(accessToken,'FOOTBALL'),readGallery(accessToken,'NBA')]);
      const pick=user=>(user.cards?.nodes||[]).find(c=>c.anyPlayer?.slug)?.anyPlayer;
      const [footballAudit,nbaAudit]=await Promise.all([
        pick(football)?readScores(accessToken,pick(football),'FOOTBALL'):Promise.resolve(null),
        pick(nba)?readScores(accessToken,pick(nba),'NBA'):Promise.resolve(null)
      ]);
      const body=`<p>Compte Sorare : <b>${esc(football.slug)}</b>. Lecture de galerie réussie.</p>${galleryBlock('Football',football,footballAudit)}${galleryBlock('Basketball',nba,nbaAudit)}<p>Le jeton n’a pas été conservé après cette réponse. Arrête le serveur avec Ctrl+C.</p>`;
      return send(res,200,'Connexion et lecture réussies',body);
    }catch(error){console.error('Lecture de galerie échouée; détail',String(error?.message||'unknown').slice(0,100));return send(res,502,'Lecture de galerie échouée','<p>Sorare n’a pas renvoyé les données attendues. Aucune clé ni aucun jeton n’a été affiché. Vérifie la configuration OAuth et réessaie.</p>');}
  }
  return send(res,404,'Page introuvable','<p><a href="/">Retour</a></p>');
});
server.listen(port,host,()=>console.log(`Prototype prêt sur http://localhost:${port}`));
