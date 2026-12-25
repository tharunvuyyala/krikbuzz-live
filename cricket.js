const TEAMS = [
  { name: 'Mumbai Mariners', bat: ['Arjun Rao','Kabir Shah','Dev Menon','Rohan Iyer','Sameer Khan','Vik Patil','Nikhil Das','Aman Gill','Yash Jain','Tarun Bose','Irfan Ali'], bowl: ['Aman Gill','Yash Jain','Tarun Bose','Irfan Ali','Vik Patil'] },
  { name: 'Delhi Dynamos', bat: ['Harsh Vohra','Manav Sethi','Ishan Roy','Karan Bedi','Zaid Sheikh','Om Nair','Ritik Saini','Jai Mehra','Pranav Kul','Sunny Dhillon','Farhan Mir'], bowl: ['Jai Mehra','Pranav Kul','Sunny Dhillon','Farhan Mir','Om Nair'] }
];
const RUNS = [0,0,0,1,1,1,1,2,2,3,4,4,6];

// Pure: previous ball (or null) -> next ball, without seq.
function nextBall(prev, rnd = Math.random) {
  let game = 1, innings = 1, s = { runs: 0, wickets: 0, legal: 0, target: null, striker: 0, non: 1, next: 2 };
  if (prev && !prev.end) ({ game, innings, score: s } = prev);
  else if (prev && prev.innings === 1) { game = prev.game; innings = 2; s.target = prev.score.runs + 1; }
  else if (prev) game = prev.game + 1;
  s = { ...s };
  const bat = TEAMS[innings - 1], field = TEAMS[2 - innings];
  const over = Math.floor(s.legal / 6) + 1, ball = (s.legal % 6) + 1;
  const x = rnd(), extra = x < 0.04 ? 'wd' : x < 0.07 ? 'nb' : null;
  const wicket = !extra && rnd() < 0.05;
  const runs = wicket || extra === 'wd' ? 0 : RUNS[Math.floor(rnd() * RUNS.length)];
  const total = runs + (extra ? 1 : 0);
  const batter = bat.bat[s.striker], bowler = field.bowl[(over - 1) % 5];
  s.runs += total;
  if (!extra) s.legal++;
  if (wicket) { s.wickets++; s.striker = s.next++; }
  if (runs % 2) [s.striker, s.non] = [s.non, s.striker];
  const overDone = !extra && s.legal % 6 === 0;
  if (overDone) [s.striker, s.non] = [s.non, s.striker];
  const end = s.legal === 120 || s.wickets === 10 || (s.target !== null && s.runs >= s.target);
  return { type: 'ball', game, innings, over, ball, team: bat.name, batter, bowler, runs, extra, total, wicket, overEnd: overDone || end, end, score: s };
}

// The one over fans may predict: the next one that has not started.
function openOver(last) {
  if (!last) return { game: 1, innings: 1, over: 1 };
  if (last.end || last.over === 20)
    return last.innings === 1 ? { game: last.game, innings: 2, over: 1 } : { game: last.game + 1, innings: 1, over: 1 };
  return { game: last.game, innings: last.innings, over: last.over + 1 };
}
const BUCKETS = ['0-5', '6-10', '11+'];
const points = (pick, runs) => {
  const d = Math.abs(BUCKETS.indexOf(pick) - (runs <= 5 ? 0 : runs <= 10 ? 1 : 2));
  return d === 0 ? 10 : d === 1 ? 3 : 0;
};
const scoreView = b => b && {
  team: b.team, innings: b.innings, runs: b.score.runs, wickets: b.score.wickets,
  overs: `${Math.floor(b.score.legal / 6)}.${b.score.legal % 6}`,
  runRate: b.score.legal ? +(b.score.runs * 6 / b.score.legal).toFixed(2) : 0, target: b.score.target
};
function inningsHighlights(balls) {
  if (!balls.length) throw new Error('Cannot summarize an empty innings');
  const batters = {}, bowlers = {}, overs = {};
  for (const b of balls) {
    batters[b.batter] = (batters[b.batter] || 0) + b.runs;
    if (b.wicket) bowlers[b.bowler] = (bowlers[b.bowler] || 0) + 1;
    overs[b.over] = (overs[b.over] || 0) + b.total;
  }
  const firstBest = totals => Object.entries(totals).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  const [batter, batterRuns] = firstBest(batters);
  const [over, overRuns] = firstBest(overs);
  const topBowler = Object.keys(bowlers).length ? firstBest(bowlers) : null;
  const final = balls[balls.length - 1];
  return {
    game: final.game, innings: final.innings, team: final.team,
    runs: final.score.runs, wickets: final.score.wickets,
    overs: `${Math.floor(final.score.legal / 6)}.${final.score.legal % 6}`,
    highlights: [
      { key: 'top_scorer', player: batter, value: batterRuns },
      { key: 'top_wicket_taker', player: topBowler?.[0] || null, value: topBowler?.[1] || 0 },
      { key: 'highest_over', over: Number(over), value: overRuns }
    ]
  };
}
module.exports = { nextBall, openOver, points, scoreView, inningsHighlights, BUCKETS, TEAMS };
