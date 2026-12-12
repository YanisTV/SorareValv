const endpoint = process.env.SORARE_GRAPHQL_URL || 'https://api.sorare.com/federation/graphql';
const slug = process.argv[2];
const target = Math.min(20, Math.max(1, Number(process.argv[3] || 20)));
if (!slug) {
  console.error('Usage: node audit-player.mjs <sorare-player-slug> [number-of-scores<=20]');
  process.exit(2);
}
const query = `query AuditPlayer($slug:String!, $first:Int!, $after:String) {
  anyPlayer(slug:$slug) {
    __typename slug displayName
    aa5: averageScore(type:LAST_FIVE_AVERAGE_ALL_AROUND_SCORE)
    ds5: averageScore(type:LAST_FIVE_AVERAGE_DECISIVE_SCORE)
    aa15: averageScore(type:LAST_FIFTEEN_AVERAGE_ALL_AROUND_SCORE)
    ds15: averageScore(type:LAST_FIFTEEN_AVERAGE_DECISIVE_SCORE)
    scores: allPlayerGameScores(first:$first, after:$after) {
      edges { cursor node {
        __typename score scoreStatus
        ... on PlayerGameScore { allAroundScore decisiveScore { totalScore } }
        ... on BasketballPlayerGameScore { detailedScore { category stat totalScore } }
      } }
      pageInfo { endCursor hasNextPage }
    }
  }
}`;
let after;
let player;
const records=[];
let calls=0;
while (records.filter(x=>x.scoreStatus==='FINAL').length < target && records.length < target+80) {
  const first=5;
  const response=await fetch(endpoint,{
    method:'POST',
    headers:{'content-type':'application/json',...(process.env.SORARE_API_KEY?{APIKEY:process.env.SORARE_API_KEY}:{})},
    body:JSON.stringify({query,variables:{slug,first,after}})
  });
  calls++;
  const body=await response.json();
  if (!response.ok || body.errors?.length) {
    console.error(JSON.stringify({httpStatus:response.status,errors:body.errors||body}));
    process.exit(1);
  }
  const data=body.data?.anyPlayer;
  if (!data) { console.error('No player returned for slug:',slug); process.exit(1); }
  if (!player) player={sport:data.__typename,slug:data.slug,name:data.displayName,apiAa5:data.aa5,apiDs5:data.ds5,apiAa15:data.aa15,apiDs15:data.ds15};
  const edges=data.scores.edges||[];
  records.push(...edges.map(e=>({cursor:e.cursor,...e.node})));
  const info=data.scores.pageInfo;
  if (!info.hasNextPage || !edges.length) break;
  after=info.endCursor;
}
const windowRecords=[];
let kept=0;
for (const row of records) { windowRecords.push(row); if (row.scoreStatus==='FINAL') kept++; if (kept===target) break; }
const appearances=windowRecords.filter(x=>x.scoreStatus==='FINAL');
const priorityMetric=player.sport==='Player'?'football_all_around':'basketball_total_score';
const priorityWindows=[0,1,2,3].map(i=>{const batch=appearances.slice(i*5,(i+1)*5);const key=player.sport==='Player'?'allAroundScore':'score';const row={games:batch.length,average:batch.length?batch.reduce((a,x)=>a+(x[key]??0),0)/batch.length:null};if(player.sport==='Player')row.dsAverage=batch.length?batch.reduce((a,x)=>a+(x.decisiveScore?.totalScore??0),0)/batch.length:null;return row;});
const priorityScore=priorityWindows.every(x=>x.games===5&&x.average!==null)?priorityWindows.reduce((sum,x,i)=>sum+x.average*[0.4,0.3,0.2,0.1][i],0):null;
const out={player,requestedPlayedAppearances:target,scoreEntriesFetched:records.length,scoreEntriesUsed:windowRecords.length,playedAppearances:appearances.length,nonAppearanceStatuses:windowRecords.filter(x=>x.scoreStatus!=='FINAL').map(x=>x.scoreStatus),apiCalls:calls,priorityMetric,priorityWindows,priorityScore,records:windowRecords.map(({cursor,...x})=>x)};
console.log(JSON.stringify(out,null,2));
